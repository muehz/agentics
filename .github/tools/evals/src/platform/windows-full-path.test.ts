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
import { expectedJson } from "../testing/binary-expectations.ts";
import { inputTree, jsonPaths } from "../encoding/vectors/fixture-inputs.ts";
import {
  windowsDriveEnvironment,
  withWindowsDriveEnvironment,
} from "./testing/fs-fixtures.ts";
import { test } from "node:test";
import { windowsPathUnits } from "./fs-path.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";

test("negative: FullPath preserves WTF8 request/result units and rejects malformed native output", () => {
  const raw = decodeByteString(Buffer.from("edb3be", "hex")),
    invalid = decodeByteString(Buffer.from([0xfe]));
  const result = queryWindowsFullPaths([raw, invalid], {
    cwd: raw,
    systemRoot: "C:\\Windows",
    run: (_command, _args, settings) => {
      assert.equal(settings.cwd, undefined);
      assert.deepEqual(JSON.parse(settings.input as string), {
        names: [{ units: [0xdcfe] }, { units: [0xfffd] }],
        cwdUnits: [0xdcfe],
      });
      return {
        status: 0,
        stdout: JSON.stringify([
          { pathUnits: [67, 58, 92, 0xdcfe], errorCode: 0, errorMessage: "" },
          { pathUnits: [67, 58, 92, 0xfffd], errorCode: 0, errorMessage: "" },
        ]),
        stderr: "",
      };
    },
  });
  assert.deepEqual(
    result.map((value) =>
      Buffer.from(encodeByteString(value.path)).toString("hex"),
    ),
    ["433a5cedb3be", "433a5cefbfbd"],
  );
  for (const pathUnits of [
    null,
    "x",
    ["65"],
    [-1],
    [65536],
    [1.5],
    [null],
    [],
    [0],
  ])
    assert.throws(
      () =>
        queryWindowsFullPaths(["x"], {
          systemRoot: "C:\\Windows",
          run: () => ({
            status: 0,
            stdout: JSON.stringify([
              { pathUnits, errorCode: 0, errorMessage: "" },
            ]),
            stderr: "",
          }),
        }),
      WindowsFullPathCapabilityError,
    );
  assert.throws(
    () =>
      queryWindowsFullPaths(["leaf"], {
        cwd: "bad\0cwd",
        systemRoot: "C:\\Windows",
        run: () => assert.fail("cwd NUL reached native startup"),
      }),
    { message: "invalid argument" },
  );
});
import {
  createWindowsFullPathResolver,
  queryWindowsFullPaths,
  windowsPathDir,
  WindowsFullPathCapabilityError,
  WindowsFullPathError,
} from "./windows-full-path.ts";

