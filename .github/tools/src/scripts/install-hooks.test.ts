import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fixtureGitEnv, git } from "../conformance/testing/git-checkout.ts";
import { installHooks, resolveHooksLayout } from "./install-hooks-core.ts";

const source = path.resolve(import.meta.dirname, "../../../..");
const realHuskyRuntime = path.join(
  path.dirname(createRequire(import.meta.url).resolve("husky")),
  "husky",
);

const launcher = '#!/usr/bin/env sh\n. "$(dirname "$0")/h"';

const entireWrapper = `#!/bin/sh
# Entire CLI hooks
entire hooks git post-commit "$@" 2>/dev/null || true
if [ -x "$(dirname "$0")/post-commit.pre-entire" ]; then
  "$(dirname "$0")/post-commit.pre-entire" "$@"
fi
`;

function hooksEnv() {
  const env = fixtureGitEnv();
  const key = Object.keys(env).find(
    (name) =>
      /^GIT_CONFIG_KEY_\d+$/.test(name) && env[name] === "core.hooksPath",
  );
  if (key === undefined) return env;
  const last = Number(env.GIT_CONFIG_COUNT) - 1;
  const lastKey = `GIT_CONFIG_KEY_${last}`;
  const lastValue = `GIT_CONFIG_VALUE_${last}`;
  env[key] = env[lastKey]!;
  env[key.replace("_KEY_", "_VALUE_")] = env[lastValue]!;
  delete env[lastKey];
  delete env[lastValue];
  env.GIT_CONFIG_COUNT = String(last);
  return env;
}

function seedCheckout(
  root: string,
  options: { preCommit?: string; huskyRuntime?: string } = {},
): void {
  for (const name of [
    ".github/tools/package.json",
    ".github/tools/src/scripts/install-hooks.ts",
    ".github/tools/src/scripts/install-hooks-core.ts",
  ]) {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(source, name), target);
  }
  const preCommit = path.join(root, ".github/husky/pre-commit");
  fs.mkdirSync(path.dirname(preCommit), { recursive: true });
  if (options.preCommit !== undefined) {
    fs.writeFileSync(preCommit, options.preCommit, { mode: 0o755 });
  } else {
    fs.copyFileSync(path.join(source, ".github/husky/pre-commit"), preCommit);
  }
  const husky = path.join(root, "node_modules/husky");
  fs.mkdirSync(husky, { recursive: true });
  fs.writeFileSync(
    path.join(husky, "package.json"),
    JSON.stringify({ name: "husky", main: "index.js" }),
  );
  fs.writeFileSync(path.join(husky, "index.js"), "");
  if (options.huskyRuntime !== undefined) {
    fs.writeFileSync(path.join(husky, "husky"), options.huskyRuntime, {
      mode: 0o755,
    });
  } else {
    fs.copyFileSync(realHuskyRuntime, path.join(husky, "husky"));
  }
}

function runInstaller(
  root: string,
  options: {
    required?: boolean;
    husky?: string;
    probe?: string;
  } = {},
) {
  const env: NodeJS.ProcessEnv = {
    ...hooksEnv(),
    HUSKY: options.husky ?? "",
  };
  if (options.probe) {
    env.NODE_OPTIONS = `--require=${JSON.stringify(options.probe)}`;
    return spawnSync(
      process.execPath,
      [
        ".github/tools/src/scripts/install-hooks.ts",
        ...(options.required ? ["--required"] : []),
      ],
      { cwd: root, encoding: "utf8", timeout: 10_000, env },
    );
  }
  const out: string[] = [];
  const err: string[] = [];
  try {
    installHooks(Boolean(options.required), root, {
      env,
      log: (message) => out.push(`${message}\n`),
      error: (message) => err.push(`${message}\n`),
    });
    return { status: 0, stdout: out.join(""), stderr: err.join("") };
  } catch (error) {
    err.push(`${error instanceof Error ? error.message : String(error)}\n`);
    return { status: 1, stdout: out.join(""), stderr: err.join("") };
  }
}

