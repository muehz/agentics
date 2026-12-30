// Run the workspace-installed tools with machine-readable reports so findings fail even on exit zero.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The repository ignores generated coverage directories, but src/coverage is tracked source.
const checks = {
  oxlint: {
    bin: "bin/oxlint",
    args: [
      "--config",
      ".github/tools/.oxlintrc.json",
      "--no-ignore=vcs",
      "--format",
      "json",
      ".github/tools/src",
    ],
    findings: lintFindings,
  },
  knip: {
    bin: "bin/knip.js",
    // Knip discovers npm and workflow commands. The config adds the shell bootstrap and
    // the asset-roster command that release/cli.ts loads through a computed import.
    args: [
      "--config",
      ".github/tools/knip.json",
      "--workspace",
      ".github/tools",
      "--files",
      "--exports",
      "--no-progress",
      "--no-gitignore",
      "--no-suppressions",
      "--reporter",
      "json",
    ],
    findings: unusedFindings,
  },
};
type Tool = keyof typeof checks;
type Manifest = { version?: string; devDependencies?: Record<string, string> };

function readManifest(path: string): Manifest {
  return JSON.parse(readFileSync(path, "utf8")) as Manifest;
}

function run(
  tool: Tool,
  bin: string,
  args: string[],
  cwd: string,
  logError: (message: string) => void,
) {
  // The package entry points run under Node on both Windows and POSIX without npm shell shims.
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.stderr?.trim()) logError(`${tool}: ${result.stderr.trimEnd()}`);
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`terminated by ${result.signal}`);
  return result;
}

export interface AnalysisOptions {
  cwd?: string;
  log?: (message: string) => void;
  error?: (message: string) => void;
}

function check(
  tool: Tool,
  { cwd, log, error: logError }: Required<AnalysisOptions>,
): number {
  let stage = "installation";
  try {
    const expected = readManifest(join(cwd, "package.json")).devDependencies?.[
      tool
    ];
    if (!expected || !/^\d+\.\d+\.\d+$/.test(expected)) {
      throw new Error(`package.json must pin ${tool} to an exact version`);
    }
    const dir = join(cwd, "node_modules", tool);
    const { version } = readManifest(join(dir, "package.json"));
    if (version !== expected)
      throw new Error(`expected ${expected}, installed ${version}`);
    const bin = join(dir, checks[tool].bin);

    stage = "version check";
    const probe = run(tool, bin, ["--version"], cwd, logError);
    const versionLine = tool === "oxlint" ? `Version: ${expected}` : expected;
    if (probe.status !== 0 || probe.stdout.trim() !== versionLine) {
      throw new Error(
        `expected ${versionLine}, got exit ${probe.status} (${probe.stdout.trim()})`,
      );
    }
    log(`${tool} ${expected}`);

    stage = "analysis";
    const result = run(tool, bin, checks[tool].args, cwd, logError);
    let findings: string[];
    try {
      findings = checks[tool].findings(result.stdout);
    } catch (error) {
      throw new Error(
        `invalid report (exit ${result.status}): ${result.stdout.trim() || error}`,
      );
    }
    for (const finding of findings) logError(`${tool}: ${finding}`);
    if (result.status !== 0 && (result.status !== 1 || findings.length === 0)) {
      throw new Error(`exit ${result.status}`);
    }
    return findings.length > 0 ? 1 : 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logError(`${tool}: ${stage} failed: ${message}`);
    return 2;
  }
}

type LintReport = {
  diagnostics: {
    filename: string;
    code: string;
    message: string;
    labels: { span: { line: number; column: number } }[];
  }[];
};

function lintFindings(output: string): string[] {
  const { diagnostics } = JSON.parse(output) as LintReport;
  return diagnostics.map(({ filename, code, message, labels }) => {
    const span = labels[0]?.span;
    const position = span ? `:${span.line}:${span.column}` : "";
    return `${filename.replaceAll("\\", "/")}${position}: ${code}: ${message}`;
  });
}

type KnipSymbol = {
  name: string;
  line?: number;
  col?: number;
  namespace?: string;
};
type KnipReport = {
  issues: ({ file: string } & Record<
    string,
    string | KnipSymbol[] | KnipSymbol[][]
  >)[];
};

function unusedFindings(output: string): string[] {
  const { issues } = JSON.parse(output) as KnipReport;
  return issues.flatMap(({ file, owners: _owners, ...groups }) =>
    Object.entries(groups).flatMap(([kind, entries]) => {
      if (!Array.isArray(entries))
        throw new Error(`invalid ${kind} entries for ${file}`);
      return entries.map((entry) => {
        const symbols = Array.isArray(entry) ? entry : [entry];
        const first = symbols[0];
        const position = first?.line ? `:${first.line}:${first.col ?? 1}` : "";
        const names = symbols.map(({ namespace, name }) =>
          namespace ? `${namespace}.${name}` : name,
        );
        return `${file.replaceAll("\\", "/")}${position}: ${kind}${kind === "files" ? "" : `: ${names.join(", ")}`}`;
      });
    }),
  );
}

export function runAnalysisTools(options: AnalysisOptions = {}): number {
  const resolved: Required<AnalysisOptions> = {
    cwd: options.cwd ?? process.cwd(),
    log: options.log ?? console.log,
    error: options.error ?? console.error,
  };
  return Math.max(check("oxlint", resolved), check("knip", resolved));
}