test("native full path transport uses fixed source, explicit cwd and bounded JSON stdin", () => {
  const names = ["name'; throw 'injected'; #", "日本."];
  const expected = names.map(() => ({
    path: "C:\\base\\result",
    errorCode: 0,
    errorMessage: "",
  }));
  assert.deepEqual(
    queryWindowsFullPaths(names, {
      cwd: "C:\\base",
      systemRoot: "C:\\Windows",
      run(command, args, options) {
        assert.equal(
          command,
          "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        );
        assert.equal(options.shell, false);
        assert.equal(options.windowsHide, true);
        assert.equal(options.timeout, 10000);
        assert.equal(options.maxBuffer, 1024 * 1024);
        assert.equal(options.cwd, undefined);
        assert.deepEqual(JSON.parse(options.input as string), {
          names: names.map((name) => ({ units: windowsPathUnits(name) })),
          cwdUnits: windowsPathUnits("C:\\base"),
        });
        const source = Buffer.from(args.at(-1)!, "base64").toString("utf16le");
        assert.ok(source.includes("GetFullPathNameW"));
        assert.ok(source.includes("SetCurrentDirectoryW"));
        assert.ok(!source.includes(names[0]!));
        assert.ok(!source.includes("Path.GetFullPath"));
        return {
          status: 0,
          stdout: JSON.stringify(
            expected.map(({ path, ...rest }) => ({
              pathUnits: windowsPathUnits(path),
              ...rest,
            })),
          ),
          stderr: "",
        };
      },
    }),
    expected,
  );
});

test("negative: full path transport fails explicitly on launch and malformed response", () => {
  const cause = new Error("native bridge timeout");
  assert.throws(
    () =>
      queryWindowsFullPaths(["x"], {
        systemRoot: "C:\\Windows",
        run: () => ({ status: null, stdout: "", stderr: "", error: cause }),
      }),
    (error) =>
      error instanceof WindowsFullPathCapabilityError && error.cause === cause,
  );
  for (const stdout of [
    "garbage",
    "[]",
    '[{"pathUnits":[120],"errorCode":"0","errorMessage":""}]',
    '[{"pathUnits":[],"errorCode":0,"errorMessage":""}]',
  ]) {
    assert.throws(
      () =>
        queryWindowsFullPaths(["x"], {
          systemRoot: "C:\\Windows",
          run: () => ({ status: 0, stdout, stderr: "" }),
        }),
      WindowsFullPathCapabilityError,
    );
  }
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
    const names = [
      "",
      ".",
      "..",
      "child",
      "child.",
      "child ",
      "child/../leaf",
      "child/.. /leaf",
      "child/./leaf",
      "...",
      "a?b",
      "日本<&>",
      drive,
      drive + ".",
      drive + "leaf",
      drive + "\\",
      cwd,
      cwd + "\\",
      cwd + "\\NUL",
      "\\\\?\\" + cwd,
      "\\\\?\\" + cwd + ".",
      "\\\\?\\" + cwd + "\\..",
      "\\\\?\\" + drive + "\\",
      "\\\\server\\share\\",
      "\\\\server\\share\\child",
      "\\\\?\\UNC\\server\\share\\child",
      "\\\\?\\UNC",
      "\\??\\" + drive + "\\child",
    ];
    const driveEnvironment = windowsDriveEnvironment(),
      roots = { case: temporary };
    const expected = await expectedJson<
      { name: string; absolute: string; error: string; parent: string }[]
    >({
      id: "gocompat/windows-full-path",
      base: temporary,
      roots,
      input: jsonPaths({ text: ["cwd", "names.*"] }).encode(
        { cwd, names },
        roots,
      ),
      trees: { cwd: inputTree(cwd) },
      environment: jsonPaths({
        text: ["AGENTICS_FULL_PATH_CWD", "AGENTICS_FULL_PATH_NAMES.*"],
      }).encode(
        { AGENTICS_FULL_PATH_CWD: cwd, AGENTICS_FULL_PATH_NAMES: names },
        roots,
      ) as Record<string, unknown>,
      controls: { driveEnvironment, fixtureDrive: drive },
      paths: { text: ["*.name", "*.absolute", "*.error", "*.parent"] },
    });
    // These two parents are above the bound fixture root. Their recorded
    // values contain the original host's temp path, so use this host's path.
    const tempParent = win32.dirname(temporary);
    const parentsOutsideFixture = new Map([
      ["..", tempParent],
      ["\\\\?\\" + cwd + "\\..", "\\\\?\\" + tempParent],
    ]);
    await withWindowsDriveEnvironment(driveEnvironment, async () => {
      const native = queryWindowsFullPaths(names, { cwd });
      const resolve = createWindowsFullPathResolver((requests) =>
        requests.map((name) => native[names.indexOf(name)]!),
      );
      for (const row of expected) {
        if (row.error)
          assert.throws(
            () => resolve(row.name, cwd),
            { message: row.error },
            row.name,
          );
        else {
          assert.equal(resolve(row.name, cwd), row.absolute, row.name);
          assert.equal(
            windowsPathDir(row.absolute),
            parentsOutsideFixture.get(row.name) ?? row.parent,
            row.name,
          );
        }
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
