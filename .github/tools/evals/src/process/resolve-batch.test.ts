import assert from "node:assert/strict";
import { test } from "node:test";
import {
  windowsStat,
  WindowsLstatCapabilityError,
  WindowsLstatError,
  type WindowsNativeOptions,
} from "../platform/windows-lstat.ts";
import {
  lookPath,
  resolveExecutable,
  type LookupContext,
  type ResolveOverrides,
} from "./resolve.ts";

const file = {
  directory: false,
  symlink: false,
  operation: "",
  errorCode: 0,
  invalidArgument: false,
  errorMessage: "",
};
const directory = { ...file, directory: true };
const absent = {
  ...file,
  operation: "GetFileAttributesEx",
  errorCode: 2,
  errorMessage: "The system cannot find the file specified.",
};
type Result = typeof file;
type Launch = {
  batch: boolean;
  names: string[];
  statted: string[];
  timeout: unknown;
  maxBuffer: unknown;
};

/** A scripted native helper; batches answer in order and stop at the first file. */
function helper(table: Record<string, Result>) {
  const launches: Launch[] = [];
  const run: NonNullable<WindowsNativeOptions["run"]> = (_c, _a, settings) => {
    const input = JSON.parse(settings.input as string);
    const batch = Array.isArray(input.candidates);
    const candidates = (batch ? input.candidates : [input]) as {
      name: string;
    }[];
    const launch: Launch = {
      batch,
      names: candidates.map((c) => c.name),
      statted: [],
      timeout: settings.timeout,
      maxBuffer: settings.maxBuffer,
    };
    launches.push(launch);
    const results: Result[] = [];
    for (const { name } of candidates) {
      const result = table[name] ?? absent;
      launch.statted.push(name);
      results.push(result);
      if (result.operation === "" && !result.directory) break;
    }
    return {
      status: 0,
      stdout: JSON.stringify(batch ? results : results[0]),
      stderr: "",
    };
  };
  return { launches, native: { systemRoot: "C:\\Windows", run } };
}

function outcome(action: () => string) {
  try {
    return { path: action(), error: "", errDot: false };
  } catch (error) {
    assert(error instanceof Error);
    const lookup = error as Error & { resolvedPath?: string; errDot?: boolean };
    return {
      path: lookup.resolvedPath ?? "",
      error: `${error.name}: ${error.message}`,
      errDot: lookup.errDot ?? false,
    };
  }
}

/**
 * Run one lookup through the batched transport and through the previous
 * per-candidate windowsStat path; both must observe the same Go stat order.
 */
function compare(
  name: string,
  context: LookupContext,
  table: Record<string, Result>,
  extra: ResolveOverrides = {},
) {
  const single = helper(table);
  const reference = outcome(() =>
    lookPath(name, context, {
      ...extra,
      stat: (path, ctx) => ({
        mode: 0,
        uid: 0,
        gid: 0,
        isDirectory: windowsStat(path, {
          ...single.native,
          cwd: ctx.cwd,
        }).isDirectory(),
      }),
    }),
  );
  const batched = helper(table);
  const actual = outcome(() =>
    lookPath(name, context, { ...extra, windowsNative: batched.native }),
  );
  assert.deepEqual(actual, reference, `${name} ${JSON.stringify(context.env)}`);
  assert.deepEqual(
    batched.launches.flatMap((l) => l.statted),
    single.launches.flatMap((l) => l.statted),
    "batched stats must equal Go's per-candidate order",
  );
  assert.ok(single.launches.every((l) => !l.batch));
  assert.ok(batched.launches.every((l) => l.batch));
  return {
    result: actual,
    launches: batched.launches,
    single: single.launches,
  };
}

const env = (values: Record<string, string>) => ({
  platform: "win32" as const,
  cwd: "C:\\parent",
  env: values,
});

test("Windows lookPath found in the first PATH directory uses one bounded launch", () => {
  const { result, launches } = compare(
    "tool",
    env({
      PATH: "C:\\a;C:\\b",
      PATHEXT: ".COM;.EXE",
      NoDefaultCurrentDirectoryInExePath: "",
    }),
    { "C:\\a\\tool.exe": file, "C:\\b\\tool.com": file },
  );
  assert.equal(result.path, "C:\\a\\tool.exe");
  assert.equal(launches.length, 1);
  assert.deepEqual(launches[0]!.names, [
    "C:\\a\\tool.com",
    "C:\\a\\tool.exe",
    "C:\\b\\tool.com",
    "C:\\b\\tool.exe",
  ]);
  assert.equal(launches[0]!.timeout, 10300);
  assert.equal(launches[0]!.maxBuffer, 4 * 1024 * 1024);
});

