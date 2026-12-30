import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs, {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { fixtureGitEnv, git } from "../conformance/testing/git-checkout.ts";
import { findCommand, type Env } from "./common.ts";
import {
  LOCK_NAME,
  STAGE_NAME,
  refreshStage,
  removeStage,
  type SignalSource,
} from "./stage.ts";

const isWindows = process.platform === "win32";

function temporary(t: TestContext): string {
  const dir = realpathSync.native(
    mkdtempSync(path.join(os.tmpdir(), "agentics-stage-signals-")),
  );
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface Checkout {
  root: string;
  env: Env;
}

/**
 * A tracked-binary checkout with the marketplace manifests, hook dispatcher and matching local artifacts.
 */
function checkout(t: TestContext): Checkout {
  const parent = temporary(t);
  const root = path.join(parent, "repo");
  const env = fixtureGitEnv();
  const files: Record<string, string> = {
    ".claude-plugin/marketplace.json": "{}\n",
    ".agents/plugins/marketplace.json": "{}\n",
    ".antigravity-plugin/plugin.json": "{}\n",
    "hooks/run-hook.cmd": "fixture\n",
    "hooks/fetch-hook.ps1": "fixture\n",
    "bin/agx.exe": "fixture launcher",
  };
  const hash = createHash("sha256").update("runtime").digest("hex");
  files["hooks/SHA256SUMS"] = [
    "darwin-amd64",
    "darwin-arm64",
    "linux-amd64",
    "linux-arm64",
    "windows-amd64.exe",
    "windows-arm64.exe",
  ]
    .map((name) => {
      files[`hooks/bin/agx-${name}`] = "runtime";
      return `${hash}  bin/agx-${name}\n`;
    })
    .join("");
  files["skills/one/SKILL.md"] = "one\n";
  files["skills/two/SKILL.md"] = "two\n";
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), content, {
      mode: rel.startsWith("hooks/bin/") ? 0o755 : 0o644,
    });
  }
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(
    root,
    "-c",
    "user.email=fixture@agentics.test",
    "-c",
    "user.name=fixture",
    "commit",
    "-q",
    "-m",
    "fixture",
  );
  return { root, env };
}

/** A fake signal source that records exits instead of ending the test runner. */
function fakeSignals(platform: NodeJS.Platform) {
  const emitter = new EventEmitter();
  const exits: number[] = [];
  const source: SignalSource = {
    emitter,
    exit: (code) => void exits.push(code),
    platform,
  };
  const registered = () =>
    (emitter.eventNames() as string[])
      .filter((name) => emitter.listenerCount(name) > 0)
      .sort();
  return { emitter, exits, source, registered };
}

