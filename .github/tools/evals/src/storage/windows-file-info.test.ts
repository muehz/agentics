import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import { strict as assert } from "node:assert";
import { test } from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import { fixtureTempDir as tmpdir } from "../platform/testing/fs-fixtures.ts";
import { expectedJson } from "../testing/binary-expectations.ts";
import { inputTree } from "../encoding/vectors/fixture-inputs.ts";
import {
  queryWindowsReadDir,
  WindowsReadDirError,
} from "./windows-read-dir.ts";
import {
  queryWindowsRootPaths,
  createWindowsRootPathCleaner,
  WindowsRootPathError,
} from "./windows-root-path.ts";
import {
  windowsRename,
  windowsLink,
  WindowsPublicationError,
} from "./windows-publication.ts";
import {
  queryWindowsFileInfo,
  WindowsFileInfoCapabilityError,
  WindowsFileInfoError,
} from "./windows-file-info.ts";

test(
  "negative: native boundary NUL refusals match Go before touching the truncated paths",
  { skip: process.platform !== "win32" },
  async (t) => {
    const base = await fs.mkdtemp(path.join(tmpdir(), "agentics-native-nul-"));
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    await fs.writeFile(path.join(base, "source"), "SOURCE-SENTINEL");
    await fs.writeFile(path.join(base, "destination"), "DESTINATION-SENTINEL");
    const oracle = await expectedJson<{
      Rows: { Name: string; Detail: string; Code: number }[];
    }>({
      id: "storage/windows-file-info-nul",
      base,
      input: {
        suffix: "\0suffix",
        operations: [
          "metadata",
          "directory",
          "fullpath",
          "rename-source",
          "rename-destination",
          "link-source",
          "link-destination",
        ],
      },
      trees: inputTree(base),
    });
    const source = path.join(base, "source"),
      destination = path.join(base, "destination"),
      badSource = source + "\0suffix",
      badDestination = destination + "\0suffix";
    const actions: Record<string, () => unknown> = {
      metadata: () => queryWindowsFileInfo([badSource]),
      directory: () => queryWindowsReadDir(base + "\0suffix"),
      fullpath: () => createWindowsRootPathCleaner()(badSource),
      "rename-source": () => windowsRename(badSource, destination),
      "rename-destination": () => windowsRename(source, badDestination),
      "link-source": () => windowsLink(badSource, destination),
      "link-destination": () => windowsLink(source, badDestination),
    };
    for (const row of oracle.Rows) {
      assert.equal(row.Code, 536870951);
      assert.equal(row.Detail, "invalid argument");
      assert.throws(actions[row.Name]!, (error) => {
        assert.ok(
          error instanceof WindowsFileInfoError ||
            error instanceof WindowsReadDirError ||
            error instanceof WindowsRootPathError ||
            error instanceof WindowsPublicationError,
        );
        assert.equal(error.nativeCode, row.Code);
        assert.equal(error.message, row.Detail);
        return true;
      });
    }
    assert.throws(
      () => queryWindowsFileInfo([path.join(base, "missing"), badSource]),
      (error) =>
        error instanceof WindowsFileInfoError && error.nativeCode === 2,
    );
    assert.throws(
      () => queryWindowsFileInfo([badSource, path.join(base, "missing")]),
      (error) =>
        error instanceof WindowsFileInfoError && error.nativeCode === 536870951,
    );
    const cleaned = queryWindowsRootPaths([
      { name: "ordinary", prefix: [], suffix: [] },
      { name: "bad\0name", prefix: [], suffix: [] },
      { name: "?\0name", prefix: [], suffix: [] },
    ]);
    assert.deepEqual(
      cleaned.map((result) => result.errorCode),
      [0, 536870951, 123],
    );
    assert.equal(await fs.readFile(source, "utf8"), "SOURCE-SENTINEL");
    assert.equal(
      await fs.readFile(destination, "utf8"),
      "DESTINATION-SENTINEL",
    );
    assert.deepEqual((await fs.readdir(base)).sort(), [
      "destination",
      "source",
    ]);
  },
);
test(
  "native Windows file-info distinguishes actual junction, symlink, file and directory",
  { skip: process.platform !== "win32" },
  async (t) => {
    const base = await fs.mkdtemp(path.join(tmpdir(), "agentics-file-info-"));
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    await fs.mkdir(path.join(base, "dir"));
    await fs.writeFile(path.join(base, "file"), "ok");
    await fs.symlink(
      path.join(base, "dir"),
      path.join(base, "junction"),
      "junction",
    );
    try {
      await fs.symlink("file", path.join(base, "link"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EPERM") {
        t.skip(
          "creating symlinks needs developer mode or elevation on Windows",
        );
        return;
      }
      throw error;
    }
    const values = queryWindowsFileInfo(
      ["junction", "link", "file", "dir"].map((name) => path.join(base, name)),
    );
    assert.equal(values[0]!.tag, 0xa0000003);
    assert.equal(values[1]!.tag, 0xa000000c);
    assert.equal(values[2]!.tag, 0);
    assert.equal(values[3]!.attributes & 0x10, 0x10);
  },
);

test("negative: invalid SystemRoot throws WindowsFileInfoCapabilityError", () => {
  assert.deepEqual(queryWindowsFileInfo([]), []);
  assert.throws(
    () => queryWindowsFileInfo(["C:\\x"], { systemRoot: "relative" }),
    WindowsFileInfoCapabilityError,
  );
  assert.throws(
    () => queryWindowsFileInfo(["C:\\x"], { systemRoot: "" }),
    WindowsFileInfoCapabilityError,
  );
});
