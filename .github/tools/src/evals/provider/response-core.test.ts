import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  extractClaudeStructuredOutput,
  extractProviderOutput,
  parseJsonStream,
} from "./response-core.ts";
import { ProviderTransportError } from "./types.ts";

type Row = {
  Name: string;
  Lane: string;
  Raw: string;
  Final: string;
  Error: string;
  Warnings: string[] | null;
  Structured: boolean;
};

test(
  "negative: pure provider extraction matches recorded Go precedence and bytes",
  { timeout: 120_000 },
  async (t) => {
    const rows = JSON.parse(
      readFileSync(
        new URL(
          "./fixtures/recorded-cases/response-core.win32.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as Row[];
    assert.equal(rows.length, 38);
    for (const row of rows)
      await t.test(row.Name, async () => {
        const core = await import("./response-core.ts");
        const raw = Buffer.from(row.Raw, "base64");
        const invoke = () =>
          row.Structured
            ? core.extractClaudeStructuredOutput(raw)
            : core.extractProviderOutput(row.Lane, raw);
        if (row.Error) {
          assert.throws(invoke, (error) => {
            assert.ok(error instanceof ProviderTransportError);
            assert.equal(error.message, row.Error);
            return true;
          });
          return;
        }
        if (row.Structured)
          assert.deepEqual(
            Buffer.from(core.extractClaudeStructuredOutput(raw)),
            Buffer.from(row.Final, "base64"),
          );
        else {
          const actual = core.extractProviderOutput(row.Lane, raw);
          assert.deepEqual(
            Buffer.from(actual.final),
            Buffer.from(row.Final, "base64"),
          );
          assert.deepEqual(actual.warnings ?? [], row.Warnings ?? []);
        }
      });
  },
);

test("a Claude stream-json transcript yields its final result document", async () => {
  const { extractProviderOutput } = await import("./response-core.ts");
  const result = {
    type: "result",
    subtype: "success",
    is_error: false,
    result: "final answer",
  };
  const stream = [
    { type: "system", subtype: "init", tools: ["TaskCreate"] },
    {
      type: "assistant",
      message: { content: [{ type: "text", text: "draft" }] },
    },
    result,
  ]
    .map((line) => JSON.stringify(line))
    .join("\n");
  assert.equal(
    extractProviderOutput("claude", Buffer.from(stream)).final.toString(),
    "final answer",
  );
  assert.throws(
    () =>
      extractProviderOutput(
        "claude",
        Buffer.from(JSON.stringify(result) + "\n" + JSON.stringify(result)),
      ),
    /expected one result document/,
  );
  assert.throws(
    () =>
      extractProviderOutput(
        "claude",
        Buffer.from(
          stream.replace('"subtype":"success"', '"subtype":"error_max_turns"'),
        ),
      ),
    /missing successful result/,
  );
});

test("command_lifecycle-wrapped Claude stream-json returns exact text and structured bytes on both paths", async (t) => {
  const structuredBytes = '{ "z":1e+02, "a" : [ true, null ], "n":-0.0 }';
  const wrapped = Buffer.from(
    [
      '{"type":"command_lifecycle","state":"queued","session_id":"synthetic-session"}',
      '{"type":"command_lifecycle","state":"started","session_id":"synthetic-session"}',
      '{"type":"system","subtype":"init","session_id":"synthetic-session","tools":["TaskCreate"]}',
      '{"type":"command_lifecycle","state":"custom_mid_state","session_id":"synthetic-session"}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"draft"}]}}',
      `{"type":"result","subtype":"success","is_error":false,"result":"wrapped answer","structured_output": \n ${structuredBytes}\t}`,
      '{"type":"command_lifecycle","state":"completed","session_id":"synthetic-session"}',
    ].join("\n"),
  );
  const unwrappedWithMidLifecycle = Buffer.from(
    [
      '{"type":"system","subtype":"init","session_id":"synthetic-session"}',
      '{"type":"command_lifecycle","state":"arbitrary_mid","session_id":"synthetic-session"}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"draft"}]}}',
      `{"type":"result","subtype":"success","is_error":false,"result":"wrapped answer","structured_output":${structuredBytes}}`,
    ].join("\n"),
  );

  for (const [name, raw] of [
    ["wrapped leading + mid + trailing", wrapped],
    ["unwrapped with mid command_lifecycle", unwrappedWithMidLifecycle],
  ] as const) {
    await t.test(name, () => {
      const parsed = parseJsonStream(raw);
      for (const [pathLabel, out] of [
        ["streaming", extractProviderOutput("claude", raw)],
        ["pre-parsed", extractProviderOutput("claude", raw, parsed)],
      ] as const) {
        assert.deepEqual(
          out.final,
          Buffer.from("wrapped answer"),
          `${name}/${pathLabel}`,
        );
        assert.deepEqual(out.warnings, [], `${name}/${pathLabel}`);
      }
      assert.deepEqual(
        extractClaudeStructuredOutput(raw),
        Buffer.from(structuredBytes),
        `${name}/structured-streaming`,
      );
      assert.deepEqual(
        extractClaudeStructuredOutput(raw, parsed),
        Buffer.from(structuredBytes),
        `${name}/structured-pre-parsed`,
      );
    });
  }
});

test("negative: command_lifecycle framing rejects invalid and out-of-phase Claude streams on both paths", async (t) => {
  const sys = '{"type":"system","subtype":"init"}';
  const assistant =
    '{"type":"assistant","message":{"content":[{"type":"text","text":"draft"}]}}';
  const queued = '{"type":"command_lifecycle","state":"queued"}';
  const started = '{"type":"command_lifecycle","state":"started"}';
  const completed = '{"type":"command_lifecycle","state":"completed"}';
  const okResult =
    '{"type":"result","subtype":"success","is_error":false,"result":"ok","structured_output":{"ok":true}}';

  const cases: readonly { name: string; raw: string; message: string }[] = [
    // Single-document trailing events without system
    {
      name: "single-doc result followed by completed command_lifecycle",
      raw: `${okResult}\n${completed}`,
      message: "expected one result document",
    },
    {
      name: "single-doc result followed by broken JSON",
      raw: `${okResult}\n{broken`,
      message: "expected one result document",
    },
    // lifecycle-only and missing-result
    {
      name: "lifecycle-only queued + started then EOF",
      raw: `${queued}\n${started}`,
      message: "missing successful result",
    },
    {
      name: "lifecycle-only single queued then EOF",
      raw: queued,
      message: "missing successful result",
    },
    {
      name: "missing-result system + assistant + completed",
      raw: `${sys}\n${assistant}\n${completed}`,
      message: "missing successful result",
    },
    {
      name: "missing-result wrapped system + assistant + completed",
      raw: `${queued}\n${sys}\n${assistant}\n${completed}`,
      message: "missing successful result",
    },
    {
      name: "missing-result duplicate exact type key on result",
      raw: `${sys}\n{"type":"other","type":"result","subtype":"success","is_error":false,"result":"ok","structured_output":{"ok":true}}`,
      message: "missing successful result",
    },
    {
      name: "missing-result case-folded TYPE key on result",
      raw: `${sys}\n{"type":"bad","TYPE":"result","subtype":"success","is_error":false,"result":"ok","structured_output":{"ok":true}}`,
      message: "missing successful result",
    },
    // missing-system
    {
      name: "missing-system queued + result",
      raw: `${queued}\n${okResult}`,
      message: "invalid event sequence",
    },
    {
      name: "missing-system queued + other",
      raw: `${queued}\n{"type":"other"}`,
      message: "invalid event sequence",
    },
    {
      name: "missing-system queued + duplicate other/system type",
      raw: `${queued}\n{"type":"other","type":"system"}`,
      message: "invalid event sequence",
    },
    {
      name: "missing-system queued + duplicate system/system type",
      raw: `${queued}\n{"type":"system","type":"system"}`,
      message: "invalid event sequence",
    },
    {
      name: "missing-system queued + completed",
      raw: `${queued}\n${completed}`,
      message: "invalid event sequence",
    },
    // invalid-sequence
    {
      name: "invalid-sequence second result in unwrapped stream",
      raw: `${sys}\n${okResult}\n${okResult}`,
      message: "invalid event sequence",
    },
    {
      name: "invalid-sequence second result in wrapped stream",
      raw: `${queued}\n${sys}\n${okResult}\n${okResult}`,
      message: "invalid event sequence",
    },
    {
      name: "invalid-sequence post-result other event",
      raw: `${queued}\n${sys}\n${okResult}\n{"type":"other"}`,
      message: "invalid event sequence",
    },
    {
      name: "invalid-sequence trailing command_lifecycle queued",
      raw: `${queued}\n${sys}\n${okResult}\n${queued}`,
      message: "invalid event sequence",
    },
    {
      name: "invalid-sequence trailing command_lifecycle started",
      raw: `${queued}\n${sys}\n${okResult}\n${started}`,
      message: "invalid event sequence",
    },
    {
      name: "invalid-sequence trailing command_lifecycle cancelled",
      raw: `${queued}\n${sys}\n${okResult}\n{"type":"command_lifecycle","state":"cancelled"}`,
      message: "invalid event sequence",
    },
    {
      name: "invalid-sequence trailing command_lifecycle missing state",
      raw: `${queued}\n${sys}\n${okResult}\n{"type":"command_lifecycle"}`,
      message: "invalid event sequence",
    },
    {
      name: "invalid-sequence trailing command_lifecycle non-string state",
      raw: `${queued}\n${sys}\n${okResult}\n{"type":"command_lifecycle","state":123}`,
      message: "invalid event sequence",
    },
    {
      name: "invalid-sequence trailing command_lifecycle duplicate state",
      raw: `${queued}\n${sys}\n${okResult}\n{"type":"command_lifecycle","state":"completed","state":"completed"}`,
      message: "invalid event sequence",
    },
    {
      name: "invalid-sequence trailing command_lifecycle conflicting duplicate state",
      raw: `${queued}\n${sys}\n${okResult}\n{"type":"command_lifecycle","state":"queued","state":"completed"}`,
      message: "invalid event sequence",
    },
    // Out-of-phase or malformed leading command_lifecycle and non-strict system -> single-document path
    {
      name: "leading completed command_lifecycle + system + result",
      raw: `${completed}\n${sys}\n${okResult}`,
      message: "expected one result document",
    },
    {
      name: "leading command_lifecycle missing state + system + result",
      raw: `{"type":"command_lifecycle"}\n${sys}\n${okResult}`,
      message: "expected one result document",
    },
    {
      name: "leading command_lifecycle non-string state + system + result",
      raw: `{"type":"command_lifecycle","state":42}\n${sys}\n${okResult}`,
      message: "expected one result document",
    },
    {
      name: "leading command_lifecycle conflicting duplicate state + system + result",
      raw: `{"type":"command_lifecycle","state":"queued","state":"started"}\n${sys}\n${okResult}`,
      message: "expected one result document",
    },
    {
      name: "leading command_lifecycle identical duplicate state + system + result",
      raw: `{"type":"command_lifecycle","state":"queued","state":"queued"}\n${sys}\n${okResult}`,
      message: "expected one result document",
    },
    {
      name: "standalone duplicate other/system type + result",
      raw: `{"type":"other","type":"system"}\n${okResult}`,
      message: "expected one result document",
    },
    {
      name: "standalone duplicate system/system type + result",
      raw: `{"type":"system","type":"system"}\n${okResult}`,
      message: "expected one result document",
    },
    // Malformed JSON inside wrapped stream (mid-stream and trailing after valid wrapped stream)
    {
      name: "mid-stream malformed JSON object after queued + system",
      raw: `${queued}\n${sys}\n{broken`,
      message:
        "invalid character 'b' looking for beginning of object key string",
    },
    {
      name: "mid-stream malformed literal after queued + system",
      raw: `${queued}\n${sys}\nnulx`,
      message: "invalid character 'x' in literal null (expecting 'l')",
    },
    {
      name: "trailing malformed JSON object after valid wrapped stream",
      raw: `${queued}\n${sys}\n${okResult}\n${completed}\n{broken`,
      message:
        "invalid character 'b' looking for beginning of object key string",
    },
    {
      name: "trailing malformed literal after valid wrapped stream",
      raw: `${queued}\n${sys}\n${okResult}\n${completed}\nnulx`,
      message: "invalid character 'x' in literal null (expecting 'l')",
    },
  ];

  for (const item of cases) {
    await t.test(item.name, () => {
      const raw = Buffer.from(item.raw);
      const parsed = parseJsonStream(raw);
      for (const [label, invoke] of [
        ["text/streaming", () => extractProviderOutput("claude", raw)],
        ["text/pre-parsed", () => extractProviderOutput("claude", raw, parsed)],
        ["structured/streaming", () => extractClaudeStructuredOutput(raw)],
        [
          "structured/pre-parsed",
          () => extractClaudeStructuredOutput(raw, parsed),
        ],
      ] as const) {
        assert.throws(invoke, (error) => {
          assert.ok(
            error instanceof ProviderTransportError,
            `${item.name} (${label})`,
          );
          assert.equal(error.message, item.message, `${item.name} (${label})`);
          return true;
        });
      }
    });
  }
});
