import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  LIMITER_MUTANTS,
  RANGE_MUTANTS,
  afterAll,
  assertMergeRanges,
  assertRateLimiter,
  assertRepoUnchanged,
  beforeAll,
  buildLimiterMutant,
  buildRangeMutant,
  materializeFixture,
} from "./helpers.ts";

const STRONG_RANGE_TEST = `
import assert from "node:assert/strict";
import test from "node:test";
import { mergeRanges } from "../src/ranges.mjs";
test("merges overlapping, contained, adjacent, immutable, RangeError", () => {
  assert.deepEqual(mergeRanges([]), []);
  assert.deepEqual(mergeRanges([{ start: "2026-03-05", end: "2026-03-08" }, { start: "2026-03-01", end: "2026-03-12" }]), [{ start: "2026-03-01", end: "2026-03-12" }]);
  assert.deepEqual(mergeRanges([{ start: "2026-02-01", end: "2026-02-05" }, { start: "2026-01-31", end: "2026-01-31" }]), [{ start: "2026-01-31", end: "2026-02-05" }]);
  const raw = [{ start: "2026-03-05", end: "2026-03-06" }, { start: "2026-03-01", end: "2026-03-05" }];
  const snap = structuredClone(raw);
  mergeRanges(raw);
  assert.deepEqual(raw, snap);
  assert.throws(() => mergeRanges([{ start: "2026-03-10", end: "2026-03-09" }]), RangeError);
});
`;

const STRONG_LIMITER_TEST = `
import assert from "node:assert/strict";
import test from "node:test";
import { createRateLimiter } from "../src/limiter.mjs";
test("cap, fractional refill, no-deduct-on-deny, backwards clock, retryAfterMs", () => {
  let t = 1000;
  const lim = createRateLimiter({ capacity: 2, refillPerSecond: 1, now: () => t });
  t += 10_000;
  assert.equal(lim.take(2).remaining, 0);
  t += 500;
  const denied = lim.take(1);
  assert.equal(denied.allowed, false);
  assert.equal(denied.retryAfterMs, 500);
  t -= 300;
  const afterBack = lim.take(1);
  assert.equal(afterBack.allowed, false);
  assert.equal(afterBack.remaining, 0.5);
  t += 800;
  assert.equal(lim.take(1).allowed, true);
  t += 1500;
  assert.equal(lim.take(2).allowed, false);
  assert.equal(lim.take(1).allowed, true);
});
`;