/** A promise with its resolver, so a hook can pause refresh until the test lets it go or forever. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  let reached!: () => void;
  const arrived = new Promise<void>((resolve) => (reached = resolve));
  return { open, opened, reached, arrived };
}

const quiet = () => {};

function refresh(
  c: Checkout,
  cache: string,
  signals: SignalSource,
  hooks: Pick<
    Parameters<typeof refreshStage>[0] & object,
    "copyHook" | "lockHook" | "interruptHook"
  > = {},
): Promise<number> {
  return refreshStage({
    repoRoot: c.root,
    cacheRoot: cache,
    env: c.env,
    out: quiet,
    signals,
    ...hooks,
  });
}

function assertAbsent(value: string): void {
  assert.equal(lstatSync(value, { throwIfNoEntry: false }), undefined, value);
}

function assertEmptyLeaf(cache: string): void {
  const leaf = path.join(cache, STAGE_NAME);
  assert.ok(lstatSync(leaf).isDirectory(), leaf);
  assert.deepEqual(readdirSync(leaf), []);
}

const copyCases: [NodeJS.Platform, NodeJS.Signals, number][] = [
  ["win32", "SIGINT", 130],
  ["win32", "SIGBREAK", 130],
  ["win32", "SIGHUP", 129],
  ["linux", "SIGINT", 130],
  ["linux", "SIGTERM", 143],
  ["linux", "SIGHUP", 129],
];

test("stage signals: an interrupt during the copy empties the leaf and releases the lock", async (t) => {
  for (const [platform, signal, code] of copyCases)
    await t.test(`${signal} on ${platform} exits ${code}`, async (t) => {
      const c = checkout(t);
      const cache = path.join(temporary(t), "cache");
      const s = fakeSignals(platform);
      const paused = gate();
      const cwd = process.cwd();
      void refresh(c, cache, s.source, {
        copyHook: () => {
          // A file and nested directory that have landed in the leaf when the interrupt arrives.
          writeFileSync("partial", "half a stage");
          mkdirSync("partial-dir");
          writeFileSync(path.join("partial-dir", "nested"), "nested");
          paused.reached();
          return paused.opened;
        },
      });
      await paused.arrived;
      assert.ok(existsSync(path.join(cache, STAGE_NAME, "partial")));
      s.emitter.emit(signal);
      assert.deepEqual(s.exits, [code]);
      assertEmptyLeaf(cache);
      assertAbsent(path.join(cache, LOCK_NAME));
      assert.equal(process.cwd(), cwd);
      assert.deepEqual(s.registered(), []);
    });
});

test("stage signals: an interrupt under the lock before the copy keeps the previous stage", async (t) => {
  const c = checkout(t);
  const cache = path.join(temporary(t), "cache");
  mkdirSync(path.join(cache, STAGE_NAME), { recursive: true });
  writeFileSync(path.join(cache, STAGE_NAME, "sentinel"), "previous stage");
  const s = fakeSignals("linux");
  const paused = gate();
  const cwd = process.cwd();
  void refresh(c, cache, s.source, {
    lockHook: () => {
      paused.reached();
      return paused.opened;
    },
  });
  await paused.arrived;
  assert.ok(lstatSync(path.join(cache, LOCK_NAME)).isDirectory());
  s.emitter.emit("SIGINT");
  assert.deepEqual(s.exits, [130]);
  assertAbsent(path.join(cache, LOCK_NAME));
  assert.equal(
    readFileSync(path.join(cache, STAGE_NAME, "sentinel"), "utf8"),
    "previous stage",
  );
  assert.equal(process.cwd(), cwd);
});

test("stage signals: a failed cleanup exits 1 and still empties the leaf", async (t) => {
  const c = checkout(t);
  const cache = path.join(temporary(t), "cache");
  const s = fakeSignals("linux");
  const paused = gate();
  void refresh(c, cache, s.source, {
    copyHook: () => {
      writeFileSync("partial", "half a stage");
      paused.reached();
      return paused.opened;
    },
  });
  await paused.arrived;
  // rmdir refuses a directory that is not empty.
  writeFileSync(path.join(cache, LOCK_NAME, "blocker"), "");
  s.emitter.emit("SIGINT");
  assert.deepEqual(s.exits, [1]);
  assertEmptyLeaf(cache);
});

test("stage signals: a repeated signal during the cleanup is ignored", async (t) => {
  const c = checkout(t);
  const cache = path.join(temporary(t), "cache");
  const s = fakeSignals("linux");
  // Node runs a signal's default action, ending the process, when no listener is registered for it.
  const killed: string[] = [];
  const deliver = (signal: NodeJS.Signals) => {
    if (s.emitter.listenerCount(signal) === 0) killed.push(signal);
    else s.emitter.emit(signal);
  };
  const paused = gate();
  let cleanups = 0;
  const cwd = process.cwd();
  void refresh(c, cache, s.source, {
    copyHook: () => {
      writeFileSync("partial", "half a stage");
      paused.reached();
      return paused.opened;
    },
    interruptHook: () => {
      cleanups += 1;
      deliver("SIGINT");
      deliver("SIGTERM");
    },
  });
  await paused.arrived;
  deliver("SIGINT");
  assert.equal(cleanups, 1);
  assert.deepEqual(killed, []);
  assert.deepEqual(s.exits, [130]);
  assertEmptyLeaf(cache);
  assertAbsent(path.join(cache, LOCK_NAME));
  assert.equal(process.cwd(), cwd);
  assert.deepEqual(s.registered(), []);
});

test("stage signals: an interrupt during a remove releases the lock", async (t) => {
  const c = checkout(t);
  const cache = path.join(temporary(t), "cache");
  const s = fakeSignals("linux");
  assert.equal(await refresh(c, cache, s.source), 0);
  const paused = gate();
  const cwd = process.cwd();
  void removeStage({
    repoRoot: c.root,
    cacheRoot: cache,
    env: c.env,
    out: quiet,
    signals: s.source,
    lockHook: () => {
      paused.reached();
      return paused.opened;
    },
  });
  await paused.arrived;
  assert.ok(lstatSync(path.join(cache, LOCK_NAME)).isDirectory());
  s.emitter.emit("SIGINT");
  assert.deepEqual(s.exits, [130]);
  assertAbsent(path.join(cache, LOCK_NAME));
  // The interrupt came before the removal started, so the stage is still whole.
  assert.ok(existsSync(path.join(cache, STAGE_NAME, "skills/one/SKILL.md")));
  assert.equal(process.cwd(), cwd);
  assert.deepEqual(s.registered(), []);
});

test("stage signals: the cleanup empties the leaf before it releases the lock", async (t) => {
  const c = checkout(t);
  const cache = path.join(temporary(t), "cache");
  const s = fakeSignals("linux");
  const paused = gate();
  void refresh(c, cache, s.source, {
    copyHook: () => {
      writeFileSync("partial", "half a stage");
      paused.reached();
      return paused.opened;
    },
  });
  await paused.arrived;
  const calls = recordRemovals(t);
  s.emitter.emit("SIGINT");
  restoreRemovals(t);
  assert.deepEqual(s.exits, [130]);
  assert.deepEqual(calls, ["rm partial", `rmdir ${LOCK_NAME}`]);
});

/**
 * Records the stage's synchronous removals in order. The stage imports them by name, so the mocks are copied into
 * the module bindings; `restoreRemovals` undoes both.
 */
