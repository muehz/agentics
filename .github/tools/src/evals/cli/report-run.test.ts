import assert from "node:assert/strict";
import test from "node:test";
import { FlagSet } from "../flags/flagset.ts";
import { retainedRunReader } from "./retained-reader.ts";
import type { Data } from "../report/types.ts";
import { fakeIo } from "./testing/fake-io.ts";
import {
  explicitFlags,
  prepareSelectedRun,
  printDiagnostics,
  renderRedacted,
  reportSelectors,
  splitList,
  wiredReader,
  writeAll,
  type ReportReader,
  type RunPreparationDependencies,
  type RunRequest,
} from "./report-run.ts";

function sink() {
  return fakeIo({ cwd: process.cwd(), env: {} });
}

test("negative: the shared default reader is the retained-run reader", async () => {
  assert.equal(await wiredReader(), retainedRunReader);
});

test("splitList splits on commas, trims and drops empty parts", () => {
  assert.deepEqual(splitList(" a, ,b ,,"), ["a", "b"]);
  assert.deepEqual(splitList(""), []);
  assert.deepEqual(splitList(" , ,"), []);
  assert.deepEqual(splitList("a,a"), ["a", "a"]);
});

test("negative: splitList trims the Go whitespace set including NBSP and NEL", () => {
  assert.deepEqual(splitList(" happy , \u0085edge "), ["happy", "edge"]);
  assert.deepEqual(splitList(" ,　"), []);
  assert.deepEqual(splitList("\uFEFFx"), ["\uFEFFx"]);
});

test("explicitFlags lists only flags the command line assigned", () => {
  const flags = new FlagSet("evals report");
  flags.string("results", "", "");
  flags.string("previous", "", "");
  flags.string("scenarios", "", "");
  flags.parse(["--scenarios=", "-results", "r"]);
  assert.deepEqual([...explicitFlags(flags)].sort(), ["results", "scenarios"]);
});

test("negative: explicitFlags counts an explicit empty value as given", () => {
  const flags = new FlagSet("evals report");
  flags.string("previous", "", "");
  flags.parse(["-previous", ""]);
  assert.ok(explicitFlags(flags).has("previous"));
  const unset = new FlagSet("evals report");
  unset.string("previous", "", "");
  unset.parse([]);
  assert.equal(explicitFlags(unset).size, 0);
});

test("printDiagnostics prefixes each diagnostic with the command", () => {
  const io = sink();
  printDiagnostics(io.stderr, "evals view", [
    "first problem",
    "second: problem",
  ]);
  assert.equal(
    io.stderrText,
    "evals view: first problem\nevals view: second: problem\n",
  );
  const quiet = sink();
  printDiagnostics(quiet.stderr, "evals view", []);
  assert.equal(quiet.stderrText, "");
});

test("reportSelectors returns the split lists for valid explicit selections", () => {
  const io = sink();
  const selection = reportSelectors(
    io.stderr,
    "evals report",
    new Set(["scenarios", "providers"]),
    " happy , edge",
    "claude",
  );
  assert.deepEqual(selection, {
    ok: true,
    scenarios: ["happy", "edge"],
    providers: ["claude"],
  });
  assert.equal(io.stderrText, "");
});

test("negative: an explicit empty scenario selection is refused", () => {
  const io = sink();
  const selection = reportSelectors(
    io.stderr,
    "evals report",
    new Set(["scenarios"]),
    "",
    "",
  );
  assert.deepEqual(selection, { ok: false });
  assert.equal(io.stderrText, "evals report: empty aggregate selection\n");
});

