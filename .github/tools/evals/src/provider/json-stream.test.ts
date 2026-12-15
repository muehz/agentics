import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compactJson,
  decodeClaudeValue,
  decodeEventValue,
  decodeStream,
} from "./json-stream.ts";
import { encodeByteString } from "../encoding/byte-string.ts";

// Vectors generated with Go 1.27.3 windows/amd64 encoding/json; the
// standalone generator and owned-job evidence are retained with the task.
type Case = { mode: "claude" | "event" | "compact"; raw: Buffer };
const input = (mode: Case["mode"], raw: string | Buffer): Case => ({
  mode,
  raw: Buffer.from(raw),
});
const cases: Case[] = [
  ...[
    `{"TYPE":"result","subtype":"success","is_error":false,"result":"ok","structured_output":{"a": 1,"a":2}}`,
    `{"type":"a","TYPE":"b","type":null,"result":"one","result":null,"is_error":true,"is_error":null}`,
    `{"type":5,"type":"ok"}`,
    `{"is_error":"wrong","is_error":false}`,
    `{"structured_output":null}`,
    `null`,
    `[]`,
  ].map((raw) => input("claude", raw)),
  ...[
    `{"TYPE":"item.completed","item":{"type":"agent_message"},"ITEM":{"text":"hello"},"item":null,"data":{"agentId":"sub"},"data":{"content":"ok"}}`,
    `{"item":{"text":"x"},"item":{"text":null},"data":{"agentId":"a"},"data":{"agentId":null}}`,
    `{"type":1,"type":"turn.completed"}`,
    `{"item":{"type":3},"item":{"type":"ok"}}`,
    `{"data":{"parentToolCallId":false},"type":"unrelated"}`,
    `{"exitCode":0}`,
    `{"exitCode":-0}`,
    `{"exitCode":9223372036854775807}`,
    `{"exitCode":9223372036854775808}`,
    `{"exitCode":-9223372036854775809}`,
    `{"exitCode":1.0}`,
    `{"exitCode":1e3}`,
    `{"exitCode":1,"exitCode":null}`,
    `null`,
    `42`,
  ].map((raw) => input("event", raw)),
  ...[
    `{ "n": 1.0, "s": "a  b\\u00e9", "n":12345678901234567890, "html":"<>&" }`,
    `{"a":`,
    `{} {}`,
    `\u00a0{}`,
    `"a\\\" b"`,
    `${"[".repeat(10000)}0${"]".repeat(10000)}`,
    `${"[".repeat(10001)}0${"]".repeat(10001)}`,
  ].map((raw) => input("compact", raw)),
  input(
    "compact",
    Buffer.concat([
      Buffer.from('{ "s":"'),
      Buffer.from([0xe2, 0x82]),
      Buffer.from(' <>&" }'),
    ]),
  ),
  input(
    "claude",
    Buffer.concat([
      Buffer.from('{"result":"'),
      Buffer.from([0xe2, 0x82]),
      Buffer.from('"}'),
    ]),
  ),
];

