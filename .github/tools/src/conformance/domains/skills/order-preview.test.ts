import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { repoRoot } from "../../check.ts";

const skills = path.join(repoRoot(import.meta.dirname), "skills");
function reference(skill: string, name: string): string {
  return readFileSync(
    path.join(skills, skill, "references", name + ".md"),
    "utf8",
  );
}

// Follow the offer and its recording instructions separately. A guard on the
// command alone cannot tell the caller which version the user actually saw.
for (const [phase, route, offer] of [
  ["decompose", "Plan offer", "approval"],
  ["execute", "Intake", "standing-orders"],
  ["execute", "Mid-run", "standing-orders"],
] as const) {
  test(`${phase} ${route} binds consent before recording`, () => {
    const text = reference(phase, offer).replace(/\s+/g, " ");
    const step = text.split(`**${route}.**`)[1]?.split(".")[0] ?? "";
    assert.match(step, /preview.*confirm/i);
    assert.match(
      text,
      /agx flow status --orders.*?show.*?full.*?retain.*?number.*?entry=<hash>.*?before asking/i,
    );
  });
}

for (const [phase, record, held] of [
  ["decompose", "save-and-stage", "logging, staging and handoff"],
  ["execute", "standing-orders", "logging and dependent work"],
] as const) {
  test(`${phase} preserves the first success if the next order moves or changes`, () => {
    const text = reference(phase, record).replace(/\s+/g, " ");
    assert.match(text, /retained .*?<n>.*?--expect-entry <hash>/);
    assert.match(text, /never refresh.*?hash/i);
    assert.ok(
      text.includes(`On refusal stop ${held}. Keep already recorded rows`),
    );
    assert.match(
      text,
      /changed, added or moved pending.*?present.*?confirm.*?new position/i,
    );
    assert.match(
      text,
      /before .*?compare.*?live list.*?presented list.*?local receipts/i,
    );
  });
}

for (const [phase, file] of [
  ["decompose", "save-and-stage"],
  ["execute", "standing-orders"],
  ["execute", "plan-divergence-and-trail"],
  ["execute", "run-template"],
] as const) {
  test(`${file} uses the reviewed number and one matching expectation in every order command`, () => {
    const calls = reference(phase, file).match(
      /agx flow log \w+ order [^`\r\n]+/g,
    );
    assert.ok(calls);
    for (const call of calls) {
      assert.ok(call.startsWith(`agx flow log ${phase} order '<n>' ok `), call);
      assert.deepEqual(call.match(/--expect-entry\s+\S+/g), [
        "--expect-entry '<hash>'",
      ]);
      if (file !== "plan-divergence-and-trail")
        assert.ok(call.endsWith("|| exit $?"), call);
    }
  });
}

test("rule exceptions require confirmation even without a process waiver", () => {
  const main = readFileSync(path.join(skills, "execute/SKILL.md"), "utf8");
  assert.match(main, /Mid-run changes:.*confirm.*diverge.*order/);
  for (const file of [
    "when-to-pause",
    "plan-divergence-and-trail",
    "run-template",
  ]) {
    const text = reference("execute", file).replace(/\s+/g, " ");
    assert.match(text, /confirm.*?order.*?before dependent work/i, file);
  }
});
