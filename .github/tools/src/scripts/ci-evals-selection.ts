#!/usr/bin/env node

/**
 * Selects how much of the eval engine suite a CI run needs, and runs the
 * checkout-dependent subset. Both commands expect the repository root as the
 * working directory:
 *
 * - `classify` writes `mode=full|integration|none` to GITHUB_OUTPUT and the mode
 *   and its reason to GITHUB_STEP_SUMMARY.
 * - `integration` runs the engine tests that import `testing/agentics.ts`,
 *   directly or through other engine files.
 *
 * `classify` runs before dependencies are installed, so this module imports
 * Node built-ins only.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export type Mode = "full" | "integration" | "none";

export interface Selection {
  readonly mode: Mode;
  readonly reason: string;
}

const FULL_FILES = new Set([
  "package.json",
  "package-lock.json",
  ".github/tools/package.json",
  ".github/workflows/test-evals.yml",
]);
// The scripts directory holds the test launcher and this selector.
const FULL_PREFIXES = [
  ".github/tools/src/evals/",
  ".github/tools/src/scripts/",
];
const INTEGRATION_FILES = new Set([".claude-plugin/plugin.json"]);
const INTEGRATION_PREFIXES = ["skills/", ".github/evals/"];

function firstMatch(
  paths: readonly string[],
  files: ReadonlySet<string>,
  prefixes: readonly string[],
): string | undefined {
  return paths.find(
    (file) =>
      files.has(file) || prefixes.some((prefix) => file.startsWith(prefix)),
  );
}

/** Classifies repository-relative changed paths. No paths at all selects full. */
export function selectPaths(paths: readonly string[]): Selection {
  if (paths.length === 0) return { mode: "full", reason: "the diff is empty" };
  const engine = firstMatch(paths, FULL_FILES, FULL_PREFIXES);
  if (engine !== undefined)
    return {
      mode: "full",
      reason: `an engine input changed: ${JSON.stringify(engine)}`,
    };
  const checkout = firstMatch(paths, INTEGRATION_FILES, INTEGRATION_PREFIXES);
  if (checkout !== undefined)
    return {
      mode: "integration",
      reason: `a checkout input of the engine tests changed: ${JSON.stringify(checkout)}`,
    };
  return { mode: "none", reason: "no engine input changed" };
}

function uncomputable(detail: string): Selection {
  return { mode: "full", reason: `the diff could not be computed: ${detail}` };
}

/**
 * Classifies the diff of the event described by `env`: a pull request against
 * BASE_SHA and a push against BEFORE_SHA. Anything that prevents reading the
 * diff selects full.
 */
export function classify(repo: string, env: NodeJS.ProcessEnv): Selection {
  const event = env.GITHUB_EVENT_NAME;
  if (event !== "pull_request" && event !== "push")
    return {
      mode: "full",
      reason: "the event is neither a pull request nor a push",
    };
  const variable = event === "push" ? "BEFORE_SHA" : "BASE_SHA";
  const from = env[variable] ?? "";
  // Also keeps a value that git would read as an option out of the command.
  if (!/^[0-9a-f]{40}$/.test(from) || /^0+$/.test(from))
    return uncomputable(`${variable} is not a commit`);
  // A pull request's HEAD is its merge commit, so the diff starts at the merge
  // base. A push is compared with `before` itself, which a force push may have
  // left off HEAD's history. Without rename detection both sides of a rename
  // are listed.
  const range = event === "push" ? [from, "HEAD"] : [`${from}...HEAD`];
  const result = spawnSync(
    "git",
    ["diff", "--name-only", "--no-renames", "-z", ...range, "--"],
    {
      cwd: repo,
      env,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    },
  );
  if (result.error || result.status !== 0)
    return uncomputable(`git diff against ${variable} failed`);
  return selectPaths(result.stdout.split("\0").filter((file) => file !== ""));
}

const SPECIFIER =
  /\bfrom\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)|^\s*import\s*["']([^"']+)["']/gm;
const CHECKOUT_HELPER = "testing/agentics.ts";

/**
 * Lists the test files under `evalsDir` that import `testing/agentics.ts`,
 * directly or through other files in that directory, as sorted `/`-separated
 * paths relative to it.
 */
export function integrationTests(evalsDir: string): string[] {
  const importers = new Map<string, string[]>();
  for (const entry of fs.readdirSync(evalsDir, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
    const absolute = path.join(entry.parentPath, entry.name);
    const file = path.relative(evalsDir, absolute).split(path.sep).join("/");
    for (const match of fs.readFileSync(absolute, "utf8").matchAll(SPECIFIER)) {
      const specifier = match[1] ?? match[2] ?? match[3]!;
      if (!specifier.startsWith(".")) continue;
      const target = path.posix.normalize(
        path.posix.join(path.posix.dirname(file), specifier),
      );
      const known = importers.get(target);
      if (known) known.push(file);
      else importers.set(target, [file]);
    }
  }
  const reached = new Set([CHECKOUT_HELPER]);
  // A Set iterates over members added during iteration, so this walks the
  // whole reverse closure.
  for (const file of reached)
    for (const importer of importers.get(file) ?? []) reached.add(importer);
  return [...reached].filter((file) => file.endsWith(".test.ts")).sort();
}

function publish(selection: Selection, env: NodeJS.ProcessEnv): void {
  console.log(`engine tests: ${selection.mode} (${selection.reason})`);
  if (env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      `### Engine test selection\n\nMode: \`${selection.mode}\`\n\nReason: ${selection.reason}\n`,
    );
  if (env.GITHUB_OUTPUT)
    fs.appendFileSync(env.GITHUB_OUTPUT, `mode=${selection.mode}\n`);
}

function runIntegration(repo: string, env: NodeJS.ProcessEnv): number {
  const tools = path.join(repo, ".github", "tools");
  // testing/agentics.ts resolves the checkout the same way, and the tests skip
  // without one, so a missing checkout would otherwise pass. The tests run
  // from the tools directory, which anchors a relative override.
  const checkout = env.AGENTICS_CHECKOUT
    ? path.resolve(tools, env.AGENTICS_CHECKOUT)
    : repo;
  const marker = path.join(checkout, ".claude-plugin", "plugin.json");
  if (!fs.existsSync(marker)) {
    console.error(`no Agentics checkout resolves: ${marker} does not exist`);
    return 1;
  }
  const files = integrationTests(path.join(tools, "src", "evals")).map(
    (file) => `src/evals/${file}`,
  );
  if (files.length === 0) {
    console.error(
      `no test file under .github/tools/src/evals/ imports ${CHECKOUT_HELPER}`,
    );
    return 1;
  }
  console.log(`checkout-dependent engine tests (${files.length}):`);
  for (const file of files) console.log(`  ${file}`);
  const result = spawnSync(
    process.execPath,
    ["src/scripts/node-test.ts", ...files],
    { cwd: tools, env, stdio: "inherit" },
  );
  if (result.error) {
    console.error(result.error.message);
    return 1;
  }
  return result.status ?? 1;
}

function main(argv: readonly string[]): number {
  const command = argv.length === 1 ? argv[0] : undefined;
  if (command === "classify") {
    publish(classify(process.cwd(), process.env), process.env);
    return 0;
  }
  if (command === "integration")
    return runIntegration(process.cwd(), process.env);
  console.error("usage: ci-evals-selection.ts classify|integration");
  return 2;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
