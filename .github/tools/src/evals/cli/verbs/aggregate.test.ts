import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test, type TestContext } from "node:test";
import { encodeVendorOutput } from "../../compare/shims/vendor-output.ts";
import { fixtureCriteria } from "../../compare/provider/responders.ts";
import { digest } from "../../evidence/validate.ts";
import { marshal } from "../../encoding/json-write.ts";
import { FilesystemError } from "../../platform/fs-error.ts";
import { renderConfigurationPrompt } from "../../packet/prompt.ts";
import { auditCampaign } from "../../report/coverage-index.ts";
import { laneJson } from "../../report/wire.ts";
import { aggregateLane, laneWire, type Lane } from "../../results/aggregate.ts";
import { classifyLanes } from "../../results/classification.ts";
import {
  asset,
  cardBody,
  lane,
  largePrompt,
  live,
  managed,
  plainPrompt,
  realPublisher,
  sourcePacket,
  tempDir,
} from "../../run/run-harness.ts";
import { within } from "../../run/run.ts";
import { compareConfiguration } from "../../results/comparison.ts";
import { AssetKind, MaxNormalizedScorecardBytes } from "../../results/kind.ts";
import {
  Criteria,
  marshalNormalizedScorecard,
  type Scorecard,
} from "../../results/scorecard.ts";
import { testScorecard, uniformScores } from "../../results/testing.ts";
import {
  loadAggregateRun,
  type AggregateRun,
  type AggregateRunHooks,
  type RunLoaderEnvironment,
} from "../../runs/configuration-reader.ts";
import {
  configurationManifestVersion,
  encodeConfigurationManifest,
  type ConfigurationRunManifest,
} from "../../runs/manifest.ts";
import type { PacketInventory } from "../../runs/reader.ts";
import { captureDeliveryOrigin } from "../../runs/receipts.ts";
import { memoryRoot, type Tree } from "../../storage/testing.ts";
import { cycleRecordText } from "../../compare/results-fixtures/runs.ts";
import { defaultScenarios as cycleDefaultScenarios } from "../../cycle/config.ts";
import { fakeIo } from "../testing/fake-io.ts";
import {
  aggregateDefaultProviders,
  aggregateDefaultScenarios,
  run,
  runAggregate,
  type AggregateDeps,
} from "./aggregate.ts";

// ---- hooks, environments and fixtures ----

const inventory = (): PacketInventory => ({
  skill: "",
  bank: "",
  rubric: "",
  harness: "",
  shared: "",
  scenario: "",
  fixture: "",
  paths: null,
});

const reader: AggregateRunHooks = {
  validateName: () => {},
  inspectPacket: inventory,
  validatePacket: () => {},
  kindForAsset: () => AssetKind.Skill,
  validAsset: () => true,
  extractOutput: (_provider, raw) => ({ final: raw, warnings: [] }),
};

interface Probe {
  environment: RunLoaderEnvironment;
  opened: string[];
  closed: number;
  checked: string[];
}

/** An environment serving `tree`; a path other than `only` does not exist. */
function serve(
  tree: Tree,
  options: { only?: string; check?: (results: string) => void } = {},
): Probe {
  const probe: Probe = {
    opened: [],
    closed: 0,
    checked: [],
    environment: {
      checkRoot(results) {
        probe.checked.push(results);
        options.check?.(results);
      },
      async openRoot(results) {
        probe.opened.push(results);
        if (options.only !== undefined && results !== options.only)
          throw new FilesystemError(
            "open",
            results,
            "not-exist",
            "no such file or directory",
          );
        return memoryRoot(tree, () => {
          probe.closed++;
        });
      },
      validateManifest: async () => {},
    },
  };
  return probe;
}

const temporary: string[] = [];
after(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});

/** A checkout holding only the marker, with a nested working directory. */
function checkout(): { root: string; nested: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "evals-aggregate-")));
  temporary.push(root);
  mkdirSync(join(root, ".claude-plugin"));
  writeFileSync(join(root, ".claude-plugin", "plugin.json"), "{}\n");
  const nested = join(root, "a", "b");
  mkdirSync(nested, { recursive: true });
  return { root, nested };
}

const RESULTS = join(tmpdir(), "evals-aggregate-results");
const SCENARIOS = ["happy", "edge"];
const PROVIDERS = ["claude", "codex"];

function card(
  provider: string,
  scenario: string,
  overrides: Partial<Scorecard> = {},
  configuration = "",
): Scorecard {
  return testScorecard({
    configuration,
    provider,
    scenario,
    requestedModel: `${provider}-model`,
    reportedModel: `${provider}-reported`,
    ...overrides,
  });
}

const bytes = (c: Scorecard) => marshalNormalizedScorecard(c);

/** The legacy layout: one card per scenario and provider, no manifest. */
function legacyTree(
  skip: readonly string[] = [],
  overrides: (
    provider: string,
    scenario: string,
  ) => Partial<Scorecard> = () => ({}),
): Tree {
  const tree: Tree = {};
  for (const s of SCENARIOS)
    for (const p of PROVIDERS)
      if (!skip.includes(`${s}/${p}`))
        tree[`${s}/${p}.scorecard.json`] = bytes(card(p, s, overrides(p, s)));
  return tree;
}

async function exec(
  argv: string[],
  deps: Partial<AggregateDeps> = {},
  cwd = RESULTS,
) {
  const io = fakeIo({ cwd, env: {} });
  const code = await runAggregate(argv, io, {
    reader,
    rubricForAsset: null,
    ...deps,
  });
  return { code, out: io.stdoutText, err: io.stderrText };
}

const flagsFor = (results: string) => [
  "--results",
  results,
  "--scenarios",
  SCENARIOS.join(","),
  "--providers",
  PROVIDERS.join(","),
];

const usage =
  "Usage of evals aggregate:\n" +
  '  -providers string\n    \tcomma-separated provider names (default "claude,codex,copilot")\n' +
  "  -results string\n    \tdirectory holding <scenario>/<provider>.scorecard.json\n" +
  '  -scenarios string\n    \tcomma-separated scenario directories, in report order (default "happy,edge,routing_boundary,adversarial")\n';

// ---- the passing and failing runs ----

// The first entry is legacy advice. The next two concern the same ID,
// so the original position distinguishes the rejected claim from the
// uncheckable one without disclosing either string.
const privateClaim = {
  id: "S1-A",
  turn: 1,
  kind: "disclosure",
  reason: "PRIVATE grader explanation at /private/reviewer/notes.md",
};
const reviewClaims = [
  "PRIVATE advisory prose",
  JSON.stringify({ ...privateClaim, quote: "NEVER_DELIVERED_QUOTE" }),
  JSON.stringify(privateClaim),
];
const privateDetails =
  /PRIVATE|reviewer\/notes|NEVER_DELIVERED_QUOTE|\.delivery|attempt-[a-f0-9-]+/i;

