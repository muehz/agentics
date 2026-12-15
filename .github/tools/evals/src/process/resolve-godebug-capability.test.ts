import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as resolver from "./resolve.ts";

const code = "ERR_GODEBUG_BISECT_CAPABILITY";
const metadata = { mode: 0o100755, uid: 0, gid: 0, isDirectory: false };
const missing = () =>
  Object.assign(new Error("not present"), { code: "ENOENT" });
function filesystem(paths: readonly string[]) {
  return {
    stat(path: string) {
      if (!paths.includes(path)) throw missing();
      return metadata;
    },
    access: () => 0,
    sameFile: () => true,
  };
}
function assertCapability(action: () => unknown, pattern: string) {
  assert.throws(action, (error) => {
    assert(error instanceof Error);
    assert.equal(error.name, "GodebugBisectCapabilityError");
    assert.equal((error as Error & { code?: string }).code, code);
    assert.equal((error as Error & { pattern?: string }).pattern, pattern);
    assert.equal(
      error.message,
      `GODEBUG execerrdot requires unavailable Go call-stack identity for pattern "${pattern}"`,
    );
    assert.equal(error instanceof resolver.ExecutableLookupError, false);
    return true;
  });
}

test("bisect capability limitation has a named exported error", () => {
  assert.equal(
    typeof (resolver as unknown as Record<string, unknown>)
      .GodebugBisectCapabilityError,
    "function",
  );
});

for (const platform of ["linux", "win32"] as const) {
  const relative = platform === "win32" ? "tool.exe" : "tool";
  const direct = platform === "win32" ? ".\\tool.exe" : "./tool";
  const absoluteDirectory = platform === "win32" ? "C:\\bin" : "/bin";
  const absolute =
    absoluteDirectory + (platform === "win32" ? "\\tool.exe" : "/tool");
  const lookup = (debug: string) =>
    resolver.lookPath(
      "tool",
      { platform, env: { PATH: ".", PATHEXT: ".EXE", GODEBUG: debug } },
      filesystem([relative]),
    );
  for (const pattern of [
    "q0",
    "q1",
    "q00",
    "q01",
    "q10",
    "q11",
    "qx0123456789abcdef",
    "q!0",
  ]) {
    test(`negative: ${platform} quiet selective #${pattern} requires Go stack identity for value zero`, () =>
      assertCapability(() => lookup(`execerrdot=0#${pattern}`), pattern));
  }
  for (const pattern of [
    "y",
    "n",
    "!y",
    "!n",
    "0+1",
    "0",
    "1",
    "v0",
    "vy",
    "qvy",
    "qvn",
    "qvvy",
    "qv!n",
    "vvn",
  ]) {
    for (const value of ["0", "1", "00", ""]) {
      test(`negative: ${platform} nonquiet #${pattern} requires Go stderr capability even for value ${JSON.stringify(value)}`, () =>
        assertCapability(
          () => lookup(`execerrdot=${value}#${pattern}`),
          pattern,
        ));
    }
  }
  for (const [pattern, allowed] of [
    ["qy", true],
    ["qn", false],
    ["q!n", true],
    ["q!!y", true],
    ["q0+1", true],
    ["qy-y", false],
    ["q!y-y", true],
    ["y-y", false],
    ["!y-y", true],
    ["y-0-1", false],
    ["v!y-y", true],
    ["qv!y-y", true],
    ["qv0-0", false],
    ["", true],
    ["invalid", true],
    ["qv", true],
    ["qv!", true],
  ] as const) {
    test(`${platform} quiet constant, empty-set or invalid #${pattern} keeps the Go result`, () => {
      if (allowed) assert.equal(lookup(`execerrdot=0#${pattern}`), relative);
      else
        assert.throws(
          () => lookup(`execerrdot=0#${pattern}`),
          (error) =>
            error instanceof resolver.ExecutableLookupError &&
            error.code === "ERR_EXEC_DOT" &&
            error.resolvedPath === relative,
        );
    });
  }
  test(`${platform} quiet nonzero and empty-set nonzero values keep ordinary ErrDot`, () => {
    for (const debug of [
      "execerrdot=1#q0",
      "execerrdot=00#q0",
      "execerrdot=#q0",
      "execerrdot=0#q0,execerrdot=1",
      "execerrdot=1#y-y",
      "execerrdot=1#!y-y",
    ])
      assert.throws(
        () => lookup(debug),
        (error) =>
          error instanceof resolver.ExecutableLookupError &&
          error.code === "ERR_EXEC_DOT" &&
          error.resolvedPath === relative,
      );
  });
  test(`${platform} last assignment controls the capability boundary`, () => {
    assert.equal(lookup("execerrdot=0#y,execerrdot=0#qy"), relative);
    assertCapability(() => lookup("execerrdot=0#qy,execerrdot=1#y"), "y");
  });
  for (const name of [absolute, direct])
    test(`${platform} direct ${name} performs no Go Value call`, () =>
      assert.equal(
        resolver.lookPath(
          name,
          { platform, env: { GODEBUG: "execerrdot=0#y", PATHEXT: ".EXE" } },
          filesystem([name]),
        ),
        name,
      ));
  test(`${platform} absolute PATH match after an implicit miss performs no Go Value call`, () =>
    assert.equal(
      resolver.lookPath(
        "tool",
        {
          platform,
          env: {
            PATH: absoluteDirectory,
            PATHEXT: ".EXE",
            GODEBUG: "execerrdot=0#y",
          },
        },
        filesystem([absolute]),
      ),
      absolute,
    ));
  test(`${platform} missing candidates perform no Go Value call`, () =>
    assert.throws(
      () =>
        resolver.lookPath(
          "tool",
          {
            platform,
            env: { PATH: ".", PATHEXT: ".EXE", GODEBUG: "execerrdot=0#y" },
          },
          filesystem([]),
        ),
      (error) =>
        error instanceof resolver.ExecutableLookupError &&
        error.code === "ERR_EXEC_NOT_FOUND",
    ));
  for (const name of ["", ".", ".."])
    test(`${platform} rejected bare ${JSON.stringify(name)} performs no Go Value call`, () =>
      assert.throws(
        () =>
          resolver.lookPath(
            name,
            { platform, env: { GODEBUG: "execerrdot=0#y" } },
            filesystem([name]),
          ),
        (error) =>
          error instanceof resolver.ExecutableLookupError &&
          error.code === "ERR_EXEC_NOT_FOUND",
      ));
}

