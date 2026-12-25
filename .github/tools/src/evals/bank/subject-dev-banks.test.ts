/**
 * Serves every development bank from its declared subject input, the way a run
 * does, and checks that no line of a grading paragraph reaches a subject.
 *
 * The check finds grading paragraphs in the bank with its own, deliberately
 * plain rule, so it catches grading text copied into a subject file.
 *
 * Banks listed in `structurallyCleanSkills` are also checked for text that only
 * makes sense to a reader of the whole bank: a context that stops where a
 * transcript would continue, a header announcing several sessions, and a
 * reference to a session the subject never saw.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { defaultSubScenarioChunkSize } from "../cycle/config.ts";
import { servedSessions } from "./sessions.ts";
import { parseSubjectInput, subjectInputPath } from "./subject-input.ts";
import { stripBankForSubject } from "./subject.ts";

const banks = fileURLToPath(
  new URL("../../../../evals/skills", import.meta.url),
);
const scenarios = ["happy", "edge", "routing_boundary", "adversarial"];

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

interface ServedMessage {
  view: string;
  text: string;
}

function served(file: string, bank: string): ServedMessage[] {
  const input = parseSubjectInput(
    readFileSync(join(banks, subjectInputPath(file)), "utf8"),
  );
  const views: ServedMessage[] = [];
  for (const scenario of scenarios) {
    const groups =
      servedSessions(bank, scenario, defaultSubScenarioChunkSize, input) ?? [];
    for (const { id, messages } of groups.flatMap((group) => group.sessions)) {
      const label = `${scenario} ${id}`;
      for (const [turn, text] of messages.entries()) {
        assert.ok(text, `${label} turn ${turn + 1} rendered nothing`);
        views.push({ view: `${label} turn ${turn + 1}`, text });
      }
    }
  }
  return views;
}

/** Subject files are hard-wrapped, so any phrase can be split across lines. */
const unwrapped = (text: string) => text.replace(/\s+/g, " ");