function expectedHooksDir(root: string): string {
  const raw = git(root, "rev-parse", "--git-common-dir").trim();
  const commonDir = fs.realpathSync.native(path.resolve(root, raw));
  return path.join(commonDir, "hooks", "husky", "_");
}

function expectedHooksPath(root: string): string {
  return expectedHooksDir(root).replaceAll("\\", "/");
}

function makeTempDir(t: TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("checkout files cannot supply an active shim and trusted pre-commit still runs", (t) => {
  const root = makeTempDir(t, "agentics-hook-isolate-");
  const trustedHook =
    'command -v inert-check > trusted-ran\nprintf "%s\\n" "$@" >> trusted-ran\nexit 0\n';
  seedCheckout(root, { preCommit: trustedHook });
  // Place an inert check binary in node_modules/.bin so Husky's PATH setup is exercised.
  const binDir = path.join(root, "node_modules/.bin");
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, "inert-check"), "#!/usr/bin/env sh\n", {
    mode: 0o755,
  });

  git(root, "init", "--quiet");
  git(root, "add", ".github/husky/pre-commit");
  git(root, "commit", "--quiet", "-m", "initial");

  const install = runInstaller(root, { required: true });
  assert.equal(install.status, 0, install.stdout + install.stderr);

  const hooksDir = expectedHooksDir(root);
  const hooksPath = expectedHooksPath(root);
  assert.equal(
    git(root, "config", "--local", "--get", "core.hooksPath").trim(),
    hooksPath,
  );
  assert.equal(fs.existsSync(path.join(root, ".github/husky/_")), false);
  assert.deepEqual(fs.readdirSync(hooksDir).sort(), ["h", "pre-commit"]);

  // Plant inert checkout files that an untrusted branch or commit could supply.
  const checkoutShims = path.join(root, ".github/husky/_");
  fs.mkdirSync(checkoutShims, { recursive: true });
  fs.writeFileSync(
    path.join(checkoutShims, "pre-commit"),
    "#!/usr/bin/env sh\n: > checkout-shim-pre-commit\nexit 41\n",
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(checkoutShims, "post-checkout"),
    "#!/usr/bin/env sh\n: > checkout-shim-post-checkout\nexit 42\n",
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(checkoutShims, "h"),
    "#!/usr/bin/env sh\n: > checkout-shim-h\nexit 43\n",
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(root, ".github/husky/post-checkout"),
    ": > checkout-post-checkout\nexit 44\n",
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(root, ".github/husky/pre-commit"),
    ": > checkout-modified-pre-commit\nexit 45\n",
    { mode: 0o755 },
  );

  // Run pre-commit and post-checkout hooks through Git.
  const preCommitRun = spawnSync(
    "git",
    ["hook", "run", "pre-commit", "--", "alpha", "beta"],
    { cwd: root, encoding: "utf8", env: { ...hooksEnv(), HUSKY: "" } },
  );
  assert.equal(
    preCommitRun.status,
    0,
    preCommitRun.stdout + preCommitRun.stderr,
  );
  assert.match(
    fs.readFileSync(path.join(root, "trusted-ran"), "utf8"),
    /inert-check[^\n]*\nalpha\nbeta\n/,
  );

  const postCheckoutRun = spawnSync(
    "git",
    ["hook", "run", "--ignore-missing", "post-checkout"],
    { cwd: root, encoding: "utf8", env: { ...hooksEnv(), HUSKY: "" } },
  );
  assert.equal(
    postCheckoutRun.status,
    0,
    postCheckoutRun.stdout + postCheckoutRun.stderr,
  );

  // Also trigger a real git commit so Git invokes pre-commit automatically.
  fs.unlinkSync(path.join(root, "trusted-ran"));
  fs.writeFileSync(path.join(root, "note.txt"), "hello\n");
  git(root, "add", "note.txt");
  const commit = spawnSync("git", ["commit", "--quiet", "-m", "check hook"], {
    cwd: root,
    encoding: "utf8",
    env: { ...hooksEnv(), HUSKY: "" },
  });
  assert.equal(commit.status, 0, commit.stdout + commit.stderr);
  assert.ok(fs.existsSync(path.join(root, "trusted-ran")));

  for (const marker of [
    "checkout-shim-pre-commit",
    "checkout-shim-post-checkout",
    "checkout-shim-h",
    "checkout-post-checkout",
    "checkout-modified-pre-commit",
  ]) {
    assert.equal(
      fs.existsSync(path.join(root, marker)),
      false,
      `${marker} must not run`,
    );
  }
});

