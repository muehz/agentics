import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { fixtureTempDir as tmpdir } from "./testing/fs-fixtures.ts";
import { join, win32 } from "node:path";
import {
  windowsDriveEnvironment,
  withWindowsDriveEnvironment,
} from "./testing/fs-fixtures.ts";
import { test } from "node:test";
import {
  createWindowsFullPathResolver,
  queryWindowsFullPaths,
  windowsPathDir,
  WindowsFullPathCapabilityError,
  WindowsFullPathError,
} from "./windows-full-path.ts";

test("negative: queryWindowsFullPaths validates NUL bytes and SystemRoot", () => {
  assert.deepEqual(queryWindowsFullPaths([]), []);
  assert.throws(
    () => queryWindowsFullPaths(["bad\0leaf"], { systemRoot: "C:\\Windows" }),
    { message: "invalid argument" },
  );
  assert.throws(
    () =>
      queryWindowsFullPaths(["leaf"], {
        cwd: "bad\0cwd",
        systemRoot: "C:\\Windows",
      }),
    { message: "invalid argument" },
  );
  assert.throws(
    () => queryWindowsFullPaths(["x"], { systemRoot: "relative" }),
    WindowsFullPathCapabilityError,
  );
});

test("full path resolver preserves errors, cleans native output and bounds absolute caching", () => {
  let calls = 0;
  const resolve = createWindowsFullPathResolver((names) => {
    calls++;
    return names.map((name) =>
      name === "bad?"
        ? { path: "", errorCode: 123, errorMessage: "native invalid name" }
        : { path: "\\\\?\\C:\\base\\", errorCode: 0, errorMessage: "" },
    );
  });
  assert.equal(resolve("C:\\name."), "\\\\?\\C:\\base");
  assert.equal(resolve("C:\\name."), "\\\\?\\C:\\base");
  assert.equal(calls, 1);
  assert.throws(
    () => resolve("bad?"),
    (error) =>
      error instanceof WindowsFullPathError &&
      error.nativeCode === 123 &&
      error.message === "native invalid name",
  );
  for (let i = 0; i < 256; i++) resolve(`C:\\name-${i}.`);
  const before = calls;
  resolve("C:\\name.");
  assert.equal(calls, before + 1);
});

test("negative: relative native resolution is not cached across working-directory state", () => {
  const requests: string[] = [];
  const resolve = createWindowsFullPathResolver((names, options) => {
    requests.push(options?.cwd ?? "");
    return names.map(() => ({
      path: `${options?.cwd}\\leaf`,
      errorCode: 0,
      errorMessage: "",
    }));
  });
  assert.equal(resolve("leaf", "C:\\one"), "C:\\one\\leaf");
  assert.equal(resolve("leaf", "C:\\two"), "C:\\two\\leaf");
  assert.equal(resolve("leaf", "C:\\two"), "C:\\two\\leaf");
  assert.deepEqual(requests, ["C:\\one", "C:\\two", "C:\\two"]);
});

test("negative: Windows parent traversal stops at native volume roots", () => {
  for (const [input, expected] of [
    ["C:\\", "C:\\"],
    ["\\\\?\\C:\\", "\\\\?\\C:\\"],
    ["\\\\?\\C:\\leaf", "\\\\?\\C:\\"],
    ["\\\\server\\share\\leaf", "\\\\server\\share\\"],
    ["\\\\server\\share\\", "\\\\server\\share\\"],
    ["\\\\?\\UNC\\server\\share\\leaf", "\\\\?\\UNC\\server\\share\\"],
    ["\\\\?\\UNC\\server\\share\\", "\\\\?\\UNC\\server\\share\\"],
  ])
    assert.equal(windowsPathDir(input!), expected);
});

test("full-path cleaning and parent spelling preserve UTF-16 drive rules", () => {
  const resolve = createWindowsFullPathResolver((names) =>
    names.map((path) => ({ path, errorCode: 0, errorMessage: "" })),
  );
  for (const [input, parent, cleaned] of [
    ["é:\\x", "é:\\", "é:\\x"],
    ["é:x", "é:.", "é:x"],
    ["é:", "é:.", "é:."],
    ["日:\\a\\b", "日:\\a", "日:\\a\\b"],
    ["é:\\..\\x", "é:\\", "é:\\x"],
    ["é:/x/../y", "é:\\", "é:\\y"],
    ["1:\\x", "1:\\", "1:\\x"],
    ["C:x", "C:.", "C:x"],
    ["C:", "C:.", "C:."],
    ["ab:c", ".", ".\\ab:c"],
    ["\ud800\\x", "\ud800", "\ud800\\x"],
    ["\ud800:\\x", "\ud800:\\", "\ud800:\\x"],
    ["C:é:\\x", "C:é:\\", "C:é:\\x"],
    ["C:é:x", "C:.", "C:é:x"],
    [
      "C:\\??\\\udcc2\udca0\\..\\leaf",
      "C:\\??\\\udcc2\udca0\\",
      "C:\\??\\leaf",
    ],
    ["\\??x", "\\", "\\??x"],
    [
      "\\\\\udcc2\udca0\\.\\x",
      "\\\\\udcc2\udca0\\.\\",
      "\\\\\udcc2\udca0\\.\\x",
    ],
  ] as const) {
    assert.equal(windowsPathDir(input), parent, JSON.stringify(input));
    assert.equal(resolve(input), cleaned, JSON.stringify(input));
  }
});

