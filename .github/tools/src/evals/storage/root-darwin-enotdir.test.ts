import assert from "node:assert/strict";
import fs, { type FileHandle } from "node:fs/promises";
import type { Dir } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { FilesystemError, isNotExist } from "../platform/fs-error.ts";
import { walkConfigurationInput } from "../packet/controlled-input.ts";
import { openRoot } from "./root.ts";

// This selects error policy, not native Darwin qualification. When the emulated
// policy differs from the host platform, descriptor-alias verification falls back
// to the logical path; on the matching native platform, directory enumeration uses
// the verified descriptor alias.
for (const policy of ["darwin", "linux"] as const) {
  test(`Root regular-file enumeration and controlled walk under ${policy} policy emulation`, async (t) => {
    const hostPlatform = process.platform;
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    const base = await fs.mkdtemp(
      path.join(os.tmpdir(), "agentics-darwin-enotdir-"),
    );
    // Root operates on the resolved directory but reports the caller's spelling.
    // They differ where the temporary directory has a linked ancestor, as
    // /var -> /private/var on macOS.
    const resolved = await fs.realpath(base);
    await fs.mkdir(path.join(base, "a", "b"), { recursive: true });
    await fs.writeFile(path.join(base, "a", "b", "file"), "unchanged sentinel");
    const handles = new Set<FileHandle>();
    const directories = new Set<Dir>();
    const originalOpen = fs.open.bind(fs);
    const originalOpendir = fs.opendir.bind(fs);
    const nativeFailures: unknown[] = [];
    const enumerationPaths: string[] = [];
    t.mock.method(fs, "open", async (...args: Parameters<typeof fs.open>) => {
      const handle = await originalOpen(...args);
      handles.add(handle);
      const close = handle.close.bind(handle);
      t.mock.method(handle, "close", async () => {
        await close();
        handles.delete(handle);
      });
      return handle;
    });
    t.mock.method(
      fs,
      "opendir",
      async (...args: Parameters<typeof fs.opendir>) => {
        enumerationPaths.push(String(args[0]));
        try {
          const directory = await originalOpendir(...args);
          directories.add(directory);
          const close = directory.close.bind(directory);
          t.mock.method(directory, "close", async () => {
            await close();
            directories.delete(directory);
          });
          return directory;
        } catch (cause) {
          nativeFailures.push(cause);
          throw cause;
        }
      },
    );
    let root: Awaited<ReturnType<typeof openRoot>> | undefined;
    try {
      Object.defineProperty(process, "platform", {
        ...platform,
        value: policy,
      });
      root = await openRoot(base);
      const borrowed = root;
      const openedName = base + path.sep + "a/b/file";
      const expectedOp = policy === "darwin" ? "fdopendir" : "readdirent";
      for (const scenario of ["direct", "controlled"] as const) {
        await t.test(scenario, async () => {
          enumerationPaths.length = 0;
          const failuresBefore = nativeFailures.length;
          let failure: FilesystemError | undefined;
          try {
            await assert.rejects(
              scenario === "direct"
                ? borrowed.readDir("a/b/file")
                : walkConfigurationInput(borrowed, "a/b/file/child", null),
              (error: unknown) => {
                assert.ok(error instanceof FilesystemError);
                assert.equal(error.path, openedName);
                assert.equal(error.kind, "other");
                assert.equal(error.detail, "not a directory");
                assert.equal(isNotExist(error), false);
                assert.equal(
                  (error.cause as NodeJS.ErrnoException).code,
                  "ENOTDIR",
                );
                assert.equal(error.cause, nativeFailures.at(-1));
                failure = error;
                return true;
              },
            );
          } finally {
            assert.equal(nativeFailures.length, failuresBefore + 1);
            const expectedLogical =
              scenario === "direct"
                ? [path.join(resolved, "a", "b", "file")]
                : [
                    resolved,
                    path.join(resolved, "a"),
                    path.join(resolved, "a", "b"),
                    path.join(resolved, "a", "b", "file"),
                  ];
            if (policy !== hostPlatform) {
              assert.deepEqual(enumerationPaths, expectedLogical);
            } else {
              assert.equal(enumerationPaths.length, expectedLogical.length);
              for (let i = 0; i < enumerationPaths.length; i++) {
                const isRegularFileTail = i === enumerationPaths.length - 1;
                if (hostPlatform === "linux") {
                  assert.match(enumerationPaths[i]!, /^\/proc\/self\/fd\/\d+$/);
                } else if (hostPlatform === "darwin" && !isRegularFileTail) {
                  assert.match(enumerationPaths[i]!, /^\/\.vol\/\d+\/\d+$/);
                } else {
                  assert.equal(enumerationPaths[i], expectedLogical[i]);
                }
              }
            }
            assert.equal(
              handles.size,
              1,
              "only the borrowed root remains open",
            );
            assert.equal(
              directories.size,
              0,
              "failed walk closes every enumeration",
            );
            assert.deepEqual(await borrowed.readDir("a/b"), [
              { name: "file", isDirectory: false },
            ]);
            assert.equal(
              await walkConfigurationInput(borrowed, "a/b/file", null),
              "a/b/file",
            );
            assert.equal(
              handles.size,
              1,
              "successful reuse releases temporary descriptors",
            );
            assert.equal(
              directories.size,
              0,
              "successful reuse closes enumerations",
            );
          }
          assert.ok(failure);
          assert.equal(
            failure.message,
            `${expectedOp} ${openedName}: not a directory`,
          );
          assert.equal(failure.op, expectedOp);
        });
      }
      await t.test("lookup ENOTDIR remains openat", async () => {
        await assert.rejects(
          borrowed.readDir("a/b/file/child"),
          (error: unknown) => {
            assert.ok(error instanceof FilesystemError);
            assert.equal(error.op, "openat");
            assert.equal(error.path, "a/b/file/child");
            assert.equal(
              error.message,
              "openat a/b/file/child: not a directory",
            );
            assert.equal(error.kind, "other");
            assert.equal(isNotExist(error), false);
            assert.equal(
              (error.cause as NodeJS.ErrnoException).code,
              "ENOTDIR",
            );
            return true;
          },
        );
        assert.equal(handles.size, 1);
        assert.equal(directories.size, 0);
      });
      await t.test("entry metadata ENOTDIR remains fstatat", async () => {
        const cause = nativeFailures.at(-1);
        assert.ok(cause instanceof Error);
        const originalLstat = fs.lstat.bind(fs);
        const injected = t.mock.method(
          fs,
          "lstat",
          async (...args: Parameters<typeof fs.lstat>) => {
            if (String(args[0]) === path.join(resolved, "a", "b", "file"))
              throw cause;
            return originalLstat(...args);
          },
        );
        try {
          await assert.rejects(borrowed.readDir("a/b"), (error: unknown) => {
            assert.ok(error instanceof FilesystemError);
            assert.equal(error.op, "fstatat");
            assert.equal(error.path, base + path.sep + "a/b/file");
            assert.equal(
              error.message,
              `fstatat ${base}${path.sep}a/b/file: not a directory`,
            );
            assert.equal(error.kind, "other");
            assert.equal(error.cause, cause);
            assert.equal(isNotExist(error), false);
            return true;
          });
        } finally {
          injected.mock.restore();
        }
        assert.equal(handles.size, 1);
        assert.equal(directories.size, 0);
        assert.deepEqual(await borrowed.readDir("a/b"), [
          { name: "file", isDirectory: false },
        ]);
      });
    } finally {
      await root?.close();
      Object.defineProperty(process, "platform", platform);
      t.mock.restoreAll();
      try {
        assert.equal(handles.size, 0, "all owned descriptors closed");
        assert.equal(directories.size, 0, "all owned enumerations closed");
        assert.equal(
          await fs.readFile(path.join(base, "a", "b", "file"), "utf8"),
          "unchanged sentinel",
        );
      } finally {
        await fs.rm(base, { recursive: true, force: true });
      }
      await assert.rejects(fs.stat(base), { code: "ENOENT" });
    }
  });
}
