import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { openTempRoot } from "./temp-root.ts";

const name = "agentics-evals-stdin-" + "A".repeat(26);

async function fixture(t: TestContext) {
  const home = await fs.mkdtemp(path.join(tmpdir(), "evals-temp-root-"));
  const owners: { close(): Promise<void> }[] = [];
  t.after(async () => {
    try {
      for (const owner of owners.reverse()) await owner.close();
    } finally {
      await fs.rm(home, { recursive: true, force: true });
    }
  });
  const dir = path.join(home, "root");
  await fs.mkdir(dir);
  const root = await openTempRoot(dir);
  owners.push(root);
  return {
    dir,
    root,
    leaf: path.join(dir, name),
    async create() {
      const file = await root.createExclusive(name);
      owners.push(file);
      return file;
    },
  };
}

test("a fresh root verifies", async (t) => {
  const { root, leaf, create } = await fixture(t);
  await root.verifyRoot();
  const file = await create();
  await root.verifyLeaf(name, file);
  await root.removeOwned(name, file);
  await assert.rejects(fs.lstat(leaf), { code: "ENOENT" });
});

test("verifyRoot refuses a root replaced at the same path", async (t) => {
  const { root, dir } = await fixture(t);
  await fs.rename(dir, dir + "-aside");
  await fs.mkdir(dir);
  await assert.rejects(root.verifyRoot(), {
    message: "temporary root identity changed",
  });
});

test("verifyLeaf refuses a leaf replaced under the same name", async (t) => {
  const { root, leaf, create } = await fixture(t);
  const file = await create();
  await root.verifyLeaf(name, file);
  await fs.rename(leaf, leaf + "-aside");
  await fs.writeFile(leaf, "replacement");
  await assert.rejects(root.verifyLeaf(name, file), {
    message: "temporary file identity changed",
  });
});

test("removeOwned refuses a replacement and keeps it", async (t) => {
  const { root, leaf, create } = await fixture(t);
  const file = await create();
  await root.verifyLeaf(name, file);
  await fs.rename(leaf, leaf + "-aside");
  await fs.writeFile(leaf, "replacement");
  await assert.rejects(root.removeOwned(name, file), {
    message: `removeat ${name}: temporary file identity changed`,
  });
  assert.equal(await fs.readFile(leaf, "utf8"), "replacement");
});

test("removeOwned without a recorded identity reports ownership unavailable", async (t) => {
  const { root, leaf, create } = await fixture(t);
  const file = await create();
  await assert.rejects(root.removeOwned(name, file), {
    message: `removeat ${name}: temporary file ownership unavailable`,
  });
  assert.ok((await fs.lstat(leaf)).isFile());
});

test(
  "verifyLeaf refuses a symbolic link in place of the leaf (POSIX)",
  { skip: process.platform === "win32" && "POSIX symbolic-link case" },
  async (t) => {
    const { root, leaf, create } = await fixture(t);
    const file = await create();
    await root.verifyLeaf(name, file);
    await fs.rename(leaf, leaf + "-aside");
    await fs.symlink(leaf + "-aside", leaf);
    await assert.rejects(root.verifyLeaf(name, file), {
      message: "temporary file identity changed",
    });
  },
);
