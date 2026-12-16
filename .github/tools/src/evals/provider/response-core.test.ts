import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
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
  {
    skip:
      process.platform !== "win32"
        ? "recorded Go response cases are Windows-only"
        : false,
    timeout: 120_000,
  },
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
