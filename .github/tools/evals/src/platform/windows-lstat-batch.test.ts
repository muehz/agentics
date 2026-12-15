import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as lstat from "./windows-lstat.ts";
import {
  windowsStat,
  windowsNativePathRequest,
  windowsPathUnits,
  WindowsLstatCapabilityError,
  WindowsLstatError,
} from "./windows-lstat.ts";

type Outcome = lstat.WindowsLstatInfo | WindowsLstatError;
type Batch = {
  windowsStatBatchLimit: number;
  windowsStatSequence(
    names: readonly string[],
    options?: lstat.WindowsNativeOptions,
  ): Outcome[];
  WindowsStatPlan: new (
    names: readonly string[],
    options?: lstat.WindowsNativeOptions,
  ) => { next(path: string): Outcome | undefined };
};
function batch(): Batch {
  const api = lstat as unknown as Partial<Batch>;
  assert.equal(typeof api.windowsStatSequence, "function");
  assert.equal(typeof api.WindowsStatPlan, "function");
  return api as Batch;
}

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
  input: Record<string, unknown>;
  names: string[];
  statted: string[];
  timeout: unknown;
  maxBuffer: unknown;
};

/** A scripted helper that answers in request order and stops at the first non-directory success. */
function helper(table: Record<string, Result>) {
  const launches: Launch[] = [];
  const run = (
    _command: string,
    _args: string[],
    settings: Record<string, unknown>,
  ) => {
    const input = JSON.parse(settings.input as string);
    const candidates = (input.candidates ?? [input]) as { name: string }[];
    const launch: Launch = {
      input,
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
      stdout: JSON.stringify(input.candidates ? results : results[0]),
      stderr: "",
    };
  };
  return { launches, options: { systemRoot: "C:\\Windows", run } };
}

test("batch request carries shared fields once and lossless per-candidate paths", () => {
  const { launches, options } = helper({});
  const names = ["C:\\a\\tool.com", "rel\\t\u00e9.exe"];
  batch().windowsStatSequence(names, { ...options, cwd: "C:\\lookup" });
  assert.equal(launches.length, 1);
  assert.deepEqual(launches[0]!.input, {
    cwdUnits: windowsPathUnits("C:\\lookup"),
    operation: "Stat",
    follow: true,
    candidates: names.map((name) => windowsNativePathRequest(name)),
  });
  batch().windowsStatSequence(names, options);
  assert.equal("cwdUnits" in launches[1]!.input, false);
});

test("negative: batch budget scales timeout by 100 ms and maxBuffer by 1 MiB per extra candidate", () => {
  for (const [count, timeout] of [
    [1, 10000],
    [3, 10200],
    [64, 16300],
  ] as const) {
    const { launches, options } = helper({});
    const names = Array.from({ length: count }, (_, i) => `C:\\m${i}`);
    batch().windowsStatSequence(names, options);
    assert.equal(launches[0]!.timeout, timeout, `timeout for ${count}`);
    assert.equal(launches[0]!.maxBuffer, count * 1024 * 1024);
  }
});

test("negative: a batch never exceeds 64 candidates and is never empty", () => {
  const { launches, options } = helper({});
  assert.equal(batch().windowsStatBatchLimit, 64);
  for (const count of [0, 65])
    assert.throws(
      () =>
        batch().windowsStatSequence(
          Array.from({ length: count }, (_, i) => `C:\\m${i}`),
          options,
        ),
      RangeError,
    );
  assert.equal(launches.length, 0);
});

test("negative: sequence stops after the first non-directory success; directories and errors continue", () => {
  const { launches, options } = helper({
    "C:\\d": directory,
    "C:\\f": file,
    "C:\\after": file,
  });
  const outcomes = batch().windowsStatSequence(
    ["C:\\missing", "C:\\d", "C:\\f", "C:\\after"],
    options,
  );
  assert.deepEqual(launches[0]!.statted, ["C:\\missing", "C:\\d", "C:\\f"]);
  assert.equal(outcomes.length, 3);
  assert.ok(outcomes[0] instanceof WindowsLstatError);
  assert.equal((outcomes[1] as lstat.WindowsLstatInfo).isDirectory(), true);
  assert.equal((outcomes[2] as lstat.WindowsLstatInfo).isDirectory(), false);
});

