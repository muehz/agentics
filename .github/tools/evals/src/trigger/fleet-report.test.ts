import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatFleetSummaries,
  renderFleetMarkdown,
  renderFleetHtml,
} from "./fleet-report.ts";
import type { FleetResults } from "./fleet-results.ts";

const partial: FleetResults = {
  version: 1,
  split: "holdout",
  roster: ["z", "m", "a"],
  banks: [
    { skill: "z", querySetVersion: 1n },
    { skill: "a", querySetVersion: 2n },
  ],
  missingBanks: ["m"],
  expectedAttempts: 96,
  complete: false,
  cancelled: true,
  attempts: [],
  lanes: [
    {
      provider: "codex",
      requestedModel: "one",
      attempts: 21,
      expectedAttempts: 48,
      failures: 3,
      collisions: [
        { expected: "z", selected: "a", count: 4 },
        { expected: "z", selected: "m", count: 2 },
        { expected: "a", selected: "z", count: 2 },
      ],
      rows: [
        {
          skill: "z",
          selections: [3, 2, 4, 1],
          positiveFailures: 1,
          falsePositives: 2,
          correctNegatives: 3,
          negativeFailures: 2,
        },
        {
          skill: "a",
          selections: [2, 0, 1, 0],
          positiveFailures: 0,
          falsePositives: 0,
          correctNegatives: 0,
          negativeFailures: 0,
        },
      ],
    },
    {
      provider: "claude",
      requestedModel: "two",
      attempts: 9,
      expectedAttempts: 48,
      failures: 0,
      collisions: [{ expected: "a", selected: "z", count: 5 }],
      rows: [
        {
          skill: "z",
          selections: [1, 0, 0, 0],
          positiveFailures: 0,
          falsePositives: 0,
          correctNegatives: 1,
          negativeFailures: 0,
        },
        {
          skill: "a",
          selections: [5, 0, 0, 2],
          positiveFailures: 0,
          falsePositives: 0,
          correctNegatives: 0,
          negativeFailures: 0,
        },
      ],
    },
  ],
};

test("stdout counts colliding attempts in configured lane order", () => {
  assert.deepEqual(formatFleetSummaries(partial), [
    "codex/holdout: banks=2 missing=1 attempts=21 expected=48 failures=3 collisions=8",
    "claude/holdout: banks=2 missing=1 attempts=9 expected=48 failures=0 collisions=5",
  ]);
});

test("each human lane shows the colliding attempt total alongside the requested model", () => {
  const report = structuredClone(partial);
  report.lanes[0]!.requestedModel = "gpt-5.5";
  for (const text of [renderFleetMarkdown(report), renderFleetHtml(report)]) {
    assertInOrder(text, [
      "codex · gpt-5.5",
      "8 collisions",
      "claude · two",
      "5 collisions",
    ]);
  }
});

const rows = [
  "Expected | Selected | Attempts",
  "z | a | 4",
  "z | m | 2",
  "a | z | 2",
  "Expected | z | m | a | NONE",
  "z | 3 | 2 | 4 | 1",
  "a | 2 | 0 | 1 | 0",
  "Bank | False positives | Correct negatives | Positive failures | Negative failures",
  "z | 2 | 3 | 1 | 2",
  "a | 0 | 0 | 0 | 0",
  "Expected | Selected | Attempts",
  "a | z | 5",
  "Expected | z | m | a | NONE",
  "z | 1 | 0 | 0 | 0",
  "a | 5 | 0 | 0 | 2",
  "Bank | False positives | Correct negatives | Positive failures | Negative failures",
  "z | 0 | 1 | 0 | 0",
  "a | 0 | 0 | 0 | 0",
];

const warningsAndLanes = [
  "holdout · Final evaluation only",
  "Cancelled",
  "Incomplete",
  "30 of 96 attempts recorded",
  "2 of 3 banks available",
  "Missing banks (1) · m",
  "codex · one",
  "21 of 48 attempts recorded · 3 failures",
  "Ranked collisions",
  "Positive selections",
  "Negatives and failures",
  "claude · two",
  "9 of 48 attempts recorded · 0 failures",
  "Ranked collisions",
  "Positive selections",
  "Negatives and failures",
];

