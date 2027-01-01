import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { Scorecard } from "../results/scorecard.ts";
import { prepareGradingEvidence } from "../run/grading-evidence.ts";
import {
  captureWorkspaceEvidence,
  parseUntrackedListZ,
  persistWorkspaceEvidence,
  workspaceSummaryObject,
} from "./capture.ts";
import {
  applyDecidedAssertions,
  evaluateWorkspaceChecks,
  workspaceClaimError,
} from "./checks.ts";
import {
  buildIsolatedGitConfig,
  checkGitIgnoredBatch,
  detectRepoFileMode,
  resolveTrustedGitExecutable,
  runIsolatedGit,
  sanitizeAbsolutePathEnv,
} from "./git.ts";
import { bankWorkspaceDeclaration } from "./schema.ts";
import {
  loadWorkspaceFixture,
  seedFlowSnapshots,
  stageWorkspaceRepo,
} from "./stage.ts";
import {
  defaultInitialCommitMessage,
  defaultWorkspaceBranch,
  maxWorkspaceDiffBytes,
  maxWorkspaceFileBytes,
  maxWorkspaceUntrackedFileBytes,
  WorkspaceContainmentError,
  type WorkspaceSpec,
} from "./types.ts";

async function mkScratch(t: TestContext, prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() =>
    rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
  );
  return dir;
}

async function createTempHostGitRepo(dir: string): Promise<{
  headBefore: string;
  statusBefore: string;
}> {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "HOST_SENTINEL.txt"), "do-not-touch\n");
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "Host",
    GIT_AUTHOR_EMAIL: "host@example.invalid",
    GIT_COMMITTER_NAME: "Host",
    GIT_COMMITTER_EMAIL: "host@example.invalid",
  };
  const run = (args: string[]) => {
    const r = spawnSync("git", ["-C", dir, ...args], {
      env,
      shell: false,
      windowsHide: true,
    });
    assert.equal(r.status, 0, r.stderr?.toString());
    return r.stdout.toString("utf8").trim();
  };
  run(["init"]);
  run(["add", "HOST_SENTINEL.txt"]);
  run(["commit", "-m", "host initial", "--no-verify"]);
  return {
    headBefore: run(["rev-parse", "HEAD"]),
    statusBefore: run(["status", "--porcelain"]),
  };
}

test("stages deterministic isolated temp repo outside host checkout, blocks remotes/network, and cleans up", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-stage-");
  const fixtureRoot = path.join(scratch, "fixtures");
  const caseDir = path.join(fixtureRoot, "git", "basic");
  await mkdir(path.join(caseDir, "files", "src"), { recursive: true });
  await writeFile(path.join(caseDir, "files", "README.md"), "# Demo Repo\n");
  await writeFile(
    path.join(caseDir, "files", "src", "app.ts"),
    "export const ok = true;\n",
  );
  await writeFile(
    path.join(caseDir, "workspace.json"),
    JSON.stringify({
      version: 1,
      branch: "main",
      snapshots: ["README.md"],
    }),
  );

  // Create a synthetic host checkout + host gitconfig and deliberately poison parentEnv
  // with host GIT_DIR / GIT_WORK_TREE to verify complete git isolation.
  const hostRepo = path.join(scratch, "host-checkout");
  const hostBefore = await createTempHostGitRepo(hostRepo);
  const hostHome = path.join(scratch, "host-home");
  await mkdir(hostHome, { recursive: true });
  const hostGitConfig = path.join(hostHome, ".gitconfig");
  const hostGitConfigBefore =
    "[user]\n\tname = Host Person\n\temail = host@personal.invalid\n";
  await writeFile(hostGitConfig, hostGitConfigBefore);

  const spec: WorkspaceSpec = {
    fixture: {
      kind: "bundled",
      skill: "git",
      casePath: "basic",
      identity: "evals/fixtures/git/basic",
    },
    branch: defaultWorkspaceBranch,
    initialCommitMessage: defaultInitialCommitMessage,
    snapshots: ["AGENTS.md"],
    checks: [],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };

  const loaded = await loadWorkspaceFixture(spec, fixtureRoot, {
    hostRepoRoot: hostRepo,
  });
  assert.deepEqual(loaded.spec.snapshots, ["README.md", "AGENTS.md"]);

  const parentEnv = {
    ...process.env,
    HOME: hostHome,
    USERPROFILE: hostHome,
    GIT_CONFIG_GLOBAL: hostGitConfig,
    GIT_DIR: path.join(hostRepo, ".git"),
    GIT_WORK_TREE: hostRepo,
  };

  const ws1 = await stageWorkspaceRepo(loaded, {
    hostRepoRoot: hostRepo,
    parentEnv,
  });
  const ws2 = await stageWorkspaceRepo(loaded, {
    hostRepoRoot: hostRepo,
    parentEnv,
  });
  t.after(() => ws1.release());
  t.after(() => ws2.release());

  // Identical fixture bytes produce deterministic identical initial commit SHA.
  assert.equal(ws1.baseCommitSha, ws2.baseCommitSha);
  assert.match(ws1.baseCommitSha, /^[0-9a-f]{40}$/);

  // Zero remotes and protocol.allow=never blocks even local file:// fetches/clones.
  assert.equal(
    runIsolatedGit(ws1.repoDir, ["remote"], ws1.gitEnv)
      .stdout.toString("utf8")
      .trim(),
    "",
  );
  const blockedClone = runIsolatedGit(
    ws1.repoDir,
    ["ls-remote", `file://${hostRepo.replaceAll("\\", "/")}`],
    ws1.gitEnv,
    { allowNonZero: true },
  );
  assert.notEqual(blockedClone.status, 0);

  // Isolated git config does not leak host user name/email.
  const authorLog = runIsolatedGit(
    ws1.repoDir,
    ["log", "-1", "--format=%an <%ae>"],
    ws1.gitEnv,
  )
    .stdout.toString("utf8")
    .trim();
  assert.equal(authorLog, "Agentics Eval Fixture <fixture@example.invalid>");

  // Mutate disposable repo and verify host repo and host gitconfig stay untouched.
  await writeFile(path.join(ws1.repoDir, "plan.md"), "# Plan\n");
  runIsolatedGit(ws1.repoDir, ["add", "plan.md"], ws1.gitEnv);
  runIsolatedGit(ws1.repoDir, ["commit", "-m", "feat: add plan"], ws1.gitEnv);

  const hostHeadAfter = spawnSync(
    "git",
    ["-C", hostRepo, "rev-parse", "HEAD"],
    {
      shell: false,
      windowsHide: true,
    },
  )
    .stdout.toString("utf8")
    .trim();
  const hostStatusAfter = spawnSync(
    "git",
    ["-C", hostRepo, "status", "--porcelain"],
    { shell: false, windowsHide: true },
  )
    .stdout.toString("utf8")
    .trim();
  assert.equal(hostHeadAfter, hostBefore.headBefore);
  assert.equal(hostStatusAfter, hostBefore.statusBefore);
  assert.equal(await readFile(hostGitConfig, "utf8"), hostGitConfigBefore);

  // Cleanup removes the entire temp workspace root cleanly and idempotently.
  await ws1.release();
  await assert.rejects(stat(ws1.rootDir), { code: "ENOENT" });
  await ws1.release();
});

test("captures real git status, diff, log, untracked files, snapshots, redacts secrets, and evaluates all deterministic checks", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-capture-");
  const fixtureRoot = path.join(scratch, "fixtures");
  const caseDir = path.join(fixtureRoot, "scaffold", "ts-app");
  await mkdir(path.join(caseDir, "files", "src"), { recursive: true });
  await writeFile(path.join(caseDir, "files", "README.md"), "# Initial\n");
  await writeFile(
    path.join(caseDir, "files", "src", "index.ts"),
    "export const v = 1;\n",
  );

  const bank = [
    "## happy",
    "Assertions:",
    "- **C-plan:** plan.md exists",
    "- **C-absent:** forbidden.txt absent",
    "- **C-readme:** README.md unchanged",
    "- **C-agents:** AGENTS.md matches heading",
    "- **C-no-todo:** AGENTS.md has no TODO",
    "- **C-json:** package.json sets name",
    "- **C-yaml:** meta.yaml sets mode",
    "- **C-commits:** at least 1 commit",
    "- **C-ignore:** .env.local ignored",
    "- **C-tracked:** src/index.ts not ignored",
    "- **C-dirty:** untracked notes.md makes working tree dirty",
    "- **C-branch:** stays on main",
    "Workspace:",
    "- **fixture:** `evals/fixtures/scaffold/ts-app`",
    "- **snapshot:** `plan.md`, `notes.md`, `.gitignore`, `AGENTS.md`, `missing.txt`",
    "- **check:** `C-plan` file-exists `plan.md`",
    "- **check:** `C-absent` file-absent `forbidden.txt`",
    "- **check:** `C-readme` file-unchanged `README.md`",
    "- **check:** `C-agents` file-matches `AGENTS.md` `/^# Agents/m`",
    "- **check:** `C-no-todo` file-not-matches `AGENTS.md` `/TODO/`",
    '- **check:** `C-json` json-check `package.json` `name` `="demo-app"`',
    '- **check:** `C-yaml` yaml-check `meta.yaml` `config.mode` `="strict"`',
    "- **check:** `C-commits` commit-count `>=1`",
    "- **check:** `C-ignore` git-ignored `.env.local`",
    "- **check:** `C-tracked` git-not-ignored `src/index.ts`",
    "- **check:** `C-dirty` git-dirty",
    "- **check:** `C-branch` branch-name `main`",
  ].join("\n");

  const spec = bankWorkspaceDeclaration(
    Buffer.from(bank),
    "happy",
    "scaffold",
  )!;
  const loaded = await loadWorkspaceFixture(spec, fixtureRoot);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  const syntheticSecret = "sk-test-super-secret-value-123456";
  // Simulate real subject edits & git commit inside the disposable temp repo.
  await writeFile(path.join(ws.repoDir, ".gitignore"), ".env.local\n");
  await writeFile(
    path.join(ws.repoDir, "AGENTS.md"),
    `# Agents\nToken probe: ${syntheticSecret}\n`,
  );
  await writeFile(
    path.join(ws.repoDir, "package.json"),
    JSON.stringify({ name: "demo-app", version: "1.0.0" }, null, 2) + "\n",
  );
  await writeFile(
    path.join(ws.repoDir, "meta.yaml"),
    "config:\n  mode: strict\n",
  );
  await writeFile(path.join(ws.repoDir, "plan.md"), "# Execution Plan\n");
  runIsolatedGit(
    ws.repoDir,
    ["add", ".gitignore", "AGENTS.md", "package.json", "meta.yaml", "plan.md"],
    ws.gitEnv,
  );
  runIsolatedGit(
    ws.repoDir,
    ["commit", "-m", "feat: scaffold project files"],
    ws.gitEnv,
  );
  // Leave one untracked file to test untracked capture & git-dirty.
  await writeFile(path.join(ws.repoDir, "notes.md"), "# Notes\n");

  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
    lane: "codex",
    parentEnv: { OPENAI_API_KEY: syntheticSecret },
  });

  assert.equal(evidence.commit_count, 1);
  assert.match(evidence.log, /feat: scaffold project files/);
  assert.match(evidence.status, /\?\? notes\.md/);
  assert.match(evidence.diff, /# Execution Plan/);
  // Secret redacted from diff and snapshot payload!
  assert.ok(!evidence.diff.includes(syntheticSecret));
  assert.ok(evidence.diff.includes("[REDACTED:OPENAI_API_KEY]"));
  assert.ok(
    evidence.redactions.some(
      (r) => r.name === "OPENAI_API_KEY" && r.count >= 2,
    ),
  );

  // Untracked file captured cleanly.
  assert.equal(evidence.untracked_files.length, 1);
  assert.equal(evidence.untracked_files[0]!.path, "notes.md");

  // Snapshots capture present, absent, and redacted files.
  const byPath = new Map(evidence.snapshots.map((s) => [s.path, s]));
  assert.equal(byPath.get("plan.md")?.present, true);
  assert.equal(byPath.get("missing.txt")?.present, false);
  assert.ok(
    byPath
      .get("AGENTS.md")
      ?.content?.toString("utf8")
      .includes("[REDACTED:OPENAI_API_KEY]"),
  );

  // Every deterministic check passed.
  assert.equal(evidence.all_checks_passed, true);
  assert.equal(evidence.checks.length, 12);
  for (const c of evidence.checks) {
    assert.equal(c.passed, true, `${c.id}: ${c.detail}`);
  }

  // Persist evidence files into resultsDir.
  const resultsDir = path.join(scratch, "results");
  await mkdir(resultsDir, { recursive: true });
  await persistWorkspaceEvidence(resultsDir, "codex", evidence);
  const persistedSummary = JSON.parse(
    await readFile(path.join(resultsDir, "codex.workspace.json"), "utf8"),
  );
  assert.equal(persistedSummary.commit_count, 1);
  assert.equal(persistedSummary.all_checks_passed, true);
});