function recordRemovals(t: TestContext): string[] {
  const calls: string[] = [];
  const rm = fs.rmSync,
    rmdir = fs.rmdirSync;
  t.mock.method(fs, "rmSync", (...args: Parameters<typeof fs.rmSync>) => {
    calls.push(`rm ${String(args[0])}`);
    return rm(...args);
  });
  t.mock.method(fs, "rmdirSync", (...args: Parameters<typeof fs.rmdirSync>) => {
    calls.push(`rmdir ${String(args[0])}`);
    return rmdir(...args);
  });
  syncBuiltinESMExports();
  return calls;
}

function restoreRemovals(t: TestContext): void {
  t.mock.restoreAll();
  syncBuiltinESMExports();
}

test("stage signals: the handlers are removed on every release path", async (t) => {
  for (const platform of ["win32", "linux"] as const)
    await t.test(platform, async (t) => {
      const c = checkout(t);
      const cache = path.join(temporary(t), "cache");
      const check = (label: string, status: number, want: number) => {
        assert.equal(status, want, label);
        for (const signal of [...signalNames, ...s.registered()])
          assert.equal(s.emitter.listenerCount(signal), 0, label);
        assert.deepEqual(s.exits, [], label);
      };
      const signalNames = ["SIGINT", "SIGBREAK", "SIGTERM", "SIGHUP"];
      const s = fakeSignals(platform);

      check("successful refresh", await refresh(c, cache, s.source), 0);

      // A tracked runtime changed without refreshing the manifest fails verification.
      writeFileSync(path.join(c.root, "hooks/bin/agx-linux-amd64"), "x");
      check("failed refresh", await refresh(c, cache, s.source), 1);
      rmSync(path.join(c.root, "hooks/bin"), { recursive: true });

      mkdirSync(path.join(cache, LOCK_NAME));
      check("refusal under a held lock", await refresh(c, cache, s.source), 1);
      rmSync(path.join(cache, LOCK_NAME), { recursive: true });

      const remove = (root: string) =>
        removeStage({
          repoRoot: c.root,
          cacheRoot: root,
          env: c.env,
          out: quiet,
          signals: s.source,
        });
      check("remove", await remove(cache), 0);
      assertAbsent(path.join(cache, STAGE_NAME));
      check("remove without a stage", await remove(cache), 0);
      check(
        "remove without a cache",
        await remove(path.join(cache, "missing")),
        0,
      );
    });
});

test("stage signals: the registered set follows the platform", async (t) => {
  for (const [platform, want] of [
    ["win32", ["SIGBREAK", "SIGHUP", "SIGINT"]],
    ["linux", ["SIGHUP", "SIGINT", "SIGTERM"]],
  ] as const)
    await t.test(platform, async (t) => {
      const c = checkout(t);
      const cache = path.join(temporary(t), "cache");
      const s = fakeSignals(platform);
      const paused = gate();
      const done = refresh(c, cache, s.source, {
        copyHook: () => {
          paused.reached();
          return paused.opened;
        },
      });
      await paused.arrived;
      assert.deepEqual(s.registered(), want);
      paused.open();
      assert.equal(await done, 0);
      assert.deepEqual(s.registered(), []);
    });
});

