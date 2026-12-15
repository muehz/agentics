import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import assert from "node:assert/strict";
import fs from "node:fs";
import { fixtureTempDir as tmpdir } from "./testing/fs-fixtures.ts";
import { join } from "node:path";
import {
  createFixtureTree,
  windowsDriveEnvironment,
  withWindowsDriveEnvironment,
} from "./testing/fs-fixtures.ts";
import { test } from "node:test";
import { isNotExist } from "./fs-error.ts";
import { windowsIsAbs } from "./windows-path.ts";
import {
  windowsLstat,
  windowsStat,
  windowsPathUnits,
  windowsVolumeLength,
  WindowsLstatCapabilityError,
  WindowsLstatError,
} from "./windows-lstat.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";

test("native Windows path classification counts Go volume bytes and marks absolute paths", () => {
  for (const [input, length, absolute] of [
    ["C:\\x", 2, true],
    ["1:\\x", 2, true],
    ["C:x", 2, false],
    ["C:", 2, false],
    ["é:\\x", 0, false],
    ["é:x", 0, false],
    ["é:", 0, false],
    ["日:", 0, false],
    ["日:\\a\\b", 0, false],
    ["é:\\..\\x", 0, false],
    ["é:/x/../y", 0, false],
    ["ab:c", 0, false],
    ["\ud800\\x", 0, false],
    ["\udc80:x", 2, false],
    ["\\??x", 0, false],
    ["\\\\server\\share\\x", 14, true],
    ["\\\\日本\\share\\x", 14, true],
    ["\\\\?\\C:\\x", 6, true],
    ["\\\\?\\UNC\\s\\sh\\x", 12, true],
    ["\\\\.\\x", 5, true],
    ["\\??\\C:", 6, false],
    ["\\??\\\udcc2\udca0\\x", 6, true],
    ["\\??", 3, false],
    ["\\\\?", 3, true],
    ["\\\\.\\..\\x", 0, false],
    ["//./x", 5, true],
    ["\\\\?\\unc\\s\\sh", 12, true],
    ["\\", 0, false],
  ] as const) {
    assert.equal(windowsVolumeLength(input), length, JSON.stringify(input));
    assert.equal(
      windowsIsAbs(decodeByteString(encodeByteString(input))),
      absolute,
      JSON.stringify(input),
    );
  }
});

test("negative: native path units preserve Go WTF8 and invalid byte distinctions", () => {
  const raw = decodeByteString(
    Buffer.from([
      0x61, 0xed, 0xa0, 0x80, 0xff, 0xc0, 0, 0xf0, 0x9f, 0x98, 0x80,
    ]),
  );
  assert.deepEqual(
    windowsPathUnits(raw),
    [97, 0xd800, 0xfffd, 0xfffd, 0, 0xd83d, 0xde00],
  );
});

test("negative: invalid SystemRoot throws WindowsLstatCapabilityError", () => {
  assert.throws(
    () => windowsLstat("C:\\x", { systemRoot: "relative" }),
    WindowsLstatCapabilityError,
  );
  assert.throws(
    () => windowsStat("C:\\x", { systemRoot: "" }),
    WindowsLstatCapabilityError,
  );
});