test("linked worktrees share trusted hooks and ignore tracked checkout shims", (t) => {
  const base = makeTempDir(t, "agentics-hook-worktree-");
  const main = path.join(base, "main repo");
  const wt = path.join(base, "linked worktree");
  fs.mkdirSync(main);

  const trustedHook =
    'command -v worktree-check > trusted-wt-ran\nprintf "%s\\n" "$@" >> trusted-wt-ran\nexit 0\n';
  seedCheckout(main, { preCommit: trustedHook });
  git(main, "init", "--quiet");
  git(main, "add", ".github/husky/pre-commit");
  git(main, "commit", "--quiet", "-m", "trusted base");

  // Create a branch that tracks inert shims beneath .github/husky/_ and
  // modifies .github/husky/pre-commit before the trusted bootstrap installs hooks.
  git(main, "checkout", "--quiet", "-b", "untrusted-branch");
  const trackedShims = path.join(main, ".github/husky/_");
  fs.mkdirSync(trackedShims, { recursive: true });
  fs.writeFileSync(
    path.join(trackedShims, "post-checkout"),
    "#!/usr/bin/env sh\n: > wt-post-checkout-ran\nexit 51\n",
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(trackedShims, "pre-commit"),
    "#!/usr/bin/env sh\n: > wt-shim-pre-commit-ran\nexit 52\n",
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(trackedShims, "h"),
    "#!/usr/bin/env sh\n: > wt-shim-h-ran\nexit 53\n",
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(main, ".github/husky/pre-commit"),
    ": > wt-modified-pre-commit-ran\nexit 54\n",
    { mode: 0o755 },
  );
  git(main, "add", "-f", ".github/husky");
  git(main, "commit", "--quiet", "-m", "untrusted shims");

  // Return to the trusted branch and run the trusted bootstrap.
  git(main, "checkout", "--quiet", "-");
  const install = runInstaller(main, { required: true });
  assert.equal(install.status, 0, install.stdout + install.stderr);

  // Add a linked worktree for the untrusted branch with hooks active in the env.
  // Git runs post-checkout during worktree creation; the tracked shim must not run.
  const addWt = spawnSync("git", ["worktree", "add", wt, "untrusted-branch"], {
    cwd: main,
    encoding: "utf8",
    env: { ...hooksEnv(), HUSKY: "" },
  });
  assert.equal(addWt.status, 0, addWt.stdout + addWt.stderr);
  assert.ok(fs.existsSync(path.join(wt, ".github/husky/_/post-checkout")));
  assert.equal(fs.existsSync(path.join(wt, "wt-post-checkout-ran")), false);

  // Populate the linked worktree's own node_modules/.bin and run pre-commit.
  const wtBin = path.join(wt, "node_modules/.bin");
  fs.mkdirSync(wtBin, { recursive: true });
  fs.writeFileSync(path.join(wtBin, "worktree-check"), "#!/usr/bin/env sh\n", {
    mode: 0o755,
  });

  const preCommitRun = spawnSync(
    "git",
    ["hook", "run", "pre-commit", "--", "wt-arg"],
    { cwd: wt, encoding: "utf8", env: { ...hooksEnv(), HUSKY: "" } },
  );
  assert.equal(
    preCommitRun.status,
    0,
    preCommitRun.stdout + preCommitRun.stderr,
  );
  assert.match(
    fs.readFileSync(path.join(wt, "trusted-wt-ran"), "utf8"),
    /worktree-check[^\n]*\nwt-arg\n/,
  );

  for (const marker of [
    "wt-post-checkout-ran",
    "wt-shim-pre-commit-ran",
    "wt-shim-h-ran",
    "wt-modified-pre-commit-ran",
  ]) {
    assert.equal(
      fs.existsSync(path.join(wt, marker)),
      false,
      `${marker} must not run`,
    );
  }
});

