import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { decodeByteString } from "../../encoding/byte-string.ts";
import type { AssertionAdjudication } from "../../results/adjudication.ts";
import { usageStats, type Lane } from "../../results/aggregate.ts";
import type { ConfigurationComparison } from "../../results/comparison.ts";
import type { Scorecard } from "../../results/scorecard.ts";
import {
  emptyAggregateRun,
  type Configuration,
  type Data,
  type Observation,
} from "../types.ts";
import { render, renderViewHtml, viewLabel } from "./render.ts";

const bundledTemplate = readFileSync(
  new URL("./templates/view.html", import.meta.url),
  "utf8",
);

/** What Go's rune conversion makes of a malformed byte. */
const replacement = String.fromCodePoint(0xfffd);

const zeroCost = { N: 0, Mean: 0, Min: 0n, Max: 0n, Spread: 0n };

function zeroCard(overrides: Partial<Scorecard> = {}): Scorecard {
  return {
    artifacts: [],
    observation: null,
    assertions: [],
    claims: [],
    bankFeedback: null,
    durationMs: null,
    tokens: null,
    configuration: "",
    provider: "",
    requestedModel: "",
    reportedModel: "",
    asset: "",
    scenario: "",
    scores: {},
    evidence: "",
    highestRisk: "",
    topFix: "",
    recommendation: "",
    ...overrides,
  };
}

function zeroObservation(overrides: Partial<Observation> = {}): Observation {
  return {
    Adjudication: null,
    AdjudicationStatus: "",
    AdjudicatedAssertions: { Passed: 0, Total: 0 },
    AdjudicatedRows: null,
    Excluded: false,
    SemanticStatus: "",
    Scenario: "",
    Provider: "",
    RequestedModel: "",
    FeedbackKey: "",
    PreviousStatus: "",
    PreviousCard: null,
    PreviousCriteria: null,
    Card: null,
    Materials: null,
    ...overrides,
  };
}

function zeroData(overrides: Partial<Data> = {}): Data {
  return {
    Results: "",
    Coverage: "",
    Complete: false,
    Run: emptyAggregateRun(),
    Diagnostics: null,
    Configurations: null,
    Previous: null,
    ...overrides,
  };
}

function zeroLane(overrides: Partial<Lane> = {}): Lane {
  return {
    Provider: "",
    RequestedModel: "",
    ReportedModels: null,
    N: 0,
    Overall: 0,
    MinScenario: 0,
    Verdict: "",
    ByCriterion: {},
    ScenarioOveralls: null,
    Recommendations: null,
    TopFixes: null,
    Missing: null,
    Diagnostics: null,
    Assertions: { Passed: 0, Total: 0 },
    ScenarioAssertions: null,
    AdjudicatedAssertions: { Passed: 0, Total: 0 },
    DurationMS: zeroCost,
    Tokens: zeroCost,
    ...overrides,
  };
}

function configuration(overrides: Partial<Configuration> = {}): Configuration {
  return {
    Name: "with_skill",
    Leaf: { Lanes: [], Cards: {}, ExcludedCards: {} },
    Observations: null,
    SubScenarioCoverage: null,
    ...overrides,
  };
}

function withLanes(lanes: Lane[], extra: Partial<Configuration> = {}) {
  return configuration({
    Leaf: { Lanes: lanes, Cards: {}, ExcludedCards: {} },
    ...extra,
  });
}

function comparison(
  overrides: Partial<ConfigurationComparison> = {},
): ConfigurationComparison {
  return {
    Configuration: "without_skill",
    Provider: "codex",
    Rubric: null,
    Complete: true,
    Pairs: 1,
    Expected: 1,
    Criteria: {},
    DurationMS: { N: 0, Current: 0, Control: 0, Delta: 0 },
    Tokens: { N: 0, Current: 0, Control: 0, Delta: 0 },
    Flags: null,
    Missing: null,
    ...overrides,
  };
}

function page(data: Data, template?: string): string {
  return renderViewHtml(
    data,
    template === undefined ? {} : { template },
  ).toString("utf8");
}

/** Decodes the entities the Go escaper writes, as html.UnescapeString does. */
function unescape(body: string): string {
  const names: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
  };
  return body.replace(/&(#\d+|amp|lt|gt|quot);/g, (_, name: string) =>
    name.startsWith("#")
      ? String.fromCodePoint(Number(name.slice(1)))
      : names[name]!,
  );
}

const compact = (body: string) => body.replace(/\s+/g, " ");
const squeezed = (body: string) => body.replace(/\s+/g, "");

function scriptOf(body: string): string {
  const rest = body.slice(body.indexOf("<script>") + "<script>".length);
  return rest.slice(0, rest.indexOf("</script>"));
}

function cspHash(body: string): string {
  const found = /script-src '(sha256-[^']+)'/.exec(unescape(body));
  assert.ok(found, "page carries a script-src hash");
  return found[1]!;
}

function sha256Base64(text: string): string {
  return `sha256-${createHash("sha256").update(text, "utf8").digest("base64")}`;
}

const hostile = `</pre><svg onload="alert(1)"> & ' "`;

// oracle: TestStaticScriptCSPNormalizesCRLF (one static script and its forbidden constructs)
test("the CSP hash is that of the script the page emits", () => {
  const body = page(zeroData());
  assert.equal(body.split("<script>").length, 2);
  assert.equal(cspHash(body), sha256Base64(scriptOf(body)));
  for (const forbidden of [
    "innerHTML",
    "eval(",
    "fetch(",
    "XMLHttpRequest",
    "{{",
  ])
    assert.ok(!scriptOf(body).includes(forbidden), forbidden);
});

