import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { extractProviderOutput } from "./response-core.ts";
import { ProviderTransportError } from "./types.ts";

type Row = {
  name: string;
  kind: "malformed" | "ambiguous" | "unexpected-field";
  lane: string;
  raw: string;
  final?: string;
  error?: string;
  warnings?: string[];
  /** The same stream with its unknown fields removed. */
  without?: string;
};

function parse(row: Row, raw: string) {
  return extractProviderOutput(row.lane, Buffer.from(raw, "utf8"));
}

test("negative: synthetic provider streams replay through the real parser", async (t) => {
  const rows = JSON.parse(
    readFileSync(
      new URL("./fixtures/synthetic-cases/response.json", import.meta.url),
      "utf8",
    ),
  ) as Row[];
  // An exact count keeps an emptied or truncated file from passing with no replays.
  assert.equal(rows.length, 10);
  assert.equal(new Set(rows.map((row) => row.name)).size, rows.length);
  assert.deepEqual([...new Set(rows.map((row) => row.kind))].sort(), [
    "ambiguous",
    "malformed",
    "unexpected-field",
  ]);
  for (const row of rows)
    await t.test(row.name, () => {
      assert.notEqual(
        row.final === undefined,
        row.error === undefined,
        "a row states exactly one of final or error",
      );
      assert.equal(
        row.without !== undefined,
        row.kind === "unexpected-field",
        "without belongs to every unexpected-field row and no other",
      );
      if (row.error !== undefined) {
        assert.throws(
          () => parse(row, row.raw),
          (error) => {
            assert.ok(error instanceof ProviderTransportError);
            assert.equal(error.message, row.error);
            return true;
          },
        );
        return;
      }
      const actual = parse(row, row.raw);
      assert.deepEqual(actual.final, Buffer.from(row.final!, "utf8"));
      assert.deepEqual(actual.warnings, row.warnings ?? []);
      if (row.without !== undefined) {
        assert.notEqual(row.without, row.raw);
        assert.deepEqual(actual, parse(row, row.without));
      }
    });
});
