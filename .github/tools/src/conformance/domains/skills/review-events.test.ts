import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { repoRoot } from "../../check.ts";

const root = repoRoot(import.meta.dirname);
function reference(name: string): string {
  const [skill, file] = name.split("/");
  assert.ok(skill && file);
  return readFileSync(
    path.join(root, "skills", skill, "references", file + ".md"),
    "utf8",
  );
}

test("wave instructions require both review events alongside round and blocked seconds", () => {
  const fields = reference("execute/wave-execution").match(
    /one `review` row with ([^.]+)/,
  )?.[1];
  assert.ok(fields);
  assert.deepEqual(fields.match(/`\w+`/g), [
    "`kind`",
    "`dispatched`",
    "`returned`",
    "`round`",
    "`blocked`",
  ]);
});

const templates = {
  "spec/draft-writing": 1,
  "decompose/step-procedures": 1,
  "decompose/save-and-stage": 2,
  "decompose/worked-examples": 1,
  "execute/aggregate-wave-review": 1,
  "execute/controller-example": 8,
  "execute/run-template": 4,
  "execute/fix-entry": 1,
  "execute/plan-divergence-and-trail": 1,
  "execute/flow-evidence": 1,
};

for (const [name, count] of Object.entries(templates)) {
  test(`${name} supplies one ordered event pair per review`, () => {
    const rows = reference(name)
      .split("\n")
      .filter((line) => line.includes("dispatched="));
    assert.equal(rows.length, count);
    for (const row of rows) {
      const pair = row.match(
        /kind=\S+ dispatched=(\S+) returned=(\S+) round=\S+ blocked=\S+/,
      );
      assert.ok(pair, row);
      assert.equal(row.match(/dispatched=/g)?.length, 1);
      assert.equal(row.match(/returned=/g)?.length, 1);
      const [, start, end] = pair;
      assert.ok(start && end);
      if (name.endsWith("example") || name.endsWith("examples")) {
        for (const time of [start, end]) {
          assert.match(time, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
        }
        assert.ok(Date.parse(end) >= Date.parse(start));
      } else if (row.startsWith("agx flow log execute")) {
        assert.deepEqual([start, end], ["$dispatched", "$returned"]);
        assert.match(row, /blocked=\$sec"/);
      } else {
        assert.deepEqual([start, end], ["<start>", "<end>"]);
      }
    }
  });
}

test("delayed parallel packet returns replay with original times and blocked seconds", () => {
  const example = reference("execute/controller-example");
  const template = reference("execute/run-template").match(
    /"(kind=packet [^"]+)"/,
  )?.[1];
  assert.ok(template);
  const rows = [
    ...example.matchAll(/\| (ok|failed) \| [^|]+ \| (kind=packet [^|]+) \|/g),
  ].slice(0, 2);
  assert.deepEqual(
    rows.map((row) => row[1]),
    ["ok", "failed"],
  );
  let latency = 0;
  let blocked = 0;
  for (const [, , evidence] of rows) {
    assert.ok(evidence);
    const result = Object.fromEntries(
      evidence.split(" ").map((pair) => pair.split("=")),
    );
    latency +=
      (Date.parse(result.returned) - Date.parse(result.dispatched)) / 1000;
    blocked += Number(result.blocked);
    for (const writeTime of ["09:00:30", "09:01:00"]) {
      const bindings: Record<string, string> = {
        ts: "2026-11-14T" + writeTime + "Z",
        dispatched: result.dispatched,
        returned: result.returned,
        sec: result.blocked,
      };
      assert.equal(
        template.replace(
          /\$(\w+)/g,
          (_, key) => bindings[key] ?? assert.fail(key),
        ),
        evidence,
      );
    }
  }
  assert.equal(latency, 18);
  assert.equal(blocked, 12);
});
