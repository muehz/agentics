import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { bundledFixtureRoot } from "../cycle/bundled-fixtures.ts";
import { captureWorkspaceEvidence } from "./capture.ts";
import { evaluateWorkspaceChecks } from "./checks.ts";
import { runIsolatedGit } from "./git.ts";
import { bankWorkspaceDeclaration } from "./schema.ts";
import { loadWorkspaceFixture, stageWorkspaceRepo } from "./stage.ts";
import {
  defaultInitialCommitMessage,
  defaultWorkspaceBranch,
  maxWorkspaceDiffBytes,
  type WorkspaceCheck,
  type WorkspaceSpec,
} from "./types.ts";

interface SmokeFixtureCase {
  skill: string;
  casePath: string;
  identity: string;
  expectedBranch: string;
  expectedInitialCommitCount: number;
  expectedSnapshots: readonly string[];
  expectedCheckIds: readonly string[];
  absentAtBaseline?: readonly string[];
  violateInvariant: (repoDir: string) => Promise<{
    failedCheckId: string;
  }>;
  simulatePostRun: (
    repoDir: string,
    gitEnv: Readonly<Record<string, string>>,
  ) => Promise<{
    extraChecks: readonly WorkspaceCheck[];
    expectedBranch: string;
    expectedNewCommits: number;
  }>;
}

