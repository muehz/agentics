// Run pinned Go quality tools against the hooks module and its tests.
import { join, resolve } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

const tools = ["staticcheck", "deadcode"] as const;
type Tool = (typeof tools)[number];
const pins = {
  staticcheck: { module: "honnef.co/go/tools", version: "v0.8.2" },
  deadcode: { module: "golang.org/x/tools", version: "v0.51.0" },
};
type Result = {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
  signal?: NodeJS.Signals | null;
};
type Run = (
  command: string,
  args: string[],
  cwd: string,
  extra?: NodeJS.ProcessEnv,
) => Result;

/** Install the pinned analyzers, qualify their behavior and optionally scan the hooks module. */
export function runGoChecks(qualifyOnly: boolean, run: Run = nativeRun) {
  const bin = mkdtempSync(join(tmpdir(), "agentics-go-"));
  try {
    const messages: string[] = [];
    for (const tool of tools) {
      const { module, version } = pins[tool];
      const installed = run(
        "go",
        ["install", `${module}/cmd/${tool}@${version}`],
        bin,
        { GOBIN: bin, GOFLAGS: "" },
      );
      if (failed(installed)) return failure(tool, "install", installed);
      messages.push(`${tool} ${version}`);
    }
    const fixtures = run(
      process.execPath,
      ["--test", join(import.meta.dirname, "analysis-go.test.ts")],
      bin,
      { AGX_GO_ANALYSIS_BIN: bin },
    );
    if (failed(fixtures)) return failure("check:go", "qualification", fixtures);
    messages.push(fixtures.stdout.trim());
    if (qualifyOnly) return { exitCode: 0, messages };
    let exitCode = 0;
    const hooks = resolve(import.meta.dirname, "../../../../hooks/go");
    for (const tool of tools) {
      const result = checkGoTool(tool, bin, hooks, run);
      exitCode = Math.max(exitCode, result.exitCode);
      messages.push(...result.messages);
    }
    return { exitCode, messages };
  } finally {
    rmSync(bin, { recursive: true, force: true, maxRetries: 3 });
  }
}

function nativeRun(
  command: string,
  args: string[],
  cwd: string,
  extra: NodeJS.ProcessEnv = {},
): Result {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GOTOOLCHAIN: "local",
      GOWORK: "off",
      GOFLAGS: "-mod=readonly",
      ...extra,
    },
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    ...result,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function failed(result: Result) {
  return result.status !== 0 || !!result.error || !!result.signal;
}

function failure(tool: string, stage: string, result: Result) {
  const details = [result.stderr.trim(), result.stdout.trim()]
    .filter(Boolean)
    .join("\n");
  const reason =
    result.error?.message ??
    result.signal ??
    [`exit ${result.status}`, details].filter(Boolean).join(": ");
  return { exitCode: 2, messages: [`${tool}: ${stage} failed (${reason})`] };
}

/** Check one Go analyzer, preserving the difference between findings and tool failures. */
export function checkGoTool(
  tool: Tool,
  bin: string,
  cwd: string,
  run: Run = nativeRun,
) {
  const exe = join(bin, process.platform === "win32" ? tool + ".exe" : tool);
  const { module, version } = pins[tool];
  const command = `${module}/cmd/${tool}`;
  const metadata = run("go", ["version", "-m", exe], bin);
  if (failed(metadata) || metadata.stderr.trim()) {
    return failure(tool, "version check", metadata);
  }
  const rows = metadata.stdout.split(/\r?\n/);
  if (
    !rows.includes(`\tpath\t${command}`) ||
    !rows.some((row) => row.startsWith(`\tmod\t${module}\t${version}\t`))
  ) {
    return {
      exitCode: 2,
      messages: [`${tool}: expected ${command}@${version}`],
    };
  }
  const result = run(
    exe,
    [tool === "staticcheck" ? "-tests" : "-test", "./..."],
    cwd,
  );
  const lines = result.stdout.trim().split(/\r?\n/).filter(Boolean);
  // Staticcheck also exits 1 for compile errors. Only a recognized diagnostic is a finding.
  const diagnostic =
    tool === "deadcode"
      ? /^(.+\.go:\d+:\d+): (unreachable func: .+)$/
      : /^(.+\.go:\d+:\d+): (.+ \([A-Z]+\d+\))$/;
  const messages: string[] = [];
  for (const line of lines) {
    const match = diagnostic.exec(line);
    if (!match) return failure(tool, "analysis", result);
    messages.push(`${tool}: ${match[1]!.replaceAll("\\", "/")}: ${match[2]}`);
  }
  const findingExit =
    tool === "staticcheck" && result.status === 1 && messages.length > 0;
  if (
    result.error ||
    result.signal ||
    result.stderr.trim() ||
    (result.status !== 0 && !findingExit)
  ) {
    return failure(tool, "analysis", result);
  }
  return { exitCode: messages.length ? 1 : 0, messages };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--qualify-only")) {
    console.error("Usage: npm run check:go [-- --qualify-only]");
    process.exitCode = 2;
  } else {
    try {
      const { exitCode, messages } = runGoChecks(args.length === 1);
      console.log(messages.join("\n"));
      process.exitCode = exitCode;
    } catch (error) {
      console.error("check:go failed", error);
      process.exitCode = 2;
    }
  }
}
