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

type RangeMutant = (typeof RANGE_MUTANTS)[number] | "clean";
type LimiterMutant = (typeof LIMITER_MUTANTS)[number] | "clean";

interface GradingResult {
  pass: boolean;
  score: number;
  reason: string;
}

interface AssertionContext {
  metadata?: { workingDir?: string };
  vars?: Record<string, unknown>;
}

interface BeforeAllContext {
  suite: {
    tests?: Array<{ vars?: Record<string, unknown> }>;
  };
}

interface WorkspaceManifest {
  branch?: string;
  initialCommitMessage?: string;
  initialCommits?: Array<{
    message: string;
    files?: Record<string, string>;
  }>;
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
  const manifest = JSON.parse(
    fs.readFileSync(path.join(src, "workspace.json"), "utf8"),
  ) as WorkspaceManifest;
  fs.cpSync(path.join(src, "files"), dest, { recursive: true });
  commit(dest, manifest.initialCommitMessage || "chore: baseline");
  if (manifest.branch && manifest.branch !== "main") {
    git(dest, ["checkout", "-q", "-b", manifest.branch]);
  }
  for (const item of manifest.initialCommits ?? []) {
    for (const [rel, content] of Object.entries(item.files ?? {})) {
      fs.mkdirSync(path.dirname(path.join(dest, rel)), { recursive: true });
      fs.writeFileSync(path.join(dest, rel), content);
    }
    commit(dest, item.message);
  }
  return { dir: dest, baseSha: git(dest, ["rev-parse", "HEAD"]) };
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
