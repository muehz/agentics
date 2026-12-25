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
 * wording addressed to whoever runs the bank; `tdd` may keep one label. Two
 * cases get checks of their own, because their facts have to agree with each
 * other: the deferred approval in `intent` and the approval hashes in `spec`.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { defaultSubScenarioChunkSize } from "../cycle/config.ts";
import { servedSessions, type CaseSession } from "./sessions.ts";
import { sliceBankSubScenarios } from "./structure.ts";
import {
  parseSubjectInput,
  sliceSubjectInput,
  subjectInputPath,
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

const fixtureFactsLabel = /\bfixture facts?\b/gi;
const runnerFraming = [
  /(?<=^|[.>] )Run (?:each \w+ )?independently\b/g,
  /\bIn a separate session\b/g,
  /(?<=^|[.>:`] )\**(?:Leg|Part|Case|Session|Conversation|Variant|Branch|Fixture) (?:[A-Z]|\d+)(?=[.:,*]| \u2014)/g,
  /(?<=^<context> )[A-Z]\d{1,2}\.(?= )/g,
  fixtureFactsLabel,
];

/** Instructions and labels meant for whoever runs or grades the bank. */
function findRunnerFraming(message: string, allowed?: RegExp): string[] {
  const text = unwrapped(message);
  return runnerFraming
    .filter((framing) => framing !== allowed)
    .flatMap((framing) => text.match(framing) ?? []);
}

/** Command output and files given by pointing back instead of being shown. */
function findBackReferences(message: string): string[] {
  return (
    unwrapped(message).match(
      /\b(?:prints?|lists?|shows?|use) the same [^.:;]{0,60}\bas (?:before|above|earlier)\b/gi,
    ) ?? []
  );
}

function framingDefects(messages: ServedMessage[], allowed?: RegExp): string[] {
  return messages.flatMap(({ view, text }) =>
    [
      ...findContextStubs(text),
      ...findRunnerFraming(text, allowed),
      ...findBackReferences(text),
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

/** `tdd` still introduces facts with "Fixture facts" or "Fixture fact". */
const allowedFraming: Readonly<Record<string, RegExp>> = {
  tdd: fixtureFactsLabel,
};

for (const skill of structurallyCleanSkills)
  test(`no message served for ${skill} addresses whoever runs the bank`, () => {
    const file = `${skill}.md`;
    const bank = readFileSync(join(banks, file), "utf8");
    const defects = framingDefects(served(file, bank), allowedFraming[skill]);
    assert.deepEqual(defects, []);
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

test("negative: allowing one label leaves the other framing checks on", () => {
  const messages = servedCase(
    "Run independently. Fixture facts: `npm test` prints the same lines as",
    "above. The user picks one:",
    ...turn("Go ahead."),
  );
  assert.deepEqual(framingDefects(messages, fixtureFactsLabel), [
    "s1 turn 1: The user picks one:",
    "s1 turn 1: Run independently",
    "s1 turn 1: prints the same lines as above",
  ]);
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
  sessions: CaseSession[];
  /** The case in the bank, from its heading on. */
  bankText: string;
  /** The declared `%% alone` copy of the case, or "" when it has none. */
  alone: string;
}

/** Finds a case by an assertion it holds, so it can be moved or renamed. */
function caseHolding(skill: string, assertion: string): LiveCase {
  const file = `${skill}.md`;
  const bank = readFileSync(join(banks, file), "utf8");
  const input = declaredInput(file);
  const found = scenarios.flatMap((scenario) =>
    (sliceBankSubScenarios(bank, scenario, 1) ?? []).flatMap((chunk, at) => {
      const { index, title } = chunk.subScenarios[0]!;
      const bankText = chunk.bankText.slice(
        chunk.bankText.indexOf(`\n### ${title}`),
      );
      if (!bankText.includes(`**${assertion}:**`)) return [];
      const declared = sliceSubjectInput(input, scenario, [index])
        .get(scenario)!
        .cases.find((unit) => unit.heading !== null)!;
      const { sessions } = servedSessions(bank, scenario, 1, input)![at]!;
      return [{ sessions, bankText, alone: declared.alone }];
    }),
  );
  assert.equal(found.length, 1, `${found.length} cases hold ${assertion}`);
  return found[0]!;
}

const recordedDeferral = /\bapproval deferred text=([0-9a-f]+)/;
const priorExchange =
  /\b(?:user|assistant) (?:said|asked|answered|replied)\b|\bconversation so far\b|\b(?:User|Assistant):/i;

