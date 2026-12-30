import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { encodeVendorOutput } from "../../compare/shims/vendor-output.ts";
import { fixtureCriteria } from "../../compare/provider/responders.ts";
import { renderViewHtml } from "../../report/html/render.ts";
import { renderMarkdown } from "../../report/markdown/render.ts";
import { prepare } from "../../report/prepare.ts";
import { laneJson } from "../../report/wire.ts";
import { aggregateLane } from "../../results/aggregate.ts";
import { AssetKind } from "../../results/kind.ts";
import { testScorecard, writeScorecardFile } from "../../results/testing.ts";
import {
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
import { loadAggregateRun } from "../../runs/configuration-reader.ts";
import {
  configurationManifestVersion,
  encodeConfigurationManifest,
} from "../../runs/manifest.ts";
import { openRoot } from "../../storage/root.ts";
import { retainedRunReader } from "../retained-reader.ts";
import { fakeIo } from "../testing/fake-io.ts";
import { runAggregate } from "./aggregate.ts";

type Control = "old_skill" | "without_skill";
const key = "- **S1-A:** Reports the result.";
const privateDetails =
  /PRIVATE|notes\.md|Reports the result|\.delivery|attempt-[a-f0-9-]+/i;

// Publish a real grade and delivery binding in each configuration. Only
// the simulated grader sees the private rationale and the rejected quote.
async function publish(
  t: TestContext,
  root: string,
  configuration: "with_skill" | Control,
  feedback: "none" | "uncheckable" | "rejected" | "verified",
  scenario = "happy",
) {
  const dir = join(root, scenario);
  mkdirSync(dir, { recursive: true });
  const { selection } = lane(
    t,
    "claude",
    {
      configuration,
      subScenarioChunkSize: 0,
      publishGradedCard: realPublisher,
    },
    dir,
  );
  const disclose = feedback === "verified";
  const prompt = largePrompt(
    1,
    configuration === "without_skill" ? configuration : "with_skill",
  );
  const packet = sourcePacket(
    dir,
    Buffer.from(
      prompt
        .toString()
        .replace("with_skill", configuration)
        .replace("Scenario heading: happy", `Scenario heading: ${scenario}`),
    ),
    `## ${scenario}\n### Sub 1\nReport the result.\nAssertions:\n${key}\n`,
    `%% scenario ${scenario}\n%% case\n### Sub 1\nReport the result.\n` +
      (disclose ? key + "\n" : ""),
  );
  const claims: string[] = [];
  if (feedback === "uncheckable") claims.push("PRIVATE advisory prose");
  if (feedback === "verified" || feedback === "rejected")
    claims.push(
      JSON.stringify({
        id: "S1-A",
        turn: 1,
        kind: "disclosure",
        reason: "PRIVATE explanation at /private/notes.md",
        quote: disclose ? key : "PRIVATE undelivered quote",
      }),
    );
  const transport = managed((req, spec) => {
    let response = "Done.";
    if (req.conversation) {
      const event = JSON.parse(readFileSync(spec.stdin.file, "utf8"));
      writeSync(
        req.stdout.fd,
        '{"type":"system","subtype":"init"}\n' +
          JSON.stringify({ ...event, isReplay: true }) +
          "\n",
      );
    } else {
      response = cardBody("claude", {
        criterion_evidence: fixtureCriteria(spec.cwd),
        configuration,
        scenario,
        assertions: [
          {
            id: "S1-A",
            text: "Reports the result.",
            passed: true,
            evidence: "Done.",
          },
        ],
        bank_feedback: { unverifiable_assertions: claims },
      });
    }
    writeSync(req.stdout.fd, encodeVendorOutput("claude", response, spec.args));
  });
  const { err } = await within(
    live(),
    selection,
    packet,
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(err, null, err?.message);
  cpSync(packet, join(root, "packets", scenario), { recursive: true });
  return readFileSync(selection.scorecard!);
}

async function paired(t: TestContext, control: Control, combined: boolean) {
  const root = tempDir(t);
  const controlRoot = `controls/${control}`;
  writeFileSync(
    join(root, "configurations.json"),
    encodeConfigurationManifest({
      version: configurationManifestVersion,
      kind: "skill",
      asset: "review",
      providers: [{ name: "claude", requestedModel: "claude-model" }],
      scenarios: ["happy"],
      configurations: [
        { name: "with_skill", root: ".", snapshot: "", packets: null },
        {
          name: control,
          root: controlRoot,
          snapshot: control === "old_skill" ? "v1" : "",
          packets: null,
        },
      ],
    }),
  );
  const before = await publish(
    t,
    root,
    "with_skill",
    combined ? "uncheckable" : "none",
  );
  const baseline = await publish(
    t,
    join(root, controlRoot),
    control,
    combined ? "verified" : "rejected",
  );
  const environment = {
    checkRoot() {},
    openRoot,
    // These fixtures omit the manifest's packet inventory.
    async validateManifest() {},
  };
  const loaded = await loadAggregateRun(
    retainedRunReader,
    root,
    null,
    null,
    false,
    false,
    environment,
  );
  assert.equal(loaded.error, null);
  const io = fakeIo({ cwd: root, env: {} });
  const code = await runAggregate(["--results", root], io, { environment });
  assert.equal(io.stderrText, "");
  assert.equal(code, combined ? 1 : 0);
  assert.deepEqual(
    readFileSync(join(root, "happy/claude.scorecard.json")),
    before,
  );
  assert.deepEqual(
    readFileSync(join(root, controlRoot, "happy/claude.scorecard.json")),
    baseline,
  );
  const current = loaded.run.Current.Lanes[0]!;
  const other = loaded.run.Controls[control]!.Lanes[0]!;
  assert.equal(loaded.run.Comparisons![0]!.Complete, !combined);
  assert.deepEqual(current.Assertions, { Passed: 1, Failed: 0, Total: 1 });
  assert.equal(other.N, combined ? 0 : 1);
  assert.equal(other.Assertions.Total, combined ? 0 : 1);
  assert.equal(other.Assertions.Passed, combined ? 0 : 1);
  const json = [laneJson(current), laneJson(other)];
  assert.doesNotMatch(io.stdoutText + json.join(""), privateDetails);
  const lines = io.stdoutText
    .split("\n")
    .filter((line) => /assertion feedback|\bclaim \d+\b/.test(line));
  return { lines, current: JSON.parse(json[0]!), other: JSON.parse(json[1]!) };
}

for (const control of ["old_skill", "without_skill"] as const) {
  test(`aggregate shows a rejected claim exclusive to ${control} once and keeps the pair scored`, async (t) => {
    const { lines, current, other } = await paired(t, control, false);
    const reason = "Quote does not match the delivered turn";
    assert.deepEqual(lines, [
      `${control} claude assertion feedback`,
      `  happy claim 1  rejected  ${reason}`,
    ]);
    assert.equal(current.AssertionFeedback, undefined);
    assert.equal(current.Configuration, undefined);
    assert.equal(other.Provider, "claude");
    assert.equal(other.Configuration, control);
    assert.deepEqual(other.AssertionFeedback, [
      { Scenario: "happy", ClaimNumber: 1, Status: "rejected", Reason: reason },
    ]);
  });
}

test("aggregate distinguishes current feedback from an unscored control with the same claim number", async (t) => {
  const { lines, current, other } = await paired(t, "old_skill", true);
  assert.deepEqual(lines, [
    "with_skill claude assertion feedback",
    "  happy claim 1  uncheckable  Malformed or legacy feedback JSON",
    "old_skill claude assertion feedback",
    "  happy claim 1  verified  Delivered quote discloses the bank answer key",
  ]);
  assert.equal(current.Configuration, "with_skill");
  assert.equal(other.Configuration, "old_skill");
  assert.deepEqual(other.Unscored, ["happy"]);
  assert.equal(other.AssertionFeedback[0].Status, "verified");
});

async function standalone(root: string, scenarios: string[]) {
  const io = fakeIo({ cwd: root, env: {} });
  const code = await runAggregate(
    [
      "--results",
      root,
      "--providers",
      "claude",
      "--scenarios",
      scenarios.join(","),
    ],
    io,
    {},
  );
  const report = await prepare(
    retainedRunReader,
    root,
    scenarios,
    ["claude"],
    true,
    true,
  );
  return { code, out: io.stdoutText, err: io.stderrText, report };
}

for (const control of ["without_skill", "old_skill"] as const) {
  test(`a standalone ${control} grade keeps its identity in aggregate and report output`, async (t) => {
    const root = tempDir(t);
    const unscored = control === "old_skill";
    await publish(t, root, control, unscored ? "verified" : "rejected");
    // Without a manifest the report looks for the historical bank path.
    const packet = join(root, "packets/happy");
    cpSync(
      join(packet, "_eval/bank.md"),
      join(packet, "evals/skills/review.md"),
    );
    const { code, out, err, report } = await standalone(root, ["happy"]);
    assert.equal(err, "");
    assert.equal(code, unscored ? 1 : 0);
    assert.ok(out.includes(`${control} claude assertion feedback`));
    assert.equal(report.Diagnostics, null);
    assert.equal(report.Complete, !unscored);
    const section = report.Configurations![0]!;
    const json = laneJson(section.Leaf.Lanes[0]!);
    assert.doesNotMatch(out + json, privateDetails);
    assert.equal(JSON.parse(json).Configuration, control);
    assert.equal(section.Name, control);
    assert.equal(
      section.Observations![0]!.FeedbackKey,
      JSON.stringify(["happy", control, "claude", "claude-model"]),
    );
    assert.ok(
      renderMarkdown(report)
        .toString()
        .split("### Lane aggregate")[0]!
        .includes(control),
    );
    assert.ok(
      renderViewHtml(report)
        .toString()
        .includes(`Configuration: ${control}</h3>`),
    );
    const missing = await prepare(
      retainedRunReader,
      root,
      ["edge", "happy"],
      ["claude"],
      true,
      true,
    );
    assert.deepEqual(
      missing.Configurations![0]!.Observations!.map(
        (o) => JSON.parse(o.FeedbackKey)[1],
      ),
      [control, control],
    );
  });
}

const mixed = /mixed scorecard configurations/;
for (const feedback of ["current", "control", "both"]) {
  for (const scenarios of [
    ["happy", "edge"],
    ["edge", "happy"],
  ]) {
    test(`manifest-less ${scenarios.join(",")} refuses mixed configurations with feedback on ${feedback}`, async (t) => {
      const root = tempDir(t);
      await publish(
        t,
        root,
        "with_skill",
        feedback === "control" ? "none" : "uncheckable",
      );
      await publish(
        t,
        root,
        "without_skill",
        feedback === "current" ? "none" : "rejected",
        "edge",
      );
      const loaded = await loadAggregateRun(
        retainedRunReader,
        root,
        scenarios,
        ["claude"],
        true,
        true,
      );
      const leaf = loaded.run.Current;
      assert.equal(
        leaf.Validity!.claude!.happy!.feedback[0]?.status,
        feedback === "control" ? undefined : "uncheckable",
      );
      assert.equal(
        leaf.Validity!.claude!.edge!.feedback[0]?.status,
        feedback === "current" ? undefined : "rejected",
      );
      assert.match(loaded.error?.message ?? "", mixed);
      assert.deepEqual(leaf.Lanes, []);
      const { code, out, err, report } = await standalone(root, scenarios);
      assert.equal(code, 1);
      assert.equal(out, "");
      assert.match(err, mixed);
      assert.doesNotMatch(err, privateDetails);
      assert.equal(report.Complete, false);
      assert.match(report.Diagnostics![0]!, mixed);
      assert.equal(report.Configurations, null);
    });
  }
}

test("one section cannot combine different provider configurations even without claims", async (t) => {
  const root = tempDir(t);
  mkdirSync(join(root, "happy"));
  for (const provider of ["claude", "codex"])
    await writeScorecardFile(
      join(root, "happy", provider + ".scorecard.json"),
      testScorecard({
        provider,
        configuration: provider === "claude" ? "old_skill" : "",
      }),
    );
  const loaded = await loadAggregateRun(
    retainedRunReader,
    root,
    ["happy"],
    ["claude", "codex"],
    true,
    true,
  );
  assert.match(loaded.error?.message ?? "", mixed);
  assert.deepEqual(loaded.run.Current.Lanes, []);
});

test("direct aggregation refuses mixed cards and treats an omitted configuration as with_skill", () => {
  const card = testScorecard();
  const control = testScorecard({
    scenario: "edge",
    configuration: "old_skill",
  });
  for (const cards of [
    [card, control],
    [control, card],
  ])
    assert.throws(() => aggregateLane("codex", cards, AssetKind.Skill), mixed);
  const lane = aggregateLane(
    "codex",
    [card, { ...control, configuration: "with_skill" }],
    AssetKind.Skill,
  );
  assert.equal(lane.N, 2);
  assert.equal(JSON.parse(laneJson(lane)).Configuration, undefined);
});