test("linked worktree installer succeeds without writing shared Git dir when hooks are already current", (t) => {
  const base = makeTempDir(t, "agentics-hook-readonly-wt-");
  const main = path.join(base, "main");
  const wt = path.join(base, "wt");
  fs.mkdirSync(main);

  seedCheckout(main, { preCommit: "echo trusted\n" });
  git(main, "init", "--quiet");
  git(main, "add", ".github");
  git(main, "commit", "--quiet", "-m", "init");

  const mainInstall = runInstaller(main, { required: true });
  assert.equal(mainInstall.status, 0, mainInstall.stdout + mainInstall.stderr);

  git(main, "worktree", "add", "--quiet", "-b", "wt-branch", wt);
  seedCheckout(wt, { preCommit: "echo trusted\n" });

  // Deny writes to shared git config and make the shared husky dir read-only on POSIX.
  const probe = path.join(base, "deny-shared.cjs");
  fs.writeFileSync(
    probe,
    `
const cp = require('node:child_process');
const original = cp.spawnSync;
cp.spawnSync = function(command, args, options) {
  if (command === 'git' && args[0] === 'config' && args[1] === 'core.hooksPath') {
    return { status: 128, stderr: 'error: could not lock config file: Permission denied', stdout: '' };
  }
  return original.call(this, command, args, options);
};
require("node:module").syncBuiltinESMExports();
`,
  );
  const huskyDir = path.dirname(expectedHooksDir(main));
  const hooksDir = expectedHooksDir(main);
  if (process.platform !== "win32") {
    fs.chmodSync(hooksDir, 0o555);
    fs.chmodSync(huskyDir, 0o555);
  }
  try {
    const wtInstall = runInstaller(wt, { required: true, probe });
    assert.equal(wtInstall.status, 0, wtInstall.stdout + wtInstall.stderr);
    assert.doesNotMatch(
      wtInstall.stdout + wtInstall.stderr,
      /Permission denied/,
    );
  } finally {
    if (process.platform !== "win32") {
      fs.chmodSync(huskyDir, 0o755);
      fs.chmodSync(hooksDir, 0o755);
    }
  }
});

test(
  "a checkout path in another casing resolves to the same hooks path",
  {
    skip:
      process.platform !== "win32" &&
      "only Windows path aliases survive a non-native realpath",
  },
  (t) => {
    const root = makeTempDir(t, "agentics-hook-spelling-");
    git(root, "init", "--quiet");
    const env = {
      ...hooksEnv(),
      GIT_CEILING_DIRECTORIES: path.dirname(fs.realpathSync.native(root)),
    };
    const other = root.toUpperCase();
    assert.notEqual(other, root);
    assert.equal(
      resolveHooksLayout(other, env).hooksPath,
      resolveHooksLayout(root, env).hooksPath,
    );
  },
);

test("installHooks handles HUSKY=0 and CLI entrypoint forwards status", (t) => {
  const root = makeTempDir(t, "agentics-hook-husky-zero-");
  seedCheckout(root, { preCommit: "echo ok\n" });
  git(root, "init", "--quiet");
  const skipped = runInstaller(root, { required: false, husky: "0" });
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.match(skipped.stdout, /HUSKY=0 skip install/);
  const refused = runInstaller(root, { required: true, husky: "0" });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /HUSKY=0 disables Git hooks/);
  // Also smoke-test the CLI entrypoint in a child process.
  const cliOk = spawnSync(
    process.execPath,
    [".github/tools/src/scripts/install-hooks.ts", "--required"],
    {
      cwd: root,
      encoding: "utf8",
      timeout: 10_000,
      env: { ...hooksEnv(), HUSKY: "" },
    },
  );
  assert.ifError(cliOk.error);
  assert.equal(cliOk.status, 0, cliOk.stdout + cliOk.stderr);
});

