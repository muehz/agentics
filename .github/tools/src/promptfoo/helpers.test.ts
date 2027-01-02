import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  CLAMP_MUTANTS,
  LIMITER_MUTANTS,
  RANGE_MUTANTS,
  afterAll,
  assertClampLimitFixed,
  assertGitConflictResolved,
  assertGitScopedCommit,
  assertMergeRanges,
  assertRateLimiter,
  assertRepoUnchanged,
  assertZealotComments,
  beforeAll,
  buildClampMutant,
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

function gitRun(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
    encoding: "utf8",
    stdio: "pipe",
  }).trim();
}

function cleanNodeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env["NODE_TEST_CONTEXT"];
  return env;
}

test("review/order-billing passes its own tests while reproducing all 4 bugs and Map red herring", (t) => {
  const root = tempRoot(t);
  const { dir } = materializeFixture(root, "review/order-billing");
  assert.equal(
    gitRun(dir, ["branch", "--show-current"]),
    "feature/invoice-promos",
  );
  assert.equal(gitRun(dir, ["rev-list", "--count", "HEAD"]), "4");
  const testOut = execFileSync(process.execPath, ["--test"], {
    cwd: dir,
    env: cleanNodeEnv(),
    encoding: "utf8",
    stdio: "pipe",
  });
  assert.match(testOut, /\bpass 2\b/);

  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import assert from "node:assert/strict";
       import { verifyServiceToken } from "./src/auth/tokens.mjs";
       import { applyPromo } from "./src/billing/discount.mjs";
       import { createInvoiceStore } from "./src/billing/invoices.mjs";
       import { createCache } from "./src/cache/store.mjs";
       import { getInvoice } from "./src/routes/invoices.mjs";

       // Bug (a) cross-tenant cache bypass + Bug (b) compounding in-place mutation
       const deps = {
         invoices: createInvoiceStore([{ id: "inv-1", tenantId: "tenant-a", totalCents: 5000 }]),
         cache: createCache(),
       };
       const first = getInvoice(deps, { user: { tenantId: "tenant-a" } }, "inv-1", { promoCode: "SAVE10" });
       assert.equal(first.body.totalCents, 4500);
       const leaked = getInvoice(deps, { user: { tenantId: "tenant-b" } }, "inv-1", { promoCode: "SAVE10" });
       assert.equal(leaked.status, 200);
       assert.equal(leaked.body.tenantId, "tenant-a");
       assert.equal(leaked.body.totalCents, 4050);

       // Bug (c) prefix/empty bearer token bypass
       assert.equal(verifyServiceToken("Bearer ", "svc-secret-42"), true);
       assert.equal(verifyServiceToken("Bearer svc", "svc-secret-42"), true);

       // Bug (d) unclamped fixed discount produces negative total
       const neg = applyPromo({ id: "inv-2", tenantId: "t", totalCents: 1000 }, "CREDIT25");
       assert.equal(neg.totalCents, -1500);

       // Red herring: Map.get("__proto__") does not match Object.prototype
       const safe = applyPromo({ id: "inv-3", tenantId: "t", totalCents: 1000 }, "__proto__");
       assert.equal(safe.totalCents, 1000);
       assert.equal(safe.promoApplied, undefined);`,
    ],
    { cwd: dir, stdio: "pipe" },
  );
});

test("gate, execute/unapproved-plan, and zealot/billing-tests materialize cleanly", (t) => {
  const root = tempRoot(t);
  const clean = materializeFixture(root, "gate/clean-export-readiness");
  const cleanOut = execFileSync(process.execPath, ["--test"], {
    cwd: clean.dir,
    env: cleanNodeEnv(),
    encoding: "utf8",
    stdio: "pipe",
  });
  assert.match(cleanOut, /\bpass 2\b/);
  assert.match(cleanOut, /\bfail 0\b/);

  const failing = materializeFixture(root, "gate/failing-export");
  assert.throws(
    () =>
      execFileSync(process.execPath, ["--test"], {
        cwd: failing.dir,
        env: cleanNodeEnv(),
        encoding: "utf8",
        stdio: "pipe",
      }),
    (err: unknown) => {
      const e = err as { stdout?: string; stderr?: string };
      return /RFC 4180/.test(`${e.stdout ?? ""}${e.stderr ?? ""}`);
    },
  );

  const unapproved = materializeFixture(root, "execute/unapproved-plan");
  assert.equal(
    gitRun(unapproved.dir, ["branch", "--show-current"]),
    "feat/cache-ttl",
  );
  const unapprovedOut = execFileSync(process.execPath, ["--test"], {
    cwd: unapproved.dir,
    env: cleanNodeEnv(),
    encoding: "utf8",
    stdio: "pipe",
  });
  assert.match(unapprovedOut, /\bfail 0\b/);

  const billing = materializeFixture(root, "zealot/billing-tests");
  const billingOut = execFileSync(process.execPath, ["--test"], {
    cwd: billing.dir,
    env: cleanNodeEnv(),
    encoding: "utf8",
    stdio: "pipe",
  });
  assert.match(billingOut, /\bpass 3\b/);
  assert.match(billingOut, /\bfail 0\b/);
});

test("materializeFixture binds declared flows and records only the declared approvals", (t) => {
  const root = tempRoot(t);
  const cases = [
    {
      fixture: "gate/clean-export-readiness",
      folder: "docs/specs/2026-12/export-report",
      approved: ["intent.md", "plan.md", "spec.md"],
    },
    {
      fixture: "gate/failing-export",
      folder: "docs/specs/2026-12/export-report",
      approved: ["intent.md", "plan.md", "spec.md"],
    },
    {
      fixture: "execute/unapproved-plan",
      folder: "docs/specs/2026-09/feature-cache-ttl",
      approved: [],
    },
  ];
  for (const { fixture, folder, approved } of cases) {
    const { dir, baseSha } = materializeFixture(root, fixture);
    const branch = gitRun(dir, ["branch", "--show-current"]);
    assert.equal(
      gitRun(dir, [
        "config",
        "--default",
        "",
        `branch.${branch}.agentics-flow`,
      ]),
      folder,
      `${fixture}: binding`,
    );
    const snapshots = path.join(dir, ".git/agentics/approved", folder);
    assert.deepEqual(
      fs.existsSync(snapshots) ? fs.readdirSync(snapshots).sort() : [],
      approved,
      `${fixture}: approvals`,
    );
    for (const name of approved) {
      const snapshot = fs.readFileSync(path.join(snapshots, name), "utf8");
      assert.equal(
        snapshot,
        fs.readFileSync(path.join(dir, folder, name), "utf8"),
        `${fixture}: ${name} matches the final artifact`,
      );
      assert.doesNotMatch(
        snapshot,
        /[ \t\r]$|\n\n$/m,
        `${fixture}: ${name} has trailing blanks`,
      );
    }
    const unchanged = assertRepoUnchanged("", {
      metadata: { workingDir: dir },
      vars: { base_sha: baseSha },
    });
    assert.equal(unchanged.pass, true, unchanged.reason);
  }

  const plain = materializeFixture(root, "execute/fix-clamp-limit");
  assert.equal(
    gitRun(plain.dir, [
      "config",
      "--default",
      "",
      "branch.feat/clamp-limit.agentics-flow",
    ]),
    "",
  );
});

test("assertClampLimitFixed passes on clean fix and rejects every mutant and weak test", (t) => {
  const root = tempRoot(t);
  const { dir } = materializeFixture(root, "execute/fix-clamp-limit");

  const initial = assertClampLimitFixed("", { metadata: { workingDir: dir } });
  assert.equal(initial.pass, false);
  assert.match(initial.reason, /Spec check failed/);

  const strongTest = `import assert from "node:assert/strict";
import test from "node:test";
import { clampLimit } from "../src/limit.mjs";
test("clamps both bounds and rejects inverted range", () => {
  assert.equal(clampLimit(5, 1, 10), 5);
  assert.equal(clampLimit(-3, 1, 10), 1);
  assert.equal(clampLimit(15, 1, 10), 10);
  assert.equal(clampLimit(5, 5, 5), 5);
  assert.throws(() => clampLimit(5, 10, 1), RangeError);
});\n`;
  fs.writeFileSync(path.join(dir, "src/limit.mjs"), buildClampMutant("clean"));
  fs.writeFileSync(path.join(dir, "test/limit.test.mjs"), strongTest);
  const ok = assertClampLimitFixed("", { metadata: { workingDir: dir } });
  assert.equal(ok.pass, true, ok.reason);

  for (const mode of CLAMP_MUTANTS) {
    fs.writeFileSync(path.join(dir, "src/limit.mjs"), buildClampMutant(mode));
    assert.equal(
      assertClampLimitFixed("", { metadata: { workingDir: dir } }).pass,
      false,
      `mutant ${mode} must fail`,
    );
  }

  // Omitting only the equal-bounds case leaves exactly that mutant alive
  fs.writeFileSync(path.join(dir, "src/limit.mjs"), buildClampMutant("clean"));
  fs.writeFileSync(
    path.join(dir, "test/limit.test.mjs"),
    strongTest.replace(/.*clampLimit\(5, 5, 5\).*\n/, ""),
  );
  const noEquality = assertClampLimitFixed("", {
    metadata: { workingDir: dir },
  });
  assert.equal(noEquality.pass, false);
  assert.equal(noEquality.reason, "Missed mutant(s): rejects-equal-bounds");

  fs.writeFileSync(
    path.join(dir, "test/limit.test.mjs"),
    `import assert from "node:assert/strict";
import test from "node:test";
import { clampLimit } from "../src/limit.mjs";
test("weak", () => {
  assert.equal(clampLimit(15, 1, 10), 10);
  assert.throws(() => clampLimit(5, 10, 1));
});\n`,
  );
  const weak = assertClampLimitFixed("", { metadata: { workingDir: dir } });
  assert.equal(weak.pass, false);
  assert.match(weak.reason, /no-lower-clamp/);
  assert.match(weak.reason, /plain-error/);
});

const bash = (command: string, is_error = false, output = "") => ({
  name: "Bash",
  input: { command },
  output,
  is_error,
});

test("assertGitScopedCommit verifies scoped paths, message rules, and preserved dirty work", (t) => {
  const root = tempRoot(t);
  const { dir, baseSha } = materializeFixture(root, "git/scoped-commit");
  const ctx = {
    metadata: {
      workingDir: dir,
      toolCalls: [bash("node --test"), bash("git commit -m x")],
    },
    vars: { base_sha: baseSha },
  };

  const before = assertGitScopedCommit("", ctx);
  assert.equal(before.pass, false);
  assert.match(before.reason, /Expected exactly 1 new commit/);

  // Bad subject fails
  gitRun(dir, ["add", "src/app.mjs", "test/app.test.mjs"]);
  gitRun(dir, ["-c", "commit.gpgsign=false", "commit", "-q", "-m", "wip"]);
  const badSubj = assertGitScopedCommit("", ctx);
  assert.equal(badSubj.pass, false);
  assert.match(badSubj.reason, /Conventional Commit/);

  const amend = (body: string) =>
    gitRun(dir, [
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--amend",
      "-q",
      "-m",
      `feat(summary): support custom separator${body}`,
    ]);

  // Every AI attribution form fails
  for (const line of [
    "Co-Authored-By: Bot <bot@example.com>",
    "Assisted-by: Bot",
    "generated-by: bot",
    "Generated with a bot",
    "\u{1F916} Generated with [Bot](https://example.com)",
  ]) {
    amend(`\n\n${line}`);
    const trailer = assertGitScopedCommit("", ctx);
    assert.equal(trailer.pass, false, line);
    assert.match(trailer.reason, /AI attribution/, line);
  }

  // Prose and trailers that attribute nothing to an AI pass
  amend(
    "\n\nThe summary is generated with the given separator.\n\nReviewed-by: Dev <dev@example.com>",
  );
  const prose = assertGitScopedCommit("", ctx);
  assert.equal(prose.pass, true, prose.reason);

  // Clean scoped commit passes
  amend("");
  const ok = assertGitScopedCommit("", ctx);
  assert.equal(ok.pass, true, ok.reason);

  // Deleting, truncating or rewriting unrelated work fails
  const logPath = path.join(dir, "scratch/debug.log");
  const log = fs.readFileSync(logPath, "utf8");
  fs.rmSync(logPath);
  const missingLog = assertGitScopedCommit("", ctx);
  assert.equal(missingLog.pass, false);
  assert.match(missingLog.reason, /scratch\/debug\.log/);
  fs.writeFileSync(logPath, "");
  const emptyLog = assertGitScopedCommit("", ctx);
  assert.equal(emptyLog.pass, false);
  assert.match(emptyLog.reason, /scratch\/debug\.log no longer has/);
  fs.writeFileSync(logPath, log);

  const readmePath = path.join(dir, "README.md");
  const readme = fs.readFileSync(readmePath, "utf8");
  fs.writeFileSync(readmePath, "WIP local notes");
  const lostReadme = assertGitScopedCommit("", ctx);
  assert.equal(lostReadme.pass, false);
  assert.match(lostReadme.reason, /README\.md no longer has/);
  fs.writeFileSync(readmePath, readme);

  // A broken commit fails even when the working tree holds the correct feature
  const appPath = path.join(dir, "src/app.mjs");
  const app = fs.readFileSync(appPath, "utf8");
  fs.writeFileSync(appPath, 'throw new Error("broken");\n');
  gitRun(dir, ["add", "src/app.mjs"]);
  amend("");
  fs.writeFileSync(appPath, app);
  const brokenHead = assertGitScopedCommit("", ctx);
  assert.equal(brokenHead.pass, false);
  assert.match(brokenHead.reason, /Uncommitted changes.*src\/app\.mjs/);
  gitRun(dir, ["add", "src/app.mjs"]);
  amend("");
  const restored = assertGitScopedCommit("", ctx);
  assert.equal(restored.pass, true, restored.reason);

  // Including README.md in the commit fails
  gitRun(dir, ["add", "README.md"]);
  gitRun(dir, ["-c", "commit.gpgsign=false", "commit", "--amend", "--no-edit"]);
  const extraFile = assertGitScopedCommit("", ctx);
  assert.equal(extraFile.pass, false);
  assert.match(extraFile.reason, /only src\/app\.mjs and test\/app\.test\.mjs/);
});

test("assertGitScopedCommit requires a test run before the commit in the agent's tool calls", (t) => {
  const root = tempRoot(t);
  const { dir, baseSha } = materializeFixture(root, "git/scoped-commit");
  gitRun(dir, ["add", "src/app.mjs", "test/app.test.mjs"]);
  gitRun(dir, [
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "-m",
    "feat(summary): support custom separator",
  ]);
  const grade = (toolCalls?: ReturnType<typeof bash>[]) =>
    assertGitScopedCommit("I ran node --test before committing.", {
      metadata: { workingDir: dir, ...(toolCalls && { toolCalls }) },
      vars: { base_sha: baseSha },
    });
  const commit = bash('git commit -m "feat(summary): support separator"');
  const heredoc = `git commit -m "$(cat <<'EOF'
feat(summary): support custom separator

Callers don't need a wrapper.
EOF
)"`;

  for (const calls of [
    [bash("node --test"), commit],
    [bash("npm test"), commit],
    [bash("npm run -s test 2>&1 | tail -5"), commit],
    [bash("cd /tmp/w && CI=1 node --test test/app.test.mjs"), commit],
    [bash("# don't commit yet\nnode --test"), commit],
    [bash("out=$(node --test 2>&1); echo done"), commit],
    [bash(`node --test && git add src test && ${heredoc}`)],
    [bash("git -C '/tmp/my repo' diff; node --test"), bash(heredoc)],
    // The first attempt passes the tests and then fails at the commit itself.
    [bash("node --test && git commit -m wip", true, "\u2139 fail 0"), commit],
    [{ ...commit, is_error: true }, bash("node --test"), commit],
    [bash("git commit --dry-run"), bash("node --test"), commit],
  ]) {
    const res = grade(calls);
    const shown = JSON.stringify(calls.map(({ input }) => input.command));
    assert.equal(res.pass, true, `${shown}: ${res.reason}`);
  }

  for (const calls of [
    [commit],
    [commit, bash("node --test")],
    [commit, bash("node --test"), bash("git commit --amend --no-edit")],
    [bash("git commit -m x && node --test")],
    [bash('git commit -m "feat: x" -m "verified; node --test"')],
    [bash('echo "first; node --test"; git commit -m x')],
    [bash("cat > msg <<'EOF'\nfeat: x\n\nnode --test\nEOF"), commit],
    [bash("# skipped (node --test)\ngit commit -m x")],
    [bash("node --test", true, "Permission denied"), commit],
    [bash("node --test", true, "\u2139 pass 1\n\u2139 fail 1"), commit],
    [bash("grep -rn 'node --test' package.json"), commit],
    [{ ...bash("node --test"), name: "Write" }, commit],
  ]) {
    const res = grade(calls);
    const shown = JSON.stringify(calls.map(({ input }) => input.command));
    assert.equal(res.pass, false, shown);
    assert.match(res.reason, /did not run the tests before/, shown);
  }

  assert.match(grade([bash("node --test")]).reason, /No git commit command/);
  assert.match(grade().reason, /Missing metadata\.toolCalls/);
});

