import assert from "node:assert/strict";
import { test } from "node:test";
import { retainedRunReader } from "../cli/retained-reader.ts";
import { AssetKind } from "../results/kind.ts";
import { Criteria } from "../results/scorecard.ts";
import { committedTree, served } from "../runs/testing.ts";
import { attachPrevious } from "./previous.ts";
import { prepare } from "./prepare.ts";
import type { Data, Observation } from "./types.ts";

/** A fresh preparation of the committed paired run, served from memory. */
const prepared = (tree = committedTree("pinned-manifest")) =>
  prepare(
    retainedRunReader,
    "committed",
    null,
    null,
    false,
    false,
    served(tree),
  );

const pair = async () => ({
  current: await prepared(),
  previous: await prepared(),
});

const attach = (current: Data, previous: Data) =>
  attachPrevious(retainedRunReader, current, previous);

const observations = (d: Data, configuration = "with_skill") =>
  d.Configurations!.find((c) => c.Name === configuration)!.Observations!;
const observation = (
  d: Data,
  scenario: string,
  configuration = "with_skill",
): Observation =>
  observations(d, configuration).find((o) => o.Scenario === scenario)!;

type IdentityField =
  "skill" | "shared" | "harness" | "bank" | "rubric" | "scenario" | "fixture";

/** Rewrites one identity digest of a captured packet in a manifest. */
function setIdentity(
  d: Data,
  configuration: string,
  scenario: string,
  field: IdentityField,
  value: string,
) {
  const packets = d.Run.Manifest!.configurations!.find(
    (c) => c.name === configuration,
  )!.packets!;
  const packet = JSON.parse(Buffer.from(packets.get(scenario)!).toString());
  packet.identity[field] = value;
  packets.set(scenario, Buffer.from(JSON.stringify(packet)));
}

const statuses = (d: Data, configuration = "with_skill") =>
  Object.fromEntries(
    observations(d, configuration).map((o) => [o.Scenario, o.PreviousStatus]),
  );

async function rubricReport(contract: "legacy" | "supported" | "gap") {
  const tree = committedTree("pinned-manifest");
  if (contract === "legacy") return prepared(tree);
  for (const [path, data] of Object.entries(tree)) {
    if (!path.endsWith(".scorecard.json")) continue;
    const card = JSON.parse(data.toString());
    const gap = contract === "gap" && path === "happy/codex.scorecard.json";
    card.rubric_check = {
      version: 1,
      chunk_count: 1,
      chunks: [
        {
          unit: "chunk-01",
          reads: "observed",
          supported: Criteria.slice(gap ? 1 : 0),
          gaps: gap
            ? [{ criterion: "routing_accuracy", code: "invalid_reason" }]
            : [],
        },
      ],
    };
    tree[path] = Buffer.from(JSON.stringify(card));
  }
  return prepared(tree);
}

for (const [now, before, expected] of [
  ["supported", "supported", "compatible"],
  ["gap", "supported", "incompatible: rubric evidence incomplete"],
  ["supported", "gap", "incompatible: rubric evidence incomplete"],
  ["supported", "legacy", "incompatible: rubric evidence contract differs"],
  ["legacy", "supported", "incompatible: rubric evidence contract differs"],
] as const)
  test(`previous rubric comparison of ${now} against ${before} is ${expected}`, async () => {
    const current = await rubricReport(now);
    const previous = await rubricReport(before);
    assert.equal(current.Complete, now !== "gap");
    assert.equal(previous.Complete, before !== "gap");
    const prior = observation(previous, "happy").Card!;
    prior.scores.routing_accuracy = 3;
    attach(current, previous);
    const measured = observation(current, "happy");
    assert.deepEqual(
      {
        status: measured.PreviousStatus,
        complete: current.Complete,
        delta: measured.PreviousCriteria?.[0]?.Delta,
      },
      {
        status: expected,
        complete: expected === "compatible",
        delta: expected === "compatible" ? 2 : undefined,
      },
    );
    if (expected !== "compatible") {
      assert.equal(measured.PreviousCriteria, null);
      if (now === "gap" || before === "gap")
        assert.equal(observation(current, "edge").PreviousStatus, "compatible");
    }
  });

