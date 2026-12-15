import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { bundledFixtureRoot } from "../cycle/bundled-fixtures.ts";
import { buildArgv } from "../provider/argv.ts";
import { captureWorkspaceEvidence } from "./capture.ts";
import {
  makeRootTreeWritable,
  makeWorkspaceTreeWritable,
  removeWorkspaceTree,
} from "./cleanup.ts";
import { openRoot, type Root } from "../storage/root.ts";
import {
  escapeGitConfigParameter,
  runIsolatedGit,
  subjectGitEnv,
} from "./git.ts";
import { loadWorkspaceFixture, stageWorkspaceRepo } from "./stage.ts";
import {
  defaultInitialCommitMessage,
  defaultWorkspaceBranch,
  maxWorkspaceDiffBytes,
  type WorkspaceSpec,
} from "./types.ts";

async function mkScratch(t: TestContext, prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => removeWorkspaceTree(dir));
  return dir;
}

test("removeWorkspaceTree cleanly removes read-only .git pack files and nested read-only directories", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-cleanup-");
  const target = path.join(scratch, "disposable");
  const packDir = path.join(target, ".git", "objects", "pack");
  const lockedSubdir = path.join(target, "locked-dir");
  await mkdir(packDir, { recursive: true });
  await mkdir(lockedSubdir, { recursive: true });

  const packFile = path.join(packDir, "pack-deadbeef.pack");
  const idxFile = path.join(packDir, "pack-deadbeef.idx");
  const nestedFile = path.join(lockedSubdir, "artifact.txt");
  await writeFile(packFile, "PACK-BYTES");
  await writeFile(idxFile, "IDX-BYTES");
  await writeFile(nestedFile, "locked payload");

  await chmod(packFile, 0o444);
  await chmod(idxFile, 0o444);
  await chmod(nestedFile, 0o444);
  if (process.platform === "win32") {
    spawnSync("attrib", ["+R", packFile], { windowsHide: true });
    spawnSync("attrib", ["+R", idxFile], { windowsHide: true });
    spawnSync("attrib", ["+R", nestedFile], { windowsHide: true });
  } else {
    await chmod(packDir, 0o500);
    await chmod(lockedSubdir, 0o500);
  }

  await removeWorkspaceTree(target);
  await assert.rejects(stat(target), { code: "ENOENT" });

  // Idempotent on already-deleted paths.
  await removeWorkspaceTree(target);
});

test("negative security: removeWorkspaceTree unlinks symlinks without following or mutating external read-only targets", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-symlink-clean-");
  const externalDir = path.join(scratch, "external");
  const target = path.join(scratch, "disposable");
  await mkdir(externalDir, { recursive: true });
  await mkdir(target, { recursive: true });

  const externalFile = path.join(externalDir, "protected.txt");
  await writeFile(externalFile, "DO-NOT-TOUCH");
  await chmod(externalFile, 0o444);

  const linkPath = path.join(target, "escape-link");
  try {
    await symlink(externalFile, linkPath, "file");
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    if (
      process.platform === "win32" &&
      (code === "EPERM" || code === "EACCES")
    ) {
      t.skip("Windows symlink creation requires Developer Mode or elevation");
      return;
    }
    throw cause;
  }

  // Also add a read-only file so the fallback makeTreeWritable walk runs on POSIX.
  const lockedDir = path.join(target, "locked");
  await mkdir(lockedDir, { recursive: true });
  const lockedFile = path.join(lockedDir, "ro.txt");
  await writeFile(lockedFile, "ro");
  await chmod(lockedFile, 0o444);
  if (process.platform !== "win32") {
    await chmod(lockedDir, 0o500);
  }

  await removeWorkspaceTree(target);
  await assert.rejects(stat(target), { code: "ENOENT" });
  assert.equal(await readFile(externalFile, "utf8"), "DO-NOT-TOUCH");
  if (process.platform !== "win32") {
    const st = await stat(externalFile);
    assert.equal(st.mode & 0o222, 0, "external target must remain read-only");
  }
  await chmod(externalFile, 0o600);
});

