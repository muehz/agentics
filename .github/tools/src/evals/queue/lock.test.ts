import assert from "node:assert/strict";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { lockQueueRoot } from "./lock.ts";

const created: string[] = [];
function tempRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "queue-lock-"));
  created.push(dir);
  return dir;
}
after(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

function lockedMessage(pid: string, file: string): string {
  return `queue root is locked by pid ${pid}: ${file}; remove the file if that process is gone`;
}
function notLockMessage(file: string): string {
  return `${file} is not a lock file; queue will not use this root until it is moved aside`;
}
async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  assert.fail("expected a locked error");
}
function trySymlink(target: string, link: string): boolean {
  try {
    symlinkSync(target, link);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") return false;
    throw error;
  }
}

describe("lockQueueRoot", () => {
  // oracle: TestQueueUnlockKeepsReplacedLock (pid and 128-bit hex token)
  it("writes the pid and a random token", async () => {
    const root = tempRoot();
    const file = path.join(root, "queue.lock");
    const unlock = await lockQueueRoot(root);
    const text = readFileSync(file, "utf8");
    assert.match(text, /^\d+ [0-9a-f]{32}\n$/);
    assert.equal(text.split(" ")[0], String(process.pid));
    await unlock();
    assert.equal(existsSync(file), false);
  });

  // oracle: TestQueueCreatesPrivateFiles (queue.lock 0600)
  it(
    "creates the lock with mode 0600",
    {
      skip:
        process.platform === "win32"
          ? "win32 does not report mode bits"
          : false,
    },
    async () => {
      const root = tempRoot();
      const unlock = await lockQueueRoot(root);
      assert.equal(
        lstatSync(path.join(root, "queue.lock")).mode & 0o777,
        0o600,
      );
      await unlock();
    },
  );

  it("negative: the lock is exclusive", async () => {
    const root = tempRoot();
    const file = path.join(root, "queue.lock");
    const unlock = await lockQueueRoot(root);
    const error = await rejection(lockQueueRoot(root));
    assert.equal(error.message, lockedMessage(String(process.pid), file));
    await unlock();
  });

  it("never reclaims a lock left by a dead pid", async () => {
    const root = tempRoot();
    const file = path.join(root, "queue.lock");
    writeFileSync(file, "999999 deadbeef\n");
    const error = await rejection(lockQueueRoot(root));
    assert.equal(error.message, lockedMessage("999999", file));
    assert.equal(readFileSync(file, "utf8"), "999999 deadbeef\n");
  });

  it("reports pid unknown for an empty lock", async () => {
    const root = tempRoot();
    const file = path.join(root, "queue.lock");
    writeFileSync(file, "");
    const error = await rejection(lockQueueRoot(root));
    assert.equal(error.message, lockedMessage("unknown", file));
  });

  it("reports the first word of the lock", async () => {
    const root = tempRoot();
    const file = path.join(root, "queue.lock");
    writeFileSync(file, "12345 extra\n");
    const error = await rejection(lockQueueRoot(root));
    assert.equal(error.message, lockedMessage("12345", file));
  });

  it("keeps a byte order mark in the pid like Go", async () => {
    const root = tempRoot();
    const file = path.join(root, "queue.lock");
    writeFileSync(file, Buffer.from([0xef, 0xbb, 0xbf, 0x0a]));
    const error = await rejection(lockQueueRoot(root));
    assert.equal(error.message, lockedMessage("\ufeff", file));
  });

  it("negative: a directory lock is not a lock file", async () => {
    const root = path.join(tempRoot(), "contains-pid");
    mkdirSync(root);
    const file = path.join(root, "queue.lock");
    mkdirSync(file);
    const error = await rejection(lockQueueRoot(root));
    assert.equal(error.message, notLockMessage(file));
    assert.equal(lstatSync(file).isDirectory(), true);
  });

  it("negative: a symlink lock is not a lock file", async (t) => {
    const root = tempRoot();
    const file = path.join(root, "queue.lock");
    const target = path.join(root, "target");
    writeFileSync(target, "keep\n");
    if (!trySymlink(target, file)) return t.skip("symlinks need privilege");
    const error = await rejection(lockQueueRoot(root));
    assert.equal(error.message, notLockMessage(file));
    assert.equal(readFileSync(target, "utf8"), "keep\n");
  });

  it("negative: a dangling symlink lock creates nothing", async (t) => {
    const root = tempRoot();
    const file = path.join(root, "queue.lock");
    const target = path.join(root, "missing");
    if (!trySymlink(target, file)) return t.skip("symlinks need privilege");
    const error = await rejection(lockQueueRoot(root));
    assert.equal(error.message, notLockMessage(file));
    assert.equal(existsSync(target), false);
  });

  it("reports a create failure in a missing root", async () => {
    const root = path.join(tempRoot(), "absent");
    const file = path.join(root, "queue.lock");
    const error = await rejection(lockQueueRoot(root));
    assert.ok(
      error.message.startsWith(`create ${file}: openat queue.lock: `),
      error.message,
    );
    if (process.platform === "linux") {
      assert.equal(
        error.message,
        `create ${file}: openat queue.lock: no such file or directory`,
      );
    }
  });

  // oracle: TestQueueUnlockKeepsReplacedLock (no token repeats across runs)
  it("negative: each acquisition writes a fresh token", async () => {
    const root = tempRoot();
    const file = path.join(root, "queue.lock");
    const locks: string[] = [];
    for (let i = 0; i < 2; i++) {
      const unlock = await lockQueueRoot(root);
      locks.push(readFileSync(file, "utf8"));
      await unlock();
    }
    assert.notEqual(locks[0], locks[1]);
  });

  // oracle: TestQueueUnlockKeepsReplacement
  it("negative: unlock leaves a replaced lock", async () => {
    const root = tempRoot();
    const file = path.join(root, "queue.lock");
    const unlock = await lockQueueRoot(root);
    writeFileSync(file, "replacement owner\n");
    await unlock();
    assert.equal(readFileSync(file, "utf8"), "replacement owner\n");
  });

  // oracle: TestQueueLockPartialWriteCleanup
  it("negative: a failed write removes the lock", async () => {
    const root = tempRoot();
    const file = path.join(root, "queue.lock");
    const error = await rejection(
      lockQueueRoot(root, async (handle, content) => {
        await handle.writeFile(content.subarray(0, 4));
        throw new Error("partial lock write");
      }),
    );
    assert.equal(error.message, `write ${file}: partial lock write`);
    assert.equal(existsSync(file), false);
    const unlock = await lockQueueRoot(root);
    await unlock();
    assert.equal(existsSync(file), false);
  });
});