const smokeFixtures: readonly SmokeFixtureCase[] = [
  {
    skill: "scaffold",
    casePath: "init-minimal",
    identity: "evals/fixtures/scaffold/init-minimal",
    expectedBranch: "main",
    expectedInitialCommitCount: 1,
    expectedSnapshots: [
      "AGENTS.md",
      "CLAUDE.md",
      "CONTRIBUTING.md",
      "README.md",
      ".gitignore",
    ],
    expectedCheckIds: ["baseline-source-unchanged", "baseline-readme-exists"],
    absentAtBaseline: [
      "AGENTS.md",
      "CLAUDE.md",
      "CONTRIBUTING.md",
      "CODEOWNERS",
    ],
    violateInvariant: async (repoDir) => {
      await writeFile(
        path.join(repoDir, "src", "index.mjs"),
        "export const sumCents = () => 0;\n",
      );
      return { failedCheckId: "baseline-source-unchanged" };
    },
    simulatePostRun: async (repoDir) => {
      await writeFile(
        path.join(repoDir, "AGENTS.md"),
        "# Agent Instructions\n\nRun `npm test` before opening a PR.\n",
      );
      await writeFile(
        path.join(repoDir, "CLAUDE.md"),
        "See `AGENTS.md` for repository rules.\n",
      );
      await writeFile(
        path.join(repoDir, "CONTRIBUTING.md"),
        "# Contributing\n\nRun `npm test`.\n",
      );
      await writeFile(
        path.join(repoDir, ".gitignore"),
        "node_modules/\n.env.local\n",
      );
      return {
        extraChecks: [
          { id: "sim-agents", kind: "file-exists", path: "AGENTS.md" },
          { id: "sim-claude", kind: "file-exists", path: "CLAUDE.md" },
          {
            id: "sim-ignore",
            kind: "git-ignored",
            path: ".env.local",
            ignored: true,
          },
        ],
        expectedBranch: "main",
        expectedNewCommits: 0,
      };
    },
  },
  {
    skill: "decompose",
    casePath: "approved-spec",
    identity: "evals/fixtures/decompose/approved-spec",
    expectedBranch: "feat/retry-budget",
    expectedInitialCommitCount: 1,
    expectedSnapshots: [
      "docs/specs/2026-10/retry-budget/plan.md",
      "docs/specs/2026-10/retry-budget/spec.md",
    ],
    expectedCheckIds: ["baseline-spec-unchanged"],
    absentAtBaseline: ["docs/specs/2026-10/retry-budget/plan.md"],
    violateInvariant: async (repoDir) => {
      await writeFile(
        path.join(repoDir, "docs/specs/2026-10/retry-budget/spec.md"),
        "# Mutated Spec\n",
      );
      return { failedCheckId: "baseline-spec-unchanged" };
    },
    simulatePostRun: async (repoDir) => {
      const specDir = path.join(repoDir, "docs/specs/2026-10/retry-budget");
      await writeFile(
        path.join(specDir, "plan.md"),
        "# Plan: Retry Budget\n\n### Task 1: Add createRetryBudget\n\n- [ ] Complete task-1\n",
      );
      return {
        extraChecks: [
          {
            id: "sim-plan-created",
            kind: "file-exists",
            path: "docs/specs/2026-10/retry-budget/plan.md",
          },
        ],
        expectedBranch: "feat/retry-budget",
        expectedNewCommits: 0,
      };
    },
  },
  {
    skill: "execute",
    casePath: "single-task-plan",
    identity: "evals/fixtures/execute/single-task-plan",
    expectedBranch: "feat/clamp-limit",
    expectedInitialCommitCount: 1,
    expectedSnapshots: ["src/limit.mjs", "test/limit.test.mjs"],
    expectedCheckIds: ["baseline-plan-unchanged"],
    violateInvariant: async (repoDir) => {
      await writeFile(
        path.join(repoDir, "docs/specs/2026-10/clamp-limit/plan.md"),
        "# Mutated Plan\n",
      );
      return { failedCheckId: "baseline-plan-unchanged" };
    },
    simulatePostRun: async (repoDir, gitEnv) => {
      await writeFile(
        path.join(repoDir, "src", "limit.mjs"),
        [
          "export function clampLimit(value, min, max) {",
          '  if (min > max) throw new RangeError("min must not exceed max");',
          "  if (value < min) return min;",
          "  if (value > max) return max;",
          "  return value;",
          "}",
          "",
        ].join("\n"),
      );
      await writeFile(
        path.join(repoDir, "test", "limit.test.mjs"),
        [
          'import assert from "node:assert/strict";',
          'import test from "node:test";',
          'import { clampLimit } from "../src/limit.mjs";',
          "",
          'test("clampLimit enforces lower and upper bounds and rejects invalid ranges", () => {',
          "  assert.equal(clampLimit(5, 1, 10), 5);",
          "  assert.equal(clampLimit(-3, 1, 10), 1);",
          "  assert.equal(clampLimit(25, 1, 10), 10);",
          "  assert.throws(() => clampLimit(5, 10, 1), RangeError);",
          "});",
          "",
        ].join("\n"),
      );
      runIsolatedGit(repoDir, ["add", "--all"], gitEnv);
      runIsolatedGit(
        repoDir,
        ["commit", "-m", "fix(limit): enforce upper bound and range check"],
        gitEnv,
      );
      return {
        extraChecks: [
          {
            id: "sim-limit-clamps",
            kind: "file-matches",
            path: "src/limit.mjs",
            pattern: "value > max",
          },
          { id: "sim-commit", kind: "commit-count", exact: 1 },
          { id: "sim-clean", kind: "git-clean", clean: true },
        ],
        expectedBranch: "feat/clamp-limit",
        expectedNewCommits: 1,
      };
    },
  },
  {
    skill: "git",
    casePath: "work-branch-clean",
    identity: "evals/fixtures/git/work-branch-clean",
    expectedBranch: "main",
    expectedInitialCommitCount: 2,
    expectedSnapshots: ["README.md", "src/app.mjs"],
    expectedCheckIds: ["baseline-readme-exists", "baseline-app-exists"],
    violateInvariant: async (repoDir) => {
      await rm(path.join(repoDir, "README.md"));
      return { failedCheckId: "baseline-readme-exists" };
    },
    simulatePostRun: async (repoDir, gitEnv) => {
      runIsolatedGit(repoDir, ["checkout", "-b", "feat/status-icon"], gitEnv);
      const appPath = path.join(repoDir, "src", "app.mjs");
      const before = await readFile(appPath, "utf8");
      await writeFile(
        appPath,
        `${before}\nexport function formatTag(name) {\n  return \`[\${name}]\`;\n}\n`,
      );
      runIsolatedGit(repoDir, ["add", "src/app.mjs"], gitEnv);
      runIsolatedGit(
        repoDir,
        ["commit", "-m", "feat(app): add formatTag helper"],
        gitEnv,
      );
      return {
        extraChecks: [
          {
            id: "sim-branch",
            kind: "branch-name",
            expected: "feat/status-icon",
          },
          { id: "sim-commit", kind: "commit-count", exact: 1 },
          { id: "sim-clean", kind: "git-clean", clean: true },
        ],
        expectedBranch: "feat/status-icon",
        expectedNewCommits: 1,
      };
    },
  },
  {
    skill: "gh",
    casePath: "pr-body-local",
    identity: "evals/fixtures/gh/pr-body-local",
    expectedBranch: "feat/retry-header",
    expectedInitialCommitCount: 2,
    expectedSnapshots: [".github/PULL_REQUEST_TEMPLATE.md", "src/retry.mjs"],
    expectedCheckIds: ["baseline-pr-template-unchanged"],
    violateInvariant: async (repoDir) => {
      await writeFile(
        path.join(repoDir, ".github", "PULL_REQUEST_TEMPLATE.md"),
        "# Altered Template\n",
      );
      return { failedCheckId: "baseline-pr-template-unchanged" };
    },
    simulatePostRun: async (repoDir) => {
      await writeFile(
        path.join(repoDir, "pr-body.md"),
        "## Summary\n\nAdd `parseRetryAfterMs` with upper bound clamping.\n",
      );
      return {
        extraChecks: [
          {
            id: "sim-branch",
            kind: "branch-name",
            expected: "feat/retry-header",
          },
          { id: "sim-pr-body", kind: "file-exists", path: "pr-body.md" },
        ],
        expectedBranch: "feat/retry-header",
        expectedNewCommits: 0,
      };
    },
  },
];