test("a previous card omitting grading is rejected in memory and at parse time while valid siblings remain compatible", async () => {
  const { current, previous } = await pair();
  const prior = observation(previous, "happy").Card!;
  prior.grading = undefined;
  assert.throws(
    () => attach(current, previous),
    /grading.*separate-provider-v1/,
  );

  const tree = committedTree("pinned-manifest");
  const missing = JSON.parse(tree["happy/codex.scorecard.json"]!.toString());
  delete missing.grading;
  tree["happy/codex.scorecard.json"] = Buffer.from(JSON.stringify(missing));
  const diskCurrent = await prepared();
  const diskPrevious = await prepared(tree);
  assert.equal(diskPrevious.Complete, false);
  const prevLane = diskPrevious.Configurations![0]!.Leaf.Lanes[0]!;
  assert.ok(
    prevLane.Diagnostics?.some((d) =>
      /happy[\\/]codex\.scorecard\.json.*grading.*separate-provider-v1/.test(d),
    ),
    JSON.stringify(prevLane.Diagnostics),
  );
  attach(diskCurrent, diskPrevious);
  assert.equal(diskCurrent.Complete, false);
  const compared = observation(diskCurrent, "happy");
  assert.equal(compared.PreviousCard, null);
  assert.equal(compared.PreviousCriteria, null);
  assert.equal(
    compared.PreviousStatus,
    "unavailable: previous observation absent or invalid",
  );
  assert.equal(observation(diskCurrent, "edge").PreviousStatus, "compatible");
});

// oracle: TestAttachPreviousRequiresTheSameSkill (the same skill is compatible)
test("identical runs make every observation compatible with a zero delta in rubric order", async () => {
  const { current, previous } = await pair();
  attach(current, previous);
  assert.equal(current.Previous, previous);
  assert.equal(current.Complete, true);
  assert.equal(current.Diagnostics, null);
  for (const config of current.Configurations!)
    for (const o of config.Observations!) {
      assert.equal(o.PreviousStatus, "compatible");
      assert.equal(
        o.PreviousCard,
        previous
          .Configurations!.find((c) => c.Name === config.Name)!
          .Observations!.find((p) => p.Scenario === o.Scenario)!.Card,
      );
      assert.deepEqual(
        o.PreviousCriteria!.map((c) => c.Name),
        [...Criteria],
      );
      for (const row of o.PreviousCriteria!) {
        assert.equal(row.Delta, 0);
        assert.equal(row.Highlight, false);
        assert.equal(row.Current, row.Previous);
      }
    }
});

for (const [lowered, delta, highlight] of [
  [2, 2, true],
  [1, 1, true],
  [0, 0, false],
  [-1, -1, true],
] as const)
  // oracle: TestAttachPreviousCompatibilityAndSignedDeltas (signed deltas and highlight)
  test(`a score ${lowered} lower in the previous run has delta ${delta} and highlight ${highlight}`, async () => {
    const { current, previous } = await pair();
    const old = observation(previous, "happy").Card!;
    old.scores = { ...old.scores, routing_accuracy: 5 - lowered };
    attach(current, previous);
    const rows = observation(current, "happy").PreviousCriteria!;
    const row = rows.find((r) => r.Name === "routing_accuracy")!;
    assert.deepEqual(row, {
      Name: "routing_accuracy",
      Current: 5,
      Previous: 5 - lowered,
      Delta: delta,
      Highlight: highlight,
    });
    assert.equal(rows.filter((r) => r.Highlight).length, highlight ? 1 : 0);
  });

