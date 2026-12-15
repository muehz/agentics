import assert from "node:assert/strict";
import type { BigIntStats } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { sameFileIdentity } from "../storage/root-identity.ts";
import { sameStageIdentity } from "./stage-root.ts";

async function fixture(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "evals-stage-identity-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const first = path.join(dir, "first");
  await fs.writeFile(first, "original");
  return { first, second: path.join(dir, "second") };
}

test("one file under two names has one identity", async (t) => {
  const { first, second } = await fixture(t);
  await fs.link(first, second);
  const a = await fs.lstat(first, { bigint: true });
  const b = await fs.lstat(second, { bigint: true });
  assert.equal(sameStageIdentity(a, b), true);
  assert.equal(sameStageIdentity(b, a), true);
});

test("a file keeps its identity when its content, size and times change", async (t) => {
  const { first } = await fixture(t);
  const handle = await fs.open(first, "a");
  try {
    const before = await handle.stat({ bigint: true });
    await handle.write(" and more");
    await handle.utimes(1000, 2000);
    const after = await handle.stat({ bigint: true });
    assert.notEqual(before.size, after.size);
    assert.notEqual(before.atimeMs, after.atimeMs);
    assert.notEqual(before.mtimeMs, after.mtimeMs);
    assert.equal(sameStageIdentity(before, after), true);
  } finally {
    await handle.close();
  }
});

test("two files in one directory have different identities", async (t) => {
  const { first, second } = await fixture(t);
  await fs.writeFile(second, "original");
  assert.equal(
    sameStageIdentity(
      await fs.lstat(first, { bigint: true }),
      await fs.lstat(second, { bigint: true }),
    ),
    false,
  );
});

function stats(dev: bigint, ino: bigint, metadata = 1n): BigIntStats {
  return {
    dev,
    ino,
    size: metadata,
    mode: metadata,
    atimeNs: metadata,
    mtimeNs: metadata,
    ctimeNs: metadata,
    birthtimeNs: metadata,
  } as BigIntStats;
}

test("equal device and inode with different size, mode and times is one identity", () => {
  const a = stats(1n, 2n, 3n);
  const b = stats(1n, 2n, 4n);
  assert.equal(sameStageIdentity(a, b), true);
  assert.equal(sameStageIdentity(b, a), true);
});

test("a different device with the same inode is a different identity", () => {
  assert.equal(sameStageIdentity(stats(1n, 2n), stats(3n, 2n)), false);
});

test("a different inode on the same device is a different identity", () => {
  assert.equal(sameStageIdentity(stats(1n, 2n), stats(1n, 3n)), false);
});

test("inode numbers above 2^53 that differ by one are different", () => {
  const ino = 2n ** 53n;
  assert.equal(sameStageIdentity(stats(1n, ino), stats(1n, ino + 1n)), false);
});

test("a zero device and zero inode on both sides compare as one identity", () => {
  assert.equal(sameStageIdentity(stats(0n, 0n), stats(0n, 0n)), true);
});

test("sameStageIdentity is the owner's comparison", () => {
  assert.equal(sameStageIdentity, sameFileIdentity);
});
