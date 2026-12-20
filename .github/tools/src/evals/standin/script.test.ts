import assert from "node:assert/strict";
import { test } from "node:test";

import {
  dispatchScriptFile,
  dispatchTranscript,
  maxDispatchEntries,
  nextEntry,
  parseDispatchJson,
  parseDispatchLog,
  unscriptedResult,
} from "./script.ts";

test("a script lists results by tool, each in the order it is served", () => {
  const script = parseDispatchJson(
    JSON.stringify({
      agent: [
        { subagent_type: "reviewer", result: "FAIL: one test is missing" },
        { result: "PASS" },
      ],
      schedule: [{ result: "Scheduled." }],
    }),
  );
  assert.deepEqual(script.agent, [
    { subagentType: "reviewer", result: "FAIL: one test is missing" },
    { result: "PASS" },
  ]);
  assert.deepEqual(script.schedule, [{ result: "Scheduled." }]);
});

test("an empty script is valid and answers nothing", () => {
  assert.deepEqual(parseDispatchJson("{}"), { agent: [], schedule: [] });
});

for (const [name, text, problem] of [
  ["not JSON", "agent: []", /not valid JSON/],
  ["a list", "[]", /JSON object/],
  ["an unknown key", '{"agents":[]}', /unknown dispatch key "agents"/],
  ["a duplicate key", '{"agent":[],"agent":[]}', /not valid JSON/],
  ["agent not a list", '{"agent":{}}', /agent is a list/],
  ["a result that is not an object", '{"agent":["PASS"]}', /an object/],
  ["an empty result", '{"agent":[{"result":" "}]}', /non-empty result/],
  ["a missing result", '{"agent":[{"subagent_type":"x"}]}', /non-empty result/],
  [
    "an unknown result field",
    '{"agent":[{"result":"a","verdict":"b"}]}',
    /unknown dispatch result field "verdict"/,
  ],
  [
    "a subagent_type on a schedule result",
    '{"schedule":[{"subagent_type":"x","result":"a"}]}',
    /agent result only/,
  ],
  [
    "a subagent_type with a newline",
    '{"agent":[{"subagent_type":"a\\nb","result":"a"}]}',
    /printable name/,
  ],
] as const)
  test(`a script is refused with ${name}`, () => {
    assert.throws(() => parseDispatchJson(text), problem);
  });

test("a script with too many results is refused", () => {
  const agent = Array.from({ length: maxDispatchEntries + 1 }, () => ({
    result: "x",
  }));
  assert.throws(
    () => parseDispatchJson(JSON.stringify({ agent })),
    /exceed the limit/,
  );
});

test("a result over the byte limit is refused", () => {
  assert.throws(
    () =>
      parseDispatchJson(
        JSON.stringify({ agent: [{ result: "x".repeat(16 * 1024 + 1) }] }),
      ),
    /over 16384 bytes/,
  );
});

test("the script file round-trips what the server reads", () => {
  const script = parseDispatchJson(
    JSON.stringify({
      agent: [{ subagent_type: "reviewer", result: "FAIL" }],
      schedule: [{ result: "ok" }],
    }),
  );
  assert.deepEqual(parseDispatchJson(dispatchScriptFile(script)), script);
});

test("a typed result answers only its own subagent_type, and an untyped one answers any", () => {
  const entries = [
    { subagentType: "reviewer", result: "R" },
    { result: "any" },
  ];
  assert.equal(nextEntry(entries, new Set(), "implementer"), 1);
  assert.equal(nextEntry(entries, new Set(), "reviewer"), 0);
  assert.equal(nextEntry(entries, new Set([0]), "reviewer"), 1);
  assert.equal(nextEntry(entries, new Set([0, 1]), "reviewer"), -1);
  assert.equal(nextEntry(entries, new Set(), undefined), 1);
});

test("the placeholders say that nothing ran", () => {
  assert.match(unscriptedResult.Agent, /No subagent ran/);
  assert.match(unscriptedResult.ScheduleWakeup, /No wakeup was armed/);
});

test("a log line that is not a call fails loudly", () => {
  assert.throws(() => parseDispatchLog("{not json}\n"), /not JSON/);
  assert.throws(() => parseDispatchLog('{"seq":1}\n'), /not a call/);
  assert.deepEqual(parseDispatchLog("\n"), []);
});

test("the transcript marks scripted results and placeholders apart", () => {
  const text = dispatchTranscript([
    {
      session: "s1",
      call: {
        seq: 1,
        tool: "Agent",
        arguments: { prompt: "review the diff" },
        scripted: true,
        entry: 0,
        result: "FAIL",
      },
    },
    {
      session: "s1",
      call: {
        seq: 2,
        tool: "Agent",
        arguments: { prompt: "again" },
        scripted: false,
        result: unscriptedResult.Agent,
      },
    },
  ]);
  assert.match(text, /case s1, call 1: Agent \(result scripted by the case/);
  assert.match(text, /case s1, call 2: Agent \(no result scripted: neutral/);
  assert.match(text, /review the diff/);
  assert.match(dispatchTranscript([]), /made no Agent or ScheduleWakeup call/);
});