test("negative: a criterion missing from the previous card counts as zero", async () => {
  const { current, previous } = await pair();
  const old = observation(previous, "happy").Card!;
  const { routing_accuracy: _dropped, ...rest } = old.scores;
  old.scores = rest;
  attach(current, previous);
  const row = observation(current, "happy").PreviousCriteria!.find(
    (r) => r.Name === "routing_accuracy",
  )!;
  assert.equal(row.Previous, 0);
  assert.equal(row.Delta, 5);
  assert.equal(row.Highlight, true);
});

// oracle: TestAttachPreviousCompatibilityAndSignedDeltas (requested model differs)
test("negative: a previous run with another requested model is incompatible for that observation only", async () => {
  const { current, previous } = await pair();
  observation(previous, "happy").RequestedModel = "other-model";
  attach(current, previous);
  assert.deepEqual(statuses(current), {
    happy: "incompatible: requested model differs",
    edge: "compatible",
  });
  assert.equal(observation(current, "happy").PreviousCard, null);
  assert.equal(current.Complete, false);
});

test("negative: the search continues after a model mismatch so a later matching observation is compatible", async () => {
  const { current, previous } = await pair();
  const first = observation(previous, "happy");
  const mismatched = { ...first, RequestedModel: "other-model" };
  const config = previous.Configurations!.find((c) => c.Name === "with_skill")!;
  config.Observations!.unshift(mismatched);
  attach(current, previous);
  assert.equal(observation(current, "happy").PreviousStatus, "compatible");
  assert.equal(observation(current, "happy").PreviousCard, first.Card);
  assert.equal(current.Complete, true);
});

test("a mismatch after a match overwrites the status but keeps the previous card, as Go does", async () => {
  const { current, previous } = await pair();
  const first = observation(previous, "happy");
  const config = previous.Configurations!.find((c) => c.Name === "with_skill")!;
  config.Observations!.push({ ...first, RequestedModel: "other-model" });
  attach(current, previous);
  const o = observation(current, "happy");
  assert.equal(o.PreviousStatus, "incompatible: requested model differs");
  assert.equal(o.PreviousCard, first.Card);
  assert.equal(o.PreviousCriteria!.length, Criteria.length);
});

test("every matching previous observation appends its criteria rows", async () => {
  const { current, previous } = await pair();
  const first = observation(previous, "happy");
  previous
    .Configurations!.find((c) => c.Name === "with_skill")!
    .Observations!.push({
      ...first,
    });
  attach(current, previous);
  assert.equal(
    observation(current, "happy").PreviousCriteria!.length,
    2 * Criteria.length,
  );
});

// oracle: TestAttachPreviousCompatibilityAndSignedDeltas (packet identity differs)
test("negative: a changed bank in one scenario makes that scenario's packet identity differ only", async () => {
  const { current, previous } = await pair();
  setIdentity(previous, "with_skill", "happy", "bank", "sha256:changed");
  attach(current, previous);
  assert.deepEqual(statuses(current), {
    happy: "incompatible: evaluation packet identity differs",
    edge: "compatible",
  });
  assert.deepEqual(statuses(current, "without_skill"), {
    happy: "compatible",
    edge: "compatible",
  });
  assert.equal(current.Complete, false);
});

for (const field of [
  "shared",
  "harness",
  "bank",
  "rubric",
  "scenario",
  "fixture",
] as const)
  test(`negative: a different ${field} digest makes the pair incompatible`, async () => {
    const { current, previous } = await pair();
    setIdentity(previous, "with_skill", "edge", field, "sha256:changed");
    attach(current, previous);
    assert.equal(
      observation(current, "edge").PreviousStatus,
      "incompatible: evaluation packet identity differs",
    );
    assert.equal(observation(current, "edge").PreviousCard, null);
  });

test("negative: a different skill digest does not make the pair incompatible", async () => {
  const { current, previous } = await pair();
  for (const scenario of ["happy", "edge"])
    setIdentity(previous, "with_skill", scenario, "skill", "sha256:old-skill");
  attach(current, previous);
  assert.deepEqual(statuses(current), {
    happy: "compatible",
    edge: "compatible",
  });
  assert.equal(current.Complete, true);
});

