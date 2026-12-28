import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyClaudeStream,
  isClaudeCommandLifecycle,
  isClaudeSystemEvent,
} from "./claude-stream.ts";
import { decodeValues, type JsonValue } from "./json-stream.ts";

function one(text: string): JsonValue {
  const values = [...decodeValues(text)];
  assert.equal(values.length, 1);
  return values[0]!;
}

function stream(lines: readonly string[]): JsonValue[] {
  return [...decodeValues(lines.join("\n"))];
}

test("isClaudeSystemEvent enforces object with strictly one exact string type === 'system'", () => {
  assert.equal(isClaudeSystemEvent(one('{"type":"system"}')), true);
  assert.equal(
    isClaudeSystemEvent(
      one('{"type":"system","subtype":"init","session_id":"sess-alpha"}'),
    ),
    true,
  );

  // Non-objects, missing/non-string/wrong-value type
  for (const text of [
    "null",
    "42",
    '"system"',
    "[]",
    "true",
    "{}",
    '{"type":3}',
    '{"type":null}',
    '{"type":"result"}',
    '{"type":"System"}',
    '{"TYPE":"system"}',
    '{"Type":"system"}',
    '{"type":"system","type":"system"}',
    '{"type":"other","type":"system"}',
    '{"type":"system","type":"other"}',
    '{"type":"bad","TYPE":"system"}',
    '{"type":"system","\\u0074ype":"other"}',
  ]) {
    assert.equal(
      isClaudeSystemEvent(one(text)),
      false,
      `expected false for ${text}`,
    );
  }
  assert.equal(
    isClaudeSystemEvent({
      raw: "[]",
      kind: "array",
      members: [["type", { raw: '"system"', kind: "string", value: "system" }]],
    }),
    false,
  );
  assert.equal(
    isClaudeSystemEvent({
      raw: '{"type":null}',
      kind: "object",
      members: [["type", { raw: "null", kind: "null", value: "system" }]],
    }),
    false,
  );
  assert.equal(isClaudeSystemEvent({ raw: "{}", kind: "object" }), false);
});

test("isClaudeCommandLifecycle enforces single exact type and phase-specific single exact state", () => {
  // Leading allows queued and started
  assert.equal(
    isClaudeCommandLifecycle(
      one('{"type":"command_lifecycle","state":"queued","session_id":"s1"}'),
      "leading",
    ),
    true,
  );
  assert.equal(
    isClaudeCommandLifecycle(
      one('{"type":"command_lifecycle","state":"started"}'),
      "leading",
    ),
    true,
  );

  // Trailing allows completed only
  assert.equal(
    isClaudeCommandLifecycle(
      one('{"type":"command_lifecycle","state":"completed","session_id":"s1"}'),
      "trailing",
    ),
    true,
  );

  // Phase mismatches
  assert.equal(
    isClaudeCommandLifecycle(
      one('{"type":"command_lifecycle","state":"completed"}'),
      "leading",
    ),
    false,
  );
  assert.equal(
    isClaudeCommandLifecycle(
      one('{"type":"command_lifecycle","state":"queued"}'),
      "trailing",
    ),
    false,
  );
  assert.equal(
    isClaudeCommandLifecycle(
      one('{"type":"command_lifecycle","state":"started"}'),
      "trailing",
    ),
    false,
  );

  // Invalid states, non-objects, and duplicate or case-folded keys
  for (const position of ["leading", "trailing"] as const) {
    for (const text of [
      "null",
      "42",
      '"command_lifecycle"',
      "[]",
      "false",
      "{}",
      '{"type":"command_lifecycle"}',
      '{"type":"command_lifecycle","state":null}',
      '{"type":"command_lifecycle","state":1}',
      '{"type":"command_lifecycle","state":"cancelled"}',
      '{"type":"command_lifecycle","state":"QUEUED"}',
      '{"type":"command_lifecycle","state":"COMPLETED"}',
      '{"type":"command_lifecycle","STATE":"queued"}',
      '{"type":"command_lifecycle","STATE":"completed"}',
      '{"TYPE":"command_lifecycle","state":"queued"}',
      '{"TYPE":"command_lifecycle","state":"completed"}',
      '{"type":"other","state":"queued"}',
      '{"type":"command_lifecycle","type":"command_lifecycle","state":"queued"}',
      '{"type":"command_lifecycle","type":"command_lifecycle","state":"completed"}',
      '{"type":"other","type":"command_lifecycle","state":"queued"}',
      '{"type":"command_lifecycle","\\u0074ype":"other","state":"queued"}',
      '{"type":"command_lifecycle","state":"queued","state":"queued"}',
      '{"type":"command_lifecycle","state":"completed","state":"completed"}',
      '{"type":"command_lifecycle","state":"cancelled","state":"queued"}',
      '{"type":"command_lifecycle","state":"queued","\\u0073tate":"started"}',
      '{"type":"command_lifecycle","state":"completed","\\u0073tate":"completed"}',
    ]) {
      assert.equal(
        isClaudeCommandLifecycle(one(text), position),
        false,
        `expected false for (${position}) ${text}`,
      );
    }
  }
});