/** Polls until `ready` holds, failing when it does not within the limit or the child exits first. */
async function waitFor(
  what: string,
  ready: () => boolean,
  exited: () => string | undefined,
  limit = 30_000,
): Promise<void> {
  const start = Date.now();
  while (!ready()) {
    const early = exited();
    if (early !== undefined) assert.fail(`exited before ${what}: ${early}`);
    if (Date.now() - start > limit)
      assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

interface Driver {
  wait: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  kill: (signal: NodeJS.Signals) => void;
  exited: () => string | undefined;
}

/**
 * Starts refresh in its own Node process with the real process as the signal source. With `copyReady`, the copy hook
 * writes that marker and then waits a minute, so the stage is paused with the lock held and the leaf created.
 */
function startDriver(
  dir: string,
  c: Checkout,
  cache: string,
  env: Env,
  copyReady?: string,
): Driver {
  const stageURL = pathToFileURL(
    path.join(import.meta.dirname, "stage.ts"),
  ).href;
  const config = JSON.stringify({
    repoRoot: c.root,
    cacheRoot: cache,
    copyReady,
  });
  const code = `
import { writeFileSync } from "node:fs";
const { refreshStage } = await import(${JSON.stringify(stageURL)});
const config = ${config};
const copyHook = config.copyReady === undefined ? undefined : () => {
  writeFileSync(config.copyReady, "");
  return new Promise((resolve) => setTimeout(resolve, 60_000));
};
process.exit(await refreshStage({ repoRoot: config.repoRoot, cacheRoot: config.cacheRoot, env: process.env, copyHook }));
`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
    cwd: dir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  let done: string | undefined;
  const wait = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve) =>
    child.on("exit", (code, signal) => {
      done = `status ${code} signal ${signal}: ${output}`;
      resolve({ code, signal });
    }),
  );
  return {
    wait,
    kill: (signal) => void child.kill(signal),
    exited: () => done,
  };
}

/**
 * A fake git, first on PATH, that blocks on `ls-files` after writing its pid to `ready`, writes `exited` when it ends,
 * and gives up after a minute so it never outlives the test. Every other call goes to the real git.
 */
function writeFakeGit(dir: string, ready: string, exited: string): string {
  const bin = path.join(dir, "fake-bin");
  mkdirSync(bin);
  const commonURL = pathToFileURL(
    path.join(import.meta.dirname, "common.ts"),
  ).href;
  const script = `#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const args = process.argv.slice(2);
const originalPath = ${JSON.stringify(process.env.PATH ?? "")};
if (args.includes("ls-files")) {
  process.on("exit", () => writeFileSync(${JSON.stringify(exited)}, ""));
  process.on("SIGTERM", () => process.exit(143));
  writeFileSync(${JSON.stringify(ready)}, String(process.pid));
  setTimeout(() => process.exit(1), 60_000);
} else {
  import(${JSON.stringify(commonURL)}).then(({ findCommand }) => {
    const git = findCommand("git", { ...process.env, PATH: originalPath });
    const result = spawnSync(git, args, { stdio: "inherit" });
    process.exit(result.status ?? 1);
  });
}
`;
  writeFileSync(path.join(bin, "git"), script, { mode: 0o755 });
  return bin;
}

const spawnedSignals: [NodeJS.Signals, number][] = [
  ["SIGINT", 130],
  ["SIGTERM", 143],
  ["SIGHUP", 129],
];

test(
  "interrupting the offline developer build preserves the old stage and removes private output",
  { skip: isWindows ? "POSIX process group and signal" : false },
  async (t) => {
    const dir = temporary(t);
    const c = checkout(t);
    const untrack = spawnSync(
      "git",
      ["-C", c.root, "rm", "-r", "--cached", "hooks/bin", "bin/agx.exe"],
      { env: c.env, encoding: "utf8" },
    );
    assert.equal(untrack.status, 0, untrack.stderr);
    mkdirSync(path.join(c.root, "hooks/go"));
    writeFileSync(
      path.join(c.root, "hooks/go/go.mod"),
      "module fixture\n\ngo 1.27.4\n",
    );
    const cache = path.join(dir, "cache");
    const leaf = path.join(cache, STAGE_NAME);
    mkdirSync(leaf, { recursive: true });
    writeFileSync(path.join(leaf, "sentinel"), "old stage");
    const ready = path.join(dir, "builder-env");
    const shim = path.join(dir, "bin");
    mkdirSync(shim);
    writeFileSync(
      path.join(shim, "go"),
      '#!/bin/sh\nprintf "%s %s %s %s" "$GOTOOLCHAIN" "$GOPROXY" "$GOSUMDB" "$GONOPROXY" > "$READY"\nexec sleep 60\n',
      { mode: 0o755 },
    );
    const driver = startDriver(dir, c, cache, {
      ...c.env,
      READY: ready,
      GOTOOLCHAIN: "auto",
      GOPROXY: "direct",
      PATH: shim + path.delimiter + c.env.PATH,
    });
    await waitFor("developer build", () => existsSync(ready), driver.exited);
    assert.equal(readFileSync(ready, "utf8"), "local off off none");
    driver.kill("SIGTERM");
    assert.deepEqual(await driver.wait, { code: 143, signal: null });
    assert.deepEqual(readdirSync(cache), [STAGE_NAME]);
    assert.equal(
      readFileSync(path.join(leaf, "sentinel"), "utf8"),
      "old stage",
    );
  },
);

