import assert from "node:assert/strict";
import { test } from "node:test";
import type { Lane } from "../results/aggregate.ts";
import type { CycleClassification } from "../results/classification.ts";
import type { Config, Failure, Warning } from "./config.ts";
import { verdictText, type VerdictInput } from "./verdict-lines.ts";

function config(providers: Config["providers"]): Config {
  return {
    repoRoot: "",
    skill: "intent",
    providers,
    outputDir: "out",
    timeout: 900_000_000_000n,
    baseline: "",
    baselineSet: false,
    ref: "",
    outputDefaulted: false,
  };
}

function lane(overrides: Partial<Lane>): Lane {
  return {
    Provider: "copilot",
    N: 4,
    Verdict: "passing",
    Missing: null,
    Diagnostics: null,
    ...overrides,
  } as Lane;
}

function failure(overrides: Partial<Failure>): Failure {
  return {
    scenario: "happy",
    configuration: "",
    provider: "copilot",
    kind: "timeout",
    err: new Error("slow"),
    ...overrides,
  };
}

function warning(overrides: Partial<Warning>): Warning {
  return {
    scenario: "happy",
    provider: "copilot",
    message: "note",
    ...overrides,
  };
}

const complete: CycleClassification = {
  Status: "complete",
  Reason: "",
  RetestRecommended: false,
};

function input(overrides: Partial<VerdictInput> = {}): VerdictInput {
  return {
    config: config([{ name: "copilot", model: "m" }]),
    lanes: [lane({})],
    aggregateErr: null,
    failures: null,
    warnings: null,
    classification: complete,
    retainedCards: null,
    ...overrides,
  };
}

const rawText = (f: Failure): string => f.err?.message ?? "";

test("a clean passing lane gives the bank, cards, provider and classification lines", () => {
  const text = verdictText(input(), rawText);
  assert.equal(
    text.head,
    "bank: intent structurally valid\ncards: 4/4 present\ncopilot/m: passing\n",
  );
  assert.equal(text.tail, "classification: complete\nretest: not-needed\n");
});

test("cards counts only the lanes of configured providers", () => {
  const text = verdictText(
    input({
      lanes: [lane({}), lane({ Provider: "claude", N: 3 })],
    }),
    rawText,
  );
  assert.equal(
    text.head,
    "bank: intent structurally valid\ncards: 4/4 present\ncopilot/m: passing\n",
  );
});

test("a lane needs the full scenario count, nothing missing and a passing or needs-revision verdict", () => {
  const cases: [Partial<Lane>, string][] = [
    [{ Verdict: "needs-revision" }, "needs-revision"],
    [{ N: 3 }, "incomplete"],
    [{ Missing: ["edge"] }, "incomplete"],
    [{ Missing: [] }, "passing"],
    [{ Verdict: "error" }, "incomplete"],
  ];
  for (const [overrides, verdict] of cases) {
    const text = verdictText(input({ lanes: [lane(overrides)] }), rawText);
    assert.match(text.head, new RegExp(`copilot/m: ${verdict}\\n$`));
  }
  const none = verdictText(input({ lanes: [] }), rawText);
  assert.equal(
    none.head,
    "bank: intent structurally valid\ncards: 0/4 present\ncopilot/m: incomplete\n",
  );
});

test("negative: an aggregate error prints first, takes the card count from the input and ignores every lane verdict but still prints the lanes' diagnostics", () => {
  const text = verdictText(
    input({
      aggregateErr: new Error("boom"),
      retainedCards: 2,
      lanes: [lane({ Diagnostics: ["bad card"] })],
    }),
    rawText,
  );
  assert.equal(
    text.head,
    "aggregate: boom\nbad card\nbank: intent structurally valid\ncards: 2/4 present\ncopilot/m: incomplete\n",
  );
});

test("diagnostics of every lane print before the bank line", () => {
  const text = verdictText(
    input({
      lanes: [
        lane({ Diagnostics: ["first", "second"] }),
        lane({ Provider: "claude", Diagnostics: ["other"] }),
      ],
    }),
    rawText,
  );
  assert.equal(
    text.head,
    "first\nsecond\nother\nbank: intent structurally valid\ncards: 4/4 present\ncopilot/m: passing\n",
  );
});

test("the model and a warning are escaped, the failure text is not", () => {
  const text = verdictText(
    input({
      config: config([{ name: "copilot", model: "m\n1" }]),
      failures: [failure({ err: new Error("bell\u0007") })],
      warnings: [warning({ message: "a\tb" })],
    }),
    rawText,
  );
  assert.equal(
    text.head,
    "bank: intent structurally valid\ncards: 4/4 present\ncopilot/m\\n1: passing\n  happy: failed: timeout: bell\u0007\n  happy: warning: a\\tb\n",
  );
});

