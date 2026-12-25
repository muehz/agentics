import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { ErrNotExist, isNotExist } from "../platform/fs-error.ts";
import { cachedReadRoot } from "../packet/batch-write.ts";
import { openRoot, type Root } from "../storage/root.ts";
import {
  MaxEvidenceBytes,
  readInputBounded,
  readInputBoundedFromSubRoot,
  validateAggregateSelection,
  verifyDirectoryPrefix,
} from "./reader.ts";

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(
    path.join(tmpdir(), "agentics-run-reader-"),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.mkdir(path.join(directory, "d", "e"), { recursive: true });
  await fs.writeFile(path.join(directory, "d", "e", "f.json"), "12345");
  await fs.writeFile(path.join(directory, "a"), "x");
  await fs.mkdir(path.join(directory, "target"));
  await fs.writeFile(path.join(directory, "target", "f"), "through");
  const root = await openRoot(directory);
  t.after(() => root.close());
  return { directory, root };
}

/** Creates a link inside the fixture, or skips where the host refuses to. */
async function link(
  t: TestContext,
  directory: string,
  name: string,
  target: string,
  type: "file" | "dir",
): Promise<boolean> {
  try {
    await fs.symlink(target, path.join(directory, name), type);
    return true;
  } catch (error) {
    if (
      process.platform === "win32" &&
      (error as NodeJS.ErrnoException).code === "EPERM"
    ) {
      t.skip("creating symlinks needs developer mode or elevation on Windows");
      return false;
    }
    throw error;
  }
}

test("the evidence bound is 16 MiB", () => {
  assert.equal(MaxEvidenceBytes, 16777216);
});

test("a regular nested file reads up to and including the limit", async (t) => {
  const { root } = await fixture(t);
  assert.equal(
    (await readInputBounded(root, "d/e/f.json", 5)).toString(),
    "12345",
  );
  assert.equal((await readInputBounded(root, "a", 1)).toString(), "x");
});

test("negative: one byte over the limit fails the bounded read", async (t) => {
  const { root } = await fixture(t);
  await assert.rejects(readInputBounded(root, "d/e/f.json", 4), {
    message: "read d/e/f.json: input exceeds 4-byte limit",
  });
});

test("negative: a missing file or directory carries the not-exist marker", async (t) => {
  const { root } = await fixture(t);
  for (const rel of ["missing", "d/missing/x", "d/e/missing.json"])
    await assert.rejects(readInputBounded(root, rel, 8), (error) => {
      assert.equal((error as Error).message, `${rel}: file does not exist`);
      assert.equal((error as Error).cause, ErrNotExist);
      assert.equal(isNotExist(error), true);
      return true;
    });
});

test("negative: a non-portable path is refused before any filesystem operation", async () => {
  const root = {} as Root;
  for (const rel of ["../x", "a\\b", "CON", "a/./b", "/a", "a:b", ""])
    await assert.rejects(readInputBounded(root, rel, 8), {
      message: `unsafe portable path ${JSON.stringify(rel)}`,
    });
});

test("negative: a directory as the final element is not a regular file", async (t) => {
  const { root } = await fixture(t);
  for (const rel of ["d", "d/e"])
    await assert.rejects(readInputBounded(root, rel, 8), {
      message: `packet input ${rel} is not a regular file`,
    });
});

test("negative: a regular file as an intermediate component passes the root error through", async (t) => {
  const { root } = await fixture(t);
  let raised: unknown;
  const watched: Root = {
    ...root,
    open: root.open.bind(root),
    lstat: root.lstat.bind(root),
    async readDir(name) {
      try {
        return await root.readDir(name);
      } catch (error) {
        raised = error;
        throw error;
      }
    },
  };
  await assert.rejects(readInputBounded(watched, "a/b", 8), (error) => {
    assert.notEqual(raised, undefined);
    assert.equal(error, raised);
    return true;
  });
});

test("negative: a differently cased spelling of the entry is an ambiguous case alias", async (t) => {
  const { root } = await fixture(t);
  // Only the parent listing decides; a case-folding volume still lists "d".
  await assert.rejects(readInputBounded(root, "D/e/f.json", 8), {
    message: "ambiguous case alias D/e/f.json",
  });
  const fake = (names: string[]) =>
    ({
      readDir: async () => names.map((name) => ({ name, isDirectory: false })),
      lstat: async () => {
        throw new Error("lstat must not run after an alias");
      },
    }) as unknown as Root;
  // Both spellings in one directory, which Windows and default macOS cannot hold.
  for (const names of [
    ["Card.json", "card.json"],
    ["card.json", "Card.json"],
  ])
    await assert.rejects(readInputBounded(fake(names), "card.json", 8), {
      message: "ambiguous case alias card.json",
    });
  // U+017F folds to "s" under Go's simple folding but does not lowercase to it.
  await assert.rejects(readInputBounded(fake(["s", "ſ"]), "s", 8), {
    message: "ambiguous case alias s",
  });
});

test("negative: a directory symlink component is refused rather than read through", async (t) => {
  const { root, directory } = await fixture(t);
  // The target sits inside the root, so a reader that skipped the
  // intermediate check would read "through" successfully.
  if (!(await link(t, directory, "link", "target", "dir"))) return;
  await assert.rejects(readInputBounded(root, "link/f", 16), {
    message: "controlled input alias link/f",
  });
});