// oracle: TestStaticScriptCSPNormalizesCRLF
test("negative: the CSP hash covers the LF-normalized script when the template has CRLF line ends", () => {
  const crlf = bundledTemplate
    .replaceAll("\r\n", "\n")
    .replaceAll("\n", "\r\n");
  assert.ok(crlf.includes("\r\n"));
  const body = page(zeroData(), crlf);
  assert.ok(!body.includes("\r"), "the page is LF-only");
  assert.equal(cspHash(body), sha256Base64(scriptOf(body)));
  assert.equal(body, page(zeroData()), "CRLF and LF sources render one page");
});

test("negative: a template without its script element fails to render", () => {
  assert.throws(
    () => page(zeroData(), bundledTemplate.replace("</script>", "")),
    { message: "bundled viewer script missing" },
  );
  assert.throws(
    () => page(zeroData(), bundledTemplate.replace("<script>", "")),
    { message: "bundled viewer script missing" },
  );
});

test("the page states completeness", () => {
  assert.ok(compact(page(zeroData())).includes("Run incomplete"));
  assert.ok(
    compact(page(zeroData({ Complete: true }))).includes("Run complete"),
  );
  assert.ok(
    compact(page(zeroData({ Complete: true }))).includes(
      "Execution completeness: complete.",
    ),
  );
});

function hostileCard(): Scorecard {
  return zeroCard({
    topFix: hostile,
    tokens: 0n,
    evidence: '{"sample":true}',
    assertions: [
      {
        id: "a",
        text: hostile,
        passed: false,
        evidence: '{"quote":"<unsafe>"}',
      },
    ],
    claims: [
      { text: hostile, verified: false, evidence: '{"quote":"<unsafe>"}' },
    ],
    bankFeedback: {
      couldPassWrongOutput: [],
      uncoveredOutcomes: [hostile],
      unverifiableAssertions: [],
    },
  });
}

function observationData(card: Scorecard | null): Data {
  return zeroData({
    Configurations: [
      configuration({
        Observations: [
          zeroObservation({ Scenario: "happy", Provider: "codex", Card: card }),
        ],
      }),
    ],
  });
}

// oracle: TestEscapedOptionalEvidenceAndRenderFailure (escaping and optional values)
test("hostile evidence appears only escaped and optional values survive in the JSON blocks", () => {
  const body = page(observationData(hostileCard()));
  assert.ok(!body.includes("<svg"));
  assert.ok(body.includes("&lt;svg") || body.includes("\\u003csvg"));
  assert.ok(!body.includes('onload="'));
  const decoded = unescape(body);
  for (const want of [
    '"passed": false',
    '"verified": false',
    '"tokens": 0',
    '"bank_feedback"',
    `<dd>${hostile}</dd>`,
  ])
    assert.ok(decoded.includes(want), `lost ${want}`);
});

test("negative: every evidence slot escapes hostile text", () => {
  const adjudication: AssertionAdjudication = {
    version: 1,
    scorecardSha256: "",
    graderPromptSha256: "",
    graderStdoutSha256: "",
    sourceReviewSha256: "",
    reviewer: hostile,
    reviewerKind: hostile,
    independent: true,
    summary: hostile,
    assertions: [],
  };
  const data = zeroData({
    Results: hostile,
    Coverage: hostile,
    Diagnostics: [hostile],
    Previous: zeroData({ Results: hostile, Diagnostics: [hostile] }),
    Run: {
      ...emptyAggregateRun(),
      Comparisons: [
        comparison({
          Configuration: hostile,
          Provider: hostile,
          Missing: [hostile],
          Flags: [hostile],
          Criteria: { [hostile]: { N: 1, Current: 1, Control: 1, Delta: 0 } },
        }),
      ],
    },
    Configurations: [
      withLanes(
        [
          zeroLane({
            Provider: hostile,
            RequestedModel: hostile,
            ReportedModels: [hostile],
            Verdict: hostile,
            Missing: [hostile],
            Diagnostics: [hostile],
            ByCriterion: {
              [hostile]: { Mean: 1, Spread: 0, Min: 1, Max: 1, Values: [1] },
            },
            ScenarioAssertions: [{ Scenario: hostile, Passed: 1, Total: 1 }],
          }),
        ],
        {
          Name: hostile,
          SubScenarioCoverage: { [hostile]: hostile },
          Observations: [
            zeroObservation({
              Scenario: hostile,
              Provider: hostile,
              RequestedModel: hostile,
              FeedbackKey: hostile,
              SemanticStatus: hostile,
              Excluded: true,
              AdjudicationStatus: hostile,
              PreviousStatus: hostile,
              PreviousCard: zeroCard({ scores: { [hostile]: 1 } }),
              PreviousCriteria: [
                {
                  Name: hostile,
                  Current: 1,
                  Previous: 2,
                  Delta: -1,
                  Highlight: true,
                },
              ],
              Adjudication: adjudication,
              AdjudicatedRows: [
                {
                  ID: hostile,
                  Text: hostile,
                  OriginalPassed: true,
                  FinalPassed: false,
                  Reason: hostile,
                  Evidence: hostile,
                },
              ],
              Card: zeroCard({
                highestRisk: hostile,
                topFix: hostile,
                recommendation: hostile,
                scores: { [hostile]: 2 },
              }),
              Materials: [
                {
                  Label: hostile,
                  Path: hostile,
                  Text: Buffer.from(hostile),
                  Available: false,
                },
              ],
            }),
          ],
        },
      ),
    ],
  });
  const body = page(data);
  assert.ok(!body.includes("<svg"));
  assert.ok(!body.includes('onload="'));
  assert.ok(!body.includes("</pre><"));
  assert.ok(unescape(body).includes(`<pre>${hostile}</pre>`));
});

