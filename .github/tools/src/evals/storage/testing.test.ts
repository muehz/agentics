import assert from "node:assert/strict";
import test from "node:test";
import { isNotExist } from "../platform/fs-error.ts";
import { memoryRoot } from "./testing.ts";

const tree = {
  "a/b.txt": Buffer.from("hello"),
  "a/c/d.txt": Buffer.from("deep"),
  empty: "dir",
} as const;

test("memoryRoot reads files, lists directories and stats both kinds", async () => {
  const root = memoryRoot({ ...tree });
  const file = await root.open("a/b.txt");
  const buffer = Buffer.alloc(16);
  const { bytesRead } = await file.read(buffer, 0, 16, null);
  assert.equal(buffer.subarray(0, bytesRead).toString(), "hello");
  assert.equal(
    (
      await root.lstat(["a", "c", "d.txt"].join(String.fromCharCode(92)))
    ).isFile(),
    true,
  );
  assert.equal((await root.stat("empty")).isDirectory(), true);
  assert.deepEqual(
    [...(await root.readDir("a"))].sort((x, y) => x.name.localeCompare(y.name)),
    [
      { name: "b.txt", isDirectory: false },
      { name: "c", isDirectory: true },
    ],
  );
  assert.deepEqual(await root.readDir("empty"), []);
});

test("negative: memoryRoot reports a missing path as not-exist and an empty-name directory as unreadable", async () => {
  const root = memoryRoot({ ...tree });
  await assert.rejects(root.open("missing.txt"), (error) => isNotExist(error));
  await assert.rejects(root.stat("a/missing"), (error) => isNotExist(error));
  await assert.rejects(root.readDir("a/missing"), (error) => isNotExist(error));
  const directory = await root.open("a");
  await assert.rejects(
    directory.read(Buffer.alloc(1), 0, 1, null),
    /is a directory/,
  );
});

test("memoryRoot runs onClose once per close", async () => {
  let closed = 0;
  const root = memoryRoot({ ...tree }, () => {
    closed++;
  });
  await root.close();
  assert.equal(closed, 1);
  await memoryRoot({ ...tree }).close();
  assert.equal(closed, 1);
});
