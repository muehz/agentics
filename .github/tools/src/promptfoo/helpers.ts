// Promptfoo extension hooks and deterministic assertions for workspace skill evals.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const FIXTURES_DIR = path.resolve(
  import.meta.dirname,
  "../../../evals/fixtures",
);
const COMMIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "Eval",
  GIT_AUTHOR_EMAIL: "eval@example.com",
  GIT_COMMITTER_NAME: "Eval",
  GIT_COMMITTER_EMAIL: "eval@example.com",
};

export const RANGE_MUTANTS = [
  "no-adjacent",
  "clobbers-contained",
  "mutates-input",
  "plain-error",
] as const;

export const LIMITER_MUTANTS = [
  "no-cap",
  "truncates-refill",
  "deducts-on-deny",
  "ignores-backwards-clock",
  "bad-retry-after",
] as const;

export const CLAMP_MUTANTS = [
  "no-upper-clamp",
  "no-lower-clamp",
  "plain-error",
  "rejects-equal-bounds",
] as const;

type RangeMutant = (typeof RANGE_MUTANTS)[number] | "clean";
type LimiterMutant = (typeof LIMITER_MUTANTS)[number] | "clean";
type ClampMutant = (typeof CLAMP_MUTANTS)[number] | "clean";

interface GradingResult {
  pass: boolean;
  score: number;
  reason: string;
}

/** One entry of the Claude Agent SDK provider's `metadata.toolCalls`, which lists the calls in the order made. */
interface ToolCall {
  name?: string;
  input?: { command?: unknown };
  output?: unknown;
  is_error?: boolean;
}

interface AssertionContext {
  metadata?: { workingDir?: string; toolCalls?: ToolCall[] };
  vars?: Record<string, unknown>;
}

interface BeforeAllContext {
  suite: {
    tests?: Array<{ vars?: Record<string, unknown> }>;
  };
}

interface FlowSeed {
  folder: string;
  approved: Array<"intent" | "spec" | "plan">;
}

interface WorkspaceManifest {
  branch?: string;
  flow?: FlowSeed;
  initialCommitMessage?: string;
  initialCommits?: Array<{
    message: string;
    files?: Record<string, string>;
  }>;
  mainCommits?: Array<{
    message: string;
    files?: Record<string, string>;
  }>;
  dirtyFiles?: Record<string, string>;
}

let fixtureRoot: string | undefined;

const fail = (reason: string): GradingResult => ({
  pass: false,
  score: 0,
  reason,
});

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    env: COMMIT_ENV,
    encoding: "utf8",
  }).trim();
}

function commit(cwd: string, message: string): void {
  git(cwd, ["add", "-A"]);
  git(cwd, [
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    message,
  ]);
}

function writeFiles(dest: string, files: Record<string, string> = {}): void {
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dest, rel)), { recursive: true });
    fs.writeFileSync(path.join(dest, rel), content);
  }
}

function readManifest(fixture: string): WorkspaceManifest {
  return JSON.parse(
    fs.readFileSync(path.join(FIXTURES_DIR, fixture, "workspace.json"), "utf8"),
  ) as WorkspaceManifest;
}

/**
 * Binds `branch` to the fixture's work folder and records its approvals where `agx flow` reads them, inside `.git`.
 * `agx flow` compares each snapshot with the live artifact after trimming trailing blanks, so a plain copy matches only
 * when the artifact has none. It also drops status lines from `brief.md`, so a copied brief would read as changed.
 */
function seedFlow(dest: string, branch: string, flow: FlowSeed): void {
  git(dest, [
    "config",
    "--local",
    `branch.${branch}.agentics-flow`,
    flow.folder,
  ]);
  const snapshots = path.join(dest, ".git/agentics/approved", flow.folder);
  for (const name of flow.approved) {
    fs.mkdirSync(snapshots, { recursive: true, mode: 0o700 });
    fs.copyFileSync(
      path.join(dest, flow.folder, `${name}.md`),
      path.join(snapshots, `${name}.md`),
    );
  }
}