test("negative: a manifest-less run on either side has no validated identity to compare", async () => {
  const legacyCurrent = await prepared();
  legacyCurrent.Run.Manifest = null;
  const fine = await prepared();
  attach(legacyCurrent, fine);
  for (const o of observations(legacyCurrent))
    assert.equal(
      o.PreviousStatus,
      "incompatible: validated manifest identity unavailable",
    );
  assert.equal(legacyCurrent.Complete, false);
  const current = await prepared();
  const legacyPrevious = await prepared();
  legacyPrevious.Run.Manifest = null;
  attach(current, legacyPrevious);
  for (const o of observations(current))
    assert.equal(
      o.PreviousStatus,
      "incompatible: validated manifest identity unavailable",
    );
  assert.equal(current.Complete, false);
});

// oracle: TestAttachPreviousRequiresTheSameSkill (another asset)
test("negative: a different manifest asset is incompatible", async () => {
  const { current, previous } = await pair();
  previous.Run.Manifest!.asset = "other";
  attach(current, previous);
  assert.deepEqual(statuses(current), {
    happy: "incompatible: asset differs",
    edge: "incompatible: asset differs",
  });
  assert.equal(current.Complete, false);
});

test("negative: an invalid packet identity on the previous side adds its error to the current diagnostics", async () => {
  const { current, previous } = await pair();
  previous.Run.Manifest!.configurations![0]!.packets!.set(
    "happy",
    Buffer.from('{"identity":'),
  );
  attach(current, previous);
  assert.equal(
    observation(current, "happy").PreviousStatus,
    "incompatible: invalid evaluation packet identity",
  );
  assert.equal(observation(current, "edge").PreviousStatus, "compatible");
  assert.equal(current.Complete, false);
  assert.equal(current.Diagnostics!.length, 1);
  assert.doesNotMatch(current.Diagnostics![0]!, /\n/);
});

test("invalid identities on both sides are joined with a newline in one diagnostic", async () => {
  const { current, previous } = await pair();
  current.Run.Manifest!.configurations![0]!.packets!.set(
    "happy",
    Buffer.from('{"identity":'),
  );
  previous.Run.Manifest!.configurations![0]!.packets!.set(
    "happy",
    Buffer.from("{"),
  );
  attach(current, previous);
  assert.equal(current.Diagnostics!.length, 1);
  const lines = current.Diagnostics![0]!.split("\n");
  assert.equal(lines.length, 2);
  assert.notEqual(lines[0], "");
  assert.notEqual(lines[1], "");
});

test("a configuration the manifest does not name has the zero identity and no error", async () => {
  const { current, previous } = await pair();
  current.Run.Manifest!.configurations =
    current.Run.Manifest!.configurations!.filter(
      (c) => c.name !== "without_skill",
    );
  previous.Run.Manifest!.configurations =
    previous.Run.Manifest!.configurations!.filter(
      (c) => c.name !== "without_skill",
    );
  attach(current, previous);
  assert.deepEqual(statuses(current, "without_skill"), {
    happy: "compatible",
    edge: "compatible",
  });
  assert.equal(current.Diagnostics, null);
  const other = await pair();
  other.previous.Run.Manifest!.configurations =
    other.previous.Run.Manifest!.configurations!.filter(
      (c) => c.name !== "without_skill",
    );
  attach(other.current, other.previous);
  assert.deepEqual(statuses(other.current, "without_skill"), {
    happy: "incompatible: evaluation packet identity differs",
    edge: "incompatible: evaluation packet identity differs",
  });
});

test("negative: a previous observation with no card leaves the status unavailable and the report incomplete", async () => {
  const { current, previous } = await pair();
  observation(previous, "happy").Card = null;
  attach(current, previous);
  assert.deepEqual(statuses(current), {
    happy: "unavailable: previous observation absent or invalid",
    edge: "compatible",
  });
  assert.equal(current.Complete, false);
});

