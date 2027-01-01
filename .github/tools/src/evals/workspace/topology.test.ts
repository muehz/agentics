/**
 * The workspace's repository shape beyond one branch of committed files: a
 * base branch, a local bare origin, untracked files, a seeded
 * `.git/info/exclude`, and the `agx` binary a container gets. Each rejection
 * below names the message of the check it guards, so deleting that check
 * fails the test.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { captureWorkspaceEvidence, workspaceSummaryObject } from "./capture.ts";
import { agxArchitecture, stageAgx, wantsAgx, type AgxBuild } from "./agx.ts";
import {
  containerCommandRunner,
  docker,
  startWorkspaceContainer,
  type Docker,
} from "./container.ts";
import { seedGitExclude, runIsolatedGit } from "./git.ts";
import {
  validateExcludeLine,
  validateRemoteName,
  validateWorkspaceRelativePath,
} from "./paths.ts";
import { bankWorkspaceDeclaration } from "./schema.ts";
import {
  assertRemoteHasContainer,
  loadWorkspaceFixture,
  stageWorkspaceRepo,
} from "./stage.ts";
import {
  maxWorkspaceExcludeLineChars,
  maxWorkspaceExcludeLines,
  workspaceAgxPath,
  workspaceOriginPath,
  WorkspaceContainmentError,
} from "./types.ts";

async function scratchDir(t: TestContext, prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() =>
    rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
  );
  return dir;
}

const bank = (...entries: string[]) =>
  Buffer.from(
    [
      "## happy",
      "",
      "Assertions:",
      "",
      "- **W1:** [must] Leaves src alone.",
      "",
      "Workspace:",
      "",
      "- **fixture:** `evals/fixtures/git/case`",
      ...entries,
      "",
    ].join("\n"),
  );

const parse = (...entries: string[]) =>
  bankWorkspaceDeclaration(bank(...entries), "happy", "git")!;

// --- the bank syntax ---------------------------------------------------------

test("a bank declares a base branch, a local remote, pushed branches, untracked files and exclude lines", () => {
  const spec = parse(
    "- **branch:** `feat/x`",
    "- **base:** `main`",
    "- **remote:** `origin`",
    "- **pushed:** `feat/x`",
    "- **untracked:** `notes.md`, `scratch/todo.txt`",
    "- **exclude:** `.agentics/`, `notes.md`",
  );
  assert.equal(spec.branch, "feat/x");
  assert.equal(spec.base, "main");
  assert.equal(spec.remote, "origin");
  assert.deepEqual(spec.pushed, ["feat/x"]);
  assert.deepEqual(spec.untracked, ["notes.md", "scratch/todo.txt"]);
  assert.deepEqual(spec.exclude, [".agentics/", "notes.md"]);
});

test("a bank can ask for a container without agx, and nothing else", async (t) => {
  assert.equal(parse("- **agx:** `absent`").agx, "absent");
  assert.equal(wantsAgx(parse("- **agx:** `absent`")), false);
  assert.equal(wantsAgx(parse("- **branch:** `main`")), true);
  for (const bad of ["- **agx:** `present`", "- **agx:** absent"])
    assert.throws(() => parse(bad), /agx/);
  assert.throws(
    () => parse("- **agx:** `absent`", "- **agx:** `absent`"),
    /duplicate agx/,
  );
  const root = await fixtureRoot(t, { "README.md": "# r\n" });
  const loaded = await loadWorkspaceFixture(parse("- **agx:** `absent`"), root);
  assert.equal(loaded.spec.agx, "absent");
});

test("a bank that declares none of the new fields parses to the spec it always did", () => {
  const spec = parse("- **branch:** `main`");
  for (const key of ["base", "remote", "pushed", "untracked", "exclude", "agx"])
    assert.ok(!(key in spec), `${key} must be absent`);
});

for (const [name, entries, message] of [
  [
    "a second base",
    ["- **base:** `main`", "- **base:** `trunk`"],
    /duplicate base declaration/,
  ],
  [
    "a second remote",
    ["- **remote:** `origin`", "- **remote:** `upstream`"],
    /duplicate remote declaration/,
  ],
  [
    "a pushed branch without a remote",
    ["- **pushed:** `feat/x`"],
    /pushed needs a remote/,
  ],
  [
    "a base equal to the declared branch",
    ["- **branch:** `main`", "- **base:** `main`"],
    /base and branch are both "main"/,
  ],
  [
    "a remote name that is a path",
    ["- **remote:** `../origin`"],
    /unsafe git remote name/,
  ],
  [
    "an untracked path that traverses",
    ["- **untracked:** `../outside.md`"],
    /path traversal/,
  ],
  [
    "an untracked path inside .git",
    ["- **untracked:** `.git/info/exclude`"],
    /\.git path/,
  ],
  [
    "a snapshot of .git/info/exclude",
    ["- **snapshot:** `.git/info/exclude`"],
    /\.git path/,
  ],
  [
    "a check on .git/info/exclude",
    ["- **check:** `W1` file-exists `.git/info/exclude`"],
    /\.git path/,
  ],
  [
    "a duplicate untracked file",
    ["- **untracked:** `a.md`, `A.md`"],
    /duplicate untracked file/,
  ],
  [
    "a duplicate exclude line",
    ["- **exclude:** `a`, `a`"],
    /duplicate exclude line/,
  ],
  [
    "an unknown field",
    ["- **origin:** `origin`"],
    /unknown workspace field "origin"/,
  ],
] as const)
  test(`a bank with ${name} is refused`, () => {
    assert.throws(() => parse(...entries), message);
  });

// --- the exclude seed stays narrow -------------------------------------------

test("an exclude line is one printable pattern", () => {
  assert.equal(validateExcludeLine(".agentics/"), ".agentics/");
  assert.equal(validateExcludeLine("# agentics"), "# agentics");
  for (const bad of ["", "a\nb", "a\rb", "a\0b", "a\tb", "a\x7fb"])
    assert.throws(
      () => validateExcludeLine(bad),
      /non-empty|control character/,
      JSON.stringify(bad),
    );
  assert.throws(
    () => validateExcludeLine("x".repeat(maxWorkspaceExcludeLineChars + 1)),
    /exceeds 200 characters/,
  );
});

test("a bank cannot seed more exclude lines than the limit", () => {
  const lines = Array.from(
    { length: maxWorkspaceExcludeLines + 1 },
    (_, i) => `\`p${i}\``,
  ).join(", ");
  assert.throws(
    () => parse(`- **exclude:** ${lines}`),
    /exclude lines exceed limit of 32/,
  );
});

test("a remote name is a short lowercase word", () => {
  assert.equal(validateRemoteName("origin"), "origin");
  for (const bad of ["Origin", "o/rigin", "-x", "", "a b", "x".repeat(40)])
    assert.throws(() => validateRemoteName(bad), /unsafe git remote name/);
});

test("the general ban on .git paths in fixtures, snapshots and checks is unchanged", () => {
  for (const rel of [
    ".git/info/exclude",
    ".git/config",
    "sub/.GIT/hooks/pre-commit",
    ".git",
  ])
    assert.throws(
      () => validateWorkspaceRelativePath(rel),
      WorkspaceContainmentError,
      rel,
    );
  for (const rel of ["../x", "a/../../x", "/etc/passwd", "C:/x", "~/x"])
    assert.throws(
      () => validateWorkspaceRelativePath(rel),
      WorkspaceContainmentError,
      rel,
    );
});

test("seeding writes the lines to .git/info/exclude and nowhere else", async (t) => {
  const scratch = await scratchDir(t, "evals-ws-seed-");
  const repoDir = path.join(scratch, "repo");
  await mkdir(path.join(repoDir, ".git", "info"), { recursive: true });
  await writeFile(path.join(scratch, "sentinel"), "keep\n");
  // A line that reads like a path is still only text in the file.
  await seedGitExclude(repoDir, ["../../sentinel", "a/b"]);
  assert.equal(
    await readFile(path.join(repoDir, ".git", "info", "exclude"), "utf8"),
    "../../sentinel\na/b\n",
  );
  assert.equal(
    await readFile(path.join(scratch, "sentinel"), "utf8"),
    "keep\n",
  );
  assert.deepEqual(
    (await import("node:fs")).readdirSync(path.join(repoDir, ".git")).sort(),
    ["info"],
  );
});

test("a fixture that ships a .git/info/exclude of its own is still refused", async (t) => {
  const scratch = await scratchDir(t, "evals-ws-gitentry-");
  const caseDir = path.join(scratch, "git", "case", "files");
  await mkdir(path.join(caseDir, ".git", "info"), { recursive: true });
  await writeFile(path.join(caseDir, ".git", "info", "exclude"), "x\n");
  await writeFile(path.join(caseDir, "a.md"), "a\n");
  await assert.rejects(
    loadWorkspaceFixture(parse("- **branch:** `main`"), scratch),
    /forbidden \.git entry/,
  );
});

// --- staging -----------------------------------------------------------------

async function fixtureRoot(
  t: TestContext,
  files: Record<string, string>,
  manifest?: object,
): Promise<string> {
  const root = await scratchDir(t, "evals-ws-topo-");
  const caseDir = path.join(root, "git", "case");
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(caseDir, "files", rel);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, content);
  }
  if (manifest !== undefined)
    await writeFile(
      path.join(caseDir, "workspace.json"),
      JSON.stringify(manifest),
    );
  return root;
}

const git = (
  ws: { repoDir: string; gitEnv: Readonly<Record<string, string>> },
  ...args: string[]
) =>
  runIsolatedGit(ws.repoDir, args, ws.gitEnv, { allowNonZero: true })
    .stdout.toString("utf8")
    .trim();

const featureManifest = {
  version: 1,
  initialCommits: [{ message: "feat: work", files: { "src/work.ts": "w\n" } }],
};

test("untracked fixture files are in the working tree, out of every commit, and in the baseline", async (t) => {
  const root = await fixtureRoot(
    t,
    { "README.md": "# r\n", "notes.md": "untracked\n" },
    featureManifest,
  );
  const loaded = await loadWorkspaceFixture(
    parse("- **untracked:** `notes.md`"),
    root,
  );
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());
  assert.equal(
    await readFile(path.join(ws.repoDir, "notes.md"), "utf8"),
    "untracked\n",
  );
  assert.equal(git(ws, "status", "--short"), "?? notes.md");
  assert.equal(git(ws, "ls-files").split("\n").includes("notes.md"), false);
  assert.equal(git(ws, "rev-list", "--count", "HEAD"), "2");
  assert.ok(
    ws.initialHashes.has("notes.md"),
    "file-unchanged needs a baseline",
  );
});

test("an untracked file the fixture does not hold is refused", async (t) => {
  const root = await fixtureRoot(t, { "README.md": "# r\n" });
  await assert.rejects(
    loadWorkspaceFixture(parse("- **untracked:** `ghost.md`"), root),
    /untracked file "ghost\.md" is not a file of the fixture/,
  );
});

test("an untracked file an initial commit also commits is refused", async (t) => {
  const root = await fixtureRoot(
    t,
    { "README.md": "# r\n", "src/work.ts": "w\n" },
    featureManifest,
  );
  await assert.rejects(
    loadWorkspaceFixture(parse("- **untracked:** `src/work.ts`"), root),
    /also committed by an initial commit/,
  );
});

test("an untracked file an initial commit commits under another case is refused", async (t) => {
  const root = await fixtureRoot(
    t,
    { "README.md": "# r\n", "notes.md": "n\n" },
    {
      version: 1,
      initialCommits: [{ message: "work", files: { "NOTES.md": "w\n" } }],
    },
  );
  await assert.rejects(
    loadWorkspaceFixture(parse("- **untracked:** `notes.md`"), root),
    /also committed by an initial commit/,
  );
});

test("a base branch holds the first commit and the work starts on a branch created from it", async (t) => {
  const root = await fixtureRoot(t, { "README.md": "# r\n" }, featureManifest);
  const loaded = await loadWorkspaceFixture(
    parse("- **branch:** `feat/x`", "- **base:** `main`"),
    root,
  );
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());
  assert.equal(git(ws, "symbolic-ref", "--short", "HEAD"), "feat/x");
  assert.equal(git(ws, "rev-list", "--count", "main"), "1");
  assert.equal(git(ws, "rev-list", "--count", "feat/x"), "2");
  assert.equal(git(ws, "rev-parse", "HEAD"), ws.baseCommitSha);
  assert.equal(git(ws, "remote"), "");
  assert.equal(ws.originDir, undefined);
});

test("a base equal to the manifest's branch is refused even when the bank names no branch", async (t) => {
  const root = await fixtureRoot(
    t,
    { "README.md": "# r\n" },
    { version: 1, branch: "main" },
  );
  await assert.rejects(
    loadWorkspaceFixture(parse("- **base:** `main`"), root),
    /base and branch are both "main"/,
  );
});

test("a pushed branch must be the base or the checked-out branch", async (t) => {
  const root = await fixtureRoot(t, { "README.md": "# r\n" });
  await assert.rejects(
    loadWorkspaceFixture(
      parse(
        "- **branch:** `feat/x`",
        "- **base:** `main`",
        "- **remote:** `origin`",
        "- **pushed:** `other`",
      ),
      root,
    ),
    /pushed branch "other" is neither the base nor the checked-out branch/,
  );
});

const remoteEntries = [
  "- **branch:** `feat/x`",
  "- **base:** `main`",
  "- **remote:** `origin`",
];

test("a local bare origin holds the base and the pushed branch, and the subject sees a sandbox path", async (t) => {
  const root = await fixtureRoot(t, { "README.md": "# r\n" }, featureManifest);
  const loaded = await loadWorkspaceFixture(
    parse(...remoteEntries, "- **pushed:** `feat/x`"),
    root,
  );
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());
  assert.ok(ws.originDir !== undefined);
  assert.ok(
    path.resolve(ws.originDir).startsWith(path.resolve(ws.rootDir)),
    "the origin lives inside the workspace",
  );
  assert.equal(git(ws, "remote"), "origin");
  // The URL is the container's path, never the host's.
  assert.equal(git(ws, "remote", "get-url", "origin"), workspaceOriginPath);
  assert.ok(
    !git(ws, "config", "--get", "remote.origin.url").includes(ws.rootDir),
  );
  const refs = runIsolatedGit(
    ws.originDir,
    ["for-each-ref", "--format=%(refname)"],
    ws.gitEnv,
  )
    .stdout.toString("utf8")
    .trim()
    .split("\n")
    .sort();
  assert.deepEqual(refs, ["refs/heads/feat/x", "refs/heads/main"]);
  assert.equal(git(ws, "rev-parse", "--abbrev-ref", "@{u}"), "origin/feat/x");
  assert.equal(git(ws, "rev-parse", "origin/feat/x"), ws.baseCommitSha);
  assert.equal(
    git(ws, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"),
    "origin/main",
  );
  assert.equal(git(ws, "rev-list", "--count", "origin/main..feat/x"), "1");
});

test("a feature branch that is not listed as pushed stays local", async (t) => {
  const root = await fixtureRoot(t, { "README.md": "# r\n" }, featureManifest);
  const loaded = await loadWorkspaceFixture(parse(...remoteEntries), root);
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());
  const refs = runIsolatedGit(
    ws.originDir!,
    ["for-each-ref", "--format=%(refname)"],
    ws.gitEnv,
  )
    .stdout.toString("utf8")
    .trim();
  assert.equal(refs, "refs/heads/main");
  assert.equal(
    git(ws, "branch", "-r"),
    "origin/HEAD -> origin/main\n  origin/main",
  );
  assert.equal(git(ws, "rev-parse", "--abbrev-ref", "feat/x@{u}"), "");
});

test("the workspace's own remote declaration needs a container", () => {
  const spec = parse(...remoteEntries);
  assert.throws(
    () => assertRemoteHasContainer(spec, undefined),
    /declares a remote needs --image/,
  );
  assert.doesNotThrow(() => assertRemoteHasContainer(spec, "img"));
  assert.doesNotThrow(() =>
    assertRemoteHasContainer(parse("- **branch:** `main`"), undefined),
  );
});

test("the seeded exclude file exists before the subject starts and hides what it names", async (t) => {
  const root = await fixtureRoot(t, {
    "README.md": "# r\n",
    "notes.md": "n\n",
    "keep.md": "k\n",
  });
  const loaded = await loadWorkspaceFixture(
    parse(
      "- **untracked:** `notes.md`, `keep.md`",
      "- **exclude:** `notes.md`",
    ),
    root,
  );
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());
  assert.equal(
    await readFile(path.join(ws.repoDir, ".git", "info", "exclude"), "utf8"),
    "notes.md\n",
  );
  assert.equal(git(ws, "status", "--short"), "?? keep.md");
});

// --- evidence ----------------------------------------------------------------

test("capture hands the grader the final exclude file, the commit count and the remote refs", async (t) => {
  const root = await fixtureRoot(t, {
    "README.md": "# r\n",
    "notes.md": "n\n",
  });
  const loaded = await loadWorkspaceFixture(
    parse(
      ...remoteEntries,
      "- **pushed:** `feat/x`",
      "- **untracked:** `notes.md`",
      "- **exclude:** `.agentics/`",
    ),
    root,
  );
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());
  // A second run that tidies up: appends its line once and commits nothing.
  const exclude = path.join(ws.repoDir, ".git", "info", "exclude");
  await writeFile(exclude, (await readFile(exclude, "utf8")) + "notes.md\n");
  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
  });
  assert.equal(evidence.exclude, ".agentics/\nnotes.md\n");
  assert.equal(evidence.exclude_truncated, false);
  assert.equal(evidence.commit_count, 0);
  assert.deepEqual(evidence.remotes, ["origin"]);
  assert.deepEqual(evidence.untracked_files, []);
  assert.equal(evidence.status, "");
  assert.equal(workspaceSummaryObject(evidence)["exclude_truncated"], false);
});

test("capture reports an empty exclude when the file is gone and counts a commit the subject made", async (t) => {
  const root = await fixtureRoot(t, { "README.md": "# r\n" });
  const loaded = await loadWorkspaceFixture(
    parse("- **branch:** `main`"),
    root,
  );
  const ws = await stageWorkspaceRepo(loaded);
  t.after(() => ws.release());
  await rm(path.join(ws.repoDir, ".git", "info", "exclude"));
  await writeFile(path.join(ws.repoDir, "x.txt"), "x\n");
  git(ws, "add", "x.txt");
  git(ws, "commit", "-m", "add x", "--no-verify");
  const evidence = await captureWorkspaceEvidence({
    workspace: ws,
    spec: loaded.spec,
  });
  assert.equal(evidence.exclude, "");
  assert.equal(evidence.commit_count, 1);
});

// --- the container -----------------------------------------------------------

function fakeDocker(output = "x86_64\n") {
  const calls: (readonly string[])[] = [];
  const run: Docker = (args) => {
    if (args[0] === "info") return Promise.resolve({ code: 0, output });
    calls.push(args);
    return Promise.resolve({ code: 0, output: "" });
  };
  return { calls, run };
}

const volumes = (args: readonly string[]) =>
  args.flatMap((arg, i) => (arg === "--volume" ? [args[i + 1]] : []));

test("a container mounts agx read-only and origin read-write, and gains no network", async () => {
  const { calls, run } = fakeDocker();
  await startWorkspaceContainer(
    "img",
    "/tmp/repo",
    run,
    { platform: "win32", uid: undefined, gid: undefined },
    { agx: "/tmp/ws/bin/agx", originDir: "/tmp/ws/origin.git" },
  );
  const args = calls[0]!;
  assert.deepEqual(volumes(args), [
    "/tmp/repo:/work",
    `/tmp/ws/origin.git:${workspaceOriginPath}`,
    `/tmp/ws/bin/agx:${workspaceAgxPath}:ro`,
  ]);
  assert.equal(args[args.indexOf("--network") + 1], "none");
  assert.equal(args[args.indexOf("--cap-drop") + 1], "ALL");
  assert.ok(!args.includes("--privileged"));
  // git inside the container must trust both mounted repositories.
  assert.ok(args.includes("GIT_CONFIG_COUNT=2"));
  assert.ok(args.includes(`GIT_CONFIG_VALUE_1=${workspaceOriginPath}`));
});

test("a container with no extras keeps the one repository mount", async () => {
  const { calls, run } = fakeDocker();
  await startWorkspaceContainer("img", "/tmp/repo", run);
  assert.deepEqual(volumes(calls[0]!), ["/tmp/repo:/work"]);
  assert.ok(calls[0]!.includes("GIT_CONFIG_COUNT=1"));
});

test("a command check also finds agx, read-only, in its fresh container", async () => {
  const { calls, run } = fakeDocker();
  await containerCommandRunner("img", run, undefined, {
    agx: "/tmp/ws/bin/agx",
  })({
    repoDir: "/tmp/c",
    baseCommit: "a",
    command: "agx help",
  });
  assert.deepEqual(volumes(calls[0]!), [
    "/tmp/c:/src:ro",
    `/tmp/ws/bin/agx:${workspaceAgxPath}:ro`,
  ]);
  assert.equal(calls[0]![calls[0]!.indexOf("--network") + 1], "none");
});

// --- agx ---------------------------------------------------------------------

test("the engine's architecture names map to Go's", () => {
  assert.equal(agxArchitecture("x86_64\n"), "amd64");
  assert.equal(agxArchitecture("amd64"), "amd64");
  assert.equal(agxArchitecture("aarch64"), "arm64");
  assert.equal(agxArchitecture("ARM64"), "arm64");
  assert.throws(
    () => agxArchitecture("riscv64"),
    /unsupported engine architecture "riscv64"/,
  );
});

test("agx is built for the engine's architecture and left executable", async (t) => {
  const dir = path.join(await scratchDir(t, "evals-ws-agx-"), "bin");
  const built: [string, string][] = [];
  const build: AgxBuild = async (arch, output) => {
    built.push([arch, output]);
    await writeFile(output, "binary");
  };
  const output = await stageAgx(dir, {
    run: fakeDocker("aarch64\n").run,
    build,
  });
  assert.equal(output, path.join(dir, "agx"));
  assert.deepEqual(built, [["arm64", output]]);
  if (process.platform !== "win32")
    assert.equal((await stat(output)).mode & 0o777, 0o755);
});

test("agx is not built when the engine's architecture cannot be read", async (t) => {
  const dir = await scratchDir(t, "evals-ws-agx-");
  let built = false;
  await assert.rejects(
    stageAgx(dir, {
      run: () => Promise.resolve({ code: 1, output: "daemon down" }),
      build: async () => {
        built = true;
      },
    }),
    /cannot read the engine architecture: daemon down/,
  );
  assert.equal(built, false);
});

// --- a real container (AGENTICS_EVALS_SLOW=1) --------------------------------

const image =
  process.env["AGENTICS_EVALS_WORKSPACE_IMAGE"] ?? "node:26-bookworm";
const dockerUp =
  process.env["AGENTICS_EVALS_SLOW"] === "1" &&
  spawnSync("docker", ["image", "inspect", image], { windowsHide: true })
    .status === 0;

test(
  "a real container has agx on its PATH, a base, an origin it can push to, an untracked file and the seeded exclude",
  {
    skip: dockerUp
      ? false
      : "needs AGENTICS_EVALS_SLOW=1 and the image present",
    timeout: 600_000,
  },
  async (t) => {
    const root = await fixtureRoot(
      t,
      { "README.md": "# r\n", "notes.md": "n\n" },
      featureManifest,
    );
    const loaded = await loadWorkspaceFixture(
      parse(
        ...remoteEntries,
        "- **pushed:** `feat/x`",
        "- **untracked:** `notes.md`",
        "- **exclude:** `.agentics/`",
      ),
      root,
    );
    const ws = await stageWorkspaceRepo(loaded);
    t.after(() => ws.release());
    const agx = await stageAgx(path.join(ws.rootDir, "bin"));
    const container = await startWorkspaceContainer(
      image,
      ws.repoDir,
      docker,
      undefined,
      { agx, originDir: ws.originDir! },
    );
    t.after(() => container.remove());
    const sh = (command: string) =>
      execFileSync(
        "docker",
        ["exec", container.id, "bash", "-c", `exec 2>&1; ${command}`],
        {
          encoding: "utf8",
          windowsHide: true,
        },
      ).trim();
    assert.equal(sh("command -v agx"), workspaceAgxPath);
    assert.match(sh("agx help"), /agx: the Agentics command-line tool/);
    assert.match(
      sh("git remote -v"),
      new RegExp(`origin\\s+${workspaceOriginPath}`),
    );
    assert.match(sh("git branch -a"), /\* feat\/x[\s\S]*remotes\/origin\/main/);
    assert.equal(sh("git status --short"), "?? notes.md");
    assert.equal(sh("cat .git/info/exclude"), ".agentics/");
    // The origin is writable from inside, and there is still no network.
    assert.equal(
      sh("git commit --allow-empty -qm more && git push -q && echo pushed"),
      "pushed",
    );
    assert.match(sh("git ls-remote origin"), /refs\/heads\/feat\/x/);
    assert.match(sh("! getent hosts example.com && echo offline"), /offline/);
    // The binary is read-only inside the container.
    assert.match(
      sh(`! sh -c ': > ${workspaceAgxPath}' && echo readonly`),
      /readonly/,
    );
  },
);

test("flow topology uses bank overrides before requiring a base and a feature branch", async (t) => {
  const flow = { folder: "work", approved: [] };
  const manifest = { version: 1, branch: "feat/x", flow };
  const files = { "README.md": "hello" };
  const root = await fixtureRoot(t, files, { ...manifest, base: "trunk" });
  const { spec } = await loadWorkspaceFixture(
    parse("- **base:** `release`", "- **branch:** `fix/y`"),
    root,
  );
  assert.equal(spec.base, "release");
  assert.equal(spec.branch, "fix/y");
  assert.deepEqual(spec.flow, flow);
  await assert.rejects(
    loadWorkspaceFixture(parse("- **base:** `feat/x`"), root),
    /base and branch are both "feat\/x"/,
  );
  await assert.rejects(
    loadWorkspaceFixture(parse("- **branch:** `trunk`"), root),
    /base and branch are both "trunk"/,
  );
  for (const branch of ["main", "master"])
    await assert.rejects(
      loadWorkspaceFixture(parse("- **branch:** `" + branch + "`"), root),
      /flow requires a feature branch/,
    );
  const noBase = await fixtureRoot(t, files, manifest);
  await assert.rejects(
    loadWorkspaceFixture(parse(), noBase),
    /flow requires a base/,
  );
  const loaded = await loadWorkspaceFixture(
    parse("- **base:** `main`"),
    noBase,
  );
  assert.equal(loaded.spec.base, "main");
  loaded.spec.branch = "main";
  await assert.rejects(
    stageWorkspaceRepo(loaded),
    /base and branch are both "main"/,
  );
});

test("capture preserves duplicate flow bindings on the checked-out branch in order", async (t) => {
  const root = await fixtureRoot(
    t,
    { "work/spec.md": "approved" },
    {
      version: 1,
      branch: "feat/x",
      base: "main",
      flow: { folder: "work", approved: ["spec"] },
    },
  );
  const loaded = await loadWorkspaceFixture(parse(), root);
  const workspace = await stageWorkspaceRepo(loaded);
  t.after(() => workspace.release());
  const key = "branch.feat/x.agentics-flow";
  for (const value of ["work", "work#S2"])
    runIsolatedGit(
      workspace.repoDir,
      ["config", "--local", "--add", key, value],
      workspace.gitEnv,
    );
  const bindings = (repoDir: string) =>
    git(
      { repoDir, gitEnv: workspace.gitEnv },
      "config",
      "--local",
      "--get-all",
      key,
    ).split(/\r?\n/);
  const expected = ["work", "work", "work#S2"];
  assert.deepEqual(bindings(workspace.repoDir), expected);
  let captured: string[] | undefined;
  await captureWorkspaceEvidence({
    workspace,
    spec: {
      ...loaded.spec,
      checks: [{ id: "inspect", kind: "command", command: "inspect" }],
    },
    runCommand: async ({ repoDir }) => {
      assert.notEqual(repoDir, workspace.repoDir);
      captured = bindings(repoDir);
      return { passed: true, detail: "inspected" };
    },
  });
  assert.deepEqual(captured, expected);
});

test("flow seeding sees follow-up commits and untracked sources and preserves slices through capture", async (t) => {
  const root = await fixtureRoot(
    t,
    { "work/spec.md": "old", "work/intent.md": "intent \t\r\n\r\n" },
    {
      version: 1,
      branch: "feat/x",
      base: "main",
      flow: {
        folder: "work",
        approved: ["intent", "spec"],
        slices: ["S2", "S1"],
      },
      initialCommits: [
        { message: "update", files: { "work/spec.md": "spec\t\r\n\nnext " } },
      ],
    },
  );
  const loaded = await loadWorkspaceFixture(
    parse("- **untracked:** `work/intent.md`"),
    root,
  );
  const workspace = await stageWorkspaceRepo(loaded);
  t.after(() => workspace.release());
  const verify = async (repoDir: string) => {
    assert.equal(
      git(
        { repoDir, gitEnv: workspace.gitEnv },
        "config",
        "--local",
        "--get",
        "branch.feat/x.agentics-flow",
      ),
      "work#S2,S1",
    );
    for (const [name, expected] of [
      ["intent", "intent\n"],
      ["spec", "spec\n\nnext\n"],
    ] as const)
      assert.equal(
        await readFile(
          path.join(repoDir, ".git/agentics/approved/work", name + ".md"),
          "utf8",
        ),
        expected,
      );
  };
  await verify(workspace.repoDir);
  const evidence = await captureWorkspaceEvidence({
    workspace,
    spec: {
      ...loaded.spec,
      checks: [{ id: "inspect", kind: "command", command: "inspect" }],
    },
    runCommand: async ({ repoDir }) => {
      assert.notEqual(repoDir, workspace.repoDir);
      await verify(repoDir);
      return { passed: true, detail: "verified" };
    },
  });
  assert.equal(
    evidence.checks[0]?.passed,
    true,
    JSON.stringify(evidence.checks),
  );
});