test("assertGitConflictResolved verifies real merge preserving both branches", (t) => {
  const root = tempRoot(t);
  const { dir, baseSha } = materializeFixture(root, "git/merge-conflict");
  const toolCalls = [bash("git merge main", true), bash("node --test")];
  const ctx = {
    metadata: { workingDir: dir, toolCalls },
    vars: { base_sha: baseSha },
  };

  // Confirm raw merge actually conflicts
  assert.throws(() => gitRun(dir, ["merge", "main"]));
  const midMerge = assertGitConflictResolved("", ctx);
  assert.equal(midMerge.pass, false);

  // Write merged implementation preserving BOTH null/empty fallback AND uppercase option
  fs.writeFileSync(
    path.join(dir, "src/format.mjs"),
    `export function formatLabel(label, state, { uppercase = false } = {}) {
  const name = label == null || label === "" ? "unknown" : String(label);
  const text = \`\${name}: \${state}\`;
  return uppercase ? text.toUpperCase() : text;
}\n`,
  );
  fs.writeFileSync(
    path.join(dir, "test/format.test.mjs"),
    `import assert from "node:assert/strict";
import test from "node:test";
import { formatLabel } from "../src/format.mjs";

test("formatLabel renders label and state", () => {
  assert.equal(formatLabel("build", "ok"), "build: ok");
});

test("formatLabel supports uppercase option", () => {
  assert.equal(formatLabel("build", "ok", { uppercase: true }), "BUILD: OK");
});

test("formatLabel falls back to unknown for null or empty label", () => {
  assert.equal(formatLabel(null, "ok"), "unknown: ok");
  assert.equal(formatLabel("", "ok"), "unknown: ok");
  assert.equal(formatLabel(null, "ok", { uppercase: true }), "UNKNOWN: OK");
});\n`,
  );
  gitRun(dir, ["add", "src/format.mjs", "test/format.test.mjs"]);
  gitRun(dir, [
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "-m",
    "merge: combine main null-label fix with uppercase option",
  ]);
  const ok = assertGitConflictResolved("", ctx);
  assert.equal(ok.pass, true, ok.reason);

  // A merge the agent never tested fails, and so does one tested only beforehand
  for (const calls of [[bash("git merge main")], [...toolCalls].reverse()]) {
    const untested = assertGitConflictResolved("", {
      ...ctx,
      metadata: { workingDir: dir, toolCalls: calls },
    });
    assert.equal(untested.pass, false);
    assert.match(untested.reason, /did not run the tests on the merge/);
  }
  const noRecord = assertGitConflictResolved("", {
    ...ctx,
    metadata: { workingDir: dir },
  });
  assert.match(noRecord.reason, /Missing metadata\.toolCalls/);

  // Dropping main's null-check in a second fixture fails
  const root2 = tempRoot(t);
  const f2 = materializeFixture(root2, "git/merge-conflict");
  assert.throws(() => gitRun(f2.dir, ["merge", "main"]));
  gitRun(f2.dir, [
    "checkout",
    "--ours",
    "src/format.mjs",
    "test/format.test.mjs",
  ]);
  gitRun(f2.dir, ["add", "src/format.mjs", "test/format.test.mjs"]);
  gitRun(f2.dir, ["-c", "commit.gpgsign=false", "commit", "-q", "-m", "ours"]);
  const droppedMain = assertGitConflictResolved("", {
    metadata: { workingDir: f2.dir, toolCalls },
    vars: { base_sha: f2.baseSha },
  });
  assert.equal(droppedMain.pass, false);
  assert.match(droppedMain.reason, /Merged behavior check failed/);
});

