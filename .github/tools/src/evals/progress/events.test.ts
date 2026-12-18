import assert from "node:assert/strict";
import test from "node:test";

import type { ProviderProgressEvent } from "../provider/types.ts";
import { FailureKind } from "../runs/failure.ts";
import {
  classFromKind,
  encodeProgressLine,
  executionOutcome,
  laneEnd,
  laneStart,
  queueEntryEnd,
  queueEntryStart,
  retry,
  warning,
  runEnd,
  runStart,
  type ProgressEvent,
} from "./events.ts";
import { PROGRESS_EVENTS, validateProgressLine } from "./validate.ts";

const fixed = () => new Date("2026-11-07T12:00:00.789Z");
const head = '{"v":1,"ts":"2026-11-07T12:00:00Z"';

const laneFields = {
  scenario: "happy",
  configuration: "with_skill",
  lane: "claude",
  model: "claude-haiku-5-5",
} as const;

test("lane.end serializes to the spec example", () => {
  const line = encodeProgressLine(
    "cycle",
    laneEnd({
      ...laneFields,
      resolvedModel: "claude-haiku-5-5",
      outcome: "ok",
      durationMs: 41230,
    }),
    fixed,
  );
  assert.equal(
    line,
    '{"v":1,"ts":"2026-11-07T12:00:00Z","event":"lane.end","run":"cycle","scenario":"happy","configuration":"with_skill","lane":"claude","model":"claude-haiku-5-5","resolvedModel":"claude-haiku-5-5","outcome":"ok","durationMs":41230}',
  );
});

test("run.start serializes with skill, scenarios, configurations and lanes", () => {
  const line = encodeProgressLine(
    "trigger",
    runStart({
      skill: "forge",
      scenarios: ["a", "b"],
      configurations: ["with_skill"],
      lanes: [{ lane: "claude", model: "m" }],
    }),
    fixed,
  );
  assert.equal(
    line,
    `${head},"event":"run.start","run":"trigger","skill":"forge","scenarios":["a","b"],"configurations":["with_skill"],"lanes":[{"lane":"claude","model":"m"}]}`,
  );
});

test("run.start without a skill has no skill key", () => {
  const line = encodeProgressLine(
    "queue",
    runStart({ scenarios: [], configurations: [], lanes: [] }),
    fixed,
  );
  assert.equal(
    line,
    `${head},"event":"run.start","run":"queue","scenarios":[],"configurations":[],"lanes":[]}`,
  );
  assert.ok(!line.includes("skill"));
});

test("run.end serializes outcome, durationMs, failureKind and exit in order", () => {
  assert.equal(
    encodeProgressLine(
      "cycle",
      runEnd({ outcome: "ok", durationMs: 5, exit: 0 }),
      fixed,
    ),
    `${head},"event":"run.end","run":"cycle","outcome":"ok","durationMs":5,"exit":0}`,
  );
  assert.equal(
    encodeProgressLine(
      "cycle",
      runEnd({
        outcome: "grader",
        failureKind: "scorecard",
        durationMs: 5,
        exit: 1,
      }),
      fixed,
    ),
    `${head},"event":"run.end","run":"cycle","outcome":"grader","durationMs":5,"failureKind":"scorecard","exit":1}`,
  );
});

test("queue and retry events serialize in field order", () => {
  assert.equal(
    encodeProgressLine(
      "queue",
      queueEntryStart({ entry: "e1", attempt: 1n }),
      fixed,
    ),
    `${head},"event":"queue.entry.start","run":"queue","entry":"e1","attempt":1}`,
  );
  assert.equal(
    encodeProgressLine(
      "queue",
      queueEntryEnd({
        entry: "e1",
        attempt: 2n,
        outcome: "transport",
        failureKind: "transport",
      }),
      fixed,
    ),
    `${head},"event":"queue.entry.end","run":"queue","entry":"e1","attempt":2,"outcome":"transport","failureKind":"transport"}`,
  );
  assert.equal(
    encodeProgressLine(
      "queue",
      queueEntryEnd({ entry: "e1", attempt: 1n, outcome: "ok" }),
      fixed,
    ),
    `${head},"event":"queue.entry.end","run":"queue","entry":"e1","attempt":1,"outcome":"ok"}`,
  );
  assert.equal(
    encodeProgressLine(
      "queue",
      retry({ entry: "e1", attempt: 2n, reason: "transport" }),
      fixed,
    ),
    `${head},"event":"retry","run":"queue","entry":"e1","attempt":2,"reason":"transport"}`,
  );
});

