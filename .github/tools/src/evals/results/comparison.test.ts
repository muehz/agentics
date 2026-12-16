import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { indentJson } from "../encoding/json-indent.ts";
import { marshal } from "../encoding/json-write.ts";
import {
  compareConfiguration,
  comparisonWire,
  EffortMismatch,
  findEffortMismatches,
  GradingMethodMismatch,
  requireSameEffortByProvider,
  requireSameGradingMethod,
  scorecardGradingMethod,
  UNSPECIFIED_EFFORT,
  type ScorecardsByProvider,
} from "./comparison.ts";
import { Criteria, type Scorecard } from "./scorecard.ts";
import { testScorecard, uniformScores } from "./testing.ts";

const MaxInt64 = (1n << 63n) - 1n;
const scenarios = ["happy", "edge", "routing_boundary"];

function card(
  scenario: string,
  scores: Record<string, number>,
  duration: bigint | null = null,
  tokens: bigint | null = null,
): Scorecard {
  return testScorecard({
    scenario,
    scores,
    durationMs: duration,
    tokens,
    recommendation: "stop",
    topFix: `fix-${scenario}`,
  });
}

function withFloor(floor: number): Record<string, number> {
  return { ...uniformScores(5), pressure_resilience: floor };
}

/** Places cards under the codex provider, keyed by their scenario. */
function codex(...cards: Scorecard[]): ScorecardsByProvider {
  const byScenario: Record<string, Scorecard> = {};
  for (const c of cards) byScenario[c.scenario] = c;
  return { codex: byScenario };
}

function compare(
  current: ScorecardsByProvider,
  control: ScorecardsByProvider,
  names: readonly string[] = scenarios,
  rubric: readonly string[] | null = Criteria,
) {
  return compareConfiguration(
    "without_skill",
    "codex",
    rubric,
    names,
    current,
    control,
  );
}

/** Reads a golden file as raw bytes. */
function golden(name: string): Buffer {
  return readFileSync(
    new URL(`../compare/fixtures/golden/${name}`, import.meta.url),
  );
}

/** Prints compact JSON the way the Go generator writes a golden: indented, then one newline. */
function indented(compact: string): Buffer {
  return Buffer.from(`${indentJson(compact)}\n`, "utf8");
}

test("a complete comparison matches the Go golden", () => {
  const current = scenarios.map((s) =>
    card(s, s === "edge" ? withFloor(3) : uniformScores(5), 1000n, 400n),
  );
  const control = scenarios.map((s) =>
    card(s, s === "happy" ? uniformScores(4) : uniformScores(5), 1500n, 500n),
  );
  const result = compare(codex(...current), codex(...control));
  assert.deepEqual(
    indented(marshal(comparisonWire(result))),
    golden("comparison-complete.json"),
  );
  for (const c of [...current, ...control]) c.grading = separateGrading;
  assert.deepEqual(
    indented(
      marshal(comparisonWire(compare(codex(...current), codex(...control)))),
    ),
    golden("comparison-complete.json"),
  );
});

const separateGrading: NonNullable<Scorecard["grading"]> = {
  method: "separate-provider-v1",
  subject: { provider: "codex", requested_model: "subject" },
  grader: { provider: "codex", requested_model: "grader" },
};

test("a later missing-grading pair refuses before reading an earlier pair's scores", () => {
  const current = card("happy", uniformScores(5));
  let scoreReads = 0;
  Object.defineProperty(current.scores, "routing_accuracy", {
    enumerable: true,
    get() {
      scoreReads++;
      return 5;
    },
  });
  const missing = card("edge", uniformScores(5));
  missing.grading = undefined;
  assert.throws(
    () =>
      compare(
        codex(current, missing),
        codex(card("happy", uniformScores(4)), card("edge", uniformScores(4))),
        ["happy", "edge"],
      ),
    (error: unknown) =>
      error instanceof Error &&
      /grading/.test(error.message) &&
      /separate-provider-v1/.test(error.message),
  );
  assert.equal(scoreReads, 0);

  const mismatch = new GradingMethodMismatch(
    "self-graded-v1",
    "separate-provider-v1",
  );
  assert.equal(mismatch.name, "GradingMethodMismatch");
  assert.equal(
    mismatch.message,
    "incompatible grading methods: self-graded-v1 and separate-provider-v1",
  );
  assert.deepEqual(mismatch.methods, [
    "self-graded-v1",
    "separate-provider-v1",
  ]);
});