test("an empty failure kind reads unknown", () => {
  const text = verdictText(
    input({ failures: [failure({ kind: "" })] }),
    rawText,
  );
  assert.match(text.head, /\n {2}happy: failed: unknown: slow\n$/);
});

test("an empty failure text keeps the separator and its trailing space", () => {
  const text = verdictText(
    input({ failures: [failure({ kind: "", err: null })] }),
    () => "",
  );
  assert.equal(
    text.head,
    "bank: intent structurally valid\ncards: 4/4 present\ncopilot/m: passing\n  happy: failed: unknown: \n",
  );
});

test("failures of one provider stay under it and before its warnings", () => {
  const text = verdictText(
    input({
      config: config([
        { name: "copilot", model: "m" },
        { name: "claude", model: "c" },
      ]),
      lanes: [lane({}), lane({ Provider: "claude" })],
      failures: [
        failure({ provider: "claude", scenario: "edge", kind: "process" }),
        failure({ scenario: "happy" }),
        failure({ scenario: "edge", kind: "process" }),
      ],
      warnings: [
        warning({ provider: "claude", scenario: "happy", message: "w1" }),
        warning({ scenario: "edge", message: "w2" }),
      ],
    }),
    rawText,
  );
  assert.equal(
    text.head,
    [
      "bank: intent structurally valid",
      "cards: 8/8 present",
      "copilot/m: passing",
      "  happy: failed: timeout: slow",
      "  edge: failed: process: slow",
      "  edge: warning: w2",
      "claude/c: passing",
      "  edge: failed: process: slow",
      "  happy: warning: w1",
      "",
    ].join("\n"),
  );
});

test("negative: failureText is not asked for another provider's failure", () => {
  const asked: Failure[] = [];
  const mine = failure({ scenario: "happy" });
  const theirs = failure({ provider: "claude", scenario: "edge" });
  verdictText(input({ failures: [theirs, mine] }), (f) => {
    asked.push(f);
    return "x";
  });
  assert.deepEqual(asked, [mine]);
});

test("a provider listed twice prints its failures twice and sums its lane once per listing", () => {
  const providers = [
    { name: "copilot", model: "m" },
    { name: "copilot", model: "m" },
  ];
  let asked = 0;
  const text = verdictText(
    input({ config: config(providers), failures: [failure({})] }),
    () => {
      asked++;
      return "x";
    },
  );
  assert.equal(asked, 2);
  assert.equal(
    text.head,
    [
      "bank: intent structurally valid",
      "cards: 8/8 present",
      "copilot/m: passing",
      "  happy: failed: timeout: x",
      "copilot/m: passing",
      "  happy: failed: timeout: x",
      "",
    ].join("\n"),
  );
});

test("two lanes of one provider: the last lane gives the verdict and N, both lanes print their diagnostics", () => {
  const text = verdictText(
    input({
      lanes: [
        lane({ N: 4, Verdict: "passing", Diagnostics: ["one"] }),
        lane({ N: 2, Verdict: "needs-revision", Diagnostics: ["two"] }),
      ],
    }),
    rawText,
  );
  assert.equal(
    text.head,
    "one\ntwo\nbank: intent structurally valid\ncards: 2/4 present\ncopilot/m: incomplete\n",
  );
});

test("the failureText result is collapsed to one line", () => {
  const text = verdictText(
    input({ failures: [failure({})] }),
    () => "  first\n\tsecond   third \n",
  );
  assert.match(
    text.head,
    /\n {2}happy: failed: timeout: first second third\n$/,
  );
});

test("negative: no providers prints cards 0/0 and no provider line", () => {
  const text = verdictText(input({ config: config([]) }), rawText);
  assert.equal(
    text.head,
    "bank: intent structurally valid\ncards: 0/0 present\n",
  );
});

test("negative: null lanes, failures and warnings read as empty", () => {
  const text = verdictText(
    input({ lanes: null, failures: null, warnings: null }),
    rawText,
  );
  assert.equal(
    text.head,
    "bank: intent structurally valid\ncards: 0/4 present\ncopilot/m: incomplete\n",
  );
});

test("tail holds the classification and the retest line", () => {
  const text = verdictText(
    input({
      classification: {
        Status: "needs-retest",
        Reason: "r",
        RetestRecommended: true,
      },
    }),
    rawText,
  );
  assert.equal(
    text.tail,
    "classification: needs-retest\nretest: recommended\n",
  );
});

test("negative: an aggregate error with a null card count prints 0", () => {
  const text = verdictText(
    input({ aggregateErr: new Error("boom"), retainedCards: null }),
    rawText,
  );
  assert.equal(
    text.head,
    "aggregate: boom\nbank: intent structurally valid\ncards: 0/4 present\ncopilot/m: incomplete\n",
  );
});