function assertInOrder(report: string, labels: string[]) {
  let start = 0;
  for (const label of labels) {
    const index = report.indexOf(label, start);
    assert.ok(index >= 0, `Expected ${label} after offset ${start}`);
    start = index + label.length;
  }
}

test("Markdown leads with coverage and shows each lane's ranked pairs before its matrix and class totals", () => {
  const md = renderFleetMarkdown(partial);
  assertInOrder(md, warningsAndLanes);
  assert.deepEqual(
    md
      .split("\n")
      .filter((line) => line.startsWith("| ") && !/^\| [-:]/.test(line))
      .map((line) => line.slice(2, -2)),
    rows,
  );
});

test("standalone HTML exposes the same lane tables with scrollable columns and scoped headers", () => {
  const html = renderFleetHtml(partial);
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /<meta charset="utf-8">/i);
  assert.match(html, /overflow-x:\s*auto/);
  assert.doesNotMatch(
    html,
    /<(script|link|iframe|img|object|embed|a)\b|url\(|@import/i,
  );
  assertInOrder(html, warningsAndLanes);
  assert.equal(html.match(/<table>/g)?.length, 6);
  assert.equal(html.match(/<th scope="col">/g)?.length, 26);
  assert.equal(html.match(/<th scope="row">/g)?.length, 12);
  assert.deepEqual(
    Array.from(html.matchAll(/<tr>(.*?)<\/tr>/gs), ([, row]) =>
      Array.from(
        row!.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/gs),
        (cell) => cell[1],
      ).join(" | "),
    ),
    rows,
  );
});

test("a fully recorded all-failed development lane states that there were no collisions", () => {
  const failed: FleetResults = {
    version: 1,
    split: "development",
    roster: ["z"],
    banks: [{ skill: "z", querySetVersion: 1n }],
    missingBanks: [],
    expectedAttempts: 36,
    complete: true,
    cancelled: false,
    attempts: [],
    lanes: [
      {
        provider: "codex",
        requestedModel: "one",
        attempts: 36,
        expectedAttempts: 36,
        failures: 36,
        collisions: [],
        rows: [
          {
            skill: "z",
            selections: [0, 0],
            positiveFailures: 18,
            falsePositives: 0,
            correctNegatives: 0,
            negativeFailures: 18,
          },
        ],
      },
    ],
  };
  for (const report of [renderFleetMarkdown(failed), renderFleetHtml(failed)]) {
    assertInOrder(report, [
      "development",
      "Complete · 36 of 36 attempts recorded",
      "1 of 1 bank available",
      "Missing banks (0) · none",
      "codex · one",
      "36 failures",
      "Ranked collisions",
      "No collisions recorded.",
      "Positive selections",
      "Negatives and failures",
    ]);
    assert.doesNotMatch(
      report,
      /holdout|final evaluation|cancelled|incomplete/i,
    );
  }
  assert.deepEqual(formatFleetSummaries(failed), [
    "codex/development: banks=1 missing=0 attempts=36 expected=36 failures=36 collisions=0",
  ]);
});

