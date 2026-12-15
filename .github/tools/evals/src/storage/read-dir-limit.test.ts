import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { openRoot, readDirLimit } from "./root.ts";
import { memoryRoot, type Tree } from "./testing.ts";

const windowsHostRoot =
  process.platform !== "win32" || Boolean(process.env.AGENTICS_EVALS_SLOW);

/** Names `count` empty files `f00000`, `f00001`, ... under `prefix`. */
function files(count: number, prefix = ""): Tree {
  const tree: Tree = {};
  for (let i = 0; i < count; i++)
    tree[`${prefix}f${String(i).padStart(5, "0")}`] = Buffer.alloc(0);
  return tree;
}

/** Writes `count` empty files into a fresh temporary directory. */
async function directoryOf(t: TestContext, count: number): Promise<string> {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "agentics-read-dir-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const names = Object.keys(files(count));
  for (let i = 0; i < names.length; i += 200)
    await Promise.all(
      names
        .slice(i, i + 200)
        .map((name) => fs.writeFile(path.join(directory, name), "")),
    );
  return directory;
}

test("a listing limit is a positive integer or absent", () => {
  assert.equal(readDirLimit(), undefined);
  assert.equal(readDirLimit({}), undefined);
  assert.equal(readDirLimit({ limit: 1 }), 1);
  assert.equal(readDirLimit({ limit: 4097 }), 4097);
});

test("negative: a zero, negative, fractional or non-finite listing limit is refused", () => {
  for (const limit of [0, -1, 1.5, Number.NaN, Infinity, 2 ** 53])
    assert.throws(() => readDirLimit({ limit }), {
      name: "RangeError",
      message: `readDir limit must be a positive integer, got ${String(limit)}`,
    });
});

test("the in-memory root lists everything without a limit and at most the limit with one", async () => {
  const root = memoryRoot(files(10));
  assert.equal((await root.readDir(".")).length, 10);
  assert.equal((await root.readDir(".", {})).length, 10);
  assert.equal((await root.readDir(".", { limit: 50 })).length, 10);
  assert.equal((await root.readDir(".", { limit: 10 })).length, 10);
});

test("negative: the in-memory root returns no more than the limit", async () => {
  const root = memoryRoot(files(10));
  const limited = await root.readDir(".", { limit: 3 });
  assert.equal(limited.length, 3);
  assert.equal(new Set(limited.map((entry) => entry.name)).size, 3);
  assert.equal((await root.readDir(".", { limit: 1 })).length, 1);
});

test("negative: the in-memory root refuses an invalid limit before it looks at the path", async () => {
  const root = memoryRoot(files(2));
  await assert.rejects(root.readDir("absent", { limit: 0 }), RangeError);
});

test(
  "the POSIX root lists a directory in full without a limit",
  { skip: process.platform === "win32" ? "POSIX directory handle" : false },
  async (t) => {
    const directory = await directoryOf(t, 300);
    const root = await openRoot(directory);
    t.after(() => root.close());
    const reads = spyOnDirectory(t);
    const all = await root.readDir(".");
    assert.deepEqual(
      all.map((entry) => entry.name),
      Object.keys(files(300)),
    );
    assert.deepEqual(reads, { read: 301, closed: 1 });
  },
);

test(
  "negative: the POSIX root stops reading the directory once the limit is reached and closes it",
  { skip: process.platform === "win32" ? "POSIX directory handle" : false },
  async (t) => {
    const directory = await directoryOf(t, 3000);
    const root = await openRoot(directory);
    t.after(() => root.close());
    const reads = spyOnDirectory(t);
    const limited = await root.readDir(".", { limit: 5 });
    assert.equal(limited.length, 5);
    // The directory holds 3000 entries; reading all of them would take 3001.
    assert.deepEqual(reads, { read: 5, closed: 1 });
  },
);

test(
  "negative: the POSIX root returns every entry when the limit exceeds the directory",
  { skip: process.platform === "win32" ? "POSIX directory handle" : false },
  async (t) => {
    const directory = await directoryOf(t, 40);
    const root = await openRoot(directory);
    t.after(() => root.close());
    const reads = spyOnDirectory(t);
    assert.equal((await root.readDir(".", { limit: 41 })).length, 40);
    assert.deepEqual(reads, { read: 41, closed: 1 });
    assert.equal((await root.readDir(".", { limit: 40 })).length, 40);
  },
);

test(
  "negative: the POSIX root refuses an invalid limit",
  { skip: process.platform === "win32" ? "POSIX directory handle" : false },
  async (t) => {
    const directory = await directoryOf(t, 2);
    const root = await openRoot(directory);
    t.after(() => root.close());
    await assert.rejects(root.readDir(".", { limit: 0 }), RangeError);
  },
);

test(
  "negative: the Windows root lists at most the limit and everything without one",
  {
    skip:
      process.platform !== "win32"
        ? "Windows native directory query"
        : windowsHostRoot
          ? false
          : "host-root operations cost about 400 ms each on Windows (AGENTICS_EVALS_SLOW=1)",
    timeout: 120000,
  },
  async (t) => {
    const directory = await directoryOf(t, 20);
    const root = await openRoot(directory);
    t.after(() => root.close());
    const all = Object.keys(files(20));
    const limited = await root.readDir(".", { limit: 3 });
    assert.equal(limited.length, 3);
    assert.ok(limited.every((entry) => all.includes(entry.name)));
    assert.equal(new Set(limited.map((entry) => entry.name)).size, 3);
    assert.deepEqual(
      (await root.readDir(".")).map((entry) => entry.name),
      all,
    );
    await assert.rejects(root.readDir(".", { limit: 0 }), RangeError);
  },
);

/**
 * Counts the entries the POSIX root reads from the directory handle and the
 * times it closes it, while still using the real handle.
 */
function spyOnDirectory(t: TestContext): { read: number; closed: number } {
  const counts = { read: 0, closed: 0 };
  const opendir = fs.opendir;
  t.mock.method(fs, "opendir", async (...args: Parameters<typeof opendir>) => {
    const directory = await opendir(...args);
    return new Proxy(directory, {
      get(target, property) {
        if (property === "read")
          return () => {
            counts.read++;
            return target.read();
          };
        if (property === "close")
          return () => {
            counts.closed++;
            return target.close();
          };
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  });
  return counts;
}
