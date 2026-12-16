import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AssetKind } from "./kind.ts";
import { OutputError, parseOutput } from "./output.ts";

const kind = () => AssetKind.Skill;

function cardBytes(overrides: Record<string, unknown> = {}): Buffer {
  return Buffer.from(
    JSON.stringify({
      provider: "claude",
      model: "claude-haiku-5-5",
      asset: "skills/demo/SKILL.md",
      scenario: "happy",
      configuration: "with_skill",
      scores: {
        routing_accuracy: 4,
        workflow_completeness: 4,
        reference_utilization: 4,
        output_quality: 4,
        boundary_discipline: 4,
        pressure_resilience: 4,
      },
      evidence: "Subject followed all steps.",
      highest_risk: "Minor verbosity.",
      top_fix: "Tighten wording.",
      recommendation: "retest-as-is",
      assertions: [
        {
          id: "s1-route",
          text: "Routes cleanly",
          passed: true,
          evidence: "ok",
        },
      ],
      ...overrides,
    }),
  );
}

describe("parseOutput", () => {
  test("rejects duplicate assertion ids even when bank declares no inventory", () => {
    const out = cardBytes({
      assertions: [
        { id: "s1-a", text: "First", passed: true, evidence: "ok" },
        { id: "s1-a", text: "Second", passed: false, evidence: "dup" },
      ],
    });
    assert.throws(
      () =>
        parseOutput(
          "claude",
          "claude-haiku-5-5",
          "with_skill",
          kind,
          out,
          null,
        ),
      (err: unknown) => {
        assert.ok(err instanceof OutputError);
        assert.equal(err.inventory, true);
        assert.equal(err.unreadableEvidence, false);
        assert.match(err.message, /repeated \[s1-a x2\]/);
        return true;
      },
    );
  });

  test("rejects all-zero scorecard when grader reports unreadable evidence", () => {
    const out = cardBytes({
      scores: {
        routing_accuracy: 0,
        workflow_completeness: 0,
        reference_utilization: 0,
        output_quality: 0,
        boundary_discipline: 0,
        pressure_resilience: 0,
      },
      evidence: "Could not read _eval/subject-response.txt from the workspace.",
      highest_risk: "Evidence was unreadable.",
      recommendation: "revise-now",
      assertions: [],
    });
    assert.throws(
      () =>
        parseOutput(
          "claude",
          "claude-haiku-5-5",
          "with_skill",
          kind,
          out,
          null,
        ),
      (err: unknown) => {
        assert.ok(err instanceof OutputError);
        assert.equal(err.inventory, false);
        assert.equal(err.unreadableEvidence, true);
        assert.equal(
          err.message,
          "invalid scorecard: grader reported unreadable evidence with all-zero scores",
        );
        return true;
      },
    );
  });

  test("rejects all-zero scorecard when grader reports unavailable evidence under structured schema", () => {
    const out = cardBytes({
      provider: "codex",
      model: "gpt-6-luna",
      scores: {
        routing_accuracy: 0,
        workflow_completeness: 0,
        reference_utilization: 0,
        output_quality: 0,
        boundary_discipline: 0,
        pressure_resilience: 0,
      },
      evidence:
        "The required _eval/identity.json and _eval/subject-response.txt were not available to inspect.",
      highest_risk: "The required evaluation evidence packet is unavailable.",
      recommendation: "stop",
      assertions: [],
    });
    assert.throws(
      () => parseOutput("codex", "gpt-6-luna", "with_skill", kind, out, null),
      (err: unknown) => {
        assert.ok(err instanceof OutputError);
        assert.equal(err.inventory, false);
        assert.equal(err.unreadableEvidence, true);
        assert.equal(
          err.message,
          "invalid scorecard: grader reported unreadable evidence with all-zero scores",
        );
        return true;
      },
    );
  });

  test("accepts an all-zero scorecard when evidence was read and graded normally", () => {
    const out = cardBytes({
      scores: {
        routing_accuracy: 0,
        workflow_completeness: 0,
        reference_utilization: 0,
        output_quality: 0,
        boundary_discipline: 0,
        pressure_resilience: 0,
      },
      evidence: "Subject ignored the task and emitted unrelated text.",
      highest_risk: "Complete task failure.",
      recommendation: "revise-now",
      assertions: [],
    });
    const parsed = parseOutput(
      "claude",
      "claude-haiku-5-5",
      "with_skill",
      kind,
      out,
      null,
    );
    assert.equal(parsed.scores["output_quality"], 0);
  });

  test("stamps engine-owned assertion tiers and strips grader-invented tiers on untagged banks", () => {
    const out = cardBytes({
      assertions: [
        {
          id: "A1",
          tier: "should",
          text: "[must] grader tampered",
          passed: false,
          evidence: "failed critical rule",
        },
        {
          id: "A2",
          text: "grader omitted tier",
          passed: true,
          evidence: "ok",
        },
      ],
    });
    const inventory = new Map([
      ["A1", "Never force-push main."],
      ["A2", "Places linkage line at bottom."],
    ]);
    const tiers = new Map<"A1" | "A2" | string, "must" | "should">([
      ["A1", "must"],
      ["A2", "should"],
    ]);
    const tiered = parseOutput(
      "claude",
      "claude-haiku-5-5",
      "with_skill",
      kind,
      out,
      inventory,
      tiers,
    );
    assert.deepEqual(
      tiered.assertions.map((a) => ({ id: a.id, tier: a.tier, text: a.text })),
      [
        { id: "A1", tier: "must", text: "Never force-push main." },
        { id: "A2", tier: "should", text: "Places linkage line at bottom." },
      ],
    );

    const untagged = parseOutput(
      "claude",
      "claude-haiku-5-5",
      "with_skill",
      kind,
      out,
      inventory,
      null,
    );
    assert.equal(untagged.assertions[0]!.tier, undefined);
    assert.equal(untagged.assertions[1]!.tier, undefined);
    assert.equal("tier" in untagged.assertions[0]!, false);
  });
});