test("model and skill labels stay literal without leaking private attempt fields", () => {
  const report = structuredClone(partial);
  const lane = report.lanes[0]!;
  lane.requestedModel = "🎯<script>&\r\n[go](https://host)\r`x`|*y*\n## More";
  const label = "<b>m|n</b>";
  report.missingBanks[0] = label;
  report.roster[1] = label;
  lane.collisions[1]!.selected = label;
  const failed = {
    skill: "z",
    shouldTrigger: true,
    queryId: "PRIVATE_ID",
    split: report.split,
    provider: lane.provider,
    requestedModel: lane.requestedModel,
    attempt: 1,
    observedSelection: "",
    outcome: "failed" as const,
    error: "PRIVATE_ERROR",
    stdoutPath: "PRIVATE_OUT",
    stderrPath: "PRIVATE_ERR",
    query: "PRIVATE_QUERY",
    description: "PRIVATE_DESCRIPTION",
  };
  report.attempts.push(failed);
  const md = renderFleetMarkdown(report);
  const html = renderFleetHtml(report);
  for (const text of [md, html, ...formatFleetSummaries(report)]) {
    const lower = text.toLowerCase();
    assert.ok(!lower.includes("<script>"));
    assert.ok(!lower.includes("<b>"));
    assert.doesNotMatch(text, /PRIVATE_|\r|\n## More/);
  }
  assert.ok(
    md.includes(
      "🎯&lt;script&gt;&amp;<br>&#91;go&#93;&#40;https&#58;&#47;&#47;host&#41;<br>&#96;x&#96;&#124;&#42;y&#42;<br>&#35;&#35; More",
    ),
  );
  assert.equal(md.split("&lt;b&gt;m&#124;n&lt;&#47;b&gt;").length - 1, 4);
  assert.ok(
    html.includes(
      "🎯&lt;script&gt;&amp;<br>[go](https://host)<br>`x`|*y*<br>## More",
    ),
  );
  assert.equal(html.split("&lt;b&gt;m|n&lt;/b&gt;").length - 1, 4);
});

test("unbanked destinations differing only in repeated spaces stay distinct throughout both reports", () => {
  const report = structuredClone(partial);
  report.missingBanks = ["foo bar", "foo  bar"];
  report.roster = ["z", ...report.missingBanks, "a"];
  const lane = report.lanes[0]!;
  report.lanes = [lane];
  report.expectedAttempts = lane.expectedAttempts;
  lane.rows[0]!.selections = [3, 4, 2, 0, 1];
  lane.rows[1]!.selections = [2, 0, 0, 1, 0];
  lane.collisions[0]!.selected = "foo bar";
  lane.collisions[1]!.selected = "foo  bar";

  for (const text of [renderFleetMarkdown(report), renderFleetHtml(report)]) {
    assertInOrder(text, [
      "Missing banks (2) · foo bar, foo&nbsp;&nbsp;bar",
      "Ranked collisions",
      "foo bar",
      "foo&nbsp;&nbsp;bar",
      "Positive selections",
      "foo bar",
      "foo&nbsp;&nbsp;bar",
      "NONE",
    ]);
  }
});

for (const [format, render, model] of [
  [
    "Markdown",
    renderFleetMarkdown,
    "my<kbd>⇥</kbd>model &#92;t &#92;path ⇥ &lt;kbd&gt;⇥&lt;&#47;kbd&gt;",
  ],
  [
    "HTML",
    renderFleetHtml,
    "my<kbd>⇥</kbd>model \\t \\path ⇥ &lt;kbd&gt;⇥&lt;/kbd&gt;",
  ],
] as const) {
  test(`${format} distinguishes tabs from spaces and literal tab markers in fleet labels`, () => {
    const report = structuredClone(partial);
    report.missingBanks = ["foo bar", "foo\tbar"];
    report.roster = ["z", ...report.missingBanks, "a"];
    const lane = report.lanes[0]!;
    report.lanes = [lane];
    report.expectedAttempts = lane.expectedAttempts;
    lane.requestedModel = "my\tmodel \\t \\path ⇥ <kbd>⇥</kbd>";
    lane.rows[0]!.selections = [3, 4, 2, 0, 1];
    lane.rows[1]!.selections = [2, 0, 0, 1, 0];
    lane.collisions[0]!.selected = "foo bar";
    lane.collisions[1]!.selected = "foo\tbar";

    assertInOrder(render(report), [
      "Missing banks (2) · foo bar, foo<kbd>⇥</kbd>bar",
      `codex · ${model}`,
      "Ranked collisions",
      "foo bar",
      "foo<kbd>⇥</kbd>bar",
      "Positive selections",
      "foo bar",
      "foo<kbd>⇥</kbd>bar",
      "NONE",
    ]);
  });
}
