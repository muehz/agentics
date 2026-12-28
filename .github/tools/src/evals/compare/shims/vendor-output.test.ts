import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeByteString } from "../../encoding/byte-string.ts";
import {
  extractClaudeStructuredOutput,
  extractProviderOutput,
} from "../../provider/response-core.ts";

// Codex opens every `exec --json` run with its thread id, which a later turn
// resumes by. The recorded Go rows predate that line.
const threadStarted = '{"type":"thread.started","thread_id":"thread-0"}\n';

test("Codex starts distinct persistent threads and resumes the requested one", async () => {
  const { encodeVendorOutput } = await import("./vendor-output.ts");
  function thread(index: number, ...args: string[]) {
    const raw = encodeVendorOutput(
      "codex",
      "done",
      ["exec", ...args, "-"],
      index,
    );
    return JSON.parse(raw.toString().split("\n")[0]!).thread_id;
  }
  const first = thread(0);
  const second = thread(1);
  assert.notEqual(first, second);
  assert.equal(thread(2, "resume", first), first);
  assert.equal(thread(3, "resume", second), second);
});

type Row = {
  Name: string;
  Lane: string;
  Text: string;
  Output: string;
  Decoded: string;
  Args: string[] | null;
  Structured: boolean;
  Blank: boolean;
};

test("negative: unknown vendor lane fails deterministically", async () => {
  const { encodeVendorOutput } = await import("./vendor-output.ts");
  assert.throws(() => encodeVendorOutput("unknown", "x", []), {
    message: "unsupported provider",
  });
});

test("negative: recorded envelope bytes preserve vendor field values", async (t) => {
  const { encodeVendorOutput } = await import("./vendor-output.ts");
  const basic = 'a "quoted" é\nline <&>';
  const quoted = '"a \\"quoted\\" é\\nline \\u003c\\u0026\\u003e"';
  const fixtures = [
    [
      "claude",
      `{"type":"result","subtype":"success","is_error":false,"result":${quoted}}`,
    ],
    [
      "codex",
      `{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":${quoted}}}\n{"type":"turn.completed"}\n`,
    ],
    [
      "copilot",
      `{"type":"assistant.message","id":"message-id","parentId":"previous-event-id","data":{"content":${quoted}}}\n{"type":"result","exitCode":0}\n`,
    ],
  ] as const;
  for (const [lane, expected] of fixtures)
    await t.test(lane, () => {
      const output = encodeVendorOutput(lane, basic, []);
      assert.deepEqual(
        output,
        Buffer.from((lane === "codex" ? threadStarted : "") + expected),
      );
      assert.deepEqual(
        extractProviderOutput(lane, output).final,
        Buffer.from(basic),
      );
    });

  await t.test("invalid byte replacement", () => {
    const source = decodeByteString(Buffer.from([0xff]));
    const output = encodeVendorOutput("claude", source, []);
    assert.deepEqual(
      output,
      Buffer.from(
        '{"type":"result","subtype":"success","is_error":false,"result":"�"}',
      ),
    );
    assert.deepEqual(
      extractProviderOutput("claude", output).final,
      Buffer.from("�"),
    );
  });
  await t.test("noncanonical fragments combine as UTF-8", () => {
    const source = String.fromCharCode(0xdcc3, 0xdca9);
    const output = encodeVendorOutput("claude", source, []);
    assert.deepEqual(
      output,
      Buffer.from(
        '{"type":"result","subtype":"success","is_error":false,"result":"é"}',
      ),
    );
    assert.deepEqual(
      extractProviderOutput("claude", output).final,
      Buffer.from("é"),
    );
  });
  await t.test("structured raw bytes and Go whitespace", () => {
    const source = '\u0085 { "a":1, "a":2 } \u0085';
    const output = encodeVendorOutput("claude", source, ["--json-schema"]);
    assert.deepEqual(
      output,
      Buffer.from(
        '{"type":"result","subtype":"success","is_error":false,"result":"\u0085 { \\"a\\":1, \\"a\\":2 } \u0085","structured_output":{ "a":1, "a":2 }}',
      ),
    );
    assert.deepEqual(
      extractClaudeStructuredOutput(output),
      Buffer.from('{ "a":1, "a":2 }'),
    );
  });
  await t.test("Go whitespace-only answer remains rejected", () => {
    const output = encodeVendorOutput("codex", "\u0085 \t", []);
    assert.deepEqual(
      output,
      Buffer.from(
        threadStarted +
          '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"\u0085 \\t"}}\n{"type":"turn.completed"}\n',
      ),
    );
    assert.throws(() => extractProviderOutput("codex", output));
  });
});