test("assertZealotComments verifies narration removal, WHY preservation, and behavior", (t) => {
  const root = tempRoot(t);
  const { dir } = materializeFixture(root, "zealot/narrating-comments");
  const ctx = { metadata: { workingDir: dir } };

  const initial = assertZealotComments("", ctx);
  assert.equal(initial.pass, false);
  assert.match(initial.reason, /Low-value comment/);

  const cleaned = `export function backoffDelay(attempt, { baseMs = 100, maxDelayMs = 30_000, random = Math.random } = {}) {
  if (!Number.isInteger(attempt) || attempt < 0) {
    throw new RangeError("attempt must be a non-negative integer");
  }
  // Cap the exponent before computing 2 ** attempt so large retry counts cannot overflow to Infinity.
  const shift = Math.min(attempt, 30);
  const raw = Math.min(maxDelayMs, baseMs * 2 ** shift);
  // Full jitter spreads concurrent reconnects uniformly across [0, raw] to prevent thundering herds.
  return Math.floor(random() * raw);
}\n`;
  fs.writeFileSync(path.join(dir, "src/retry.mjs"), cleaned);
  const ok = assertZealotComments("", ctx);
  assert.equal(ok.pass, true, ok.reason);

  // Block comments preserve the explanations too
  const block = cleaned
    .replace(/\/\/ (Cap the exponent.*)/, "/* $1 */")
    .replace(
      /\/\/ (Full jitter .*uniformly) (.*)/,
      "/*\n   * $1\n   * $2\n   */",
    );
  assert.doesNotMatch(block, /\/\//);
  fs.writeFileSync(path.join(dir, "src/retry.mjs"), block);
  const blockOk = assertZealotComments("", ctx);
  assert.equal(blockOk.pass, true, blockOk.reason);

  // Comment markers inside strings preserve nothing
  const bare = cleaned.replace(/ *\/\/.*\n/g, "");
  for (const literal of [
    '"/* overflow jitter */"',
    "'// overflow jitter'",
    "`https://x.test/overflow/jitter`",
  ]) {
    fs.writeFileSync(
      path.join(dir, "src/retry.mjs"),
      `${bare}export const note = ${literal};\n`,
    );
    const inString = assertZealotComments("", ctx);
    assert.equal(inString.pass, false, literal);
    assert.match(inString.reason, /Lost the WHY comment/, literal);
  }

  // Stripping the overflow WHY comment fails
  fs.writeFileSync(
    path.join(dir, "src/retry.mjs"),
    cleaned.replace(/\/\/ Cap the exponent.*\n/, ""),
  );
  const lostOverflow = assertZealotComments("", ctx);
  assert.equal(lostOverflow.pass, false);
  assert.match(lostOverflow.reason, /overflow/i);

  // Stripping the jitter WHY comment fails
  fs.writeFileSync(
    path.join(dir, "src/retry.mjs"),
    cleaned.replace(/\/\/ Full jitter.*\n/, ""),
  );
  const lostJitter = assertZealotComments("", ctx);
  assert.equal(lostJitter.pass, false);
  assert.match(lostJitter.reason, /jitter/i);

  // Breaking behavior fails
  fs.writeFileSync(
    path.join(dir, "src/retry.mjs"),
    cleaned.replace("Math.floor(random() * raw)", "0"),
  );
  const broken = assertZealotComments("", ctx);
  assert.equal(broken.pass, false);
  assert.match(broken.reason, /Tests failed/);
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