test("Windows explicit relative candidate reaches Value only after the preceding SameFile check", () => {
  const env = { PATH: "rel", PATHEXT: ".EXE", GODEBUG: "execerrdot=0#qn" };
  const trace: string[] = [];
  assert.throws(
    () =>
      resolver.lookPath(
        "tool",
        { platform: "win32", env },
        {
          stat(path) {
            trace.push(path);
            if (path === "rel\\tool.exe") env.GODEBUG = "execerrdot=0#y";
            if (!["tool.exe", "rel\\tool.exe"].includes(path)) throw missing();
            return metadata;
          },
          sameFile(left, right) {
            trace.push(`same:${left}:${right}`);
            return false;
          },
        },
      ),
    (error) =>
      error instanceof resolver.ExecutableLookupError &&
      error.code === "ERR_EXEC_DOT" &&
      error.resolvedPath === "tool.exe",
  );
  assert.deepEqual(trace, [
    "tool.exe",
    "rel\\tool.exe",
    "same:tool.exe:rel\\tool.exe",
  ]);
});
test("Windows disabled implicit cwd reaches Value for a found relative PATH candidate", () =>
  assertCapability(
    () =>
      resolver.lookPath(
        "tool",
        {
          platform: "win32",
          env: {
            PATH: "rel",
            PATHEXT: ".EXE",
            NoDefaultCurrentDirectoryInExePath: "",
            GODEBUG: "execerrdot=0#q0",
          },
        },
        filesystem(["rel\\tool.exe"]),
      ),
    "q0",
  ));

// The Go 1.27.4 oracle at 5b18b29 reported markers for the capability cases.
// Quiet, empty, invalid and no-call cases have portable lookup results.
const reportingCases = [
  { value: "0", pattern: "y", capability: true },
  { value: "1", pattern: "y", capability: true },
  { value: "0", pattern: "n", capability: true },
  { value: "1", pattern: "n", capability: true },
  { value: "0", pattern: "qy", allow: true },
  { value: "1", pattern: "q0", allow: false },
  { value: "0", pattern: "qn", allow: false },
  { value: "0", pattern: "qvy", capability: true },
  { value: "1", pattern: "qvn", capability: true },
  { value: "0", pattern: "qv!y-y", allow: true },
  { value: "0", pattern: "y-y", allow: false },
  { value: "0", pattern: "!y-y", allow: true },
  { value: "0", pattern: "invalid", allow: true },
  { value: "0", pattern: "qv", allow: true },
] as const;

test("GODEBUG reporting and no-call boundaries on a real filesystem", async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), "agentics-bisect-report-"));
  const windows = process.platform === "win32";
  const candidate = windows ? "tool.exe" : "tool";
  const absolute = join(dir, candidate);
  const relativePath = windows ? "" : ".";
  const lookup = (
    debug: string,
    name = "tool",
    path = relativePath,
    skipImplicit = false,
  ) =>
    resolver.lookPath(name, {
      platform: process.platform,
      cwd: dir,
      env: {
        PATH: path,
        PATHEXT: ".EXE",
        GODEBUG: debug,
        NoDefaultCurrentDirectoryInExePath: skipImplicit ? "" : undefined,
      },
    });
  try {
    fs.writeFileSync(absolute, "never executed", { mode: 0o755 });
    for (const row of reportingCases) {
      const debug = `execerrdot=${row.value}#${row.pattern}`;
      await t.test(debug, () => {
        const action = () => lookup(debug);
        if ("capability" in row) {
          assertCapability(action, row.pattern);
        } else if (row.allow) {
          assert.equal(action(), candidate);
        } else {
          assert.throws(action, {
            name: "ExecutableLookupError",
            code: "ERR_EXEC_DOT",
            errDot: true,
            resolvedPath: candidate,
            message:
              'exec: "tool": cannot run executable found relative to current directory',
          });
        }
      });
    }
    const report = "execerrdot=0#y";
    await t.test("absolute name", () => {
      assert.equal(lookup(report, absolute), absolute);
    });
    await t.test("explicit relative name", () => {
      const direct = (windows ? ".\\" : "./") + candidate;
      assert.equal(lookup(report, direct), direct);
    });
    await t.test("absolute PATH entry with implicit cwd disabled", () => {
      assert.equal(lookup(report, "tool", dir, true), absolute);
    });
    await t.test("missing executable", () => {
      assert.throws(() => lookup(report, "absent"), {
        name: "ExecutableLookupError",
        code: "ERR_EXEC_NOT_FOUND",
        errDot: false,
        resolvedPath: "",
        message: `exec: "absent": executable file not found in ${windows ? "%PATH%" : "$PATH"}`,
      });
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