test(
  "stage signals: spawned refresh exits with the signal status",
  { skip: isWindows ? "POSIX only: INT, TERM and HUP statuses" : false },
  async (t) => {
    for (const [signal, code] of spawnedSignals)
      await t.test(signal, async (t) => {
        await t.test("during the copy", async (t) => {
          const dir = temporary(t);
          const c = checkout(t);
          const cache = path.join(dir, "cache");
          const ready = path.join(dir, "copy-ready");
          const driver = startDriver(dir, c, cache, c.env, ready);
          await waitFor(
            "the paused copy",
            () => existsSync(ready) && existsSync(path.join(cache, LOCK_NAME)),
            driver.exited,
          );
          driver.kill(signal);
          assert.deepEqual(await driver.wait, { code, signal: null });
          assertAbsent(path.join(cache, LOCK_NAME));
          assertEmptyLeaf(cache);
          assert.equal(
            await refreshStage({
              repoRoot: c.root,
              cacheRoot: cache,
              env: c.env,
              out: quiet,
            }),
            0,
          );
        });

        await t.test("while git lists the files", async (t) => {
          const dir = temporary(t);
          const c = checkout(t);
          const cache = path.join(dir, "cache");
          const ready = path.join(dir, "git-ready");
          const exited = path.join(dir, "git-exited");
          const bin = writeFakeGit(dir, ready, exited);
          const env = {
            ...c.env,
            PATH: `${bin}${path.delimiter}${c.env.PATH ?? ""}`,
          };
          assert.equal(findCommand("git", env), path.join(bin, "git"));
          const driver = startDriver(dir, c, cache, env);
          await waitFor(
            "the blocked git",
            () => existsSync(ready),
            driver.exited,
          );
          driver.kill(signal);
          assert.deepEqual(await driver.wait, { code, signal: null });
          await waitFor(
            "the fake git to exit",
            () => existsSync(exited),
            () => undefined,
          );
          assertAbsent(cache);
          assert.equal(
            await refreshStage({
              repoRoot: c.root,
              cacheRoot: cache,
              env: c.env,
              out: quiet,
            }),
            0,
          );
        });
      });
  },
);

test("stage copy: concurrent worker pool copies nested trees and skips vanished files without ghost dirs", async (t) => {
  const c = checkout(t);
  const cache = path.join(temporary(t), "cache");
  for (let d = 0; d < 20; d++) {
    const dir = path.join(c.root, "skills", `dir-${d}`, "nested");
    mkdirSync(dir, { recursive: true });
    for (let f = 0; f < 5; f++) {
      writeFileSync(path.join(dir, `file-${f}.md`), `dir=${d} file=${f}\n`);
    }
  }
  const ghostDir = path.join(c.root, "skills", "vanished", "deep");
  mkdirSync(ghostDir, { recursive: true });
  writeFileSync(path.join(ghostDir, "gone.md"), "bye\n");
  git(c.root, "add", "-A");
  git(
    c.root,
    "-c",
    "user.email=fixture@agentics.test",
    "-c",
    "user.name=fixture",
    "commit",
    "-q",
    "-m",
    "many files",
  );
  rmSync(path.join(c.root, "skills", "vanished"), { recursive: true });

  const s = fakeSignals(process.platform);
  assert.equal(await refresh(c, cache, s.source), 0);
  const stage = path.join(cache, STAGE_NAME);
  for (let d = 0; d < 20; d++) {
    for (let f = 0; f < 5; f++) {
      assert.equal(
        readFileSync(
          path.join(stage, "skills", `dir-${d}`, "nested", `file-${f}.md`),
          "utf8",
        ),
        `dir=${d} file=${f}\n`,
      );
    }
  }
  assertAbsent(path.join(stage, "skills", "vanished"));
});