test("installer fails actionably when shared Git hooks directory is read-only and hooks are missing", (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX directory mode bits required for read-only directory test");
    return;
  }
  const root = makeTempDir(t, "agentics-hook-ro-fail-");
  seedCheckout(root, { preCommit: "echo trusted\n" });
  git(root, "init", "--quiet");
  const hooksParent = path.join(root, ".git", "hooks");
  fs.mkdirSync(hooksParent, { recursive: true });
  fs.chmodSync(hooksParent, 0o555);
  try {
    const result = runInstaller(root, { required: true });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /Cannot install Git hooks in /);
    assert.match(
      result.stderr,
      /Run npm run prepare from a terminal with write access to the repository's shared Git directory/,
    );
  } finally {
    fs.chmodSync(hooksParent, 0o755);
  }
});

test("migrates an existing .github/husky/_ install cleanly and removes legacy generated files", (t) => {
  const root = makeTempDir(t, "agentics-hook-migrate-clean-");
  seedCheckout(root, { preCommit: "echo migrated > ran\n" });
  git(root, "init", "--quiet");
  git(root, "config", "--local", "core.hooksPath", ".github/husky/_");

  const legacyDir = path.join(root, ".github/husky/_");
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, ".gitignore"), "*\n");
  fs.copyFileSync(realHuskyRuntime, path.join(legacyDir, "h"));
  fs.writeFileSync(path.join(legacyDir, "pre-commit"), `${launcher}\n`, {
    mode: 0o755,
  });
  fs.writeFileSync(path.join(legacyDir, "post-checkout"), launcher, {
    mode: 0o755,
  });

  const result = runInstaller(root, { required: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(
    git(root, "config", "--local", "--get", "core.hooksPath").trim(),
    expectedHooksPath(root),
  );
  assert.equal(fs.existsSync(legacyDir), false);

  const hook = spawnSync("git", ["hook", "run", "pre-commit"], {
    cwd: root,
    encoding: "utf8",
    env: { ...hooksEnv(), HUSKY: "" },
  });
  assert.equal(hook.status, 0, hook.stdout + hook.stderr);
  assert.equal(fs.readFileSync(path.join(root, "ran"), "utf8"), "migrated\n");
});

test("migrating from .github/husky/_ preserves foreign files, warns, and never promotes them to active hooks", (t) => {
  const root = makeTempDir(t, "agentics-hook-migrate-foreign-");
  seedCheckout(root, { preCommit: "echo trusted-only > ran\n" });
  git(root, "init", "--quiet");
  git(root, "config", "--local", "core.hooksPath", ".github/husky/_");

  const legacyDir = path.join(root, ".github/husky/_");
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, ".gitignore"), "*\n");
  fs.copyFileSync(realHuskyRuntime, path.join(legacyDir, "h"));
  fs.writeFileSync(path.join(legacyDir, "pre-commit"), `${launcher}\n`, {
    mode: 0o755,
  });
  fs.writeFileSync(path.join(legacyDir, "post-commit"), entireWrapper, {
    mode: 0o755,
  });
  const foreignSubdir = path.join(legacyDir, "extra.d");
  fs.mkdirSync(foreignSubdir);
  fs.writeFileSync(path.join(foreignSubdir, "keep"), launcher);

  const result = runInstaller(root, { required: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(
    result.stderr,
    /\.github\/husky\/_ still contains files from another tool \(extra\.d, post-commit\) and was left in place; Git hooks now run from /,
  );
  assert.doesNotMatch(result.stderr, /lint-staged/);

  // Legacy generated shims were removed; foreign entries stayed in place.
  assert.equal(fs.existsSync(path.join(legacyDir, "pre-commit")), false);
  assert.equal(fs.existsSync(path.join(legacyDir, "h")), false);
  assert.equal(fs.existsSync(path.join(legacyDir, ".gitignore")), false);
  assert.equal(
    fs.readFileSync(path.join(legacyDir, "post-commit"), "utf8"),
    entireWrapper,
  );
  assert.equal(
    fs.readFileSync(path.join(foreignSubdir, "keep"), "utf8"),
    launcher,
  );

  // The active controlled hooks directory holds only trusted bootstrap files.
  const hooksDir = expectedHooksDir(root);
  assert.deepEqual(fs.readdirSync(hooksDir).sort(), ["h", "pre-commit"]);
});

