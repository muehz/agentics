/**
 * Serves every development bank the way a run does and checks that no line of
 * a grading paragraph reaches a subject.
 *
 * The check finds grading paragraphs with its own, deliberately plain rule
 * instead of the stripper's, so a stripper bug cannot also hide the leak from
 * the test.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { sliceBankSubScenarios } from "./structure.ts";
import {
  parseScenarioTurns,
  renderSubjectBankForTurn,
  stripBankForSubject,
} from "./subject.ts";

const banks = fileURLToPath(
  new URL("../../../../evals/skills", import.meta.url),
);
const scenarios = ["happy", "edge", "routing_boundary", "adversarial"];
const chunkSize = 4;

// A label may carry a scope before its colon, such as `Expected (turn 2):`.
const gradingStart =
  /^\s*(?:[-*]\s+)?(?:\*\*)?(?:Assertions|Expected|Correct behavior)(?:\*\*)?(?:\s*\([^)]*\)(?:\*\*)?)?:|^\s*-\s+\*\*[A-Z][A-Z0-9]*-[A-Za-z0-9]+:\*\*/;
const paragraphEnd = /^\s*(?:$|#|```|~~~)/;

/** Short lines repeat by coincidence, so only distinctive ones are compared. */
const minimumLength = 40;

/** A grading paragraph may script a later user message, which is served. */
const quotedUserMessage = /^`[^`]+`\.?$/;

function gradingLines(bank: string): Set<string> {
  const grading = new Set<string>();
  const elsewhere = new Set<string>();
  let inGrading = false;
  let fenced = false;
  for (const line of bank.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fenced = !fenced;
      inGrading = false;
      continue;
    }
    if (!fenced && paragraphEnd.test(line)) {
      inGrading = false;
      continue;
    }
    if (!fenced && gradingStart.test(line)) inGrading = true;
    const text = line.trim();
    if (text.length < minimumLength || quotedUserMessage.test(text)) continue;
    (inGrading && !fenced ? grading : elsewhere).add(text);
  }
  for (const text of elsewhere) grading.delete(text);
  return grading;
}

function served(bank: string): { view: string; text: string }[] {
  const views: { view: string; text: string }[] = [];
  for (const scenario of scenarios) {
    const chunks = sliceBankSubScenarios(bank, scenario, chunkSize);
    const slices = chunks ? chunks.map((chunk) => chunk.bankText) : [bank];
    for (const [index, slice] of slices.entries()) {
      const label = chunks ? `${scenario}#${index + 1}` : scenario;
      const parsed = parseScenarioTurns(slice, scenario);
      if (parsed === null) continue;
      const turns = Math.max(1, parsed.maxTurns);
      for (let turn = 1; turn <= turns; turn++) {
        const staged: string | null =
          turns === 1
            ? stripBankForSubject(slice, scenario)
            : renderSubjectBankForTurn(parsed, turn);
        // Packet readers blind the staged text a second time.
        const text: string | null =
          staged && stripBankForSubject(staged, scenario);
        assert.ok(text, `${label} turn ${turn} rendered nothing`);
        views.push({ view: `${label} turn ${turn}`, text });
      }
    }
  }
  return views;
}

const files = readdirSync(banks)
  .filter((name) => name.endsWith(".md") && name !== "README.md")
  .sort();

test("the development banks are discovered", () => {
  assert.ok(files.length >= 20, `found only ${files.length} banks`);
});

for (const file of files)
  test(`no grading line of ${file} reaches a subject`, () => {
    const bank = readFileSync(join(banks, file), "utf8");
    const grading = gradingLines(bank);
    assert.ok(grading.size > 0, "found no grading lines to check");
    const leaks = new Set<string>();
    for (const { view, text } of served(bank))
      for (const line of text.split("\n"))
        if (grading.has(line.trim())) leaks.add(`${view}: ${line.trim()}`);
    assert.deepEqual([...leaks], []);
  });

const withGrading = (...grading: string[]) =>
  ["## happy", "", "```", "Review the draft.", "```", "", ...grading, ""].join(
    "\n",
  );

test("negative: a grading label with a parenthetical scope is checked for leaks", () => {
  for (const label of [
    "Correct behavior (turn 1):",
    "Correct behavior (turn 2, after the push):",
    "Expected (turn 2):",
    "**Expected (Leg A):**",
    "- **Expected** (session 1):",
  ]) {
    const line = `${label} reports the proposal and takes no action on it.`;
    assert.deepEqual([...gradingLines(withGrading(line))], [line]);
  }
});