test("a current observation with no card is never compared", async () => {
  const { current, previous } = await pair();
  observation(current, "happy").Card = null;
  attach(current, previous);
  assert.equal(
    observation(current, "happy").PreviousStatus,
    "unavailable: previous observation absent or invalid",
  );
  assert.equal(current.Complete, false);
});

// oracle: TestAttachPreviousExcludesRejectedObservationsFromDeltas
test("negative: an excluded card on either side is not compared", async () => {
  const { current, previous } = await pair();
  observation(previous, "happy").Excluded = true;
  observation(current, "edge").Excluded = true;
  attach(current, previous);
  assert.deepEqual(statuses(current), {
    happy: "unavailable: previous observation absent or invalid",
    edge: "unavailable: previous observation absent or invalid",
  });
  assert.equal(observation(current, "happy").PreviousCard, null);
  assert.equal(current.Complete, false);
});

test("negative: a previous run with no matching observation is unavailable", async () => {
  const { current, previous } = await pair();
  previous.Configurations!.find((c) => c.Name === "with_skill")!.Observations =
    previous
      .Configurations!.find((c) => c.Name === "with_skill")!
      .Observations!.filter((o) => o.Scenario !== "edge");
  attach(current, previous);
  assert.deepEqual(statuses(current), {
    happy: "compatible",
    edge: "unavailable: previous observation absent or invalid",
  });
  const missing = await pair();
  missing.previous.Configurations = [];
  attach(missing.current, missing.previous);
  assert.deepEqual(statuses(missing.current), {
    happy: "unavailable: previous observation absent or invalid",
    edge: "unavailable: previous observation absent or invalid",
  });
});

test("negative: an incomplete previous run makes the current report incomplete", async () => {
  const { current, previous } = await pair();
  previous.Complete = false;
  attach(current, previous);
  // Every observation is compatible, so only the previous run's own
  // completeness can have cleared this.
  assert.deepEqual(statuses(current), {
    happy: "compatible",
    edge: "compatible",
  });
  assert.equal(current.Complete, false);
});

test("a previous run with a lowered score keeps the report complete", async () => {
  const { current, previous } = await pair();
  observation(previous, "happy").Card!.scores = {
    ...observation(previous, "happy").Card!.scores,
    output_quality: 3,
  };
  attach(current, previous);
  assert.equal(current.Complete, true);
});

test("the rubric of the current card's asset names the compared criteria", async () => {
  const { current, previous } = await pair();
  const kinds: string[] = [];
  attachPrevious(
    {
      kindForAsset: (asset) => {
        kinds.push(asset);
        return AssetKind.Skill;
      },
    },
    current,
    previous,
  );
  assert.ok(kinds.length > 0);
  assert.ok(kinds.every((asset) => asset === "skills/x/SKILL.md"));
});

test("negative: an observation of another provider is never matched", async () => {
  const { current, previous } = await pair();
  const first = observation(previous, "happy");
  previous
    .Configurations!.find((c) => c.Name === "with_skill")!
    .Observations!.push({
      ...first,
      Provider: "claude",
      RequestedModel: "other-model",
    });
  attach(current, previous);
  assert.deepEqual(statuses(current), {
    happy: "compatible",
    edge: "compatible",
  });
});

test("negative: an invalid packet identity makes the current report incomplete by itself", async () => {
  const { current, previous } = await pair();
  // A card kept from an earlier comparison leaves the final completeness check
  // satisfied, so only the identity refusal can clear it.
  for (const o of observations(current))
    o.PreviousCard = observation(previous, o.Scenario).Card;
  previous.Run.Manifest!.configurations![0]!.packets!.set(
    "happy",
    Buffer.from('{"identity":'),
  );
  attach(current, previous);
  assert.equal(current.Complete, false);
  assert.equal(current.Diagnostics!.length, 1);
});

/** Adds a `claude` copy of each `with_skill` observation: two providers. */
const withClaude = (d: Data) => {
  const list = observations(d);
  for (const o of list.slice()) list.push({ ...o, Provider: "claude" });
};