// oracle: TestEscapedOptionalEvidenceAndRenderFailure (render failure writes nothing)
test("negative: an evidence value that is not JSON fails the render and writes nothing", () => {
  const data = observationData(zeroCard({ evidence: "{" }));
  assert.throws(() => page(data), /json/);
  const writes: unknown[] = [];
  assert.throws(() => render({ write: (chunk) => writes.push(chunk) }, data));
  assert.equal(writes.length, 0);
});

test("raw evidence bytes that are not valid UTF-8 are printed unchanged", () => {
  const data = zeroData({
    Configurations: [
      configuration({
        Observations: [
          zeroObservation({
            Materials: [
              {
                Label: "Raw stdout",
                Path: "p",
                Text: Buffer.from([0x61, 0xff, 0xfe, 0x62]),
                Available: true,
              },
            ],
          }),
        ],
      }),
    ],
  });
  const out = renderViewHtml(data);
  assert.ok(
    out.includes(
      Buffer.from([0x3c, 0x70, 0x72, 0x65, 0x3e, 0x61, 0xff, 0xfe, 0x62]),
    ),
  );
});

function laneData(lanes: Lane[], observations: Observation[] = []): Data {
  return zeroData({
    Configurations: [withLanes(lanes, { Observations: observations })],
  });
}

// oracle: TestOverviewPreservesDifferentAndMissingResults (different results)
test("the overview shows a range and mixed verdicts across configurations", () => {
  const data = zeroData({
    Configurations: [
      withLanes([zeroLane({ N: 1, Overall: 2, Verdict: "needs-revision" })], {
        Observations: [
          zeroObservation({ Scenario: "happy", Provider: "codex" }),
        ],
      }),
      withLanes([zeroLane({ N: 1, Overall: 4, Verdict: "passing" })], {
        Name: "without_skill",
        Observations: [
          zeroObservation({ Scenario: "edge", Provider: "claude" }),
        ],
      }),
    ],
  });
  const body = compact(page(data));
  assert.ok(body.includes("Mixed results"));
  assert.ok(body.includes("2.0–4.0"));
  assert.ok(body.includes("2 scenarios · 2 providers"));
  assert.ok(body.includes("2 <small>valid observations</small>"));
});

// oracle: TestOverviewPreservesDifferentAndMissingResults (missing results)
test("an empty report is neither scored nor given a verdict", () => {
  const body = page(zeroData());
  assert.ok(body.includes("Unavailable"));
  assert.ok(body.includes("n/a"));
  assert.ok(body.includes("No scenario observations available"));
  assert.ok(!body.includes("Mixed results"));
});

// oracle: TestOverviewSeparatesMissingEvidenceFromQuality
test("negative: a lane without cards does not contaminate the observed quality", () => {
  const data = zeroData({
    Complete: false,
    Configurations: [
      withLanes([zeroLane({ N: 0, Verdict: "error" })]),
      withLanes([zeroLane({ N: 1, Verdict: "passing" })], {
        Name: "without_skill",
      }),
    ],
  });
  const body = page(data);
  assert.ok(!body.includes("Mixed results"));
  assert.ok(squeezed(body).includes(">Passing</span>"));
  assert.ok(squeezed(body).includes("Runincomplete"));
  const none = zeroData({
    Configurations: [
      withLanes([zeroLane({ N: 0, Verdict: "error" })]),
      withLanes([zeroLane({ N: 0, Verdict: "error" })], { Name: "b" }),
    ],
  });
  const empty = page(none);
  assert.ok(squeezed(empty).includes(">Unavailable</span>"));
  assert.ok(empty.includes("n/a"));
});

test("negative: the overview range compares the unrounded scores", () => {
  const body = compact(
    page(
      zeroData({
        Configurations: [
          withLanes([
            zeroLane({
              Provider: "a",
              N: 1,
              Overall: 4.01,
              Verdict: "passing",
            }),
            zeroLane({
              Provider: "b",
              N: 1,
              Overall: 4.04,
              Verdict: "passing",
            }),
          ]),
        ],
      }),
    ),
  );
  assert.ok(body.includes("4.0–4.0"));
  const same = compact(
    page(
      zeroData({
        Configurations: [
          withLanes([
            zeroLane({ Provider: "a", N: 1, Overall: 4.5, Verdict: "passing" }),
            zeroLane({ Provider: "b", N: 1, Overall: 4.5, Verdict: "passing" }),
          ]),
        ],
      }),
    ),
  );
  assert.ok(same.includes("> 4.5 <small>/ 5</small>"));
  assert.ok(!same.includes("4.5–4.5"));
});

test("a single quality verdict is shown as its label", () => {
  const body = squeezed(
    page(laneData([zeroLane({ N: 1, Overall: 3, Verdict: "needs-revision" })])),
  );
  assert.ok(body.includes('<spanclass="badge">Needsrevision</span>'));
});

test("negative: a lane with a coverage cell prints the note, trusted and unescaped for plus", () => {
  const data = zeroData({
    Configurations: [
      withLanes([zeroLane({ Provider: "codex" })], {
        SubScenarioCoverage: { codex: "a+b 1/2" },
      }),
      withLanes([zeroLane({ Provider: "claude" })], {
        Name: "without_skill",
        SubScenarioCoverage: { codex: "x 1/1" },
      }),
    ],
  });
  const body = page(data);
  assert.ok(
    body.includes("<p>Sub-scenario coverage (informational): a+b 1/2</p>\n"),
  );
  assert.ok(
    !body.includes("x 1/1"),
    "a provider without a cell prints nothing",
  );
  assert.equal(body.split("Sub-scenario coverage").length, 2);
});