const expected: Record<string, unknown>[] = [
  {
    error: false,
    isError: false,
    result: "ok",
    structuredOutput: "eyJhIjogMSwiYSI6Mn0=",
    subtype: "success",
    type: "result",
  },
  {
    error: false,
    isError: null,
    result: null,
    structuredOutput: null,
    subtype: "",
    type: "b",
  },
  {
    error: true,
    isError: null,
    result: null,
    structuredOutput: null,
    subtype: "",
    type: "ok",
  },
  {
    error: true,
    isError: false,
    result: null,
    structuredOutput: null,
    subtype: "",
    type: "",
  },
  {
    error: false,
    isError: null,
    result: null,
    structuredOutput: "bnVsbA==",
    subtype: "",
    type: "",
  },
  {
    error: false,
    isError: null,
    result: null,
    structuredOutput: null,
    subtype: "",
    type: "",
  },
  {
    error: true,
    isError: null,
    result: null,
    structuredOutput: null,
    subtype: "",
    type: "",
  },
  {
    agentId: "",
    data: {
      agentId: "sub",
      content: "ok",
      parentToolCallId: "",
    },
    error: false,
    exitCode: null,
    item: {
      text: "hello",
      type: "agent_message",
    },
    message: "",
    type: "item.completed",
  },
  {
    agentId: "",
    data: {
      agentId: "a",
      content: null,
      parentToolCallId: "",
    },
    error: false,
    exitCode: null,
    item: {
      text: null,
      type: "",
    },
    message: "",
    type: "",
  },
  {
    agentId: "",
    data: {
      agentId: "",
      content: null,
      parentToolCallId: "",
    },
    error: true,
    exitCode: null,
    item: {
      text: null,
      type: "",
    },
    message: "",
    type: "turn.completed",
  },
  {
    agentId: "",
    data: {
      agentId: "",
      content: null,
      parentToolCallId: "",
    },
    error: true,
    exitCode: null,
    item: {
      text: null,
      type: "ok",
    },
    message: "",
    type: "",
  },
  {
    agentId: "",
    data: {
      agentId: "",
      content: null,
      parentToolCallId: "",
    },
    error: true,
    exitCode: null,
    item: {
      text: null,
      type: "",
    },
    message: "",
    type: "unrelated",
  },
  {
    agentId: "",
    data: {
      agentId: "",
      content: null,
      parentToolCallId: "",
    },
    error: false,
    exitCode: "0",
    item: {
      text: null,
      type: "",
    },
    message: "",
    type: "",
  },
  {
    agentId: "",
    data: {
      agentId: "",
      content: null,
      parentToolCallId: "",
    },
    error: false,
    exitCode: "0",
    item: {
      text: null,
      type: "",
    },
    message: "",
    type: "",
  },
  {
    agentId: "",
    data: {
      agentId: "",
      content: null,
      parentToolCallId: "",
    },
    error: false,
    exitCode: "9223372036854775807",
    item: {
      text: null,
      type: "",
    },
    message: "",
    type: "",
  },
  {
    agentId: "",
    data: {
      agentId: "",
      content: null,
      parentToolCallId: "",
    },
    error: true,
    exitCode: "0",
    item: {
      text: null,
      type: "",
    },
    message: "",
    type: "",
  },
  {
    agentId: "",
    data: {
      agentId: "",
      content: null,
      parentToolCallId: "",
    },
    error: true,
    exitCode: "0",
    item: {
      text: null,
      type: "",
    },
    message: "",
    type: "",
  },
  {
    agentId: "",
    data: {
      agentId: "",
      content: null,
      parentToolCallId: "",
    },
    error: true,
    exitCode: "0",
    item: {
      text: null,
      type: "",
    },
    message: "",
    type: "",
  },
  {
    agentId: "",
    data: {
      agentId: "",
      content: null,
      parentToolCallId: "",
    },
    error: true,
    exitCode: "0",
    item: {
      text: null,
      type: "",
    },
    message: "",
    type: "",
  },
  {
    agentId: "",
    data: {
      agentId: "",
      content: null,
      parentToolCallId: "",
    },
    error: false,
    exitCode: null,
    item: {
      text: null,
      type: "",
    },
    message: "",
    type: "",
  },
  {
    agentId: "",
    data: {
      agentId: "",
      content: null,
      parentToolCallId: "",
    },
    error: false,
    exitCode: null,
    item: {
      text: null,
      type: "",
    },
    message: "",
    type: "",
  },
  {
    agentId: "",
    data: {
      agentId: "",
      content: null,
      parentToolCallId: "",
    },
    error: true,
    exitCode: null,
    item: {
      text: null,
      type: "",
    },
    message: "",
    type: "",
  },
  {
    bytes:
      "eyJuIjoxLjAsInMiOiJhICBiXHUwMGU5IiwibiI6MTIzNDU2Nzg5MDEyMzQ1Njc4OTAsImh0bWwiOiI8PiYifQ==",
    error: false,
  },
  {
    bytes: "",
    error: true,
  },
  {
    bytes: "",
    error: true,
  },
  {
    bytes: "",
    error: true,
  },
  {
    bytes: "ImFcIiBiIg==",
    error: false,
  },
  {
    bytes: "IDENTICAL_INPUT",
    error: false,
  },
  {
    bytes: "",
    error: true,
  },
  {
    bytes: "eyJzIjoi4oIgPD4mIn0=",
    error: false,
  },
  {
    error: false,
    isError: null,
    result: "��",
    structuredOutput: null,
    subtype: "",
    type: "",
  },
];

test("typed assignment and byte compaction match encoding/json", () => {
  cases.forEach(({ mode, raw }, index) => {
    const want = expected[index]!;
    if (want.error) {
      assert.throws(
        () =>
          mode === "compact"
            ? compactJson(raw)
            : mode === "claude"
              ? decodeClaudeValue([...decodeStream(raw)][0]!)
              : decodeEventValue([...decodeStream(raw)][0]!),
        `case ${index}`,
      );
      return;
    }
    if (mode === "compact") {
      assert.equal(
        compactJson(raw).toString("base64"),
        want.bytes === "IDENTICAL_INPUT" ? raw.toString("base64") : want.bytes,
        `case ${index}`,
      );
      return;
    }
    const value = [...decodeStream(raw)][0]!;
    if (mode === "claude") {
      const actual = decodeClaudeValue(value);
      assert.deepEqual(
        {
          ...actual,
          structuredOutput:
            actual.structuredOutput === undefined
              ? null
              : Buffer.from(
                  encodeByteString(actual.structuredOutput.raw),
                ).toString("base64"),
        },
        (({ error: _error, ...fields }) => fields)(want),
        `case ${index}`,
      );
    } else {
      const actual = decodeEventValue(value, { intBits: 64 });
      assert.deepEqual(
        { ...actual, exitCode: actual.exitCode?.toString() ?? null },
        (({ error: _error, ...fields }) => fields)(want),
        `case ${index}`,
      );
    }
  });
});

test("stream parsing waits for the next value and typed errors win over later syntax", () => {
  const stream = decodeStream(Buffer.from('{"type":1} x'));
  const first = stream.next().value!;
  assert.throws(() => decodeEventValue(first), /type/i);
  assert.throws(() => stream.next());
  assert.equal([...decodeStream(Buffer.from("  \n"))].length, 0);
  const valid = decodeStream(Buffer.from('{"type":"a"}\n{"type":"b"}'));
  assert.equal(decodeEventValue(valid.next().value!).type, "a");
  assert.equal(decodeEventValue(valid.next().value!).type, "b");
  assert.equal(valid.next().done, true);
  assert.throws(() => [...decodeStream(Buffer.from('{"type":1,}'))]);
});

test("injected Go int width applies to original integer tokens", () => {
  const read = (raw: string, intBits: 32 | 64) =>
    decodeEventValue(
      [...decodeStream(Buffer.from(`{"exitCode":${raw}}`))][0]!,
      { intBits },
    ).exitCode;
  assert.equal(read("2147483647", 32), 2147483647n);
  assert.equal(read("-2147483648", 32), -2147483648n);
  assert.throws(() => read("2147483648", 32));
  assert.throws(() => read("-2147483649", 32));
  assert.equal(read("2147483648", 64), 2147483648n);
  assert.equal(read("-0", 32), 0n);
  assert.throws(() => read("1.0", 64));
  assert.throws(() => read("1e0", 64));
});
