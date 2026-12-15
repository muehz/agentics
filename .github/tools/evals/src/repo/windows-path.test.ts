import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createWindowsPathValidator,
  queryWindowsDeviceNames,
  WindowsPathCapabilityError,
} from "./windows-path.ts";
import { windowsPathEnvironment } from "./windows-path.ts";

test("ordinary and exact reserved paths never query native classification", () => {
  const valid = createWindowsPathValidator(() => {
    throw new Error("unexpected native query");
  });
  for (const path of ["skills/a/SKILL.md", "normal.txt", "CONTEXT.txt"])
    assert.equal(valid(path), true);
  for (const path of ["NUL", "folder/COM¹", "CONOUT$", "a:b", "a\\b"])
    assert.equal(valid(path), false);
});

test("suffix candidates are batched, classified by the host, and cached exactly", () => {
  const calls: string[][] = [];
  const valid = createWindowsPathValidator((names) => {
    calls.push([...names]);
    return names.map((n) => n === "NUL.");
  });
  assert.equal(valid("CON.txt/NUL.txt/CON.txt"), true);
  assert.deepEqual(calls, [["CON.txt", "NUL.txt"]]);
  assert.equal(valid("NUL.txt/CON.txt"), true);
  assert.equal(calls.length, 1);
  assert.equal(valid("NUL."), false);
  assert.equal(valid("con.txt"), true);
  assert.deepEqual(calls[2], ["con.txt"]);
});

test("transport uses fixed code and JSON data and rejects failures", () => {
  const names = ["CON.'; throw 'injected'; #", "NUL.txt"];
  const runner = (
    command: string,
    args: string[],
    options: Record<string, unknown>,
  ) => {
    assert.equal(
      command,
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    assert.equal(args.includes("-NoProfile"), true);
    assert.equal(options.shell, false);
    assert.equal(options.windowsHide, true);
    assert.equal(options.timeout, 10000);
    assert.equal(options.maxBuffer, 1024 * 1024);
    assert.deepEqual(JSON.parse(options.input as string), names);
    assert.equal(
      Buffer.from(args.at(-1)!, "base64")
        .toString("utf16le")
        .includes(names[0]!),
      false,
    );
    return { status: 0, stdout: "[false,true]", stderr: "" };
  };
  assert.deepEqual(
    queryWindowsDeviceNames(names, { systemRoot: "C:\\Windows", run: runner }),
    [false, true],
  );
  for (const result of [
    { status: 1, stdout: "", stderr: "failure" },
    { status: 0, stdout: "[false]", stderr: "" },
    { status: 0, stdout: "[0,1]", stderr: "" },
    { status: 0, stdout: "garbage", stderr: "" },
    { status: null, stdout: "", stderr: "", error: new Error("timeout") },
  ])
    assert.throws(
      () =>
        queryWindowsDeviceNames(names, {
          systemRoot: "C:\\Windows",
          run: () => result,
        }),
      WindowsPathCapabilityError,
    );
});

test(
  "native Windows classifier handles reserved and suffixed names",
  { skip: process.platform !== "win32" && "Windows only" },
  () => {
    const names = ["NUL", "NUL ", "NUL.", "CON.txt", "COM¹.txt", "CONIN$"];
    const result = queryWindowsDeviceNames(names);
    assert.equal(result.length, names.length);
    assert.deepEqual(result.slice(0, 3), [true, true, true]);
    assert.equal(result[5], true);
  },
);

function todaysDeviceNameEnvironment(systemRoot: string) {
  return {
    SystemRoot: systemRoot,
    WINDIR: systemRoot,
    PATH: `${systemRoot}\\System32`,
    ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
    ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
  };
}

test("device-name PowerShell child environment is today's entries when the host reports nothing", () => {
  assert.deepEqual(
    windowsPathEnvironment("C:\\Windows", () => undefined),
    todaysDeviceNameEnvironment("C:\\Windows"),
  );
});

test("device-name PowerShell child environment forwards the host's PSMODULEANALYSISCACHEPATH", () => {
  assert.deepEqual(
    windowsPathEnvironment("C:\\Windows", (name) =>
      name === "PSMODULEANALYSISCACHEPATH" ? "C:\\cache\\analysis" : undefined,
    ),
    {
      ...todaysDeviceNameEnvironment("C:\\Windows"),
      PSModuleAnalysisCachePath: "C:\\cache\\analysis",
    },
  );
});

test("the query hands the injected host's cache path to the run", () => {
  const seen: Record<string, unknown>[] = [];
  const run = (
    _command: string,
    _args: string[],
    options: Record<string, unknown>,
  ) => {
    seen.push(options.env as Record<string, unknown>);
    return { status: 0, stdout: "[true]", stderr: "" };
  };
  const systemRoot = "C:\\Windows";
  assert.deepEqual(
    queryWindowsDeviceNames(["NUL."], {
      systemRoot,
      run,
      host: (name) =>
        name === "PSMODULEANALYSISCACHEPATH"
          ? "C:\\cache\\analysis"
          : undefined,
    }),
    [true],
  );
  assert.deepEqual(
    queryWindowsDeviceNames(["NUL."], {
      systemRoot,
      run,
      host: () => undefined,
    }),
    [true],
  );
  assert.deepEqual(seen[0], {
    ...todaysDeviceNameEnvironment(systemRoot),
    PSModuleAnalysisCachePath: "C:\\cache\\analysis",
  });
  assert.deepEqual(
    seen[1],
    windowsPathEnvironment(systemRoot, () => undefined),
  );
});