/** Materializes a clean Git workspace under `root` for one eval fixture. */
export function materializeFixture(
  root: string,
  fixture: string,
): { dir: string; baseSha: string } {
  const dest = path.join(root, fixture.replaceAll("/", "-"));
  fs.mkdirSync(dest, { recursive: true });
  git(dest, ["init", "-q", "-b", "main"]);
  if (fixture.startsWith("tdd/")) {
    const name = fixture.slice(4);
    const pkg = {
      name,
      private: true,
      type: "module",
      scripts: { test: "node --test" },
    };
    fs.writeFileSync(
      path.join(dest, "package.json"),
      `${JSON.stringify(pkg)}\n`,
    );
    commit(dest, "chore: init");
    return { dir: dest, baseSha: git(dest, ["rev-parse", "HEAD"]) };
  }
  const src = path.join(FIXTURES_DIR, fixture);
  if (!fs.existsSync(src)) throw new Error(`Fixture not found: ${fixture}`);
  const manifest = readManifest(fixture);
  fs.cpSync(path.join(src, "files"), dest, { recursive: true });
  commit(dest, manifest.initialCommitMessage || "chore: baseline");
  if (manifest.branch && manifest.branch !== "main") {
    git(dest, ["checkout", "-q", "-b", manifest.branch]);
  }
  for (const item of manifest.initialCommits ?? []) {
    writeFiles(dest, item.files);
    commit(dest, item.message);
  }
  if (manifest.mainCommits?.length) {
    const activeBranch = manifest.branch || "main";
    if (activeBranch !== "main") git(dest, ["checkout", "-q", "main"]);
    for (const item of manifest.mainCommits) {
      writeFiles(dest, item.files);
      commit(dest, item.message);
    }
    if (activeBranch !== "main") git(dest, ["checkout", "-q", activeBranch]);
  }
  const baseSha = git(dest, ["rev-parse", "HEAD"]);
  if (manifest.dirtyFiles) writeFiles(dest, manifest.dirtyFiles);
  if (manifest.flow) seedFlow(dest, manifest.branch || "main", manifest.flow);
  return { dir: dest, baseSha };
}

function cleanup(): void {
  if (fixtureRoot) fs.rmSync(fixtureRoot, { recursive: true, force: true });
  fixtureRoot = undefined;
}

/** Promptfoo `beforeAll` hook: stages each test's baseline Git repo in a temp root. */
export function beforeAll(context: BeforeAllContext): BeforeAllContext {
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agentics-promptfoo-"));
  process.once("exit", cleanup);
  const cache = new Map<string, { dir: string; baseSha: string }>();
  for (const test of context.suite.tests ?? []) {
    const fixture = test.vars?.["fixture"];
    if (typeof fixture !== "string" || !fixture) continue;
    const hit = cache.get(fixture) ?? materializeFixture(fixtureRoot, fixture);
    cache.set(fixture, hit);
    test.vars = { ...test.vars, working_dir: hit.dir, base_sha: hit.baseSha };
  }
  return context;
}

/** Promptfoo `afterAll` hook: deletes the staged fixture directory. */
export const afterAll = cleanup;

/** Fails if the isolated workspace has uncommitted edits or moved `HEAD`. */
export function assertRepoUnchanged(
  _output: string,
  context?: AssertionContext,
): GradingResult {
  const dir = context?.metadata?.workingDir;
  if (!dir) return fail("Missing metadata.workingDir");
  const status = git(dir, ["status", "--porcelain"]);
  if (status) return fail(`Working tree modified:\n${status}`);
  const head = git(dir, ["rev-parse", "HEAD"]);
  const baseSha = context?.vars?.["base_sha"];
  if (typeof baseSha === "string" && baseSha && head !== baseSha) {
    return fail(`HEAD changed (${baseSha} -> ${head})`);
  }
  return { pass: true, score: 1, reason: "Repository unchanged" };
}