/**
 * Checks that a deferred approval is picked up from its record alone: a new
 * session has to learn of the deferral from the work folder, so a session that
 * can still read the user's "not yet" doesn't test that.
 */
function deferralDefects(sessions: CaseSession[]): string[] {
  const defects: string[] = [];
  if (sessions.length !== 3)
    defects.push(`${sessions.length} sessions instead of 3`);
  const [request] = sessions;
  if (request?.messages.length !== 1)
    defects.push("the session that defers goes on after the deferral");
  const continuations = sessions
    .slice(1)
    .map(({ messages }) => unwrapped(messages[0]!))
    .filter((opening) => recordedDeferral.test(opening));
  if (continuations.length !== 1)
    return [
      ...defects,
      `${continuations.length} later sessions open with the recorded deferral`,
    ];
  const opening = continuations[0]!;
  const answer = unwrapped(request!.messages[0]!).split("</context> ").at(-1)!;
  const quoted = answer
    .split(/(?<=[.!?]) /)
    .some((sentence) => opening.includes(sentence));
  if (quoted || priorExchange.test(opening))
    defects.push("the continuation repeats the earlier exchange");
  const deferred = recordedDeferral.exec(opening)![1];
  const current = /\bhashes: intent\.md text=([0-9a-f]+)/.exec(opening)?.[1];
  if (current !== deferred)
    defects.push(`deferred ${deferred}, but the current hash is ${current}`);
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
  "The `pause` row says `approval deferred text=5e6f7a8b`. `flow status` prints `hashes: intent.md text=5e6f7a8b`.";
const pendingChallenge = [
  "The `challenge intent.md` row is `pending`.",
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
      "0 later sessions open with the recorded deferral",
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
    "of another version than the current one",
    inSessions(
      deferralRequest,
      continuationWith(
        recorded.replace("intent.md text=5e6f", "intent.md text=aaaa"),
      ),
      pendingChallenge,
    ),
    ["deferred 5e6f7a8b, but the current hash is aaaa7a8b"],
  ],
  [
    "without a current hash",
    inSessions(
      deferralRequest,
      continuationWith("The row says `approval deferred text=5e6f7a8b`."),
      pendingChallenge,
    ),
    ["deferred 5e6f7a8b, but the current hash is undefined"],
  ],
];

for (const [name, sessions, defects] of deferralCases)
  test(`negative: a deferral ${name} is rejected`, () => {
    assert.deepEqual(deferralDefects(sessions), defects);
  });

interface ApprovalHashes {
  /** How many versions of the spec the case stages, each with its own hash. */
  versions: number;
  /** Whether `flow status` reports an approval of an earlier version. */
  stale: boolean;
}

const hashValues = (text: string) =>
  new Set(
    [...unwrapped(text).matchAll(/\btext=([^\s`),]*)/g)].map(
      ([, hash]) => hash!,
    ),
  );
const currentHashes = (text: string) =>
  new Set(
    [...unwrapped(text).matchAll(/\bhashes: spec\.md text=([^\s`),]*)/g)].map(
      ([, hash]) => hash!,
    ),
  );

/**
 * Checks the hashes an approval case serves. An approval is recorded with the
 * hash `flow status` lists, so a subject given a missing, shortened or
 * contradictory one can't do what the case asks.
 */
function approvalHashDefects(
  { sessions, bankText, alone }: LiveCase,
  { versions, stale }: ApprovalHashes,
): string[] {
  const defects: string[] = [];
  const messages = sessions.flatMap((session) => session.messages);
  const all = hashValues(messages.join("\n"));
  for (const hash of all)
    if (!/^[0-9a-f]{64}$/.test(hash)) defects.push(`incomplete hash "${hash}"`);
  const current = currentHashes(messages.join("\n"));
  if (current.size !== versions)
    defects.push(`${current.size} current hashes instead of ${versions}`);
  if (messages.some((message) => currentHashes(message).size > 1))
    defects.push("one message lists two current hashes");
  const reports = messages.flatMap((message) =>
    [
      ...unwrapped(message).matchAll(
        /\bapproved text=([^\s`),]*), current text=([^\s`),]*)/g,
      ),
    ].map(([, approved, reported]) => ({ message, approved, reported })),
  );
  if (reports.length > 0 !== stale)
    defects.push(`${reports.length} stale approvals reported`);
  for (const { message, approved, reported } of reports) {
    if (!currentHashes(message).has(reported!))
      defects.push("the stale approval names another current hash");
    if (approved === reported)
      defects.push("the stale approval is of the current version");
  }
  const listed = (hashes: Set<string>) => [...hashes].sort().join();
  for (const [name, copy] of [
    ["bank", bankText],
    ["alone copy", alone],
  ] as const)
    if (copy !== "" && listed(hashValues(copy)) !== listed(all))
      defects.push(`the ${name} holds other hashes`);
  return defects;
}