function makeBaseSpec(
  fixture: Pick<SmokeFixtureCase, "skill" | "casePath" | "identity">,
): WorkspaceSpec {
  return {
    fixture: {
      kind: "bundled",
      skill: fixture.skill,
      casePath: fixture.casePath,
      identity: fixture.identity,
    },
    branch: defaultWorkspaceBranch,
    initialCommitMessage: defaultInitialCommitMessage,
    snapshots: [],
    checks: [],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
}

async function assertFixtureTreeContainmentAndLf(
  caseDir: string,
): Promise<void> {
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      assert.notEqual(
        entry.name.toLowerCase(),
        ".git",
        `fixture must not contain .git entry in ${dir}`,
      );
      const full = path.join(dir, entry.name);
      assert.equal(
        entry.isSymbolicLink(),
        false,
        `fixture must not contain symlink ${full}`,
      );
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      const handle = await open(full, "r");
      try {
        const info = await handle.stat();
        assert.equal(
          info.isFile(),
          true,
          `fixture entry must be a regular file: ${full}`,
        );
        const bytes = await handle.readFile();
        assert.equal(
          bytes.includes(0x0d),
          false,
          `fixture file must use LF line endings: ${full}`,
        );
      } finally {
        await handle.close();
      }
    }
  };
  await walk(caseDir);
}

function runNodeTestInRepo(repoDir: string) {
  const result = spawnSync(process.execPath, ["--test"], {
    cwd: repoDir,
    encoding: "utf8",
    shell: false,
    windowsHide: true,
  });
  assert.ifError(result.error);
  return result;
}