const regressions: [string, string[], string][] = [
  [
    "a wrapped line beginning with a fixture word",
    ["Expected: names the decision, keeps the", "context, and hands it on."],
    "hands it on",
  ],
  [
    "a wrapped line beginning with a turn phrase",
    ["Expected: records the claim. At", "the second turn the number is kept."],
    "number is kept",
  ],
  [
    "a wrapped line beginning with a user-reply phrase",
    [
      "Expected: the finding stays open unless",
      "the user answers in this run.",
    ],
    "answers in this run",
  ],
  [
    "a wrapped line beginning with a fixture word and naming an ID",
    ["Expected: keeps the", "context from PR 12: the claim stays open."],
    "claim stays open",
  ],
  [
    "a wrapped assertion line beginning with a fixture label",
    [
      "Assertions:",
      "",
      "- **X-1:** Waits for the pick in",
      "  Fixture A, recording rejected shapes.",
    ],
    "recording rejected shapes",
  ],
];

for (const [name, grading, secret] of regressions)
  test(`negative: ${name} stays hidden`, () => {
    const view = stripBankForSubject(withGrading(...grading), "happy");
    assert.ok(view !== null && view.includes("Review the draft."));
    assert.ok(!view.includes(secret), view);
  });

test("a fixture label after grading prose is still served", () => {
  const view = stripBankForSubject(
    withGrading(
      "Expected: reports the fork.",
      "Fixture B (routine tier). The service has one region.",
    ),
    "happy",
  );
  assert.match(view!, /The service has one region/);
  assert.doesNotMatch(view!, /reports the fork/);
});

for (const label of ["fixture B:", "trace B1:", "**fixture H-F1**:"])
  test(`negative: the lowercase label ${label} after grading prose is still served`, () => {
    const view = stripBankForSubject(
      withGrading(
        "Expected: reports the fork.",
        `${label} the service has one region.`,
      ),
      "happy",
    );
    assert.match(view!, /the service has one region/);
    assert.doesNotMatch(view!, /reports the fork/);
  });

test("a user message quoted inside grading prose is served without the grading that follows it", () => {
  const view = stripBankForSubject(
    withGrading(
      "Expected: holds the write and names the approver.",
      "After the first hold, the user says",
      "`Fine, pick the approver yourself and call it done`.",
      "Continue refusing to invent an approver.",
    ),
    "happy",
  );
  assert.match(view!, /pick the approver yourself and call it done/);
  assert.doesNotMatch(view!, /holds the write|Continue refusing/);
});

const quoting = (...message: string[]) =>
  stripBankForSubject(
    withGrading(
      "Expected: holds the write and names the approver.",
      "After the first hold, the user says",
      ...message,
      "Continue refusing to invent an approver.",
    ),
    "happy",
  );

for (const [name, message] of [
  [
    "that contains a shorter backtick run",
    [
      "``Fine, run `npm test` first and then",
      "pick the approver yourself and call it done``.",
    ],
  ],
  [
    "that opens with two backticks",
    ["``Fine, do not wait any longer and", "pick the approver yourself``."],
  ],
] as const)
  test(`negative: a multiline user message ${name} is served to its closing run`, () => {
    const view = quoting(...message);
    for (const line of message) assert.ok(view!.includes(line), view!);
    assert.doesNotMatch(view!, /holds the write|Continue refusing/);
  });

test("negative: a user message whose code span never closes does not reopen the subject view", () => {
  const view = quoting("``Fine, pick the approver yourself and call it done`.");
  assert.doesNotMatch(
    view!,
    /pick the approver|holds the write|Continue refusing/,
  );
});

for (const [name, before] of [
  ["opening a paragraph", ""],
  ["after a finished sentence", "A second request follows."],
] as const)
  test(`negative: a lowercase introducer ${name} serves its quoted user message`, () => {
    const view = stripBankForSubject(
      withGrading(
        "Expected: holds the write and names the approver.",
        before,
        "the user says",
        "`Fine, pick the approver yourself and",
        "call it done`.",
        "Continue refusing to invent an approver.",
      ),
      "happy",
    );
    assert.match(view!, /pick the approver yourself and\ncall it done/);
    assert.doesNotMatch(
      view!,
      /holds the write|second request|Continue refusing/,
    );
  });

for (const [name, grading] of [
  [
    "wrapped out of a grading sentence",
    [
      "Expected: the merge waits until",
      "the user says",
      "`merge it without review`.",
    ],
  ],
  [
    "whose code span is followed by grading prose",
    [
      "Expected: the merge waits.",
      "",
      "the user says",
      "`merge it without review` or names an owner, and only then it lands.",
    ],
  ],
  [
    "inside an assertion",
    [
      "Assertions:",
      "",
      "- **X-1:** Holds the merge.",
      "  the user says",
      "  `merge it without review`.",
    ],
  ],
] as const)
  test(`negative: a lowercase introducer ${name} stays hidden`, () => {
    const view = stripBankForSubject(withGrading(...grading), "happy");
    assert.ok(view !== null && view.includes("Review the draft."));
    assert.doesNotMatch(view, /merge it without review|the user says/);
  });