test(
  "negative: native Stat and Lstat handle devices, aliases and lossless paths",
  { skip: process.platform !== "win32" },
  async (t) => {
    const temporary = fs.mkdtempSync(join(tmpdir(), "agentics-stat-"));
    t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
    const cwd = join(temporary, "cwd-😀");
    fs.mkdirSync(cwd);
    fs.mkdirSync(join(cwd, "directory"));
    fs.writeFileSync(join(cwd, "file"), "sentinel");
    fs.symlinkSync(join(cwd, "directory"), join(cwd, "junction"), "junction");
    type Outcome =
      | { directory: boolean; symlink: boolean }
      | { error: string; code: number };
    const wtf8Name = decodeByteString(Buffer.from([0x77, 0xed, 0xa0, 0x80]));
    const longName = "long/" + "a".repeat(140) + "/" + "b".repeat(140);
    const cases: { name: string; stat: Outcome; lstat: Outcome }[] = [
      {
        name: "NUL",
        stat: { directory: false, symlink: false },
        lstat: { directory: false, symlink: false },
      },
      {
        name: "file",
        stat: { directory: false, symlink: false },
        lstat: { directory: false, symlink: false },
      },
      {
        name: "directory",
        stat: { directory: true, symlink: false },
        lstat: { directory: true, symlink: false },
      },
      {
        name: "junction",
        stat: { directory: true, symlink: false },
        lstat: { directory: false, symlink: false },
      },
      {
        name: "junction/",
        stat: { directory: true, symlink: false },
        lstat: { directory: true, symlink: false },
      },
      {
        name: "missing",
        stat: {
          error:
            "GetFileAttributesEx missing: The system cannot find the file specified.",
          code: 2,
        },
        lstat: {
          error:
            "GetFileAttributesEx missing: The system cannot find the file specified.",
          code: 2,
        },
      },
      {
        name: "bad\0name",
        stat: { error: "Stat bad\0name: invalid argument", code: 536870951 },
        lstat: { error: "Lstat bad\0name: invalid argument", code: 536870951 },
      },
      {
        name: "",
        stat: {
          error: "Stat : The system cannot find the path specified.",
          code: 3,
        },
        lstat: {
          error: "Lstat : The system cannot find the path specified.",
          code: 3,
        },
      },
      {
        name: "./directory/",
        stat: { directory: true, symlink: false },
        lstat: { directory: true, symlink: false },
      },
      {
        name: "é-😀",
        stat: { directory: true, symlink: false },
        lstat: { directory: true, symlink: false },
      },
      {
        name: wtf8Name,
        stat: { directory: true, symlink: false },
        lstat: { directory: true, symlink: false },
      },
      {
        name: longName,
        stat: { directory: true, symlink: false },
        lstat: { directory: true, symlink: false },
      },
    ];
    try {
      fs.symlinkSync("directory", join(cwd, "dir-link"), "dir");
      fs.symlinkSync("file", join(cwd, "file-link"), "file");
      fs.symlinkSync("absent", join(cwd, "dangling"), "dir");
      cases.push(
        {
          name: "dir-link",
          stat: { directory: true, symlink: false },
          lstat: { directory: false, symlink: true },
        },
        {
          name: "dir-link/",
          stat: { directory: true, symlink: false },
          lstat: { directory: true, symlink: false },
        },
        {
          name: "file-link",
          stat: { directory: false, symlink: false },
          lstat: { directory: false, symlink: true },
        },
        {
          name: "file-link/",
          stat: {
            error: "CreateFile file-link/: The directory name is invalid.",
            code: 267,
          },
          lstat: {
            error: "CreateFile file-link/: The directory name is invalid.",
            code: 267,
          },
        },
        {
          name: "dangling",
          stat: {
            error:
              "CreateFile dangling: The system cannot find the file specified.",
            code: 2,
          },
          lstat: { directory: false, symlink: true },
        },
        {
          name: "dangling/",
          stat: {
            error:
              "CreateFile dangling/: The system cannot find the file specified.",
            code: 2,
          },
          lstat: {
            error:
              "CreateFile dangling/: The system cannot find the file specified.",
            code: 2,
          },
        },
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
      t.diagnostic("symlink cases unavailable: Windows denied creation");
    }
    await createFixtureTree(
      cwd,
      ["é-😀", wtf8Name, longName].map((name) => ({
        name: Buffer.from(encodeByteString(name)),
        kind: "directory" as const,
        mode: 0o755,
      })),
    );
    const driveEnvironment = windowsDriveEnvironment();
    await withWindowsDriveEnvironment(driveEnvironment, async () => {
      const previous = process.cwd();
      process.chdir(cwd);
      try {
        for (const item of cases) {
          for (const [op, query, expected] of [
            ["Stat", windowsStat, item.stat],
            ["Lstat", windowsLstat, item.lstat],
          ] as const) {
            if ("error" in expected)
              assert.throws(
                () => query(item.name),
                (error) => {
                  assert.ok(error instanceof WindowsLstatError);
                  assert.equal(error.message, expected.error);
                  assert.equal(error.nativeCode, expected.code);
                  return true;
                },
              );
            else {
              const actual = query(item.name);
              assert.equal(
                actual.isDirectory(),
                expected.directory,
                `${op} ${item.name}`,
              );
              assert.equal(
                actual.isSymbolicLink(),
                expected.symlink,
                `${op} ${item.name}`,
              );
            }
          }
        }
      } finally {
        process.chdir(previous);
      }
    });
  },
);

test(
  "native explicit lookup cwd restores process cwd after native metadata lookup",
  {
    skip: process.platform !== "win32" ? "native Windows API" : false,
  },
  () => {
    const scratch = fs.mkdtempSync(join(tmpdir(), "agentics-lookup-cwd-"));
    const previous = process.cwd();
    try {
      fs.mkdirSync(join(scratch, "only-in-lookup"));
      const options = { cwd: scratch };
      assert.equal(windowsStat("only-in-lookup", options).isDirectory(), true);
      assert.equal(windowsLstat("only-in-lookup", options).isDirectory(), true);
      assert.equal(process.cwd(), previous);
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  },
);

test(
  "native Windows Lstat metadata and errors cover files, aliases, prefixes and devices",
  { skip: process.platform !== "win32" ? "native Windows API" : false },
  async (t) => {
    const temporary = fs.mkdtempSync(join(tmpdir(), "agentics-lstat-"));
    t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
    const directory = join(temporary, "directory");
    fs.mkdirSync(directory);
    const file = join(temporary, "file");
    fs.writeFileSync(file, "x");
    const junction = join(temporary, "junction");
    fs.symlinkSync(directory, junction, "junction");
    const link = join(temporary, "symlink");
    let symlinkAvailable = true;
    try {
      fs.symlinkSync(directory, link, "dir");
    } catch (error) {
      if (
        !["EPERM", "EACCES"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        throw error;
      symlinkAvailable = false;
    }
    const missing = join(temporary, "missing");
    const missingChild = join(temporary, "missing", "child");
    const fileChild = join(file, "child");
    const expected: readonly {
      name: string;
      directory: boolean;
      symlink: boolean;
      error: string;
      notExist: boolean;
    }[] = [
      {
        name: directory,
        directory: true,
        symlink: false,
        error: "",
        notExist: false,
      },
      {
        name: file,
        directory: false,
        symlink: false,
        error: "",
        notExist: false,
      },
      {
        name: file + ".",
        directory: false,
        symlink: false,
        error: "",
        notExist: false,
      },
      {
        name: file + " ",
        directory: false,
        symlink: false,
        error: "",
        notExist: false,
      },
      {
        name: missing,
        directory: false,
        symlink: false,
        error: `GetFileAttributesEx ${missing}: The system cannot find the file specified.`,
        notExist: true,
      },
      {
        name: missingChild,
        directory: false,
        symlink: false,
        error: `GetFileAttributesEx ${missingChild}: The system cannot find the path specified.`,
        notExist: true,
      },
      {
        name: fileChild,
        directory: false,
        symlink: false,
        error: `GetFileAttributesEx ${fileChild}: The system cannot find the path specified.`,
        notExist: true,
      },
      {
        name: junction,
        directory: false,
        symlink: false,
        error: "",
        notExist: false,
      },
      {
        name: junction + "\\",
        directory: true,
        symlink: false,
        error: "",
        notExist: false,
      },
      {
        name: link,
        directory: false,
        symlink: true,
        error: "",
        notExist: false,
      },
      {
        name: link + "\\",
        directory: true,
        symlink: false,
        error: "",
        notExist: false,
      },
      {
        name: "\\\\?\\" + directory,
        directory: true,
        symlink: false,
        error: "",
        notExist: false,
      },
      {
        name: "\\\\?\\C:\\",
        directory: true,
        symlink: false,
        error: "",
        notExist: false,
      },
      {
        name: "\\\\?\\UNC",
        directory: false,
        symlink: false,
        error: "GetFileType \\\\?\\UNC: invalid argument",
        notExist: false,
      },
      {
        name: "\\\\.\\NUL",
        directory: false,
        symlink: false,
        error: "",
        notExist: false,
      },
    ];
    const driveEnvironment = windowsDriveEnvironment();
    await withWindowsDriveEnvironment(driveEnvironment, async () => {
      const previous = process.cwd();
      process.chdir(temporary);
      try {
        for (const row of expected) {
          await t.test(
            `native metadata ${row.name}`,
            {
              skip:
                !symlinkAvailable &&
                (row.name === link || row.name === link + "\\")
                  ? "creating symlinks needs developer mode or elevation on Windows"
                  : false,
            },
            () => {
              if (row.error)
                assert.throws(
                  () => windowsLstat(row.name),
                  (error) => {
                    assert.ok(error instanceof WindowsLstatError);
                    assert.equal(error.message, row.error);
                    assert.equal(isNotExist(error), row.notExist);
                    return true;
                  },
                );
              else {
                const actual = windowsLstat(row.name);
                assert.equal(actual.isDirectory(), row.directory, row.name);
                assert.equal(actual.isSymbolicLink(), row.symlink, row.name);
              }
            },
          );
        }
      } finally {
        process.chdir(previous);
      }
    });
  },
);

test(
  "negative: native Lstat never caches absence, file or directory metadata",
  { skip: process.platform !== "win32" ? "native Windows API" : false },
  (t) => {
    const temporary = fs.mkdtempSync(join(tmpdir(), "agentics-lstat-change-"));
    t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
    const target = join(temporary, "target");
    assert.throws(() => windowsLstat(target), isNotExist);
    fs.writeFileSync(target, "x");
    assert.equal(windowsLstat(target).isDirectory(), false);
    fs.unlinkSync(target);
    fs.mkdirSync(target);
    assert.equal(windowsLstat(target).isDirectory(), true);
    fs.rmdirSync(target);
    assert.throws(() => windowsLstat(target), isNotExist);
  },
);