test("negative: coverage text is escaped with the text/template table", () => {
  const data = zeroData({
    Configurations: [
      withLanes([zeroLane({ Provider: "codex" })], {
        SubScenarioCoverage: { codex: `<b>&"'` },
      }),
    ],
  });
  assert.ok(
    page(data).includes(
      "Sub-scenario coverage (informational): &lt;b&gt;&amp;&#34;&#39;</p>",
    ),
  );
});

test("negative: plus signs in attribute and text slots are escaped as the html/template table does", () => {
  const body = page(
    zeroData({
      Results: "a+b",
      Configurations: [
        configuration({
          Observations: [
            zeroObservation({
              Scenario: "s",
              Provider: "p",
              FeedbackKey: '["s","with_skill","p","m+1"]',
            }),
          ],
        }),
      ],
    }),
  );
  assert.ok(
    body.includes(
      'data-feedback-key="[&#34;s&#34;,&#34;with_skill&#34;,&#34;p&#34;,&#34;m&#43;1&#34;]"',
    ),
  );
  assert.ok(body.includes('data-scenario-key="[&#34;s&#34;'));
  assert.ok(body.includes('<option value="[&#34;s&#34;'));
  assert.ok(body.includes("<dd>a&#43;b</dd>"));
});

test("negative: lane counts print in decimal and floats with the %v rule", () => {
  const lane = zeroLane({
    Provider: "codex",
    N: 1234567,
    Overall: 4.5,
    MinScenario: 1234567.5,
    ByCriterion: {
      b: { Mean: 1234567.5, Spread: 1000000, Min: 1, Max: 2, Values: [1] },
      a: { Mean: 4, Spread: 0, Min: 4, Max: 4, Values: [4] },
    },
    Assertions: { Passed: 1000000, Total: 2000000 },
  });
  const body = page(laneData([lane]));
  assert.match(body, /<td>\s*1234567\s*<\/td>/);
  assert.ok(body.includes("<td>4.5</td>"));
  assert.ok(body.includes("Minimum scenario: 1.2345675e&#43;06."));
  assert.ok(body.includes("<td>1.2345675e&#43;06</td>"));
  assert.ok(body.includes("<td>1000000</td>"));
  assert.ok(compact(body).includes("1000000 / 2000000"));
  assert.ok(
    body.indexOf('<th scope="row">a</th>') <
      body.indexOf('<th scope="row">b</th>'),
  );
});

test("unscored scenarios still contribute observed costs without a rubric score", () => {
  const lane = zeroLane({
    N: 1,
    Unscored: ["happy"],
    Overall: 5,
    DurationMS: { ...zeroCost, N: 2 },
    Usage: usageStats(() => ({ ...zeroCost, N: 2 })),
  });
  const body = compact(page(laneData([lane])));
  assert.ok(
    body.includes("Observed duration_ms: mean 0.00, spread 0 (2/2 present)"),
  );
  assert.ok(
    body.includes(
      "Observed subject input tokens: mean 0.00, spread 0 (2/2 present)",
    ),
  );
  assert.ok(body.includes("Unscored scenario") && body.includes("happy"));
  assert.ok(body.includes("Valid cards: 1. Overall: 5."));
});

test("observed usage distinguishes measured zero from unavailable and signs paired deltas", () => {
  const lane = zeroLane({
    N: 1,
    Usage: usageStats((role, metric) =>
      role === "subject" && metric === "input_tokens"
        ? { ...zeroCost, N: 1 }
        : zeroCost,
    ),
  });
  const paired = comparison({
    Usage: usageStats((role, metric) =>
      role === "combined" && metric === "turns"
        ? { N: 1, Current: 3, Control: 2, Delta: 1 }
        : { N: 0, Current: 0, Control: 0, Delta: 0 },
    ),
  });
  const body = page(
    zeroData({
      Configurations: [withLanes([lane])],
      Run: { ...emptyAggregateRun(), Comparisons: [paired] },
    }),
  );
  const visible = compact(
    unescape(
      body.replace(/<pre>[\s\S]*?<\/pre>/g, "").replace(/<[^>]+>/g, " "),
    ),
  );
  for (const row of [
    "Observed subject input tokens: mean 0.00, spread 0 (1/1 present)",
    "Observed grader input tokens: mean n/a, spread n/a (0/1 present)",
    "grader input tokens 0 / 1 unavailable (0 observed pairs)",
    "combined turns (sum across roles) 1 / 1 3.00 2.00 +1.00",
  ])
    assert.ok(visible.includes(row), row);
  assert.ok(body.includes("<td>&#43;1.00</td>"));
});

test("observed usage formats combined tokens like role costs and keeps exact paired data", () => {
  const tokens = { N: 8, Current: 5.125, Control: 4.125, Delta: 1 };
  const unavailable = comparison().Tokens;
  const paired = (usage: boolean) => {
    const row = comparison({
      Expected: 8,
      Pairs: 8,
      Tokens: tokens,
      Usage: usage ? usageStats(() => unavailable) : undefined,
    });
    return page(
      zeroData({ Run: { ...emptyAggregateRun(), Comparisons: [row] } }),
    );
  };
  const tokensRow = (body: string) => {
    const row = /<th scope="row">tokens<\/th>([\s\S]*?)<\/tr>/.exec(body);
    assert.ok(row);
    return compact(unescape(row[1]!.replace(/<[^>]+>/g, " "))).trim();
  };
  assert.equal(tokensRow(paired(false)), "8 / 8 5.125 4.125 1");
  const body = paired(true);
  assert.equal(tokensRow(body), "8 / 8 5.12 4.12 +1.00");
  const data = /<pre>([\s\S]*?)<\/pre>/.exec(body);
  assert.ok(data);
  assert.deepEqual(JSON.parse(unescape(data[1]!)).Tokens, tokens);
});

