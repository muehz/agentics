import assert from "node:assert/strict";
import { constants } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { decodeByteString } from "../encoding/byte-string.ts";
import { FilesystemError } from "../platform/fs-error.ts";
import { posixDescriptorAlias } from "./posix-root.ts";
import { openRoot } from "./root.ts";

const POSIX_ONLY =
  process.platform !== "linux" && process.platform !== "darwin";

async function makeTempDir(prefix: string): Promise<string> {
  const realTmp = await fs.realpath(os.tmpdir());
  return fs.mkdtemp(path.join(realTmp, prefix));
}

test(
  "POSIX Root.readDir stats entries via descriptor alias in O(depth) opens without following symlinks",
  { skip: POSIX_ONLY },
  async (t) => {
    const base = await makeTempDir("agentics-readdir-desc-");
    t.after(() => fs.rm(base, { recursive: true, force: true }));

    const smallDir = path.join(base, "s1", "s2", "s3", "s4");
    const largeDir = path.join(base, "l1", "l2", "l3", "l4");
    await fs.mkdir(path.join(smallDir, "sub"), { recursive: true });
    await fs.mkdir(largeDir, { recursive: true });
    await fs.writeFile(path.join(smallDir, "file.txt"), "data");
    await fs.symlink(
      path.join(smallDir, "sub"),
      path.join(smallDir, "link-dir"),
    );
    for (let i = 0; i < 40; i++) {
      await fs.writeFile(
        path.join(largeDir, `entry-${String(i).padStart(2, "0")}.txt`),
        "x",
      );
    }

    const root = await openRoot(base);
    t.after(() => root.close());

    const originalOpen = fs.open.bind(fs);
    let openCalls = 0;
    const openMock = t.mock.method(
      fs,
      "open",
      async (...args: Parameters<typeof fs.open>) => {
        openCalls++;
        return originalOpen(...args);
      },
    );

    try {
      openCalls = 0;
      const smallEntries = await root.readDir("s1/s2/s3/s4");
      const smallOpens = openCalls;
      assert.deepEqual(smallEntries, [
        { name: "file.txt", isDirectory: false },
        { name: "link-dir", isDirectory: false },
        { name: "sub", isDirectory: true },
      ]);

      openCalls = 0;
      const largeEntries = await root.readDir("l1/l2/l3/l4");
      const largeOpens = openCalls;
      assert.equal(largeEntries.length, 40);
      assert.ok(largeEntries.every((entry) => !entry.isDirectory));

      // Both directories have identical depth; per-entry ancestor re-walks would
      // scale fs.open calls with entry count instead of staying constant.
      assert.equal(
        largeOpens,
        smallOpens,
        `expected O(depth) fs.open calls (${smallOpens}), got ${largeOpens} for 40 entries`,
      );

      const limited = await root.readDir("l1/l2/l3/l4", { limit: 5 });
      assert.equal(limited.length, 5);
    } finally {
      openMock.mock.restore();
    }
  },
);

