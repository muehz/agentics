import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { expectedJson } from "../testing/binary-expectations.ts";
import { inputTree } from "../encoding/vectors/fixture-inputs.ts";
import { fixtureTempDir as tmpdir } from "../platform/testing/fs-fixtures.ts";
import path from "node:path";
import { test } from "node:test";
import { openRoot } from "./root.ts";
import { publishFile } from "./publication.ts";

test(
  "negative: POSIX Root and replacement publication preserve Go component error precedence",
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
    const expected = await expectedJson<
      Record<string, { Error: string; Candidate: string }>
    >({
      id: "storage/posix-root-precedence",
      base,
      args: [rootDir],
      input: {
        openAndCandidate: ["missing/a\0b", "file/a\0b", "../a\0b", "dest/a\0b"],
        destinations: ["dest/", "link/", "missing/", "outside/"],
        outsideTarget: "/tmp",
      },
      trees: { root: inputTree(rootDir) },
      controls: { umask: 0o022 },
      paths: { text: ["*.Error"] },
    });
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
    for (const name of ["missing/a\0b", "file/a\0b", "../a\0b", "dest/a\0b"]) {
      await t.test(`open ${JSON.stringify(name)}`, async () => {
        await initRoot();
        const root = await openRoot(rootDir);
        try {
          assert.equal(
            await errorOf(() => root.open(name)),
            expected[`open:${name}`]!.Error,
          );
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
          expected[`candidate:${name}`]!.Error,
        );
        assert.equal(
          await fs.readFile(path.join(rootDir, "file"), "utf8"),
          "old",
        );
      });
    }
    for (const name of ["dest/", "link/", "missing/", "outside/"]) {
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
          expected[`destination:${name}`]!.Candidate,
          "candidate retained with complete bytes",
        );
        assert.equal(error, expected[`destination:${name}`]!.Error);
        assert.equal(
          await fs.readFile(path.join(rootDir, "file"), "utf8"),
          "old",
        );
      });
    }
  },
);