// oracle: TestReportAdapterFlagsSelectorsAndExits (selectors)
test("negative: an explicit unsafe or repeated provider selection is refused", () => {
  const unsafe = sink();
  assert.deepEqual(
    reportSelectors(
      unsafe.stderr,
      "evals view",
      new Set(["providers"]),
      "",
      "x/y",
    ),
    { ok: false },
  );
  assert.equal(
    unsafe.stderrText,
    'evals view: unsafe or duplicate aggregate selection "x/y"\n',
  );
  const repeated = sink();
  assert.deepEqual(
    reportSelectors(
      repeated.stderr,
      "evals report",
      new Set(["providers"]),
      "",
      "a,b,a",
    ),
    { ok: false },
  );
  assert.equal(
    repeated.stderrText,
    'evals report: unsafe or duplicate aggregate selection "a"\n',
  );
});

test("negative: absent selections are not validated", () => {
  const io = sink();
  const selection = reportSelectors(
    io.stderr,
    "evals report",
    new Set(),
    "",
    "x/y",
  );
  assert.deepEqual(selection, { ok: true, scenarios: [], providers: ["x/y"] });
  assert.equal(io.stderrText, "");
});

test("negative: only the explicit selection is validated when the other is bad", () => {
  const io = sink();
  assert.deepEqual(
    reportSelectors(
      io.stderr,
      "evals report",
      new Set(["scenarios"]),
      "ok",
      "",
    ),
    { ok: true, scenarios: ["ok"], providers: [] },
  );
  assert.equal(io.stderrText, "");
});

test("negative: scenarios are validated before providers", () => {
  for (let attempt = 0; attempt < 5; attempt++) {
    const io = sink();
    const selection = reportSelectors(
      io.stderr,
      "evals report",
      new Set(["providers", "scenarios"]),
      "a/b",
      "c/d",
    );
    assert.deepEqual(selection, { ok: false });
    assert.equal(
      io.stderrText,
      'evals report: unsafe or duplicate aggregate selection "a/b"\n',
    );
  }
});

// oracle: TestViewWriteFailures (complete)
test("writeAll accepts a complete write and a sink that reports no count", () => {
  const seen: Uint8Array[] = [];
  assert.equal(
    writeAll(
      {
        write(chunk) {
          seen.push(Buffer.from(chunk));
          return Buffer.byteLength(chunk);
        },
      },
      Buffer.from("héllo"),
    ),
    null,
  );
  assert.equal(Buffer.from(seen[0]!).toString("utf8"), "héllo");
  assert.equal(writeAll({ write: () => true }, Buffer.from("x")), null);
  assert.equal(writeAll({ write: () => 0 }, Buffer.alloc(0)), null);
});

// oracle: TestViewWriteFailures (short)
test("negative: writeAll reports a short write that did not fail", () => {
  const error = writeAll(
    { write: (chunk) => Buffer.byteLength(chunk) / 2 },
    Buffer.from("abcd"),
  );
  assert.ok(error instanceof Error);
  assert.equal(error.message, "short write");
  const empty = writeAll({ write: () => 1 }, Buffer.alloc(0));
  assert.equal(empty?.message, "short write");
});

// oracle: TestViewWriteFailures (write)
test("negative: writeAll returns the sink's own failure instead of a short write", () => {
  const failure = new Error("disk full");
  assert.equal(
    writeAll(
      {
        write() {
          throw failure;
        },
      },
      Buffer.from("abcd"),
    ),
    failure,
  );
  const wrapped = writeAll(
    {
      write() {
        throw "closed";
      },
    },
    Buffer.from("a"),
  );
  assert.equal(wrapped?.message, "closed");
});

function fakeData(
  manifest: object | null,
  cardLoadingStarted: boolean,
  diagnostics: string[] = [],
): Data {
  return {
    Run: { Manifest: manifest, CardLoadingStarted: cardLoadingStarted },
    Diagnostics: diagnostics,
  } as unknown as Data;
}

function request(overrides: Partial<RunRequest> = {}): RunRequest {
  return {
    command: "evals report",
    results: "current-root",
    previous: "",
    explicit: new Set(),
    scenarios: "",
    providers: "",
    ...overrides,
  };
}