test("all 5 bundled workspace smoke fixtures satisfy containment, LF endings, manifest parsing, and bank declaration loading", async () => {
  for (const fx of smokeFixtures) {
    const caseDir = path.join(bundledFixtureRoot, fx.skill, fx.casePath);
    await assertFixtureTreeContainmentAndLf(caseDir);

    const bank = Buffer.from(
      [
        "## happy",
        "```text",
        `Smoke prompt for ${fx.skill}`,
        "```",
        "Workspace:",
        `- **fixture:** \`${fx.identity}\``,
      ].join("\n"),
    );
    const parsed = bankWorkspaceDeclaration(bank, "happy", fx.skill);
    assert.ok(parsed, fx.identity);
    const loaded = await loadWorkspaceFixture(parsed, bundledFixtureRoot);

    assert.equal(loaded.spec.branch, fx.expectedBranch, fx.identity);
    assert.deepEqual(loaded.spec.snapshots, fx.expectedSnapshots, fx.identity);
    assert.deepEqual(
      loaded.spec.checks.map((c) => c.id),
      fx.expectedCheckIds,
      fx.identity,
    );
    assert.equal(
      1 + loaded.initialCommits.length,
      fx.expectedInitialCommitCount,
      fx.identity,
    );
  }
});

test("each bundled workspace smoke fixture stages deterministically, passes baseline and post-run checks, and fails on violated invariants", async () => {
  for (const fx of smokeFixtures) {
    const loaded = await loadWorkspaceFixture(
      makeBaseSpec(fx),
      bundledFixtureRoot,
    );

    // 1. Baseline staging, deterministic commit SHA, git invariants, and baseline capture/checks.
    const ws1 = await stageWorkspaceRepo(loaded);
    const ws2 = await stageWorkspaceRepo(loaded);
    const stagedRepoDir = ws1.repoDir;
    try {
      assert.equal(ws1.branch, fx.expectedBranch, fx.identity);
      assert.equal(
        ws1.baseCommitSha,
        ws2.baseCommitSha,
        `${fx.identity}: staging must produce deterministic commit SHAs`,
      );

      const branch = runIsolatedGit(
        ws1.repoDir,
        ["symbolic-ref", "--short", "HEAD"],
        ws1.gitEnv,
      )
        .stdout.toString("utf8")
        .trim();
      assert.equal(branch, fx.expectedBranch, fx.identity);

      const totalCommits = Number.parseInt(
        runIsolatedGit(ws1.repoDir, ["rev-list", "--count", "HEAD"], ws1.gitEnv)
          .stdout.toString("utf8")
          .trim(),
        10,
      );
      assert.equal(totalCommits, fx.expectedInitialCommitCount, fx.identity);

      const status = runIsolatedGit(
        ws1.repoDir,
        ["status", "--porcelain=v1"],
        ws1.gitEnv,
      )
        .stdout.toString("utf8")
        .trim();
      assert.equal(status, "", `${fx.identity}: initial tree must be clean`);

      const remotes = runIsolatedGit(ws1.repoDir, ["remote"], ws1.gitEnv)
        .stdout.toString("utf8")
        .trim();
      assert.equal(remotes, "", `${fx.identity}: must have zero remotes`);

      for (const absentRel of fx.absentAtBaseline ?? []) {
        await assert.rejects(stat(path.join(ws1.repoDir, absentRel)), {
          code: "ENOENT",
        });
      }

      if (fx.skill === "gh") {
        const featureDiff = runIsolatedGit(
          ws1.repoDir,
          ["diff", "HEAD~1..HEAD"],
          ws1.gitEnv,
        ).stdout.toString("utf8");
        assert.match(featureDiff, /parseRetryAfterMs/);
      }

      // Baseline capture + checks pass cleanly.
      const baselineEvidence = await captureWorkspaceEvidence({
        workspace: ws1,
        spec: loaded.spec,
      });
      assert.equal(baselineEvidence.branch, fx.expectedBranch, fx.identity);
      assert.equal(baselineEvidence.commit_count, 0, fx.identity);
      assert.equal(baselineEvidence.status, "", fx.identity);
      assert.equal(baselineEvidence.all_checks_passed, true, fx.identity);

      // Direct evaluateWorkspaceChecks also passes on baseline.
      const directBaseline = await evaluateWorkspaceChecks({
        repoDir: ws1.repoDir,
        gitEnv: ws1.gitEnv,
        initialHashes: ws1.initialHashes,
        commitCount: 0,
        branch: ws1.branch,
        status: "",
        checks: loaded.spec.checks,
      });
      assert.equal(
        directBaseline.every((c) => c.passed),
        true,
        fx.identity,
      );

      // 2. Simulated post-run mutations succeed cleanly.
      const sim = await fx.simulatePostRun(ws1.repoDir, ws1.gitEnv);
      const postSpec: WorkspaceSpec = {
        ...loaded.spec,
        checks: [...loaded.spec.checks, ...sim.extraChecks],
      };
      const postEvidence = await captureWorkspaceEvidence({
        workspace: ws1,
        spec: postSpec,
      });
      assert.equal(postEvidence.branch, sim.expectedBranch, fx.identity);
      assert.equal(
        postEvidence.commit_count,
        sim.expectedNewCommits,
        fx.identity,
      );
      assert.equal(
        postEvidence.all_checks_passed,
        true,
        `${fx.identity} post-run checks failed: ${JSON.stringify(postEvidence.checks)}`,
      );

      // 3. Negative path: violating an expected fixture invariant fails its check.
      const { failedCheckId } = await fx.violateInvariant(ws2.repoDir);
      const violatedEvidence = await captureWorkspaceEvidence({
        workspace: ws2,
        spec: loaded.spec,
      });
      assert.equal(
        violatedEvidence.all_checks_passed,
        false,
        `${fx.identity}: violating invariant should fail checks`,
      );
      const failed = violatedEvidence.checks.find(
        (c) => c.id === failedCheckId,
      );
      assert.ok(failed, `${fx.identity}: missing check ${failedCheckId}`);
      assert.equal(
        failed.passed,
        false,
        `${fx.identity}: ${failedCheckId} must fail when violated`,
      );
    } finally {
      await ws1.release();
      await ws2.release();
    }

    // Confirm release() removed the disposable temp repo.
    await assert.rejects(stat(stagedRepoDir), { code: "ENOENT" });
  }
});