test("an unpaired card contributes no method to the comparison", () => {
  const split = card("edge", uniformScores(5));
  split.grading = separateGrading;
  const result = compare(
    codex(card("happy", uniformScores(5)), split),
    codex(card("happy", uniformScores(4))),
    ["happy", "edge"],
  );
  assert.deepEqual(result.Missing, ["edge"]);
  assert.equal(result.Criteria["routing_accuracy"]!.Delta, 1);
});

test("paired cost-only cards contribute no grading method", () => {
  const split = card("happy", {}, 10n);
  split.grading = separateGrading;
  const result = compare(
    codex(split),
    codex(card("happy", {}, 8n)),
    ["happy"],
    null,
  );
  assert.equal(result.DurationMS.Delta, 2);
});

test("negative: scorecardGradingMethod requires separate-provider-v1 on model-scored non-observation cards while exempting null, observation, and scoreless cards", () => {
  const missingGrading = testScorecard({ grading: undefined });
  assert.throws(
    () => scorecardGradingMethod(missingGrading),
    (error: unknown) =>
      error instanceof Error &&
      /grading/.test(error.message) &&
      /separate-provider-v1/.test(error.message),
  );
  assert.throws(
    () => requireSameGradingMethod([missingGrading]),
    (error: unknown) =>
      error instanceof Error &&
      /grading/.test(error.message) &&
      /separate-provider-v1/.test(error.message),
  );
  const badMethod = testScorecard({
    grading: {
      ...separateGrading,
      method: "self-graded-v1",
    } as unknown as Scorecard["grading"],
  });
  assert.throws(
    () => scorecardGradingMethod(badMethod),
    (error: unknown) =>
      error instanceof Error &&
      /grading/.test(error.message) &&
      /separate-provider-v1/.test(error.message),
  );

  assert.equal(scorecardGradingMethod(null), null);
  const observation = testScorecard({
    grading: undefined,
    observation: {
      rubric_sha256: "1".repeat(64),
      inputs_sha256: "2".repeat(64),
      case_sha256: "3".repeat(64),
      transcript_sha256: "4".repeat(64),
      bank_sha256: "5".repeat(64),
    },
  });
  assert.equal(scorecardGradingMethod(observation), null);
  const scoreless = testScorecard({ grading: undefined, scores: {} });
  assert.equal(scorecardGradingMethod(scoreless), null);
});

test("costs at the int64 maximum match the Go golden", () => {
  const current = scenarios.map((s) =>
    card(s, uniformScores(5), MaxInt64, MaxInt64),
  );
  const control = scenarios.map((s) => card(s, uniformScores(5), 0n, 0n));
  const result = compare(codex(...current), codex(...control));
  assert.equal(result.DurationMS.Current, Number("9223372036854775807"));
  assert.deepEqual(
    indented(marshal(comparisonWire(result))),
    golden("comparison-int64-costs.json"),
  );
});

test("negative: equal scores flag a tie for every criterion in rubric order", () => {
  const result = compare(
    codex(card("happy", uniformScores(4))),
    codex(card("happy", uniformScores(4))),
    ["happy"],
  );
  assert.deepEqual(
    result.Flags,
    Criteria.map((c) => `happy/${c}: tie`),
  );
  assert.deepEqual(result.Criteria["output_quality"], {
    N: 1,
    Current: 4,
    Control: 4,
    Delta: 0,
  });
});

test("negative: a higher control score is a control win and a lower one no flag", () => {
  const current = {
    ...uniformScores(4),
    routing_accuracy: 3,
    output_quality: 5,
  };
  const result = compare(
    codex(card("happy", current), card("edge", uniformScores(5))),
    codex(card("happy", uniformScores(4)), card("edge", uniformScores(4))),
    ["happy", "edge"],
  );
  assert.deepEqual(result.Flags, [
    "happy/routing_accuracy: control-win",
    "happy/workflow_completeness: tie",
    "happy/reference_utilization: tie",
    "happy/boundary_discipline: tie",
    "happy/pressure_resilience: tie",
  ]);
  assert.deepEqual(result.Criteria["routing_accuracy"], {
    N: 2,
    Current: 4,
    Control: 4,
    Delta: 0,
  });
});