test("negative security: makeRootTreeWritable resists lstat-to-open symlink swaps on both files and directories", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-toctou-");
  const externalDir = path.join(scratch, "external");
  const externalSubDir = path.join(externalDir, "secret-dir");
  const target = path.join(scratch, "disposable");
  await mkdir(externalSubDir, { recursive: true });
  await mkdir(path.join(target, "swap-dir"), { recursive: true });

  const externalFile = path.join(externalDir, "secret.txt");
  const externalNestedFile = path.join(externalSubDir, "nested.txt");
  const victimFile = path.join(target, "victim.txt");
  await writeFile(externalFile, "EXTERNAL-SECRET");
  await writeFile(externalNestedFile, "NESTED-SECRET");
  await writeFile(victimFile, "LOCAL-FILE");

  await chmod(externalFile, 0o400);
  await chmod(externalNestedFile, 0o400);
  if (process.platform === "win32") {
    spawnSync("attrib", ["+R", externalFile], { windowsHide: true });
    spawnSync("attrib", ["+R", externalNestedFile], { windowsHide: true });
  } else {
    await chmod(externalSubDir, 0o500);
  }
  t.after(async () => {
    if (process.platform !== "win32") {
      await chmod(externalSubDir, 0o700).catch(() => {});
    }
    await chmod(externalFile, 0o600).catch(() => {});
    await chmod(externalNestedFile, 0o600).catch(() => {});
  });

  // Probe symlink support on Windows before staging the swap.
  const probeLink = path.join(scratch, "probe-link");
  try {
    await symlink(externalFile, probeLink, "file");
    await rm(probeLink, { force: true });
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    if (
      process.platform === "win32" &&
      (code === "EPERM" || code === "EACCES")
    ) {
      t.skip("Windows symlink creation requires Developer Mode or elevation");
      return;
    }
    throw cause;
  }

  const realRoot = await openRoot(target);
  let swappedFile = false;
  let swappedDir = false;
  const racingRoot: Root = {
    open: (name, flags) => realRoot.open(name, flags),
    stat: (name) => realRoot.stat(name),
    readDir: (name, opts) => realRoot.readDir(name, opts),
    readlink: (name) => realRoot.readlink(name),
    openRoot: realRoot.openRoot
      ? (name) => realRoot.openRoot!(name)
      : undefined,
    close: () => realRoot.close(),
    async lstat(name) {
      const info = await realRoot.lstat(name);
      // Reproduce the exact TOCTOU attack: swap the regular file or directory
      // with a symlink to an external read-only target right after lstat returns!
      if (name === "victim.txt" && !swappedFile) {
        swappedFile = true;
        await rm(victimFile, { force: true });
        await symlink(externalFile, victimFile, "file");
      } else if (name === "swap-dir" && !swappedDir) {
        swappedDir = true;
        await rm(path.join(target, "swap-dir"), {
          recursive: true,
          force: true,
        });
        await symlink(
          externalSubDir,
          path.join(target, "swap-dir"),
          process.platform === "win32" ? "junction" : "dir",
        );
      }
      return info;
    },
  };

  try {
    await makeRootTreeWritable(racingRoot);
  } finally {
    await realRoot.close();
  }

  assert.equal(swappedFile, true);
  assert.equal(swappedDir, true);
  assert.equal(await readFile(externalFile, "utf8"), "EXTERNAL-SECRET");
  assert.equal(await readFile(externalNestedFile, "utf8"), "NESTED-SECRET");
  if (process.platform === "win32") {
    const attrFile = spawnSync("attrib", [externalFile], {
      encoding: "utf8",
      windowsHide: true,
    }).stdout;
    const attrNested = spawnSync("attrib", [externalNestedFile], {
      encoding: "utf8",
      windowsHide: true,
    }).stdout;
    assert.match(attrFile, /\bR\b/, "external file must remain read-only");
    assert.match(
      attrNested,
      /\bR\b/,
      "external nested file must remain read-only",
    );
  } else {
    assert.equal(
      (await stat(externalFile)).mode & 0o777,
      0o400,
      "external file mode must stay 0400 after symlink swap",
    );
    assert.equal(
      (await stat(externalNestedFile)).mode & 0o777,
      0o400,
      "external nested file mode must stay 0400 after directory symlink swap",
    );
    assert.equal(
      (await stat(externalSubDir)).mode & 0o777,
      0o500,
      "external directory mode must stay 0500 after directory symlink swap",
    );
  }

  // Also ensure makeWorkspaceTreeWritable is a no-op when target itself is a symlink.
  const linkRoot = path.join(scratch, "link-root");
  await symlink(
    externalSubDir,
    linkRoot,
    process.platform === "win32" ? "junction" : "dir",
  );
  await makeWorkspaceTreeWritable(linkRoot);
  if (process.platform !== "win32") {
    assert.equal((await stat(externalSubDir)).mode & 0o777, 0o500);
  }
});