test("stage copy: concurrent worker failures always report the earliest path in list order", async (t) => {
  const c = checkout(t);
  const cache = path.join(temporary(t), "cache");
  const s = fakeSignals(process.platform);

  // skills/one/SKILL.md precedes skills/two/SKILL.md in git ls-files order.
  // Force skills/two/SKILL.md to fail first and hold skills/one/SKILL.md until
  // after that rejection so the test fails if first-to-reject wins.
  const laterFailed = gate();
  const realCopyFile = fsp.copyFile.bind(fsp);
  t.mock.method(
    fsp,
    "copyFile",
    async (
      src: Parameters<typeof fsp.copyFile>[0],
      dest: Parameters<typeof fsp.copyFile>[1],
      mode?: Parameters<typeof fsp.copyFile>[2],
    ) => {
      const target = String(dest).replaceAll("\\", "/");
      if (target === "skills/one/SKILL.md") {
        await laterFailed.opened;
        throw new Error("earlier copy failed: skills/one/SKILL.md");
      }
      if (target === "skills/two/SKILL.md") {
        laterFailed.open();
        throw new Error("later copy failed: skills/two/SKILL.md");
      }
      return realCopyFile(src, dest, mode);
    },
  );

  let stderr = "";
  const status = await refreshStage({
    repoRoot: c.root,
    cacheRoot: cache,
    env: c.env,
    signals: s.source,
    out: (stream, chunk) => {
      if (stream === "stderr") stderr += chunk;
    },
  });
  assert.equal(status, 1);
  assert.match(stderr, /earlier copy failed: skills\/one\/SKILL\.md/);
  assert.doesNotMatch(stderr, /later copy failed: skills\/two\/SKILL\.md/);
  assertEmptyLeaf(cache);
  assertAbsent(path.join(cache, LOCK_NAME));
});

test("stage refresh: strips inherited GIT_* overrides, rejects missing git, and guards unowned or moved leaves", async (t) => {
  const c = checkout(t);
  const cache = path.join(temporary(t), "cache");
  const s = fakeSignals(process.platform);

  // Missing git fails with NOT_A_CHECKOUT.
  {
    let stderr = "";
    const status = await refreshStage({
      repoRoot: c.root,
      cacheRoot: cache,
      env: { ...c.env, PATH: "" },
      signals: s.source,
      out: (stream, text) => {
        if (stream === "stderr") stderr += text;
      },
    });
    assert.equal(status, 1);
    assert.match(stderr, /marketplace source is not a Git checkout/);
  }

  // Bogus GIT_INDEX_FILE / GIT_COMMON_DIR / GIT_OBJECT_DIRECTORY / GIT_ALTERNATE_OBJECT_DIRECTORIES are stripped.
  {
    let stdout = "";
    let stderr = "";
    const status = await refreshStage({
      repoRoot: c.root,
      cacheRoot: cache,
      env: {
        ...c.env,
        GIT_INDEX_FILE: path.join(cache, "no-index"),
        GIT_COMMON_DIR: path.join(cache, "no-common"),
        GIT_OBJECT_DIRECTORY: path.join(cache, "no-objects"),
        GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(cache, "no-alt"),
      },
      signals: s.source,
      out: (stream, text) => {
        if (stream === "stdout") stdout += text;
        else stderr += text;
      },
    });
    assert.equal(status, 0, stderr);
    assert.match(stdout, /^Staged [0-9.]+[KMG] of tracked plugin content\.\n$/);
  }

  // removeStage rejects invalid cacheRoot cleanly.
  {
    let stderr = "";
    const status = await removeStage({
      repoRoot: c.root,
      cacheRoot: "relative-cache",
      env: c.env,
      signals: s.source,
      out: (stream, text) => {
        if (stream === "stderr") stderr += text;
      },
    });
    assert.equal(status, 1);
    assert.match(stderr, /invalid marketplace cache root/);
  }

  // lockHook turning STAGE_NAME into a file is rejected by both refreshStage and removeStage.
  for (const fn of ["refresh", "remove"] as const) {
    const subCache = path.join(temporary(t), `cache-${fn}`);
    mkdirSync(subCache, { recursive: true });
    let stderr = "";
    const status = await (fn === "refresh" ? refreshStage : removeStage)({
      repoRoot: c.root,
      cacheRoot: subCache,
      env: c.env,
      signals: s.source,
      lockHook: () => {
        rmSync(path.join(subCache, STAGE_NAME), {
          recursive: true,
          force: true,
        });
        writeFileSync(path.join(subCache, STAGE_NAME), "not-a-dir");
      },
      out: (stream, text) => {
        if (stream === "stderr") stderr += text;
      },
    });
    assert.equal(status, 1, fn);
    assert.match(stderr, /marketplace stage leaf is not an owned directory/);
    assertAbsent(path.join(subCache, LOCK_NAME));
  }

  // Replacing or removing the stage directory during copyHook triggers the post-copy leaf check (POSIX allows renaming cwd).
  if (!isWindows) {
    for (const replaceWithLink of [false, true]) {
      const subCache = path.join(
        temporary(t),
        `cache-moved-${String(replaceWithLink)}`,
      );
      let stderr = "";
      const status = await refreshStage({
        repoRoot: c.root,
        cacheRoot: subCache,
        env: c.env,
        signals: s.source,
        copyHook: () => {
          renameSync(
            path.join(subCache, STAGE_NAME),
            path.join(subCache, "moved-stage"),
          );
          if (replaceWithLink) {
            symlinkSync(
              path.join(subCache, "moved-stage"),
              path.join(subCache, STAGE_NAME),
            );
          }
        },
        out: (stream, text) => {
          if (stream === "stderr") stderr += text;
        },
      });
      assert.equal(status, 1, String(replaceWithLink));
      assert.match(stderr, /marketplace stage leaf changed during refresh/);
    }
  }
});