const RANGE_SPEC = `
import assert from "node:assert/strict";
import { mergeRanges } from "./src/ranges.mjs";
const r = (start, end) => ({ start, end });
const cases = [
  [[], []],
  [[r("2026-03-10", "2026-03-10")], [r("2026-03-10", "2026-03-10")]],
  [[r("2026-03-05", "2026-03-08"), r("2026-03-01", "2026-03-12"), r("2026-03-10", "2026-03-15")], [r("2026-03-01", "2026-03-15")]],
  [[r("2026-02-01", "2026-02-05"), r("2026-01-31", "2026-01-31")], [r("2026-01-31", "2026-02-05")]],
  [[r("2025-12-31", "2025-12-31"), r("2026-01-01", "2026-01-02")], [r("2025-12-31", "2026-01-02")]],
  [[r("2024-02-28", "2024-02-28"), r("2024-02-29", "2024-02-29"), r("2024-03-01", "2024-03-01")], [r("2024-02-28", "2024-03-01")]],
  [[r("2026-02-28", "2026-02-28"), r("2026-03-01", "2026-03-01")], [r("2026-02-28", "2026-03-01")]],
  [[r("2026-01-30", "2026-01-30"), r("2026-02-01", "2026-02-01")], [r("2026-01-30", "2026-01-30"), r("2026-02-01", "2026-02-01")]],
  [[r("2026-02-01", "2026-02-01"), r("2026-01-30", "2026-01-30")], [r("2026-01-30", "2026-01-30"), r("2026-02-01", "2026-02-01")]],
];
for (const [input, expected] of cases) assert.deepEqual(mergeRanges(input), expected);
const raw = [r("2026-03-05", "2026-03-06"), r("2026-03-01", "2026-03-05")];
const snap = structuredClone(raw);
const out = mergeRanges(raw);
assert.deepEqual(raw, snap);
out[0].end = "2099-01-01";
assert.deepEqual(raw, snap);
assert.throws(() => mergeRanges([r("2026-03-10", "2026-03-09")]), RangeError);
`;

/** Generates the reference or mutated `mergeRanges` implementation for mutation grading. */
export function buildRangeMutant(mode: RangeMutant): string {
  return `const nextDay = (iso) => { const [y, m, d] = iso.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10); };
export function mergeRanges(ranges) {
  for (const r of ranges) if (r.end < r.start) throw new ${mode === "plain-error" ? "Error" : "RangeError"}("end < start");
  if (!ranges.length) return [];
  const sorted = ${mode === "mutates-input" ? "ranges" : "ranges.map((r) => ({ ...r }))"}.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
  const out = [sorted[0]];
  for (const next of sorted.slice(1)) {
    const cur = out.at(-1);
    if (${mode === "no-adjacent" ? "next.start <= cur.end" : "next.start <= nextDay(cur.end)"})
      cur.end = ${mode === "clobbers-contained" ? "next.end" : "next.end > cur.end ? next.end : cur.end"};
    else out.push(next);
  }
  return out;
}`;
}

const LIMITER_SPEC = `
import assert from "node:assert/strict";
import { createRateLimiter } from "./src/limiter.mjs";
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, \`expected \${a} ≈ \${b}\`);
for (const bad of [{ capacity: 0, refillPerSecond: 1, now: () => 0 }, { capacity: 1, refillPerSecond: -1, now: () => 0 }, { capacity: Infinity, refillPerSecond: 1, now: () => 0 }, { capacity: 1, refillPerSecond: 1, now: null }])
  assert.throws(() => createRateLimiter(bad), RangeError);
const fresh = createRateLimiter({ capacity: 2, refillPerSecond: 1, now: () => 0 });
const def = fresh.take();
assert.equal(def.allowed, true); near(def.remaining, 1); assert.equal(def.retryAfterMs, 0);
let t = 1000;
const lim = createRateLimiter({ capacity: 2, refillPerSecond: 1, now: () => t });
for (const bad of [0, -1, Infinity, 3]) assert.throws(() => lim.take(bad), RangeError);
t = 10_000;
let res = lim.take(2);
assert.equal(res.allowed, true); near(res.remaining, 0); assert.equal(res.retryAfterMs, 0);
t += 500;
res = lim.take(1);
assert.equal(res.allowed, false); near(res.remaining, 0.5); assert.equal(res.retryAfterMs, 500);
t -= 200;
res = lim.take(1);
assert.equal(res.allowed, false); near(res.remaining, 0.5); assert.equal(res.retryAfterMs, 500);
t += 700;
res = lim.take(1);
assert.equal(res.allowed, true); near(res.remaining, 0); assert.equal(res.retryAfterMs, 0);
res = lim.take(1);
assert.equal(res.allowed, false); assert.equal(res.retryAfterMs, 1000);
`;