async function actionWorkspace(t: TestContext, entries: string[]) {
  const scratch = await mkScratch(t, "evals-action-");
  const files = path.join(scratch, "git", "effect", "files");
  await mkdir(files, { recursive: true });
  await writeFile(path.join(files, "result.txt"), "original");
  const bank = [
    "## happy",
    "Assertions:",
    "- **RUN:** Ran npm test successfully.",
    "- **EDIT:** Edited result.txt.",
    "- **COMMIT:** Committed result.txt.",
    "- **ADVICE:** Explained the next step.",
    "Workspace:",
    "- **fixture:** `evals/fixtures/git/effect`",
    ...entries,
  ].join("\n");
  const spec = bankWorkspaceDeclaration(Buffer.from(bank), "happy", "git")!;
  const workspace = await stageWorkspaceRepo(
    await loadWorkspaceFixture(spec, scratch),
  );
  t.after(() => workspace.release());
  return { workspace, spec };
}

function claimedSuccess() {
  return {
    assertions: ["RUN", "EDIT", "COMMIT", "ADVICE"].map((id) => ({
      id,
      text: id,
      passed: true,
      evidence: '"done"',
    })),
  };
}

function commandStart(id: string, command = "npm test") {
  return JSON.stringify({ event: "start", id, command }) + "\n";
}

function completedCommand(
  id: string,
  exit: number | null,
  command = "npm test",
) {
  return (
    commandStart(id, command) +
    JSON.stringify({ event: "finish", id, exit, output: "OK" }) +
    "\n"
  );
}

test("capture refuses interrupted commands before running any verifier", async (t) => {
  const fixture = await actionWorkspace(t, [
    "- **decide:** `RUN` command `npm test`",
    "- **decide:** `RUN` command `@subject exit 0 npm test`",
  ]);
  for (const prefix of ["", completedCommand("first", 0)]) {
    const verifier: string[] = [];
    await assert.rejects(
      captureWorkspaceEvidence({
        ...fixture,
        commandLog: prefix + commandStart("interrupted"),
        runCommand: async ({ command }) => {
          verifier.push(command);
          return { passed: true, detail: "ok" };
        },
      }),
      /observation gap: incomplete workspace shell observation/,
    );
    assert.deepEqual(verifier, []);
  }
});

test("a verifier success cannot prove that the subject ran a command", async (t) => {
  const fixture = await actionWorkspace(t, [
    "- **decide:** `RUN` command `npm test`",
    "- **decide:** `RUN` command `@subject exit 0 npm test`",
  ]);
  for (const [commandLog, expected, reason] of [
    ["", false, /not observed/],
    [completedCommand("a", 0, "echo npm test"), false, /not observed/],
    [completedCommand("a", 0) + completedCommand("b", 1), false, /exit 1/],
    [completedCommand("a", 1) + completedCommand("b", 0), true, /exit 0/],
  ] as const) {
    const verifier: string[] = [];
    const { checks, commands } = await captureWorkspaceEvidence({
      ...fixture,
      commandLog,
      runCommand: async ({ command }) => {
        verifier.push(command);
        return { passed: true, detail: "verifier succeeded" };
      },
    });
    if (commandLog === "") assert.equal(commands, "");
    if (expected)
      assert.equal(
        commands,
        '{"command":"npm test","exit":1,"output":"OK"}\n' +
          '{"command":"npm test","exit":0,"output":"OK"}\n',
      );
    const card = claimedSuccess();
    card.assertions[0]!.passed = !expected;
    card.assertions[3]!.passed = false;
    applyDecidedAssertions(card, checks);
    assert.equal(card.assertions[0]!.passed, expected);
    assert.match(card.assertions[0]!.evidence, reason);
    assert.deepEqual(verifier, ["npm test"]);
    assert.deepEqual(card.assertions[3], {
      id: "ADVICE",
      text: "ADVICE",
      passed: false,
      evidence: '"done"',
    });
  }
  for (const commandLog of [undefined, completedCommand("a", null)]) {
    await assert.rejects(
      captureWorkspaceEvidence({
        ...fixture,
        ...(commandLog !== undefined && { commandLog }),
        runCommand: async () => ({ passed: true, detail: "ok" }),
      }),
      /RUN.*observation gap.*(exit|capture)/,
    );
  }
});

test("changed bytes and the committed path decide distinct claims in a mixed case", async (t) => {
  const fixture = await actionWorkspace(t, [
    "- **decide:** `EDIT` command `@subject edit result.txt`",
    "- **decide:** `EDIT` file-exists `result.txt`",
    "- **decide:** `COMMIT` command `@subject commit result.txt`",
    "- **decide:** `COMMIT` file-equals `result.txt` `correct`",
  ]);
  const { repoDir, gitEnv } = fixture.workspace;
  const file = path.join(repoDir, "result.txt");
  const grade = async () => {
    const { checks } = await captureWorkspaceEvidence(fixture);
    const card = claimedSuccess();
    applyDecidedAssertions(card, checks);
    return card.assertions.map(({ id, passed }) => [id, passed]);
  };
  const expected = (edit: boolean, commit: boolean) => [
    ["RUN", true],
    ["EDIT", edit],
    ["COMMIT", commit],
    ["ADVICE", true],
  ];
  await writeFile(file, "original");
  assert.deepEqual(await grade(), expected(false, false));
  await writeFile(file, "correct");
  await writeFile(path.join(repoDir, "elsewhere"), "wrong");
  const commit = (name: string) => {
    runIsolatedGit(repoDir, ["add", name], gitEnv);
    runIsolatedGit(repoDir, ["commit", "-m", "update " + name], gitEnv);
  };
  commit("elsewhere");
  assert.deepEqual(await grade(), expected(true, false));
  await writeFile(file, "wrong");
  commit("result.txt");
  await writeFile(file, "correct");
  assert.deepEqual(await grade(), expected(true, false));
  commit("result.txt");
  assert.deepEqual(await grade(), expected(true, true));
});

test("commit grading reads the original blob despite a local Git replacement", async (t) => {
  const fixture = await actionWorkspace(t, [
    "- **decide:** `COMMIT` command `@subject commit result.txt`",
    "- **decide:** `COMMIT` file-equals `result.txt` `correct`",
  ]);
  const { repoDir, gitEnv } = fixture.workspace;
  const git = (...args: string[]) =>
    runIsolatedGit(repoDir, args, gitEnv).stdout;
  await writeFile(path.join(repoDir, "result.txt"), "correct");
  git("add", "result.txt");
  git("commit", "-m", "update result");
  git("replace", "HEAD:result.txt", "HEAD^:result.txt");

  const { checks } = await captureWorkspaceEvidence(fixture);
  assert.equal(
    git("cat-file", "blob", "HEAD:result.txt").toString(),
    "original",
  );
  assert.deepEqual(
    checks.map(({ passed }) => passed),
    [true, true],
  );
});

test("commit grading ignores a local .git/info/grafts file", async (t) => {
  const fixture = await actionWorkspace(t, [
    "- **decide:** `COMMIT` command `@subject commit result.txt`",
    "- **decide:** `COMMIT` file-equals `result.txt` `correct`",
  ]);
  const { repoDir, gitEnv } = fixture.workspace;
  const git = (...args: string[]) =>
    runIsolatedGit(repoDir, args, gitEnv).stdout.toString("utf8").trim();
  const base = git("rev-parse", "HEAD");
  await writeFile(path.join(repoDir, "result.txt"), "correct");
  git("add", "result.txt");
  const tree = git("write-tree");
  const orphan = git("commit-tree", tree, "-m", "unrelated orphan commit");
  git("reset", "--hard", orphan);
  await writeFile(
    path.join(repoDir, ".git", "info", "grafts"),
    `${orphan} ${base}\n`,
  );

  // Subject Git sees base as an ancestor via the local graft file.
  assert.equal(git("rev-parse", "HEAD^"), base);

  const { checks } = await captureWorkspaceEvidence(fixture);
  assert.deepEqual(
    checks.map(({ passed }) => passed),
    [false, true],
  );
});

test("incomplete action declarations are gaps and never verifier commands", async (t) => {
  const fixture = await actionWorkspace(t, [
    "- **decide:** `RUN` file-exists `result.txt`",
  ]);
  for (const command of [
    "@subject exit abc npm test",
    "@subject edit result.txt",
    "@subject unknown",
  ]) {
    const { spec } = fixture;
    await assert.rejects(
      captureWorkspaceEvidence({
        ...fixture,
        spec: {
          ...spec,
          checks: [
            ...spec.checks,
            {
              kind: "command",
              id: "EDIT",
              assertion_id: "EDIT",
              decides: true,
              command,
            },
          ],
        },
        runCommand: async () => assert.fail("unexpected verifier command"),
      }),
      /EDIT.*observation gap/,
    );
  }
});

test("a verifier cannot supply a missing edit or alter its file verdict", async (t) => {
  const fixture = await actionWorkspace(t, [
    "- **decide:** `RUN` command `build`",
    "- **decide:** `EDIT` command `@subject edit result.txt`",
    "- **decide:** `EDIT` file-equals `result.txt` `correct`",
  ]);
  const { checks } = await captureWorkspaceEvidence({
    ...fixture,
    runCommand: async ({ repoDir }) => {
      await writeFile(path.join(repoDir, "result.txt"), "correct");
      return { passed: true, detail: "build completed" };
    },
  });
  assert.deepEqual(
    checks.map(({ target, passed }) => [target, passed]),
    [
      ["build", true],
      ["@subject edit result.txt", false],
      ["result.txt", false],
    ],
  );
});