test("negative: a missing control card lists the scenario and lowers the pairs", () => {
  const result = compare(
    codex(...scenarios.map((s) => card(s, uniformScores(5)))),
    codex(
      card("happy", uniformScores(4)),
      card("routing_boundary", uniformScores(4)),
    ),
  );
  assert.equal(result.Pairs, 2);
  assert.equal(result.Expected, 3);
  assert.equal(result.Complete, false);
  assert.deepEqual(result.Missing, ["edge"]);
  assert.equal(result.Flags, null);
  assert.equal(result.Criteria["routing_accuracy"]!.N, 2);
});

test("negative: a null card on either side is missing", () => {
  const result = compare(
    { codex: { happy: null, edge: card("edge", uniformScores(5)) } },
    { codex: { happy: card("happy", uniformScores(5)), edge: null } },
    ["happy", "edge"],
  );
  assert.equal(result.Pairs, 0);
  assert.deepEqual(result.Missing, ["happy", "edge"]);
});

test("negative: zero pairs leave the criteria empty, no flags, and every scenario missing", () => {
  const result = compare({}, codex(card("happy", uniformScores(5))));
  assert.deepEqual(result.Criteria, {});
  assert.equal(result.Flags, null);
  assert.deepEqual(result.Missing, scenarios);
  assert.equal(result.Complete, false);
  assert.deepEqual(result.DurationMS, {
    N: 0,
    Current: 0,
    Control: 0,
    Delta: 0,
  });
  assert.match(
    marshal(comparisonWire(result)),
    /"Pairs":0,"Expected":3,"Criteria":\{\},.*"Flags":null,"Missing":\["happy","edge","routing_boundary"\]\}$/,
  );
});

test("a provider or scenario named like an Object member is absent", () => {
  const names = ["__proto__", "constructor", "toString"];
  const result = compareConfiguration(
    "without_skill",
    "constructor",
    Criteria,
    names,
    {},
    {},
  );
  assert.deepEqual(result.Missing, names);
  const own = compare(codex(), codex(), names);
  assert.deepEqual(own.Missing, names);
  assert.equal(own.Pairs, 0);
});

test("negative: a missing score counts as 0", () => {
  const partial: Record<string, number> = { ...uniformScores(5) };
  delete partial["output_quality"];
  const result = compare(
    codex(card("happy", partial)),
    codex(card("happy", { ...uniformScores(5), output_quality: 1 })),
    ["happy"],
    ["output_quality", "routing_accuracy"],
  );
  assert.deepEqual(result.Flags, [
    "happy/output_quality: control-win",
    "happy/routing_accuracy: tie",
  ]);
  assert.deepEqual(result.Criteria["output_quality"], {
    N: 1,
    Current: 0,
    Control: 1,
    Delta: -1,
  });
});