test(
  "stage copy: recreates symlinks, counts byte sizes, preserves modes, and blocks symlink ancestors",
  { skip: isWindows ? "POSIX symlinks and permissions" : false },
  async (t) => {
    const c = checkout(t);
    const cache = path.join(temporary(t), "cache");
    const s = fakeSignals(process.platform);

    // Add a large file (30 KiB), an executable file with 0o777, and a symlink with a 10 KiB target name?
    // Use a regular file + symlink so total staged size is accurately reflected in `Staged <size>`.
    const bigFile = path.join(c.root, "skills/big.bin");
    writeFileSync(bigFile, Buffer.alloc(12_000, 0x61));
    chmodSync(bigFile, 0o777);
    const linkTarget = "target-" + "x".repeat(200);
    symlinkSync(linkTarget, path.join(c.root, "skills/link.md"));

    let stdout = "";
    let stderr = "";
    const status = await refreshStage({
      repoRoot: c.root,
      cacheRoot: cache,
      env: c.env,
      signals: s.source,
      out: (stream, text) => {
        if (stream === "stdout") stdout += text;
        else stderr += text;
      },
    });
    assert.equal(status, 0, stderr);
    // Total content is ~12.3 KiB -> "13K" (would be negative/"0" if size += mutated to -=).
    assert.match(stdout, /^Staged 1[23]K of tracked plugin content\.\n$/);
    assert.equal(
      readlinkSync(path.join(cache, STAGE_NAME, "skills/link.md")),
      linkTarget,
    );
    assert.equal(
      statSync(path.join(cache, STAGE_NAME, "skills/big.bin")).mode & 0o777,
      0o777,
    );

    // A tracked file whose ancestor directory was replaced by a symlink pointing to a real dir is rejected.
    for (const [label, dirRel, fileRel] of [
      ["single-component", "sub", "sub/child.txt"],
      ["nested-component", "top/mid", "top/mid/deep/child.txt"],
    ] as const) {
      const c2 = checkout(t);
      const outside = path.join(temporary(t), "real-target");
      mkdirSync(path.join(outside, "deep"), { recursive: true });
      writeFileSync(path.join(outside, "child.txt"), "x");
      writeFileSync(path.join(outside, "deep/child.txt"), "x");
      mkdirSync(path.dirname(path.join(c2.root, fileRel)), { recursive: true });
      writeFileSync(path.join(c2.root, fileRel), "tracked");
      git(c2.root, "add", fileRel);
      rmSync(path.join(c2.root, dirRel), { recursive: true });
      symlinkSync(outside, path.join(c2.root, dirRel));

      let errOut = "";
      const st = await refreshStage({
        repoRoot: c2.root,
        cacheRoot: path.join(temporary(t), "cache"),
        env: c2.env,
        signals: s.source,
        out: (stream, text) => {
          if (stream === "stderr") errOut += text;
        },
      });
      assert.equal(st, 1, label);
      assert.match(
        errOut,
        new RegExp(
          `${dirRel.replace("/", "\\/")} is not a directory in the stage`,
        ),
        label,
      );
    }
  },
);