test("Row 1: empty stream classifies as empty", () => {
  assert.deepEqual(classifyClaudeStream([]), { kind: "empty" });
  assert.deepEqual(classifyClaudeStream([...decodeValues(" \t\r\n")]), {
    kind: "empty",
  });
});

test("Row 2: non-stream opening value classifies as single with exact reference and extra flag", () => {
  for (const text of [
    '{"type":"result","subtype":"success","is_error":false,"result":"ok"}',
    '{"type":3}',
    '{"type":"other"}',
    "null",
    "42",
    '"x"',
    "[]",
    "true",
    '{"type":"command_lifecycle","state":"completed"}',
    '{"type":"command_lifecycle"}',
    '{"type":"command_lifecycle","state":"queued","state":"queued"}',
    '{"type":"bad","TYPE":"result"}',
    '{"type":"other","type":"system"}',
    '{"type":"system","type":"system"}',
    '{"type":"system","\\u0074ype":"other"}',
  ]) {
    const single = stream([text]);
    const frame = classifyClaudeStream(single);
    assert.equal(frame.kind, "single", `expected single for ${text}`);
    assert.equal(frame.value, single[0]);
    assert.equal(frame.extra, false);

    const withExtra = stream([
      text,
      '{"type":"command_lifecycle","state":"completed"}',
    ]);
    const extraFrame = classifyClaudeStream(withExtra);
    assert.equal(
      extraFrame.kind,
      "single",
      `expected single+extra for ${text}`,
    );
    assert.equal(extraFrame.value, withExtra[0]);
    assert.equal(extraFrame.extra, true);
  }
});

test("Row 3: leading command_lifecycle followed by EOF classifies as lifecycle-only", () => {
  for (const lines of [
    ['{"type":"command_lifecycle","state":"queued"}'],
    ['{"type":"command_lifecycle","state":"started"}'],
    [
      '{"type":"command_lifecycle","state":"queued"}',
      '{"type":"command_lifecycle","state":"started"}',
    ],
  ]) {
    assert.deepEqual(classifyClaudeStream(stream(lines)), {
      kind: "invalid",
      reason: "lifecycle-only",
    });
  }
});

test("Row 4: leading command_lifecycle followed by non-system classifies as missing-system", () => {
  for (const second of [
    '{"type":"result","subtype":"success","is_error":false,"result":"ok"}',
    '{"type":"other"}',
    "null",
    "42",
    '"text"',
    "[]",
    '{"type":"command_lifecycle","state":"completed"}',
    '{"type":"command_lifecycle","state":"cancelled"}',
    '{"type":"command_lifecycle"}',
    '{"type":"command_lifecycle","state":"queued","state":"started"}',
    '{"type":"system","type":"system"}',
    '{"type":"other","type":"system"}',
    '{"type":"system","\\u0074ype":"other"}',
  ]) {
    const values = stream([
      '{"type":"command_lifecycle","state":"queued"}',
      second,
      '{"type":"system"}',
      '{"type":"result"}',
    ]);
    assert.deepEqual(
      classifyClaudeStream(values),
      { kind: "invalid", reason: "missing-system" },
      `expected missing-system when second is ${second}`,
    );
  }
});

