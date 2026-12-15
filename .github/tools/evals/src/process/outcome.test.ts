import assert from "node:assert/strict";
import { constants } from "node:os";
import { test } from "node:test";
import type { ManagedResult } from "./types.ts";
import {
  asError,
  contextText,
  errorMessage,
  managedOutcomeFacts,
  processStateText,
  waitFailureText,
} from "./outcome.ts";

// Go's Linux signal table (syscall.Signal.String), under each name Node
// gives the signal on Linux.
const linuxSignals: readonly (readonly [NodeJS.Signals, number, string])[] = [
  ["SIGHUP", 1, "hangup"],
  ["SIGINT", 2, "interrupt"],
  ["SIGQUIT", 3, "quit"],
  ["SIGILL", 4, "illegal instruction"],
  ["SIGTRAP", 5, "trace/breakpoint trap"],
  ["SIGABRT", 6, "aborted"],
  ["SIGIOT", 6, "aborted"],
  ["SIGBUS", 7, "bus error"],
  ["SIGFPE", 8, "floating point exception"],
  ["SIGKILL", 9, "killed"],
  ["SIGUSR1", 10, "user defined signal 1"],
  ["SIGSEGV", 11, "segmentation fault"],
  ["SIGUSR2", 12, "user defined signal 2"],
  ["SIGPIPE", 13, "broken pipe"],
  ["SIGALRM", 14, "alarm clock"],
  ["SIGTERM", 15, "terminated"],
  ["SIGSTKFLT", 16, "stack fault"],
  ["SIGCHLD", 17, "child exited"],
  ["SIGCONT", 18, "continued"],
  ["SIGSTOP", 19, "stopped (signal)"],
  ["SIGTSTP", 20, "stopped"],
  ["SIGTTIN", 21, "stopped (tty input)"],
  ["SIGTTOU", 22, "stopped (tty output)"],
  ["SIGURG", 23, "urgent I/O condition"],
  ["SIGXCPU", 24, "CPU time limit exceeded"],
  ["SIGXFSZ", 25, "file size limit exceeded"],
  ["SIGVTALRM", 26, "virtual timer expired"],
  ["SIGPROF", 27, "profiling timer expired"],
  ["SIGWINCH", 28, "window changed"],
  ["SIGIO", 29, "I/O possible"],
  ["SIGPOLL", 29, "I/O possible"],
  ["SIGPWR", 30, "power failure"],
  ["SIGSYS", 31, "bad system call"],
];

const signalled = (signal: string) => ({
  exitCode: null,
  signal: signal as NodeJS.Signals,
});

test("negative: every Linux signal from 1 to 31 is described in Go's words, under each of its names", () => {
  assert.deepEqual(
    [...new Set(linuxSignals.map(([, number]) => number))],
    Array.from({ length: 31 }, (_, index) => index + 1),
  );
  for (const [signal, , text] of linuxSignals) {
    assert.equal(
      processStateText(signalled(signal), "linux"),
      `signal: ${text}`,
    );
    assert.equal(
      waitFailureText(signalled(signal), "linux"),
      `managed command wait failed\nsignal: ${text}`,
    );
  }
});

test("negative: null exit status uses the platform's wording", () => {
  const observed = { exitCode: null, signal: null };
  assert.equal(processStateText(observed, "win32"), "exit status 0");
  assert.equal(processStateText(observed, "linux"), "exit status null");
});

test("negative: Windows uses hexadecimal only from 0x10000 upward", () => {
  assert.equal(
    processStateText({ exitCode: -1, signal: null }, "win32"),
    "exit status -1",
  );
  assert.equal(
    processStateText({ exitCode: 0x10000, signal: null }, "win32"),
    "exit status 0x10000",
  );
});

test("negative: a signal takes precedence over an exit code", () => {
  assert.equal(
    processStateText({ ...signalled("SIGKILL"), exitCode: 0 }, "win32"),
    "exit status 1",
  );
  assert.equal(
    processStateText({ ...signalled("SIGKILL"), exitCode: 3 }, "linux"),
    "signal: killed",
  );
});

test("negative: the wait failure includes a zero exit status", () => {
  assert.equal(
    waitFailureText({ exitCode: 0, signal: null }, "linux"),
    "managed command wait failed\nexit status 0",
  );
});