test(
  "stage refresh: source-only dev overlay builds development files, filters generated keys, and cleans private dir",
  { skip: isWindows ? "POSIX fake go shim" : false },
  async (t) => {
    const dir = temporary(t);
    const c = checkout(t);
    const untrack = spawnSync(
      "git",
      ["-C", c.root, "rm", "-r", "--cached", "hooks/bin", "bin/agx.exe"],
      { env: c.env, encoding: "utf8" },
    );
    assert.equal(untrack.status, 0, untrack.stderr);
    rmSync(path.join(c.root, "hooks/bin"), { recursive: true, force: true });
    rmSync(path.join(c.root, "bin/agx.exe"), { force: true });
    mkdirSync(path.join(c.root, "bin"), { recursive: true });
    writeFileSync(path.join(c.root, "bin/agx"), "#!/bin/sh\n", { mode: 0o755 });
    // Untracked mixed-case paths colliding with GENERATED_PATH_KEYS must be filtered out before copying.
    mkdirSync(path.join(c.root, "Hooks/Bin"), { recursive: true });
    mkdirSync(path.join(c.root, "Bin"), { recursive: true });
    writeFileSync(path.join(c.root, "Hooks/Bin/junk"), "ignore");
    writeFileSync(path.join(c.root, "Hooks/Sha256Sums"), "ignore");
    writeFileSync(path.join(c.root, "Bin/AGX.EXE"), "ignore");
    mkdirSync(path.join(c.root, "hooks/go"), { recursive: true });
    writeFileSync(
      path.join(c.root, "hooks/go/go.mod"),
      "module fixture\n\ngo 1.27.4\n",
    );

    const shim = path.join(dir, "bin");
    mkdirSync(shim);
    const fakeGo = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const args = process.argv.slice(2);
if (args[0] === "env" && args[1] === "GOVERSION") {
  process.stdout.write("go1.27.4\\n");
  process.exit(0);
}
const outIdx = args.indexOf("--out");
const outDir = args[outIdx + 1];
const bins = [
  "agx-darwin-amd64",
  "agx-darwin-arm64",
  "agx-linux-amd64",
  "agx-linux-arm64",
  "agx-windows-amd64.exe",
  "agx-windows-arm64.exe",
];
fs.mkdirSync(path.join(outDir, "hooks/bin"), { recursive: true });
fs.mkdirSync(path.join(outDir, "bin"), { recursive: true });
const hash = crypto.createHash("sha256").update("dev-runtime").digest("hex");
let sums = "";
for (const b of bins) {
  fs.writeFileSync(path.join(outDir, "hooks/bin", b), "dev-runtime", { mode: 0o755 });
  sums += hash + "  bin/" + b + "\\n";
}
fs.writeFileSync(path.join(outDir, "hooks/SHA256SUMS"), sums);
fs.writeFileSync(path.join(outDir, "bin/agx.exe"), "dev-launcher");
`;
    writeFileSync(path.join(shim, "go"), fakeGo, { mode: 0o755 });

    const cache = path.join(dir, "cache");
    let stderr = "";
    const status = await refreshStage({
      repoRoot: c.root,
      cacheRoot: cache,
      env: { ...c.env, PATH: `${shim}${path.delimiter}${c.env.PATH ?? ""}` },
      signals: fakeSignals("linux").source,
      out: (stream, text) => {
        if (stream === "stderr") stderr += text;
      },
    });
    assert.equal(status, 0, stderr);
    // Private .agentics-dev-* overlay dir must have been cleaned up; only STAGE_NAME remains.
    assert.deepEqual(readdirSync(cache), [STAGE_NAME]);
    const stageDir = path.join(cache, STAGE_NAME);
    assert.equal(
      readFileSync(path.join(stageDir, "bin/agx.exe"), "utf8"),
      "dev-launcher",
    );
    // Inspect exact directory-entry spellings so case-insensitive macOS volumes
    // do not resolve mixed-case aliases to the generated files.
    const topEntries = readdirSync(stageDir);
    assert.ok(!topEntries.includes("Hooks"));
    assert.ok(!topEntries.includes("Bin"));
    const hooksEntries = readdirSync(path.join(stageDir, "hooks"));
    assert.ok(hooksEntries.includes("SHA256SUMS"));
    assert.ok(hooksEntries.includes("bin"));
    assert.ok(!hooksEntries.includes("Bin"));
    assert.ok(!hooksEntries.includes("Sha256Sums"));
    assert.ok(!readdirSync(path.join(stageDir, "hooks/bin")).includes("junk"));
    assert.deepEqual(readdirSync(path.join(stageDir, "bin")).sort(), [
      "agx",
      "agx.exe",
    ]);
  },
);