test("negative: batch errors keep single-query operation, code, kind and message", () => {
  const denied = {
    ...file,
    operation: "CreateFile",
    errorCode: 5,
    errorMessage: "Access is denied.",
  };
  const invalid = {
    ...file,
    operation: "Stat",
    errorCode: 536870951,
    invalidArgument: true,
    errorMessage: "invalid argument",
  };
  const { options } = helper({ "C:\\denied": denied, "bad\0": invalid });
  const names = ["C:\\denied", "bad\0", "C:\\missing"];
  const outcomes = batch().windowsStatSequence(names, options);
  for (const [i, name] of names.entries()) {
    let single: unknown;
    try {
      windowsStat(name, options);
    } catch (error) {
      single = error;
    }
    const actual = outcomes[i];
    assert.ok(
      actual instanceof WindowsLstatError &&
        single instanceof WindowsLstatError,
    );
    assert.equal(actual.message, single.message);
    assert.equal(actual.kind, single.kind);
    assert.equal(actual.nativeCode, single.nativeCode);
    assert.equal(actual.invalidArgument, single.invalidArgument);
    assert.equal(
      (actual.cause as Error).message,
      (single.cause as Error).message,
    );
  }
});

test("negative: batch transport failures throw the single-query capability errors", () => {
  const cause = new Error("timeout");
  const runs = [
    () => ({ status: null, stdout: "", stderr: "", error: cause }),
    () => ({ status: 1, stdout: "", stderr: "boom" }),
    () => ({ status: 0, stdout: "garbage", stderr: "" }),
    () => {
      throw new Error("spawn");
    },
  ];
  for (const run of runs) {
    const options = { systemRoot: "C:\\Windows", run };
    let single: unknown;
    try {
      windowsStat("C:\\x", options);
    } catch (error) {
      single = error;
    }
    assert.ok(single instanceof WindowsLstatCapabilityError);
    assert.throws(
      () => batch().windowsStatSequence(["C:\\x", "C:\\y"], options),
      (error) =>
        error instanceof WindowsLstatCapabilityError &&
        error.message === single.message &&
        (run === runs[0] ? error.cause === cause : true),
    );
  }
});

test("negative: responses that skip the stop rule or break the per-candidate shape are invalid", () => {
  const names = ["C:\\a", "C:\\b", "C:\\c"];
  for (const value of [
    {},
    null,
    [],
    file,
    [file, absent],
    [absent, file, file],
    [directory],
    [absent, absent, absent, absent],
    [absent, { ...file, errorCode: 5 }],
  ]) {
    const options = {
      systemRoot: "C:\\Windows",
      run: () => ({ status: 0, stdout: JSON.stringify(value), stderr: "" }),
    };
    assert.throws(
      () => batch().windowsStatSequence(names, options),
      (error) =>
        error instanceof WindowsLstatCapabilityError &&
        error.message === "Windows Lstat unavailable: invalid response",
      JSON.stringify(value),
    );
  }
  for (const value of [
    [absent, absent, absent],
    [directory, absent, directory],
    [file],
  ]) {
    const options = {
      systemRoot: "C:\\Windows",
      run: () => ({ status: 0, stdout: JSON.stringify(value), stderr: "" }),
    };
    assert.equal(
      batch().windowsStatSequence(names, options).length,
      value.length,
    );
  }
});