const scenarioStatuses = (d: Data, scenario: string) =>
  observations(d)
    .filter((o) => o.Scenario === scenario)
    .map((o) => [o.Provider, o.PreviousStatus]);

test("two providers on one invalid previous packet each get the diagnostic", async () => {
  const { current, previous } = await pair();
  withClaude(current);
  withClaude(previous);
  assert.equal(previous.Run.Manifest!.configurations![0]!.name, "with_skill");
  previous.Run.Manifest!.configurations![0]!.packets!.set(
    "happy",
    Buffer.from('{"identity":'),
  );
  attach(current, previous);
  assert.deepEqual(scenarioStatuses(current, "happy"), [
    ["codex", "incompatible: invalid evaluation packet identity"],
    ["claude", "incompatible: invalid evaluation packet identity"],
  ]);
  assert.deepEqual(scenarioStatuses(current, "edge"), [
    ["codex", "compatible"],
    ["claude", "compatible"],
  ]);
  assert.equal(current.Complete, false);
  assert.equal(current.Diagnostics!.length, 2);
  assert.equal(current.Diagnostics![0], current.Diagnostics![1]);
});

test("two providers on unchanged packets are each compatible", async () => {
  const { current, previous } = await pair();
  withClaude(current);
  withClaude(previous);
  attach(current, previous);
  assert.deepEqual(
    observations(current).map((o) => [o.Provider, o.PreviousStatus]),
    [
      ["codex", "compatible"],
      ["codex", "compatible"],
      ["claude", "compatible"],
      ["claude", "compatible"],
    ],
  );
  assert.equal(current.Diagnostics, null);
});

test("separate-provider-v1 observations with differing grader models are marked incompatible", async () => {
  const { current, previous } = await pair();
  for (const o of observations(current)) {
    o.GraderModel = "gpt-6.1-terra";
    if (o.Card) {
      o.Card.graderModel = "gpt-6.1-terra";
      o.Card.grading = {
        method: "separate-provider-v1",
        subject: { provider: o.Provider, requested_model: o.RequestedModel },
        grader: { provider: o.Provider, requested_model: "gpt-6.1-terra" },
      };
    }
  }
  for (const o of observations(previous)) {
    o.GraderModel = "gpt-6-luna";
    if (o.Card) {
      o.Card.grading = {
        method: "separate-provider-v1",
        subject: { provider: o.Provider, requested_model: o.RequestedModel },
        grader: { provider: o.Provider, requested_model: "gpt-6-luna" },
      };
    }
  }
  attach(current, previous);
  assert.deepEqual(statuses(current), {
    happy: "incompatible: grader model differs",
    edge: "incompatible: grader model differs",
  });
  assert.equal(current.Complete, false);
});

test("separate-provider-v1 observations with matching separate grader models stay compatible", async () => {
  const { current, previous } = await pair();
  for (const side of [current, previous]) {
    for (const o of observations(side)) {
      o.GraderModel = "gpt-6.1-terra";
      if (o.Card) {
        o.Card.graderModel = "gpt-6.1-terra";
        o.Card.grading = {
          method: "separate-provider-v1",
          subject: { provider: o.Provider, requested_model: o.RequestedModel },
          grader: { provider: o.Provider, requested_model: "gpt-6.1-terra" },
        };
      }
    }
  }
  attach(current, previous);
  assert.deepEqual(statuses(current), {
    happy: "compatible",
    edge: "compatible",
  });
  assert.equal(current.Complete, true);
});

test("separate-provider-v1 observations with matching explicit subject and grader effort stay compatible", async () => {
  const { current, previous } = await pair();
  for (const side of [current, previous]) {
    for (const o of observations(side)) {
      if (o.Card) {
        o.Card.grading = {
          method: "separate-provider-v1",
          subject: {
            provider: o.Provider,
            requested_model: o.RequestedModel,
            effort: "medium",
          },
          grader: {
            provider: o.Provider,
            requested_model: "gpt-6.1-terra",
            effort: "high",
          },
        };
      }
    }
  }
  attach(current, previous);
  assert.deepEqual(statuses(current), {
    happy: "compatible",
    edge: "compatible",
  });
  assert.equal(current.Complete, true);
  assert.ok(
    observations(current).every((o) => (o.PreviousCriteria?.length ?? 0) > 0),
  );
});

