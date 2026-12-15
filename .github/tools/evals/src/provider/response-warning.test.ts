import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { extractProviderOutput } from "./response-core.ts";

const inputs = ["", "oops", "oops: ", ": ", "oops: : ", " trailing "];
const expected = [
  "recovered provider error",
  "recovered provider error: oops",
  "recovered provider error: oops",
  "recovered provider error: ",
  "recovered provider error: oops: ",
  "recovered provider error:  trailing ",
];
function parse(message: string): string[] {
  const raw = `${JSON.stringify({ type: "error", message })} ${JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "yes" } })} {"type":"turn.completed"}`;
  return extractProviderOutput("codex", Buffer.from(raw)).warnings;
}
test("negative: recovered warning strips exactly one trailing colon-space", () => {
  for (const [i, value] of inputs.entries())
    assert.deepEqual(parse(value), [expected[i]]);
});
test(
  "negative: recovered warnings match recorded Go",
  {
    skip:
      process.platform !== "win32"
        ? "recorded Go response cases are Windows-only"
        : false,
    timeout: 120_000,
  },
  () => {
    const oracle = JSON.parse(
      readFileSync(
        new URL(
          "./fixtures/recorded-cases/response-warning.win32.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as Record<string, string[]>;
    for (const value of inputs) assert.deepEqual(parse(value), oracle[value]);
  },
);