test("negative: comparison means print with the %v rule and criteria in bytewise order", () => {
  const data = zeroData({
    Run: {
      ...emptyAggregateRun(),
      Comparisons: [
        comparison({
          Pairs: 2,
          Expected: 3,
          Complete: false,
          Missing: ["happy"],
          Flags: ["flag one"],
          Criteria: {
            z: { N: 2, Current: 1234567.5, Control: 4, Delta: -0.5 },
            "😀": { N: 1, Current: 1, Control: 1, Delta: 0 },
            "｡": { N: 1, Current: 2, Control: 2, Delta: 0 },
          },
          DurationMS: { N: 2, Current: 10, Control: 8.25, Delta: 1.75 },
        }),
      ],
    },
  });
  const body = page(data);
  assert.ok(body.includes("<td>1.2345675e&#43;06</td>"));
  assert.ok(body.includes("<td>-0.5</td>"));
  assert.ok(compact(body).includes("Pair coverage: 2 / 3; incomplete."));
  assert.ok(body.includes("<strong>Missing pair:</strong> happy"));
  assert.ok(body.includes("<p>flag one</p>"));
  assert.ok(compact(body).includes("with_skill vs without_skill — codex"));
  const order = ["z", "｡", "😀"].map((name) =>
    body.indexOf(`<th scope="row">${name}</th>`),
  );
  assert.ok(
    order.every((index) => index > 0),
    "every criterion is listed",
  );
  assert.deepEqual(
    [...order].sort((a, b) => a - b),
    order,
  );
  assert.ok(
    compact(body).includes("<td>2 / 3</td>") || compact(body).includes("2 / 3"),
  );
  assert.ok(body.includes("<td>8.25</td>"));
  assert.ok(
    compact(body).includes(
      '<td colspan="3"> unavailable (0 observed pairs) </td>',
    ),
  );
});

test("no comparisons print their own line", () => {
  assert.ok(
    page(zeroData()).includes("No configuration comparisons available."),
  );
});

function previousData(delta: number): Data {
  const observation = zeroObservation({
    Scenario: "happy",
    Provider: "codex",
    PreviousStatus: "compatible",
    PreviousCard: zeroCard({ scores: { a: 1 } }),
    PreviousCriteria: [
      {
        Name: "a",
        Current: 3,
        Previous: 3 - delta,
        Delta: delta,
        Highlight: delta >= 1,
      },
    ],
  });
  return zeroData({
    Previous: zeroData({ Results: "/p", Diagnostics: ["prev"] }),
    Configurations: [configuration({ Observations: [observation] })],
  });
}

test("negative: deltas print with an explicit sign", () => {
  assert.ok(page(previousData(2)).includes("<td>&#43;2</td>"));
  assert.ok(page(previousData(-1)).includes("<td>-1</td>"));
  assert.ok(page(previousData(0)).includes("<td>&#43;0</td>"));
  assert.ok(page(previousData(2)).includes('class="delta-highlight"'));
  assert.ok(!page(previousData(0)).includes('class="delta-highlight"'));
});

test("the previous run appears only when one exists", () => {
  const without = page(zeroData());
  assert.ok(!without.includes("Previous run comparison"));
  assert.ok(!without.includes("Previous diagnostic"));
  const body = compact(page(previousData(0)));
  assert.ok(body.includes("Previous run comparison"));
  assert.ok(body.includes("<strong>Previous diagnostic:</strong> prev"));
  assert.ok(body.includes("Previous run is incomplete"));
  assert.ok(body.includes("Previous execution completeness: incomplete"));
  assert.ok(!body.includes("Previous comparison: compatible"));
});

test("incompatible methods keep the two cards visible outside the previous delta panel", () => {
  const data = previousData(0);
  const observation = data.Configurations![0]!.Observations![0]!;
  observation.Card = zeroCard({ topFix: "current fix" });
  observation.PreviousCard = zeroCard({ topFix: "previous fix" });
  observation.PreviousCriteria = null;
  observation.PreviousStatus =
    "incompatible grading methods: self-graded-v1 and separate-provider-v1";
  const body = unescape(page(data));
  assert.match(body, /"top_fix": "current fix"/);
  assert.match(body, /"top_fix": "previous fix"/);
  assert.doesNotMatch(
    body,
    /Scores and changes since the previous|current-minus-previous/,
  );
});

test("a status other than compatible is shown", () => {
  const data = previousData(0);
  data.Configurations![0]!.Observations![0]!.PreviousStatus =
    "incompatible: asset differs";
  assert.ok(
    compact(page(data)).includes(
      "Previous comparison: incompatible: asset differs",
    ),
  );
});

test("negative: the average of scores rounds half to even like %.1f", () => {
  const body = page(
    observationData(zeroCard({ scores: { a: 4, b: 4, c: 4, d: 5 } })),
  );
  assert.ok(compact(body).includes("· 4.2/5"));
  assert.ok(!compact(body).includes("· 4.3/5"));
  const none = compact(page(observationData(zeroCard({ scores: {} }))));
  assert.ok(none.includes("· n/a/5"));
});

test("negative: the lowest criteria default to a minimum of five", () => {
  const empty = page(observationData(zeroCard({ scores: {} })));
  assert.ok(empty.includes("<h4></h4>"));
  assert.ok(compact(empty).includes("(5/5)"));
  const body = page(
    observationData(zeroCard({ scores: { b_two: 3, a_one: 3, c: 5 } })),
  );
  assert.ok(body.includes("<h4>A one and B two</h4>"));
  assert.ok(compact(body).includes("(3/5)"));
});