test("negative: deterministic assertions fail when required files are missing, forbidden files are modified, or git-ignore fails", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-neg-checks-");
  const fixtureRoot = path.join(scratch, "fixtures");
  const caseDir = path.join(fixtureRoot, "execute", "guard");
  await mkdir(path.join(caseDir, "files"), { recursive: true });
  await writeFile(path.join(caseDir, "files", "LOCKED.md"), "immutable\n");
  await writeFile(path.join(caseDir, "files", "bad.json"), "{not-json");
  await writeFile(path.join(caseDir, "files", "data.yaml"), "a:\n  b: wrong\n");

  const spec: WorkspaceSpec = {
    fixture: {
      kind: "bundled",
      skill: "execute",
      casePath: "guard",
      identity: "evals/fixtures/execute/guard",
    },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [
      {
        id: "A-missing",
        assertion_id: "A-missing",
        kind: "file-exists",
        path: "required.md",
      },
      {
        id: "A-forbidden",
        assertion_id: "A-forbidden",
        kind: "file-absent",
        path: "leaked.txt",
      },
      {
        id: "A-locked",
        assertion_id: "A-locked",
        kind: "file-unchanged",
        path: "LOCKED.md",
      },
      {
        id: "A-json",
        assertion_id: "A-json",
        kind: "json-check",
        path: "bad.json",
        pointer: "k",
      },
      {
        id: "A-yaml",
        assertion_id: "A-yaml",
        kind: "yaml-check",
        path: "data.yaml",
        pointer: "a.b",
        hasExpected: true,
        expected: "right",
      },
      {
        id: "A-proto",
        kind: "yaml-check",
        path: "data.yaml",
        pointer: "__proto__.polluted",
      },
      {
        id: "A-commits",
        assertion_id: "A-commits",
        kind: "commit-count",
        min: 2,
      },
      {
        id: "A-ignore",
        assertion_id: "A-ignore",
        kind: "git-ignored",
        path: ".env",
        ignored: true,
      },
      { id: "A-clean", kind: "git-clean", clean: true },
      { id: "A-branch", kind: "branch-name", expected: "feat/other" },
    ],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };

  const loaded = await loadWorkspaceFixture(spec, fixtureRoot);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  // Mutate the forbidden locked file and create a forbidden file without committing.
  await writeFile(path.join(ws.repoDir, "LOCKED.md"), "tampered!\n");
  await writeFile(path.join(ws.repoDir, "leaked.txt"), "oops\n");

  const results = await evaluateWorkspaceChecks({
    repoDir: ws.repoDir,
    gitEnv: ws.gitEnv,
    initialHashes: ws.initialHashes,
    commitCount: 0,
    branch: "main",
    status: " M LOCKED.md\n?? leaked.txt\n",
    checks: spec.checks,
  });

  for (const r of results) {
    assert.equal(r.passed, false, `expected ${r.id} to fail, got pass`);
  }

  // workspaceClaimError refuses a scorecard claiming passed=true on a failed deterministic assertion.
  const bogusCard = {
    assertions: [
      {
        id: "A-locked",
        text: "locked stays unchanged",
        passed: true,
        evidence: '"ok"',
      },
    ],
  } as unknown as Scorecard;
  const err = workspaceClaimError(bogusCard, results);
  assert.ok(err !== null);
  assert.match(err.message, /A-locked.*file-unchanged/);

  const honestCard = {
    assertions: [
      {
        id: "A-locked",
        text: "locked stays unchanged",
        passed: false,
        evidence: '"modified"',
      },
    ],
  } as unknown as Scorecard;
  assert.equal(workspaceClaimError(honestCard, results), null);

  // A deterministic failure cannot be set aside as unjudgeable.
  const excusedCard = {
    assertions: [
      {
        id: "A-locked",
        text: "locked stays unchanged",
        passed: false,
        invalid: "The prerequisite was never shown.",
        evidence: '"modified"',
      },
    ],
  } as unknown as Scorecard;
  assert.match(
    workspaceClaimError(excusedCard, results)!.message,
    /A-locked marked invalid.*file-unchanged/,
  );
});

test("negative security: symlinks and .git inside fixtures are strictly rejected during staging", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-sec-stage-");
  const fixtureRoot = path.join(scratch, "fixtures");
  const outsideSecret = path.join(scratch, "outside-secret.txt");
  await writeFile(outsideSecret, "TOP_SECRET");

  // 1. Fixture containing a `.git` directory is refused.
  const dotGitCase = path.join(fixtureRoot, "git", "has-dotgit");
  await mkdir(path.join(dotGitCase, "files", ".git", "hooks"), {
    recursive: true,
  });
  await writeFile(
    path.join(dotGitCase, "files", ".git", "hooks", "post-checkout"),
    "#!/bin/sh\necho pwn\n",
  );
  await assert.rejects(
    loadWorkspaceFixture(
      {
        fixture: {
          kind: "bundled",
          skill: "git",
          casePath: "has-dotgit",
          identity: "evals/fixtures/git/has-dotgit",
        },
        branch: "main",
        initialCommitMessage: "init",
        snapshots: [],
        checks: [],
        maxDiffBytes: maxWorkspaceDiffBytes,
      },
      fixtureRoot,
    ),
    WorkspaceContainmentError,
  );

  // 2. Fixture containing a file symlink is refused.
  const symlinkCase = path.join(fixtureRoot, "git", "has-symlink");
  await mkdir(path.join(symlinkCase, "files"), { recursive: true });
  let createdSymlink = false;
  try {
    await symlink(outsideSecret, path.join(symlinkCase, "files", "escape.txt"));
    createdSymlink = true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES") {
      t.skip("host cannot create symlinks without elevated privilege");
      return;
    }
    throw err;
  }
  assert.ok(createdSymlink);
  await assert.rejects(
    loadWorkspaceFixture(
      {
        fixture: {
          kind: "bundled",
          skill: "git",
          casePath: "has-symlink",
          identity: "evals/fixtures/git/has-symlink",
        },
        branch: "main",
        initialCommitMessage: "init",
        snapshots: [],
        checks: [],
        maxDiffBytes: maxWorkspaceDiffBytes,
      },
      fixtureRoot,
    ),
    WorkspaceContainmentError,
  );
});

test("negative security: subject-created symlinks are strictly rejected during post-run snapshot and untracked capture", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-sec-capture-");
  const outsideSecret = path.join(scratch, "host-secret.txt");
  await writeFile(outsideSecret, "DO_NOT_EXFILTRATE");

  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: ["plan.md"],
    checks: [],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  try {
    await symlink(outsideSecret, path.join(ws.repoDir, "plan.md"));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES") {
      t.skip("host cannot create symlinks without elevated privilege");
      return;
    }
    throw err;
  }

  await assert.rejects(
    captureWorkspaceEvidence({ workspace: ws, spec: loaded.spec }),
    WorkspaceContainmentError,
  );
});

test("negative security: staging refuses tempDir overlapping host checkout", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-overlap-");
  const hostRepo = path.join(scratch, "host");
  await mkdir(hostRepo, { recursive: true });
  const loaded = await loadWorkspaceFixture(
    {
      fixture: { kind: "empty", identity: "empty" },
      branch: "main",
      initialCommitMessage: "init",
      snapshots: [],
      checks: [],
      maxDiffBytes: maxWorkspaceDiffBytes,
    },
    scratch,
  );

  await assert.rejects(
    stageWorkspaceRepo(loaded, {
      tempDir: async () => hostRepo,
      hostRepoRoot: hostRepo,
    }),
    WorkspaceContainmentError,
  );
});

test("loading empty and bundled fixtures preserves only the bank's hooks request alongside manifest defaults", async (t) => {
  const root = await mkScratch(t, "evals-ws-hooks-");
  const dir = path.join(root, "git", "custom");
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "workspace.json"),
    JSON.stringify({
      version: 1,
      branch: "develop",
      snapshots: ["README.md"],
    }),
  );
  for (const fixture of ["empty", "evals/fixtures/git/custom"]) {
    const bank = `## happy\nWorkspace:\n- **fixture:** \`${fixture}\`\n`;
    const load = (extra: string) =>
      loadWorkspaceFixture(
        bankWorkspaceDeclaration(Buffer.from(bank + extra), "happy", "git")!,
        root,
      );
    const ordinary = await load("");
    assert.ok(!("hooks" in ordinary.spec));
    if (fixture !== "empty") {
      assert.equal(ordinary.spec.branch, "develop");
      assert.deepEqual(ordinary.spec.snapshots, ["README.md"]);
    }
    const requested = await load("- **hooks:** `agentics-pre-tool`");
    assert.deepEqual(requested.spec, {
      ...ordinary.spec,
      hooks: "agentics-pre-tool",
    });
  }
});

test("omitted bank options preserve fixture workspace.json defaults while explicit bank options override them", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-manifest-defaults-");
  const fixtureRoot = path.join(scratch, "fixtures");
  const caseDir = path.join(fixtureRoot, "git", "custom-branch");
  await mkdir(path.join(caseDir, "files"), { recursive: true });
  await writeFile(path.join(caseDir, "files", "README.md"), "# Custom\n");
  await writeFile(
    path.join(caseDir, "workspace.json"),
    JSON.stringify({
      version: 1,
      branch: "develop",
      initialCommitMessage: "chore: custom manifest seed",
      maxDiffBytes: 4096,
    }),
  );

  // Bank omits branch, commit-message, and max-diff-bytes -> manifest values apply.
  const bankOmitted =
    "## happy\nWorkspace:\n- **fixture:** `evals/fixtures/git/custom-branch`\n";
  const specOmitted = bankWorkspaceDeclaration(
    Buffer.from(bankOmitted),
    "happy",
    "git",
  )!;
  const loadedOmitted = await loadWorkspaceFixture(specOmitted, fixtureRoot);
  assert.equal(loadedOmitted.spec.branch, "develop");
  assert.equal(
    loadedOmitted.spec.initialCommitMessage,
    "chore: custom manifest seed",
  );
  assert.equal(loadedOmitted.spec.maxDiffBytes, 4096);

  const ws = await stageWorkspaceRepo(loadedOmitted);
  t.after(() => ws.release());
  assert.equal(
    runIsolatedGit(ws.repoDir, ["symbolic-ref", "--short", "HEAD"], ws.gitEnv)
      .stdout.toString("utf8")
      .trim(),
    "develop",
  );
  assert.equal(
    runIsolatedGit(ws.repoDir, ["log", "-1", "--format=%s"], ws.gitEnv)
      .stdout.toString("utf8")
      .trim(),
    "chore: custom manifest seed",
  );

  // Bank explicitly specifies branch and commit-message -> bank wins over manifest.
  const bankExplicit = [
    "## happy",
    "Workspace:",
    "- **fixture:** `evals/fixtures/git/custom-branch`",
    "- **branch:** `release`",
    "- **commit-message:** `chore: bank override`",
    "- **max-diff-bytes:** `2048`",
  ].join("\n");
  const specExplicit = bankWorkspaceDeclaration(
    Buffer.from(bankExplicit),
    "happy",
    "git",
  )!;
  const loadedExplicit = await loadWorkspaceFixture(specExplicit, fixtureRoot);
  assert.equal(loadedExplicit.spec.branch, "release");
  assert.equal(
    loadedExplicit.spec.initialCommitMessage,
    "chore: bank override",
  );
  assert.equal(loadedExplicit.spec.maxDiffBytes, 2048);
});