test("negative: queue attempts beyond 2^53 serialize as their exact decimal", () => {
  for (const [attempt, text] of [
    [9007199254740993n, "9007199254740993"],
    [9223372036854775807n, "9223372036854775807"],
    [-9223372036854775808n, "-9223372036854775808"],
  ] as const) {
    assert.equal(
      encodeProgressLine(
        "queue",
        queueEntryStart({ entry: "e", attempt }),
        fixed,
      ),
      `${head},"event":"queue.entry.start","run":"queue","entry":"e","attempt":${text}}`,
    );
    assert.equal(
      encodeProgressLine(
        "queue",
        queueEntryEnd({ entry: "e", attempt, outcome: "ok" }),
        fixed,
      ),
      `${head},"event":"queue.entry.end","run":"queue","entry":"e","attempt":${text},"outcome":"ok"}`,
    );
    assert.equal(
      encodeProgressLine(
        "queue",
        retry({ entry: "e", attempt, reason: "transport" }),
        fixed,
      ),
      `${head},"event":"retry","run":"queue","entry":"e","attempt":${text},"reason":"transport"}`,
    );
  }
});

test("negative: validateProgressLine judges an integer beyond 2^53 by its literal", () => {
  const start = (attempt: string) =>
    `${head},"event":"queue.entry.start","run":"queue","entry":"e","attempt":${attempt}}`;
  assert.deepEqual(validateProgressLine(start("9007199254740993")), []);
  assert.deepEqual(validateProgressLine(start("9223372036854775807")), []);
  // As a double this is 9007199254740994, an integer; the literal is not one.
  assert.deepEqual(validateProgressLine(start("9007199254740993.5")), [
    "queue.entry.start attempt must be integer",
  ]);
  // Go's queue names the attempt after the largest int64 with this number.
  assert.deepEqual(validateProgressLine(start("-9223372036854775808")), [
    "queue.entry.start attempt must be integer",
  ]);
});

test("lane.start serializes, with the additive attempt after the required fields", () => {
  assert.equal(
    encodeProgressLine("run", laneStart(laneFields), fixed),
    `${head},"event":"lane.start","run":"run","scenario":"happy","configuration":"with_skill","lane":"claude","model":"claude-haiku-5-5"}`,
  );
  assert.equal(
    encodeProgressLine(
      "trigger",
      laneStart({ ...laneFields, attempt: 3 }),
      fixed,
    ),
    `${head},"event":"lane.start","run":"trigger","scenario":"happy","configuration":"with_skill","lane":"claude","model":"claude-haiku-5-5","attempt":3}`,
  );
});

test("lane.end without a reported model has no resolvedModel key; failure adds failureKind then attempt", () => {
  const ok = encodeProgressLine(
    "cycle",
    laneEnd({ ...laneFields, outcome: "ok", durationMs: 7 }),
    fixed,
  );
  assert.ok(!ok.includes("resolvedModel"));
  assert.equal(
    encodeProgressLine(
      "trigger",
      laneEnd({
        ...laneFields,
        outcome: "timeout",
        failureKind: "timeout",
        durationMs: 7,
        attempt: 2,
      }),
      fixed,
    ),
    `${head},"event":"lane.end","run":"trigger","scenario":"happy","configuration":"with_skill","lane":"claude","model":"claude-haiku-5-5","outcome":"timeout","durationMs":7,"failureKind":"timeout","attempt":2}`,
  );
});

test("failureKind is written only for a non-ok outcome; an empty kind reads unknown", () => {
  const ok = laneEnd({
    ...laneFields,
    outcome: "ok",
    failureKind: "process",
    durationMs: 1,
  });
  assert.ok(!("failureKind" in ok));
  const empty = laneEnd({
    ...laneFields,
    outcome: "process",
    failureKind: "",
    durationMs: 1,
  });
  assert.equal(empty.failureKind, "unknown");
  const absent = runEnd({ outcome: "process", durationMs: 1, exit: 1 });
  assert.equal(absent.failureKind, "unknown");
});

test("durationMs is floored and clamped to a non-negative integer", () => {
  assert.equal(
    laneEnd({ ...laneFields, outcome: "ok", durationMs: 12.9 }).durationMs,
    12,
  );
  assert.equal(
    laneEnd({ ...laneFields, outcome: "ok", durationMs: -4 }).durationMs,
    0,
  );
  assert.equal(
    runEnd({ outcome: "ok", durationMs: 3.5, exit: 0 }).durationMs,
    3,
  );
});