test("installer refuses symlinked managed directories or managed files in shared Git dir", (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX symlinks required without elevated privileges");
    return;
  }
  const root = makeTempDir(t, "agentics-hook-symlink-");
  seedCheckout(root, { preCommit: "echo trusted\n" });
  git(root, "init", "--quiet");

  // Case 1: symlinked husky directory inside .git/hooks.
  const outside = path.join(root, "outside-dir");
  fs.mkdirSync(outside);
  const hooksParent = path.join(root, ".git", "hooks");
  fs.mkdirSync(hooksParent, { recursive: true });
  const huskyLink = path.join(hooksParent, "husky");
  fs.symlinkSync(outside, huskyLink);

  const dirResult = runInstaller(root, { required: true });
  assert.equal(dirResult.status, 1, dirResult.stdout + dirResult.stderr);
  assert.match(
    dirResult.stderr,
    /Refusing to install Git hooks through non-directory path/,
  );
  const unsetCheck = spawnSync(
    "git",
    ["config", "--local", "--get", "core.hooksPath"],
    { cwd: root, encoding: "utf8", env: hooksEnv() },
  );
  assert.equal(unsetCheck.status, 1, unsetCheck.stdout + unsetCheck.stderr);
  fs.unlinkSync(huskyLink);

  // Case 2: symlinked managed file inside .git/hooks/husky/_.
  const hooksDir = path.join(hooksParent, "husky", "_");
  fs.mkdirSync(hooksDir, { recursive: true });
  const outsideFile = path.join(root, "outside-h");
  fs.writeFileSync(outsideFile, "untouched\n");
  fs.symlinkSync(outsideFile, path.join(hooksDir, "h"));

  const fileResult = runInstaller(root, { required: true });
  assert.equal(fileResult.status, 1, fileResult.stdout + fileResult.stderr);
  assert.match(fileResult.stderr, /Refusing to overwrite non-regular file/);
  assert.equal(fs.readFileSync(outsideFile, "utf8"), "untouched\n");
});

test("installer fails clearly when tracked .github/husky/pre-commit source is missing", (t) => {
  const root = makeTempDir(t, "agentics-hook-missing-src-");
  seedCheckout(root, { preCommit: "echo ok\n" });
  fs.unlinkSync(path.join(root, ".github/husky/pre-commit"));
  git(root, "init", "--quiet");

  const result = runInstaller(root, { required: true });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(
    result.stderr,
    /Cannot read tracked hook source \.github\/husky\/pre-commit/,
  );
});