test("negative: context wording handles arbitrary cancellation reasons", () => {
  const throwing = () => {
    throw new Error("unreadable");
  };
  const cases: readonly (readonly [unknown, string])[] = [
    [undefined, "context canceled\nundefined"],
    [null, "context canceled\nnull"],
    [17, "context canceled\n17"],
    ["boom", "context canceled\nboom"],
    [new Error("e1"), "context canceled\ne1"],
    [new DOMException("timeout", "TimeoutError"), "context deadline exceeded"],
    [new DOMException("abort", "AbortError"), "context canceled"],
    [{ name: "TimeoutError" }, "context deadline exceeded"],
    [
      Object.assign(new Error(), { name: "TimeoutError" }),
      "context deadline exceeded",
    ],
    [
      Object.defineProperty({}, "name", { get: throwing }),
      "context canceled\n[object Object]",
    ],
    [
      Object.defineProperty(new Error(), "message", { get: throwing }),
      "context canceled\nprovider operation failed",
    ],
    [
      Object.assign(new Error(), { message: 5 }),
      "context canceled\nprovider operation failed",
    ],
    [{ toString: throwing }, "context canceled\nprovider operation failed"],
    [Object.create(null), "context canceled\nprovider operation failed"],
    [Symbol("s"), "context canceled\nSymbol(s)"],
  ];
  for (const [index, [reason, expected]] of cases.entries()) {
    assert.equal(contextText(reason), expected, `reason case ${index}`);
  }
});

test("asError preserves existing errors and wraps other values with their causes", () => {
  const existing = new Error("existing");
  assert.equal(asError(existing), existing);

  const reason = Symbol("fixture");
  const wrapped = asError(reason);
  assert.equal(wrapped.message, "Symbol(fixture)");
  assert.equal(wrapped.cause, reason);

  const unreadable = Object.create(null) as object;
  const fallback = asError(unreadable);
  assert.equal(fallback.message, "provider operation failed");
  assert.equal(fallback.cause, unreadable);
});

test("errorMessage guards hostile or non-string Error messages", () => {
  const throwing = Object.defineProperty(new Error(), "message", {
    get() {
      throw new Error("unreadable");
    },
  });
  const nonString = Object.assign(new Error(), { message: 5 });

  assert.equal(errorMessage(new Error("readable")), "readable");
  assert.equal(errorMessage(throwing), "provider operation failed");
  assert.equal(errorMessage(nonString), "provider operation failed");
});

test(
  "the Linux table covers every signal name this host can report, with its number",
  {
    skip:
      process.platform !== "linux"
        ? "the host signal names are Linux names only on Linux"
        : false,
  },
  () => {
    assert.deepEqual(
      Object.entries(constants.signals).sort(),
      linuxSignals.map(([signal, number]) => [signal, number]).sort(),
    );
  },
);

test("negative: a signal without a description prints Go's number, and never an undefined one", () => {
  // Off Linux only the two shared descriptions exist, so any other name the
  // host knows takes Go's `signal N` form with the host's number.
  for (const [signal, number] of Object.entries(constants.signals)) {
    if (signal === "SIGKILL" || signal === "SIGTERM") continue;
    assert.equal(
      processStateText(signalled(signal), "darwin"),
      `signal: signal ${number}`,
    );
  }
  assert.equal(
    processStateText(signalled("SIGKILL"), "darwin"),
    "signal: killed",
  );
  // A name the host gives no number: the name is printed, on every platform
  // that reports signals.
  for (const platform of ["linux", "darwin"] as const) {
    assert.equal(
      processStateText(signalled("SIGNOSUCH"), platform),
      "signal: signal SIGNOSUCH",
    );
    assert.equal(
      waitFailureText(signalled("SIGNOSUCH"), platform),
      "managed command wait failed\nsignal: signal SIGNOSUCH",
    );
  }
});

function result(overrides: Partial<ManagedResult> = {}): ManagedResult {
  return {
    exitCode: 0,
    signal: null,
    timedOut: false,
    cancelled: false,
    stopped: false,
    outputLimit: false,
    pipeTimeout: false,
    cleanupTimedOut: false,
    errors: [],
    captured: {},
    launcherPid: 4242,
    targetPid: 4243,
    ...overrides,
  };
}

const flagsInOrder = [
  "cancelled",
  "timedOut",
  "stopped",
  "outputLimit",
  "pipeTimeout",
  "cleanupTimedOut",
] as const;