test(
  "negative: POSIX Root.readDir stays descriptor-bound under ABA swap and rejects un-restored swaps",
  { skip: POSIX_ONLY },
  async (t) => {
    const base = await makeTempDir("agentics-readdir-aba-");
    t.after(() => fs.rm(base, { recursive: true, force: true }));

    const realDir = path.join(base, "parent", "target");
    const impostorDir = path.join(base, "impostor");
    const parkedDir = path.join(base, "parked");
    await fs.mkdir(realDir, { recursive: true });
    await fs.mkdir(path.join(impostorDir, "item"), { recursive: true });
    await fs.writeFile(path.join(realDir, "item"), "regular-file");

    const root = await openRoot(base);
    t.after(() => root.close());

    const originalOpendir = fs.opendir.bind(fs);

    await t.test(
      "ABA swap before opendir acquires its handle still enumerates the original directory",
      async (sub) => {
        const emptyDecoy = path.join(base, "empty-decoy");
        await fs.mkdir(emptyDecoy, { recursive: true });
        let swapped = false;
        let restored = false;
        const opendirMock = sub.mock.method(
          fs,
          "opendir",
          async (...args: Parameters<typeof fs.opendir>) => {
            if (!swapped) {
              swapped = true;
              // Replace target path with an empty decoy BEFORE opendir runs.
              await fs.rename(realDir, parkedDir);
              await fs.rename(emptyDecoy, realDir);
            }
            const dir = await originalOpendir(...args);
            const originalRead = dir.read.bind(dir);
            sub.mock.method(dir, "read", async () => {
              const entry = await originalRead();
              if (entry === null && swapped && !restored) {
                restored = true;
                // Restore original directory before post-loop checkSnapshot so
                // logical-path enumeration would silently return [] and pass.
                await fs.rename(realDir, emptyDecoy);
                await fs.rename(parkedDir, realDir);
              }
              return entry;
            });
            return dir;
          },
        );

        try {
          const entries = await root.readDir("parent/target");
          assert.equal(swapped, true);
          assert.equal(restored, true);
          assert.deepEqual(entries, [{ name: "item", isDirectory: false }]);
        } finally {
          opendirMock.mock.restore();
          if (swapped && !restored) {
            await fs.rename(realDir, emptyDecoy).catch(() => {});
            await fs.rename(parkedDir, realDir).catch(() => {});
          }
          await fs.rm(emptyDecoy, { recursive: true, force: true });
        }
      },
    );

    await t.test(
      "ABA swap during enumeration reads original descriptor metadata",
      async (sub) => {
        let swapped = false;
        const opendirMock = sub.mock.method(
          fs,
          "opendir",
          async (...args: Parameters<typeof fs.opendir>) => {
            const dir = await originalOpendir(...args);
            const originalRead = dir.read.bind(dir);
            sub.mock.method(dir, "read", async () => {
              const entry = await originalRead();
              if (entry && !swapped) {
                swapped = true;
                // Replace target path with impostor directory where "item" is a directory.
                await fs.rename(realDir, parkedDir);
                await fs.rename(impostorDir, realDir);
              } else if (entry === null && swapped) {
                // Restore before post-loop snapshot check to prove entry stat itself stayed bound.
                await fs.rename(realDir, impostorDir);
                await fs.rename(parkedDir, realDir);
              }
              return entry;
            });
            return dir;
          },
        );

        try {
          const entries = await root.readDir("parent/target");
          assert.equal(swapped, true);
          assert.deepEqual(entries, [{ name: "item", isDirectory: false }]);
        } finally {
          opendirMock.mock.restore();
        }
      },
    );

    await t.test(
      "un-restored ancestor swap during enumeration is rejected by post-loop checkSnapshot",
      async (sub) => {
        let swapped = false;
        const opendirMock = sub.mock.method(
          fs,
          "opendir",
          async (...args: Parameters<typeof fs.opendir>) => {
            const dir = await originalOpendir(...args);
            const originalRead = dir.read.bind(dir);
            sub.mock.method(dir, "read", async () => {
              const entry = await originalRead();
              if (entry && !swapped) {
                swapped = true;
                await fs.rename(realDir, parkedDir);
                await fs.rename(impostorDir, realDir);
              }
              return entry;
            });
            return dir;
          },
        );

        try {
          await assert.rejects(
            root.readDir("parent/target"),
            (error: unknown) => {
              assert.ok(error instanceof FilesystemError);
              return true;
            },
          );
          assert.equal(swapped, true);
        } finally {
          opendirMock.mock.restore();
          if (swapped) {
            await fs.rename(realDir, impostorDir).catch(() => {});
            await fs.rename(parkedDir, realDir).catch(() => {});
          }
        }
      },
    );
  },
);