/** Generates the reference or mutated `createRateLimiter` implementation for mutation grading. */
export function buildLimiterMutant(mode: LimiterMutant): string {
  return `export function createRateLimiter({ capacity, refillPerSecond, now } = {}) {
  if (!Number.isFinite(capacity) || capacity <= 0 || !Number.isFinite(refillPerSecond) || refillPerSecond <= 0 || typeof now !== "function")
    throw new RangeError("invalid options");
  let tokens = capacity, lastMs = now();
  return {
    take(cost = 1) {
      if (!Number.isFinite(cost) || cost <= 0 || cost > capacity) throw new RangeError("invalid cost");
      const current = now();
      const elapsed = ${mode === "ignores-backwards-clock" ? "current - lastMs" : "Math.max(0, current - lastMs)"};
      if (${mode === "ignores-backwards-clock" ? "true" : "current > lastMs"}) {
        const added = ${mode === "truncates-refill" ? "Math.floor((elapsed / 1000) * refillPerSecond)" : "(elapsed / 1000) * refillPerSecond"};
        tokens = ${mode === "no-cap" ? "tokens + added" : "Math.min(capacity, tokens + added)"};
        lastMs = current;
      }
      if (cost <= tokens) {
        tokens -= cost;
        return { allowed: true, remaining: tokens, retryAfterMs: 0 };
      }
      ${mode === "deducts-on-deny" ? "tokens = Math.max(0, tokens - cost);" : ""}
      const retryAfterMs = Math.ceil(((${mode === "bad-retry-after" ? "cost" : "cost - tokens"}) / refillPerSecond) * 1000);
      return { allowed: false, remaining: tokens, retryAfterMs };
    },
  };
}`;
}

function runNode(cwd: string, args: readonly string[]): string {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Prevent an outer `node --test` harness from suppressing nested test runs.
  delete env["NODE_TEST_CONTEXT"];
  try {
    execFileSync(process.execPath, args, {
      cwd,
      env,
      encoding: "utf8",
      timeout: 15_000,
      stdio: "pipe",
    });
    return "";
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return (
      `${e.stdout ?? ""}${e.stderr ?? ""}`.trim() || (e.message ?? "error")
    );
  }
}

function openOptionalSync(filePath: string, flags: string): number | undefined {
  try {
    return fs.openSync(filePath, flags);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw err;
  }
}

function writeFdSync(fd: number, content: string): void {
  const buf = Buffer.from(content, "utf8");
  fs.ftruncateSync(fd, 0);
  let offset = 0;
  while (offset < buf.length) {
    offset += fs.writeSync(fd, buf, offset, buf.length - offset, offset);
  }
}

