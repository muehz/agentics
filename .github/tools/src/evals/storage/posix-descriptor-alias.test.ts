import assert from "node:assert/strict";
import { constants } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { posixDescriptorAlias } from "./posix-root.ts";
import { readFileBounded } from "./read.ts";
import { openRoot } from "./root.ts";

const skip =
  process.platform === "win32"
    ? "POSIX descriptor aliases do not exist on Windows"
    : false;
const unavailable =
  /^rooted path capability unavailable: descriptor alias verification failed$/;

async function openDirectory(directory: string): Promise<FileHandle> {
  return fs.open(
    directory,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
}

async function withDirectory(
  body: (directory: string, base: string) => Promise<void>,
): Promise<void> {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "agentics-fd-alias-"));
  try {
    const directory = path.join(base, "root");
    await fs.mkdir(directory);
    await body(directory, base);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
}

test(
  "a descriptor alias names the open directory and serves the child operations its callers perform",
  { skip },
  async () => {
    await withDirectory(async (directory) => {
      const handle = await openDirectory(directory);
      try {
        const alias = await posixDescriptorAlias(handle);
        const opened = await handle.stat({ bigint: true });
        const resolved = await fs.stat(alias, { bigint: true });
        assert.equal(resolved.dev, opened.dev);
        assert.equal(resolved.ino, opened.ino);

        const created = await fs.open(
          alias + "/leaf",
          constants.O_CREAT |
            constants.O_EXCL |
            constants.O_RDWR |
            constants.O_NOFOLLOW,
          0o600,
        );
        await created.write("leaf bytes");
        await created.close();
        await fs.mkdir(alias + "/sub");
        await fs.symlink("leaf", alias + "/link");

        assert.equal(
          await fs.readFile(path.join(directory, "leaf"), "utf8"),
          "leaf bytes",
        );
        assert.ok((await fs.lstat(path.join(directory, "sub"))).isDirectory());
        assert.ok((await fs.lstat(alias + "/link")).isSymbolicLink());
        assert.equal(await fs.readlink(alias + "/link"), "leaf");
        await assert.rejects(
          fs.open(alias + "/link", constants.O_RDONLY | constants.O_NOFOLLOW),
          { code: "ELOOP" },
        );
        assert.deepEqual((await fs.readdir(alias)).sort(), [
          "leaf",
          "link",
          "sub",
        ]);
        const listing = await fs.opendir(alias, { encoding: "latin1" });
        const names: string[] = [];
        for await (const entry of listing) names.push(entry.name);
        assert.deepEqual(names.sort(), ["leaf", "link", "sub"]);

        await fs.rename(alias + "/leaf", alias + "/renamed");
        await fs.unlink(alias + "/renamed");
        await fs.unlink(alias + "/link");
        await fs.rmdir(alias + "/sub");
        assert.deepEqual(await fs.readdir(directory), []);
      } finally {
        await handle.close();
      }
    });
  },
);

test(
  "a descriptor alias stays bound to the opened directory after its path is swapped",
  { skip },
  async () => {
    await withDirectory(async (directory, base) => {
      await fs.writeFile(path.join(directory, "child"), "original");
      const handle = await openDirectory(directory);
      try {
        await fs.rename(directory, path.join(base, "moved"));
        await fs.mkdir(directory);
        await fs.writeFile(path.join(directory, "child"), "impostor");

        const alias = await posixDescriptorAlias(handle);
        assert.equal(await fs.readFile(alias + "/child", "utf8"), "original");
        await fs.writeFile(alias + "/written", "through the alias");
        assert.equal(
          await fs.readFile(path.join(base, "moved", "written"), "utf8"),
          "through the alias",
        );
        await assert.rejects(
          fs.lstat(path.join(directory, "written")),
          { code: "ENOENT" },
          "the impostor at the old path must not receive the write",
        );
      } finally {
        await handle.close();
      }
    });
  },
);

test(
  "a descriptor alias is refused for a closed handle or a mismatched identity",
  { skip },
  async () => {
    await withDirectory(async (directory) => {
      const handle = await openDirectory(directory);
      try {
        await assert.rejects(
          posixDescriptorAlias({
            fd: handle.fd,
            stat: (async () => {
              const info = await handle.stat({ bigint: true });
              return { ...info, ino: info.ino + (1n << 40n) };
            }) as FileHandle["stat"],
          }),
          { message: unavailable },
        );
      } finally {
        await handle.close();
      }
      await assert.rejects(posixDescriptorAlias(handle), {
        message: unavailable,
      });
    });
  },
);

test(
  "Root operations beyond the host path limit go through the verified descriptor alias",
  { skip },
  async () => {
    const limit = process.platform === "darwin" ? 1024 : 4096;
    const component = "d".repeat(200);
    const base = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "agentics-fd-alias-deep-")),
    );
    const cwd = process.cwd();
    const parts: string[] = [];
    try {
      // Relative steps keep each syscall below the path limit while the absolute spelling exceeds it.
      process.chdir(base);
      while (Buffer.byteLength(path.join(base, ...parts)) <= limit + 256) {
        await fs.mkdir(component);
        process.chdir(component);
        parts.push(component);
      }
      await fs.writeFile("leaf", "deep bytes");
    } finally {
      process.chdir(cwd);
    }
    const deep = parts.join("/");
    assert.ok(Buffer.byteLength(path.join(base, deep, "leaf")) > limit);
    const root = await openRoot(base);
    try {
      assert.equal((await root.stat(deep + "/leaf")).isFile(), true);
      assert.equal(
        (await readFileBounded(root, deep + "/leaf", 1024)).toString(),
        "deep bytes",
      );
      assert.deepEqual(await root.readDir(deep), [
        { name: "leaf", isDirectory: false },
      ]);
    } finally {
      await root.close();
      try {
        // Descend and remove bottom-up by relative steps; absolute removal would exceed the path limit.
        process.chdir(base);
        for (const part of parts) process.chdir(part);
        await fs.rm("leaf", { force: true });
        for (let depth = parts.length; depth > 0; depth--) {
          process.chdir("..");
          await fs.rmdir(component);
        }
      } finally {
        process.chdir(cwd);
        await fs.rm(base, { recursive: true, force: true });
      }
    }
  },
);