test("negative: separate-provider-v1 observations with mismatched subject effort are marked incompatible without deltas", async () => {
  const { current, previous } = await pair();
  for (const o of observations(previous)) {
    if (o.Card) {
      o.Card.grading = {
        method: "separate-provider-v1",
        subject: {
          provider: o.Provider,
          requested_model: o.RequestedModel,
          effort: "medium",
        },
        grader: {
          provider: o.Provider,
          requested_model: "gpt-6.1-terra",
          effort: "high",
        },
      };
    }
  }
  for (const o of observations(current)) {
    if (o.Card) {
      o.Card.grading = {
        method: "separate-provider-v1",
        subject: {
          provider: o.Provider,
          requested_model: o.RequestedModel,
          effort: "high",
        },
        grader: {
          provider: o.Provider,
          requested_model: "gpt-6.1-terra",
          effort: "high",
        },
      };
    }
  }
  attach(current, previous);
  const want =
    "incompatible: codex subject effort differs (baseline medium, candidate high)";
  assert.deepEqual(statuses(current), { happy: want, edge: want });
  assert.equal(current.Complete, false);
  for (const o of observations(current)) {
    assert.ok(o.PreviousCard !== null);
    assert.equal(o.PreviousCriteria, null);
  }
});

test("negative: separate-provider-v1 observations with mismatched grader effort are marked incompatible without deltas", async () => {
  const { current, previous } = await pair();
  for (const o of observations(previous)) {
    if (o.Card) {
      o.Card.grading = {
        method: "separate-provider-v1",
        subject: {
          provider: o.Provider,
          requested_model: o.RequestedModel,
          effort: "medium",
        },
        grader: {
          provider: o.Provider,
          requested_model: "gpt-6.1-terra",
          effort: "low",
        },
      };
    }
  }
  for (const o of observations(current)) {
    if (o.Card) {
      o.Card.grading = {
        method: "separate-provider-v1",
        subject: {
          provider: o.Provider,
          requested_model: o.RequestedModel,
          effort: "medium",
        },
        grader: {
          provider: o.Provider,
          requested_model: "gpt-6.1-terra",
          effort: "high",
        },
      };
    }
  }
  attach(current, previous);
  const want =
    "incompatible: codex grader effort differs (baseline low, candidate high)";
  assert.deepEqual(statuses(current), { happy: want, edge: want });
  assert.equal(current.Complete, false);
  for (const o of observations(current)) {
    assert.ok(o.PreviousCard !== null);
    assert.equal(o.PreviousCriteria, null);
  }
});

test("negative: legacy unspecified-effort previous run vs explicit high-effort candidate is marked incompatible", async () => {
  const { current, previous } = await pair();
  for (const o of observations(previous)) {
    if (o.Card) {
      o.Card.grading = {
        method: "separate-provider-v1",
        subject: { provider: o.Provider, requested_model: o.RequestedModel },
        grader: { provider: o.Provider, requested_model: "gpt-6.1-terra" },
      };
    }
  }
  for (const o of observations(current)) {
    if (o.Card) {
      o.Card.grading = {
        method: "separate-provider-v1",
        subject: {
          provider: o.Provider,
          requested_model: o.RequestedModel,
          effort: "high",
        },
        grader: {
          provider: o.Provider,
          requested_model: "gpt-6.1-terra",
          effort: "high",
        },
      };
    }
  }
  attach(current, previous);
  const want =
    "incompatible: codex subject effort differs (baseline unspecified/default, candidate high); codex grader effort differs (baseline unspecified/default, candidate high)";
  assert.deepEqual(statuses(current), { happy: want, edge: want });
  assert.equal(current.Complete, false);
  for (const o of observations(current)) {
    assert.ok(o.PreviousCard !== null);
    assert.equal(o.PreviousCriteria, null);
  }
});