test("negative: a directory candidate is a permission failure and the batch continues", () => {
  const { result, launches } = compare(
    "tool",
    env({
      PATH: "C:\\a;C:\\b",
      PATHEXT: ".COM;.EXE",
      NoDefaultCurrentDirectoryInExePath: "",
    }),
    { "C:\\a\\tool.com": directory, "C:\\b\\tool.exe": file },
  );
  assert.equal(result.path, "C:\\b\\tool.exe");
  assert.equal(launches.length, 1);
});

test("negative: a missing executable needs ceil(candidates/64) launches", () => {
  const dirs = Array.from({ length: 33 }, (_, i) => `C:\\p${i}`);
  const { result, launches, single } = compare(
    "tool",
    env({ PATH: dirs.join(";"), PATHEXT: ".COM;.EXE;.BAT;.CMD" }),
    {},
  );
  assert.match(result.error, /executable file not found in %PATH%/);
  assert.equal(single.length, 136);
  assert.deepEqual(
    launches.map((l) => l.names.length),
    [64, 64, 8],
  );
  assert.deepEqual(
    launches.map((l) => l.timeout),
    [16300, 16300, 10700],
  );
});

test("negative: dot success continues from the next requested candidate without speculative stats", () => {
  const table = { "tool.com": file, "C:\\bin\\tool.exe": file };
  const context = env({ PATH: "C:\\bin", PATHEXT: ".COM;.EXE" });
  const same = compare("tool", context, table, { sameFile: () => true });
  assert.equal(same.result.path, "C:\\bin\\tool.exe");
  assert.deepEqual(
    same.launches.map((l) => l.names),
    [
      ["tool.com", "tool.exe", "C:\\bin\\tool.com", "C:\\bin\\tool.exe"],
      ["C:\\bin\\tool.com", "C:\\bin\\tool.exe"],
    ],
  );
  const different = compare("tool", context, table, { sameFile: () => false });
  assert.deepEqual(different.result, {
    path: "tool.com",
    error:
      'ExecutableLookupError: exec: "tool": cannot run executable found relative to current directory',
    errDot: true,
  });
  const allowed = compare(
    "tool",
    env({ PATH: "C:\\bin", PATHEXT: ".COM;.EXE", GODEBUG: "execerrdot=0" }),
    table,
  );
  assert.equal(allowed.result.path, "tool.com");
  assert.equal(allowed.launches.length, 1);
});

test("negative: duplicate and relative PATH entries keep Go's ErrDot and SameFile flow", () => {
  const table = { "rel\\tool.exe": file, "C:\\bin\\tool.exe": file };
  const context = env({
    PATH: "rel;rel;;C:\\bin;C:\\bin",
    PATHEXT: ".COM;.EXE",
    NoDefaultCurrentDirectoryInExePath: "",
  });
  for (const sameFile of [() => true, () => false]) {
    const { launches } = compare("tool", context, table, { sameFile });
    assert.ok(launches.length <= 1 + 2);
  }
  const godebug = compare(
    "tool",
    env({ ...context.env, GODEBUG: "execerrdot=0" }),
    table,
  );
  assert.equal(godebug.result.path, "rel\\tool.exe");
});

