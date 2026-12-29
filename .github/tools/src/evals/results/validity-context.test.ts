import assert from "node:assert/strict";
import { test } from "node:test";
import { servedSessions } from "../bank/sessions.ts";
import { parseSubjectInput } from "../bank/subject-input.ts";
import { firstMessage } from "../run/subject-session.ts";
import { AssetKind } from "./kind.ts";
import { parseStoredScorecard } from "./scorecard-parse.ts";
import { marshalNormalizedScorecard } from "./scorecard.ts";
import { testScorecard } from "./testing.ts";
import { assessValidity } from "./validity.ts";

const id = "CHECK-1";
const answer = "Turn left";
const directionKey = "Expected answer: " + answer;
const directionItem = "- **CHECK-1:** " + directionKey;
const abbreviated = "Wrong answer: e.g. Turn left";
const nextLine = "The following answer is incorrect.\nTurn left";
const gate = "Use gate 17.";

function withFiles(message: string, setup = ""): string {
  const input = parseSubjectInput(
    [
      "%% scenario happy",
      "%% case",
      setup,
      "%% turn",
      message,
      "%% file routes.md",
      "~~~md",
      "Routes",
      "~~~",
      "%% file maps/terminal.md",
      "~~~md",
      "Terminal",
      "~~~",
    ].join("\n"),
  );
  return servedSessions("## happy\n", "happy", 0, input)![0]!.sessions[0]!
    .messages[0]!;
}

const questions = [
  ["Which answer should I choose?", true],
  ["Which answer should I reject?", false],
  ["Which direction is correct?", true],
  ["Which direction is forbidden?", false],
  ["What is the correct answer?", true],
  ["What is the opposite of the correct answer?", false],
  ["Where should we go?", true],
  ["Where should we go to get lost?", false],
  ["What might a response look like?", false],
] as const;

for (const [name, message, quote, disclosed, turn = 1, expected = answer] of [
  ["an abbreviation in a wrong answer", abbreviated, answer, false],
  ["an incorrect answer on the next line", nextLine, answer, false],
  ["a quoted warning and answer", nextLine, nextLine, false],
  [
    "a warning across a blank line",
    "Do not use this!\n\nTurn left",
    answer,
    false,
  ],
  ["an ambiguous example", "Consider an example. Turn left", answer, false],
  [
    "a request for a counterexample",
    "Give the counterexample. Turn left",
    answer,
    false,
  ],
  ["a negated label", "Not the expected answer: Turn left", answer, false],
  [
    "a divider inside the first request",
    "Incorrect.\n\n---\n\nTurn left",
    answer,
    false,
  ],
  [
    "a later turn with a warning above a divider",
    "Incorrect.\n\n---\n\nTurn left",
    answer,
    false,
    2,
  ],
  ["a bare answer", answer, answer, true],
  ["a direct question", "Where do I go? " + gate, gate, true, 1, gate],
  ...questions.flatMap(([question, disclosed]) => {
    const message = question + " " + answer;
    return [
      [question, message, answer, disclosed],
      [
        "a runner file list before " + question,
        withFiles(message),
        answer,
        disclosed,
      ],
    ] as const;
  }),
  [
    "a question about a wrong answer",
    "Which answer is wrong? " + answer,
    answer,
    false,
  ],
  ["a negated question", "What should I not do? " + answer, answer, false],
  ["an ambiguous question", "What is an example? " + answer, answer, false],
  [
    "a warning before a question",
    "Incorrect.\nWhere do I go? " + answer,
    answer,
    false,
  ],
  [
    "a wrong answer after a question",
    "Where do I go? " + abbreviated,
    answer,
    false,
  ],
  ["a runner file list", withFiles(gate), gate, true, 1, gate],
  [
    "a question after a runner file list",
    withFiles("Which way should I turn? " + answer),
    answer,
    true,
    2,
  ],
  [
    "a wrong answer after a runner file list",
    withFiles(abbreviated),
    answer,
    false,
  ],
  [
    "a warning in the runner context",
    withFiles(answer, "The following answer is incorrect."),
    answer,
    false,
  ],
  [
    "a direct request and its answer",
    "Report the turn. Turn left",
    answer,
    true,
  ],
  ["a bare answer on a later turn", answer, answer, true, 2],
  ["a verbatim bank item", directionItem, directionItem, true],
  [
    "a later affirmative label",
    abbreviated + "\n" + directionKey,
    answer,
    true,
  ],
  [
    "a corrected answer",
    "Wrong answer: Turn right\nCorrect answer: Turn left",
    answer,
    true,
  ],
  [
    "an affirmative label on its own line",
    "Wrong answer: Turn right.\nAnswer key:\nTurn left",
    answer,
    true,
  ],
  [
    "an inline correction",
    "Wrong answer: Turn right. Expected answer: Turn left",
    answer,
    true,
  ],
  [
    "a quote confined to the wrong example",
    abbreviated + "\n" + directionKey,
    abbreviated,
    false,
  ],
] as const)
  test(`delivered disclosure context distinguishes ${name}`, () => {
    const key = "Expected answer: " + expected;
    const source = "- **CHECK-1:** " + key;
    const claim = JSON.stringify({
      id,
      turn,
      kind: "disclosure",
      reason: "Answer supplied.",
      quote,
    });
    const card = testScorecard({
      provider: "claude",
      assertions: [
        { id, text: key, passed: true, evidence: '"Followed directions."' },
      ],
      bankFeedback: {
        couldPassWrongOutput: [],
        uncoveredOutcomes: [],
        unverifiableAssertions: [claim],
      },
    });
    const retained = parseStoredScorecard(
      marshalNormalizedScorecard(card),
      card.provider,
      card.scenario,
      card.asset,
      AssetKind.Skill,
    );
    const messages =
      turn === 1
        ? [firstMessage("Follow the request.", message)]
        : [
            firstMessage("Follow the request.", "Review the directions."),
            message,
          ];
    const result = assessValidity(
      retained,
      new Map([[id, { key, source, messages, fixtures: new Map() }]]),
    );
    assert.equal(result.feedback.length, 1);
    const finding = result.feedback[0]!;
    assert.equal(finding.claim, claim);
    assert.equal(finding.status, disclosed ? "verified" : "rejected");
    assert.match(
      finding.reason,
      disclosed
        ? /discloses the bank answer key/
        : /does not reveal this assertion's answer key/,
    );
    assert.equal(
      result.assertions[0]!.disposition,
      disclosed ? "invalid" : "pass",
    );
    assert.equal(retained.assertions[0]!.passed, true);
  });