test(
  "native Windows absolute paths and parent spelling use the explicit cwd",
  { skip: process.platform !== "win32" ? "native Windows API" : false },
  async (t) => {
    const temporary = fs.mkdtempSync(join(tmpdir(), "agentics-full-path-"));
    t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
    const cwd = join(temporary, "日本 cwd");
    fs.mkdirSync(cwd);
    const drive = win32.parse(cwd).root.slice(0, 2);
    const tempParent = win32.dirname(temporary);
    const expected: readonly {
      name: string;
      absolute: string;
      parent: string;
    }[] = [
      { name: "", absolute: cwd, parent: temporary },
      { name: ".", absolute: cwd, parent: temporary },
      { name: "..", absolute: temporary, parent: tempParent },
      { name: "child", absolute: `${cwd}\\child`, parent: cwd },
      { name: "child.", absolute: `${cwd}\\child`, parent: cwd },
      { name: "child ", absolute: `${cwd}\\child`, parent: cwd },
      { name: "child/../leaf", absolute: `${cwd}\\leaf`, parent: cwd },
      {
        name: "child/.. /leaf",
        absolute: `${cwd}\\child\\.. \\leaf`,
        parent: `${cwd}\\child\\.. `,
      },
      {
        name: "child/./leaf",
        absolute: `${cwd}\\child\\leaf`,
        parent: `${cwd}\\child`,
      },
      { name: "...", absolute: cwd, parent: temporary },
      { name: "a?b", absolute: `${cwd}\\a?b`, parent: cwd },
      { name: "日本<&>", absolute: `${cwd}\\日本<&>`, parent: cwd },
      { name: drive, absolute: cwd, parent: temporary },
      { name: drive + ".", absolute: cwd, parent: temporary },
      { name: drive + "leaf", absolute: `${cwd}\\leaf`, parent: cwd },
      { name: drive + "\\", absolute: `${drive}\\`, parent: `${drive}\\` },
      { name: cwd, absolute: cwd, parent: temporary },
      { name: cwd + "\\", absolute: cwd, parent: temporary },
      { name: cwd + "\\NUL", absolute: "\\\\.\\NUL", parent: "\\\\.\\NUL" },
      {
        name: "\\\\?\\" + cwd,
        absolute: `\\\\?\\${cwd}`,
        parent: `\\\\?\\${temporary}`,
      },
      {
        name: "\\\\?\\" + cwd + ".",
        absolute: `\\\\?\\${cwd}`,
        parent: `\\\\?\\${temporary}`,
      },
      {
        name: "\\\\?\\" + cwd + "\\..",
        absolute: `\\\\?\\${temporary}`,
        parent: `\\\\?\\${tempParent}`,
      },
      {
        name: "\\\\?\\" + drive + "\\",
        absolute: `\\\\?\\${drive}\\`,
        parent: `\\\\?\\${drive}\\`,
      },
      {
        name: "\\\\server\\share\\",
        absolute: "\\\\server\\share\\",
        parent: "\\\\server\\share\\",
      },
      {
        name: "\\\\server\\share\\child",
        absolute: "\\\\server\\share\\child",
        parent: "\\\\server\\share\\",
      },
      {
        name: "\\\\?\\UNC\\server\\share\\child",
        absolute: "\\\\?\\UNC\\server\\share\\child",
        parent: "\\\\?\\UNC\\server\\share\\",
      },
      {
        name: "\\\\?\\UNC",
        absolute: "\\\\?\\UNC",
        parent: "\\\\?\\UNC",
      },
      {
        name: "\\??\\" + drive + "\\child",
        absolute: `${drive}\\??\\${drive}\\child`,
        parent: `${drive}\\??\\${drive}\\`,
      },
    ];
    const names = expected.map((row) => row.name);
    const driveEnvironment = windowsDriveEnvironment();
    await withWindowsDriveEnvironment(driveEnvironment, async () => {
      const native = queryWindowsFullPaths(names, { cwd });
      const resolve = createWindowsFullPathResolver((requests) =>
        requests.map((name) => native[names.indexOf(name)]!),
      );
      for (const row of expected) {
        assert.equal(resolve(row.name, cwd), row.absolute, row.name);
        assert.equal(windowsPathDir(row.absolute), row.parent, row.name);
      }
    });
  },
);

test("negative: full path rejects embedded NUL before native transport", () => {
  const resolve = createWindowsFullPathResolver(() => {
    throw new Error("native query must not receive NUL");
  });
  assert.throws(() => resolve("a\0b"), { message: "invalid argument" });
});

test(
  "absolute full-path requests with an existing explicit cwd use in-process koffi without spawning workers",
  { skip: process.platform !== "win32" },
  (t) => {
    const dir = fs.mkdtempSync(join(tmpdir(), "agentics-fullpath-koffi-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const trace = join(dir, "spawns.jsonl");
    const preload = join(dir, "observe.cjs");
    const probe = join(dir, "probe.mjs");
    fs.writeFileSync(
      preload,
      `const fs = require("node:fs");
const cp = require("node:child_process");
const original = cp.spawnSync;
cp.spawnSync = function (command, ...args) {
  fs.appendFileSync(${JSON.stringify(trace)}, JSON.stringify(String(command)) + "\\n");
  return original.call(this, command, ...args);
};
require("node:module").syncBuiltinESMExports();`,
    );
    const target = join(dir, "child", "..", "leaf");
    fs.writeFileSync(
      probe,
      `import assert from "node:assert/strict";
import { queryWindowsFullPaths } from ${JSON.stringify(new URL("./windows-full-path.ts", import.meta.url).href)};
const results = queryWindowsFullPaths([${JSON.stringify(target)}], { cwd: ${JSON.stringify(dir)} });
assert.equal(results.length, 1);
assert.equal(results[0].errorCode, 0);
assert.equal(results[0].path, ${JSON.stringify(join(dir, "leaf"))});`,
    );
    const child = spawnSync(process.execPath, ["--require", preload, probe], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 30_000,
    });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(fs.existsSync(trace), false);
  },
);