test("a non-finite duration is written as 0, never null", () => {
  for (const value of [Number.NaN, Infinity, -Infinity]) {
    const line = encodeProgressLine(
      "cycle",
      runEnd({ outcome: "ok", durationMs: value, exit: 0 }),
      fixed,
    );
    assert.equal(
      line,
      `${head},"event":"run.end","run":"cycle","outcome":"ok","durationMs":0,"exit":0}`,
    );
    assert.equal(
      laneEnd({ ...laneFields, outcome: "ok", durationMs: value }).durationMs,
      0,
    );
  }
});

test("classFromKind covers every persisted kind and the empty kind", () => {
  assert.equal(classFromKind("process"), "process");
  assert.equal(classFromKind("timeout"), "timeout");
  assert.equal(classFromKind("transport"), "transport");
  assert.equal(classFromKind("grader"), "grader");
  assert.equal(classFromKind("scorecard"), "grader");
  assert.equal(classFromKind("io"), "process");
  assert.equal(classFromKind("cancelled"), "process");
  assert.equal(classFromKind("truncated"), "grader");
  assert.equal(classFromKind("incomplete_read"), "grader");
  assert.equal(classFromKind(""), "process");
  assert.equal(classFromKind("something-new"), "process");
  const expected: Record<string, string> = {
    process: "process",
    timeout: "timeout",
    transport: "transport",
    grader: "grader",
    scorecard: "grader",
    io: "process",
    cancelled: "process",
    truncated: "grader",
    incomplete_read: "grader",
  };
  for (const kind of Object.values(FailureKind)) {
    assert.equal(classFromKind(kind), expected[kind], kind);
  }
});

test("a scorecard failure builds a grader outcome with the persisted kind", () => {
  const event = laneEnd({
    ...laneFields,
    outcome: classFromKind("scorecard"),
    failureKind: "scorecard",
    durationMs: 2,
  });
  assert.equal(event.outcome, "grader");
  assert.equal(event.failureKind, "scorecard");
});

test("executionOutcome maps failures, cycle statuses and exits", () => {
  assert.equal(executionOutcome([], "preflight-rejected"), "process");
  assert.equal(executionOutcome([], "argument-rejected"), "process");
  assert.equal(executionOutcome([], "complete"), "ok");
  assert.equal(
    executionOutcome(["scorecard", "transport"], "complete"),
    "grader",
  );
  assert.equal(executionOutcome(["transport", "scorecard"], ""), "transport");
  assert.equal(executionOutcome([], "", 3), "process");
  assert.equal(executionOutcome([], "", 2), "process");
  assert.equal(executionOutcome([], "", 124), "process");
  assert.equal(executionOutcome([], "", 1), "ok");
  assert.equal(executionOutcome([], "", 0), "ok");
  assert.equal(executionOutcome([], ""), "ok");
  assert.equal(executionOutcome(["timeout"], "", 0), "timeout");
});

const everyBuilder = (): ProgressEvent[] => [
  runStart({
    skill: "s",
    scenarios: ["a"],
    configurations: ["c"],
    lanes: [{ lane: "claude", model: "m" }],
  }),
  runEnd({ outcome: "ok", durationMs: 1, exit: 0 }),
  runEnd({
    outcome: "timeout",
    failureKind: "timeout",
    durationMs: 1,
    exit: 3,
  }),
  queueEntryStart({ entry: "e", attempt: 1n }),
  queueEntryEnd({ entry: "e", attempt: 1n, outcome: "ok" }),
  laneStart({ ...laneFields, attempt: 1 }),
  laneEnd({ ...laneFields, resolvedModel: "r", outcome: "ok", durationMs: 9 }),
  retry({ entry: "e", attempt: 2n, reason: "process" }),
  warning({ message: "a file is missing" }),
];

test("validateProgressLine accepts every builder's output", () => {
  for (const event of everyBuilder()) {
    const line = encodeProgressLine("queue", event, fixed);
    assert.deepEqual(validateProgressLine(line), [], line);
  }
});

test("every event in the table is covered by a builder", () => {
  const seen = new Set(everyBuilder().map((event) => event.event));
  assert.deepEqual([...seen].sort(), Object.keys(PROGRESS_EVENTS).sort());
});