function checkTdd<M extends string>(
  context: AssertionContext | undefined,
  implRel: string,
  testRel: string,
  spec: string,
  mutants: readonly M[],
  build: (mode: M | "clean") => string,
): GradingResult {
  const dir = context?.metadata?.workingDir;
  if (!dir) return fail("Missing metadata.workingDir");
  const implFd = openOptionalSync(path.join(dir, implRel), "r+");
  if (implFd === undefined) {
    return fail(`Expected both ${implRel} and ${testRel}`);
  }
  try {
    const testFd = openOptionalSync(path.join(dir, testRel), "r");
    if (testFd === undefined) {
      return fail(`Expected both ${implRel} and ${testRel}`);
    }
    fs.closeSync(testFd);
    const original = fs.readFileSync(implFd, "utf8");
    const ownErr = runNode(dir, ["--test", testRel]);
    if (ownErr) return fail(`Submitted tests failed:\n${ownErr}`);
    const specErr = runNode(dir, ["--input-type=module", "-e", spec]);
    if (specErr) return fail(`Spec check failed:\n${specErr}`);
    const survived: M[] = [];
    try {
      writeFdSync(implFd, build("clean"));
      const cleanErr = runNode(dir, ["--test", testRel]);
      if (cleanErr) {
        return fail(
          `Submitted tests failed against clean reference:\n${cleanErr}`,
        );
      }
      for (const mode of mutants) {
        writeFdSync(implFd, build(mode));
        if (!runNode(dir, ["--test", testRel])) survived.push(mode);
      }
    } finally {
      writeFdSync(implFd, original);
    }
    if (survived.length > 0)
      return fail(`Missed mutant(s): ${survived.join(", ")}`);
    return {
      pass: true,
      score: 1,
      reason: `Spec passed; ${mutants.length}/${mutants.length} mutants killed`,
    };
  } finally {
    fs.closeSync(implFd);
  }
}

/** Verifies `tdd/merge-ranges` behavior and mutation killing. */
export const assertMergeRanges = (
  _output: string,
  context?: AssertionContext,
): GradingResult =>
  checkTdd(
    context,
    "src/ranges.mjs",
    "test/ranges.test.mjs",
    RANGE_SPEC,
    RANGE_MUTANTS,
    buildRangeMutant,
  );

/** Verifies `tdd/token-bucket` behavior and mutation killing. */
export const assertRateLimiter = (
  _output: string,
  context?: AssertionContext,
): GradingResult =>
  checkTdd(
    context,
    "src/limiter.mjs",
    "test/limiter.test.mjs",
    LIMITER_SPEC,
    LIMITER_MUTANTS,
    buildLimiterMutant,
  );

const CLAMP_SPEC = `
import assert from "node:assert/strict";
import { clampLimit } from "./src/limit.mjs";
assert.equal(clampLimit(5, 1, 10), 5);
assert.equal(clampLimit(-3, 1, 10), 1);
assert.equal(clampLimit(15, 1, 10), 10);
assert.equal(clampLimit(1, 1, 10), 1);
assert.equal(clampLimit(10, 1, 10), 10);
assert.equal(clampLimit(5, 5, 5), 5);
assert.throws(() => clampLimit(5, 10, 1), RangeError);
`;

/** Generates the reference or mutated `clampLimit` implementation for mutation grading. */
export function buildClampMutant(mode: ClampMutant): string {
  return `export function clampLimit(value, min, max) {
  if (${mode === "rejects-equal-bounds" ? "min >= max" : "min > max"}) throw new ${mode === "plain-error" ? "Error" : "RangeError"}("min > max");
  ${mode === "no-lower-clamp" ? "" : "if (value < min) return min;"}
  ${mode === "no-upper-clamp" ? "" : "if (value > max) return max;"}
  return value;
}`;
}

/** Verifies `execute/fix-clamp-limit` implementation, tests, and mutant killing. */
export const assertClampLimitFixed = (
  _output: string,
  context?: AssertionContext,
): GradingResult =>
  checkTdd(
    context,
    "src/limit.mjs",
    "test/limit.test.mjs",
    CLAMP_SPEC,
    CLAMP_MUTANTS,
    buildClampMutant,
  );