test("Row 5: valid unwrapped and wrapped streams classify as stream with exact result reference", () => {
  // Minimal 0-leading, 0-body, 0-trailing stream
  {
    const values = stream([
      '{"type":"system","subtype":"init"}',
      '{"type":"result","subtype":"success","is_error":false,"result":"done"}',
    ]);
    const frame = classifyClaudeStream(values);
    assert.equal(frame.kind, "stream");
    assert.equal(frame.result, values[1]);
  }

  // Wrapped with leading queued+started, diverse mid-stream body events, and trailing completed
  {
    const values = stream([
      '{"type":"command_lifecycle","state":"queued"}',
      '{"type":"command_lifecycle","state":"started"}',
      '{"type":"system","subtype":"init"}',
      '{"type":"assistant","message":{"content":[]}}',
      '{"type":"user","isReplay":true}',
      '{"type":"rate_limit_event"}',
      '{"type":"system","subtype":"thinking_tokens"}',
      '{"type":"other","type":"result"}',
      '{"type":"bad","TYPE":"result"}',
      '{"type":"result","\\u0074ype":"other"}',
      // Mid-stream command_lifecycle events are ignored regardless of state/validity
      '{"type":"command_lifecycle","state":"cancelled"}',
      '{"type":"command_lifecycle","state":"completed"}',
      '{"type":"command_lifecycle"}',
      '{"type":"command_lifecycle","state":123}',
      '{"type":"command_lifecycle","state":"queued","state":"started"}',
      '{"type":"result","subtype":"success","is_error":false,"result":"final"}',
      '{"type":"command_lifecycle","state":"completed"}',
      '{"type":"command_lifecycle","state":"completed"}',
    ]);
    const frame = classifyClaudeStream(values);
    assert.equal(frame.kind, "stream");
    assert.equal(frame.result, values[15]);
  }
});

test("Row 6: stream opening with system that reaches EOF without strict result classifies as missing-result", () => {
  for (const lines of [
    ['{"type":"system","subtype":"init"}'],
    [
      '{"type":"command_lifecycle","state":"queued"}',
      '{"type":"system","subtype":"init"}',
    ],
    [
      '{"type":"system","subtype":"init"}',
      '{"type":"assistant"}',
      '{"type":"command_lifecycle","state":"completed"}',
    ],
    [
      '{"type":"command_lifecycle","state":"queued"}',
      '{"type":"system","subtype":"init"}',
      '{"type":"other","type":"result","subtype":"success"}',
    ],
    [
      '{"type":"system","subtype":"init"}',
      '{"type":"bad","TYPE":"result","subtype":"success"}',
    ],
    ['{"type":"system","subtype":"init"}', '{"type":"result","type":"result"}'],
    [
      '{"type":"system","subtype":"init"}',
      '{"type":"result","\\u0074ype":"other"}',
    ],
    ['{"type":"system","subtype":"init"}', '{"type":3}'],
  ]) {
    assert.deepEqual(
      classifyClaudeStream(stream(lines)),
      { kind: "invalid", reason: "missing-result" },
      `expected missing-result for ${lines.join(" | ")}`,
    );
  }
});

test("Row 7: non-trailing-lifecycle event after result classifies as invalid-sequence", () => {
  for (const tail of [
    ['{"type":"result","subtype":"success"}'],
    [
      '{"type":"command_lifecycle","state":"completed"}',
      '{"type":"result","subtype":"success"}',
    ],
    ['{"type":"other"}'],
    ["null"],
    ["42"],
    ['{"type":"command_lifecycle","state":"queued"}'],
    ['{"type":"command_lifecycle","state":"started"}'],
    ['{"type":"command_lifecycle","state":"cancelled"}'],
    ['{"type":"command_lifecycle"}'],
    ['{"type":"command_lifecycle","state":true}'],
    ['{"type":"command_lifecycle","state":"completed","state":"completed"}'],
    ['{"type":"command_lifecycle","state":"cancelled","state":"completed"}'],
    ['{"type":"command_lifecycle","STATE":"completed"}'],
    [
      '{"type":"command_lifecycle","type":"command_lifecycle","state":"completed"}',
    ],
    ['{"type":"other","type":"command_lifecycle","state":"completed"}'],
    ['{"TYPE":"command_lifecycle","state":"completed"}'],
    ['{"type":"command_lifecycle","\\u0074ype":"other","state":"completed"}'],
  ]) {
    const values = stream([
      '{"type":"command_lifecycle","state":"queued"}',
      '{"type":"system","subtype":"init"}',
      '{"type":"result","subtype":"success","is_error":false,"result":"ok"}',
      ...tail,
    ]);
    assert.deepEqual(
      classifyClaudeStream(values),
      { kind: "invalid", reason: "invalid-sequence" },
      `expected invalid-sequence for tail ${tail.join(" | ")}`,
    );
  }
});