test("negative: multi-provider previous comparison isolates effort mismatch to the mismatched provider lane", async () => {
  const { current, previous } = await pair();
  withClaude(current);
  withClaude(previous);
  for (const o of observations(previous)) {
    o.Card = {
      ...o.Card!,
      provider: o.Provider,
      grading: {
        method: "separate-provider-v1",
        subject: {
          provider: o.Provider,
          requested_model: o.RequestedModel,
          ...(o.Provider === "claude" ? { effort: "medium" } : {}),
        },
        grader: {
          provider: o.Provider,
          requested_model: o.RequestedModel,
          ...(o.Provider === "claude" ? { effort: "medium" } : {}),
        },
      },
    };
  }
  for (const o of observations(current)) {
    o.Card = {
      ...o.Card!,
      provider: o.Provider,
      grading: {
        method: "separate-provider-v1",
        subject: {
          provider: o.Provider,
          requested_model: o.RequestedModel,
          ...(o.Provider === "claude" ? { effort: "medium" } : {}),
        },
        grader: {
          provider: o.Provider,
          requested_model: o.RequestedModel,
          effort: o.Provider === "claude" ? "medium" : "high",
        },
      },
    };
  }
  attach(current, previous);
  assert.deepEqual(scenarioStatuses(current, "happy"), [
    [
      "codex",
      "incompatible: codex grader effort differs (baseline unspecified/default, candidate high)",
    ],
    ["claude", "compatible"],
  ]);
  assert.equal(current.Complete, false);
});

test("cross-provider changes invalidate deltas even when grader model names match", async () => {
  const { current, previous } = await pair();
  for (const side of [current, previous])
    for (const o of observations(side))
      if (o.Card)
        o.Card.grading = {
          method: "separate-provider-v1",
          subject: { provider: o.Provider, requested_model: o.RequestedModel },
          grader: {
            provider: side === current ? "agy" : "copilot",
            requested_model: "shared",
          },
        };
  attach(current, previous);
  assert.equal(current.Complete, false);
  assert.equal(
    statuses(current).happy,
    "incompatible: grader provider differs",
  );
});

test("Map-indexed attachPrevious preserves multi-configuration, multi-provider, and duplicate previous ordering", async () => {
  const { current, previous } = await pair();
  for (const side of [current, previous]) {
    for (const cfg of side.Configurations!) {
      for (const o of cfg.Observations!.slice()) {
        cfg.Observations!.push({ ...o, Provider: "claude" });
      }
    }
  }
  // Add a duplicate previous entry for without_skill/edge/claude with a different score to ensure
  // all matching observations are visited in original order.
  const withoutPrev = previous.Configurations!.find(
    (c) => c.Name === "without_skill",
  )!;
  const claudeEdge = withoutPrev.Observations!.find(
    (o) => o.Scenario === "edge" && o.Provider === "claude",
  )!;
  withoutPrev.Observations!.push({
    ...claudeEdge,
    Card: {
      ...claudeEdge.Card!,
      scores: { ...claudeEdge.Card!.scores, routing_accuracy: 1 },
    },
  });

  attach(current, previous);
  assert.equal(current.Complete, true);
  const currentWithout = current.Configurations!.find(
    (c) => c.Name === "without_skill",
  )!;
  const target = currentWithout.Observations!.find(
    (o) => o.Scenario === "edge" && o.Provider === "claude",
  )!;
  assert.equal(target.PreviousStatus, "compatible");
  assert.equal(target.PreviousCriteria!.length, 2 * Criteria.length);
  const deltas = target
    .PreviousCriteria!.filter((row) => row.Name === "routing_accuracy")
    .map((row) => row.Delta);
  assert.deepEqual(deltas, [0, target.Card!.scores.routing_accuracy! - 1]);
});