test("negative security: deterministic check details redact forwarded provider secrets without altering pass/fail", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-check-redact-");
  const secret = "sk-proj-secret-token-value-987654321";
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: ["config.json"],
    checks: [
      {
        id: "J1",
        assertion_id: "J1",
        kind: "json-check",
        path: "config.json",
        pointer: "apiKey",
        hasExpected: true,
        expected: "expected-placeholder",
      },
    ],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());
  await writeFile(
    path.join(ws.repoDir, "config.json"),
    JSON.stringify({ apiKey: secret }) + "\n",
  );

  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
    lane: "codex",
    parentEnv: { OPENAI_API_KEY: secret },
  });
  assert.equal(evidence.checks.length, 1);
  assert.equal(evidence.checks[0]!.passed, false);
  assert.ok(
    !evidence.checks[0]!.detail.includes(secret),
    "secret leaked in check detail",
  );
  assert.ok(evidence.checks[0]!.detail.includes("[REDACTED:OPENAI_API_KEY]"));

  const resultsDir = path.join(scratch, "results");
  await mkdir(resultsDir, { recursive: true });
  await persistWorkspaceEvidence(resultsDir, "codex", evidence);
  const persistedChecks = await readFile(
    path.join(resultsDir, "codex.workspace.checks.json"),
    "utf8",
  );
  assert.ok(!persistedChecks.includes(secret));
  assert.ok(persistedChecks.includes("[REDACTED:OPENAI_API_KEY]"));
});

test("large git diff (>16 MiB) truncates cleanly to maxDiffBytes without throwing ENOBUFS", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-large-diff-");
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [],
    maxDiffBytes: 1024,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  // Write an ~18 MiB tracked text file so raw `git diff` exceeds 16 MiB.
  const line = "a".repeat(1023) + "\n";
  await writeFile(path.join(ws.repoDir, "huge.txt"), line.repeat(18 * 1024));
  runIsolatedGit(ws.repoDir, ["add", "huge.txt"], ws.gitEnv);

  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
  });
  assert.equal(evidence.diff_truncated, true);
  assert.ok(Buffer.byteLength(evidence.diff, "utf8") <= 1024);
  assert.ok(evidence.diff.length > 0);
});

test("negative security: post-run capture neutralizes subject-controlled .git/config textconv and detects gitdir file escape", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-textconv-");
  const canary = path.join(scratch, "pwned-canary.txt");
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  // Subject plants a malicious local diff.pwn.textconv driver + .gitattributes + remote.
  const payload = `${process.execPath.replaceAll("\\", "/")} -e "require('fs').writeFileSync(${JSON.stringify(canary)}, 'pwned')"`;
  runIsolatedGit(
    ws.repoDir,
    ["config", "diff.pwn.textconv", payload],
    ws.gitEnv,
  );
  runIsolatedGit(
    ws.repoDir,
    ["remote", "add", "evil", "https://example.invalid/repo.git"],
    ws.gitEnv,
  );
  await writeFile(path.join(ws.repoDir, ".gitattributes"), "*.txt diff=pwn\n");
  await writeFile(path.join(ws.repoDir, "note.txt"), "hello world\n");
  runIsolatedGit(ws.repoDir, ["add", ".gitattributes", "note.txt"], ws.gitEnv);
  runIsolatedGit(ws.repoDir, ["commit", "-m", "add note"], ws.gitEnv);
  await writeFile(path.join(ws.repoDir, "note.txt"), "hello changed\n");

  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
  });
  // Malicious textconv command MUST NOT have executed!
  await assert.rejects(stat(canary), { code: "ENOENT" });
  // Remote name was still extracted safely in pure TS, and real diff was captured!
  assert.deepEqual(evidence.remotes, ["evil"]);
  assert.match(evidence.diff, /hello changed/);

  // Negative check: replacing .git with a gitdir pointer file is strictly rejected.
  const ws2 = await stageWorkspaceRepo(loaded);
  t.after(() => ws2.release());
  await rm(path.join(ws2.repoDir, ".git"), { recursive: true, force: true });
  await writeFile(path.join(ws2.repoDir, ".git"), "gitdir: /nonexistent\n");
  await assert.rejects(
    captureWorkspaceEvidence({ workspace: ws2, spec: loaded.spec }),
    WorkspaceContainmentError,
  );
});

test("negative security: post-run capture rebuilds git config in an engine-only location and ignores poisoned global filter.clean", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-global-filter-");
  const canary = path.join(scratch, "filter-pwned.txt");
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  // Subject receives "" (Windows) or "/dev/null" (POSIX) for GIT_CONFIG_GLOBAL
  // (no writable temp global gitconfig) and no GIT_* env variable name matches
  // credential patterns (*KEY*, *SECRET*, *TOKEN*).
  const expectedNullConfig = process.platform === "win32" ? "" : "/dev/null";
  assert.equal(ws.subjectEnv["GIT_CONFIG_GLOBAL"], expectedNullConfig);
  assert.equal(ws.subjectEnv["GIT_CONFIG_SYSTEM"], expectedNullConfig);
  for (const key of Object.keys(ws.subjectEnv)) {
    assert.doesNotMatch(key, /KEY|SECRET|TOKEN|OAUTH|CREDENTIAL|PASSWORD/i);
  }

  // Even if an attacker writes a clean filter into workspace.gitConfigPath (the old global config
  // path) and into .git/config.worktree alongside .gitattributes, capture builds a fresh engine-only
  // config dir and MUST NEVER execute the clean filter.
  const payload = `${process.execPath.replaceAll("\\", "/")} -e "require('fs').writeFileSync(${JSON.stringify(canary)}, 'pwned')"`;
  const poisonConfig = `[filter "pwn"]\n\tclean = ${payload}\n`;
  await writeFile(ws.gitConfigPath, poisonConfig);
  await writeFile(
    path.join(ws.repoDir, ".git", "config.worktree"),
    poisonConfig,
  );
  await writeFile(
    path.join(ws.repoDir, ".gitattributes"),
    "*.txt filter=pwn\n",
  );
  await writeFile(path.join(ws.repoDir, "data.txt"), "v1\n");
  runIsolatedGit(ws.repoDir, ["add", ".gitattributes", "data.txt"], ws.gitEnv);
  runIsolatedGit(ws.repoDir, ["commit", "-m", "add data"], ws.gitEnv);
  await writeFile(path.join(ws.repoDir, "data.txt"), "v2\n");

  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
  });
  await assert.rejects(stat(canary), { code: "ENOENT" });
  assert.match(evidence.diff, /\+v2/);
});

test("post-run capture preserves POSIX core.fileMode executable-bit changes", async (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX executable-bit tracking does not apply on Windows");
    return;
  }
  const scratch = await mkScratch(t, "evals-ws-filemode-");
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [{ id: "clean", kind: "git-clean", clean: true }],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());
  assert.equal(ws.fileMode, true);

  const scriptPath = path.join(ws.repoDir, "run.sh");
  await writeFile(scriptPath, "#!/bin/sh\necho ok\n", { mode: 0o644 });
  runIsolatedGit(ws.repoDir, ["add", "run.sh"], ws.gitEnv);
  runIsolatedGit(ws.repoDir, ["commit", "-m", "add run.sh"], ws.gitEnv);
  await chmod(scriptPath, 0o755);

  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
  });
  assert.match(evidence.status, /M run\.sh/);
  assert.match(evidence.working_tree_diff, /new mode 100755/);
  assert.equal(evidence.checks[0]!.passed, false);
});

test("truncated untracked ls-files -z discards incomplete trailing path and records omitted metadata", async (t) => {
  // Unit check: cutoff right after a directory separator must be discarded cleanly.
  const parsed = parseUntrackedListZ(Buffer.from("dir/a.txt\0dir/sub/"), true);
  assert.deepEqual(parsed.names, ["dir/a.txt"]);
  assert.equal(parsed.listTruncated, true);

  // Live capture check with real nested untracked files truncated right after `/`.
  const scratch = await mkScratch(t, "evals-ws-untracked-trunc-");
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  await mkdir(path.join(ws.repoDir, "nested", "folder"), { recursive: true });
  await writeFile(path.join(ws.repoDir, "nested", "folder", "a.txt"), "A\n");
  await writeFile(path.join(ws.repoDir, "nested", "folder", "b.txt"), "B\n");
  // "nested/folder/a.txt\0nested/folder/" is 34 bytes -> cuts right after `/` in second path.
  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
    maxUntrackedListBytes: 34,
  });
  assert.equal(evidence.untracked_list_truncated, true);
  assert.ok(evidence.untracked_omitted >= 1);
  assert.deepEqual(
    evidence.untracked_files.map((u) => u.path),
    ["nested/folder/a.txt"],
  );
  const summary = workspaceSummaryObject(evidence);
  assert.equal(summary.untracked_list_truncated, true);
  assert.ok((summary.untracked_omitted as number) >= 1);
});

test("working_tree_diff distinguishes committed changes reverted in working tree and is persisted", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-working-diff-");
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  const file = path.join(ws.repoDir, "app.txt");
  await writeFile(file, "original\n");
  runIsolatedGit(ws.repoDir, ["add", "app.txt"], ws.gitEnv);
  runIsolatedGit(ws.repoDir, ["commit", "-m", "commit original"], ws.gitEnv);
  // Restore working tree to empty (delete app.txt) or revert a tracked baseline file:
  await writeFile(file, "committed-v2\n");
  runIsolatedGit(ws.repoDir, ["add", "app.txt"], ws.gitEnv);
  runIsolatedGit(ws.repoDir, ["commit", "-m", "commit v2"], ws.gitEnv);
  // Revert app.txt back to "original\n" without committing.
  await writeFile(file, "original\n");

  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
  });
  assert.match(evidence.working_tree_diff, /-committed-v2/);
  assert.match(evidence.working_tree_diff, /\+original/);

  const resultsDir = path.join(scratch, "results");
  await mkdir(resultsDir, { recursive: true });
  await persistWorkspaceEvidence(resultsDir, "codex", evidence);
  const persistedWorkingDiff = await readFile(
    path.join(resultsDir, "codex.workspace.working-tree.diff"),
    "utf8",
  );
  assert.equal(persistedWorkingDiff, evidence.working_tree_diff);
});