const base = {
  v: 1,
  ts: "2026-11-07T12:00:00Z",
  event: "lane.start",
  run: "cycle",
  scenario: "s",
  configuration: "c",
  lane: "claude",
  model: "m",
};
const good = (over: Record<string, unknown>, drop: string[] = []): string => {
  const line: Record<string, unknown> = { ...base, ...over };
  for (const key of drop) delete line[key];
  return JSON.stringify(line);
};
const withEvent = (event: string, fields: Record<string, unknown>): string =>
  JSON.stringify({
    v: 1,
    ts: "2026-11-07T12:00:00Z",
    event,
    run: "queue",
    ...fields,
  });

test("validateProgressLine reports each malformed line with its exact text", () => {
  assert.deepEqual(validateProgressLine(`${good({})}${good({})}`), [
    "not one JSON object",
  ]);
  assert.deepEqual(validateProgressLine(good({ v: 2 })), ["v must be 1"]);
  assert.deepEqual(
    validateProgressLine(good({ ts: "2026-11-07T12:00:00.123Z" })),
    ["ts must be UTC RFC 3339 with second precision"],
  );
  assert.deepEqual(validateProgressLine(good({ ts: "2026-13-40T12:00:00Z" })), [
    "ts must be UTC RFC 3339 with second precision",
  ]);
  assert.deepEqual(validateProgressLine(good({ event: "lane.mid" })), [
    "unknown event lane.mid",
  ]);
  assert.deepEqual(validateProgressLine(good({}, ["event"])), [
    "unknown event (missing)",
  ]);
  assert.deepEqual(validateProgressLine(good({ run: "" })), [
    "run must be a non-empty string",
  ]);
  assert.deepEqual(validateProgressLine(good({}, ["model"])), [
    "lane.start missing model",
  ]);
  assert.deepEqual(validateProgressLine(good({ model: 4 })), [
    "lane.start model must be string",
  ]);
  assert.deepEqual(validateProgressLine(good({ attempt: 0 })), [
    "lane.start attempt must be integer",
  ]);
  assert.deepEqual(
    validateProgressLine(
      withEvent("queue.entry.end", {
        entry: "e",
        attempt: 1,
        outcome: "failed",
      }),
    ),
    [
      "queue.entry.end outcome failed is not one of ok, process, timeout, transport, grader",
    ],
  );
  assert.deepEqual(
    validateProgressLine(
      withEvent("run.start", {
        scenarios: [],
        configurations: [],
        lanes: ["claude"],
      }),
    ),
    ["run.start lanes must be array of {lane, model}"],
  );
  assert.deepEqual(
    validateProgressLine(
      withEvent("run.start", {
        scenarios: [],
        configurations: [],
        lanes: [{ lane: "claude" }],
      }),
    ),
    ["run.start lanes must be array of {lane, model}"],
  );
  assert.deepEqual(
    validateProgressLine(
      withEvent("run.start", {
        scenarios: [1],
        configurations: [],
        lanes: [],
      }),
    ),
    ["run.start scenarios must be array of strings"],
  );
  assert.deepEqual(
    validateProgressLine(
      withEvent("retry", { entry: "e", attempt: 2, reason: "scorecard" }),
    ),
    ["retry reason scorecard is not a failure class"],
  );
});

test("validateProgressLine accepts unknown extra keys and type-checks optional keys", () => {
  assert.deepEqual(validateProgressLine(good({ extra: { a: 1 } })), []);
  assert.deepEqual(validateProgressLine(good({ attempt: 2 })), []);
  const end = (over: Record<string, unknown>) =>
    withEvent("run.end", { outcome: "ok", durationMs: 1, ...over });
  assert.deepEqual(validateProgressLine(end({})), []);
  assert.deepEqual(validateProgressLine(end({ exit: 3 })), []);
  assert.deepEqual(validateProgressLine(end({ exit: "3" })), [
    "run.end exit must be integer",
  ]);
  assert.deepEqual(validateProgressLine(end({ failureKind: 4 })), [
    "run.end failureKind must be string",
  ]);
  assert.deepEqual(validateProgressLine(end({ durationMs: -1 })), [
    "run.end durationMs must be integer",
  ]);
  assert.deepEqual(validateProgressLine(end({ durationMs: 1.5 })), [
    "run.end durationMs must be integer",
  ]);
});

test("validateProgressLine never throws on hostile input", () => {
  for (const text of [
    "",
    "null",
    "[]",
    "42",
    '{"v":1,"lanes":null}',
    "{",
    '"x"',
  ]) {
    assert.ok(validateProgressLine(text).length > 0, text);
  }
  assert.deepEqual(validateProgressLine("[]"), ["not one JSON object"]);
});