test("managed flags have a fixed order independent of field insertion", () => {
  const reversed = {
    cleanupTimedOut: true,
    pipeTimeout: true,
    outputLimit: true,
    stopped: true,
    timedOut: true,
    cancelled: true,
  };
  const observed = { ...reversed, ...result(reversed) };
  assert.deepEqual(managedOutcomeFacts(result()).flags, []);
  assert.deepEqual(managedOutcomeFacts(observed).flags, flagsInOrder);
});

test("signals and nonzero codes are terminal observations", () => {
  assert.equal(
    managedOutcomeFacts(result({ signal: "SIGTERM" })).terminal,
    true,
  );
  assert.equal(managedOutcomeFacts(result({ exitCode: -1 })).terminal, true);
  assert.equal(managedOutcomeFacts(result()).terminal, false);
  assert.equal(managedOutcomeFacts(result({ exitCode: null })).terminal, false);
});

test("a clean outcome has exit zero, no signal, no rendered errors and no flags", () => {
  assert.equal(managedOutcomeFacts(result()).clean, true);
  for (const deviation of [
    { signal: "SIGTERM" as const },
    { exitCode: 7 },
    { exitCode: null },
    { errors: ["x"] },
    { errors: ["x"], errorCauses: [] },
    ...flagsInOrder.map((flag) => ({ [flag]: true })),
  ]) {
    assert.equal(
      managedOutcomeFacts(result(deviation)).clean,
      false,
      JSON.stringify(deviation),
    );
  }
});

test("the caller selects cancellation matching and only the first Object.is match counts", () => {
  const reason = new Error("cancelled");
  const other = new Error("other");
  const cases = [
    { causes: [other, reason, other], reason, index: 1 },
    { causes: [reason, other, reason], reason, index: 0 },
    { causes: [NaN], reason: NaN, index: 0 },
    { causes: [0], reason: -0, index: -1 },
    { causes: [other], reason, index: -1 },
  ];
  for (const { causes, reason, index } of cases) {
    assert.equal(
      managedOutcomeFacts(result({ errorCauses: causes }), { reason })
        .cancellationIndex,
      index,
    );
  }
  assert.equal(
    managedOutcomeFacts(result({ cancelled: true, errorCauses: [undefined] }))
      .cancellationIndex,
    -1,
  );
  assert.equal(managedOutcomeFacts(result(), { reason }).cancellationIndex, -1);
});

test("residual views copy their inputs and remove only the matched position", () => {
  const reason = new Error("cancelled");
  const cleanup = new Error("cleanup");
  const errors = Object.freeze(["r", "cleanup"]);
  const errorCauses = Object.freeze([reason, cleanup]);
  const observed = Object.freeze(result({ errors, errorCauses }));
  const residual = managedOutcomeFacts(observed, { reason });
  assert.deepEqual(residual.residualCauses, [cleanup]);
  assert.deepEqual(residual.residualErrors, ["cleanup"]);
  assert.notEqual(residual.residualCauses, errorCauses);
  assert.notEqual(residual.residualErrors, errors);
  assert.deepEqual(observed.errorCauses, [reason, cleanup]);
  assert.deepEqual(observed.errors, ["r", "cleanup"]);

  const noMatch = managedOutcomeFacts(observed);
  assert.deepEqual(noMatch.residualCauses, errorCauses);
  assert.deepEqual(noMatch.residualErrors, errors);
  assert.notEqual(noMatch.residualCauses, errorCauses);
  assert.notEqual(noMatch.residualErrors, errors);

  const emptyCauses: readonly unknown[] = Object.freeze([]);
  const withEmpty = managedOutcomeFacts(
    result({ errors: ["x"], errorCauses: emptyCauses }),
    { reason },
  );
  assert.deepEqual(withEmpty.residualCauses, []);
  assert.notEqual(withEmpty.residualCauses, emptyCauses);
  assert.deepEqual(withEmpty.residualErrors, ["x"]);
  assert.equal(managedOutcomeFacts(result()).residualCauses, undefined);

  const shortErrors = Object.freeze(["cleanup"]);
  const unmatchedError = managedOutcomeFacts(
    result({ errors: shortErrors, errorCauses: [cleanup, reason] }),
    { reason },
  );
  assert.deepEqual(unmatchedError.residualErrors, shortErrors);
  assert.notEqual(unmatchedError.residualErrors, shortErrors);
});
