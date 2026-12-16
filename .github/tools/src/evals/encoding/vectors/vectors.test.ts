import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const minimums = {
  "json-read.json": 1100,
  "json-encode.json": 40,
  "text.json": 26,
  "time.json": 20,
};

for (const [file, minimum] of Object.entries(minimums)) {
  test(`${file} contains Go vectors`, () => {
    const rows = JSON.parse(
      readFileSync(new URL(file, import.meta.url), "utf8"),
    ) as Record<string, unknown>[];
    assert.ok(Array.isArray(rows));
    assert.ok(
      rows.length >= minimum,
      `${file} holds ${rows.length} cases, expected at least ${minimum}`,
    );
    if (file === "json-encode.json") {
      for (const row of rows) {
        for (const key of ["value", "marshal", "encode"])
          assert.ok(key in row, `${file} missing ${key}`);
      }
    }
    if (file === "json-read.json") {
      for (const row of rows) {
        assert.equal(typeof row.name, "string");
        assert.ok(
          typeof row.base64 === "string" ||
            (typeof row.repeat === "object" && row.repeat !== null),
        );
        assert.ok(row.expected === null || typeof row.expected === "string");
        if (row.expected === null)
          assert.ok(
            "value" in row ||
              "repeat" in row ||
              typeof row.decodeError === "string",
          );
      }
    }
  });
}
