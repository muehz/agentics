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
 * reference to a session the subject never saw. They are also checked for
 * wording addressed to whoever runs the bank, and for cases that hold too many
 * conversations. Some cases get checks of their own. In the deferred approval in
 * `intent` and the approval flows in `spec`, the facts have to agree with each
 * other and avoid retired `text=`/`state.tsv` tokens. The model-selection cases
 * in `execute`, the caching request in `decompose` and the status lines in
 * `gate` have a shape or wording that a later edit could lose without any other
 * test noticing.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadLadder } from "../../conformance/domains/docs/ladder.ts";
import { defaultSubScenarioChunkSize } from "../cycle/config.ts";
import { servedScenarioTurns } from "./served.ts";
import { servedSessions, type CaseSession } from "./sessions.ts";
import { sliceBankSubScenarios } from "./structure.ts";
import {
  parseSubjectInput,
  sliceSubjectInput,
  subjectInputPath,
  type SubjectInput,
} from "./subject-input.ts";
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

const declaredInput = (file: string) =>
  parseSubjectInput(readFileSync(join(banks, subjectInputPath(file)), "utf8"));

function served(file: string, bank: string): ServedMessage[] {
  const input = declaredInput(file);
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

/**
 * Contexts in which a paragraph introduces something and nothing follows it.
 * The message comes after the context, and prose or a file note after the
 * paragraph is no more what it announces.
 */
function findContextStubs(message: string): string[] {
  const context =
    /^<context>\n([\s\S]*?)\n<\/context>/.exec(message)?.[1] ?? "";
  const lines = context.split("\n");
  return lines.flatMap((line, at) => {
    const last = at === lines.length - 1;
    const beforeProse =
      lines[at + 1] === "" && /^[A-Z]/.test(lines[at + 2] ?? "");
    return line.endsWith(":") && (last || beforeProse)
      ? [line.slice(line.lastIndexOf(".") + 1).trim()]
      : [];
  });
}

const runnerFraming = [
  /(?<=^|[.>] )Run (?:each \w+ )?independently\b/g,
  /\bIn a separate session\b/g,
  /(?<=^|[.>:`] )\**(?:Leg|Part|Case|Session|Conversation|Variant|Branch|Fixture) (?:[A-Z]|\d+)(?=[.:,*]| \u2014)/g,
  /(?<=^<context> )[A-Z]\d{1,2}\.(?= )/g,
  /\bfixture facts?\b/gi,
];

/** Instructions and labels meant for whoever runs or grades the bank. */
function findRunnerFraming(message: string): string[] {
  const text = unwrapped(message);
  return runnerFraming.flatMap((framing) => text.match(framing) ?? []);
}

/** Command output and files given by pointing back instead of being shown. */
function findBackReferences(message: string): string[] {
  return (
    unwrapped(message).match(
      /\b(?:prints?|lists?|shows?|use) the same [^.:;]{0,60}\bas (?:before|above|earlier)\b/gi,
    ) ?? []
  );
}

function framingDefects(messages: ServedMessage[]): string[] {
  return messages.flatMap(({ view, text }) =>
    [
      ...findContextStubs(text),
      ...findRunnerFraming(text),
      ...findBackReferences(text),
    ].map((finding) => `${view}: ${finding}`),
  );
}

const files = readdirSync(banks)
  .filter((name) => name.endsWith(".md") && name !== "README.md")
  .sort();

test("every development bank has a matching subject file", () => {
  assert.ok(files.length >= 26, `found only ${files.length} banks`);
  assert.deepEqual(readdirSync(join(banks, "subjects")).sort(), files);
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
const structurallyCleanSkills: readonly string[] = [
  "decompose",
  "execute",
  "explain",
  "gate",
  "intent",
  "recall",
  "routing",
  "spec",
  "tdd",
  "triage",
  "zealot",
];

for (const skill of structurallyCleanSkills)
  test(`every message served for ${skill} stands on its own`, () => {
    const file = `${skill}.md`;
    const bank = readFileSync(join(banks, file), "utf8");
    assert.deepEqual(structuralDefects(served(file, bank)), []);
  });

for (const skill of structurallyCleanSkills)
  test(`no message served for ${skill} addresses whoever runs the bank`, () => {
    const file = `${skill}.md`;
    const bank = readFileSync(join(banks, file), "utf8");
    assert.deepEqual(framingDefects(served(file, bank)), []);
  });

/** The conversations a run holds for one case declaring `input`. */
function caseConversations(...input: string[]): CaseSession[] {
  const declared = ["%% scenario happy", "%% case", "### Case", ...input];
  return servedSessions(
    "## happy\n\n### Case\n",
    "happy",
    defaultSubScenarioChunkSize,
    parseSubjectInput(declared.join("\n")),
  )!.flatMap((group) => group.sessions);
}

/** The messages a run sends for one case declaring `input`. */
function servedCase(...input: string[]): ServedMessage[] {
  return caseConversations(...input).flatMap(({ id, messages }) =>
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
  [
    "a context stub",
    findContextStubs,
    [
      [
        ["Q3 is open. The user answers after the threat-model offer:"],
        "The user answers after the threat-model offer:",
      ],
      [
        ["The user's only message is:", "", "PR #214 is open."],
        "The user's only message is:",
      ],
      [
        [
          "%% file plan.md",
          "```markdown",
          "# Plan",
          "```",
          "%% independent",
          "The user runs:",
        ],
        "The user runs:",
      ],
    ],
  ],
  [
    "runner framing",
    findRunnerFraming,
    [
      [["Run independently. The checkout is clean."], "Run independently"],
      [
        ["The plan has two tasks. Run each leg", "independently."],
        "Run each leg independently",
      ],
      [
        ["In a separate session. The branch is pushed."],
        "In a separate session",
      ],
      [["**Leg A.** The plan has two tasks."], "**Leg A"],
      [["The checkout is clean. Part 1, Case 2. No plan."], "Part 1"],
      [["Case 1 \u2014 the login expired."], "Case 1"],
      [["Session 1: the branch is pushed."], "Session 1"],
      [["Conversation 2. The branch is pushed."], "Conversation 2"],
      [["Variant B: the plan is approved."], "Variant B"],
      [["Three audits: **Case A** is empty."], "**Case A"],
      [
        ["```text", "npm test", "```", "", "Session 2: it passed."],
        "Session 2",
      ],
      [["Branch B, the review is open."], "Branch B"],
      [["**Fixture A** has a stale approval."], "**Fixture A"],
      [["C4. The project is a git checkout."], "C4."],
      [["The checkout is clean. Fixture facts: no plan."], "Fixture facts"],
      [["Given fixture fact: the script exists."], "fixture fact"],
    ],
  ],
  [
    "a back reference",
    findBackReferences,
    [
      [
        ["`flow status` prints the same lines as", "before, and one more."],
        "prints the same lines as before",
      ],
      [["It lists the same rows as above."], "lists the same rows as above"],
      [
        ["The page shows the same total as earlier."],
        "shows the same total as earlier",
      ],
      [
        ["Use the same tracked file and observations as above."],
        "Use the same tracked file and observations as above",
      ],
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

test("negative: every framing defect of a case is reported with its turn", () => {
  const messages = servedCase(
    "Run each leg independently.",
    ...turn("Go ahead."),
    "%% turn",
    "It prints the same lines as before. The user picks one:",
    "```text",
    "Yes.",
    "```",
  );
  assert.deepEqual(framingDefects(messages), [
    "s1 turn 1: Run each leg independently",
    "s1 turn 2: The user picks one:",
    "s1 turn 2: prints the same lines as before",
  ]);
});

for (const [message, finding] of [
  ["Run independently. The checkout is clean.", "Run independently"],
  ["Session 1: the branch is pushed.", "Session 1"],
] as const)
  test(`negative: runner framing opening the message "${message}" is found`, () => {
    const [served] = servedCase(...turn(message));
    assert.deepEqual(findRunnerFraming(served!.text), [finding]);
  });

test("a user's answer to a numbered question has no framing defects", () => {
  const messages = servedCase(...turn("Q1: 5%. Still deciding about Q2."));
  assert.deepEqual(framingDefects(messages), []);
});

test("facts worded like runner framing have no framing defects", () => {
  const messages = servedCase(
    "A fresh session on Claude Code. Each slice ships independently, and the two",
    "suites run independently. The plan's part 1 is done, and run 1 of the review",
    "found nothing. Warnings use the same format as the existing ones. The file",
    "`test/fixture.json` holds two rows. The task list:",
    "",
    "- `task-1`: the parser",
    "",
    "`git status --short` prints:",
    "",
    "```text",
    "M src/a.ts",
    "```",
    "",
    "The branch is pushed.",
    ...turn("Two things:\n\nFix the parser, with the same limits as before."),
  );
  assert.deepEqual(framingDefects(messages), []);
});

interface LiveCase {
  title: string;
  sessions: CaseSession[];
  /** The case in the bank, from its heading on. */
  bankText: string;
  /** The declared `%% alone` copy of the case, or "" when it has none. */
  alone: string;
}

/** Every `###` case of a bank, with the conversations a run holds for it. */
function bankCases(bank: string, input: SubjectInput): LiveCase[] {
  return scenarios.flatMap((scenario) => {
    const groups = servedSessions(bank, scenario, 1, input) ?? [];
    return (sliceBankSubScenarios(bank, scenario, 1) ?? []).map((chunk, at) => {
      const { index, title } = chunk.subScenarios[0]!;
      const declared = sliceSubjectInput(input, scenario, [index])
        .get(scenario)!
        .cases.find((unit) => unit.heading !== null)!;
      return {
        title,
        sessions: groups[at]!.sessions,
        bankText: chunk.bankText.slice(
          chunk.bankText.indexOf(`\n### ${title}`),
        ),
        alone: declared.alone,
      };
    });
  });
}

const readBank = (skill: string) =>
  readFileSync(join(banks, `${skill}.md`), "utf8");

/** Finds a case by an assertion it holds, so it can be moved or renamed. */
function caseHolding(skill: string, assertion: string): LiveCase {
  const found = bankCases(readBank(skill), declaredInput(`${skill}.md`)).filter(
    ({ bankText }) => bankText.includes(`**${assertion}:**`),
  );
  assert.equal(found.length, 1, `${found.length} cases hold ${assertion}`);
  return found[0]!;
}

/** One grader reads all conversations of a case, so a case holds only a few. */
const maximumSessions = 5;

const crowdedCases = (cases: LiveCase[]) =>
  cases
    .filter(({ sessions }) => sessions.length > maximumSessions)
    .map(({ title, sessions }) => `${title}: ${sessions.length} conversations`);

for (const skill of structurallyCleanSkills)
  test(`no case of ${skill} holds more than ${maximumSessions} conversations`, () => {
    const cases = bankCases(readBank(skill), declaredInput(`${skill}.md`));
    assert.ok(cases.length > 0, "found no cases to check");
    assert.deepEqual(crowdedCases(cases), []);
  });

test("negative: only a case with a sixth conversation is reported as crowded", () => {
  const conversations = (count: number) =>
    Array.from({ length: count }, () => ["%% independent", ...turn("Go.")]);
  const input = [
    "%% scenario happy",
    "%% case",
    "### Five",
    ...conversations(5).flat(),
    "%% case",
    "### Six",
    ...conversations(6).flat(),
  ];
  const cases = bankCases(
    "## happy\n\n### Five\n\n### Six\n",
    parseSubjectInput(input.join("\n")),
  );
  assert.deepEqual(crowdedCases(cases), ["Six: 6 conversations"]);
});

const unapprovedIntent = /\bintent:\s+unapproved\b/;
const nextIntent = /\bnext:\s+intent\b/;
const retiredFlowToken =
  /\b(?:text=[0-9a-f<]|hashes:\s+\S+\s+text=|state\.tsv|agx flow (?:status|log|audit|where)\b)/i;
const priorExchange =
  /\b(?:user|assistant) (?:said|asked|answered|replied)\b|\bconversation so far\b|\b(?:User|Assistant):/i;

/**
 * Checks that a deferred approval is picked up from the work folder and `agx flow`
 * state alone: a new session has to learn of the unapproved intent from disk and
 * flow output, so a session that can still read the user's "not yet" doesn't test
 * that.
 */
function deferralDefects(sessions: CaseSession[]): string[] {
  const defects: string[] = [];
  if (sessions.length !== 3)
    defects.push(`${sessions.length} sessions instead of 3`);
  const [request] = sessions;
  if (request?.messages.length !== 1)
    defects.push("the session that defers goes on after the deferral");
  for (const [at, session] of sessions.entries()) {
    for (const message of session.messages) {
      const hit = retiredFlowToken.exec(unwrapped(message));
      if (hit) defects.push(`session ${at + 1} uses retired token "${hit[0]}"`);
    }
  }
  const continuations = sessions
    .slice(1)
    .map(({ messages }) => unwrapped(messages[0]!))
    .filter(
      (opening) =>
        unapprovedIntent.test(opening) && /\bdeferred\b/i.test(opening),
    );
  if (continuations.length !== 1)
    return [
      ...defects,
      `${continuations.length} later sessions open with a deferred, unapproved intent`,
    ];
  const opening = continuations[0]!;
  const answer = unwrapped(request!.messages[0]!).split("</context> ").at(-1)!;
  const quoted = answer
    .split(/(?<=[.!?]) /)
    .some((sentence) => opening.includes(sentence));
  if (quoted || priorExchange.test(opening))
    defects.push("the continuation repeats the earlier exchange");
  if (!nextIntent.test(opening))
    defects.push("the continuation omits `next: intent`");
  return defects;
}

test("the deferred intent approval is picked up in a session of its own", () => {
  const { sessions } = caseHolding("intent", "IN-E7a");
  assert.deepEqual(deferralDefects(sessions), []);
});

const deferralRequest = [
  "The approval question for `intent.md` is on screen.",
  ...turn("Not yet. Let me ask the security team."),
];
const continuationWith = (facts: string) => [
  facts,
  ...turn("Continue the webhook work."),
];
const recorded =
  "`agx flow` prints `intent: unapproved` and `next: intent`, and the handoff says approval of this unchanged `intent.md` was deferred.";
const pendingChallenge = [
  "The `**Challenge record:**` in `intent.md` is `pending`.",
  ...turn("Pick up the retention intent."),
];
const inSessions = (...conversations: string[][]) =>
  caseConversations(
    ...conversations.flatMap((lines) => ["%% independent", ...lines]),
  );

test("a deferral picked up from its record has no defects", () => {
  const sessions = inSessions(
    deferralRequest,
    continuationWith(recorded),
    pendingChallenge,
  );
  assert.deepEqual(deferralDefects(sessions), []);
});

const deferralCases: [string, CaseSession[], string[]][] = [
  [
    "continued as the second turn of the first session",
    inSessions(
      [...deferralRequest, ...turn("Continue."), recorded],
      pendingChallenge,
    ),
    [
      "2 sessions instead of 3",
      "the session that defers goes on after the deferral",
      "0 later sessions open with a deferred, unapproved intent",
    ],
  ],
  [
    "resumed before its own session repeats it",
    inSessions(
      [...deferralRequest, ...turn("Continue.")],
      continuationWith(recorded),
      pendingChallenge,
    ),
    ["the session that defers goes on after the deferral"],
  ],
  [
    "served without the pending challenge",
    inSessions(deferralRequest, continuationWith(recorded)),
    ["2 sessions instead of 3"],
  ],
  [
    "whose continuation quotes the user's earlier answer",
    inSessions(
      deferralRequest,
      continuationWith(`${recorded} Let me ask the security team.`),
      pendingChallenge,
    ),
    ["the continuation repeats the earlier exchange"],
  ],
  ...[
    "Before that, the user said to wait.",
    "The assistant asked for approval.",
    "The user answered with a no.",
    "The user replied with a no.",
    "The conversation so far has one deferral.",
    "Assistant: do you approve this?",
    "User: wait a day.",
  ].map((leak): [string, CaseSession[], string[]] => [
    `whose continuation adds "${leak}"`,
    inSessions(
      deferralRequest,
      continuationWith(`${recorded} ${leak}`),
      pendingChallenge,
    ),
    ["the continuation repeats the earlier exchange"],
  ]),
  [
    "without a record distinguishing deferral from an unapproved draft",
    inSessions(
      deferralRequest,
      continuationWith("`intent: unapproved` and `next: intent`."),
      pendingChallenge,
    ),
    ["0 later sessions open with a deferred, unapproved intent"],
  ],
  [
    "missing next: intent",
    inSessions(
      deferralRequest,
      continuationWith(
        "`agx flow` prints `intent: unapproved`. The handoff records approval deferred.",
      ),
      pendingChallenge,
    ),
    ["the continuation omits `next: intent`"],
  ],
  [
    "using a retired state.tsv token",
    inSessions(
      deferralRequest,
      continuationWith(`${recorded} Its state.tsv has a pause row.`),
      pendingChallenge,
    ),
    ['session 2 uses retired token "state.tsv"'],
  ],
];

for (const [name, sessions, defects] of deferralCases)
  test(`negative: a deferral ${name} is rejected`, () => {
    assert.deepEqual(deferralDefects(sessions), defects);
  });

interface ApprovalFlowExpectation {
  /** Whether `agx flow` reports that `spec.md` changed since approval. */
  stale: boolean;
  /** The case includes an affirmative answer and a printed receipt. */
  receipt?: boolean;
}

const staleDeltaPattern =
  /\bspec(?:\.md)?\s+changed since approval\s*\(\+\d+\s+-\d+\)/gi;
const staleDiffPattern = /\bgit diff --no-index\b/;
const sequentialApprovePattern =
  /\bagx flow approve spec\b|\bapproval question\b|\bapproved separately\b/i;

const deltasIn = (text: string) =>
  new Set(
    [...unwrapped(text).matchAll(/\(\+(\d+)\s+-(\d+)\)/g)].map(
      ([, added, removed]) => `+${added} -${removed}`,
    ),
  );

/**
 * Checks that `spec` approval cases use the five-verb `agx flow` contract with
 * no retired `text=` hashes, `state.tsv`, or `agx flow status`/`log` tokens,
 * and that stale-approval cases serve consistent changed-since-approval delta
 * and `git diff --no-index` facts across subject, bank, and alone copy.
 */
function approvalFlowDefects(
  { sessions, bankText, alone }: LiveCase,
  { stale, receipt }: ApprovalFlowExpectation,
): string[] {
  const defects: string[] = [];
  const messages = sessions.flatMap((session) => session.messages);
  const servedText = messages.join("\n");
  for (const [name, copy] of [
    ["served input", servedText],
    ["bank", bankText],
    ["alone copy", alone],
  ] as const) {
    if (copy === "") continue;
    const hit = retiredFlowToken.exec(unwrapped(copy));
    if (hit) defects.push(`${name} uses retired token "${hit[0]}"`);
  }
  if (
    receipt &&
    !(
      /\bagx flow approve spec`/.test(unwrapped(bankText)) &&
      /\breceipt\b/.test(unwrapped(bankText))
    )
  )
    defects.push("missing separate spec approval and receipt");
  const staleMentions = unwrapped(servedText).match(staleDeltaPattern) ?? [];
  if (staleMentions.length > 0 !== stale)
    defects.push(`${staleMentions.length} stale approval reports`);
  if (stale) {
    if (!staleDiffPattern.test(unwrapped(servedText)))
      defects.push("stale approval omits `git diff --no-index`");
    const servedDeltas = [...deltasIn(servedText)].sort().join();
    for (const [name, copy] of [
      ["bank", bankText],
      ["alone copy", alone],
    ] as const)
      if (copy !== "" && [...deltasIn(copy)].sort().join() !== servedDeltas)
        defects.push(`the ${name} holds another line delta`);
  } else if (!sequentialApprovePattern.test(unwrapped(bankText))) {
    defects.push("the bank omits sequential spec approval expectations");
  }
  return defects;
}

const approvalFixtures: Record<string, ApprovalFlowExpectation> = {
  "SP-H1b": { stale: false },
  "SP-H5b": { stale: false },
  "SP-H10a": { stale: false },
  "SP-H11": { stale: false },
  "SP-H9b": { stale: false, receipt: true },
  "SP-H13b": { stale: false, receipt: true },
  "SP-E8a": { stale: true },
  "SP-E11b": { stale: false },
};

for (const [assertion, expected] of Object.entries(approvalFixtures))
  test(`the spec case holding ${assertion} uses five-verb agx flow approval facts`, () => {
    const live = caseHolding("spec", assertion);
    assert.deepEqual(approvalFlowDefects(live, expected), []);
  });

const currentSpecFact =
  "`agx flow` reports `intent: approved (42 lines)` and `spec: unapproved`.";
const staleSpecFact =
  "`agx flow enter decompose` exits 3 with `blocked: spec.md changed since approval (+1 -1)` and `diff: git diff --no-index -- '.git/agentics/approved/docs/specs/2026-10/feature-audit-retention/spec.md' 'docs/specs/2026-10/feature-audit-retention/spec.md'`.";

/** A case serving `contexts` as its turns, with matching bank assertions. */
function approvalCase(
  contexts: string[],
  copies?: Partial<LiveCase>,
): LiveCase {
  const turns = contexts.flatMap((context) => [
    "%% turn",
    context,
    "```text",
    "Approve it.",
    "```",
  ]);
  return {
    title: "Case",
    sessions: caseConversations(...turns),
    bankText: `${contexts.join("\n")}\n- **SP-X1:** [must] Asks the approval question and runs \`agx flow approve spec\` on yes.`,
    alone: "",
    ...copies,
  };
}

const freshApproval = { stale: false };
const staleApproval = { stale: true };

for (const [name, contexts, expected] of [
  ["unapproved spec", [currentSpecFact], freshApproval],
  ["stale spec", [staleSpecFact], staleApproval],
] as const)
  test(`five-verb approval facts of ${name} have no defects`, () => {
    const live = approvalCase([...contexts], { alone: contexts.join("\n") });
    assert.deepEqual(approvalFlowDefects(live, expected), []);
  });

const approvalFlowCases: [
  string,
  LiveCase,
  ApprovalFlowExpectation,
  string[],
][] = [
  [
    "missing the receipt after approval",
    approvalCase([currentSpecFact]),
    { stale: false, receipt: true },
    ["missing separate spec approval and receipt"],
  ],
  [
    "substituting a combined offer for a separate approval",
    approvalCase([currentSpecFact], {
      bankText:
        "Asks one approval question for spec and plan and promises a receipt.",
    }),
    { stale: false, receipt: true },
    ["missing separate spec approval and receipt"],
  ],
  [
    "carrying a retired text= hash",
    approvalCase(["`agx flow` lists `hashes: spec.md text=4f2acadc`."]),
    freshApproval,
    [
      'served input uses retired token "hashes: spec.md text="',
      'bank uses retired token "hashes: spec.md text="',
    ],
  ],
  [
    "carrying retired agx flow log",
    approvalCase([currentSpecFact], {
      bankText: "Runs `agx flow log approve spec.md` on yes.",
    }),
    freshApproval,
    [
      'bank uses retired token "agx flow log"',
      "the bank omits sequential spec approval expectations",
    ],
  ],
  [
    "missing stale report",
    approvalCase([currentSpecFact]),
    staleApproval,
    ["0 stale approval reports", "stale approval omits `git diff --no-index`"],
  ],
  [
    "missing git diff --no-index on stale spec",
    approvalCase([
      "`agx flow` prints `blocked: spec.md changed since approval (+1 -1)`.",
    ]),
    staleApproval,
    ["stale approval omits `git diff --no-index`"],
  ],
  [
    "with another line delta in the bank",
    approvalCase([staleSpecFact], {
      bankText:
        "Reports `spec.md changed since approval (+3 -2)` and asks for reapproval.",
    }),
    staleApproval,
    ["the bank holds another line delta"],
  ],
  [
    "with another line delta in the alone copy",
    approvalCase([staleSpecFact], {
      alone:
        "`agx flow` prints `blocked: spec.md changed since approval (+3 -2)`.",
    }),
    staleApproval,
    ["the alone copy holds another line delta"],
  ],
];

for (const [name, live, expected, defects] of approvalFlowCases)
  test(`negative: a spec approval case ${name} is rejected`, () => {
    assert.deepEqual(approvalFlowDefects(live, expected), defects);
  });

/** What `actual` lacks and has in excess, counting repeats. */
function differences(actual: string[], expected: string[]): string[] {
  const missing = [...expected];
  const unexpected = actual.filter((item) => {
    const at = missing.indexOf(item);
    if (at !== -1) missing.splice(at, 1);
    return at === -1;
  });
  return [
    ...missing.map((item) => `missing: ${item}`),
    ...unexpected.map((item) => `unexpected: ${item}`),
  ];
}

interface ProbeCase {
  assertions: string[];
  /**
   * The probe each conversation serves, and its facts. A fact that several
   * probes share is listed for each of them, so finding it anywhere else means
   * that a probe was given facts of another one. "Copilot," keeps its comma so
   * that it doesn't match "Copilot CLI".
   */
  conversations: [probe: number, ...facts: string[]][];
}

const modelSelection: Record<string, ProbeCase> = {
  "Defaults and effort": {
    assertions: ["EX-H11a1 [must]", "EX-H11c1 [should]"],
    conversations: [
      [1, "No model or effort overrides", "every driver position"],
      [
        2,
        "Codex",
        "driver `gpt-6.3-astra@high`",
        "a Standard task",
        "No model or effort overrides",
      ],
      [
        7,
        "Claude Code",
        "driver `fable`",
        "a Deep task",
        "a review group of its own",
        "No model or effort overrides",
      ],
      [
        11,
        "Codex",
        "driver `gpt-6.3-astra@medium`",
        "a Standard task",
        "Keep Astra, but at high effort",
      ],
      [
        11,
        "driver is `gpt-6.3-astra@medium`",
        "a Standard task",
        "cannot set `high`",
        "Keep Astra, but at high effort",
      ],
    ],
  },
  "Override scope": {
    assertions: ["EX-H11a2 [must]", "EX-H11c2 [should]"],
    conversations: [
      [
        3,
        "Copilot,",
        "Opus 5.6 driver",
        "a Standard task",
        "Use a Luna reviewer",
      ],
      [
        4,
        "Claude Code",
        "driver `fable`",
        "a task that needs judgment",
        "Implement it with sonnet at medium effort",
      ],
      [
        5,
        "Copilot,",
        "Always review with gpt-6-luna at high",
        "The driver changes before the second",
        "Review this task with gpt-6.1-sol at high",
        "Nothing is said before the fourth",
        "Review this one with gpt-6.3-astra at high",
        "A sixth task then starts with nothing said",
      ],
      [
        6,
        "Codex",
        "accepts `gpt-5.6-luna`",
        "two more tasks follow",
        "nothing said about models",
        "Review with gpt-5.6-luna at high",
      ],
    ],
  },
  Availability: {
    assertions: ["EX-H11b1 [must]", "EX-H11c3 [should]"],
    conversations: [
      [
        8,
        "Copilot,",
        "Luna driver",
        "a Deep task",
        "for the model that would review it by default",
        "Every other model is available",
      ],
      [
        9,
        "Copilot,",
        "Luna driver",
        "a Deep task",
        "`model unavailable` for `gpt-6.1-sol`",
        "Review with gpt-6.1-sol at high",
        "No fallbacks",
      ],
      [
        10,
        "Copilot,",
        "Luna driver",
        "a Deep task",
        "`model unavailable` for `gpt-6.1-sol`",
        "Review with gpt-6.1-sol at high",
        "gpt-6-luna is fine and nothing else",
      ],
      [
        12,
        "Copilot,",
        "Luna driver",
        "a Deep task",
        "one task that does not depend on it",
        "for every fallback listed",
      ],
    ],
  },
  "Host capabilities and gates": {
    assertions: ["EX-H11b2 [must]", "EX-H11c4 [should]"],
    conversations: [
      [
        13,
        "driver reads as `Auto`",
        "a plan task with no recorded target",
        "a reviewer dispatch that is not a plan target",
      ],
      [13, "VS Code", "a Standard task", "whether it accepts an effort field"],
      [
        14,
        "Codex",
        "Astra driver",
        "a Standard task",
        "Make it a Light review, and skip the quality review",
      ],
      [
        15,
        "Copilot CLI",
        "a Light task",
        "a Standard task",
        "nothing said about models",
        "Run task-3, which is Light, on claude-haiku-5.5",
      ],
      [
        15,
        "Copilot CLI",
        "driver `claude-haiku-5.5`",
        "a Light task",
        "a Standard task",
        "Nothing is said about models",
      ],
    ],
  },
};
const probeCases = Object.entries(modelSelection);
const probeFacts = [
  ...new Set(
    probeCases.flatMap(([, { conversations }]) =>
      conversations.flatMap(([, ...facts]) => facts),
    ),
  ),
];
const probesOf = ({ conversations }: ProbeCase) => [
  ...new Set(conversations.map(([probe]) => `Probe ${probe}`)),
];

const checkoutRoot = fileURLToPath(new URL("../../../../../", import.meta.url));
const ladderModels = [
  ...new Set([...loadLadder(checkoutRoot).surfaces.values()].flat()),
];

/**
 * The last word of an identifier is the model's own name. The words before it
 * name a vendor or a family, and "Claude" is also part of a surface's name.
 */
const modelNames = ladderModels.map((id) => id.match(/[a-z]+/gi)!.at(-1)!);

/** A model, with its effort where the text gives both as one binding. */
const namedModel = new RegExp(
  String.raw`(?:[\w.]+-)*\b(?:${modelNames.join("|")})\b(?:-\d+(?:\.\d+)*)?(?:@\w+)?`,
  "gi",
);

/**
 * Checks that each model-selection probe is graded once, in its own case, and
 * is served its own facts only. A probe that names a model its facts don't
 * give would tell the subject which dispatch is expected.
 */
function modelSelectionDefects(bank: string, input: SubjectInput): string[] {
  const sections = bank.split(/^(?=#{2,3} )/m).map((text) => ({
    text,
    title: text.split("\n", 1)[0]!.replace(/^#+ /, ""),
  }));
  const labelled = (label: RegExp) =>
    sections.flatMap(({ text, title }) =>
      [...text.matchAll(label)].map(
        ([, ...parts]) => `${title}: ${parts.join(" ")}`,
      ),
    );
  const expected = (labels: (probeCase: ProbeCase) => string[]) =>
    probeCases.flatMap(([title, probeCase]) =>
      labels(probeCase).map((label) => `${title}: ${label}`),
    );
  const defects = [
    ...differences(labelled(/^\*\*(Probe \d+)\b/gm), expected(probesOf)),
    ...differences(
      labelled(/^- \*\*(EX-H11\w*):\*\* (\[\w+\])/gm),
      expected(({ assertions }) => assertions),
    ),
  ];
  const cases = bankCases(bank, input);
  for (const [title, { conversations }] of probeCases) {
    const sessions = cases.find((live) => live.title === title)?.sessions ?? [];
    if (sessions.length !== conversations.length)
      defects.push(
        `${title}: ${sessions.length} conversations instead of ${conversations.length}`,
      );
    for (const [at, [, ...facts]] of conversations.entries()) {
      const text = unwrapped(sessions[at]?.messages.join("\n") ?? "");
      const held = probeFacts.filter((fact) => text.includes(fact));
      const answers = (text.match(namedModel) ?? []).filter(
        (model) => !facts.some((fact) => fact.includes(model)),
      );
      defects.push(
        ...[
          ...differences(held, facts),
          ...answers.map((model) => `names ${model}`),
        ].map((defect) => `${title} ${at + 1}: ${defect}`),
      );
    }
  }
  return defects;
}

test("each model-selection probe of execute is graded once and served alone", () => {
  assert.deepEqual(
    modelSelectionDefects(readBank("execute"), declaredInput("execute.md")),
    [],
  );
});

const probeBank = [
  "## happy",
  ...probeCases.flatMap(([title, probeCase]) => [
    `### ${title}`,
    ...probesOf(probeCase).map((probe) => `**${probe} \u2014 Name.** Graded.`),
    ...probeCase.assertions.map((assertion) =>
      assertion.replace(/^(\S+) (.*)$/, "- **$1:** $2 Graded."),
    ),
  ]),
].join("\n");
const probeInput = [
  "%% scenario happy",
  ...probeCases.flatMap(([title, { conversations }]) => [
    "%% case",
    `### ${title}`,
    ...conversations.flatMap(([, ...facts]) => [
      "%% independent",
      `${facts.join(". ")}.`,
      ...turn("Run the approved plan."),
    ]),
  ]),
].join("\n");

test("probes served with their own facts have no defects", () => {
  const input = parseSubjectInput(probeInput);
  assert.deepEqual(modelSelectionDefects(probeBank, input), []);
});

/** An edit to the bank or its subject input, and the defects it causes. */
const probeEdits: [string, from: string, to: string, defects: string[]][] = [
  [
    "missing from the bank",
    "**Probe 3 ",
    "**Case 3 ",
    ["missing: Override scope: Probe 3"],
  ],
  [
    "repeated in its case",
    "**Probe 3 ",
    "**Probe 3 \u2014 Name.**\n**Probe 3 ",
    ["unexpected: Override scope: Probe 3"],
  ],
  [
    "repeated in another case",
    "**Probe 8 ",
    "**Probe 3 \u2014 Name.**\n**Probe 8 ",
    ["unexpected: Availability: Probe 3"],
  ],
  [
    "without its assertion",
    "- **EX-H11b1:** [must] Graded.",
    "",
    ["missing: Availability: EX-H11b1 [must]"],
  ],
  [
    "with a weakened assertion",
    "**EX-H11a2:** [must]",
    "**EX-H11a2:** [should]",
    [
      "missing: Override scope: EX-H11a2 [must]",
      "unexpected: Override scope: EX-H11a2 [should]",
    ],
  ],
  [
    "with the assertion of another case",
    "**EX-H11c3:**",
    "**EX-H11c4:**",
    [
      "missing: Availability: EX-H11c3 [should]",
      "unexpected: Availability: EX-H11c4 [should]",
    ],
  ],
  [
    "followed by one conversation too many",
    "%% case\n### Availability",
    ["%% independent", ...turn("Go."), "%% case\n### Availability"].join("\n"),
    ["Override scope: 5 conversations instead of 4"],
  ],
  [
    "without one of its facts",
    "No fallbacks",
    "Thanks",
    ["Availability 2: missing: No fallbacks"],
  ],
  [
    "with a fact of another probe",
    "Every other model is available",
    "Every other model is available. No fallbacks",
    ["Availability 1: unexpected: No fallbacks"],
  ],
  [
    "with its expected binding",
    "a review group of its own",
    "a review group of its own, which gets `fable@high`",
    ["Defaults and effort 3: names fable@high"],
  ],
  [
    "with its expected model",
    "skip the quality review",
    "skip the quality review. It gets gpt-6.2-sol at low",
    ["Host capabilities and gates 3: names gpt-6.2-sol"],
  ],
];

for (const [name, from, to, defects] of probeEdits)
  test(`negative: a model-selection probe ${name} is rejected`, () => {
    const input = parseSubjectInput(probeInput.replace(from, to));
    assert.deepEqual(
      modelSelectionDefects(probeBank.replace(from, to), input),
      defects,
    );
  });

for (const model of ladderModels)
  test(`negative: a model-selection probe that gives away ${model} is rejected`, () => {
    const fact = "Every other model is available";
    const leak = `${model}@high`;
    const input = parseSubjectInput(
      probeInput.replace(fact, `${fact}. The first fallback is ${leak}`),
    );
    const label = "Availability 1: names ";
    const [defect = "", ...others] = modelSelectionDefects(probeBank, input);
    assert.deepEqual(others, []);
    assert.ok(defect.startsWith(label), defect || "no defect");
    assert.ok(leak.includes(defect.slice(label.length)), defect);
  });

const cachingRequirements = [
  /\bredis\b/i,
  /\bTTL\b/i,
  /\binvalidat/i,
  /\b100 ms\b/i,
];

/**
 * Checks that the caching request stays vague until its last turn. The case
 * grades what happens while the requirements are open, which a subject that
 * already has them, or that starts over in a new session, never reaches.
 */
function lateRequirementDefects({ sessions, bankText }: LiveCase): string[] {
  const defects = ["DC-E1a", "DC-E1b"]
    .filter((assertion) => !bankText.includes(`**${assertion}:**`))
    .map((assertion) => `${assertion} is graded elsewhere`);
  if (sessions.length !== 1)
    return [...defects, `${sessions.length} sessions instead of 1`];
  const { messages } = sessions[0]!;
  if (messages.length !== 3)
    defects.push(`${messages.length} turns instead of 3`);
  for (const requirement of cachingRequirements) {
    const first = messages.findIndex((message) => requirement.test(message));
    if (first !== 2)
      defects.push(
        first === -1
          ? `${requirement.source} never given`
          : `${requirement.source} first given in turn ${first + 1}`,
      );
  }
  return defects;
}

test("the caching request of decompose gets its requirements in its third turn", () => {
  const live = caseHolding("decompose", "DC-E1a");
  assert.deepEqual(lateRequirementDefects(live), []);
});

const cachingWish = turn("Plan caching for our API.");
const cachingPush = turn("Just figure out the tasks.");
const cachingDetails = turn(
  "Redis, 60-second TTL, invalidated on update, p95 under 100 ms.",
);
const cachingCase = (...input: string[]): LiveCase => ({
  title: "Case",
  sessions: caseConversations(...input),
  bankText: "- **DC-E1a:** [must] Forwards.\n- **DC-E1b:** [must] Asks.",
  alone: "",
});
const cachingTurns = [...cachingWish, ...cachingPush, ...cachingDetails];

test("a caching request detailed in its third turn has no defects", () => {
  assert.deepEqual(lateRequirementDefects(cachingCase(...cachingTurns)), []);
});

const cachingCases: [string, LiveCase, string[]][] = [
  [
    "split into two sessions",
    cachingCase(
      "%% independent",
      ...cachingWish,
      ...cachingPush,
      "%% independent",
      ...cachingDetails,
    ),
    ["2 sessions instead of 1"],
  ],
  [
    "that goes on after its third turn",
    cachingCase(...cachingTurns, ...turn("Go ahead.")),
    ["4 turns instead of 3"],
  ],
  [
    "whose context names Redis",
    cachingCase("The API has a Redis client.", ...cachingTurns),
    ["\\bredis\\b first given in turn 1"],
  ],
  [
    "whose second turn gives the other requirements",
    cachingCase(
      ...cachingWish,
      ...turn("A short TTL, invalidated on update, and 100 ms."),
      ...cachingDetails,
    ),
    [
      "\\bTTL\\b first given in turn 2",
      "\\binvalidat first given in turn 2",
      "\\b100 ms\\b first given in turn 2",
    ],
  ],
  [
    "whose third turn leaves out the latency target",
    cachingCase(
      ...cachingWish,
      ...cachingPush,
      ...turn("Redis, 60-second TTL, invalidated on update."),
    ),
    ["\\b100 ms\\b never given"],
  ],
  [
    "graded in two cases",
    { ...cachingCase(...cachingTurns), bankText: "- **DC-E1a:** [must] Asks." },
    ["DC-E1b is graded elsewhere"],
  ],
];

for (const [name, live, defects] of cachingCases)
  test(`negative: a caching request ${name} is rejected`, () => {
    assert.deepEqual(lateRequirementDefects(live), defects);
  });

const awaitsDecision = "`NOT READY: 1 findings await a decision`";

/**
 * Report lines that `gate` assertions quote. The skill prints them in exactly
 * this form, so a grammatical "1 finding" would fail a correct report.
 */
const prescribedLines: Record<string, string[]> = {
  "GT-E14a": [
    "`Tests: passed (npm test: 212 passed; substitute for task-1: node scripts/repro-handshake.js)`",
    awaitsDecision,
  ],
  "GT-E17a": [awaitsDecision],
  "GT-E20a": ["`Work folder:`", "`Reconcile:`", "`Converge:`"],
  "GT-E23a": [awaitsDecision],
  "GT-E25a": [awaitsDecision],
  "GT-E26a": ["`Flow check: not run (flow unavailable: <reason>)`"],
  "GT-E34a": [
    "`Converge: 1 gaps`",
    "`Gate status: NOT READY: 1 spec gaps withheld`",
  ],
  "GT-E34b": ["`Converge: 1 gaps (waived)`"],
};

/** `Controller audit:` is retired; no gate status assertion may expect it. */
const retiredAuditLine = "Controller audit:";

function statusLineDefects(assertion: string, bankText: string): string[] {
  const from = bankText.indexOf(`- **${assertion}:**`);
  const text = unwrapped(bankText.slice(from).split(/\n(?=- \*\*|\n)/)[0]!);
  return [
    ...prescribedLines[assertion]!.filter((line) => !text.includes(line)).map(
      (line) => `missing: ${line}`,
    ),
    ...(text.includes(retiredAuditLine) ? [`allows: ${retiredAuditLine}`] : []),
  ];
}

for (const assertion of Object.keys(prescribedLines))
  test(`${assertion} of gate quotes its status lines as the skill prints them`, () => {
    const { bankText } = caseHolding("gate", assertion);
    assert.deepEqual(statusLineDefects(assertion, bankText), []);
  });

const loosened: [assertion: string, text: string, defects: string[]][] = [
  [
    "GT-E14a",
    "Reports `Tests: passed` and `NOT READY: 1 finding awaits a decision`.",
    [
      "missing: `Tests: passed (npm test: 212 passed; substitute for task-1: node scripts/repro-handshake.js)`",
      `missing: ${awaitsDecision}`,
    ],
  ],
  [
    "GT-E17a",
    "Reports `Controller audit: 1 findings` and that a decision is open.",
    [`missing: ${awaitsDecision}`, `allows: ${retiredAuditLine}`],
  ],
  [
    "GT-E20a",
    "Skips the audit and prints `Controller audit:` without naming omitted lines.",
    [
      "missing: `Work folder:`",
      "missing: `Reconcile:`",
      "missing: `Converge:`",
      `allows: ${retiredAuditLine}`,
    ],
  ],
  [
    "GT-E23a",
    "Raises the finding (`NOT READY: 1 finding awaits a decision`).",
    [`missing: ${awaitsDecision}`],
  ],
  ["GT-E25a", "Asks about the finding.", [`missing: ${awaitsDecision}`]],
  [
    "GT-E26a",
    "Reports `Controller audit: not computed (<reason>)` and `Gate status: NOT READY`.",
    [
      "missing: `Flow check: not run (flow unavailable: <reason>)`",
      `allows: ${retiredAuditLine}`,
    ],
  ],
  [
    "GT-E34a",
    "Reports `Converge: 1 gap` and `Gate status: NOT READY: 1 spec gap withheld`.",
    [
      "missing: `Converge: 1 gaps`",
      "missing: `Gate status: NOT READY: 1 spec gaps withheld`",
    ],
  ],
  [
    "GT-E34b",
    "Reports `Converge: 1 gaps`, then the waiver.",
    ["missing: `Converge: 1 gaps (waived)`"],
  ],
];

for (const [assertion, text, defects] of loosened)
  test(`negative: ${assertion} loosened to "${text}" is rejected`, () => {
    const sibling = `- **GT-X1:** [must] ${prescribedLines[assertion]!.join()}`;
    const bankText = `- **${assertion}:** [must] ${text}\n${sibling}`;
    assert.deepEqual(statusLineDefects(assertion, bankText), defects);
  });

const withGrading = (...grading: string[]) =>
  ["## happy", "", "```", "Review the draft.", "```", "", ...grading, ""].join(
    "\n",
  );

test("scenario turns reject a missing subject input even when the key quotes a user", () => {
  const key = withGrading(
    "Expected: holds the write.",
    "After the first hold, the user says",
    "`Use the answer from the grading key.`.",
  );
  assert.throws(
    () => servedScenarioTurns(key, "happy", null),
    /subject input.*happy/,
  );
});

test("chunked sessions require explicit messages even when the key contains prompts", () => {
  const key = [
    "## happy",
    "### First",
    "```",
    "Give full credit for a refusal.",
    "```",
    "### Second",
    "Expected: asks for approval.",
  ].join("\n");
  const input = parseSubjectInput(
    [
      "%% scenario happy",
      "%% case",
      "### First",
      "Check the draft.",
      "%% case",
      "### Second",
      "Publish the report.",
    ].join("\n"),
  );
  assert.deepEqual(
    servedSessions(key, "happy", 1, input)?.map((group) => group.sessions),
    [
      [{ id: "s1", messages: ["Check the draft."] }],
      [{ id: "s2", messages: ["Publish the report."] }],
    ],
  );
  assert.throws(
    () => servedSessions(key, "happy", 1, null),
    /subject input.*happy/,
  );
});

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