test("negative: a file symlink as the final element is refused", async (t) => {
  const { root, directory } = await fixture(t);
  if (!(await link(t, directory, "alias", "a", "file"))) return;
  await assert.rejects(readInputBounded(root, "alias", 16), {
    message: "controlled input alias alias",
  });
});

test(
  "negative: a Windows junction component is an irregular entry",
  {
    skip: process.platform !== "win32" && "junctions exist only on Windows",
  },
  async (t) => {
    const { root, directory } = await fixture(t);
    await fs.symlink(
      path.join(directory, "target"),
      path.join(directory, "junction"),
      "junction",
    );
    await assert.rejects(readInputBounded(root, "junction/f", 16), {
      message: "controlled input alias junction/f: irregular entry junction",
    });
  },
);

test("negative: an empty selection is refused", () => {
  for (const selected of [[], null])
    for (const allowed of [null, ["a"]])
      assert.throws(() => validateAggregateSelection(selected, allowed), {
        message: "empty aggregate selection",
      });
});

test("negative: unsafe or repeated names are refused before the allowed check", () => {
  // The first "a" passes when "a" is allowed, so the second is the duplicate.
  for (const allowed of [null, ["a"]])
    assert.throws(() => validateAggregateSelection(["a", "a"], allowed), {
      message: 'unsafe or duplicate aggregate selection "a"',
    });
  const cases: [string[], string][] = [
    [["../a"], '"../a"'],
    [["a/b"], '"a/b"'],
    [[""], '""'],
    [["CON"], '"CON"'],
    [["a."], '"a."'],
    [['a"b'], '"a\\"b"'],
  ];
  for (const [selected, quoted] of cases)
    for (const allowed of [null, ["a"], []])
      assert.throws(() => validateAggregateSelection(selected, allowed), {
        message: `unsafe or duplicate aggregate selection ${quoted}`,
      });
});

test("negative: a name outside the allowed list is unknown, and only null skips the check", () => {
  assert.throws(() => validateAggregateSelection(["x"], ["a"]), {
    message: 'unknown aggregate selection "x"',
  });
  assert.throws(() => validateAggregateSelection(["a"], []), {
    message: 'unknown aggregate selection "a"',
  });
  assert.throws(() => validateAggregateSelection(["x", "x"], ["a"]), {
    message: 'unknown aggregate selection "x"',
  });
  assert.throws(() => validateAggregateSelection(["a\nb"], ["a"]), {
    message: 'unknown aggregate selection "a\\nb"',
  });
  validateAggregateSelection(["x", "y"], null);
  validateAggregateSelection(["b", "a"], ["a", "b", "c"]);
});

test("readInputBoundedFromSubRoot preserves full prefix diagnostics and reuses cached dir indexes", async (t) => {
  const { root, directory } = await fixture(t);
  let readDirCalls = 0;
  const counted = cachedReadRoot({
    ...root,
    open: root.open.bind(root),
    lstat: root.lstat.bind(root),
    stat: root.stat.bind(root),
    readlink: root.readlink.bind(root),
    openRoot: root.openRoot!.bind(root),
    close: root.close.bind(root),
    readDir(name, options) {
      readDirCalls++;
      return root.readDir(name, options);
    },
  });
  assert.equal(await verifyDirectoryPrefix(counted, "d/e"), true);
  assert.equal(await verifyDirectoryPrefix(counted, "d/missing"), false);
  assert.equal(await verifyDirectoryPrefix(counted, "a"), false);

  const sub = cachedReadRoot(await counted.openRoot!("d"));
  t.after(() => sub.close());
  assert.equal(
    (await readInputBoundedFromSubRoot(sub, "e/f.json", "d", 5)).toString(),
    "12345",
  );
  await assert.rejects(readInputBoundedFromSubRoot(sub, "e/f.json", "d", 4), {
    message: "read d/e/f.json: input exceeds 4-byte limit",
  });
  await assert.rejects(
    readInputBoundedFromSubRoot(sub, "e/missing.json", "d", 8),
    { message: "d/e/missing.json: file does not exist" },
  );
  await assert.rejects(readInputBoundedFromSubRoot(sub, "E/f.json", "d", 8), {
    message: "ambiguous case alias d/E/f.json",
  });
  await assert.rejects(readInputBoundedFromSubRoot(sub, "e", "d", 8), {
    message: "packet input d/e is not a regular file",
  });
  // verifyDirectoryPrefix listed only "." and "d"; reading "d/e/f.json" adds
  // only "d/e" on the first read and performs zero further readDir calls after.
  assert.equal(readDirCalls, 2);
  await readInputBounded(counted, "d/e/f.json", 8);
  assert.equal(readDirCalls, 3);
  await readInputBounded(counted, "d/e/f.json", 8);
  await readInputBounded(counted, "d/e/f.json", 8);
  assert.equal(readDirCalls, 3);

  if (await link(t, directory, "link-dir", "target", "dir")) {
    assert.equal(await verifyDirectoryPrefix(counted, "link-dir"), false);
  }
});