test("negative: the lowest criteria are ordered by their UTF-8 bytes", () => {
  const body = page(
    observationData(zeroCard({ scores: { "😀_a": 1, "｡_b": 1 } })),
  );
  assert.ok(body.includes("<h4>｡ b and 😀 a</h4>"));
});

test("negative: labels follow the Go presentation rules", () => {
  assert.equal(viewLabel("happy"), "Happy path");
  assert.equal(viewLabel("edge"), "Edge case");
  assert.equal(viewLabel("with_skill"), "With skill");
  assert.equal(viewLabel("without_skill"), "Without skill");
  assert.equal(viewLabel("custom_name-x"), "Custom name x");
  assert.equal(viewLabel(""), "");
  assert.equal(viewLabel("_"), " ");
  assert.equal(viewLabel("éa"), "Éa");
  assert.equal(viewLabel("ß"), "ß");
  assert.equal(
    viewLabel(decodeByteString(Buffer.from([0x61, 0xff]))),
    `A${replacement}`,
  );
  assert.equal(
    viewLabel(decodeByteString(Buffer.from([0xff, 0x62]))),
    `${replacement}b`,
  );
  assert.equal(
    viewLabel(decodeByteString(Buffer.from([0x61, 0xe2, 0x82]))),
    `A${replacement}${replacement}`,
  );
});

test("negative: labels are readable only where the template asks for them", () => {
  const scenario = decodeByteString(Buffer.from([0x61, 0xff]));
  const out = renderViewHtml(
    zeroData({
      Configurations: [
        configuration({
          Observations: [
            zeroObservation({ Scenario: scenario, Provider: "p" }),
          ],
        }),
      ],
    }),
  );
  assert.ok(out.includes(Buffer.from(`<strong>A${replacement}</strong>`)));
  assert.ok(out.includes(Buffer.from([0x61, 0xff, 0x20, 0xc2, 0xb7])));
});

test("the JSON blocks hold the real models, not the template view", () => {
  const adjudication: AssertionAdjudication = {
    version: 1,
    scorecardSha256: "s",
    graderPromptSha256: "p",
    graderStdoutSha256: "o",
    sourceReviewSha256: "r",
    reviewer: "Rae",
    reviewerKind: "human",
    independent: true,
    summary: "sum",
    assertions: [{ id: "A1", passed: true, reason: "ok", evidence: '{"k":1}' }],
  };
  const data = zeroData({
    Run: { ...emptyAggregateRun(), Comparisons: [comparison()] },
    Configurations: [
      withLanes([zeroLane({ Provider: "codex", N: 2 })], {
        Observations: [
          zeroObservation({
            Scenario: "happy",
            Provider: "codex",
            Adjudication: adjudication,
            AdjudicatedAssertions: { Passed: 1, Total: 1 },
            AdjudicatedRows: [
              {
                ID: "A1",
                Text: "t",
                OriginalPassed: false,
                FinalPassed: true,
                Reason: "ok",
                Evidence: "e",
              },
            ],
            PreviousStatus: "compatible",
            PreviousCard: zeroCard({ topFix: "old fix" }),
            Card: zeroCard({
              highestRisk: "risk",
              topFix: "fix",
              recommendation: "stop",
            }),
          }),
        ],
      }),
    ],
    Previous: zeroData(),
  });
  const decoded = unescape(page(data));
  for (const want of [
    '"reviewer_kind": "human"',
    '"scorecard_sha256": "s"',
    '"highest_risk": "risk"',
    '"top_fix": "old fix"',
    '"Provider": "codex"',
    '"ByCriterion": {}',
    '"Configuration": "without_skill"',
    "<dd>risk</dd>",
    "<dd>fix</dd>",
    "<strong>stop</strong>",
    "Independent attestation by Rae",
    "(human)",
    "<p>sum</p>",
    "Adjudicated assertions: 1/1",
  ])
    assert.ok(compact(decoded).includes(want), `missing ${want}`);
  assert.ok(compact(decoded).includes("<td> Fail </td> <td> Pass </td>"));
});

test("adjudication and exclusion notes appear under their conditions", () => {
  const body = compact(
    page(
      zeroData({
        Configurations: [
          configuration({
            Observations: [
              zeroObservation({
                Scenario: "s",
                Provider: "p",
                Excluded: true,
                SemanticStatus: "rejected",
                AdjudicationStatus: "receipt unavailable",
              }),
              zeroObservation({ Scenario: "t", Provider: "p" }),
            ],
          }),
        ],
      }),
    ),
  );
  assert.ok(
    body.includes(
      "Semantic review: rejected; excluded from aggregate and comparisons.",
    ),
  );
  assert.ok(body.includes("Adjudication unavailable: receipt unavailable"));
  assert.equal(body.split("Semantic review:").length, 2);
  assert.ok(body.includes("Scorecard: unavailable or invalid"));
});

test("materials are listed with their availability", () => {
  const body = compact(
    page(
      zeroData({
        Configurations: [
          configuration({
            Observations: [
              zeroObservation({
                Materials: [
                  {
                    Label: "Raw stdout",
                    Path: "a/b.stdout",
                    Text: Buffer.from("out"),
                    Available: true,
                  },
                  {
                    Label: "Stderr",
                    Path: "a/b.stderr",
                    Text: Buffer.from("unavailable: gone"),
                    Available: false,
                  },
                ],
              }),
            ],
          }),
        ],
      }),
    ),
  );
  assert.ok(
    body.includes(
      "Raw stdout </summary> <p>Captured path: a/b.stdout</p> <pre>out</pre>",
    ),
  );
  assert.ok(
    body.includes(
      "Stderr — unavailable </summary> <p>Captured path: a/b.stderr</p> <pre>unavailable: gone</pre>",
    ),
  );
});