/** Spies on the injectable dependencies, recording every call in order. */
function spies(current: Data, previous: Data = fakeData(null, false)) {
  const calls: string[] = [];
  const prepared: unknown[][] = [];
  const attached: unknown[][] = [];
  const reader = { name: "fake-reader" } as unknown as ReportReader;
  const environment = { name: "fake-environment" };
  const deps = {
    reader: async () => {
      calls.push("reader");
      return reader;
    },
    environment,
    prepare: async (...args: unknown[]) => {
      calls.push("prepare:" + String(args[1]));
      prepared.push(args);
      return args[1] === "current-root" ? current : previous;
    },
    attachPrevious: (...args: unknown[]) => {
      calls.push("attach");
      attached.push(args);
    },
  } as unknown as RunPreparationDependencies;
  return { calls, prepared, attached, reader, environment, deps };
}

test("negative: a refused selector reads no run", async () => {
  const io = sink();
  const s = spies(fakeData(null, false));
  const result = await prepareSelectedRun(
    io,
    request({ explicit: new Set(["scenarios"]), scenarios: "" }),
    s.deps,
  );
  assert.deepEqual(result, { status: "refused" });
  assert.equal(io.stderrText, "evals report: empty aggregate selection\n");
  assert.deepEqual(s.calls, []);
});

test("negative: a refused run prints the diagnostics with the command prefix", async () => {
  const io = sink();
  const s = spies(fakeData({}, false, ["first problem", "second: problem"]));
  const result = await prepareSelectedRun(
    io,
    request({ command: "evals view" }),
    s.deps,
  );
  assert.deepEqual(result, { status: "refused" });
  assert.equal(
    io.stderrText,
    "evals view: first problem\nevals view: second: problem\n",
  );
});

test("negative: the previous run is prepared and attached before the refusal check", async () => {
  const io = sink();
  const current = fakeData({}, false, ["bad manifest"]);
  const previous = fakeData(null, false);
  const s = spies(current, previous);
  const result = await prepareSelectedRun(
    io,
    request({ previous: "previous-root" }),
    s.deps,
  );
  assert.deepEqual(result, { status: "refused" });
  assert.deepEqual(s.calls, [
    "reader",
    "prepare:current-root",
    "prepare:previous-root",
    "attach",
  ]);
  assert.equal(io.stderrText, "evals report: bad manifest\n");
});

test("a prepared run carries the attached previous run", async () => {
  const io = sink();
  const current = fakeData({}, true);
  const previous = fakeData({}, true);
  const s = spies(current, previous);
  const result = await prepareSelectedRun(
    io,
    request({ previous: "previous-root" }),
    s.deps,
  );
  assert.ok(result.status === "prepared" && result.data === current);
  assert.equal(s.attached.length, 1);
  assert.deepEqual(s.attached[0], [s.reader, current, previous]);
  assert.equal(io.stderrText, "");
});

test("negative: a run without a manifest is prepared, not refused, and prints nothing", async () => {
  const io = sink();
  const current = fakeData(null, false, ["no manifest"]);
  const s = spies(current);
  const result = await prepareSelectedRun(io, request(), s.deps);
  assert.ok(result.status === "prepared" && result.data === current);
  assert.equal(io.stderrText, "");
});

test("negative: an empty previous root prepares once and attaches nothing", async () => {
  const io = sink();
  const s = spies(fakeData({}, true));
  await prepareSelectedRun(io, request({ previous: "" }), s.deps);
  assert.deepEqual(s.calls, ["reader", "prepare:current-root"]);
  assert.equal(s.attached.length, 0);
});