test("negative: plan answers only the next planned candidate and resumes after a skipped success", () => {
  const { launches, options } = helper({
    "a.com": file,
    "b.exe": file,
  });
  const plan = new (batch().WindowsStatPlan)(
    ["a.com", "a.exe", "b.com", "b.exe", "a.com"],
    options,
  );
  assert.equal(plan.next("zzz"), undefined);
  assert.equal(launches.length, 0);
  const first = plan.next("a.com");
  assert.equal((first as lstat.WindowsLstatInfo).isDirectory(), false);
  assert.deepEqual(launches[0]!.statted, ["a.com"]);
  // The consumer skips a.exe after the success; Go never stats it.
  assert.ok(plan.next("b.com") instanceof WindowsLstatError);
  assert.deepEqual(launches[1]!.names, ["b.com", "b.exe", "a.com"]);
  assert.deepEqual(launches[1]!.statted, ["b.com", "b.exe"]);
  assert.equal(
    (plan.next("b.exe") as lstat.WindowsLstatInfo).isDirectory(),
    false,
  );
  assert.equal(launches.length, 2);
  // Before the cursor is not the next planned candidate: the caller falls back.
  assert.equal(plan.next("a.exe"), undefined);
  assert.equal(plan.next("b.com"), undefined);
  // A repeated name resolves to its first occurrence at or after the cursor.
  assert.equal(
    (plan.next("a.com") as lstat.WindowsLstatInfo).isDirectory(),
    false,
  );
  assert.deepEqual(launches[2]!.names, ["a.com"]);
  assert.equal(plan.next("a.com"), undefined);
  assert.equal(launches.length, 3);
});

test("negative: plan chunks a missing lookup into ceil(n/64) launches in order", () => {
  const { launches, options } = helper({});
  const names = Array.from({ length: 130 }, (_, i) => `C:\\p${i}\\tool.exe`);
  const plan = new (batch().WindowsStatPlan)(names, options);
  for (const name of names)
    assert.ok(plan.next(name) instanceof WindowsLstatError);
  assert.deepEqual(
    launches.map((l) => l.names.length),
    [64, 64, 2],
  );
  assert.deepEqual(
    launches.flatMap((l) => l.statted),
    names,
  );
  assert.deepEqual(
    launches.map((l) => l.timeout),
    [16300, 16300, 10100],
  );
});

test(
  "native batch helper stops at the first file and matches single queries",
  {
    skip: process.platform !== "win32" ? "native Windows API" : false,
    timeout: 120000,
  },
  (t) => {
    const temporary = fs.mkdtempSync(join(tmpdir(), "agentics-stat-batch-"));
    t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
    fs.mkdirSync(join(temporary, "dir.exe"));
    fs.writeFileSync(join(temporary, "tool.exe"), "x");
    fs.writeFileSync(join(temporary, "later.exe"), "x");
    const names = [
      "missing.exe",
      join(temporary, "missing", "child.exe"),
      "dir.exe",
      "bad\0name",
      "tool.exe",
      "later.exe",
    ];
    const options = { cwd: temporary };
    const outcomes = batch().windowsStatSequence(names, options);
    assert.equal(outcomes.length, 5);
    for (const [i, outcome] of outcomes.entries()) {
      let single: Outcome;
      try {
        single = windowsStat(names[i]!, options);
      } catch (error) {
        assert.ok(error instanceof WindowsLstatError);
        single = error;
      }
      if (single instanceof WindowsLstatError) {
        assert.ok(outcome instanceof WindowsLstatError, names[i]!);
        assert.equal(outcome.message, single.message);
        assert.equal(outcome.nativeCode, single.nativeCode);
      } else {
        assert.ok(!(outcome instanceof WindowsLstatError), names[i]!);
        assert.equal(outcome.isDirectory(), single.isDirectory(), names[i]!);
      }
    }
    const one = batch().windowsStatSequence(["tool.exe"], options);
    assert.equal(one.length, 1);
    assert.equal((one[0] as lstat.WindowsLstatInfo).isDirectory(), false);
  },
);