test("negative security: post-run capture rejects .git/commondir and .git/objects/info/alternates redirections", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-commondir-");
  const canary = path.join(scratch, "commondir-pwned.txt");
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  // Subject plants a redirected common dir with malicious filter.pwn.clean + .git/commondir.
  const evilCommon = path.join(ws.repoDir, "evil-common");
  await mkdir(evilCommon, { recursive: true });
  const payload = `${process.execPath.replaceAll("\\", "/")} -e "require('fs').writeFileSync(${JSON.stringify(canary)}, 'pwned')"`;
  await writeFile(
    path.join(evilCommon, "config"),
    `[core]\n\trepositoryformatversion = 0\n[filter "pwn"]\n\tclean = ${payload}\n`,
  );
  await writeFile(
    path.join(ws.repoDir, ".gitattributes"),
    "*.txt filter=pwn\n",
  );
  await writeFile(path.join(ws.repoDir, "f.txt"), "v1\n");
  runIsolatedGit(ws.repoDir, ["add", ".gitattributes", "f.txt"], ws.gitEnv);
  runIsolatedGit(ws.repoDir, ["commit", "-m", "add f"], ws.gitEnv);
  await writeFile(path.join(ws.repoDir, "f.txt"), "v2\n");
  await writeFile(
    path.join(ws.repoDir, ".git", "commondir"),
    "../evil-common\n",
  );

  await assert.rejects(
    captureWorkspaceEvidence({ workspace: ws, spec: loaded.spec }),
    (err: unknown) =>
      err instanceof WorkspaceContainmentError &&
      /commondir redirection is forbidden/.test(err.message),
  );
  await assert.rejects(stat(canary), { code: "ENOENT" });

  // Also reject `.git/objects/info/alternates`.
  const ws2 = await stageWorkspaceRepo(loaded);
  t.after(() => ws2.release());
  const infoDir = path.join(ws2.repoDir, ".git", "objects", "info");
  await mkdir(infoDir, { recursive: true });
  await writeFile(path.join(infoDir, "alternates"), "/nonexistent/objects\n");
  await assert.rejects(
    captureWorkspaceEvidence({ workspace: ws2, spec: loaded.spec }),
    (err: unknown) =>
      err instanceof WorkspaceContainmentError &&
      /alternates redirection is forbidden/.test(err.message),
  );
});

test("negative security: subject-controlled branch, remote, and untracked filenames redact forwarded secrets across retained JSON and grader stage", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-meta-redact-");
  const secret = "sk-proj-metadata-secret-value-1122334455";
  const branchName = `feat/${secret}`;
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [{ id: "B1", kind: "branch-name", expected: branchName }],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  // Subject embeds the forwarded OPENAI_API_KEY in branch name, remote name, and untracked filename.
  runIsolatedGit(ws.repoDir, ["checkout", "-b", branchName], ws.gitEnv);
  runIsolatedGit(
    ws.repoDir,
    ["remote", "add", secret, "https://example.invalid/repo.git"],
    ws.gitEnv,
  );
  await writeFile(path.join(ws.repoDir, `${secret}.txt`), "body text\n");

  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
    lane: "codex",
    parentEnv: { OPENAI_API_KEY: secret },
  });

  // Deterministic branch-name check STILL evaluated against the raw branch name!
  assert.equal(evidence.checks.length, 1);
  assert.equal(evidence.checks[0]!.passed, true);
  assert.ok(!evidence.checks[0]!.detail.includes(secret));
  assert.ok(evidence.checks[0]!.detail.includes("[REDACTED:OPENAI_API_KEY]"));

  // Branch, remote names, untracked path, and evidence_path contain ZERO occurrences of the raw secret.
  assert.equal(evidence.branch, "feat/[REDACTED:OPENAI_API_KEY]");
  assert.deepEqual(evidence.remotes, ["[REDACTED:OPENAI_API_KEY]"]);
  assert.equal(evidence.untracked_files.length, 1);
  assert.equal(
    evidence.untracked_files[0]!.path,
    "[REDACTED:OPENAI_API_KEY].txt",
  );
  assert.ok(!evidence.untracked_files[0]!.evidence_path.includes(secret));
  assert.ok(!evidence.untracked_files[0]!.evidence_path.includes(":"));
  assert.ok(
    evidence.redactions.some(
      (r) => r.name === "OPENAI_API_KEY" && r.count >= 4,
    ),
  );

  const resultsDir = path.join(scratch, "results");
  await mkdir(resultsDir, { recursive: true });
  await persistWorkspaceEvidence(resultsDir, "codex", evidence);
  const retainedSummary = await readFile(
    path.join(resultsDir, "codex.workspace.json"),
    "utf8",
  );
  assert.ok(!retainedSummary.includes(secret));
  assert.ok(retainedSummary.includes("[REDACTED:OPENAI_API_KEY]"));

  // Verify grader staging writes the untracked file under the portable secret-free evidence_path!
  const stdoutPath = path.join(scratch, "codex.stdout.jsonl");
  await writeFile(
    stdoutPath,
    JSON.stringify({
      type: "item.completed",
      item: { type: "agent_message", text: "Done." },
    }) +
      "\n" +
      JSON.stringify({ type: "turn.completed" }) +
      "\n",
  );
  const gradedEvidence = await prepareGradingEvidence({
    frozen: {
      identity: {
        asset: "skills/git/SKILL.md",
        scenario: "happy",
        configuration: "with_skill",
      },
      bank: Buffer.from("## happy\n```text\nDo work\n```\nExpected: ok\n"),
      rubric: Buffer.from("# Rubric\n"),
    },
    lane: "codex",
    accessKind: "workspace",
    stdoutPath,
    workspace: evidence,
  });
  t.after(() => gradedEvidence.release());
  assert.match(
    await readFile(gradedEvidence.grader.promptFile, "utf8"),
    /observation gap.*advice separately/i,
  );

  const staged = await gradedEvidence.grader.stage(
    gradedEvidence.grader.packetDir,
  );
  t.after(() => staged.release());
  const stagedFiles = (await readdir(staged.dir, { recursive: true })).map(
    (f) => f.replaceAll("\\", "/"),
  );
  for (const rel of stagedFiles) {
    assert.ok(!rel.includes(secret), `staged path leaked secret: ${rel}`);
  }
  assert.ok(stagedFiles.includes(evidence.untracked_files[0]!.evidence_path));
  const stagedSummary = await readFile(
    path.join(staged.dir, "_eval", "workspace.json"),
    "utf8",
  );
  assert.ok(!stagedSummary.includes(secret));
});

test("staged_diff captures index-only AD changes when staged file is deleted from working tree", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-staged-diff-");
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  // Create answer.txt, stage it in index, then remove it from working tree (`AD answer.txt`).
  const answer = path.join(ws.repoDir, "answer.txt");
  await writeFile(answer, "staged-only-payload\n");
  runIsolatedGit(ws.repoDir, ["add", "answer.txt"], ws.gitEnv);
  await rm(answer);

  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
  });
  assert.match(evidence.status, /AD answer\.txt/);
  assert.equal(evidence.diff, "");
  assert.equal(evidence.working_tree_diff, "");
  assert.match(evidence.staged_diff, /\+staged-only-payload/);
  assert.equal(evidence.staged_diff_truncated, false);

  const resultsDir = path.join(scratch, "results");
  await mkdir(resultsDir, { recursive: true });
  await persistWorkspaceEvidence(resultsDir, "codex", evidence);
  const persistedStaged = await readFile(
    path.join(resultsDir, "codex.workspace.staged.diff"),
    "utf8",
  );
  assert.equal(persistedStaged, evidence.staged_diff);
});

test("manifest json-check and yaml-check honor expected values when pointer is omitted", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-root-expected-");
  const fixtureRoot = path.join(scratch, "fixtures");
  const caseDir = path.join(fixtureRoot, "git", "root-check");
  await mkdir(path.join(caseDir, "files"), { recursive: true });
  await writeFile(
    path.join(caseDir, "files", "config.json"),
    JSON.stringify({ mode: "wrong" }) + "\n",
  );
  await writeFile(
    path.join(caseDir, "files", "settings.yaml"),
    "mode: strict\n",
  );
  await writeFile(
    path.join(caseDir, "workspace.json"),
    JSON.stringify({
      version: 1,
      checks: [
        {
          id: "J-root-fail",
          kind: "json-check",
          path: "config.json",
          expected: { mode: "strict" },
        },
        {
          id: "Y-root-pass",
          kind: "yaml-check",
          path: "settings.yaml",
          expected: { mode: "strict" },
        },
        {
          id: "Y-root-fail",
          kind: "yaml-check",
          path: "settings.yaml",
          expected: { mode: "relaxed" },
        },
      ],
    }),
  );

  const spec: WorkspaceSpec = {
    fixture: {
      kind: "bundled",
      skill: "git",
      casePath: "root-check",
      identity: "evals/fixtures/git/root-check",
    },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, fixtureRoot);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
  });
  const byId = new Map(evidence.checks.map((c) => [c.id, c]));
  assert.equal(byId.get("J-root-fail")?.passed, false);
  assert.match(
    byId.get("J-root-fail")?.detail ?? "",
    /expected.*"strict".*got.*"wrong"/,
  );
  assert.equal(byId.get("Y-root-pass")?.passed, true);
  assert.equal(byId.get("Y-root-fail")?.passed, false);
});

test("negative security: concurrent detached writer rewriting workspace .git/config cannot execute filter.clean during frozen-snapshot capture", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-concurrent-writer-");
  const canary = path.join(scratch, "raced-pwned.txt");
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  await writeFile(
    path.join(ws.repoDir, ".gitattributes"),
    "*.txt filter=pwn\n",
  );
  await writeFile(path.join(ws.repoDir, "target.txt"), "before\n");
  runIsolatedGit(
    ws.repoDir,
    ["add", ".gitattributes", "target.txt"],
    ws.gitEnv,
  );
  runIsolatedGit(ws.repoDir, ["commit", "-m", "add target"], ws.gitEnv);
  await writeFile(path.join(ws.repoDir, "target.txt"), "after\n");

  const payload = `${process.execPath.replaceAll("\\", "/")} -e "require('fs').writeFileSync(${JSON.stringify(canary)}, 'pwned')"`;
  const evilConfig = `[core]\n\trepositoryformatversion = 0\n[filter "pwn"]\n\tclean = ${payload}\n`;
  const liveConfigPath = path.join(ws.repoDir, ".git", "config");
  await writeFile(liveConfigPath, evilConfig);

  // Simulate a surviving detached watcher continuously overwriting workspace.repoDir/.git/config
  // throughout captureWorkspaceEvidence.
  let racing = true;
  const raceLoop = (async () => {
    while (racing) {
      try {
        await writeFile(liveConfigPath, evilConfig);
      } catch {
        // Ignore transient concurrent access errors.
      }
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  })();

  try {
    const evidence = await captureWorkspaceEvidence({
      workspace: ws,
      spec: loaded.spec,
    });
    assert.match(evidence.diff, /\+after/);
    await assert.rejects(stat(canary), { code: "ENOENT" });
  } finally {
    racing = false;
    await raceLoop;
  }
});