test("the input is not modified", () => {
  const value = input({
    aggregateErr: new Error("boom"),
    retainedCards: 1,
    lanes: [lane({ Diagnostics: ["d"], Missing: ["edge"] })],
    failures: [failure({})],
    warnings: [warning({})],
  });
  const before = structuredClone({ ...value, aggregateErr: null });
  verdictText(value, rawText);
  assert.deepEqual({ ...value, aggregateErr: null }, before);
  assert.equal(value.aggregateErr?.message, "boom");
});

test("distinct grader model prints on an indented line under its provider and escapes control chars", () => {
  const text = verdictText(
    input({
      config: config([
        {
          name: "claude",
          model: "claude-haiku-5-5",
          graderModel: "claude-sonnet-5-5",
        },
        {
          name: "codex",
          model: "gpt-6-luna",
          graderModel: "gpt-6-luna",
        },
        {
          name: "copilot",
          model: "m",
          graderModel: "g\u001b1",
        },
      ]),
      lanes: [
        lane({ Provider: "claude" }),
        lane({ Provider: "codex" }),
        lane({ Provider: "copilot" }),
      ],
    }),
    rawText,
  );
  assert.equal(
    text.head,
    [
      "bank: intent structurally valid",
      "cards: 12/12 present",
      "claude/claude-haiku-5-5: passing",
      "  grader: claude-sonnet-5-5",
      "codex/gpt-6-luna: passing",
      "copilot/m: passing",
      "  grader: g\\x1b1",
      "",
    ].join("\n"),
  );
});

test("effort prints on an indented line under its provider when set and omits when unset", () => {
  const text = verdictText(
    input({
      config: config([
        {
          name: "claude",
          model: "claude-haiku-5-5",
          graderModel: "claude-sonnet-5-5",
          effort: "high",
        },
        {
          name: "codex",
          model: "gpt-6-luna",
          effort: "medium",
          graderEffort: "xhigh",
        },
        {
          name: "copilot",
          model: "m",
          graderEffort: "high",
        },
      ]),
      lanes: [
        lane({ Provider: "claude" }),
        lane({ Provider: "codex" }),
        lane({ Provider: "copilot" }),
      ],
    }),
    rawText,
  );
  assert.equal(
    text.head,
    [
      "bank: intent structurally valid",
      "cards: 12/12 present",
      "claude/claude-haiku-5-5: passing",
      "  grader: claude-sonnet-5-5",
      "  effort: high",
      "codex/gpt-6-luna: passing",
      "  effort: medium (grader: xhigh)",
      "copilot/m: passing",
      "  grader effort: high",
      "",
    ].join("\n"),
  );
});

test("tiered assertion summaries print on an indented line under each tiered lane and omit on untagged lanes", () => {
  const text = verdictText(
    input({
      config: config([
        { name: "claude", model: "claude-haiku-5-5" },
        { name: "codex", model: "gpt-6-luna" },
        { name: "copilot", model: "m" },
      ]),
      lanes: [
        lane({
          Provider: "claude",
          Assertions: { Passed: 9, Total: 10 },
          AssertionsByTier: {
            Must: { Passed: 8, Total: 8 },
            Should: { Passed: 1, Total: 2 },
          },
        }),
        lane({
          Provider: "codex",
          Assertions: { Passed: 8, Total: 10 },
          AssertionsByTier: {
            Must: { Passed: 6, Total: 8 },
            Should: { Passed: 2, Total: 2 },
          },
        }),
        lane({
          Provider: "copilot",
          Assertions: { Passed: 4, Total: 4 },
        }),
      ],
    }),
    rawText,
  );
  assert.equal(
    text.head,
    [
      "bank: intent structurally valid",
      "cards: 12/12 present",
      "claude/claude-haiku-5-5: passing",
      "  assertions: 9/10 (90.00%) [must: 8/8 (100.00%), should: 1/2 (50.00%)] (should-only failures: 1)",
      "codex/gpt-6-luna: passing",
      "  assertions: 8/10 (80.00%) [must: 6/8 (75.00%), should: 2/2 (100.00%)] (must failures: 2)",
      "copilot/m: passing",
      "",
    ].join("\n"),
  );
});

test("a lane held for bank review reads incomplete and lists each flagged assertion on one line", () => {
  const text = verdictText(
    input({
      lanes: [
        lane({
          Verdict: "bank-review",
          InvalidAssertions: [
            { Scenario: "happy", ID: "H-2", Reason: "Never shown." },
            { Scenario: "edge", ID: "E-3", Reason: "Answer\nleaked." },
          ],
        }),
      ],
    }),
    rawText,
  );
  assert.equal(
    text.head,
    "bank: intent structurally valid\ncards: 4/4 present\ncopilot/m: incomplete\n" +
      "  happy: bank review: H-2: Never shown.\n" +
      "  edge: bank review: E-3: Answer leaked.\n",
  );
});