test("negative: empty PATHEXT, explicit extensions, absolute and dot-relative names keep Go candidates", () => {
  const table = {
    "C:\\bin\\tool": file,
    "C:\\bin\\tool.cmd.exe": file,
    "tool.exe": directory,
    "tool.exe.exe": file,
    ".\\tool.exe": directory,
    ".\\tool.exe.exe": file,
  };
  const cases: [string, Record<string, string>][] = [
    [
      "tool",
      {
        PATH: "C:\\bin",
        PATHEXT: ";;",
        NoDefaultCurrentDirectoryInExePath: "",
      },
    ],
    [
      "tool.cmd",
      {
        PATH: "C:\\bin",
        PATHEXT: ".EXE",
        NoDefaultCurrentDirectoryInExePath: "",
      },
    ],
    ["C:\\bin\\tool", { PATHEXT: ".EXE" }],
    ["C:\\bin\\tool", { PATHEXT: ";" }],
    ["C:\\bin\\tool.cmd", { PATHEXT: ".EXE" }],
    [".\\tool.exe", { PATHEXT: ".EXE" }],
    [".\\tool", { PATHEXT: ".EXE" }],
    ["C:tool", { PATHEXT: ".COM" }],
    ["tool", { PATH: "C:\\missing", PATHEXT: ".EXE" }],
  ];
  for (const [name, values] of cases) {
    const { launches } = compare(name, env(values), table);
    assert.ok(launches.length <= 2, name);
  }
  // Go checks a name that already has an extension before appending PATHEXT.
  const ordered = compare(
    "tool.cmd",
    env({
      PATH: "C:\\x;C:\\y",
      PATHEXT: ".COM;.EXE",
      NoDefaultCurrentDirectoryInExePath: "",
    }),
    { "C:\\y\\tool.cmd": file, "C:\\y\\tool.cmd.com": file },
  );
  assert.equal(ordered.result.path, "C:\\y\\tool.cmd");
  assert.deepEqual(ordered.launches[0]!.names, [
    "C:\\x\\tool.cmd",
    "C:\\x\\tool.cmd.com",
    "C:\\x\\tool.cmd.exe",
    "C:\\y\\tool.cmd",
    "C:\\y\\tool.cmd.com",
    "C:\\y\\tool.cmd.exe",
  ]);
});

test("negative: native stat errors keep their operation, code and message through lookPath", () => {
  const denied = {
    ...file,
    operation: "CreateFile",
    errorCode: 5,
    errorMessage: "Access is denied.",
  };
  const { result } = compare("C:\\x\\tool", env({ PATHEXT: ";;" }), {
    "C:\\x\\tool": denied,
  });
  assert.equal(
    result.error,
    'ExecutableLookupError: exec: "C:\\\\x\\\\tool": CreateFile C:\\x\\tool: Access is denied.',
  );
  const batched = helper({ "C:\\x\\tool": denied });
  try {
    lookPath("C:\\x\\tool", env({ PATHEXT: ";;" }), {
      windowsNative: batched.native,
    });
    assert.fail("expected lookup error");
  } catch (error) {
    const cause = (error as Error).cause;
    assert.ok(cause instanceof WindowsLstatError);
    assert.equal(cause.nativeCode, 5);
    assert.equal(cause.kind, "permission");
  }
});

test("negative: batch capability failures propagate with the single-query message", () => {
  for (const response of [
    { status: 1, stdout: "", stderr: "boom" },
    { status: 0, stdout: "garbage", stderr: "" },
    { status: 0, stdout: JSON.stringify([file, file]), stderr: "" },
  ]) {
    let launches = 0;
    const run = () => {
      launches++;
      return response;
    };
    const context = env({ PATH: "C:\\a;C:\\b", PATHEXT: ".EXE" });
    const reference = outcome(() =>
      lookPath("tool", context, {
        stat: (path) => ({
          mode: 0,
          uid: 0,
          gid: 0,
          isDirectory: windowsStat(path, {
            systemRoot: "C:\\Windows",
            run,
          }).isDirectory(),
        }),
      }),
    );
    assert.match(reference.error, /^WindowsLstatCapabilityError: /);
    launches = 0;
    assert.throws(
      () =>
        lookPath("tool", context, {
          windowsNative: { systemRoot: "C:\\Windows", run },
        }),
      (error) =>
        error instanceof WindowsLstatCapabilityError &&
        `${error.name}: ${error.message}` === reference.error,
    );
    assert.equal(launches, 1);
  }
});

test("negative: managed resolution and unplanned paths keep single native queries", () => {
  const { launches, native } = helper({
    "C:\\bin\\tool.exe": file,
    "C:\\child\\tool.exe": file,
  });
  const context = env({ PATHEXT: ".EXE;.CMD" });
  assert.equal(
    resolveExecutable("C:\\bin\\tool.exe", "", context, {
      windowsNative: native,
    }),
    "C:\\bin\\tool.exe",
  );
  assert.equal(
    resolveExecutable("tool", "C:\\child", context, { windowsNative: native }),
    "C:\\child\\tool.exe",
  );
  assert.ok(launches.length > 0);
  assert.ok(launches.every((l) => !l.batch));
});
