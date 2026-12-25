import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { lookPath } from "../../process/resolve.ts";
import { installShims } from "./install.ts";

const posixOnly = {
  skip:
    process.platform === "win32" &&
    "POSIX symlinked git resolution fallback applies only on POSIX",
};

function makeScratch(t: TestContext): string {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "agentics-install-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeExecutable(file: string): void {
  writeFileSync(file, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
}

test(
  "symlinked git beside a real vendor CLI resolves to its clean canonical bin directory",
  posixOnly,
  async (t) => {
    const root = makeScratch(t);
    const sharedBin = join(root, "bin");
    const cellarBin = join(root, "cellar", "git", "bin");
    const shimDir = join(root, "shim");
    mkdirSync(sharedBin, { recursive: true });
    mkdirSync(cellarBin, { recursive: true });
    writeExecutable(join(cellarBin, "git"));
    symlinkSync(join(cellarBin, "git"), join(sharedBin, "git"));
    writeExecutable(join(sharedBin, "claude"));

    const installed = await installShims(shimDir, {
      lanes: ["codex"],
      env: { ...process.env, PATH: sharedBin },
    });

    const entries = installed.env.PATH!.split(delimiter);
    assert.deepEqual(entries, [
      installed.binDir,
      dirname(process.execPath),
      cellarBin,
    ]);
    assert.equal(entries.includes(sharedBin), false);
    assert.equal(
      lookPath("git", {
        env: installed.env,
        platform: process.platform,
        cwd: root,
      }),
      join(cellarBin, "git"),
    );
    assert.equal(
      lookPath("codex", {
        env: installed.env,
        platform: process.platform,
        cwd: root,
      }),
      join(installed.binDir, "codex"),
    );
    assert.throws(
      () =>
        lookPath("claude", {
          env: installed.env,
          platform: process.platform,
          cwd: root,
        }),
      /executable file not found/,
    );
  },
);

test(
  "symlinked git in a clean bin directory keeps that directory on shim PATH",
  posixOnly,
  async (t) => {
    const root = makeScratch(t);
    const sharedBin = join(root, "bin");
    const cellarBin = join(root, "cellar", "git", "bin");
    const shimDir = join(root, "shim");
    mkdirSync(sharedBin, { recursive: true });
    mkdirSync(cellarBin, { recursive: true });
    writeExecutable(join(cellarBin, "git"));
    symlinkSync(join(cellarBin, "git"), join(sharedBin, "git"));

    const installed = await installShims(shimDir, {
      lanes: ["codex"],
      env: { ...process.env, PATH: sharedBin },
    });

    assert.deepEqual(installed.env.PATH!.split(delimiter), [
      installed.binDir,
      dirname(process.execPath),
      sharedBin,
    ]);
  },
);

test(
  "negative: real git and a real vendor CLI in the same resolved directory fail closed",
  posixOnly,
  async (t) => {
    const root = makeScratch(t);
    const sharedBin = join(root, "shared");
    const shimDir = join(root, "shim");
    mkdirSync(sharedBin, { recursive: true });
    mkdirSync(shimDir, { recursive: true });
    writeExecutable(join(sharedBin, "git"));
    writeExecutable(join(sharedBin, "claude"));

    await assert.rejects(
      installShims(shimDir, {
        lanes: ["codex"],
        env: { ...process.env, PATH: sharedBin },
      }),
      { message: `shim PATH would expose a real claude in ${sharedBin}` },
    );
    assert.deepEqual(readdirSync(shimDir), []);
    assert.equal(existsSync(join(shimDir, "bin")), false);
  },
);

test(
  "negative: symlinked git fails closed when its canonical directory also exposes a vendor CLI",
  posixOnly,
  async (t) => {
    const root = makeScratch(t);
    const sharedBin = join(root, "bin");
    const cellarBin = join(root, "cellar", "git", "bin");
    const shimDir = join(root, "shim");
    mkdirSync(sharedBin, { recursive: true });
    mkdirSync(cellarBin, { recursive: true });
    mkdirSync(shimDir, { recursive: true });
    writeExecutable(join(cellarBin, "git"));
    writeExecutable(join(cellarBin, "agy"));
    symlinkSync(join(cellarBin, "git"), join(sharedBin, "git"));
    writeExecutable(join(sharedBin, "claude"));

    await assert.rejects(
      installShims(shimDir, {
        lanes: ["codex"],
        env: { ...process.env, PATH: sharedBin },
      }),
      { message: `shim PATH would expose a real claude in ${sharedBin}` },
    );
    assert.deepEqual(readdirSync(shimDir), []);
  },
);

test(
  "negative: symlinked git fails closed when its canonical target is not named git",
  posixOnly,
  async (t) => {
    const root = makeScratch(t);
    const sharedBin = join(root, "bin");
    const cellarBin = join(root, "cellar", "git", "bin");
    const shimDir = join(root, "shim");
    mkdirSync(sharedBin, { recursive: true });
    mkdirSync(cellarBin, { recursive: true });
    mkdirSync(shimDir, { recursive: true });
    writeExecutable(join(cellarBin, "git-wrapped"));
    symlinkSync(join(cellarBin, "git-wrapped"), join(sharedBin, "git"));
    writeExecutable(join(sharedBin, "claude"));

    await assert.rejects(
      installShims(shimDir, {
        lanes: ["codex"],
        env: { ...process.env, PATH: sharedBin },
      }),
      { message: `shim PATH would expose a real claude in ${sharedBin}` },
    );
    assert.deepEqual(readdirSync(shimDir), []);
  },
);

test(
  "negative: uppercase vendor CLI in canonical git directory fails closed on case-insensitive POSIX and is ignored when case-sensitive",
  posixOnly,
  async (t) => {
    const root = makeScratch(t);
    const sharedBin = join(root, "bin");
    const cellarBin = join(root, "cellar", "git", "bin");
    const shimDir = join(root, "shim");
    mkdirSync(sharedBin, { recursive: true });
    mkdirSync(cellarBin, { recursive: true });
    mkdirSync(shimDir, { recursive: true });
    writeExecutable(join(cellarBin, "git"));
    writeExecutable(join(cellarBin, "CLAUDE"));
    symlinkSync(join(cellarBin, "git"), join(sharedBin, "git"));
    writeExecutable(join(sharedBin, "claude"));

    const caseInsensitive = existsSync(join(cellarBin, "claude"));
    if (caseInsensitive) {
      await assert.rejects(
        installShims(shimDir, {
          lanes: ["codex"],
          env: { ...process.env, PATH: sharedBin },
        }),
        { message: `shim PATH would expose a real claude in ${sharedBin}` },
      );
      assert.deepEqual(readdirSync(shimDir), []);
    } else {
      const installed = await installShims(shimDir, {
        lanes: ["codex"],
        env: { ...process.env, PATH: sharedBin },
      });
      assert.deepEqual(installed.env.PATH!.split(delimiter), [
        installed.binDir,
        dirname(process.execPath),
        cellarBin,
      ]);
      assert.throws(
        () =>
          lookPath("claude", {
            env: installed.env,
            platform: process.platform,
            cwd: root,
          }),
        /executable file not found/,
      );
    }
  },
);