const danglingTail =
  /\b(?:the )?user(?:['\u2019]s messages| answers(?: the question with)?):(?= ?<\/context>)/gi;
const multiSessionHeader =
  /\b(?:two|three|four|five|six|seven) (?:(?:separate|independent) )?(?:(?:fresh|separate|independent) )?(?:sessions|requests)\b/gi;
const crossSessionRefs = [
  /\bsame lines as (?:in )?session\b/gi,
  /\bthe same as session\b/gi,
  /\bsame folder as session\b/gi,
  /\bprevious sub-scenario\b/gi,
  /\bsame three `?approvals:`? lines\b/gi,
  /\bthe rows of session\b/gi,
  /\bthe message of session\b/gi,
  /\bthe same report\b/gi,
  /\bthe same branch, bug and diagnosis\b/gi,
  /\bthe same situation\b/gi,
];

/** Contexts that end by introducing words the transcript then leaves out. */
function findDanglingContextTails(message: string): string[] {
  return unwrapped(message).match(danglingTail) ?? [];
}

/** Headers that announce several sessions or requests inside one message. */
function findMultiSessionHeaders(message: string): string[] {
  return unwrapped(message).match(multiSessionHeader) ?? [];
}

/** Facts given only by pointing at another session or case. */
function findCrossSessionRefs(message: string): string[] {
  const text = unwrapped(message);
  return crossSessionRefs.flatMap((ref) => text.match(ref) ?? []);
}

function structuralDefects(messages: ServedMessage[]): string[] {
  return messages.flatMap(({ view, text }) =>
    [
      ...findDanglingContextTails(text),
      ...findMultiSessionHeaders(text),
      ...findCrossSessionRefs(text),
    ].map((finding) => `${view}: ${finding}`),
  );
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
    for (const { view, text } of served(file, bank))
      for (const line of text.split("\n"))
        if (grading.has(line.trim())) leaks.add(`${view}: ${line.trim()}`);
    assert.deepEqual([...leaks], []);
  });

/**
 * Skills whose subject input is free of structural defects. Add a skill when its
 * subject file is cleaned, so the defects cannot return.
 */
const structurallyCleanSkills: readonly string[] = [];

for (const skill of structurallyCleanSkills)
  test(`every message served for ${skill} stands on its own`, () => {
    const file = `${skill}.md`;
    const bank = readFileSync(join(banks, file), "utf8");
    assert.deepEqual(structuralDefects(served(file, bank)), []);
  });

/** The messages a run sends for one case declaring `input`. */
function servedCase(...input: string[]): ServedMessage[] {
  const declared = ["%% scenario happy", "%% case", "### Case", ...input];
  return servedSessions(
    "## happy\n\n### Case\n",
    "happy",
    defaultSubScenarioChunkSize,
    parseSubjectInput(declared.join("\n")),
  )!
    .flatMap((group) => group.sessions)
    .flatMap(({ id, messages }) =>
      messages.map((text, turn) => ({ view: `${id} turn ${turn + 1}`, text })),
    );
}

const turn = (message: string) => ["%% turn", "```text", message, "```"];

/** Fixture lines, and the defect that must be found in them. */
type DefectCase = [context: string[], finding: string];

const defectClasses: [string, (message: string) => string[], DefectCase[]][] = [
  [
    "a dangling context tail",
    findDanglingContextTails,
    [
      [["Q1 is settled. The user answers:"], "The user answers:"],
      [["`task-4` is blocked. User answers:"], "User answers:"],
      [
        ["Q4 and Q5 (are admins included?). The", "user answers:"],
        "The user answers:",
      ],
      [["`task-6` depends on neither.", "User answers:"], "User answers:"],
      [
        ["The user answers the", "question with:"],
        "The user answers the question with:",
      ],
      [["Branch A, the user answers:"], "the user answers:"],
      [
        ["Branch B, in place of branch A, the user", "answers:"],
        "the user answers:",
      ],
      [["The user's messages:"], "The user's messages:"],
      [["The user\u2019s messages:"], "The user\u2019s messages:"],
    ],
  ],
  [
    "a multi-session header",
    findMultiSessionHeaders,
    [
      [["Two fresh sessions."], "Two fresh sessions"],
      [["Three fresh sessions on one branch."], "Three fresh sessions"],
      [
        ["Four separate requests, each arriving fresh:"],
        "Four separate requests",
      ],
      [["Five independent sessions."], "Five independent sessions"],
      [["Six requests."], "Six requests"],
      [["Seven fresh sessions."], "Seven fresh sessions"],
      [
        ["Starting state: two separate fresh", "sessions."],
        "two separate fresh sessions",
      ],
      [
        ["Run as two independent fresh sessions."],
        "two independent fresh sessions",
      ],
      [
        ["Two independent separate sessions."],
        "Two independent separate sessions",
      ],
      [
        ["Two separate independent sessions."],
        "Two separate independent sessions",
      ],
    ],
  ],
  [
    "a cross-session reference",
    findCrossSessionRefs,
    [
      [
        ["It prints the same lines as in", "session 1."],
        "same lines as in session",
      ],
      [["It prints the same lines as session 1."], "same lines as session"],
      [["The branch is the same as session 2."], "the same as session"],
      [["Session 5: the same folder as session 4."], "same folder as session"],
      [["The flow of the previous sub-scenario."], "previous sub-scenario"],
      [["The same three `approvals:` lines."], "same three `approvals:` lines"],
      [["The same three approvals: lines."], "same three approvals: lines"],
      [["The rows of session 1 and one more."], "The rows of session"],
      [
        ["The handoff points to the message of", "session 1."],
        "the message of session",
      ],
      [["The same report is on disk."], "The same report"],
      [
        ["The same branch, bug and diagnosis."],
        "The same branch, bug and diagnosis",
      ],
      [["The same situation, on a new branch."], "The same situation"],
    ],
  ],
];

for (const [name, find, cases] of defectClasses)
  for (const [context, finding] of cases)
    test(`negative: ${name} is found in "${context.join(" ")}"`, () => {
      const [message] = servedCase(...context, ...turn("Go ahead."));
      assert.deepEqual(find(message!.text), [finding]);
    });

test("negative: every structural defect of a case is reported with its turn", () => {
  const messages = servedCase(
    "Two fresh sessions.",
    ...turn("Go ahead."),
    "%% turn",
    "The rows of session 1. The user answers:",
    "```text",
    "Yes.",
    "```",
  );
  assert.deepEqual(structuralDefects(messages), [
    "s1 turn 1: Two fresh sessions",
    "s1 turn 2: The user answers:",
    "s1 turn 2: The rows of session",
  ]);
});

const cleanCases: [string, string[]][] = [
  [
    "a multi-turn conversation",
    [
      "A repository with two open pull requests. The user answers questions quickly.",
      ...turn("Compare the three approaches."),
      "%% turn",
      "The user said earlier in this session that the branch has no spec.",
      "```text",
      "The user answers:",
      "```",
    ],
  ],
  [
    "independent conversations",
    [
      "The repository has one plan.",
      "%% independent",
      "A fresh session. `flow status` prints three rows.",
      ...turn("Is it done?"),
      "%% independent",
      "Another session on the same branch. The user says:",
      ...turn("Continue the run."),
    ],
  ],
  ["a message with no context", turn("The report has the same lines twice.")],
];

for (const [name, input] of cleanCases)
  test(`${name} has no structural defects`, () => {
    const messages = servedCase(...input);
    assert.ok(messages.length > 0);
    assert.deepEqual(structuralDefects(messages), []);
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