test("lane details list models, missing scenarios, diagnostics and assertions", () => {
  const body = compact(
    page(
      laneData([
        zeroLane({
          Provider: "codex",
          RequestedModel: "m",
          ReportedModels: ["r1", "r2"],
          N: 1,
          Verdict: "passing",
          Missing: ["edge"],
          Diagnostics: ["bad card"],
          Assertions: { Passed: 3, Total: 4 },
          ScenarioAssertions: [{ Scenario: "happy", Passed: 3, Total: 4 }],
          DurationMS: { N: 1, Mean: 12.5, Min: 12n, Max: 13n, Spread: 1n },
        }),
      ]),
    ),
  );
  assert.ok(body.includes("Requested model: m. Reported models: r1 r2"));
  assert.ok(body.includes("<strong>Missing scenario:</strong> edge"));
  assert.ok(body.includes("<strong>Diagnostic:</strong> bad card"));
  assert.ok(body.includes("Assertions: 3 passed / 4 observed."));
  assert.ok(body.includes("happy assertions: 3 / 4"));
  assert.ok(
    body.includes("Observed duration_ms: mean 12.50, spread 1 (1/1 present)"),
  );
  assert.ok(
    body.includes("Observed tokens: mean n/a, spread n/a (0/1 present)"),
  );
  assert.ok(body.includes("1; 1 missing; 1 diagnostics"));
});

// oracle: TestRenderDetectsShortWrite
test("negative: a short write fails the render", () => {
  const sink = { write: (chunk: Uint8Array) => chunk.length - 1 };
  assert.throws(() => render(sink, zeroData()), { message: "short write" });
});

test("a writer that accepts every byte receives the whole page in one write", () => {
  const writes: Buffer[] = [];
  render(
    {
      write(chunk) {
        writes.push(Buffer.from(chunk));
        return chunk.length;
      },
    },
    zeroData(),
  );
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0], renderViewHtml(zeroData()));
});

test("a writer that fails surfaces its error", () => {
  assert.throws(
    () =>
      render(
        {
          write() {
            throw new Error("disk full");
          },
        },
        zeroData(),
      ),
    { message: "disk full" },
  );
});

// oracle: TestFeedbackScriptUnit
test("the emitted feedback script saves, switches and exports per observation", async () => {
  const script = scriptOf(page(zeroData()));
  const keys = [
    '["happy","with_skill","codex","codex-model"]',
    '["edge","with_skill","codex","codex-model"]',
  ];
  const texts = [
    '  First Ω\n"quoted" <script>alert(1)</script>  ',
    "\tSecond 雪\nline two\n",
  ];
  type Element = {
    value: string;
    hidden: boolean;
    textContent?: string;
    options?: string[];
    events: Record<string, () => void>;
    addEventListener(event: string, callback: () => void): void;
  };
  const elements: Record<string, Element> = Object.create(null);
  for (const id of [
    "observation-selection",
    "feedback-text",
    "export-feedback",
    "feedback-controls",
    "feedback-status",
    "scenario-buttons",
  ])
    elements[id] = {
      value: "",
      hidden: true,
      events: {},
      addEventListener(event, callback) {
        this.events[event] = callback;
      },
    };
  const selection = elements["observation-selection"]!;
  const text = elements["feedback-text"]!;
  selection.options = keys;
  // A native listbox with size > 1 can start without a selected option.
  selection.value = "";
  Object.defineProperty(selection, "selectedIndex", {
    set(index: number) {
      selection.value = selection.options![index]!;
    },
  });
  const articles = keys.map((key) => ({
    dataset: { feedbackKey: key },
    hidden: undefined as boolean | undefined,
  }));
  const buttons = keys.map((key) => ({
    dataset: { scenarioKey: key },
    attrs: {} as Record<string, string>,
    events: {} as Record<string, () => void>,
    setAttribute(k: string, v: string) {
      this.attrs[k] = v;
    },
    addEventListener(k: string, v: () => void) {
      this.events[k] = v;
    },
  }));
  let captured: Blob | undefined;
  let clicked = 0;
  let removed = 0;
  let revoked = 0;
  const link: Record<string, unknown> = {
    click() {
      clicked++;
    },
    remove() {
      removed++;
    },
  };
  const document = {
    getElementById: (id: string) => elements[id],
    querySelectorAll: (selector: string) =>
      selector === "[data-scenario-key]" ? buttons : articles,
    createElement(tag: string) {
      assert.equal(tag, "a");
      return link;
    },
    body: {
      appendChild(value: unknown) {
        assert.equal(value, link);
      },
    },
  };
  vm.runInNewContext(script, {
    document,
    Blob,
    URL: {
      createObjectURL(blob: Blob) {
        captured = blob;
        return "blob:unit";
      },
      revokeObjectURL(url: string) {
        assert.equal(url, "blob:unit");
        revoked++;
      },
    },
    setTimeout(callback: () => void) {
      callback();
    },
  });
  assert.equal(articles[0]!.hidden, false);
  assert.equal(articles[1]!.hidden, true);
  text.value = texts[0]!;
  text.events["input"]!();
  buttons[1]!.events["click"]!();
  assert.equal(buttons[1]!.attrs["aria-pressed"], "true");
  assert.equal(selection.value, keys[1]);
  assert.equal(text.value, "");
  assert.equal(articles[1]!.hidden, false);
  // A change must save even without an input event.
  text.value = texts[1]!;
  selection.value = keys[0]!;
  selection.events["change"]!();
  assert.equal(text.value, texts[0]);
  elements["export-feedback"]!.events["click"]!();
  assert.equal(link["download"], "feedback.json");
  assert.equal(clicked, 1);
  assert.equal(removed, 1);
  assert.equal(revoked, 1);
  assert.deepEqual(JSON.parse(await captured!.text()), {
    [keys[0]!]: texts[0],
    [keys[1]!]: texts[1],
  });
  assert.equal(
    elements["feedback-status"]!.textContent,
    "Exported 2 feedback records.",
  );
});