test("installer refuses non-directory managed paths and non-regular managed files on all platforms", (t) => {
  const root = makeTempDir(t, "agentics-hook-type-guard-");
  seedCheckout(root, { preCommit: "echo ok\n" });
  git(root, "init", "--quiet");

  // Regular file where .git/hooks/husky directory must live.
  const hooksParent = path.join(root, ".git", "hooks");
  fs.mkdirSync(hooksParent, { recursive: true });
  const huskyPath = path.join(hooksParent, "husky");
  fs.writeFileSync(huskyPath, "not a directory\n");

  const dirResult = runInstaller(root, { required: true });
  assert.equal(dirResult.status, 1, dirResult.stdout + dirResult.stderr);
  assert.match(
    dirResult.stderr,
    /Refusing to install Git hooks through non-directory path/,
  );
  const unsetCheck = spawnSync(
    "git",
    ["config", "--local", "--get", "core.hooksPath"],
    { cwd: root, encoding: "utf8", env: hooksEnv() },
  );
  assert.equal(unsetCheck.status, 1, unsetCheck.stdout + unsetCheck.stderr);
  fs.unlinkSync(huskyPath);

  // Directory where .git/hooks/husky/_/h regular file must live.
  fs.mkdirSync(path.join(huskyPath, "_", "h"), { recursive: true });
  const fileResult = runInstaller(root, { required: true });
  assert.equal(fileResult.status, 1, fileResult.stdout + fileResult.stderr);
  assert.match(fileResult.stderr, /Refusing to overwrite non-regular file/);
});

test("installer wraps EACCES writes to the shared Git hooks directory actionably", (t) => {
  const root = makeTempDir(t, "agentics-hook-eacces-");
  seedCheckout(root, { preCommit: "echo ok\n" });
  git(root, "init", "--quiet");

  const probe = path.join(root, "deny-fs.cjs");
  fs.writeFileSync(
    probe,
    `
const fs = require('node:fs');
const origMkdir = fs.mkdirSync;
fs.mkdirSync = function(target, options) {
  if (String(target).replaceAll('\\\\', '/').endsWith('/hooks/husky')) {
    const err = new Error('EACCES: permission denied');
    err.code = 'EACCES';
    throw err;
  }
  return origMkdir.call(this, target, options);
};
require("node:module").syncBuiltinESMExports();
`,
  );

  const result = runInstaller(root, { required: true, probe });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /Cannot install Git hooks in /);
  assert.match(
    result.stderr,
    /Run npm run prepare from a terminal with write access to the repository's shared Git directory/,
  );
});

test("tracked .github/husky/pre-commit invokes lint-staged on commit while checkout shims stay inert", (t) => {
  const root = makeTempDir(t, "agentics-hook-real-precommit-");
  // Uses the repository's real .github/husky/pre-commit (`npx --no-install lint-staged || exit $?`).
  seedCheckout(root);

  // Supply an inert lint-staged stub in node_modules/.bin (both POSIX sh and Windows cmd).
  const binDir = path.join(root, "node_modules/.bin");
  fs.mkdirSync(binDir, { recursive: true });
  const marker = path.join(root, "lint-staged-ran");
  fs.writeFileSync(
    path.join(binDir, "lint-staged"),
    `#!/usr/bin/env sh\necho ran > ${JSON.stringify(marker.replaceAll("\\", "/"))}\n`,
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(binDir, "lint-staged.cmd"),
    `@echo off\r\necho ran>"${marker}"\r\n`,
  );

  git(root, "init", "--quiet");
  const install = runInstaller(root, { required: true });
  assert.equal(install.status, 0, install.stdout + install.stderr);

  // Plant an inert checkout shim after bootstrap.
  const checkoutShims = path.join(root, ".github/husky/_");
  fs.mkdirSync(checkoutShims, { recursive: true });
  fs.writeFileSync(
    path.join(checkoutShims, "pre-commit"),
    "#!/usr/bin/env sh\n: > checkout-shim-ran\nexit 99\n",
    { mode: 0o755 },
  );

  fs.writeFileSync(path.join(root, "file.txt"), "content\n");
  git(root, "add", "file.txt");
  const commit = spawnSync("git", ["commit", "--quiet", "-m", "test commit"], {
    cwd: root,
    encoding: "utf8",
    env: { ...hooksEnv(), HUSKY: "" },
  });
  assert.equal(commit.status, 0, commit.stdout + commit.stderr);
  assert.ok(fs.existsSync(marker), "intended lint-staged check should run");
  assert.equal(fs.existsSync(path.join(root, "checkout-shim-ran")), false);
});