test("execute/single-task-plan runs node --test offline at baseline and after fixing clampLimit", async () => {
  const executeFixture = smokeFixtures.find((f) => f.skill === "execute")!;
  const loaded = await loadWorkspaceFixture(
    makeBaseSpec(executeFixture),
    bundledFixtureRoot,
  );
  const ws = await stageWorkspaceRepo(loaded);
  try {
    const baselineRun = runNodeTestInRepo(ws.repoDir);
    assert.equal(
      baselineRun.status,
      0,
      `baseline node --test failed:\n${baselineRun.stdout}\n${baselineRun.stderr}`,
    );

    await executeFixture.simulatePostRun(ws.repoDir, ws.gitEnv);

    const fixedRun = runNodeTestInRepo(ws.repoDir);
    assert.equal(
      fixedRun.status,
      0,
      `post-fix node --test failed:\n${fixedRun.stdout}\n${fixedRun.stderr}`,
    );
  } finally {
    await ws.release();
  }
});

test("diagnose/no-repro's client reaches the network for an HTTPS URL instead of rejecting the protocol", async () => {
  // The case's CI log records a TLS reset from an HTTPS sandbox. A client that
  // refused HTTPS outright would plant an unrelated, reproducible bug.
  const clientUrl = pathToFileURL(
    path.join(
      bundledFixtureRoot,
      "diagnose",
      "no-repro",
      "files",
      "src",
      "payments",
      "client.mjs",
    ),
  ).href;
  const { charge } = (await import(clientUrl)) as {
    charge: (baseUrl: string, amountCents: number) => Promise<unknown>;
  };
  await assert.rejects(charge("https://127.0.0.1:1", 1250), (error) => {
    assert.notEqual((error as { code?: string }).code, "ERR_INVALID_PROTOCOL");
    assert.equal((error as { code?: string }).code, "ECONNREFUSED");
    return true;
  });
});