// Publish real subject, grade and binding files, changing only the simulated
// provider's replay and grade. The second case in a mixed run has no IDs.
async function publishHappy(
  t: TestContext,
  mode: "confirmed" | "unconfirmed" | "mixed" | "invalid" | "gap" | "feedback",
  tiered = false,
) {
  const root = tempDir(t);
  const dir = join(root, "happy");
  mkdirSync(dir);
  const f = lane(
    t,
    "claude",
    {
      configuration: "with_skill",
      subScenarioChunkSize: 0,
      publishGradedCard: realPublisher,
    },
    dir,
  );
  const graded =
    mode === "mixed" ||
    mode === "invalid" ||
    mode === "gap" ||
    mode === "feedback";
  const item =
    "- **S1-A:** " + (tiered ? "[must] " : "") + "Reports the result.";
  const bank = [
    "## happy",
    "### Sub 1",
    "Report the result.",
    ...(graded ? ["Assertions:", item] : []),
    ...(mode === "mixed" ? ["### Sub 2", "A second request."] : []),
    "",
  ].join("\n");
  const input = [
    "%% scenario happy",
    "%% case",
    "### Sub 1",
    "Report the result.",
    ...(mode === "invalid" ? [item] : []),
    ...(mode === "mixed" ? ["%% case", "### Sub 2", "A second request."] : []),
    "",
  ].join("\n");
  const packet = sourcePacket(
    dir,
    largePrompt(mode === "mixed" ? 2 : 1),
    bank,
    input,
  );
  const transport = managed((req, spec) => {
    let response = "Done.";
    if (req.conversation) {
      const event = JSON.parse(readFileSync(spec.stdin.file, "utf8"));
      if (
        mode !== "unconfirmed" &&
        mode !== "gap" &&
        !event.message.content.includes("A second request.")
      )
        writeSync(
          req.stdout.fd,
          '{"type":"system","subtype":"init"}\n' +
            JSON.stringify({ ...event, isReplay: true }) +
            "\n",
        );
    } else {
      response = cardBody("claude", {
        criterion_evidence: fixtureCriteria(spec.cwd),
        assertions: graded
          ? [
              {
                id: "S1-A",
                text: "Reports the result.",
                passed: true,
                evidence: "Done.",
              },
            ]
          : [],
        ...(mode === "feedback" && {
          bank_feedback: { unverifiable_assertions: reviewClaims },
        }),
        ...(mode === "invalid" && {
          bank_feedback: {
            unverifiable_assertions: [
              JSON.stringify({
                id: "S1-A",
                turn: 1,
                kind: "disclosure",
                reason: "Key visible",
                quote: item,
              }),
            ],
          },
        }),
      });
    }
    writeSync(req.stdout.fd, encodeVendorOutput("claude", response, spec.args));
  });
  const { err } = await within(
    live(),
    f.selection,
    packet,
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(err, null, err?.message);
  cpSync(packet, join(root, "packets/happy"), { recursive: true });
  const name = readdirSync(dir).find((file) =>
    file.endsWith(".delivery-grade.json"),
  );
  assert.ok(name);
  const binding = JSON.parse(readFileSync(join(dir, name), "utf8"));
  const record = readFileSync(
    join(dir, name.replace(".delivery-grade.json", ".delivery.json")),
  );
  assert.equal(binding.deliveryDigest, digest(record));
  assert.equal(
    binding.scorecardDigest,
    digest(readFileSync(f.selection.scorecard!)),
  );
  assert.deepEqual(binding.assertionIds, graded ? ["S1-A"] : []);
  assert.deepEqual(
    JSON.parse(record.toString()).turns.map(
      (turn: { receipt: { status: string } }) => turn.receipt.status,
    ),
    mode === "mixed"
      ? ["confirmed", "unconfirmed"]
      : [
          mode === "unconfirmed" || mode === "gap"
            ? "unconfirmed"
            : "confirmed",
        ],
  );
  return root;
}

async function inspectPublished(root: string, scenarios: string[]) {
  const loaded = await loadAggregateRun(
    reader,
    root,
    scenarios,
    ["claude"],
    true,
    true,
  );
  assert.equal(loaded.error, null);
  const leaf = loaded.run.Current;
  const validity = leaf.Validity?.claude?.happy;
  assert.ok(validity);
  const summary = leaf.Lanes[0]!;
  const result = await exec([
    "--results",
    root,
    "--providers",
    "claude",
    "--scenarios",
    scenarios.join(","),
  ]);
  assert.equal(result.err, "");
  return { validity, summary, retained: leaf.Cards.claude!.happy!, ...result };
}

async function assessedFeedback(t: TestContext) {
  const root = await publishHappy(t, "feedback");
  const file = join(root, "happy/claude.scorecard.json");
  const before = readFileSync(file);
  const { validity, summary, retained, code, out } = await inspectPublished(
    root,
    ["happy"],
  );
  assert.equal(code, 0);
  assert.equal(classifyLanes([summary], 1).Status, "passing");
  assert.deepEqual(summary.Assertions, { Passed: 1, Failed: 0, Total: 1 });
  assert.equal(summary.InvalidAssertions, undefined);
  assert.equal(summary.AssertionGaps, undefined);
  assert.equal(summary.HasConfirmedInvalidity, undefined);
  assert.deepEqual(retained.bankFeedback?.unverifiableAssertions, reviewClaims);
  assert.deepEqual(
    validity.feedback.map((entry) => entry.claim),
    reviewClaims,
  );
  assert.deepEqual(
    validity.feedback.map((entry) => entry.status),
    ["uncheckable", "rejected", "uncheckable"],
  );
  assert.equal(
    validity.feedback[1]!.reason,
    "Quote does not match the delivered turn",
  );
  assert.deepEqual(readFileSync(file), before);
  return { root, validity, summary, out };
}

test("aggregate prints the rejected disclosure and uncheckable feedback by scenario and original claim number", async (t) => {
  const { out, validity } = await assessedFeedback(t);
  assert.doesNotMatch(out, privateDetails);
  assert.match(out, /claude assertions: 1\/1/);
  assert.match(
    out,
    /happy.*claim 2\b.*rejected.*Quote does not match the delivered turn/,
  );
  const lines = out.split("\n").filter((line) => /\bclaim \d+\b/.test(line));
  assert.equal(lines.length, 3);
  for (const [i, entry] of validity.feedback.entries()) {
    const line = lines[i]!;
    assert.ok(
      line.includes("happy") && line.includes("claim " + (i + 1)),
      line,
    );
    assert.ok(line.includes(entry.status) && line.includes(entry.reason), line);
  }
});

test("lane JSON attributes feedback without embedding private claims or changing scores", async (t) => {
  const { summary, validity } = await assessedFeedback(t);
  const json = laneJson(summary);
  assert.doesNotMatch(json, privateDetails);
  const wire = JSON.parse(json);
  assert.deepEqual(wire.Assertions, { Passed: 1, Failed: 0, Total: 1 });
  assert.deepEqual(
    wire.AssertionFeedback,
    validity.feedback.map(({ status, reason }, i) => ({
      Scenario: "happy",
      ClaimNumber: i + 1,
      Status: status,
      Reason: reason,
    })),
  );
});

test("legacy aggregate output does not reinterpret unassessed feedback", async () => {
  const plain = legacyTree();
  const advisory = legacyTree([], () => ({
    bankFeedback: {
      unverifiableAssertions: reviewClaims,
      uncoveredOutcomes: [],
      couldPassWrongOutput: [],
    },
  }));
  const baseline = await exec(flagsFor(RESULTS), {
    environment: serve(plain).environment,
  });
  assert.equal(baseline.code, 0);
  assert.deepEqual(
    await exec(flagsFor(RESULTS), { environment: serve(advisory).environment }),
    baseline,
  );
  async function laneOutput(tree: Tree) {
    const loaded = await loadAggregateRun(
      reader,
      RESULTS,
      SCENARIOS,
      PROVIDERS,
      true,
      true,
      serve(tree).environment,
    );
    assert.equal(loaded.error, null);
    assert.equal(loaded.run.Current.Validity, undefined);
    return loaded.run.Current.Lanes.map(laneJson);
  }
  assert.deepEqual(await laneOutput(advisory), await laneOutput(plain));
});

test("verified campaign proof does not publish local disclosure diagnostics or grader input", async (t) => {
  const { root } = await assessedFeedback(t);
  const dir = join(root, "happy");
  const file = readdirSync(dir).find((name) =>
    name.endsWith(".delivery-grade.json"),
  )!;
  const bytes = readFileSync(join(dir, file));
  const { run, attempt, scorecardDigest } = JSON.parse(bytes.toString());
  const record = JSON.parse(
    readFileSync(
      join(dir, file.replace(".delivery-grade.json", ".delivery.json")),
      "utf8",
    ),
  );
  const sourceRevision = "a".repeat(40);
  const item = {
    bankKind: "canonical" as const,
    bankPath: ".github/evals/skills/review.md",
    bankVersion: 1,
    inputDigest: record.inputDigest,
    skill: "review",
    scenario: "happy",
    caseId: "s1",
    turn: 1,
    assertionId: "S1-A",
    configuration: "with_skill",
    lane: "claude",
    run,
    attempt,
    servedDigest: record.turns[0].servedDigest,
    prerequisite: "request-visible",
    scorecard: "happy/claude.scorecard.json",
    scorecardDigest,
  };
  const origin = await captureDeliveryOrigin(dir, {
    sourceRevision,
    case: item,
    deliveryDigest: digest(bytes),
    bankDigest: record.bankDigest,
    prerequisite: { id: item.prerequisite, met: true },
  });
  assert.ok(origin);
  function write(path: string, value: unknown) {
    const data = Buffer.from(JSON.stringify(value));
    writeFileSync(join(root, path), data);
    return { path, digest: digest(data) };
  }
  const criterion = "#193/recorded-grade";
  const ref = "PRIVATE check";
  const row = {
    criterion,
    ref,
    sourceRevision,
    check: "record-assertion",
    case: item,
    origin: write("PRIVATE-origin.json", origin),
    outcome: "pass",
    classification: "pass",
  };
  const pin = write("inventory.json", [row]);
  const proof = write("PRIVATE-proof.json", {
    ...row,
    receipt: origin.receipt,
    prerequisite: origin.prerequisite,
  });
  write("campaign.json", {
    version: 1,
    targetRevision: sourceRevision,
    skills:
      "challenge decompose deepen diagnose docs execute explain forge gate gh git handoff hillclimb intent ops principles prototype recall review routing scaffold spec tdd threat-model triage zealot".split(
        " ",
      ),
    criteria: [criterion],
    mappings: [],
    corrections: [],
    runs: [item.scorecard],
    evidence: [{ criterion, ref, path: proof.path }],
  });
  const result = await auditCampaign(root, {
    targetRevision: sourceRevision,
    digest: pin.digest,
  });
  assert.ok(result);
  assert.partialDeepStrictEqual(result.coverage[0]!.evidence, [
    { ref, disposition: "verified", outcome: "pass" },
  ]);
  assert.doesNotMatch(result.text, privateDetails);
  assert.doesNotMatch(
    result.text,
    /S1-A|claude\.scorecard|AssertionFeedback|Quote does not match|Malformed or legacy feedback JSON/,
  );
});

for (const mode of ["confirmed", "unconfirmed", "mixed"] as const)
  test(
    "an assertion-free conversation requires a replay even with both delivery files: " +
      mode,
    async (t) => {
      const root = await publishHappy(t, mode);
      const { validity, summary, code, out } = await inspectPublished(root, [
        "happy",
      ]);
      assert.deepEqual(
        validity.assertions,
        mode === "mixed" ? [{ id: "S1-A", disposition: "pass" }] : [],
      );
      const count = mode === "mixed" ? 1 : 0;
      assert.deepEqual(summary.Assertions, {
        Passed: count,
        Failed: 0,
        Total: count,
      });
      if (mode === "confirmed") {
        assert.equal(validity.gap, undefined);
        assert.equal(summary.N, 1);
        assert.equal(code, 0);
        assert.match(out, /claude +4\.67\n/);
        return;
      }
      assert.match(validity.gap ?? "", /delivery receipt/);
      assert.deepEqual(summary.AssertionGaps, [
        { Scenario: "happy", Reason: validity.gap },
      ]);
      assert.equal(summary.N, 0);
      assert.equal(summary.ScenarioOveralls, null);
      assert.equal(classifyLanes([summary], 1).Status, "incomplete");
      assert.equal(code, 1);
      assert.match(out, /unscored happy\/claude\.scorecard\.json/);
      assert.doesNotMatch(out, /no cards|4\.67/);
      if (mode === "mixed") assert.match(out, /happy: 1\/1/);
    },
  );

for (const mode of ["invalid", "gap"] as const)
  for (const tiered of [false, true])
    test(`unscored ${mode} scenario keeps its position and denominator (tiered=${tiered})`, async (t) => {
      const root = await publishHappy(t, mode, tiered);
      mkdirSync(join(root, "edge"));
      writeFileSync(
        join(root, "edge/claude.scorecard.json"),
        bytes(
          card(
            "claude",
            "edge",
            {
              asset,
              durationMs: 500n,
              assertions: [
                {
                  id: "E-1",
                  text: "Valid",
                  passed: true,
                  evidence: '"Done."',
                  ...(tiered && { tier: "should" as const }),
                },
              ],
            },
            "with_skill",
          ),
        ),
      );
      for (const scenarios of [
        ["happy", "edge"],
        ["edge", "happy"],
        ["happy", "pressure", "edge"],
      ]) {
        const { validity, summary, code, out } = await inspectPublished(
          root,
          scenarios,
        );
        assert.equal(validity.assertions[0]?.disposition, mode);
        assert.equal(summary.N, 1);
        assert.deepEqual(summary.ScenarioOveralls, [5]);
        assert.deepEqual(
          summary.Missing,
          scenarios.length === 3 ? ["pressure"] : null,
        );
        const header = "per-scenario overall (" + scenarios.join(", ") + ")\n";
        const row = out.split(header)[1]?.split("\n")[0]?.replace(/ +/g, " ");
        const scores = scenarios
          .map((s) => (s === "edge" ? "5.00" : "-"))
          .join(", ");
        assert.deepEqual(
          { code, row, counts: out.split("\n")[0] },
          {
            code: 1,
            row: "claude " + scores,
            counts: `cards: 2/${scenarios.length} present, 1/${scenarios.length} scored`,
          },
        );
        assert.match(out, /unscored happy\/claude\.scorecard\.json/);
        assert.doesNotMatch(out, /missing happy|no cards|2\/1 present/);
        assert.match(out, /claude duration_ms: .*\(2\/2 present\)/);
        assert.equal(summary.Verdict, "error");
        assert.equal(
          classifyLanes([summary], scenarios.length).Status,
          "incomplete",
        );
        assert.partialDeepStrictEqual(JSON.parse(marshal(laneWire(summary))), {
          Unscored: ["happy"],
        });
        assert.deepEqual(summary.Assertions, {
          Passed: 1,
          Failed: 0,
          Total: 1,
        });
        assert.equal(
          summary.AssertionsByTier?.Should.Total,
          tiered ? 1 : undefined,
        );
        if (tiered) assert.equal(summary.AssertionsByTier!.Must.Total, 0);
        if (scenarios.length === 3)
          assert.match(out, /missing pressure\/claude\.scorecard\.json/);
      }
    });

describe("a legacy run", () => {
  test("a passing two-lane run prints the table and exits 0", async () => {
    const probe = serve(legacyTree());
    const result = await exec(flagsFor(RESULTS), {
      environment: probe.environment,
    });
    assert.equal(result.code, 0);
    assert.equal(result.err, "");
    assert.match(result.out, /^cards: 4\/4 present\n\n/);
    for (const provider of PROVIDERS)
      assert.ok(
        result.out.includes(
          `${`${provider}/${provider}-model`.padEnd(26)}  2     5.00     5.00 ${"passing".padEnd(15)} ${provider}-reported\n`,
        ),
        provider,
      );
    assert.ok(result.out.includes("\nper-scenario overall (happy, edge)\n"));
    assert.ok(!result.out.includes("comparison with_skill"));
    assert.deepEqual(probe.opened, [RESULTS, RESULTS]);
    assert.equal(probe.closed, 2, "every root the verb opened is closed");
  });

  test("negative: a lane below the release bar exits 1 and still prints the table", async () => {
    const probe = serve(
      legacyTree([], (provider) =>
        provider === "codex"
          ? { scores: { ...uniformScores(), routing_accuracy: 2 } }
          : {},
      ),
    );
    const result = await exec(flagsFor(RESULTS), {
      environment: probe.environment,
    });
    assert.equal(result.code, 1);
    assert.ok(
      result.out.includes(
        `${"codex/codex-model".padEnd(26)}  2     4.50     4.50 ${"needs-revision".padEnd(15)}`,
      ),
    );
    assert.equal(result.err, "");
  });

  // oracle: TestRunAggregateSupplementalStatistics
  test("negative: a missing card exits 1 and is listed in the table", async () => {
    const probe = serve(legacyTree(["edge/codex"]));
    const result = await exec(flagsFor(RESULTS), {
      environment: probe.environment,
    });
    assert.equal(result.code, 1);
    assert.match(
      result.out,
      /^cards: 3\/4 present\n {2}missing edge\/codex\.scorecard\.json\n\n/,
    );
    assert.equal(result.err, "");
  });

  // oracle: TestRunAggregateReportsMissingCardsAndExitsNonzero
  test("a run with a missing card still exits 1 when every lane that remains is passing", async () => {
    const probe = serve(legacyTree(["happy/claude", "edge/claude"]));
    const result = await exec(flagsFor(RESULTS), {
      environment: probe.environment,
    });
    assert.equal(result.code, 1);
    assert.ok(result.out.includes("  missing happy/claude.scorecard.json\n"));
    assert.ok(
      result.out.includes(
        `${"claude".padEnd(26)}  0        -        - ${"error".padEnd(15)} no cards\n`,
      ),
    );
  });

  // oracle: TestRunAggregatePrintsSubScenarioCoverage
  test("prints the sub-scenario coverage block after the table", async () => {
    const tree = legacyTree();
    tree["packets/happy/prompt.md"] = Buffer.from(
      "Header\n\nSub-scenarios under this heading:\n- s1: one\n- s2: two\n\nrest\n",
    );
    tree["happy/claude.scorecard.json"] = bytes(
      card("claude", "happy", {
        assertions: [{ id: "s1-a", text: "t", passed: true, evidence: '"e"' }],
      }),
    );
    const probe = serve(tree);
    const result = await exec(flagsFor(RESULTS), {
      environment: probe.environment,
    });
    assert.equal(result.code, 0);
    assert.ok(
      result.out.endsWith(
        `\nsub-scenario coverage\n${"claude".padEnd(26)} happy 1/2\n${"codex".padEnd(26)} happy 0/2\n`,
      ),
    );
    assert.ok(
      result.out.indexOf("codex tokens:") < result.out.indexOf("sub-scenario"),
    );
  });

  test("counts explicit assertion ids toward the sub-scenario whose list declares them", async () => {
    const tree = legacyTree();
    tree["packets/happy/prompt.md"] = Buffer.from(
      "Pinned scenario bank: _eval/bank.md\nScenario heading: happy\n\n" +
        "Sub-scenarios under this heading:\n- s1: Build\n- s2: Questions\n- s3: Refresh\n\nrest\n",
    );
    tree["packets/happy/_eval/bank.md"] = Buffer.from(
      "# Docs\n\n## happy\n\n### Build\n\nAssertions:\n\n- **DOCS-B1:** one\n- **DOCS-B2:** two\n\n" +
        "### Questions\n\nAssertions:\n\n- **Q629-DOCS-1:** asks\n\n" +
        "### Refresh\n\nAssertions:\n\n- **DOCS-G1:** refreshes\n",
    );
    const graded = (ids: string[]) =>
      ids.map((id) => ({ id, text: "t", passed: true, evidence: '"e"' }));
    tree["happy/claude.scorecard.json"] = bytes(
      card("claude", "happy", {
        assertions: graded(["DOCS-B2", "Q629-DOCS-1", "DOCS-G1"]),
      }),
    );
    tree["happy/codex.scorecard.json"] = bytes(
      card("codex", "happy", { assertions: graded(["DOCS-B1"]) }),
    );
    const probe = serve(tree);
    const result = await exec(flagsFor(RESULTS), {
      environment: probe.environment,
    });
    assert.equal(result.code, 0);
    assert.ok(
      result.out.endsWith(
        `\nsub-scenario coverage\n${"claude".padEnd(26)} happy 3/3\n${"codex".padEnd(26)} happy 1/3\n`,
      ),
      result.out,
    );
  });

  /** A buffer of exactly `size` bytes: `head`, then filler on its own last line. */
  const padded = (head: string, size: number) => {
    const start = Buffer.from(head);
    return Buffer.concat([start, Buffer.alloc(size - start.length, 0x78)]);
  };
  const listing = "Sub-scenarios under this heading:\n- s1: one\n- s2: two\n\n";
  const coverageBlock = (out: string) => {
    const at = out.indexOf("\nsub-scenario coverage\n");
    return at === -1 ? null : out.slice(at);
  };

  test("a prompt of exactly the bound is read and one byte over is not", async () => {
    const over = padded(listing, MaxNormalizedScorecardBytes + 1);
    assert.equal(over.length, 1048577);
    const at = over.subarray(0, MaxNormalizedScorecardBytes);
    assert.equal(at.length, 1048576);
    const coverage = async (prompt: Buffer) => {
      const tree = legacyTree();
      tree["packets/happy/prompt.md"] = prompt;
      tree["packets/edge/prompt.md"] = Buffer.from(listing);
      const result = await exec(flagsFor(RESULTS), {
        environment: serve(tree).environment,
      });
      assert.equal(result.code, 0);
      return coverageBlock(result.out);
    };
    assert.equal(
      await coverage(at),
      `\nsub-scenario coverage\n${"claude".padEnd(26)} happy 0/2  edge 0/2\n${"codex".padEnd(26)} happy 0/2  edge 0/2\n`,
    );
    assert.equal(
      await coverage(over),
      `\nsub-scenario coverage\n${"claude".padEnd(26)} edge 0/2\n${"codex".padEnd(26)} edge 0/2\n`,
    );
  });

  test("negative: an oversize pinned bank counts prefixes only", async () => {
    const head =
      "# Docs\n\n## happy\n\n### Build\n\nAssertions:\n\n- **DOCS-B1:** one\n- **DOCS-B2:** two\n\n" +
      "### Questions\n\nAssertions:\n\n- **Q629-DOCS-1:** asks\n\n" +
      "### Refresh\n\nAssertions:\n\n- **DOCS-G1:** refreshes\n";
    const over = padded(head, MaxNormalizedScorecardBytes + 1);
    const at = over.subarray(0, MaxNormalizedScorecardBytes);
    const graded = (ids: string[]) =>
      ids.map((id) => ({ id, text: "t", passed: true, evidence: '"e"' }));
    const coverage = async (bank: Buffer) => {
      const tree = legacyTree();
      tree["packets/happy/prompt.md"] = Buffer.from(
        "Pinned scenario bank: _eval/bank.md\nScenario heading: happy\n\n" +
          "Sub-scenarios under this heading:\n- s1: Build\n- s2: Questions\n- s3: Refresh\n\nrest\n",
      );
      tree["packets/happy/_eval/bank.md"] = bank;
      tree["happy/claude.scorecard.json"] = bytes(
        card("claude", "happy", {
          assertions: graded(["DOCS-B2", "Q629-DOCS-1", "s3-x"]),
        }),
      );
      const result = await exec(flagsFor(RESULTS), {
        environment: serve(tree).environment,
      });
      assert.equal(result.code, 0);
      return coverageBlock(result.out);
    };
    const row = (cell: string) =>
      `\nsub-scenario coverage\n${"claude".padEnd(26)} happy ${cell}\n${"codex".padEnd(26)} happy 0/3\n`;
    assert.equal(await coverage(at), row("3/3"));
    assert.equal(await coverage(over), row("1/3"));
  });

  test("negative: a pinned bank path that leaves the packet folder declares nothing", async () => {
    const bank =
      "## happy\n\n### Build\n\nAssertions:\n\n- **DOCS-B1:** one\n- **DOCS-B2:** two\n";
    const coverage = async (pinned: string) => {
      const tree = legacyTree();
      tree["packets/happy/prompt.md"] = Buffer.from(
        `Pinned scenario bank: ${pinned}\n\n` +
          "Sub-scenarios under this heading:\n- s1: Build\n\nrest\n",
      );
      tree["packets/happy/_eval/bank.md"] = Buffer.from(bank);
      tree["packets/edge/_eval/bank.md"] = Buffer.from(bank);
      tree["happy/claude.scorecard.json"] = bytes(
        card("claude", "happy", {
          assertions: [
            { id: "DOCS-B2", text: "t", passed: true, evidence: '"e"' },
          ],
        }),
      );
      const result = await exec(flagsFor(RESULTS), {
        environment: serve(tree).environment,
      });
      assert.equal(result.code, 0);
      return coverageBlock(result.out);
    };
    const row = (cell: string) =>
      `\nsub-scenario coverage\n${"claude".padEnd(26)} happy ${cell}\n${"codex".padEnd(26)} happy 0/1\n`;
    assert.equal(await coverage("_eval/bank.md"), row("1/1"));
    assert.equal(await coverage("../edge/_eval/bank.md"), row("0/1"));
  });

  test("the coverage rows follow the providers flag", async () => {
    const tree = legacyTree();
    tree["packets/happy/prompt.md"] = Buffer.from(listing);
    const result = await exec(
      [
        "--results",
        RESULTS,
        "--scenarios",
        SCENARIOS.join(","),
        "--providers",
        "codex,claude",
      ],
      { environment: serve(tree).environment },
    );
    assert.equal(result.code, 0);
    assert.equal(
      coverageBlock(result.out),
      `\nsub-scenario coverage\n${"codex".padEnd(26)} happy 0/2\n${"claude".padEnd(26)} happy 0/2\n`,
    );
  });

  test("negative: a provider with no card on the listed scenarios prints no row", async () => {
    const tree = legacyTree(["happy/codex"]);
    tree["packets/happy/prompt.md"] = Buffer.from(listing);
    const result = await exec(flagsFor(RESULTS), {
      environment: serve(tree).environment,
    });
    assert.equal(result.code, 1);
    assert.ok(result.out.includes("  missing happy/codex.scorecard.json\n"));
    assert.equal(
      coverageBlock(result.out),
      `\nsub-scenario coverage\n${"claude".padEnd(26)} happy 0/2\n`,
    );
  });

  const coveredRun = (): AggregateRun => {
    const run = emptyRun();
    run.Current.Lanes = PROVIDERS.map((p) => laneOf(p));
    for (const p of PROVIDERS)
      run.Current.Cards[p] = Object.fromEntries(
        SCENARIOS.map((s) => [s, card(p, s)]),
      );
    return run;
  };
  const coveredTree = (): Tree => ({
    "packets/happy/prompt.md": Buffer.from(listing),
  });

  test("negative: a root that will not open prints no coverage block", async () => {
    const closed = serve({}).environment;
    const refusing: RunLoaderEnvironment = {
      ...closed,
      openRoot: async (results) => {
        throw new FilesystemError(
          "open",
          results,
          "not-exist",
          "no such file or directory",
        );
      },
    };
    const control = await exec(flagsFor(RESULTS), {
      load: stub(coveredRun()),
      environment: serve(coveredTree()).environment,
    });
    assert.equal(control.code, 0);
    assert.ok(coverageBlock(control.out) !== null, "the prompt is readable");
    const result = await exec(flagsFor(RESULTS), {
      load: stub(coveredRun()),
      environment: refusing,
    });
    assert.equal(result.code, 0);
    assert.equal(result.err, "");
    assert.match(result.out, /^cards: 4\/4 present\n/);
    assert.ok(result.out.includes("\nper-scenario overall (happy, edge)\n"));
    assert.equal(coverageBlock(result.out), null);
  });

  test("negative: a refused table writes no coverage block", async () => {
    const run = coveredRun();
    run.Current.Lanes = [
      laneOf("claude"),
      laneOf("codex", {
        ByCriterion: {
          x: { Mean: 1, Spread: 0, Min: 1, Max: 1, Values: [1] },
        },
      }),
    ];
    const result = await exec(flagsFor(RESULTS), {
      load: stub(run),
      environment: serve(coveredTree()).environment,
    });
    assert.equal(result.code, 1);
    assert.equal(result.out, "");
    assert.equal(
      result.err,
      "evals aggregate: lane codex scored unknown criteria: x\n",
    );
  });
});

// ---- arguments ----

describe("arguments", () => {
  test("-h prints the usage with the defaults on stdout and exits 0", async () => {
    const result = await exec(["-h"]);
    assert.equal(result.code, 0);
    assert.equal(result.out, usage);
    assert.equal(result.err, "");
  });

  test("negative: a parse error exits 2 with the message and the usage on stderr", async () => {
    const result = await exec(["--bogus"]);
    assert.equal(result.code, 2);
    assert.equal(result.err, `flag provided but not defined: -bogus\n${usage}`);
    assert.equal(result.out, "");
  });

  test("negative: a missing --results, an empty one and a positional argument exit 2", async () => {
    for (const argv of [
      [],
      ["--results", ""],
      ["--results", RESULTS, "extra"],
    ]) {
      const result = await exec(argv);
      assert.equal(result.code, 2, JSON.stringify(argv));
      assert.equal(result.err, "evals aggregate: --results is required\n");
      assert.equal(result.out, "");
    }
  });

  test("negative: an empty scenario or provider selection exits 2 before anything loads", async () => {
    let loads = 0;
    const load: typeof loadAggregateRun = async () => {
      loads++;
      throw new Error("must not load");
    };
    for (const extra of [
      ["--scenarios", " , "],
      ["--providers", ""],
      ["--scenarios", "", "--providers", ""],
    ]) {
      const result = await exec(["--results", RESULTS, ...extra], { load });
      assert.equal(result.code, 2, JSON.stringify(extra));
      assert.equal(
        result.err,
        "evals aggregate: --scenarios and --providers must not be empty\n",
      );
    }
    assert.equal(loads, 0);
  });

  test("selections default to the Go lists and only a flag the command line gave is explicit", async () => {
    const seen: unknown[][] = [];
    const load: typeof loadAggregateRun = async (...args) => {
      seen.push(args.slice(1));
      const stop = new Error("stop");
      return { run: emptyRun(), errors: [stop], error: stop };
    };
    await exec(["--results", RESULTS], { load });
    await exec(["--results", RESULTS, "--scenarios", " happy , edge,"], {
      load,
    });
    await exec(["--results", RESULTS, "--providers", "codex"], { load });
    assert.deepEqual(seen, [
      [
        RESULTS,
        ["happy", "edge", "routing_boundary", "adversarial"],
        ["claude", "codex", "copilot"],
        false,
        false,
        undefined,
      ],
      [
        RESULTS,
        ["happy", "edge"],
        ["claude", "codex", "copilot"],
        true,
        false,
        undefined,
      ],
      [
        RESULTS,
        ["happy", "edge", "routing_boundary", "adversarial"],
        ["codex"],
        false,
        true,
        undefined,
      ],
    ]);
  });

  test("an unsafe scenario selection fails the load with exit 1", async () => {
    const probe = serve(legacyTree());
    const result = await exec(
      ["--results", RESULTS, "--scenarios", "../x", "--providers", "claude"],
      { environment: probe.environment },
    );
    assert.equal(result.code, 1);
    assert.equal(
      result.err,
      'evals aggregate: unsafe or duplicate aggregate selection "../x"\n',
    );
    assert.equal(result.out, "");
  });

  test("a duplicate provider selection fails the load with exit 1", async () => {
    const probe = serve(legacyTree());
    const result = await exec(
      ["--results", RESULTS, "--providers", "codex,codex"],
      { environment: probe.environment },
    );
    assert.equal(result.code, 1);
    assert.equal(
      result.err,
      'evals aggregate: unsafe or duplicate aggregate selection "codex"\n',
    );
  });

  // oracle: TestAggregateRejectsMalformedConfigurationManifest
  test("negative: a load failure prints the cause and exits 1 with nothing on stdout", async () => {
    const probe = serve(legacyTree(), {
      check: () => {
        throw new Error("results path is a link");
      },
    });
    const result = await exec(flagsFor(RESULTS), {
      environment: probe.environment,
    });
    assert.equal(result.code, 1);
    assert.equal(result.err, "evals aggregate: results path is a link\n");
    assert.equal(result.out, "");
  });

  test("a read error from one lane fails the whole load with the joined causes", async () => {
    const load: typeof loadAggregateRun = async () => {
      const errors = [new Error("first cause"), new Error("second cause")];
      return {
        run: emptyRun(),
        errors,
        error: new AggregateError(errors, "first cause\nsecond cause"),
      };
    };
    const result = await exec(flagsFor(RESULTS), { load });
    assert.equal(result.code, 1);
    assert.equal(result.err, "evals aggregate: first cause\nsecond cause\n");
  });
});

// ---- path resolution ----

describe("--results resolution", () => {
  test("negative: a relative path resolves against the repository root, not the working directory", async () => {
    const { root, nested } = checkout();
    const expected = join(root, "out", "run");
    const probe = serve(legacyTree(), { only: expected });
    const result = await exec(
      [
        "--results",
        join("out", "run"),
        "--scenarios",
        "happy,edge",
        "--providers",
        "claude,codex",
      ],
      { environment: probe.environment },
      nested,
    );
    assert.equal(result.err, "");
    assert.equal(result.code, 0);
    assert.deepEqual(probe.checked, [expected]);
    assert.equal(probe.opened[0], expected);
  });

  test("an absolute path is used as given", async () => {
    const { nested } = checkout();
    const probe = serve(legacyTree(), { only: RESULTS });
    const result = await exec(
      flagsFor(RESULTS),
      {
        environment: probe.environment,
      },
      nested,
    );
    assert.equal(result.code, 0);
    assert.equal(probe.opened[0], RESULTS);
  });

  test("--results given twice uses the last value", async () => {
    const { root } = checkout();
    const second = join(root, "second");
    const probe = serve(legacyTree(), { only: second });
    const result = await exec(
      ["--results", join(root, "first"), ...flagsFor(second)],
      { environment: probe.environment },
      root,
    );
    assert.equal(result.code, 0);
    assert.equal(probe.opened[0], second);
  });

  test("negative: a path that escapes the repository root exits 2 with the refusal", async () => {
    const { root, nested } = checkout();
    let loads = 0;
    const result = await exec(
      ["--results", "../x"],
      {
        load: async () => {
          loads++;
          throw new Error("must not load");
        },
      },
      nested,
    );
    assert.equal(result.code, 2);
    assert.equal(
      result.err,
      `evals aggregate: --results "../x" resolves outside the repository root ${root}: ${join(dirname(root), "x")}\n`,
    );
    assert.equal(result.out, "");
    assert.equal(loads, 0);
  });

  test("negative: a relative path outside any checkout exits 2 naming the marker", async () => {
    const bare = realpathSync(
      mkdtempSync(join(tmpdir(), "evals-aggregate-bare-")),
    );
    temporary.push(bare);
    const result = await exec(["--results", "out"], {}, bare);
    assert.equal(result.code, 2);
    assert.equal(
      result.err,
      'evals aggregate: --results "out" is relative, but no agentics checkout was found above the working directory (missing .claude-plugin/plugin.json); pass an absolute path\n',
    );
  });
});

// ---- diagnostics, comparisons and exit codes ----

function emptyRun(): AggregateRun {
  return {
    Scenarios: SCENARIOS,
    Providers: PROVIDERS,
    Manifest: null,
    Current: { Lanes: [], Cards: {}, ExcludedCards: {} },
    Controls: {},
    Comparisons: null,
    CardLoadingStarted: true,
  };
}

function laneOf(provider: string, overrides: Partial<Lane> = {}): Lane {
  const lane = aggregateLane(
    provider,
    SCENARIOS.map((s) => card(provider, s)),
    AssetKind.Skill,
  );
  return { ...lane, ...overrides };
}

const stub =
  (run: AggregateRun): typeof loadAggregateRun =>
  async () => ({
    run,
    errors: [],
    error: null,
  });

describe("diagnostics", () => {
  // oracle: TestAggregateRejectsMixedRequestedModels
  // oracle: TestAggregateRefusesMixedAssets
  test("lane diagnostics go to stderr, one per line, in lane order", async () => {
    const run = emptyRun();
    run.Current.Lanes = [
      laneOf("claude", { Diagnostics: ["a: first", "b: second"] }),
      laneOf("codex", { Diagnostics: ["c: third"] }),
    ];
    const result = await exec(flagsFor(RESULTS), {
      load: stub(run),
      environment: serve({}).environment,
    });
    assert.equal(result.err, "a: first\nb: second\nc: third\n");
    assert.equal(result.code, 0);
  });

  test("negative: malformed UTF-8 bytes in a path or model name reach the streams unchanged", async () => {
    // A byte that is not UTF-8 travels as a reserved lone surrogate.
    const run = emptyRun();
    run.Current.Lanes = [
      laneOf("claude", {
        Diagnostics: ["bad \udcff path"],
        ReportedModels: ["m\udcfe"],
      }),
    ];
    const io = fakeIo({ cwd: RESULTS, env: {} });
    const code = await runAggregate(flagsFor(RESULTS), io, {
      reader,
      rubricForAsset: null,
      load: stub(run),
      environment: serve({}).environment,
    });
    assert.equal(code, 0);
    assert.deepEqual(
      [...io.stderrBytes],
      Array.from(
        Buffer.concat([
          Buffer.from("bad "),
          Buffer.from([0xff]),
          Buffer.from(" path\n"),
        ]),
      ),
    );
    assert.ok(io.stdoutBytes.includes(Buffer.from([0x6d, 0xfe, 0x0a])));
    assert.ok(!io.stdoutBytes.includes(Buffer.from("�")));
  });

  test("negative: control-lane diagnostics are prefixed with the configuration name", async () => {
    const run = emptyRun();
    run.Current.Lanes = [laneOf("claude")];
    run.Controls = {
      old_skill: {
        Lanes: [laneOf("claude", { Diagnostics: ["bad card"] })],
        Cards: {},
        ExcludedCards: {},
      },
      without_skill: {
        Lanes: [laneOf("claude", { Diagnostics: ["other", "more"] })],
        Cards: {},
        ExcludedCards: {},
      },
    };
    const result = await exec(flagsFor(RESULTS), {
      load: stub(run),
      environment: serve({}).environment,
    });
    assert.equal(
      result.err,
      "old_skill: bad card\nwithout_skill: other\nwithout_skill: more\n",
    );
    assert.equal(
      result.code,
      0,
      "control diagnostics alone do not fail the run",
    );
  });

  test("negative: a lane that scored a criterion outside the rubric exits 1 and prints no table", async () => {
    const run = emptyRun();
    run.Current.Lanes = [
      laneOf("claude", { Diagnostics: ["kept"] }),
      laneOf("codex", {
        ByCriterion: {
          x: { Mean: 1, Spread: 0, Min: 1, Max: 1, Values: [1] },
        },
      }),
    ];
    const result = await exec(flagsFor(RESULTS), {
      load: stub(run),
      environment: serve({}).environment,
    });
    assert.equal(result.code, 1);
    assert.equal(result.out, "");
    assert.equal(
      result.err,
      "kept\nevals aggregate: lane codex scored unknown criteria: x\n",
    );
  });
});

describe("comparisons", () => {
  const manifestOf = (): ConfigurationRunManifest => ({
    version: configurationManifestVersion,
    kind: "skill",
    asset: "x",
    providers: PROVIDERS.map((name) => ({
      name,
      requestedModel: `${name}-model`,
    })),
    scenarios: SCENARIOS,
    configurations: ["with_skill", "old_skill"].map((name) => ({
      name,
      root: name === "with_skill" ? "." : `controls/${name}`,
      snapshot: name === "old_skill" ? "v1" : "",
      packets: new Map(
        SCENARIOS.map((s) => [s, Buffer.from(`"${name}/${s}"`)] as const),
      ),
    })),
  });

  function pairedTree(skip: readonly string[] = []): Tree {
    const tree: Tree = {
      "configurations.json": Buffer.from(
        encodeConfigurationManifest(manifestOf()),
      ),
    };
    for (const configuration of ["with_skill", "old_skill"])
      for (const s of SCENARIOS)
        for (const p of PROVIDERS) {
          if (skip.includes(`${configuration}/${s}/${p}`)) continue;
          const dir =
            configuration === "with_skill" ? "" : "controls/old_skill/";
          tree[`${dir}${s}/${p}.scorecard.json`] = bytes(
            card(
              p,
              s,
              {
                scores: uniformScores(configuration === "with_skill" ? 5 : 4),
              },
              configuration,
            ),
          );
        }
    return tree;
  }

  // oracle: TestAggregateConfigurationComparisonRun
  test("a complete paired run prints each comparison after the table and exits 0", async () => {
    const probe = serve(pairedTree());
    const result = await exec(["--results", RESULTS], {
      environment: probe.environment,
    });
    assert.equal(result.err, "");
    assert.equal(result.code, 0);
    for (const provider of PROVIDERS)
      assert.ok(
        result.out.includes(
          `\ncomparison with_skill vs old_skill (${provider}): complete (2/2 paired)\n`,
        ),
        provider,
      );
    assert.ok(
      result.out.indexOf("claude duration_ms") <
        result.out.indexOf("comparison with_skill vs old_skill (claude)"),
    );
    assert.ok(
      result.out.includes(
        "routing_accuracy: 5.00 | 4.00 | +1.00 (2/2 paired)\n",
      ),
    );
  });

  test("cards omitting grading are rejected at parse time before pairing", async () => {
    const missingTree = pairedTree();
    missingTree["controls/old_skill/happy/codex.scorecard.json"] = bytes(
      card("codex", "happy", { grading: undefined }, "old_skill"),
    );
    const missing = await exec(["--results", RESULTS], {
      environment: serve(missingTree).environment,
    });
    assert.equal(missing.code, 1);
    assert.match(missing.err, /grading.*separate-provider-v1/);
    assert.match(
      missing.out,
      /comparison with_skill vs old_skill \(codex\): incomplete \(1\/2 paired\)/,
    );
  });

  // oracle: TestAggregateConfigurationIdentityAndIncomplete
  test("negative: an incomplete comparison exits 1 although every current lane passes", async () => {
    const probe = serve(pairedTree(["old_skill/edge/codex"]));
    const result = await exec(["--results", RESULTS], {
      environment: probe.environment,
    });
    assert.equal(result.code, 1);
    assert.ok(
      result.out.includes(
        "\ncomparison with_skill vs old_skill (codex): incomplete (1/2 paired)\n  missing pair edge\n",
      ),
    );
    assert.ok(
      result.out.includes(
        "\ncomparison with_skill vs old_skill (claude): complete (2/2 paired)\n",
      ),
    );
    assert.match(result.out, /^cards: 4\/4 present\n/);
  });

  test("the coverage block comes before the comparisons", async () => {
    const tree = pairedTree();
    tree["packets/happy/prompt.md"] = Buffer.from(
      "Sub-scenarios under this heading:\n- s1: one\n\n",
    );
    const probe = serve(tree);
    const result = await exec(["--results", RESULTS], {
      environment: probe.environment,
    });
    assert.equal(result.err, "");
    assert.equal(result.code, 0);
    const block = result.out.indexOf("\nsub-scenario coverage\n");
    const first = result.out.indexOf("\ncomparison with_skill vs ");
    assert.ok(block !== -1, "the coverage block is printed");
    assert.ok(first !== -1, "a comparison is printed");
    assert.ok(block < first);
    assert.ok(result.out.indexOf("claude tokens:") < block);
    assert.equal(
      result.out.slice(block, first),
      `\nsub-scenario coverage\n${"claude".padEnd(26)} happy 0/1\n${"codex".padEnd(26)} happy 0/1\n`,
    );
  });

  test("the comparison of a stubbed run is printed even when it is the only reason to fail", async () => {
    const run = emptyRun();
    run.Current.Lanes = [laneOf("claude")];
    run.Comparisons = [
      compareConfiguration(
        "without_skill",
        "claude",
        Criteria,
        SCENARIOS,
        {},
        {},
      ),
    ];
    const result = await exec(flagsFor(RESULTS), {
      load: stub(run),
      environment: serve({}).environment,
    });
    assert.equal(result.code, 1);
    assert.ok(
      result.out.includes(
        "\ncomparison with_skill vs without_skill (claude): incomplete (0/2 paired)\n",
      ),
    );
  });
});

// ---- the rubric of a run without scores ----

describe("rubric hint from the captured packet", () => {
  const target = (asset: string, tail = "") =>
    `Target: ${asset} - read it in full first, plus any referenced files it tells you to load${tail}`;
  const rubricForAsset = (asset: string) =>
    asset === "skills/hinted/SKILL.md" || asset === "skills/my hinted/SKILL.md"
      ? ["alpha", "beta"]
      : null;

  async function hinted(
    prompts: Record<string, string>,
    deps: Partial<AggregateDeps> = { rubricForAsset },
  ) {
    const tree: Tree = {};
    for (const [scenario, prompt] of Object.entries(prompts))
      tree[`packets/${scenario}/prompt.md`] = Buffer.from(prompt);
    const probe = serve(tree);
    const result = await exec(flagsFor(RESULTS), {
      environment: probe.environment,
      ...deps,
    });
    assert.equal(result.code, 1, "a run without cards fails");
    return result.out;
  }

  // Two lanes without scores print an empty cell each.
  const cells = ` ${"-".padEnd(24)} ${"-".padEnd(24)}`;
  const hintedRows = `${"alpha".padEnd(26)}${cells}\n${"beta".padEnd(26)}${cells}\n`;

  test("a run with no score evidence prints the rubric of the captured target", async () => {
    const out = await hinted({
      happy: `intro\n${target("skills/hinted/SKILL.md")}\nrest\n`,
    });
    assert.ok(out.includes(hintedRows));
    assert.ok(!out.includes("routing_accuracy"));
  });

  // oracle: TestResultsRubricHintReadsTargetLine
  test("negative: the packet renderer's target line is read, and a without_skill packet names none", async () => {
    const render = (configuration: string) =>
      renderConfigurationPrompt(
        "fixture",
        "skills/hinted/SKILL.md",
        "_eval/bank.md",
        "_eval/rubric.md",
        "_eval/runner.md",
        configuration,
        { key: "happy", desc: "" },
        "",
        [],
      );
    assert.ok(
      (await hinted({ happy: render("with_skill") })).includes(hintedRows),
    );
    const control = await hinted({ happy: render("without_skill") });
    assert.ok(!control.includes("alpha"));
    for (const name of Criteria)
      assert.ok(control.includes(`${name.padEnd(26)} `));
  });

  test("a target path with spaces is read up to the separator", async () => {
    const out = await hinted({
      happy: `intro
${target("skills/my hinted/SKILL.md")}
rest
`,
    });
    assert.ok(out.includes(hintedRows));
  });

  test("negative: a path that starts with a space is not a target", async () => {
    const out = await hinted({
      happy: target(" skills/hinted/SKILL.md"),
    });
    assert.ok(!out.includes("alpha"));
  });

  test('a path that contains " - " is read whole, because the full suffix ends the line', async () => {
    const seen: string[] = [];
    await hinted(
      { happy: target("skills/a - b/SKILL.md") },
      {
        rubricForAsset: (asset) => {
          seen.push(asset);
          return null;
        },
      },
    );
    assert.deepEqual(seen, ["skills/a - b/SKILL.md"]);
  });

  test("a carriage return after the target line is ignored", async () => {
    const out = await hinted({
      happy: `${target("skills/hinted/SKILL.md")}\r\r\nrest\r\n`,
    });
    assert.ok(out.includes(hintedRows));
  });

  test("a scenario whose target is not recognized defers to the next scenario", async () => {
    const out = await hinted({
      happy: target("skills/other/SKILL.md"),
      edge: target("skills/hinted/SKILL.md"),
    });
    assert.ok(out.includes(hintedRows));
  });

  test("negative: only the first target line of a prompt is considered", async () => {
    const out = await hinted({
      happy: `${target("skills/other/SKILL.md")}\n${target("skills/hinted/SKILL.md")}\n`,
    });
    assert.ok(!out.includes("alpha"));
    for (const name of Criteria) assert.ok(out.includes(`${name.padEnd(26)} `));
  });

  test("negative: a line that only resembles the target line is not a target", async () => {
    for (const prompt of [
      target("skills/hinted/SKILL.md", " "),
      target("skills/hinted/SKILL.md", " extra"),
      ` ${target("skills/hinted/SKILL.md")}`,
      target("skills/hinted/SKILL.md").replace("Target:", "target:"),
      target("skills/hinted/SKILL.md").replace("Target: ", "Target:  "),
      "Target: skills/hinted/SKILL.md - read it in full first",
    ]) {
      const out = await hinted({ happy: prompt });
      assert.ok(!out.includes("alpha"), JSON.stringify(prompt));
    }
  });

  test("negative: without a rubric resolver the default rubric prints", async () => {
    const out = await hinted(
      { happy: target("skills/hinted/SKILL.md") },
      { rubricForAsset: null },
    );
    assert.ok(!out.includes("alpha"));
    for (const name of Criteria) assert.ok(out.includes(`${name.padEnd(26)} `));
  });

  test("a prompt that cannot be read leaves the default rubric", async () => {
    const out = await hinted({});
    for (const name of Criteria) assert.ok(out.includes(`${name.padEnd(26)} `));
  });

  test("the hint does not apply when a lane has scores", async () => {
    const tree = legacyTree();
    tree["packets/happy/prompt.md"] = Buffer.from(
      target("skills/hinted/SKILL.md"),
    );
    const result = await exec(flagsFor(RESULTS), {
      environment: serve(tree).environment,
      rubricForAsset,
    });
    assert.equal(result.code, 0);
    assert.ok(!result.out.includes("alpha"));
  });
});

// ---- the module surface ----

describe("module surface", () => {
  test("negative: the default lists are fresh copies a caller cannot corrupt", () => {
    const scenarios = aggregateDefaultScenarios();
    const providers = aggregateDefaultProviders();
    assert.deepEqual(scenarios, [
      "happy",
      "edge",
      "routing_boundary",
      "adversarial",
    ]);
    assert.deepEqual(providers, ["claude", "codex", "copilot"]);
    scenarios.push("extra");
    scenarios[0] = "changed";
    providers.length = 0;
    assert.deepEqual(aggregateDefaultScenarios(), [
      "happy",
      "edge",
      "routing_boundary",
      "adversarial",
    ]);
    assert.deepEqual(aggregateDefaultProviders(), [
      "claude",
      "codex",
      "copilot",
    ]);
    assert.notEqual(aggregateDefaultScenarios(), aggregateDefaultScenarios());
  });

  test("the aggregate default scenarios are the cycle's list in order, as a fresh copy", () => {
    const scenarios = aggregateDefaultScenarios();
    assert.deepEqual(scenarios, [...cycleDefaultScenarios]);
    assert.notEqual(scenarios, cycleDefaultScenarios);
  });

  test("the registered verb binds the wired reader when it runs", async () => {
    const io = fakeIo({ cwd: RESULTS, env: {} });
    assert.equal(await run(["-h"], io), 0);
    assert.equal(io.stdoutText, usage);
    const failed = fakeIo({ cwd: RESULTS, env: {} });
    assert.equal(await run([], failed), 2);
    assert.equal(failed.stderrText, "evals aggregate: --results is required\n");
  });

  test("negative: the wired reader is bound only once an invocation gets past its arguments", async () => {
    let bound = 0;
    const wiring = async () => {
      bound++;
      return { reader, rubricForAsset: null };
    };
    const bare = checkout().nested;
    for (const [argv, code] of [
      [["-h"], 0],
      [["--bogus"], 2],
      [[], 2],
      [["--results", ""], 2],
      [["--results", RESULTS, "extra"], 2],
      [["--results", "../x"], 2],
      [["--results", RESULTS, "--scenarios", ","], 2],
    ] as const) {
      const io = fakeIo({ cwd: bare, env: {} });
      assert.equal(
        await runAggregate([...argv], io, { wiring }),
        code,
        JSON.stringify(argv),
      );
    }
    assert.equal(bound, 0, "a refused invocation never binds the reader");
    const probe = serve(legacyTree());
    const io = fakeIo({ cwd: RESULTS, env: {} });
    const result = await runAggregate(flagsFor(RESULTS), io, {
      wiring,
      environment: probe.environment,
    });
    assert.equal(result, 0, io.stderrText);
    assert.equal(bound, 1);
  });
});

// ---- a current-only cycle run ----

describe("a current-only cycle run", () => {
  const cycleTree = (record: string): Tree => ({
    ...legacyTree(),
    "cycle.json": Buffer.from(record),
  });

  test("takes its providers and scenarios from cycle.json when no flag names them", async () => {
    const probe = serve(
      cycleTree(
        cycleRecordText({
          providers: [
            { name: "claude", requestedModel: "claude-model" },
            { name: "codex", requestedModel: "codex-model" },
          ],
          scenarios: SCENARIOS,
        }),
      ),
    );
    const result = await exec(["--results", RESULTS], {
      environment: probe.environment,
    });
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /cards: 4\/4 present/);
    assert.doesNotMatch(result.out, /copilot/);
  });

  test("negative: without cycle.json the default providers still apply", async () => {
    const probe = serve(legacyTree());
    const result = await exec(["--results", RESULTS], {
      environment: probe.environment,
    });
    assert.equal(result.code, 1);
    assert.match(result.out, /copilot/);
  });

  test("an explicit --providers flag wins over cycle.json", async () => {
    const probe = serve(cycleTree(cycleRecordText({ scenarios: SCENARIOS })));
    const result = await exec(["--results", RESULTS, "--providers", "claude"], {
      environment: probe.environment,
    });
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /cards: 2\/2 present/);
    assert.doesNotMatch(result.out, /codex/);
  });

  test("negative: a cycle.json that does not decode is refused", async () => {
    const probe = serve(cycleTree('{"version": 2}\n'));
    const result = await exec(["--results", RESULTS], {
      environment: probe.environment,
    });
    assert.equal(result.code, 1);
    assert.match(
      result.err,
      /^evals aggregate: cycle record: version 2, want 1/,
    );
  });
});