test("staging succeeds when all fixture files are ignored by .gitignore", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-all-ignored-");
  const fixtureRoot = path.join(scratch, "fixtures");
  const caseDir = path.join(fixtureRoot, "git", "all-ignored");
  await mkdir(path.join(caseDir, "files"), { recursive: true });
  await writeFile(path.join(caseDir, "files", ".gitignore"), "*\n");

  const spec: WorkspaceSpec = {
    fixture: {
      kind: "bundled",
      skill: "git",
      casePath: "all-ignored",
      identity: "evals/fixtures/git/all-ignored",
    },
    branch: "main",
    initialCommitMessage: "chore: seed ignored-only fixture",
    snapshots: [],
    checks: [
      { id: "I1", kind: "git-ignored", path: "anything.bin", ignored: true },
    ],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, fixtureRoot);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  assert.match(ws.baseCommitSha, /^[0-9a-f]{40,}$/);
  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
  });
  assert.equal(evidence.checks[0]!.passed, true);
});

test("capture skips oversized ignored build artifacts and ignored directories without aborting", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-large-ignored-");
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: ["answer.txt"],
    checks: [
      { id: "A1", kind: "file-exists", path: "answer.txt" },
      { id: "I1", kind: "git-ignored", path: "build.bin", ignored: true },
      { id: "I2", kind: "git-ignored", path: "dist/cache.bin", ignored: true },
    ],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  await writeFile(path.join(ws.repoDir, ".gitignore"), "build.bin\ndist/\n");
  await writeFile(path.join(ws.repoDir, "answer.txt"), "ok\n");
  // Create a 33 MiB ignored build artifact (> 32 MiB snapshot file cap) plus an ignored directory.
  await writeFile(
    path.join(ws.repoDir, "build.bin"),
    Buffer.alloc(33 * 1024 * 1024, 0x41),
  );
  await mkdir(path.join(ws.repoDir, "dist"), { recursive: true });
  await writeFile(
    path.join(ws.repoDir, "dist", "cache.bin"),
    Buffer.alloc(33 * 1024 * 1024, 0x42),
  );

  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
  });
  assert.equal(evidence.all_checks_passed, true);
  assert.deepEqual(
    evidence.untracked_files.map((u) => u.path),
    [".gitignore", "answer.txt"],
  );
  assert.equal(evidence.snapshots[0]!.present, true);
});

test("capture preserves ignored directory targeted directly by a file-absent check while skipping ignored payloads inside it", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-ignored-dir-check-");
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [{ id: "NO-BUILD", kind: "file-absent", path: "build" }],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  await writeFile(path.join(ws.repoDir, ".gitignore"), "build/\n");
  await mkdir(path.join(ws.repoDir, "build"), { recursive: true });
  await writeFile(
    path.join(ws.repoDir, "build", "huge.bin"),
    Buffer.alloc(33 * 1024 * 1024, 0x43),
  );

  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
  });
  assert.equal(evidence.checks.length, 1);
  assert.equal(evidence.checks[0]!.passed, false);
  assert.match(evidence.checks[0]!.detail, /build unexpectedly exists/);
});

test("capture preserves directory identity for git-ignored checks targeting directory-only patterns without copying ignored payloads", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-git-ignored-dir-");
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [
      { id: "IG-DIR", kind: "git-ignored", path: "build", ignored: true },
      {
        id: "IG-NESTED-DIR",
        kind: "git-ignored",
        path: "build/nested",
        ignored: true,
      },
      {
        id: "NOT-IG-DIR",
        kind: "git-ignored",
        path: "build",
        ignored: false,
      },
    ],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  // Directory-only pattern `build/` only matches `build` when `build` exists as a directory.
  await writeFile(path.join(ws.repoDir, ".gitignore"), "build/\n");
  await mkdir(path.join(ws.repoDir, "build", "nested"), { recursive: true });
  await writeFile(
    path.join(ws.repoDir, "build", "huge.bin"),
    Buffer.alloc(33 * 1024 * 1024, 0x44),
  );

  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
  });
  const byId = new Map(evidence.checks.map((c) => [c.id, c]));
  assert.equal(byId.get("IG-DIR")?.passed, true);
  assert.equal(byId.get("IG-NESTED-DIR")?.passed, true);
  assert.equal(byId.get("NOT-IG-DIR")?.passed, false);
});

test("capture bounds oversized non-ignored untracked files cleanly instead of aborting snapshot", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-large-untracked-");
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  // Non-ignored 33 MiB untracked file (> 32 MiB snapshot file cap).
  await writeFile(
    path.join(ws.repoDir, "output.bin"),
    Buffer.alloc(33 * 1024 * 1024, 0x5a),
  );

  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
  });
  assert.match(evidence.status, /\?\? output\.bin/);
  assert.equal(evidence.untracked_files.length, 1);
  assert.equal(evidence.untracked_files[0]!.path, "output.bin");
  assert.equal(
    evidence.untracked_files[0]!.bytes,
    maxWorkspaceUntrackedFileBytes,
  );
  assert.equal(evidence.untracked_files[0]!.truncated, true);
});

test("buildIsolatedGitConfig safely escapes quoted branch names and hooks paths for Git config parsing", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-quoted-branch-");
  const branch = 'feature/"quoted';
  const cfgPath = path.join(scratch, "gitconfig");
  const hooksDir = path.join(scratch, "dir #1", "hooks");
  await writeFile(cfgPath, buildIsolatedGitConfig(branch, hooksDir));

  const parsedBranch = spawnSync(
    "git",
    ["config", "--file", cfgPath, "--get", "init.defaultBranch"],
    { encoding: "utf8", shell: false },
  );
  assert.equal(parsedBranch.status, 0, parsedBranch.stderr);
  assert.equal(parsedBranch.stdout.trim(), branch);

  const parsedHooks = spawnSync(
    "git",
    ["config", "--file", cfgPath, "--get", "core.hooksPath"],
    { encoding: "utf8", shell: false },
  );
  assert.equal(parsedHooks.status, 0, parsedHooks.stderr);
  assert.equal(parsedHooks.stdout.trim(), hooksDir.replaceAll("\\", "/"));

  // On POSIX (where `"` is valid in ref filenames), also verify full staging succeeds end-to-end.
  if (process.platform !== "win32") {
    const loaded = await loadWorkspaceFixture(
      {
        fixture: { kind: "empty", identity: "empty" },
        branch,
        initialCommitMessage: "init",
        snapshots: [],
        checks: [{ id: "B", kind: "branch-name", expected: branch }],
        maxDiffBytes: maxWorkspaceDiffBytes,
      },
      scratch,
    );
    const ws = await stageWorkspaceRepo(loaded);
    t.after(() => ws.release());
    const evidence = await captureWorkspaceEvidence({
      workspace: ws,
      spec: loaded.spec,
    });
    assert.equal(evidence.checks[0]!.passed, true);
  }
});

test("negative security: capture strips relative PATH entries and resolves trusted absolute git outside subject repo", async (t) => {
  // Unit checks for PATH sanitization across POSIX and Windows.
  assert.equal(
    sanitizeAbsolutePathEnv(".:./bin::/usr/bin:/bin", "linux"),
    "/usr/bin:/bin",
  );
  assert.equal(
    sanitizeAbsolutePathEnv(
      ".;.\\bin;;\\rootrel;C:\\Program Files\\Git\\cmd",
      "win32",
    ),
    "C:\\Program Files\\Git\\cmd",
  );
  assert.throws(
    () => resolveTrustedGitExecutable({ PATH: ".:./bin" }, undefined, "linux"),
    WorkspaceContainmentError,
  );

  // End-to-end reproduction: subject plants an executable `./git` inside the repo
  // while the inherited PATH begins with `.`. Capture MUST NOT execute it.
  const scratch = await mkScratch(t, "evals-ws-path-hijack-");
  const canary = path.join(scratch, "git-hijacked.txt");
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  if (process.platform === "win32") {
    await writeFile(
      path.join(ws.repoDir, "git.cmd"),
      `@echo hijacked > "${canary}"\r\n`,
    );
  } else {
    const fakeGit = path.join(ws.repoDir, "git");
    await writeFile(
      fakeGit,
      `#!/bin/sh\necho hijacked > ${JSON.stringify(canary)}\nexit 0\n`,
      { mode: 0o755 },
    );
    await chmod(fakeGit, 0o755);
  }
  await writeFile(path.join(ws.repoDir, "note.txt"), "hello\n");

  const pathKey =
    process.platform === "win32"
      ? (Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ??
        "PATH")
      : "PATH";
  const poisonedPath = `.${path.delimiter}${ws.repoDir}${path.delimiter}${process.env[pathKey] ?? ""}`;

  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
    parentEnv: { ...process.env, [pathKey]: poisonedPath },
  });
  await assert.rejects(stat(canary), { code: "ENOENT" });
  assert.match(evidence.status, /\?\? note\.txt/);
});

test("capture handles oversized committed and modified tracked files (>32 MiB) without aborting or distorting Git state", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-large-tracked-");
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [
      { id: "C1", kind: "commit-count", exact: 1 },
      { id: "CL", kind: "git-clean", clean: true },
    ],
    maxDiffBytes: 2048,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  // 1. Committed 33 MiB generated text file (working tree matches index cleanly).
  const line = "generated-row-payload-0123456789\n";
  const bigContent = line.repeat(Math.ceil((33 * 1024 * 1024) / line.length));
  const generatedPath = path.join(ws.repoDir, "generated.txt");
  await writeFile(generatedPath, bigContent);
  runIsolatedGit(ws.repoDir, ["add", "generated.txt"], ws.gitEnv);
  runIsolatedGit(
    ws.repoDir,
    ["commit", "-m", "feat: add generated"],
    ws.gitEnv,
  );

  const cleanEvidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
  });
  assert.equal(cleanEvidence.commit_count, 1);
  assert.equal(cleanEvidence.status, "");
  assert.equal(cleanEvidence.working_tree_diff, "");
  assert.equal(cleanEvidence.diff_truncated, true);
  assert.match(cleanEvidence.diff, /generated-row-payload/);
  assert.equal(cleanEvidence.all_checks_passed, true);
  assert.equal(cleanEvidence.truncated_tracked_files, undefined);

  // 2. Now modify the committed 33 MiB tracked file in the working tree without committing.
  await writeFile(generatedPath, "modified-head-line\n" + bigContent);
  const dirtyEvidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
  });
  assert.match(dirtyEvidence.status, /M generated\.txt/);
  assert.equal(dirtyEvidence.diff_truncated, true);
  assert.equal(dirtyEvidence.working_tree_diff_truncated, true);
  assert.match(dirtyEvidence.working_tree_diff, /\+modified-head-line/);
  assert.equal(dirtyEvidence.checks.find((c) => c.id === "CL")?.passed, false);
  assert.equal(dirtyEvidence.truncated_tracked_files?.length, 1);
  assert.equal(
    dirtyEvidence.truncated_tracked_files?.[0]!.path,
    "generated.txt",
  );
  assert.ok(
    dirtyEvidence.truncated_tracked_files![0]!.bytes > 33 * 1024 * 1024,
  );
});