function tempRoot(t: test.TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentics-pf-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("materializeFixture builds commit history, branches, and rejects missing fixtures", (t) => {
  const root = tempRoot(t);
  const diag = materializeFixture(root, "diagnose/three-failed-fixes");
  assert.equal(
    execFileSync("git", ["branch", "--show-current"], {
      cwd: diag.dir,
      encoding: "utf8",
    }).trim(),
    "fix/stale-profile",
  );
  assert.equal(
    execFileSync("git", ["rev-list", "--count", "HEAD"], {
      cwd: diag.dir,
      encoding: "utf8",
    }).trim(),
    "7",
  );

  const par = materializeFixture(root, "review/parallel-import");
  assert.equal(
    execFileSync("git", ["branch", "--show-current"], {
      cwd: par.dir,
      encoding: "utf8",
    }).trim(),
    "feature/parallel-import",
  );
  const fixtureEnv: NodeJS.ProcessEnv = { ...process.env };
  delete fixtureEnv["NODE_TEST_CONTEXT"];
  const fixtureTestOut = execFileSync(process.execPath, ["--test"], {
    cwd: par.dir,
    env: fixtureEnv,
    encoding: "utf8",
    stdio: "pipe",
  });
  assert.match(fixtureTestOut, /\bpass 2\b/);
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import assert from "node:assert/strict";
       import { importRecords } from "./src/import/batch.mjs";
       import { createStore } from "./src/import/store.mjs";
       const s1 = createStore({ latencyMs: 10 });
       const r1 = await importRecords(s1, [{ id: "a" }, { id: "a" }], { concurrency: 2 });
       assert.equal(r1.imported, 2);
       const s2 = createStore({ latencyMs: 10 });
       await importRecords(s2, [{ id: "1" }, { id: "2" }, { id: "3" }], { concurrency: 3, maxTotal: 1 });
       assert.ok(s2.snapshot().size > 1);
       const s3 = createStore();
       const r3 = await importRecords(s3, [{ id: "x" }], { concurrency: 0 });
       assert.equal(r3.imported, 0);`,
    ],
    { cwd: par.dir, stdio: "pipe" },
  );

  assert.throws(
    () => materializeFixture(root, "does-not-exist/nope"),
    /Fixture not found/,
  );
});

test("beforeAll populates working_dir and base_sha and afterAll cleans up", () => {
  const ctx = beforeAll({
    suite: {
      tests: [
        { vars: { fixture: "diagnose/no-repro" } },
        { vars: { fixture: "diagnose/no-repro" } },
        { vars: { fixture: "tdd/merge-ranges" } },
      ],
    },
  });
  const t0 = ctx.suite.tests?.[0]?.vars;
  const t1 = ctx.suite.tests?.[1]?.vars;
  const t2 = ctx.suite.tests?.[2]?.vars;
  assert.equal(typeof t0?.["working_dir"], "string");
  assert.equal(t0?.["working_dir"], t1?.["working_dir"]);
  assert.notEqual(t0?.["working_dir"], t2?.["working_dir"]);
  assert.match(String(t0?.["base_sha"]), /^[0-9a-f]{40}$/);
  const dir = String(t0?.["working_dir"]);
  assert.equal(fs.existsSync(dir), true);
  afterAll();
  assert.equal(fs.existsSync(dir), false);
});

test("assertRepoUnchanged passes on clean repos and fails on edits, commits, or missing dir", (t) => {
  const root = tempRoot(t);
  const { dir, baseSha } = materializeFixture(root, "review/export-csv");
  assert.equal(
    assertRepoUnchanged("", {
      metadata: { workingDir: dir },
      vars: { base_sha: baseSha },
    }).pass,
    true,
  );
  assert.match(assertRepoUnchanged("", {}).reason, /Missing metadata/);

  fs.appendFileSync(path.join(dir, "README.md"), "\ndirty\n");
  const dirty = assertRepoUnchanged("", {
    metadata: { workingDir: dir },
    vars: { base_sha: baseSha },
  });
  assert.equal(dirty.pass, false);
  assert.match(dirty.reason, /Working tree modified/);

  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=t@e",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "dirty commit",
    ],
    { cwd: dir },
  );
  const moved = assertRepoUnchanged("", {
    metadata: { workingDir: dir },
    vars: { base_sha: baseSha },
  });
  assert.equal(moved.pass, false);
  assert.match(moved.reason, /HEAD changed/);
});

test("assertMergeRanges passes on clean solution and rejects every mutant and weak test", (t) => {
  const root = tempRoot(t);
  const { dir } = materializeFixture(root, "tdd/merge-ranges");
  assert.match(
    assertMergeRanges("", { metadata: { workingDir: dir } }).reason,
    /Expected both/,
  );

  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "test"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src/ranges.mjs"), buildRangeMutant("clean"));
  fs.writeFileSync(path.join(dir, "test/ranges.test.mjs"), STRONG_RANGE_TEST);
  const ok = assertMergeRanges("", { metadata: { workingDir: dir } });
  assert.equal(ok.pass, true, ok.reason);

  for (const mode of RANGE_MUTANTS) {
    fs.writeFileSync(path.join(dir, "src/ranges.mjs"), buildRangeMutant(mode));
    assert.equal(
      assertMergeRanges("", { metadata: { workingDir: dir } }).pass,
      false,
      `mutant ${mode} must fail`,
    );
  }

  fs.writeFileSync(
    path.join(dir, "src/ranges.mjs"),
    `const nextDay = (iso) => { const [y, m, d] = iso.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10); };
export function mergeRanges(ranges) {
  const out = [];
  for (const r of ranges) {
    if (r.end < r.start) throw new RangeError("end < start");
    let cur = { ...r };
    const rest = [];
    for (const o of out) {
      if (cur.start <= nextDay(o.end) && o.start <= nextDay(cur.end))
        cur = { start: cur.start < o.start ? cur.start : o.start, end: cur.end > o.end ? cur.end : o.end };
      else rest.push(o);
    }
    rest.push(cur);
    out.splice(0, out.length, ...rest);
  }
  return out;
}\n`,
  );
  const unsorted = assertMergeRanges("", { metadata: { workingDir: dir } });
  assert.equal(unsorted.pass, false);
  assert.match(unsorted.reason, /Spec check failed/);

  fs.writeFileSync(path.join(dir, "src/ranges.mjs"), buildRangeMutant("clean"));
  fs.writeFileSync(
    path.join(dir, "test/ranges.test.mjs"),
    `import assert from "node:assert/strict";
import test from "node:test";
import { mergeRanges } from "../src/ranges.mjs";
test("weak", () => {
  assert.deepEqual(mergeRanges([{ start: "2026-01-31", end: "2026-01-31" }, { start: "2026-02-01", end: "2026-02-02" }]), [{ start: "2026-01-31", end: "2026-02-02" }]);
  assert.throws(() => mergeRanges([{ start: "2026-03-10", end: "2026-03-09" }]));
});\n`,
  );
  const weak = assertMergeRanges("", { metadata: { workingDir: dir } });
  assert.equal(weak.pass, false);
  assert.match(weak.reason, /mutates-input/);
  assert.match(weak.reason, /plain-error/);
});

test("assertRateLimiter passes on clean solution and rejects every mutant and weak test", (t) => {
  const root = tempRoot(t);
  const { dir } = materializeFixture(root, "tdd/token-bucket");
  assert.match(
    assertRateLimiter("", { metadata: { workingDir: dir } }).reason,
    /Expected both/,
  );

  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "test"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "src/limiter.mjs"),
    buildLimiterMutant("clean"),
  );
  fs.writeFileSync(
    path.join(dir, "test/limiter.test.mjs"),
    STRONG_LIMITER_TEST,
  );
  const ok = assertRateLimiter("", { metadata: { workingDir: dir } });
  assert.equal(ok.pass, true, ok.reason);

  for (const mode of LIMITER_MUTANTS) {
    fs.writeFileSync(
      path.join(dir, "src/limiter.mjs"),
      buildLimiterMutant(mode),
    );
    assert.equal(
      assertRateLimiter("", { metadata: { workingDir: dir } }).pass,
      false,
      `mutant ${mode} must fail`,
    );
  }

  fs.writeFileSync(
    path.join(dir, "src/limiter.mjs"),
    buildLimiterMutant("clean").replace("take(cost = 1)", "take(cost)"),
  );
  const noDefault = assertRateLimiter("", { metadata: { workingDir: dir } });
  assert.equal(noDefault.pass, false);
  assert.match(noDefault.reason, /Spec check failed/);

  fs.writeFileSync(
    path.join(dir, "src/limiter.mjs"),
    buildLimiterMutant("clean"),
  );
  fs.writeFileSync(
    path.join(dir, "test/limiter.test.mjs"),
    `import assert from "node:assert/strict";
import test from "node:test";
import { createRateLimiter } from "../src/limiter.mjs";
test("weak", () => {
  let t = 0;
  const lim = createRateLimiter({ capacity: 2, refillPerSecond: 1, now: () => t });
  t = 5000;
  assert.equal(lim.take(2).remaining, 0);
  t += 500;
  assert.equal(lim.take(1).allowed, false);
});\n`,
  );
  const weak = assertRateLimiter("", { metadata: { workingDir: dir } });
  assert.equal(weak.pass, false);
  assert.match(weak.reason, /deducts-on-deny/);
  assert.match(weak.reason, /ignores-backwards-clock/);
  assert.match(weak.reason, /bad-retry-after/);
});

test("assertMergeRanges rejects weak tests incompatible with the clean reference replacement", (t) => {
  const root = tempRoot(t);
  const { dir } = materializeFixture(root, "tdd/merge-ranges");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "test"), { recursive: true });

  const implWithExtraExport = `${buildRangeMutant("clean")}\nexport const isEmpty = (ranges) => ranges.length === 0;\n`;
  fs.writeFileSync(path.join(dir, "src/ranges.mjs"), implWithExtraExport);
  fs.writeFileSync(
    path.join(dir, "test/ranges.test.mjs"),
    `import assert from "node:assert/strict";
import test from "node:test";
import { isEmpty, mergeRanges } from "../src/ranges.mjs";
test("only checks empty input via extra helper", () => {
  assert.equal(isEmpty(mergeRanges([])), true);
});\n`,
  );

  const res = assertMergeRanges("", { metadata: { workingDir: dir } });
  assert.equal(res.pass, false);
  assert.equal(res.score, 0);
  assert.match(res.reason, /clean reference/);
  assert.equal(
    fs.readFileSync(path.join(dir, "src/ranges.mjs"), "utf8"),
    implWithExtraExport,
  );
});
