import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { snapshotLimits } from "./snapshot-contract.ts";
import { snapshotLinux } from "./snapshot-linux.ts";

for (const replacement of ["file", "directory"] as const) {
  test(
    `Linux retains the ${replacement} handle across pathname replacement`,
    { skip: process.platform !== "linux" },
    (t) => {
      const root = fs.mkdtempSync(join(tmpdir(), "snapshot-pinned-"));
      const outside = fs.mkdtempSync(join(tmpdir(), "snapshot-outside-"));
      const target = join(root, replacement);
      if (replacement === "directory") fs.mkdirSync(target);
      const file = replacement === "directory" ? join(target, "data") : target;
      fs.writeFileSync(file, "original");
      fs.writeFileSync(join(outside, "data"), "must not read");
      const original = fs.openSync;
      let changed = false;
      t.after(() => {
        t.mock.restoreAll();
        syncBuiltinESMExports();
        fs.rmSync(root, { recursive: true, force: true });
        fs.rmSync(outside, { recursive: true, force: true });
      });
      t.mock.method(
        fs,
        "openSync",
        (path: fs.PathLike, flags: number, ...args: unknown[]) => {
          const fd = Reflect.apply(original, fs, [
            path,
            flags,
            ...args,
          ]) as number;
          if (
            !changed &&
            String(path).startsWith("/proc/self/fd/") &&
            String(path).endsWith(`/${replacement}`)
          ) {
            changed = true;
            fs.renameSync(target, join(root, "old"));
            fs.symlinkSync(
              replacement === "directory" ? outside : join(outside, "data"),
              target,
            );
          }
          return fd;
        },
      );
      syncBuiltinESMExports();
      const files = snapshotLinux(root, []);
      assert.equal(changed, true, "replacement was not exercised");
      assert.equal(
        files
          .get(replacement === "directory" ? "directory/data" : "file")
          ?.bytes.toString(),
        "original",
      );
      assert.equal(
        [...files.values()].some(
          (value) => value.bytes.toString() === "must not read",
        ),
        false,
      );
    },
  );
}

test(
  "Linux classifies FIFOs without acquiring a data handle",
  { skip: process.platform !== "linux", timeout: 5000 },
  (t) => {
    const root = fs.mkdtempSync(join(tmpdir(), "snapshot-fifo-"));
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
      fs.rmSync(root, { recursive: true, force: true });
    });
    const made = spawnSync("mkfifo", [join(root, "fifo")], {
      encoding: "utf8",
      timeout: 1000,
    });
    assert.equal(made.status, 0, made.stderr);
    const original = fs.openSync;
    t.mock.method(
      fs,
      "openSync",
      (path: fs.PathLike, flags: number, ...args: unknown[]) => {
        const fd = Reflect.apply(original, fs, [
          path,
          flags,
          ...args,
        ]) as number;
        if (String(path).endsWith("/fifo")) {
          assert.notEqual(flags & 0x200000, 0, "FIFO was opened for data");
          assert.equal(fs.fstatSync(fd).isFIFO(), true);
        }
        return fd;
      },
    );
    syncBuiltinESMExports();
    assert.equal(snapshotLinux(root, []).size, 0);
  },
);

// Small injected ceilings exercise the production traversal without huge fixtures.
test(
  "Linux applies structured limits and the caller deadline",
  { skip: process.platform !== "linux" },
  (t) => {
    const root = fs.mkdtempSync(join(tmpdir(), "snapshot-limits-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.mkdirSync(join(root, "nested"));
    fs.writeFileSync(join(root, "nested", "file"), "abc");
    assert.equal(
      snapshotLinux(root, []).get("nested/file")?.bytes.toString(),
      "abc",
    );
    for (const [limits, reason] of [
      [{ ...snapshotLimits, depth: 0 }, /depth limit/],
      [{ ...snapshotLimits, entries: 1 }, /entry limit/],
      [{ ...snapshotLimits, fileBytes: 2 }, /file limit/],
      [{ ...snapshotLimits, totalBytes: 2 }, /byte limit/],
    ] as const)
      assert.throws(() => snapshotLinux(root, [], limits), reason);
    assert.throws(
      () => snapshotLinux(root, [], snapshotLimits, Date.now() - 1),
      /deadline exceeded/,
    );
  },
);