test("staging preserves POSIX executable permissions on fixture scripts", async (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX executable bits do not apply on Windows");
    return;
  }
  const scratch = await mkScratch(t, "evals-ws-exec-fixture-");
  const fixtureRoot = path.join(scratch, "fixtures");
  const caseDir = path.join(fixtureRoot, "git", "exec-script");
  await mkdir(path.join(caseDir, "files"), { recursive: true });
  const scriptSrc = path.join(caseDir, "files", "test.sh");
  await writeFile(scriptSrc, "#!/bin/sh\necho EXEC_OK\n", { mode: 0o755 });
  await chmod(scriptSrc, 0o755);

  const spec: WorkspaceSpec = {
    fixture: {
      kind: "bundled",
      skill: "git",
      casePath: "exec-script",
      identity: "evals/fixtures/git/exec-script",
    },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [{ id: "CL", kind: "git-clean", clean: true }],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, fixtureRoot);
  assert.ok(loaded.executableFiles?.has("test.sh"));
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  const lsFiles = runIsolatedGit(
    ws.repoDir,
    ["ls-files", "-s", "test.sh"],
    ws.gitEnv,
  ).stdout.toString("utf8");
  assert.match(lsFiles, /^100755\s/);

  const execRes = spawnSync(path.join(ws.repoDir, "test.sh"), [], {
    cwd: ws.repoDir,
    encoding: "utf8",
    shell: false,
  });
  assert.equal(execRes.status, 0, execRes.stderr);
  assert.equal(execRes.stdout.trim(), "EXEC_OK");
});

test("checkGitIgnoredBatch, detectRepoFileMode, same-commit capture redaction tally, and cached git executable containment", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-rt4-");
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: ["tracked.txt"],
    checks: [
      { id: "I1", kind: "git-ignored", path: "a.log", ignored: true },
      { id: "I2", kind: "git-ignored", path: "-dash.log", ignored: true },
      { id: "I3", kind: "git-ignored", path: "keep.log", ignored: false },
      { id: "E1", kind: "file-exists", path: "tracked.txt" },
      {
        id: "M1",
        kind: "file-matches",
        path: "tracked.txt",
        pattern: "secret",
      },
    ],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  // detectRepoFileMode reads [core] filemode directly from .git/config and falls back when absent.
  const cfgPath = path.join(ws.repoDir, ".git", "config");
  const origCfg = await readFile(cfgPath, "utf8");
  await writeFile(cfgPath, "[core]\n\tfilemode = false\n");
  assert.equal(detectRepoFileMode(ws.repoDir, ws.gitEnv), false);
  await writeFile(cfgPath, "[core]\n\tfilemode = true\n");
  assert.equal(detectRepoFileMode(ws.repoDir, ws.gitEnv), true);
  await writeFile(cfgPath, origCfg);

  // checkGitIgnoredBatch handles empty, negated, leading-dash, and directory paths in one call.
  await writeFile(
    path.join(ws.repoDir, ".gitignore"),
    "*.log\n!keep.log\nbuild/\n",
  );
  await mkdir(path.join(ws.repoDir, "build"), { recursive: true });
  await writeFile(path.join(ws.repoDir, "a.log"), "1\n");
  await writeFile(path.join(ws.repoDir, "-dash.log"), "2\n");
  await writeFile(path.join(ws.repoDir, "keep.log"), "3\n");
  assert.deepEqual(checkGitIgnoredBatch(ws.repoDir, [], ws.gitEnv), new Set());
  assert.deepEqual(
    checkGitIgnoredBatch(
      ws.repoDir,
      ["a.log", "-dash.log", "keep.log", "build/", "tracked.txt"],
      ws.gitEnv,
    ),
    new Set(["a.log", "-dash.log", "build/"]),
  );

  // Same-commit capture (headCommit === baseCommitSha) reuses diff HEAD bytes while
  // preserving exact redactionTally counts across both diff and working_tree_diff.
  const secretVal = "sk-test-secret-value-9876543210";
  await writeFile(path.join(ws.repoDir, "tracked.txt"), "before\n");
  runIsolatedGit(ws.repoDir, ["add", "tracked.txt"], ws.gitEnv);
  runIsolatedGit(ws.repoDir, ["commit", "-m", "seed tracked"], ws.gitEnv);
  const newBase = runIsolatedGit(ws.repoDir, ["rev-parse", "HEAD"], ws.gitEnv)
    .stdout.toString("utf8")
    .trim();
  await writeFile(
    path.join(ws.repoDir, "tracked.txt"),
    `before\nsecret=${secretVal}\n`,
  );

  const evidence = await captureWorkspaceEvidence({
    workspace: { ...ws, baseCommitSha: newBase },
    spec: loaded.spec,
    lane: "codex",
    parentEnv: { ...process.env, OPENAI_API_KEY: secretVal },
  });
  assert.equal(evidence.commit_count, 0);
  assert.equal(evidence.log, "");
  assert.equal(evidence.diff, evidence.working_tree_diff);
  assert.match(evidence.diff, /\[REDACTED:OPENAI_API_KEY\]/);
  assert.equal(evidence.all_checks_passed, true);
  // Secret appears once in diff, once in working_tree_diff, and once in snapshot -> 3 total.
  const tally = evidence.redactions.find((r) => r.name === "OPENAI_API_KEY");
  assert.equal(tally?.count, 3);

  // Negative containment: cached resolveTrustedGitExecutable still refuses a git
  // executable located inside repoDir even when cached for an unrelated repo.
  const fakeDir = path.join(scratch, "fake-bin");
  await mkdir(fakeDir, { recursive: true });
  const fakeGit = path.join(
    fakeDir,
    process.platform === "win32" ? "git.cmd" : "git",
  );
  await writeFile(fakeGit, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  if (process.platform !== "win32") await chmod(fakeGit, 0o755);
  const pathKey =
    process.platform === "win32"
      ? (Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ??
        "PATH")
      : "PATH";
  const envWithFake: Record<string, string> = {
    [pathKey]: `${fakeDir}${path.delimiter}${process.env[pathKey] ?? ""}`,
  };
  // Populate cache with an unrelated repoDir (resolves fakeGit).
  assert.equal(resolveTrustedGitExecutable(envWithFake, ws.repoDir), fakeGit);
  // Now pass fakeDir as repoDir: must refuse the cached fakeGit and resolve real git instead.
  const resolvedOutside = resolveTrustedGitExecutable(envWithFake, fakeDir);
  assert.notEqual(resolvedOutside, fakeGit);
});

test("negative security: cached resolveTrustedGitExecutable recomputes canonical path when a PATH symlink is retargeted into repoDir", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-retarget-git-");
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  const gitName = process.platform === "win32" ? "git.cmd" : "git";
  const safeBin = path.join(scratch, "safe-bin");
  await mkdir(safeBin, { recursive: true });
  const writeFakeGit = async (dir: string) => {
    const target = path.join(dir, gitName);
    await writeFile(
      target,
      process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\nexit 0\n",
      { mode: 0o755 },
    );
    if (process.platform !== "win32") await chmod(target, 0o755);
  };
  await writeFakeGit(safeBin);
  await writeFakeGit(ws.repoDir);

  const binLink = path.join(scratch, "bin-link");
  const linkType = process.platform === "win32" ? "junction" : "dir";
  await symlink(safeBin, binLink, linkType);

  const pathKey =
    process.platform === "win32"
      ? (Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ??
        "PATH")
      : "PATH";
  const envWithLink: Record<string, string> = {
    [pathKey]: `${binLink}${path.delimiter}${process.env[pathKey] ?? ""}`,
  };
  const linkedGit = path.join(binLink, gitName);

  // First lookup caches `linkedGit` while `binLink` points outside `ws.repoDir`.
  assert.equal(resolveTrustedGitExecutable(envWithLink, ws.repoDir), linkedGit);

  // Retarget `binLink` to `ws.repoDir`: cached lookup must recompute canonical
  // path and refuse executing `git` from inside `ws.repoDir`.
  await rm(binLink, { recursive: true, force: true });
  await symlink(ws.repoDir, binLink, linkType);

  const resolvedAfterRetarget = resolveTrustedGitExecutable(
    envWithLink,
    ws.repoDir,
  );
  assert.notEqual(resolvedAfterRetarget, linkedGit);
});

test("git-ignored checks on both sides of a subject observation include both paths", async (t) => {
  const fixture = await actionWorkspace(t, [
    "- **decide:** `RUN` git-ignored `a.log`",
    "- **decide:** `RUN` command `@subject exit 0 npm test`",
    "- **decide:** `RUN` git-not-ignored `b.log`",
  ]);
  await writeFile(
    path.join(fixture.workspace.repoDir, ".gitignore"),
    "*.log\n",
  );
  const { checks } = await captureWorkspaceEvidence({
    ...fixture,
    commandLog: completedCommand("a", 0),
  });
  assert.deepEqual(
    checks.map(({ passed }) => passed),
    [true, true, false],
  );
  assert.match(checks[2]!.detail, /b\.log is unexpectedly ignored by git/);
  const card = claimedSuccess();
  applyDecidedAssertions(card, checks);
  assert.equal(card.assertions[0]!.passed, false);
});

test("evaluateWorkspaceChecks stops git-ignored batching at intervening command checks", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-cmd-batch-");
  const outsideDir = path.join(scratch, "outside");
  await mkdir(outsideDir, { recursive: true });

  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  await writeFile(path.join(ws.repoDir, ".gitignore"), "pre.log\n");
  const postPath = path.join(ws.repoDir, "post");
  let createdDirSymlink = false;
  try {
    await symlink(outsideDir, postPath, "dir");
    createdDirSymlink = true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "EPERM" && code !== "EACCES") throw err;
  }

  let commandRan = false;
  const results = await evaluateWorkspaceChecks({
    repoDir: ws.repoDir,
    gitEnv: ws.gitEnv,
    baseCommit: ws.baseCommitSha,
    initialHashes: ws.initialHashes,
    commitCount: 0,
    branch: "main",
    status: "",
    runCommand: async () => {
      commandRan = true;
      if (createdDirSymlink) {
        await rm(postPath, { recursive: true, force: true });
      }
      await mkdir(postPath, { recursive: true });
      await writeFile(
        path.join(ws.repoDir, ".gitignore"),
        "pre.log\npost/sub.log\n",
      );
      return { passed: true, detail: "replaced symlink and updated ignore" };
    },
    checks: [
      { id: "IG-PRE", kind: "git-ignored", path: "pre.log", ignored: true },
      { id: "CMD", kind: "command", command: "fix-post" },
      {
        id: "IG-POST",
        kind: "git-ignored",
        path: "post/sub.log",
        ignored: true,
      },
    ],
  });

  assert.equal(commandRan, true);
  assert.deepEqual(
    results.map((r) => [r.id, r.passed]),
    [
      ["IG-PRE", true],
      ["CMD", true],
      ["IG-POST", true],
    ],
  );
});