test("separate grader models render in HTML lanes and observations when distinct", () => {
  const body = compact(
    page(
      zeroData({
        Configurations: [
          configuration({
            Leaf: {
              Lanes: [
                zeroLane({
                  Provider: "claude",
                  RequestedModel: "claude-haiku-5-5",
                  GraderModels: ["claude-sonnet-5-6"],
                  ReportedModels: ["claude-sonnet-5-6"],
                  N: 1,
                  Overall: 4.5,
                  Verdict: "passing",
                }),
              ],
              Cards: {},
              ExcludedCards: {},
            },
            Observations: [
              zeroObservation({
                Scenario: "happy",
                Provider: "claude",
                RequestedModel: "claude-haiku-5-5",
                GraderModel: "claude-sonnet-5-6",
                FeedbackKey:
                  '["happy","with_skill","claude","claude-haiku-5-5"]',
              }),
            ],
          }),
        ],
      }),
    ),
  );
  assert.ok(
    body.includes(
      "Requested model: claude-haiku-5-5. Grader models: claude-sonnet-5-6",
    ),
  );
  assert.ok(
    body.includes(
      "Requested model: claude-haiku-5-5 · Grader model: claude-sonnet-5-6",
    ),
  );
});

test("tiered assertions render in HTML overview table, lane summary, scenario lines, and embedded JSON", () => {
  const body = compact(
    page(
      zeroData({
        Configurations: [
          configuration({
            Leaf: {
              Lanes: [
                zeroLane({
                  Provider: "claude",
                  RequestedModel: "claude-haiku-5-5",
                  N: 1,
                  Overall: 4.5,
                  Verdict: "passing",
                  Assertions: { Passed: 2, Total: 3 },
                  AssertionsByTier: {
                    Must: { Passed: 2, Total: 2 },
                    Should: { Passed: 0, Total: 1 },
                  },
                  ScenarioAssertions: [
                    {
                      Scenario: "happy",
                      Passed: 2,
                      Total: 3,
                      ByTier: {
                        Must: { Passed: 2, Total: 2 },
                        Should: { Passed: 0, Total: 1 },
                      },
                    },
                  ],
                }),
              ],
              Cards: {},
              ExcludedCards: {},
            },
            Observations: [
              zeroObservation({
                Scenario: "happy",
                Provider: "claude",
                RequestedModel: "claude-haiku-5-5",
                FeedbackKey:
                  '["happy","with_skill","claude","claude-haiku-5-5"]',
                Card: zeroCard({
                  provider: "claude",
                  scenario: "happy",
                  scores: { a: 5 },
                  assertions: [
                    {
                      id: "A1",
                      tier: "must",
                      text: "Critical check",
                      passed: true,
                      evidence: '"ok"',
                    },
                    {
                      id: "A2",
                      tier: "should",
                      text: "Minor check",
                      passed: false,
                      evidence: '"missing"',
                    },
                  ],
                }),
              }),
            ],
          }),
        ],
      }),
    ),
  );
  assert.ok(
    body.includes(
      "2 / 3 (must: 2/2 (100.00%), should: 0/1 (0.00%); should-only failures: 1)",
    ),
    body,
  );
  assert.ok(
    body.includes(
      "Assertions: 2 passed / 3 observed (must: 2/2 (100.00%), should: 0/1 (0.00%); should-only failures: 1).",
    ),
    body,
  );
  assert.ok(
    body.includes(
      "happy assertions: 2 / 3 (must: 2/2 (100.00%), should: 0/1 (0.00%); should-only failures: 1)",
    ),
    body,
  );
  assert.ok(body.includes("&#34;AssertionsByTier&#34;: {"));
  assert.ok(body.includes("&#34;tier&#34;: &#34;should&#34;"));
});

test("negative: mixed effort levels within one provider mark HTML overview non-comparable", () => {
  const lowCard = zeroCard({
    provider: "codex",
    scenario: "happy",
    scores: { routing_accuracy: 4 },
    grading: {
      method: "separate-provider-v1",
      subject: { provider: "codex", requested_model: "gpt-6-luna" },
      grader: {
        provider: "codex",
        requested_model: "gpt-6.1-terra",
        effort: "low",
      },
    },
  });
  const highCard = zeroCard({
    provider: "codex",
    scenario: "edge",
    scores: { routing_accuracy: 5 },
    grading: {
      method: "separate-provider-v1",
      subject: { provider: "codex", requested_model: "gpt-6-luna" },
      grader: {
        provider: "codex",
        requested_model: "gpt-6.1-terra",
        effort: "high",
      },
    },
  });
  const html = page(
    zeroData({
      Configurations: [
        configuration({
          Leaf: {
            Lanes: [
              zeroLane({
                Provider: "codex",
                N: 2,
                Overall: 4.5,
                Verdict: "passing",
              }),
            ],
            Cards: { codex: { happy: lowCard, edge: highCard } },
            ExcludedCards: {},
          },
          Observations: [
            zeroObservation({
              Scenario: "happy",
              Provider: "codex",
              Card: lowCard,
            }),
            zeroObservation({
              Scenario: "edge",
              Provider: "codex",
              Card: highCard,
            }),
          ],
        }),
      ],
    }),
  );
  const overview = html.match(
    /<section\s+id="benchmarks"[\s\S]*?<\/section>/,
  )![0];
  assert.doesNotMatch(overview, /Average score|Quality/);
});
