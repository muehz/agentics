import assert from "node:assert/strict";
import fs, { type FileHandle } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  createPosixFixtureTree,
  fixtureTempDir,
  removePosixFixtureTree,
} from "./fs-fixtures.ts";

const directoryFlags =
  constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const sentinel = Buffer.from([0, 255, 13, 10]);

async function descriptors(): Promise<string[]> {
  return (await fs.readdir("/proc/self/fd")).sort();
}

async function directoryHandle(
  root: string,
  parts: string[],
): Promise<FileHandle> {
  let handle = await fs.open(root, directoryFlags);
  try {
    for (const part of parts) {
      const next = await fs.open(
        `/proc/self/fd/${handle.fd}/${part}`,
        directoryFlags,
      );
      await handle.close();
      handle = next;
    }
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function outsideState(directory: string) {
  return {
    names: (await fs.readdir(directory)).sort(),
    mode: (await fs.stat(directory)).mode & 0o777,
    bytes: await fs.readFile(path.join(directory, "sentinel")),
    fileMode: (await fs.stat(path.join(directory, "sentinel"))).mode & 0o777,
  };
}

async function fixture(t: TestContext) {
  assert.notEqual(
    process.getuid!(),
    0,
    "permission restoration must be proved as a nonroot owner",
  );
  const base = await fs.mkdtemp(
    path.join(fixtureTempDir(), "agentics-cleanup-contract-"),
  );
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const outside = path.join(base, "outside");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "sentinel"), sentinel);
  await fs.chmod(outside, 0o751);
  await fs.chmod(path.join(outside, "sentinel"), 0o640);
  return { base, outside, beforeOutside: await outsideState(outside) };
}

for (const mode of [0o111, 0o000]) {
  for (const layout of ["root", "deep"] as const) {
    test(
      `owned cleanup restores ${layout} directory mode ${mode.toString(8)} before reading it`,
      { skip: process.platform !== "linux", timeout: 30_000 },
      async (t) => {
        const { base, outside, beforeOutside } = await fixture(t);
        const root = path.join(base, "root");
        const parts =
          layout === "deep"
            ? [...Array(22).fill("x".repeat(200)), "locked"]
            : [];
        const relative = parts.length ? `${parts.join("/")}/` : "";
        const rawLeaf = Buffer.concat([
          Buffer.from(relative),
          Buffer.from([0xfe]),
        ]);
        if (layout === "deep") assert.ok(rawLeaf.length > 4096);
        await createPosixFixtureTree(root, [
          {
            kind: "file",
            name: rawLeaf,
            data: Buffer.from("owned leaf"),
            mode: 0o600,
          },
          {
            kind: "symlink",
            name: Buffer.from(relative + "outside-link"),
            target: Buffer.from(outside),
          },
          ...(layout === "deep"
            ? [
                {
                  kind: "symlink" as const,
                  name: Buffer.from("root-link"),
                  target: Buffer.from(outside),
                },
              ]
            : []),
        ]);
        const held = await directoryHandle(root, parts);
        let cleanupError: unknown;
        try {
          await held.chmod(mode);
          assert.equal((await held.stat()).mode & 0o777, mode);
          const before = await descriptors();
          let failure: unknown;
          try {
            await removePosixFixtureTree(root);
          } catch (error) {
            failure = error;
          }
          assert.deepEqual(
            await descriptors(),
            before,
            "cleanup must release every descriptor it acquired",
          );
          assert.deepEqual(
            await outsideState(outside),
            beforeOutside,
            "cleanup must neither traverse nor chmod an outside symlink target",
          );
          assert.equal(
            failure,
            undefined,
            `owned ${layout} cleanup must restore mode ${mode.toString(8)} before attempting a read-only directory open`,
          );
          await assert.rejects(fs.lstat(root), { code: "ENOENT" });
        } finally {
          // The retained handle restores this exact owned inode only after the assertion boundary.
          await held.chmod(0o700);
          await held.close();
          try {
            await fs.lstat(root);
            await removePosixFixtureTree(root);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT")
              cleanupError = error;
          }
        }
        if (cleanupError !== undefined) throw cleanupError;
      },
    );
  }
}

test(
  "owned cleanup refuses a linked root without changing its target or leaking descriptors",
  { skip: process.platform !== "linux" },
  async (t) => {
    const { base, outside, beforeOutside } = await fixture(t);
    const root = path.join(base, "root-link");
    await fs.symlink(outside, root);
    const before = await descriptors();
    await assert.rejects(
      removePosixFixtureTree(root),
      /fixture parent is not an ordinary directory/,
    );
    assert.deepEqual(await descriptors(), before);
    assert.equal((await fs.lstat(root)).isSymbolicLink(), true);
    assert.equal(await fs.readlink(root), outside);
    assert.deepEqual(await outsideState(outside), beforeOutside);
  },
);