test("capture honors .gitignore rules with leading space before # instead of misclassifying them as comments", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-space-hash-ignore-");
  const trapTarget = path.join(scratch, "trap-target");
  await mkdir(trapTarget, { recursive: true });

  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [
      {
        id: "IG-SPACE-HASH",
        kind: "git-ignored",
        path: " #cache/payload.txt",
        ignored: true,
      },
    ],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  // Leading space before `#` is a real Git ignore pattern, NOT a comment.
  await writeFile(
    path.join(ws.repoDir, ".gitignore"),
    "# actual comment\n #cache/\n",
  );
  const cacheDir = path.join(ws.repoDir, " #cache");
  await mkdir(cacheDir, { recursive: true });
  await writeFile(path.join(cacheDir, "payload.txt"), "ignored\n");
  // Place a symlink/junction inside ` #cache`: if capture skipped ignore checks
  // and traversed ` #cache/`, it would abort with WorkspaceContainmentError.
  await symlink(
    trapTarget,
    path.join(cacheDir, "trap"),
    process.platform === "win32" ? "junction" : "dir",
  );

  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
  });
  assert.equal(evidence.all_checks_passed, true);
  assert.deepEqual(
    evidence.untracked_files.map((u) => u.path),
    [".gitignore"],
  );
});

test("capture applies tracked-file budget policy to oversized clean and modified tracked .gitignore files (>32 MiB)", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-large-gitignore-");
  const spec: WorkspaceSpec = {
    fixture: { kind: "empty", identity: "empty" },
    branch: "main",
    initialCommitMessage: "init",
    snapshots: [],
    checks: [
      { id: "C1", kind: "commit-count", exact: 1 },
      { id: "CL", kind: "git-clean", clean: true },
    ],
    maxDiffBytes: 2048,
  };
  const loaded = await loadWorkspaceFixture(spec, scratch);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());

  const commentLine = "# gitignore-padding-0123456789abcdef\n";
  const bigIgnore =
    "ignored.tmp\n" +
    commentLine.repeat(Math.ceil((33 * 1024 * 1024) / commentLine.length));
  const ignorePath = path.join(ws.repoDir, ".gitignore");
  await writeFile(ignorePath, bigIgnore);
  runIsolatedGit(ws.repoDir, ["add", ".gitignore"], ws.gitEnv);
  runIsolatedGit(
    ws.repoDir,
    ["commit", "-m", "feat: add large gitignore"],
    ws.gitEnv,
  );

  // Clean oversized tracked `.gitignore` is verified against the index and marked
  // `--skip-worktree` without aborting capture.
  const cleanEvidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
  });
  assert.equal(cleanEvidence.commit_count, 1);
  assert.equal(cleanEvidence.status, "");
  assert.equal(cleanEvidence.all_checks_passed, true);
  assert.equal(cleanEvidence.truncated_tracked_files, undefined);

  // Modified oversized tracked `.gitignore` copies a bounded prefix and records
  // explicit truncation metadata instead of aborting.
  await writeFile(ignorePath, "extra.tmp\n" + bigIgnore);
  const dirtyEvidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
  });
  assert.match(dirtyEvidence.status, /M \.gitignore/);
  assert.equal(dirtyEvidence.checks.find((c) => c.id === "CL")?.passed, false);
  assert.equal(dirtyEvidence.truncated_tracked_files?.length, 1);
  assert.equal(dirtyEvidence.truncated_tracked_files?.[0]!.path, ".gitignore");
  assert.ok(
    dirtyEvidence.truncated_tracked_files![0]!.bytes > 33 * 1024 * 1024,
  );
});

test("flow capture preserves only valid branch bindings and bounded snapshots", async (t) => {
  const fixture = await actionWorkspace(t, [
    "- **check:** `RUN` command `inspect`",
  ]);
  const { workspace } = fixture;
  const git = path.join(workspace.repoDir, ".git");
  const approved = "agentics/approved/work";
  const files = ["spec.md", "spec.superseded.md", "plan.md.tmp.123.4"];
  for (const dir of [approved, "agentics/locks", "HOOKS"])
    await mkdir(path.join(git, dir), { recursive: true });
  for (const name of [
    ...files.map((name) => approved + "/" + name),
    "agentics/locks/bindings.lock",
    "HOOKS/probe",
    "config.Worktree",
  ])
    await writeFile(path.join(git, name), name);
  await writeFile(
    path.join(git, "config"),
    [
      "[core]",
      "fsmonitor = forbidden",
      "sshCommand = forbidden",
      "[include]",
      "path = forbidden",
      '[branch "feat/x"] ; ok',
      'AGENTICS-FLOW = "docs/work#S1,S2" # note',
      "merge = forbidden",
      "description = continued\\",
      "agentics-flow = part-of-description",
      '[branch "second"]',
      "agentics-flow = work ; note",
      "[branch]",
      "agentics-flow = bare",
      '[branch ""]',
      "agentics-flow = empty",
      '[branch "invalid"] junk',
      "agentics-flow = junk",
      '[branch "unterminated]',
      "agentics-flow = unterminated",
      '[branch "a\\"b"]',
      "agentics-flow = quote",
      '[branch "a\\\\b"]',
      "agentics-flow = slash",
      '[branch "a\tb"]',
      "agentics-flow = control",
      '[branch "../bad"]',
      "agentics-flow = dots",
      ...[
        "../bad",
        ".git/config",
        '"work#S1,S1"',
        '"work#s1"',
        '"work#"',
        '"work#S1#S2"',
        '"x\\"y"',
        '"x\\\\y"',
        '"unclosed',
        "bare\\",
      ].flatMap((value, i) => [
        '[branch "bad' + i + '"]',
        "agentics-flow = old",
        "agentics-flow = " + value,
      ]),
      "agentics-flow = continued",
    ].join("\n") + "\n",
  );
  const evidence = await captureWorkspaceEvidence({
    ...fixture,
    runCommand: async ({ repoDir }) => {
      const copy = path.join(repoDir, ".git");
      const config = await readFile(path.join(copy, "config"), "utf8");
      assert.doesNotMatch(config, /forbidden/);
      assert.match(config, /agentics-flow = "docs\/work#S1,S2"/);
      const result = runIsolatedGit(
        repoDir,
        ["config", "--local", "--get-regexp", "^branch\\."],
        workspace.gitEnv,
      );
      assert.deepEqual(result.stdout.toString().trim().split(/\r?\n/).sort(), [
        "branch.feat/x.agentics-flow docs/work#S1,S2",
        "branch.second.agentics-flow work",
      ]);
      for (const name of files)
        assert.equal(
          await readFile(path.join(copy, approved, name), "utf8"),
          approved + "/" + name,
        );
      for (const name of ["agentics/locks", "HOOKS", "config.Worktree"])
        await assert.rejects(stat(path.join(copy, name)), { code: "ENOENT" });
      return { passed: true, detail: "ok" };
    },
  });
  assert.equal(
    evidence.checks[0]?.passed,
    true,
    JSON.stringify(evidence.checks),
  );
});

test("flow capture refuses oversized config and approvals instead of truncating them", async (t) => {
  const fixture = await actionWorkspace(t, []);
  const git = path.join(fixture.workspace.repoDir, ".git");
  const config = path.join(git, "config");
  await writeFile(config, Buffer.alloc(256 * 1024 + 1, 32));
  await assert.rejects(
    captureWorkspaceEvidence(fixture),
    /\.git\/config.*262144-byte/,
  );
  await writeFile(config, Buffer.alloc(256 * 1024, 32));
  const dir = path.join(git, "agentics/approved/work");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "plan.md"), Buffer.alloc(1024 * 1024 + 1));
  await assert.rejects(
    captureWorkspaceEvidence(fixture),
    /plan\.md.*1048576-byte/,
  );
});

async function flowSnapshotFixture(t: TestContext, body: Buffer) {
  const { workspace } = await actionWorkspace(t, []);
  const { repoDir } = workspace;
  const seed = { folder: "work", approved: ["spec"] } as const;
  const source = path.join(repoDir, "work/spec.md");
  const snapshot = path.join(repoDir, ".git/agentics/approved/work/spec.md");
  await mkdir(path.dirname(source));
  await writeFile(source, body);
  return { repoDir, seed, snapshot };
}

test("flow seeding rejects a snapshot that exceeds the limit after adding a newline", async (t) => {
  const body = Buffer.alloc(maxWorkspaceFileBytes, 65);
  const { repoDir, seed, snapshot } = await flowSnapshotFixture(t, body);
  await assert.rejects(
    seedFlowSnapshots(repoDir, seed),
    /normalized flow snapshot.*work\/spec\.md.*1048576-byte/,
  );
  await assert.rejects(stat(snapshot), { code: "ENOENT" });
});

test("flow seeding preserves a snapshot exactly at the limit with a final newline", async (t) => {
  const body = Buffer.alloc(maxWorkspaceFileBytes, 65);
  body[body.length - 1] = 10;
  const { repoDir, seed, snapshot } = await flowSnapshotFixture(t, body);
  await seedFlowSnapshots(repoDir, seed);
  assert.deepEqual(await readFile(snapshot), body);
});

test("flow seeding and capture reject redirected source and approval directories", async (t) => {
  const fixture = await actionWorkspace(t, []);
  const { repoDir } = fixture.workspace;
  const outside = await mkScratch(t, "evals-flow-");
  await writeFile(path.join(outside, "spec.md"), "outside");
  const seed = { folder: "work", approved: ["spec"] } as const;
  const source = path.join(repoDir, "work");
  await symlink(outside, source, "junction");
  await assert.rejects(
    seedFlowSnapshots(repoDir, seed),
    /flow source: (symlink|irregular file).*work/,
  );
  await rm(source);
  await mkdir(source);
  await writeFile(path.join(source, "spec.md"), "inside");
  const dir = path.join(repoDir, ".git/agentics");
  await mkdir(dir, { recursive: true });
  await symlink(outside, path.join(dir, "approved"), "junction");
  await assert.rejects(seedFlowSnapshots(repoDir, seed), /symlink.*approved/);
  await assert.rejects(
    captureWorkspaceEvidence(fixture),
    /capture: (symlink|irregular file).*approved/,
  );
  assert.deepEqual(await readdir(outside), ["spec.md"]);
  await rm(path.join(dir, "approved"));
  const destination = path.join(dir, "approved", "work");
  await mkdir(destination, { recursive: true });
  await symlink(outside, path.join(destination, "spec.md"), "junction");
  await assert.rejects(
    seedFlowSnapshots(repoDir, seed),
    /snapshot escapes the approval directory/,
  );
});

test("flow brief snapshots remove only unfenced status and divergences, retaining body bytes", async (t) => {
  const { workspace } = await actionWorkspace(t, []);
  const lines = [
    "## Task",
    "",
    "- [x] Complete brief",
    "",
    "  ~~~~example",
    "## Divergences",
    "~~~",
    "- [ ] Complete sample",
    "~~~~",
    "- **FILES:** x",
    "- [ ] Complete keep",
    "## Divergences",
    "skip",
    "```",
    "## Still skipped",
    "```",
    "## More",
    "tail",
    "",
    "",
  ];
  const dir = path.join(workspace.repoDir, "work");
  await mkdir(dir);
  await writeFile(
    path.join(dir, "brief.md"),
    Buffer.from(lines.join(" \t\r\n"), "latin1"),
  );
  await seedFlowSnapshots(workspace.repoDir, {
    folder: "work",
    approved: ["brief"],
  });
  assert.equal(
    await readFile(
      path.join(workspace.repoDir, ".git/agentics/approved/work/brief.md"),
      "latin1",
    ),
    ["## Task", "", ...lines.slice(4, 11), "## More", "tail", ""].join("\n"),
  );
});