function readRecordedRows(): Row[] {
  const { rows } = JSON.parse(
    readFileSync(
      new URL("./fixtures/vendor-output-go.json", import.meta.url),
      "utf8",
    ),
  ) as { rows: Row[] };
  return rows;
}

test("negative: vendor output equals Go fixture bytes and round trips", async (t) => {
  const rows = readRecordedRows();
  assert.equal(rows.length, 21);
  const quoted = '"a \\"quoted\\" é\\nline \\u003c\\u0026\\u003e"';
  const frozen = new Map<string, string>([
    [
      "frozen-claude",
      `{"type":"result","subtype":"success","is_error":false,"result":${quoted}}`,
    ],
    [
      "frozen-codex",
      `{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":${quoted}}}\n{"type":"turn.completed"}\n`,
    ],
    [
      "frozen-copilot",
      `{"type":"assistant.message","id":"message-id","parentId":"previous-event-id","data":{"content":${quoted}}}\n{"type":"result","exitCode":0}\n`,
    ],
    [
      "frozen-invalid",
      '{"type":"result","subtype":"success","is_error":false,"result":"�"}',
    ],
    [
      "frozen-fragments",
      '{"type":"result","subtype":"success","is_error":false,"result":"é"}',
    ],
    [
      "structured-duplicate",
      '{"type":"result","subtype":"success","is_error":false,"result":"\u0085 { \\"a\\":1, \\"a\\":2 } \u0085","structured_output":{ "a":1, "a":2 }}',
    ],
    [
      "blank-space",
      '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"\u0085 \\t"}}\n{"type":"turn.completed"}\n',
    ],
  ]);
  for (const [name, bytes] of frozen) {
    const row = rows.find((candidate) => candidate.Name === name);
    assert.ok(row, name);
    assert.deepEqual(
      Buffer.from(row.Output, "base64"),
      Buffer.from(bytes),
      name,
    );
  }
  for (const row of rows)
    await t.test(row.Name, async () => {
      const { encodeVendorOutput } = await import("./vendor-output.ts");
      const text =
        row.Name === "lone-surrogate"
          ? "\ud800"
          : decodeByteString(Buffer.from(row.Text, "base64"));
      const actual = encodeVendorOutput(row.Lane, text, row.Args ?? []);
      assert.deepEqual(
        actual,
        Buffer.concat([
          Buffer.from(row.Lane === "codex" ? threadStarted : ""),
          Buffer.from(row.Output, "base64"),
        ]),
      );
      if (row.Blank)
        assert.throws(() => extractProviderOutput(row.Lane, actual));
      else
        assert.deepEqual(
          extractProviderOutput(row.Lane, actual).final,
          Buffer.from(row.Decoded, "base64"),
        );
      if (row.Structured) {
        const object = Buffer.from(row.Text, "base64");
        if (row.Name === "structured-invalid-utf8")
          assert.deepEqual(extractClaudeStructuredOutput(actual), object);
        if (row.Name === "structured-duplicate")
          assert.deepEqual(
            extractClaudeStructuredOutput(actual),
            Buffer.from('{ "a":1, "a":2 }'),
          );
      }
    });
});