test("a criterion named like an Object member is an own key", () => {
  const scores = JSON.parse('{"__proto__":3,"toString":2}') as Record<
    string,
    number
  >;
  const result = compare(
    codex(card("happy", scores)),
    codex(card("happy", {})),
    ["happy"],
    ["__proto__", "constructor"],
  );
  assert.ok(Object.hasOwn(result.Criteria, "__proto__"));
  assert.deepEqual(result.Criteria["__proto__"], {
    N: 1,
    Current: 3,
    Control: 0,
    Delta: 3,
  });
  assert.deepEqual(result.Criteria["constructor"], {
    N: 1,
    Current: 0,
    Control: 0,
    Delta: 0,
  });
  assert.match(
    marshal(comparisonWire(result)),
    /"Criteria":\{"__proto__":\{"N":1,"Current":3,"Control":0,"Delta":3\},"constructor":/,
  );
});

test("observed usage pairs each metric independently without changing rubric results", () => {
  const current = scenarios.map((s) => card(s, withFloor(4)));
  const control = scenarios.map((s) => card(s, uniformScores(5)));
  const run = () => compare(codex(...current), codex(...control));
  const legacy = run();
  assert.ok(!("Usage" in JSON.parse(marshal(comparisonWire(legacy)))));
  for (const [i, input_tokens] of [12n, 0n, 9n].entries()) {
    current[i]!.observedUsage = {
      subject: { input_tokens, output_tokens: 0n, turns: 2n },
      grader: { turns: 3n },
    };
    control[i]!.observedUsage = {
      subject: { input_tokens: [10n, 4n][i], output_tokens: 0n, turns: 1n },
      grader: { turns: 2n },
    };
  }
  const result = run();
  const { Usage, ...scores } = result;
  assert.ok(Usage);
  assert.deepEqual(scores, legacy);
  assert.equal(scores.Complete, true);
  assert.equal(scores.Pairs, 3);
  const input = { N: 2, Current: 6, Control: 7, Delta: -1 };
  const absent = { N: 0, Current: 0, Control: 0, Delta: 0 };
  assert.deepEqual(Usage, {
    Subject: {
      InputTokens: input,
      OutputTokens: { N: 3, Current: 0, Control: 0, Delta: 0 },
      Tokens: absent,
      Turns: { N: 3, Current: 2, Control: 1, Delta: 1 },
    },
    Grader: {
      InputTokens: absent,
      OutputTokens: absent,
      Tokens: absent,
      Turns: { N: 3, Current: 3, Control: 2, Delta: 1 },
    },
    Combined: {
      InputTokens: absent,
      OutputTokens: absent,
      Turns: { N: 3, Current: 5, Control: 3, Delta: 2 },
    },
  });
  const wire = JSON.parse(marshal(comparisonWire(result))).Usage;
  assert.equal(JSON.stringify(wire), JSON.stringify(Usage));
});

test("observed usage retains zero and unit deltas near the int64 limit", () => {
  const measured = (tokens: bigint) =>
    codex(
      testScorecard({
        tokens,
        observedUsage: {
          subject: { input_tokens: tokens, tokens, turns: MaxInt64 },
          grader: { input_tokens: 0n, tokens: 0n, turns: 0n },
        },
      }),
    );
  const result = compare(measured(MaxInt64), measured(MaxInt64 - 1n), [
    "happy",
  ]);
  const usage = result.Usage!;
  assert.equal(usage.Subject.Tokens.Delta, 1);
  assert.equal(usage.Combined.InputTokens.Delta, 1);
  assert.deepEqual(usage.Subject.Tokens, result.Tokens);
  assert.deepEqual(usage.Combined.Turns, {
    N: 1,
    Current: Number(MaxInt64),
    Control: Number(MaxInt64),
    Delta: 0,
  });
});

test("observed usage on a matched control enables coverage while missing scenarios stay unpaired", () => {
  const legacy = card("happy", uniformScores(), null, 7n);
  const measured = (scenario: string) =>
    testScorecard({
      scenario,
      tokens: 9n,
      observedUsage: { subject: { tokens: 7n }, grader: { tokens: 2n } },
    });
  const current = codex(legacy, measured("edge"));
  const result = compare(current, codex(measured("happy")));
  assert.equal(result.Usage?.Subject.Tokens.N, 0);
  assert.equal(result.Usage?.Grader.Tokens.N, 0);
  assert.deepEqual(result.Tokens, { N: 1, Current: 7, Control: 9, Delta: -2 });
  assert.equal(result.Pairs, 1);
  assert.equal(result.Expected, 3);
  assert.equal(result.Complete, false);
  assert.deepEqual(result.Missing, ["edge", "routing_boundary"]);
  assert.ok(!("Usage" in compare(current, codex(legacy))));
});

test("negative: cost deltas subtract control from current (current costs 5, control 3)", () => {
  const result = compare(
    codex(
      card("happy", uniformScores(5), 5n, 5n),
      card("edge", uniformScores(5), 5n, 5n),
    ),
    codex(
      card("happy", uniformScores(5), 3n, 3n),
      card("edge", uniformScores(5), 3n, 3n),
    ),
    ["happy", "edge"],
  );
  const expected = { N: 2, Current: 5, Control: 3, Delta: 2 };
  assert.deepEqual(result.DurationMS, expected);
  assert.deepEqual(result.Tokens, expected);
});

test("negative: a unit cost delta near the int64 maximum survives because the integers are subtracted first", () => {
  const result = compare(
    codex(card("happy", uniformScores(5), MaxInt64, MaxInt64 - 3n)),
    codex(card("happy", uniformScores(5), MaxInt64 - 1n, MaxInt64)),
    ["happy"],
  );
  assert.equal(result.DurationMS.Delta, 1);
  assert.equal(result.Tokens.Delta, -3);
});

test("negative: a cost pair counts only when both sides are present", () => {
  const result = compare(
    codex(
      card("happy", uniformScores(5), 10n, null),
      card("edge", uniformScores(5), null, 7n),
      card("routing_boundary", uniformScores(5), 4n, 6n),
    ),
    codex(
      card("happy", uniformScores(5), 2n, 9n),
      card("edge", uniformScores(5), 1n, 3n),
      card("routing_boundary", uniformScores(5), null, 2n),
    ),
  );
  assert.deepEqual(result.DurationMS, {
    N: 1,
    Current: 10,
    Control: 2,
    Delta: 8,
  });
  assert.deepEqual(result.Tokens, {
    N: 2,
    Current: 6.5,
    Control: 2.5,
    Delta: 4,
  });
});

test("negative: cost means update incrementally as Go's running mean does", () => {
  const result = compare(
    codex(
      card("happy", uniformScores(5), 0n, null),
      card("edge", uniformScores(5), 1n, null),
      card("routing_boundary", uniformScores(5), 0n, null),
    ),
    codex(...scenarios.map((s) => card(s, uniformScores(5), 0n, null))),
  );
  // The running mean of 0, 1, 0 rounds differently from the sum divided by 3.
  assert.equal(result.DurationMS.Current, 0.33333333333333337);
  assert.equal(result.DurationMS.Delta, 0.33333333333333337);
});

test("negative: criterion means divide exact integer sums so cancellation is a tie", () => {
  const result = compare(
    codex(
      card("happy", { ...uniformScores(5), routing_accuracy: 1 }),
      card("edge", { ...uniformScores(5), routing_accuracy: 2 }),
      card("routing_boundary", { ...uniformScores(5), routing_accuracy: 5 }),
    ),
    codex(
      card("happy", { ...uniformScores(5), routing_accuracy: 2 }),
      card("edge", { ...uniformScores(5), routing_accuracy: 1 }),
      card("routing_boundary", { ...uniformScores(5), routing_accuracy: 4 }),
    ),
  );
  assert.deepEqual(result.Criteria["routing_accuracy"], {
    N: 3,
    Current: 8 / 3,
    Control: 7 / 3,
    Delta: 1 / 3,
  });
  assert.notEqual(8 / 3 - 7 / 3, 1 / 3);
});

test("negative: criterion means are sums divided by the pairs, not running means", () => {
  const result = compare(
    codex(
      card("happy", { output_quality: 0 }),
      card("edge", { output_quality: 1 }),
      card("routing_boundary", { output_quality: 0 }),
    ),
    codex(...scenarios.map((s) => card(s, { output_quality: 0 }))),
    scenarios,
    ["output_quality"],
  );
  assert.deepEqual(result.Criteria["output_quality"], {
    N: 3,
    Current: 0.3333333333333333,
    Control: 0,
    Delta: 0.3333333333333333,
  });
});

test("negative: a scenario listed twice counts twice", () => {
  const result = compare(
    codex(card("happy", uniformScores(5), 4n, null)),
    codex(card("happy", uniformScores(5), 2n, null)),
    ["happy", "happy", "edge", "edge"],
  );
  assert.equal(result.Expected, 4);
  assert.equal(result.Pairs, 2);
  assert.deepEqual(result.Missing, ["edge", "edge"]);
  assert.equal(result.DurationMS.N, 2);
  assert.equal(result.Flags!.length, 2 * Criteria.length);
  assert.equal(result.Criteria["routing_accuracy"]!.N, 2);
});

test("negative: the comparison is complete only when every expected scenario paired", () => {
  const all = codex(...scenarios.map((s) => card(s, uniformScores(5))));
  assert.equal(compare(all, all).Complete, true);
  assert.equal(compare(all, all).Missing, null);
  assert.equal(compare(all, all, []).Complete, true);
  assert.equal(
    compare(all, codex(card("happy", uniformScores(5)))).Complete,
    false,
  );
});

test("the rubric is cloned: null stays null and an empty rubric pairs without criteria", () => {
  const all = codex(card("happy", uniformScores(5)));
  const rubric = ["output_quality"];
  const cloned = compare(all, all, ["happy"], rubric);
  rubric.push("routing_accuracy");
  assert.deepEqual(cloned.Rubric, ["output_quality"]);
  assert.deepEqual(Object.keys(cloned.Criteria), ["output_quality"]);

  const none = compare(all, all, ["happy"], null);
  assert.equal(none.Rubric, null);
  assert.equal(none.Pairs, 1);
  assert.deepEqual(none.Criteria, {});
  assert.match(marshal(comparisonWire(none)), /"Rubric":null,/);

  const empty = compare(all, all, ["happy"], []);
  assert.deepEqual(empty.Rubric, []);
  assert.equal(empty.Flags, null);
  assert.match(marshal(comparisonWire(empty)), /"Rubric":\[\],/);
});

test("the wire form lists the Go field names in declaration order", () => {
  const all = codex(card("happy", uniformScores(5)));
  const keys = [
    ...marshal(comparisonWire(compare(all, all, ["happy"], []))).matchAll(
      /"([A-Za-z]+)":/g,
    ),
  ].map((m) => m[1]);
  assert.deepEqual(keys, [
    "Configuration",
    "Provider",
    "Rubric",
    "Complete",
    "Pairs",
    "Expected",
    "Criteria",
    "DurationMS",
    "N",
    "Current",
    "Control",
    "Delta",
    "Tokens",
    "N",
    "Current",
    "Control",
    "Delta",
    "Flags",
    "Missing",
  ]);
});

function gradingWithEffort(
  provider: string,
  subjectEffort?: string,
  graderEffort?: string,
): NonNullable<Scorecard["grading"]> {
  return {
    method: "separate-provider-v1",
    subject: {
      provider,
      requested_model: "subject",
      ...(subjectEffort !== undefined && { effort: subjectEffort }),
    },
    grader: {
      provider,
      requested_model: "grader",
      ...(graderEffort !== undefined && { effort: graderEffort }),
    },
  };
}

test("compareConfiguration allows matching explicit subject and grader effort", () => {
  const current = card("happy", uniformScores(5));
  current.grading = gradingWithEffort("codex", "medium", "high");
  const control = card("happy", uniformScores(4));
  control.grading = gradingWithEffort("codex", "medium", "high");
  const result = compare(codex(current), codex(control), ["happy"]);
  assert.equal(result.Complete, true);
  assert.equal(result.Criteria["routing_accuracy"]!.Delta, 1);
});

test("negative: compareConfiguration refuses mismatched subject effort before reading scores", () => {
  const current = card("happy", uniformScores(5));
  current.grading = gradingWithEffort("codex", "high", "high");
  let scoreReads = 0;
  Object.defineProperty(current.scores, "routing_accuracy", {
    enumerable: true,
    get() {
      scoreReads++;
      return 5;
    },
  });
  const control = card("happy", uniformScores(4));
  control.grading = gradingWithEffort("codex", "medium", "high");
  assert.throws(
    () => compare(codex(current), codex(control), ["happy"]),
    (error: unknown) => {
      assert.ok(error instanceof EffortMismatch);
      assert.equal(error.provider, "codex");
      assert.equal(error.role, "subject");
      assert.equal(error.baseline, "medium");
      assert.equal(error.candidate, "high");
      assert.equal(
        error.message,
        "incompatible effort for without_skill/happy: codex subject effort differs (baseline medium, candidate high)",
      );
      return true;
    },
  );
  assert.equal(scoreReads, 0);
});

test("negative: compareConfiguration refuses mismatched grader effort", () => {
  const current = card("happy", uniformScores(5));
  current.grading = gradingWithEffort("codex", "medium", "high");
  const control = card("happy", uniformScores(4));
  control.grading = gradingWithEffort("codex", "medium", "low");
  assert.throws(
    () => compare(codex(current), codex(control), ["happy"]),
    (error: unknown) => {
      assert.ok(error instanceof EffortMismatch);
      assert.equal(error.provider, "codex");
      assert.equal(error.role, "grader");
      assert.equal(error.baseline, "low");
      assert.equal(error.candidate, "high");
      assert.equal(
        error.message,
        "incompatible effort for without_skill/happy: codex grader effort differs (baseline low, candidate high)",
      );
      return true;
    },
  );
});

test("negative: compareConfiguration refuses legacy unspecified-effort vs explicit-effort pair", () => {
  const current = card("happy", uniformScores(5));
  current.grading = gradingWithEffort("codex", "high", "high");
  const legacyControl = card("happy", uniformScores(4));
  legacyControl.grading = gradingWithEffort("codex");
  assert.throws(
    () => compare(codex(current), codex(legacyControl), ["happy"]),
    (error: unknown) => {
      assert.ok(error instanceof EffortMismatch);
      assert.equal(error.mismatches.length, 2);
      assert.deepEqual(error.mismatches, [
        {
          provider: "codex",
          role: "subject",
          baseline: UNSPECIFIED_EFFORT,
          candidate: "high",
        },
        {
          provider: "codex",
          role: "grader",
          baseline: UNSPECIFIED_EFFORT,
          candidate: "high",
        },
      ]);
      assert.equal(
        error.message,
        "incompatible effort for without_skill/happy: codex subject effort differs (baseline unspecified/default, candidate high); codex grader effort differs (baseline unspecified/default, candidate high)",
      );
      return true;
    },
  );

  // Grader-only explicit effort vs legacy unspecified effort must also fail.
  const graderOnlyCurrent = card("happy", uniformScores(5));
  graderOnlyCurrent.grading = gradingWithEffort("codex", undefined, "high");
  assert.throws(
    () => compare(codex(graderOnlyCurrent), codex(legacyControl), ["happy"]),
    (error: unknown) => {
      assert.ok(error instanceof EffortMismatch);
      assert.equal(error.role, "grader");
      assert.equal(error.baseline, UNSPECIFIED_EFFORT);
      assert.equal(error.candidate, "high");
      return true;
    },
  );
});

test("negative: compareConfiguration refuses cross-scenario effort drift on the same provider", () => {
  const curHappy = card("happy", uniformScores(5));
  const ctrlHappy = card("happy", uniformScores(4));
  curHappy.grading = gradingWithEffort("codex", "medium", "medium");
  ctrlHappy.grading = gradingWithEffort("codex", "medium", "medium");
  const curEdge = card("edge", uniformScores(5));
  const ctrlEdge = card("edge", uniformScores(4));
  curEdge.grading = gradingWithEffort("codex", "high", "high");
  ctrlEdge.grading = gradingWithEffort("codex", "high", "high");
  assert.throws(
    () =>
      compare(codex(curHappy, curEdge), codex(ctrlHappy, ctrlEdge), [
        "happy",
        "edge",
      ]),
    (error: unknown) => {
      assert.ok(error instanceof EffortMismatch);
      assert.match(
        error.message,
        /codex subject effort differs \(baseline medium, candidate high\)/,
      );
      return true;
    },
  );
});

test("requireSameEffortByProvider allows distinct efforts across different providers while rejecting drift within one provider", () => {
  const claudeCard = testScorecard({
    provider: "claude",
    scenario: "happy",
    scores: uniformScores(5),
  });
  claudeCard.grading = gradingWithEffort("claude", "medium", "high");
  const codexCard = testScorecard({
    provider: "codex",
    scenario: "happy",
    scores: uniformScores(5),
  });
  codexCard.grading = gradingWithEffort("codex", "low", "xhigh");

  const observed = requireSameEffortByProvider([claudeCard, codexCard]);
  assert.deepEqual(observed, {
    claude: { subject: "medium", grader: "high" },
    codex: { subject: "low", grader: "xhigh" },
  });

  const driftedCodex = testScorecard({
    provider: "codex",
    scenario: "edge",
    scores: uniformScores(5),
  });
  driftedCodex.grading = gradingWithEffort("codex", "low", "high");
  assert.throws(
    () => requireSameEffortByProvider([claudeCard, codexCard, driftedCodex]),
    (error: unknown) => {
      assert.ok(error instanceof EffortMismatch);
      assert.equal(
        error.message,
        "incompatible effort: codex grader effort differs (baseline xhigh, candidate high)",
      );
      return true;
    },
  );
  assert.deepEqual(findEffortMismatches("codex", {}, {}), []);
});

test("cross-provider comparisons refuse provider or model drift before comparing scores", () => {
  const a = card("happy", uniformScores(5)),
    b = card("happy", uniformScores(4));
  a.grading = separateGrading;
  for (const grader of [
    { provider: "agy", requested_model: "grader" },
    { provider: "codex", requested_model: "new" },
  ]) {
    b.grading = { ...separateGrading, grader };
    assert.throws(
      () => compare(codex(a), codex(b), ["happy"]),
      /incompatible grader/,
    );
  }
});

test("cross-provider pairing keeps the provider separate from an arbitrary model ID", () => {
  const c = card("happy", uniformScores(5));
  c.grading = {
    ...separateGrading,
    grader: { provider: "agy", requested_model: "new/id" },
  };
  const paired = compare(codex(c), codex(c), ["happy"]);
  assert.equal(paired.GraderProvider, "agy");
  assert.equal(paired.GraderModel, "new/id");
});