const validFields: Record<string, Record<string, unknown>> = {
  warning: { message: "m" },
  "run.start": {
    scenarios: ["s"],
    configurations: ["c"],
    lanes: [{ lane: "claude", model: "m" }],
  },
  "run.end": { outcome: "ok", durationMs: 1 },
  "queue.entry.start": { entry: "e", attempt: 1 },
  "queue.entry.end": { entry: "e", attempt: 1, outcome: "ok" },
  "lane.start": {
    scenario: "s",
    configuration: "c",
    lane: "claude",
    model: "m",
  },
  "lane.end": {
    scenario: "s",
    configuration: "c",
    lane: "claude",
    model: "m",
    outcome: "ok",
    durationMs: 1,
  },
  retry: { entry: "e", attempt: 2, reason: "process" },
};

const requiredPairs: Array<[string, string]> = [
  ["run.start", "scenarios"],
  ["run.start", "configurations"],
  ["run.start", "lanes"],
  ["run.end", "outcome"],
  ["run.end", "durationMs"],
  ["queue.entry.start", "entry"],
  ["queue.entry.start", "attempt"],
  ["queue.entry.end", "entry"],
  ["queue.entry.end", "attempt"],
  ["queue.entry.end", "outcome"],
  ["lane.start", "scenario"],
  ["lane.start", "configuration"],
  ["lane.start", "lane"],
  ["lane.start", "model"],
  ["lane.end", "scenario"],
  ["lane.end", "configuration"],
  ["lane.end", "lane"],
  ["lane.end", "model"],
  ["lane.end", "outcome"],
  ["lane.end", "durationMs"],
  ["retry", "entry"],
  ["retry", "attempt"],
  ["retry", "reason"],
  ["warning", "message"],
];

test("negative: every required field of every event is reported when missing", () => {
  assert.deepEqual(
    [...new Set(requiredPairs.map(([event]) => event))].sort(),
    Object.keys(PROGRESS_EVENTS).sort(),
  );
  for (const [event, field] of requiredPairs) {
    const fields = { ...validFields[event] };
    assert.deepEqual(
      validateProgressLine(withEvent(event, fields)),
      [],
      `${event} baseline`,
    );
    delete fields[field];
    assert.deepEqual(
      validateProgressLine(withEvent(event, fields)),
      [`${event} missing ${field}`],
      `${event} ${field}`,
    );
  }
});

test("negative: wrong values for common and optional fields are reported with exact text", () => {
  assert.deepEqual(validateProgressLine(good({ run: 5 })), [
    "run must be a non-empty string",
  ]);
  assert.deepEqual(
    validateProgressLine(
      withEvent("retry", { entry: "e", attempt: 2, reason: "ok" }),
    ),
    ["retry reason ok is not a failure class"],
  );
  assert.deepEqual(
    validateProgressLine(good({ ts: "2026-11-07T12:00:00+00:00" })),
    ["ts must be UTC RFC 3339 with second precision"],
  );
  assert.deepEqual(
    validateProgressLine(
      withEvent("run.start", {
        scenarios: [],
        configurations: [],
        lanes: [{ lane: 1, model: "m" }],
      }),
    ),
    ["run.start lanes must be array of {lane, model}"],
  );
  assert.deepEqual(validateProgressLine(good({ resolvedModel: 1 })), [
    "lane.start resolvedModel must be string",
  ]);
  assert.deepEqual(validateProgressLine(good({ skill: 1 })), [
    "lane.start skill must be string",
  ]);
});

test("negative: inherited and prototype names are unknown events and never throw", () => {
  for (const name of [
    "constructor",
    "__proto__",
    "toString",
    "hasOwnProperty",
  ]) {
    assert.deepEqual(validateProgressLine(good({ event: name })), [
      `unknown event ${name}`,
    ]);
  }
  assert.deepEqual(
    validateProgressLine(
      '{"v":1,"ts":"2026-11-07T12:00:00Z","run":"cycle","event":"__proto__"}',
    ),
    ["unknown event __proto__"],
  );
});

test("negative: lane.end without durationMs is reported", () => {
  const problems = validateProgressLine(
    withEvent("lane.end", { ...laneFields, outcome: "ok" }),
  );
  assert.ok(
    problems.includes("lane.end missing durationMs"),
    "expected a problem naming durationMs",
  );
});

test("lane events are assignable to the provider progress view", () => {
  const start: ProviderProgressEvent = laneStart(laneFields);
  const end: ProviderProgressEvent = laneEnd({
    ...laneFields,
    outcome: "ok",
    durationMs: 1,
  });
  assert.equal(start.event, "lane.start");
  assert.equal(end.event, "lane.end");
});
