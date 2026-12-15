import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { fixtureTempDir as tmpdir } from "../platform/testing/fs-fixtures.ts";
import path from "node:path";
import { test } from "node:test";
import { openRoot } from "./root.ts";
import { publishFile } from "./publication.ts";

test(
  "negative: POSIX Root and replacement publication preserve component error precedence",
  {
    timeout: 120_000,
    skip:
      process.platform !== "linux"
        ? "qualified Linux descriptor semantics"
        : false,
  },
  async (t) => {
    const base = await fs.mkdtemp(
      path.join(tmpdir(), "agentics-root-precedence-"),
    );
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    const rootDir = path.join(base, "root");
    const openAndCandidateErrors: Record<string, string> = {
      "missing/a\0b": "openat missing/a\0b: no such file or directory",
      "file/a\0b": "openat file/a\0b: not a directory",
      "../a\0b": "openat ../a\0b: path escapes from parent",
      "dest/a\0b": "openat dest/a\0b: invalid argument",
    };
    const destinationErrors: Record<string, string> = {
      "dest/": `publish dest/: complete candidate retained at ${rootDir}/.candidate: renameat .candidate dest/: not a directory`,
      "link/": `publish link/: complete candidate retained at ${rootDir}/.candidate: renameat .candidate link/: not a directory`,
      "missing/": `publish missing/: complete candidate retained at ${rootDir}/.candidate: renameat .candidate missing/: not a directory`,
      "outside/": `publish outside/: complete candidate retained at ${rootDir}/.candidate: renameat .candidate outside/: path escapes from parent`,
    };
    async function initRoot() {
      await fs.rm(rootDir, { recursive: true, force: true });
      await fs.mkdir(rootDir);
      await fs.writeFile(path.join(rootDir, "file"), "old");
      await fs.mkdir(path.join(rootDir, "dest"));
      await fs.symlink("dest", path.join(rootDir, "link"));
      await fs.symlink("/tmp", path.join(rootDir, "outside"));
    }
    async function errorOf(action: () => Promise<unknown>) {
      try {
        await action();
        return "";
      } catch (error) {
        return (error as Error).message;
      }
    }
    for (const [name, expectedError] of Object.entries(
      openAndCandidateErrors,
    )) {
      await t.test(`open ${JSON.stringify(name)}`, async () => {
        await initRoot();
        const root = await openRoot(rootDir);
        try {
          assert.equal(await errorOf(() => root.open(name)), expectedError);
        } finally {
          await root.close();
        }
      });
      await t.test(`candidate ${JSON.stringify(name)}`, async () => {
        await initRoot();
        assert.equal(
          await errorOf(() =>
            publishFile(rootDir, "final", Buffer.from("new"), 0o600, {
              candidate: () => name,
            }),
          ),
          expectedError,
        );
        assert.equal(
          await fs.readFile(path.join(rootDir, "file"), "utf8"),
          "old",
        );
      });
    }
    for (const [name, expectedError] of Object.entries(destinationErrors)) {
      await t.test(`destination ${name}`, async () => {
        await initRoot();
        const error = await errorOf(() =>
          publishFile(rootDir, name, Buffer.from("new"), 0o600, {
            candidate: () => ".candidate",
          }),
        );
        const candidate = await fs
          .readFile(path.join(rootDir, ".candidate"), "utf8")
          .catch((e: NodeJS.ErrnoException) => {
            if (e.code === "ENOENT") return "";
            throw e;
          });
        assert.equal(
          candidate,
          "new",
          "candidate retained with complete bytes",
        );
        assert.equal(error, expectedError);
        assert.equal(
          await fs.readFile(path.join(rootDir, "file"), "utf8"),
          "old",
        );
      });
    }
  },
);