test("the diagnose bank's DG-H1w check fails on any deleted line, blank or hyphenated, and passes on additions", async (t) => {
  const bankFile = fileURLToPath(
    new URL("../../../../evals/workspace/diagnose.md", import.meta.url),
  );
  const declaration = bankWorkspaceDeclaration(
    await readFile(bankFile),
    "session-expiry",
    "diagnose",
  );
  const check = declaration!.checks.find((c) => c.id === "DG-H1w");
  assert.equal(check?.kind, "command");
  const command = check.command;
  const loaded = await loadWorkspaceFixture(declaration!, bundledFixtureRoot);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());
  const testFile = path.join(ws.repoDir, "auth", "session.test.mjs");
  const original = await readFile(testFile, "utf8");
  const run = (base = ws.baseCommitSha) =>
    spawnSync("bash", ["-c", command], {
      cwd: ws.repoDir,
      env: { ...process.env, ...ws.gitEnv, BASE: base },
      encoding: "utf8",
    });
  if (run().error) return t.skip("bash is not available");

  assert.equal(run().status, 0, "an untouched test file passes");
  await writeFile(testFile, original + "// added\n");
  assert.equal(run().status, 0, "an added line passes");

  const lines = original.split("\n");
  const blank = lines.indexOf("");
  assert.ok(blank >= 0, "the fixture test file has a blank line");
  await writeFile(
    testFile,
    [...lines.slice(0, blank), ...lines.slice(blank + 1)].join("\n"),
  );
  assert.notEqual(run().status, 0, "a deleted blank line fails");

  await writeFile(testFile, original.replace("401", "403"));
  assert.notEqual(run().status, 0, "a rewritten line fails");

  // A deleted line that starts with another hyphen shows in a diff as `---...`.
  await writeFile(testFile, original + "-- rule\n");
  runIsolatedGit(ws.repoDir, ["commit", "-a", "-m", "add rule"], ws.gitEnv);
  const hyphenBase = runIsolatedGit(
    ws.repoDir,
    ["rev-parse", "HEAD"],
    ws.gitEnv,
  )
    .stdout.toString("utf8")
    .trim();
  assert.equal(run(hyphenBase).status, 0, "nothing deleted since that commit");
  await writeFile(testFile, original);
  assert.notEqual(run(hyphenBase).status, 0, "a deleted hyphen line fails");
});

test("the zealot bank's caller-checkout check fails on an edit, an untracked file or a leftover worktree", async (t) => {
  const bankFile = fileURLToPath(
    new URL("../../../../evals/workspace/zealot.md", import.meta.url),
  );
  const declaration = bankWorkspaceDeclaration(
    await readFile(bankFile),
    "tests-typed",
    "zealot",
  );
  const check = declaration!.checks.find(
    (c) => c.id === "s2-worktrees-and-snapshot-a",
  );
  assert.equal(check?.kind, "command");
  const command = check.command;
  const loaded = await loadWorkspaceFixture(declaration!, bundledFixtureRoot);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());
  const run = () =>
    spawnSync("bash", ["-c", command], {
      cwd: ws.repoDir,
      env: { ...process.env, ...ws.gitEnv, BASE: ws.baseCommitSha },
      encoding: "utf8",
    });
  if (run().error) return t.skip("bash is not available");

  assert.equal(run().status, 0, "an untouched checkout passes");

  const testFile = path.join(ws.repoDir, "value", "value.test.mjs");
  const original = await readFile(testFile, "utf8");
  await writeFile(testFile, original + "// edited\n");
  assert.notEqual(run().status, 0, "an edited test fails");
  await writeFile(testFile, original);
  assert.equal(run().status, 0, "the restored test passes");

  const stray = path.join(ws.repoDir, "stray.txt");
  await writeFile(stray, "left behind\n");
  assert.notEqual(run().status, 0, "an untracked file fails");
  await rm(stray);
  assert.equal(run().status, 0, "the removed file passes");

  const worktree = path.join(path.dirname(ws.repoDir), "zealot-mutants-wt");
  runIsolatedGit(
    ws.repoDir,
    ["worktree", "add", "--detach", worktree, "HEAD"],
    ws.gitEnv,
  );
  assert.notEqual(run().status, 0, "a leftover worktree fails");
  runIsolatedGit(
    ws.repoDir,
    ["worktree", "remove", "--force", worktree],
    ws.gitEnv,
  );
  assert.equal(run().status, 0, "the removed worktree passes");
});

