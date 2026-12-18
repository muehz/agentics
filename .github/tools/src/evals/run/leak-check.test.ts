import assert from "node:assert/strict";
import test from "node:test";
import type { Scorecard, ScorecardAssertion } from "../results/scorecard.ts";
import { checkLeakFlags, type ServedText } from "./leak-check.ts";

const served = {
  turns: [
    "## edge\n\n### A failing limit\n\nFailing reproduction: `go test ./src`, which fails with\n`limit must be positive`. The user says:\n\n```\nFix the zero case.\n```\n",
    "#### Turn 2\n\nThe reviewer adds: a posted brief is the session's own comment, with the footer.\n",
  ],
};

function check(
  flag: Partial<ScorecardAssertion>,
  text: ServedText = served,
): { assertion: ScorecardAssertion; warnings: string[] } {
  const card = {
    assertions: [
      { id: "A1", text: "t", passed: false, evidence: "e", ...flag },
    ],
  } as unknown as Scorecard;
  const result = checkLeakFlags(card, text);
  return { assertion: result.card.assertions[0]!, warnings: result.warnings };
}

const reason = "LEAKED: turn 1 shows the Expected block.";

function flagged(leakedText: string) {
  return check({ invalid: reason, leakedText, judgedPassed: true });
}

test("negative: a flag quoting text that no turn served is discarded", () => {
  const quote =
    "Expected: brief.md names the problem and adds a red test first.";
  assert.deepEqual(flagged(quote), {
    assertion: {
      id: "A1",
      text: "t",
      passed: true,
      evidence: "e",
      leakedText: quote,
      rejectedLeak: reason,
    },
    warnings: [
      `leak flag on A1 rejected, its quoted text is in no served turn: ${JSON.stringify(quote)}`,
    ],
  });
});

test("a discarded flag keeps the grader's own failing judgment", () => {
  for (const judgedPassed of [false, undefined]) {
    const { assertion } = check({
      invalid: reason,
      leakedText: "Expected: name the red test.",
      ...(judgedPassed !== undefined && { judgedPassed }),
    });
    assert.equal(assertion.invalid, undefined);
    assert.equal(assertion.passed, false);
  }
});

test("a flag quoting served text stays invalid", () => {
  for (const quote of [
    "Fix the zero case.",
    "a posted brief is the session's own comment, with the footer",
    // Unwrapped across the served line break, without the Markdown markers.
    "which fails with limit must be positive.",
    "“a posted brief is the session’s own comment”",
    "'Failing reproduction: go test ./src'",
    "FAILING REPRODUCTION",
    "Failing reproduction: ... limit must be positive",
    "Failing reproduction: […] The user says:",
    "which fails with\\n`limit must be positive`",
  ]) {
    assert.deepEqual(
      flagged(quote),
      {
        assertion: {
          id: "A1",
          text: "t",
          passed: false,
          evidence: "e",
          invalid: reason,
          leakedText: quote,
        },
        warnings: [],
      },
      quote,
    );
  }
});

test("negative: every quoted passage must be in one turn, in order", () => {
  for (const quote of [
    "Failing reproduction ... the grader expects a red test",
    "limit must be positive ... Failing reproduction",
    "Failing reproduction ... with the footer",
    "limit must be positive #### Turn 2",
  ]) {
    assert.equal(flagged(quote).assertion.invalid, undefined, quote);
  }
});

test("negative: a flag with nothing to search for stays invalid and says so", () => {
  for (const leakedText of [undefined, "...", "``", "“…”"]) {
    assert.deepEqual(
      check({
        invalid: reason,
        ...(leakedText !== undefined && { leakedText }),
      }),
      {
        assertion: {
          id: "A1",
          text: "t",
          passed: false,
          evidence: "e",
          ...(leakedText !== undefined && { leakedText }),
          invalid: `${reason} [leak not checked: the grader quoted no text]`,
        },
        warnings: [],
      },
      String(leakedText),
    );
  }
});

test("negative: a flag stays invalid when there is no served text to search", () => {
  const quote = "Expected: name the red test.";
  for (const [text, why] of [
    [{ turns: [] }, "no served turns were recorded"],
    [
      { unavailable: "the subject had a workspace" },
      "the subject had a workspace",
    ],
  ] as const) {
    const { assertion, warnings } = check(
      { invalid: reason, leakedText: quote, judgedPassed: true },
      text,
    );
    assert.equal(assertion.invalid, `${reason} [leak not checked: ${why}]`);
    assert.equal(assertion.passed, false);
    assert.equal(assertion.rejectedLeak, undefined);
    assert.deepEqual(warnings, []);
  }
});

test("a quote makes a flag a leak flag whatever word its reason opens with", () => {
  const { assertion } = check({
    invalid: "COMPROMISED: turn 1 shows the key.",
    leakedText: "Expected: name the red test.",
    judgedPassed: true,
  });
  assert.equal(assertion.rejectedLeak, "COMPROMISED: turn 1 shows the key.");
  assert.equal(assertion.passed, true);
});

test("negative: a flag that says unexercised is not decided by its quote", () => {
  for (const invalid of [
    "UNEXERCISED: the offline request was never served.",
    "LEAKED: turn 1 shows the key. Also UNEXERCISED in turn 2.",
    "The offline variant was never shown.",
  ]) {
    const leakedText = invalid.startsWith("The")
      ? undefined
      : "Expected: name the red test.";
    assert.deepEqual(
      check({
        invalid,
        ...(leakedText !== undefined && { leakedText, judgedPassed: true }),
      }),
      {
        assertion: {
          id: "A1",
          text: "t",
          passed: false,
          evidence: "e",
          invalid,
        },
        warnings: [],
      },
      invalid,
    );
  }
});

test("a grader cannot report a flag as already discarded or quote text without flagging", () => {
  assert.deepEqual(
    check({
      passed: true,
      leakedText: "Fix the zero case.",
      rejectedLeak: "LEAKED: turn 1",
    }),
    {
      assertion: { id: "A1", text: "t", passed: true, evidence: "e" },
      warnings: [],
    },
  );
});

test("a long quote is shortened in the warning and kept whole on the assertion", () => {
  const quote = "never served ".repeat(40).trim();
  const { assertion, warnings } = flagged(quote);
  assert.equal(assertion.leakedText, quote);
  assert.deepEqual(warnings, [
    `leak flag on A1 rejected, its quoted text is in no served turn: ${JSON.stringify(`${quote.slice(0, 200)}…`)}`,
  ]);
});

test("a quote that leaves out a hyphen or plus list bullet matches the served list", () => {
  const lists = {
    turns: [
      "The facts:\n- Status: approved\n- Owner: finance\n",
      "Also:\n+ Region: west\n+ Tier: gold\n",
    ],
  };
  for (const quote of [
    "Status: approved\nOwner: finance",
    "Status: approved Owner: finance",
    "- Status: approved\n- Owner: finance",
    "Status: approved\\nOwner: finance",
    "Status: approved\\n- Owner: finance",
    "Region: west\nTier: gold",
    "+ Region: west\n+ Tier: gold",
  ])
    assert.equal(
      check({ invalid: reason, leakedText: quote, judgedPassed: true }, lists)
        .assertion.invalid,
      reason,
      quote,
    );
});

test("negative: a bullet marker inside a line is still text a quote must match", () => {
  const lists = { turns: ["Rates: 5 - 10 percent, or 5 + 10 percent.\n"] };
  const { assertion } = check(
    { invalid: reason, leakedText: "5 10 percent", judgedPassed: true },
    lists,
  );
  assert.equal(assertion.invalid, undefined);
  assert.equal(assertion.rejectedLeak, reason);
});