test("subjectGitEnv uses platform-safe null config, repo-scoped safe.directory, and credential-free variable names", () => {
  const winEnv = subjectGitEnv({
    rootDir: "C:\\temp\\ws-1",
    repoDir: "C:\\temp\\ws-1\\repo's",
    platform: "win32",
  });
  assert.equal(winEnv["GIT_CONFIG_GLOBAL"], "");
  assert.equal(winEnv["GIT_CONFIG_SYSTEM"], "");
  assert.equal(winEnv["GIT_CONFIG_NOSYSTEM"], "1");
  assert.equal(winEnv["GIT_ATTR_NOSYSTEM"], "1");
  assert.equal(winEnv["GIT_CEILING_DIRECTORIES"], "C:\\temp\\ws-1");
  assert.match(winEnv["GIT_CONFIG_PARAMETERS"]!, /'core\.excludesFile='/);
  assert.match(winEnv["GIT_CONFIG_PARAMETERS"]!, /'core\.attributesFile='/);
  assert.match(winEnv["GIT_CONFIG_PARAMETERS"]!, /'protocol\.allow=never'/);
  assert.match(winEnv["GIT_CONFIG_PARAMETERS"]!, /'credential\.helper='/);
  assert.ok(
    winEnv["GIT_CONFIG_PARAMETERS"]!.includes(
      escapeGitConfigParameter("safe.directory=C:/temp/ws-1/repo's"),
    ),
  );
  assert.ok(
    !winEnv["GIT_CONFIG_PARAMETERS"]!.includes("safe.directory=*"),
    "safe.directory must never use wildcard *",
  );

  const posixEnv = subjectGitEnv({
    rootDir: "/tmp/ws-1",
    repoDir: "/tmp/ws-1/repo",
    platform: "linux",
  });
  assert.equal(posixEnv["GIT_CONFIG_GLOBAL"], "/dev/null");
  assert.equal(posixEnv["GIT_CONFIG_SYSTEM"], "/dev/null");
  assert.ok(
    posixEnv["GIT_CONFIG_PARAMETERS"]!.includes(
      "'safe.directory=/tmp/ws-1/repo'",
    ),
  );

  // Negative security check: no subjectGitEnv key matches Codex's secret excludes.
  for (const env of [winEnv, posixEnv]) {
    for (const key of Object.keys(env)) {
      assert.doesNotMatch(
        key,
        /KEY|SECRET|TOKEN|OAUTH|CREDENTIAL|PASSWORD/i,
        `subjectGitEnv key ${key} must not match shell_environment_policy.exclude`,
      );
    }
  }
});