test("the previous run is prepared without the current selections", async () => {
  const io = sink();
  const s = spies(fakeData({}, true), fakeData({}, true));
  await prepareSelectedRun(
    io,
    request({
      previous: "previous-root",
      explicit: new Set(["scenarios", "providers"]),
      scenarios: " a , b",
      providers: "claude",
    }),
    s.deps,
  );
  assert.deepEqual(s.prepared[0]!.slice(1), [
    "current-root",
    ["a", "b"],
    ["claude"],
    true,
    true,
    s.environment,
  ]);
  assert.deepEqual(s.prepared[1]!.slice(1), [
    "previous-root",
    null,
    null,
    false,
    false,
    s.environment,
  ]);
});

test("negative: absent explicit flags are passed to prepare as false", async () => {
  const s = spies(fakeData({}, true));
  await prepareSelectedRun(sink(), request({ scenarios: "a" }), s.deps);
  assert.deepEqual(s.prepared[0]!.slice(1), [
    "current-root",
    ["a"],
    [],
    false,
    false,
    s.environment,
  ]);
});

test("both runs are read through the given environment and one reader", async () => {
  const s = spies(fakeData({}, true), fakeData({}, true));
  await prepareSelectedRun(
    sink(),
    request({ previous: "previous-root" }),
    s.deps,
  );
  assert.equal(s.calls.filter((call) => call === "reader").length, 1);
  assert.equal(s.prepared.length, 2);
  for (const args of s.prepared) {
    assert.equal(args[0], s.reader);
    assert.equal(args[6], s.environment);
  }
});

test("negative: an error of the reader or of preparation propagates", async () => {
  const failure = new Error("unreadable");
  await assert.rejects(
    prepareSelectedRun(sink(), request(), {
      reader: async () => {
        throw failure;
      },
    }),
    failure,
  );
  const s = spies(fakeData({}, true));
  await assert.rejects(
    prepareSelectedRun(sink(), request(), {
      ...s.deps,
      prepare: async () => {
        throw failure;
      },
    }),
    failure,
  );
});

test("renderRedacted masks a credential of the environment by default", async () => {
  const hidden = ["fixture", "value", "0123456789"].join("-");
  const out = await renderRedacted(
    fakeData(null, false),
    () => Buffer.from("key=" + hidden + " done"),
    { ANTHROPIC_API_KEY: hidden },
  );
  const text = Buffer.from(out).toString("utf8");
  assert.ok(!text.includes(hidden), text);
  assert.ok(text.startsWith("key=") && text.endsWith(" done"), text);
});

test("renderRedacted runs the given redactor over the rendered bytes", async () => {
  const data = fakeData(null, false);
  const env = { X: "1" };
  const seen: unknown[] = [];
  const out = await renderRedacted(
    data,
    (given) => {
      seen.push(given);
      return Buffer.from("rendered");
    },
    env,
    async (rendered, givenEnv) => {
      seen.push(Buffer.from(rendered).toString("utf8"), givenEnv);
      return Buffer.from("redacted");
    },
  );
  assert.equal(Buffer.from(out).toString("utf8"), "redacted");
  assert.deepEqual(seen, [data, "rendered", env]);
});

test("negative: a render error and a redactor error propagate", async () => {
  const data = fakeData(null, false);
  const renderFailure = new Error("render broke");
  let redactorCalled = false;
  await assert.rejects(
    renderRedacted(
      data,
      () => {
        throw renderFailure;
      },
      {},
      () => {
        redactorCalled = true;
        return Buffer.from("x");
      },
    ),
    renderFailure,
  );
  assert.equal(redactorCalled, false);
  const redactFailure = new Error("redact broke");
  await assert.rejects(
    renderRedacted(
      data,
      () => Buffer.from("x"),
      {},
      () => {
        throw redactFailure;
      },
    ),
    redactFailure,
  );
});

test("negative: an error of the previous-run comparison propagates", async () => {
  const failure = new Error("incomparable");
  const s = spies(fakeData({}, true), fakeData({}, true));
  await assert.rejects(
    prepareSelectedRun(sink(), request({ previous: "previous-root" }), {
      ...s.deps,
      attachPrevious: () => {
        throw failure;
      },
    }),
    failure,
  );
});
