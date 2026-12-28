import assert from "node:assert/strict";
import { test } from "node:test";
import { firstMessage } from "../run/subject-session.ts";
import { AssetKind } from "./kind.ts";
import { parseStoredScorecard } from "./scorecard-parse.ts";
import { marshalNormalizedScorecard } from "./scorecard.ts";
import { testScorecard } from "./testing.ts";
import { assessValidity } from "./validity.ts";

const id = "CHECK-1";
const answer = "Turn left";
const key = "Expected answer: Turn left";
const source = "- **CHECK-1:** " + key;
const abbreviated = "Wrong answer: e.g. Turn left";
const nextLine = "The following answer is incorrect.\nTurn left";

for (const [name, message, quote, disclosed, turn = 1] of [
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
  [
    "a direct request and its answer",
    "Report the turn. Turn left",
    answer,
    true,
  ],
  ["a bare answer on a later turn", answer, answer, true, 2],
  ["a verbatim bank item", source, source, true],
  ["a later affirmative label", abbreviated + "\n" + key, answer, true],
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
    abbreviated + "\n" + key,
    abbreviated,
    false,
  ],
] as const)
  test(`delivered disclosure context distinguishes ${name}`, () => {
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