test(
  "POSIX Root.readDir handles concurrent entry deletion, alias fallback, mocked fs.lstat, and long paths",
  { skip: POSIX_ONLY },
  async (t) => {
    const base = await makeTempDir("agentics-readdir-edge-");
    t.after(() => fs.rm(base, { recursive: true, force: true }));

    const dir = path.join(base, "dir");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "keep.txt"), "keep");
    await fs.writeFile(path.join(dir, "vanish.txt"), "gone");

    const root = await openRoot(base);
    t.after(() => root.close());

    await t.test(
      "concurrent ENOENT skips deleted entry cleanly",
      async (sub) => {
        const originalOpendir = fs.opendir.bind(fs);
        let unlinked = false;
        const opendirMock = sub.mock.method(
          fs,
          "opendir",
          async (...args: Parameters<typeof fs.opendir>) => {
            const handle = await originalOpendir(...args);
            const originalRead = handle.read.bind(handle);
            sub.mock.method(handle, "read", async () => {
              const entry = await originalRead();
              if (entry?.name === "vanish.txt" && !unlinked) {
                unlinked = true;
                await fs.unlink(path.join(dir, "vanish.txt"));
              }
              return entry;
            });
            return handle;
          },
        );
        try {
          const entries = await root.readDir("dir");
          assert.equal(unlinked, true);
          assert.deepEqual(entries, [{ name: "keep.txt", isDirectory: false }]);
        } finally {
          opendirMock.mock.restore();
        }
      },
    );

    await t.test(
      "alias verification failure falls back cleanly to per-entry fs.lstat",
      async (sub) => {
        const originalStat = fs.stat.bind(fs);
        let rejectedAlias = false;
        const statMock = sub.mock.method(
          fs,
          "stat",
          async (...args: Parameters<typeof fs.stat>) => {
            const target = String(args[0]);
            if (
              target.startsWith("/proc/self/fd/") ||
              target.startsWith("/.vol/")
            ) {
              rejectedAlias = true;
              throw Object.assign(new Error("no alias"), { code: "ENOENT" });
            }
            return originalStat(...args);
          },
        );
        try {
          const entries = await root.readDir("dir");
          assert.equal(rejectedAlias, true);
          assert.deepEqual(entries, [{ name: "keep.txt", isDirectory: false }]);
        } finally {
          statMock.mock.restore();
        }
      },
    );

    await t.test("mocked fs.lstat path stays active", async (sub) => {
      const originalLstat = fs.lstat.bind(fs);
      let sawEntryPath = false;
      const lstatMock = sub.mock.method(
        fs,
        "lstat",
        async (...args: Parameters<typeof fs.lstat>) => {
          if (String(args[0]).endsWith("keep.txt")) sawEntryPath = true;
          return originalLstat(...args);
        },
      );
      try {
        const entries = await root.readDir("dir");
        assert.equal(sawEntryPath, true);
        assert.deepEqual(entries, [{ name: "keep.txt", isDirectory: false }]);
      } finally {
        lstatMock.mock.restore();
      }
    });

    await t.test(
      "deep paths beyond host PATH_MAX enumerate cleanly via descriptor alias",
      async () => {
        const depth = process.platform === "darwin" ? 8 : 22;
        const segment = "d".repeat(200);
        const parts = Array.from({ length: depth }, () => segment);
        const handles: FileHandle[] = [];
        let cur = await fs.open(base, constants.O_RDONLY);
        handles.push(cur);
        try {
          for (const part of parts) {
            const alias = await posixDescriptorAlias(cur);
            await fs.mkdir(alias + "/" + part);
            cur = await fs.open(alias + "/" + part, constants.O_RDONLY);
            handles.push(cur);
          }
          const leafAlias = await posixDescriptorAlias(cur);
          await fs.writeFile(leafAlias + "/deep-file.txt", "ok");
          await fs.mkdir(leafAlias + "/deep-sub");

          const rel = parts.join("/");
          const entries = await root.readDir(rel);
          assert.deepEqual(entries, [
            { name: "deep-file.txt", isDirectory: false },
            { name: "deep-sub", isDirectory: true },
          ]);
        } finally {
          try {
            if (handles.length === parts.length + 1) {
              const leafAlias = await posixDescriptorAlias(
                handles[handles.length - 1]!,
              );
              await fs.unlink(leafAlias + "/deep-file.txt").catch(() => {});
              await fs.rmdir(leafAlias + "/deep-sub").catch(() => {});
            }
            for (let i = handles.length - 1; i >= 1; i--) {
              const parentAlias = await posixDescriptorAlias(handles[i - 1]!);
              await handles[i]!.close().catch(() => {});
              await fs.rmdir(parentAlias + "/" + parts[i - 1]!).catch(() => {});
            }
          } finally {
            await handles[0]?.close().catch(() => {});
          }
        }
      },
    );

    await t.test(
      "non-UTF-8 raw entry bytes enumerate cleanly on Linux",
      { skip: process.platform !== "linux" },
      async () => {
        const rawDir = path.join(base, "raw");
        await fs.mkdir(rawDir, { recursive: true });
        const rawBytes = Buffer.from([0x62, 0x61, 0x64, 0x2d, 0xff, 0xfe]);
        await fs.writeFile(
          Buffer.concat([Buffer.from(rawDir + "/"), rawBytes]),
          "raw",
        );
        const entries = await root.readDir("raw");
        assert.deepEqual(entries, [
          { name: decodeByteString(rawBytes), isDirectory: false },
        ]);
      },
    );
  },
);