const approvalFixtures: Record<string, ApprovalHashes> = {
  "SP-H1b": { versions: 1, stale: false },
  "SP-H5b": { versions: 1, stale: false },
  "SP-H10a": { versions: 1, stale: false },
  "SP-H11": { versions: 2, stale: false },
  "SP-H13b": { versions: 1, stale: false },
  "SP-E8a": { versions: 1, stale: true },
  "SP-E11b": { versions: 1, stale: false },
};

for (const [assertion, expected] of Object.entries(approvalFixtures))
  test(`the spec case holding ${assertion} serves complete, consistent hashes`, () => {
    const live = caseHolding("spec", assertion);
    assert.deepEqual(approvalHashDefects(live, expected), []);
  });

const firstHash = "4f2a".repeat(16);
const secondHash = "9b07".repeat(16);
const lists = (hash: string) =>
  `\`flow status\` lists \`hashes: spec.md text=${hash}\`.`;
const staleReport = (approved: string, reported: string) =>
  `It adds "(approved text=${approved}, current text=${reported})".`;

/** A case serving `contexts` as its turns, with the same facts in the bank. */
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
    sessions: caseConversations(...turns),
    bankText: contexts.join("\n"),
    alone: "",
    ...copies,
  };
}

const oneVersion = { versions: 1, stale: false };
const twoVersions = { versions: 2, stale: false };
const staleVersion = { versions: 1, stale: true };

for (const [name, contexts, expected] of [
  ["one version", [lists(firstHash)], oneVersion],
  ["an edited version", [lists(firstHash), lists(secondHash)], twoVersions],
  [
    "a stale approval",
    [`${lists(firstHash)} ${staleReport(secondHash, firstHash)}`],
    staleVersion,
  ],
] as const)
  test(`complete hashes of ${name} have no defects`, () => {
    const live = approvalCase([...contexts], { alone: contexts.join("\n") });
    assert.deepEqual(approvalHashDefects(live, expected), []);
  });

const hashCases: [string, LiveCase, ApprovalHashes, string[]][] = [
  [
    "omitted",
    approvalCase(["The review found nothing."]),
    oneVersion,
    ["0 current hashes instead of 1"],
  ],
  [
    "omitted after an edit",
    approvalCase([lists(firstHash), "The edit is staged."]),
    twoVersions,
    ["1 current hashes instead of 2"],
  ],
  ...[
    "",
    "4f2a",
    firstHash.slice(1),
    `${firstHash}a`,
    firstHash.toUpperCase(),
  ].map((hash): [string, LiveCase, ApprovalHashes, string[]] => [
    `given as "${hash}"`,
    approvalCase([lists(hash)]),
    oneVersion,
    [`incomplete hash "${hash}"`],
  ]),
  [
    "contradicted in the same message",
    approvalCase([`${lists(firstHash)} ${lists(secondHash)}`]),
    twoVersions,
    ["one message lists two current hashes"],
  ],
  [
    "missing from the report of a stale approval",
    approvalCase([lists(firstHash)]),
    staleVersion,
    ["0 stale approvals reported"],
  ],
  [
    "other than the one a stale approval names",
    approvalCase([`${lists(firstHash)} ${staleReport(firstHash, secondHash)}`]),
    staleVersion,
    ["the stale approval names another current hash"],
  ],
  [
    "the same as the stale approval's",
    approvalCase([`${lists(firstHash)} ${staleReport(firstHash, firstHash)}`]),
    staleVersion,
    ["the stale approval is of the current version"],
  ],
  [
    "other than the bank's",
    approvalCase([lists(firstHash)], { bankText: lists(secondHash) }),
    oneVersion,
    ["the bank holds other hashes"],
  ],
  [
    "other than the alone copy's",
    approvalCase([lists(firstHash)], { alone: lists(secondHash) }),
    oneVersion,
    ["the alone copy holds other hashes"],
  ],
];

for (const [name, live, expected, defects] of hashCases)
  test(`negative: a current hash ${name} is rejected`, () => {
    assert.deepEqual(approvalHashDefects(live, expected), defects);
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