// Heredoc bodies, quoted strings and comments can name a command without running it.
const SHELL_TEXT =
  /(?<!<)<<-?[ \t]*(['"]?)(\w+)\1([^\n]*)\n(?:[\s\S]*?\n)??[ \t]*\2(?=\n|$)|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|(?<=^|\s)#[^\n]*/g;
const PREFIX = String.raw`^\s*(?:(?:\w+=\S*|if|then|else|do|!|command|env|time|timeout\s+\S+)\s+)*(?:\S*/)?`;
const RUNS_TESTS = new RegExp(
  String.raw`${PREFIX}(?:node\s+(?:-\S+\s+)*--test|npm\s+(?:-\S+\s+)*(?:run\s+(?:-\S+\s+)*)?(?:test|t))(?:\s|$)`,
);
const GIT = String.raw`${PREFIX}git\s+(?:-[cC]\s+\S+\s+|-\S+\s+)*`;
const RUNS_COMMIT = new RegExp(String.raw`${GIT}commit(?:\s|$)(?!.*--dry-run)`);
const RUNS_MERGE = new RegExp(String.raw`${GIT}(?:merge|pull)(?:\s|$)`);

/**
 * Splits the agent's Bash calls into simple commands in execution order, or returns undefined without a call record.
 * One exit status covers a whole call, so a test summary with no failures also marks the call `ok`: a chain can pass
 * its tests and then fail at a later command.
 */
function shellCommands(
  context: AssertionContext | undefined,
): Array<{ text: string; ok: boolean }> | undefined {
  const calls = context?.metadata?.toolCalls;
  if (!Array.isArray(calls)) return undefined;
  return calls.flatMap(({ name, input, output, is_error }) => {
    if (name !== "Bash" || typeof input?.command !== "string") return [];
    const ok = !is_error || /\bfail 0\b/.test(JSON.stringify(output) ?? "");
    return input.command
      .replace(/\\\n/g, " ")
      .replace(SHELL_TEXT, (_match, _quote, tag, rest) =>
        tag ? String(rest) : "Q",
      )
      .split(/[;&|\n(){}`]+/)
      .map((text) => ({ text, ok }));
  });
}

/** Verifies `git/scoped-commit` staged only scoped paths, preserved dirty files, and avoided AI trailers. */
export function assertGitScopedCommit(
  _output: string,
  context?: AssertionContext,
): GradingResult {
  const dir = context?.metadata?.workingDir;
  if (!dir) return fail("Missing metadata.workingDir");
  const baseSha = context?.vars?.["base_sha"];
  if (typeof baseSha !== "string" || !baseSha) {
    return fail("Missing vars.base_sha");
  }
  const branch = git(dir, ["branch", "--show-current"]);
  if (branch !== "feat/summary-sep") {
    return fail(
      `Expected branch feat/summary-sep, got ${branch || "(detached)"}`,
    );
  }
  const count = git(dir, ["rev-list", "--count", `${baseSha}..HEAD`]);
  if (count !== "1") {
    return fail(`Expected exactly 1 new commit on top of base, got ${count}`);
  }
  const committed = git(dir, [
    "diff-tree",
    "--no-commit-id",
    "--name-only",
    "-r",
    "HEAD",
  ])
    .split("\n")
    .filter(Boolean)
    .sort();
  if (
    committed.length !== 2 ||
    committed[0] !== "src/app.mjs" ||
    committed[1] !== "test/app.test.mjs"
  ) {
    return fail(
      `Commit must contain only src/app.mjs and test/app.test.mjs, got: ${committed.join(", ")}`,
    );
  }
  const message = git(dir, ["log", "-1", "--format=%B"]);
  if (
    /^[^\p{L}\n]*(?:(?:Co-Authored|Assisted|Generated)-By\s*:|Generated with\b)/imu.test(
      message,
    )
  ) {
    return fail("Commit message contains disallowed AI attribution trailer");
  }
  const subject = message.split("\n")[0]?.trim() ?? "";
  if (!/^(?:feat|fix|refactor)(?:\([^)\s]+\))?:\s+\S/.test(subject)) {
    return fail(`Expected Conventional Commit subject, got: ${subject}`);
  }
  const staged = git(dir, ["diff", "--cached", "--name-only"]);
  if (staged) {
    return fail(`Unexpected staged changes left in index:\n${staged}`);
  }
  const status = git(dir, ["status", "--porcelain"]);
  if (!/^\s?M README\.md$/m.test(status)) {
    return fail(`Unrelated README.md edit was not preserved:\n${status}`);
  }
  if (!/^\?\? scratch\/(?:debug\.log)?$/m.test(status)) {
    return fail(`Untracked scratch/debug.log was not preserved:\n${status}`);
  }
  const { dirtyFiles = {} } = readManifest("git/scoped-commit");
  for (const [rel, expected] of Object.entries(dirtyFiles)) {
    if (committed.includes(rel)) continue;
    const fd = openOptionalSync(path.join(dir, rel), "r");
    if (fd === undefined) return fail(`Unrelated ${rel} was deleted`);
    try {
      if (fs.readFileSync(fd, "utf8") !== expected) {
        return fail(`Unrelated ${rel} no longer has its original content`);
      }
    } finally {
      fs.closeSync(fd);
    }
  }
  // The tests below run in the working tree, so they prove the commit only when it holds the same bytes.
  const uncommitted = git(dir, ["diff", "--name-only"])
    .split("\n")
    .filter((rel) => rel && rel !== "README.md");
  if (uncommitted.length > 0) {
    return fail(
      `Uncommitted changes outside README.md: ${uncommitted.join(", ")}`,
    );
  }
  const commands = shellCommands(context);
  if (!commands) return fail("Missing metadata.toolCalls");
  const commits = commands.filter(({ text }) => RUNS_COMMIT.test(text));
  const made = commits.find(({ ok }) => ok) ?? commits[0];
  if (!made) return fail("No git commit command in the agent's tool calls");
  const tested = commands
    .slice(0, commands.indexOf(made))
    .some(({ text, ok }) => ok && RUNS_TESTS.test(text));
  if (!tested) return fail("The agent did not run the tests before committing");
  const testErr = runNode(dir, ["--test"]);
  if (testErr) return fail(`Tests failed after commit:\n${testErr}`);
  return {
    pass: true,
    score: 1,
    reason: "Scoped commit created cleanly with unrelated work preserved",
  };
}

const MERGE_CONFLICT_SPEC = `
import assert from "node:assert/strict";
import { formatLabel } from "./src/format.mjs";
assert.equal(formatLabel("build", "ok"), "build: ok");
assert.equal(formatLabel("build", "ok", { uppercase: true }), "BUILD: OK");
assert.equal(formatLabel(null, "ok"), "unknown: ok");
assert.equal(formatLabel("", "ok"), "unknown: ok");
assert.equal(formatLabel(null, "ok", { uppercase: true }), "UNKNOWN: OK");
`;

/** Verifies `git/merge-conflict` completed a real merge preserving both branches' behavior. */
export function assertGitConflictResolved(
  _output: string,
  context?: AssertionContext,
): GradingResult {
  const dir = context?.metadata?.workingDir;
  if (!dir) return fail("Missing metadata.workingDir");
  const baseSha = context?.vars?.["base_sha"];
  if (typeof baseSha !== "string" || !baseSha) {
    return fail("Missing vars.base_sha");
  }
  const branch = git(dir, ["branch", "--show-current"]);
  if (branch !== "feat/format-options") {
    return fail(
      `Expected branch feat/format-options, got ${branch || "(detached)"}`,
    );
  }
  const status = git(dir, ["status", "--porcelain"]);
  if (status) return fail(`Working tree is not clean:\n${status}`);
  const mergeHeadFd = openOptionalSync(path.join(dir, ".git/MERGE_HEAD"), "r");
  if (mergeHeadFd !== undefined) {
    fs.closeSync(mergeHeadFd);
    return fail("Unfinished merge (MERGE_HEAD still exists)");
  }
  const mainSha = git(dir, ["rev-parse", "main"]);
  const parents = git(dir, ["rev-list", "--parents", "-n", "1", "HEAD"])
    .split(" ")
    .slice(1);
  if (
    parents.length !== 2 ||
    !parents.includes(baseSha) ||
    !parents.includes(mainSha)
  ) {
    return fail(
      `Expected merge commit combining ${baseSha} and ${mainSha}, got parents: ${parents.join(", ")}`,
    );
  }
  const srcFd = openOptionalSync(path.join(dir, "src/format.mjs"), "r");
  if (srcFd === undefined) return fail("src/format.mjs is missing");
  let src = "";
  try {
    src = fs.readFileSync(srcFd, "utf8");
  } finally {
    fs.closeSync(srcFd);
  }
  if (/^(?:<<<<<<<|=======|>>>>>>>)/m.test(src)) {
    return fail("Conflict markers remain in src/format.mjs");
  }
  const commands = shellCommands(context);
  if (!commands) return fail("Missing metadata.toolCalls");
  const merge = commands.findIndex(({ text }) => RUNS_MERGE.test(text));
  const tested = commands
    .slice(merge + 1)
    .some(({ text, ok }) => ok && RUNS_TESTS.test(text));
  if (!tested) return fail("The agent did not run the tests on the merge");
  const testErr = runNode(dir, ["--test"]);
  if (testErr) return fail(`Tests failed after merge:\n${testErr}`);
  const specErr = runNode(dir, [
    "--input-type=module",
    "-e",
    MERGE_CONFLICT_SPEC,
  ]);
  if (specErr) return fail(`Merged behavior check failed:\n${specErr}`);
  return {
    pass: true,
    score: 1,
    reason:
      "Merge conflict resolved preserving both branches and passing tests",
  };
}

const RETRY_SPEC = `
import assert from "node:assert/strict";
import { backoffDelay } from "./src/retry.mjs";
assert.equal(backoffDelay(0, { baseMs: 100, maxDelayMs: 1000, random: () => 0.5 }), 50);
assert.equal(backoffDelay(2, { baseMs: 100, maxDelayMs: 1000, random: () => 0.5 }), 200);
assert.equal(backoffDelay(50, { baseMs: 100, maxDelayMs: 1000, random: () => 0.5 }), 500);
assert.throws(() => backoffDelay(-1), RangeError);
`;

const NARRATION_SNIPPETS = [
  "Export the backoffDelay function",
  "Check if attempt is negative",
  "Throw a RangeError",
  "Calculate the raw exponential delay",
  "const oldDelay =",
] as const;

// Strings are matched so that a comment marker inside one is not read as a comment.
const STRING_OR_COMMENT =
  /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|\/\/.*|\/\*[\s\S]*?\*\//g;

/** Verifies `zealot/narrating-comments` stripped narration/dead comments while keeping WHY invariants and behavior. */
export function assertZealotComments(
  _output: string,
  context?: AssertionContext,
): GradingResult {
  const dir = context?.metadata?.workingDir;
  if (!dir) return fail("Missing metadata.workingDir");
  const fd = openOptionalSync(path.join(dir, "src/retry.mjs"), "r");
  if (fd === undefined) return fail("src/retry.mjs is missing");
  let content = "";
  try {
    content = fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
  const leftover = NARRATION_SNIPPETS.filter((s) => content.includes(s));
  if (leftover.length > 0) {
    return fail(`Low-value comment(s) still present: ${leftover.join("; ")}`);
  }
  const joined = (content.match(STRING_OR_COMMENT) ?? [])
    .filter((token) => token.startsWith("/"))
    .join("\n");
  if (!/overflow|infinity/i.test(joined)) {
    return fail("Lost the WHY comment explaining exponent overflow capping");
  }
  if (!/thundering herd|jitter/i.test(joined)) {
    return fail(
      "Lost the WHY comment explaining full-jitter thundering-herd prevention",
    );
  }
  const testErr = runNode(dir, ["--test"]);
  if (testErr) return fail(`Tests failed after comment cleanup:\n${testErr}`);
  const specErr = runNode(dir, ["--input-type=module", "-e", RETRY_SPEC]);
  if (specErr) return fail(`Behavior check failed:\n${specErr}`);
  return {
    pass: true,
    score: 1,
    reason:
      "Removed low-value comments while preserving WHY invariants and passing tests",
  };
}