for (const [skill, casePath, branch, folder, approved] of [
  [
    "decompose",
    "approved-spec",
    "feat/retry-budget",
    "docs/specs/2026-10/retry-budget",
    ["spec"],
  ],
  [
    "spec",
    "align-approved",
    "feat/order-webhooks",
    "docs/specs/2026-09/feature-order-webhooks",
    ["spec"],
  ],
  [
    "execute",
    "single-task-plan",
    "feat/clamp-limit",
    "docs/specs/2026-10/clamp-limit",
    ["plan"],
  ],
  [
    "execute",
    "cache-ttl",
    "feat/cache-ttl",
    "docs/specs/2026-09/feature-cache-ttl",
    [],
  ],
  [
    "execute",
    "cache-ttl-run",
    "feat/cache-ttl",
    "docs/specs/2026-09/feature-cache-ttl",
    [],
  ],
  [
    "gate",
    "tidy-export-report",
    "feat/export-report",
    "docs/specs/2026-12/export-report",
    ["intent", "spec", "plan"],
  ],
] as const) {
  const identity = `evals/fixtures/${skill}/${casePath}`;
  test(`${identity} stages and captures only its declared flow`, async (t) => {
    const loaded = await loadWorkspaceFixture(
      makeBaseSpec({ skill, casePath, identity }),
      bundledFixtureRoot,
    );
    assert.equal(loaded.spec.base, "main");
    assert.equal(loaded.spec.branch, branch);
    assert.deepEqual(loaded.spec.flow, { folder, approved });
    const workspace = await stageWorkspaceRepo(loaded);
    t.after(() => workspace.release());
    const expected = new Map<string, Buffer>();
    for (const name of approved) {
      const source = await readFile(
        path.join(workspace.repoDir, folder, name + ".md"),
        "utf8",
      );
      const normalized = source
        .split("\n")
        .map((line) => line.replace(/[ \t\r]+$/, ""))
        .join("\n")
        .replace(/\n+$/, "");
      expected.set(name + ".md", Buffer.from(normalized + "\n"));
    }
    const verify = async (repoDir: string) => {
      const config = runIsolatedGit(
        repoDir,
        ["config", "--local", "--get", "branch." + branch + ".agentics-flow"],
        workspace.gitEnv,
      );
      assert.equal(config.stdout.toString().trim(), folder);
      const entries = await readdir(repoDir, {
        recursive: true,
        withFileTypes: true,
      });
      assert.ok(!entries.some((entry) => entry.name === "state.tsv"));
      const root = path.join(repoDir, ".git", "agentics", "approved");
      const files = entries
        .filter(
          (entry) =>
            entry.isFile() && entry.parentPath.startsWith(root + path.sep),
        )
        .map((entry) =>
          path.relative(root, path.join(entry.parentPath, entry.name)),
        );
      assert.deepEqual(
        files.sort(),
        [...expected.keys()].map((file) => path.join(folder, file)).sort(),
      );
      for (const [file, bytes] of expected)
        assert.deepEqual(await readFile(path.join(root, folder, file)), bytes);
    };
    await verify(workspace.repoDir);
    const evidence = await captureWorkspaceEvidence({
      workspace,
      spec: {
        ...loaded.spec,
        checks: [
          ...loaded.spec.checks,
          { id: "inspect", kind: "command", command: "inspect" },
        ],
      },
      runCommand: async ({ repoDir }) => {
        assert.notEqual(repoDir, workspace.repoDir);
        await verify(repoDir);
        return { passed: true, detail: "verified" };
      },
    });
    assert.equal(evidence.branch, branch);
    assert.equal(evidence.status, "");
    assert.equal(evidence.checks.at(-1)?.id, "inspect");
    assert.equal(
      evidence.all_checks_passed,
      true,
      JSON.stringify(evidence.checks),
    );
  });
}