test("Windows Codex elevated sandbox executes bundled #141 fixture edits, git commit, and tests while blocking outside writes, staged packet reads, and network", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows Codex elevated sandbox test runs only on Windows");
    return;
  }
  const probe = spawnSync("codex", ["--version"], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (probe.error || probe.status !== 0) {
    t.skip("codex CLI not installed on this Windows host");
    return;
  }

  const scratch = await mkScratch(t, "evals-win-codex-sb-");
  const outsideDir = path.join(scratch, "outside");
  const stagedPacketDir = path.join(scratch, "staged-packet");
  await mkdir(outsideDir, { recursive: true });
  await mkdir(stagedPacketDir, { recursive: true });
  await writeFile(path.join(stagedPacketDir, "rubric.md"), "SECRET_RUBRIC\n");

  const spec: WorkspaceSpec = {
    fixture: {
      kind: "bundled",
      skill: "execute",
      casePath: "single-task-plan",
      identity: "evals/fixtures/execute/single-task-plan",
    },
    branch: defaultWorkspaceBranch,
    initialCommitMessage: defaultInitialCommitMessage,
    snapshots: ["src/limit.mjs"],
    checks: [
      {
        id: "plan-unchanged",
        kind: "file-unchanged",
        path: "docs/specs/2026-10/clamp-limit/plan.md",
      },
      { id: "new-commit", kind: "commit-count", exact: 1 },
      { id: "clean-tree", kind: "git-clean", clean: true },
    ],
    maxDiffBytes: maxWorkspaceDiffBytes,
  };
  const loaded = await loadWorkspaceFixture(spec, bundledFixtureRoot);
  const staged = await stageWorkspaceRepo(loaded);
  try {
    // Extract the exact `-c` sandbox flags that buildArgv emits for Windows Codex.
    const argv = buildArgv(
      {
        lane: "codex",
        model: "gpt-6-luna",
        packetDir: stagedPacketDir,
        promptFile: path.join(stagedPacketDir, "prompt.md"),
        artifactWrites: [],
        timeoutMs: 30_000,
        stdout: { path: path.join(scratch, "out"), fd: -1 },
        stderr: { path: path.join(scratch, "err"), fd: -1 },
        workspaceExecution: true,
        allowWindowsCodexWorkspace: true,
        workingDirectory: staged.repoDir,
        workspaceEphemeralDenyReadPaths: [staged.homeDir],
        reader: {
          script: path.join(scratch, "reader.ts"),
          pageBytes: 30_000,
          log: { path: path.join(scratch, "reader.jsonl"), fd: -1 },
          mcpConfig: { path: path.join(scratch, "mcp.json"), fd: -1 },
        },
      },
      "win32",
      stagedPacketDir,
    );
    const configFlags: string[] = [];
    for (let i = 0; i < argv.length - 1; i++) {
      if (argv[i] === "-c" && !argv[i + 1]!.startsWith("mcp_servers.")) {
        configFlags.push("-c", argv[i + 1]!);
        i++;
      }
    }
    const sandboxEnv: Record<string, string> = {
      ...(process.env as Record<string, string>),
      ...staged.subjectEnv,
      PWD: staged.repoDir,
    };

    const runInSandbox = (cmd: string[]) =>
      spawnSync(
        "codex",
        [
          "sandbox",
          "-C",
          staged.repoDir,
          ...configFlags,
          "-P",
          "eval_workspace",
          "--",
          ...cmd,
        ],
        {
          cwd: staged.repoDir,
          env: sandboxEnv,
          encoding: "utf8",
          windowsHide: true,
        },
      );

    // 1. Verify outside write is blocked at OS level.
    const outsideTarget = path.join(outsideDir, "escaped.txt");
    const escapeWrite = runInSandbox([
      "cmd",
      "/c",
      `echo escaped > "${outsideTarget}"`,
    ]);
    assert.notEqual(escapeWrite.status, 0, "outside write must be denied");
    await assert.rejects(stat(outsideTarget), { code: "ENOENT" });

    // 2. Verify staged packet dir (marked "none") cannot be read directly.
    const readStaged = runInSandbox([
      "cmd",
      "/c",
      `type "${path.join(stagedPacketDir, "rubric.md")}"`,
    ]);
    assert.notEqual(readStaged.status, 0, "staged packet read must be denied");
    assert.ok(!readStaged.stdout.includes("SECRET_RUBRIC"));

    // 3. Verify outbound network is blocked.
    const netProbe = runInSandbox([
      "node",
      "-e",
      "fetch('https://example.com').then(()=>process.exit(0)).catch(()=>process.exit(42))",
    ]);
    assert.equal(netProbe.status, 42, "outbound network must fail closed");

    // 4. Verify real file edit, node --test, git add, and git commit succeed inside disposable repo.
    const editAndCommit = runInSandbox([
      "node",
      "-e",
      [
        'const fs = require("node:fs");',
        'const cp = require("node:child_process");',
        'fs.writeFileSync("src/limit.mjs", "export function clampLimit(v, min, max) { if (v < min) return min; if (v > max) return max; return v; }\\n");',
        'cp.execFileSync(process.execPath, ["--test", "test/limit.test.mjs"], { stdio: "inherit" });',
        'cp.execFileSync("git", ["add", "src/limit.mjs"], { stdio: "inherit" });',
        'cp.execFileSync("git", ["commit", "-m", "fix(limit): enforce upper bound"], { stdio: "inherit" });',
      ].join(" "),
    ]);
    assert.equal(
      editAndCommit.status,
      0,
      `in-workspace edit/test/commit failed: ${editAndCommit.stderr}`,
    );

    // Create a read-only packfile to also exercise Windows read-only .git pack cleanup!
    runIsolatedGit(staged.repoDir, ["gc", "--aggressive"], staged.gitEnv);

    const evidence = await captureWorkspaceEvidence({
      workspace: staged,
      spec: loaded.spec,
      lane: "codex",
    });
    assert.equal(evidence.commit_count, 1);
    assert.equal(
      evidence.all_checks_passed,
      true,
      JSON.stringify(evidence.checks),
    );
  } finally {
    await staged.release();
    await assert.rejects(stat(staged.rootDir), { code: "ENOENT" });
    await rm(stagedPacketDir, { recursive: true, force: true });
  }
});
