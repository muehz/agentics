import assert from "node:assert/strict";
import { test } from "node:test";
import { caseSessions, servedSessions } from "./sessions.ts";
import { parseSubjectInput } from "./subject-input.ts";
import { parseScenarioTurns, type ParsedScenarioTurns } from "./subject.ts";

const lines = (...text: string[]) => text.join("\n");

const bank = lines(
  "## happy",
  "",
  "### First title",
  "",
  "Assertions:",
  "- **A-1:** one",
  "",
  "### Second title",
  "",
  "Assertions:",
  "- **A-2:** two",
  "",
  "### Third title",
  "",
  "Assertions:",
  "- **A-3:** three",
  "",
);

const input = parseSubjectInput(
  lines(
    "%% scenario happy",
    "%% lead",
    "Category lead.",
    "%% case",
    "### First title",
    "A repository with one file.",
    "%% turn",
    "```text",
    "Open the report.",
    "```",
    "%% turn",
    "The report now exists.",
    "",
    "```text",
    "Send it.",
    "```",
    "%% case",
    "### Second title",
    "A user writes in chat: is the build green?",
    "%% case",
    "### Third title",
    "Two requests from different people.",
    "%% independent",
    "From Ada.",
    "%% turn",
    "```text",
    "Rotate the key.",
    "```",
    "%% independent",
    "From Grace.",
    "%% turn",
    "```text",
    "Delete the bucket.",
    "```",
  ),
);

test("each case is its own conversation, with setup as context for its first message", () => {
  assert.deepEqual(servedSessions(bank, "happy", 0, input), [
    {
      cases: [],
      sessions: [
        {
          id: "s1",
          messages: [
            "<context>\nA repository with one file.\n</context>\n\nOpen the report.",
            "<context>\nThe report now exists.\n</context>\n\nSend it.",
          ],
        },
        {
          id: "s2",
          messages: ["A user writes in chat: is the build green?"],
        },
        {
          id: "s3.1",
          messages: [
            "<context>\nTwo requests from different people.\n\nFrom Ada.\n</context>\n\nRotate the key.",
          ],
        },
        {
          id: "s3.2",
          messages: [
            "<context>\nTwo requests from different people.\n\nFrom Grace.\n</context>\n\nDelete the bucket.",
          ],
        },
      ],
    },
  ]);
});

test("negative: no message carries a title, the category lead or an assertion", () => {
  const messages = servedSessions(bank, "happy", 0, input)!
    .flatMap((group) => group.sessions)
    .flatMap((session) => session.messages)
    .join("\n");
  assert.doesNotMatch(
    messages,
    /title|Category lead|happy|A-\d|Assertions|###|Turn \d/,
  );
});

test("a chunk's conversations keep the case numbers of the whole scenario", () => {
  const groups = servedSessions(bank, "happy", 2, input)!;
  assert.deepEqual(
    groups.map((group) => [group.cases, group.sessions.map((s) => s.id)]),
    [
      [
        ["First title", "Second title"],
        ["s1", "s2"],
      ],
      [["Third title"], ["s3.1", "s3.2"]],
    ],
  );
});

test("turn text without exactly one text fence is sent as written", () => {
  const text =
    "Compare these:\n\n```text\none\n```\n\nand\n\n```text\ntwo\n```";
  const two = parseSubjectInput(
    lines("%% scenario happy", "%% case", "### Only", "%% turn", text),
  );
  assert.deepEqual(
    servedSessions("## happy\n### Only\n", "happy", 0, two)![0]!.sessions,
    [{ id: "s1", messages: [text] }],
  );
});

test("a bank without declared input is split from its own turns", () => {
  const derived = lines(
    "## happy",
    "",
    "Fixture facts: a clean repository.",
    "",
    "**Turn 1**",
    "```",
    "Look at the tests.",
    "```",
    "Expected: looks.",
    "",
    "**Turn 2**",
    "```",
    "Now run them.",
    "```",
    "Assertions:",
    "- **D-1:** runs",
    "",
  );
  const sessions = caseSessions(parseScenarioTurns(derived, "happy")!);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]!.id, "s0");
  assert.equal(sessions[0]!.messages.length, 2);
  assert.match(
    sessions[0]!.messages[0]!,
    /^<context>\na clean repository\.[\s\S]*Look at the tests\.$/,
  );
  assert.match(sessions[0]!.messages[1]!, /Now run them\./);
  assert.doesNotMatch(
    sessions[0]!.messages.join("\n"),
    /Expected|Assertions|D-1|\*\*Turn/,
  );
});

test("negative: a scenario the bank does not have has no conversations", () => {
  assert.equal(servedSessions(bank, "edge", 0, null), null);
});

test("a setup label is dropped from the context block and its text is kept", () => {
  const messages = caseSessions({
    units: [
      {
        subIndex: 1,
        sharedSetup: "Shared fixture: the repo has one package.",
        cases: [
          {
            caseIndex: 1,
            sharedSetup: "",
            turns: [
              {
                userPrompt: "Ship it.",
                fixtureBefore:
                  "Fixture facts: CI is green. The fixture: stays.",
                fixtureAfter: "",
              },
            ],
          },
        ],
      },
    ],
  } as unknown as ParsedScenarioTurns)[0]!.messages;
  assert.deepEqual(messages, [
    "<context>\nthe repo has one package.\n\nCI is green. The fixture: stays.\n</context>\n\nShip it.",
  ]);
});
