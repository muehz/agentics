import assert from "node:assert/strict";
import fs, {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import {
  EffortMismatch,
  GradingMethodMismatch,
} from "../results/comparison.ts";
import { Criteria } from "../results/scorecard.ts";
import {
  baselineLanes,
  cardPath,
  compareSkills,
  filePresent,
  lanesPassing,
  regressions,
  verdictPath,
} from "./compare.ts";

function compareSkill(
  rebanked: ReadonlySet<string>,
  skill: string,
  base: string,
  now: string,
) {
  return compareSkills(rebanked, [skill], base, now);
}

interface Trees {
  base: string;
  now: string;
}

function trees(t: TestContext): Trees {
  const root = mkdtempSync(join(tmpdir(), "agentics-baseline-compare-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const base = join(root, "base");
  const now = join(root, "now");
  mkdirSync(base);
  mkdirSync(now);
  return { base, now };
}

function writeCard(
  root: string,
  skill: string,
  scenario: string,
  content: string,
): void {
  mkdirSync(join(root, skill, scenario), { recursive: true });
  writeFileSync(cardPath(root, skill, scenario), content);
}

const stage = '{"provider":"copilot","requested_model":"m"}';
const defaultGradingJson = `"grading":{"method":"separate-provider-v1","subject":${stage},"grader":${stage}}`;

const scoresJson = (scores: Record<string, string>): string =>
  `{"scores":{${Object.entries(scores)
    .map(([name, text]) => `${JSON.stringify(name)}:${text}`)
    .join(",")}},${defaultGradingJson}}`;

const scenarios = ["happy", "edge", "routing_boundary", "adversarial"];

function writeAll(root: string, skill: string, scores: string): void {
  for (const scenario of scenarios) writeCard(root, skill, scenario, scores);
}

const none = new Set<string>();

function rubricCard(contract: "legacy" | "checked" | "gap", score: number) {
  const card = JSON.parse(
    scoresJson(Object.fromEntries(Criteria.map((name) => [name, "5"]))),
  );
  card.scores.routing_accuracy = score;
  if (contract !== "legacy") {
    const chunk = {
      unit: "chunk-01",
      reads: "observed",
      supported: Criteria,
      gaps: [],
    };
    const chunks = [chunk];
    card.rubric_check = { version: 1, chunk_count: 1, chunks };
    if (contract === "gap") {
      card.rubric_check.chunk_count = 2;
      card.rubric_check.chunks.push({
        ...chunk,
        unit: "chunk-02",
        supported: Criteria.slice(1),
        gaps: [{ criterion: "routing_accuracy", code: "reader_partial" }],
      });
    }
  }
  return JSON.stringify(card);
}

for (const [before, after, reason] of [
  ["checked", "checked", null],
  ["legacy", "legacy", null],
  ["gap", "checked", "incomplete rubric evidence"],
  ["checked", "gap", "incomplete rubric evidence"],
  ["legacy", "checked", "incompatible rubric evidence contracts"],
  ["checked", "legacy", "incompatible rubric evidence contracts"],
] as const) {
  test(`baseline rubric comparison checks ${before} against ${after} before reporting a regression`, (t) => {
    const { base, now } = trees(t);
    writeFileSync(verdictPath(base, "intent"), "copilot/m: passing\n");
    writeFileSync(verdictPath(now, "intent"), "copilot/m: needs-revision\n");
    writeAll(base, "intent", rubricCard(before, 5));
    writeAll(now, "intent", rubricCard(after, 5));
    writeCard(now, "intent", "happy", rubricCard(after, 3));
    const compare = () => compareSkill(none, "intent", base, now);
    if (reason) {
      assert.throws(compare, { message: `${reason} for intent/happy` });
    } else {
      assert.deepEqual(compare(), {
        passed: false,
        findings: [
          "lane verdict changed: intent",
          "  baseline: copilot/m: passing",
          "  current:  copilot/m: needs-revision",
          "regression: intent copilot happy routing_accuracy 5 -> 3",
        ],
      });
    }
  });
}

test("baseline comparison rejects a lane that mixes rubric contracts even when every pair matches", (t) => {
  const { base, now } = trees(t);
  for (const root of [base, now]) {
    writeAll(root, "intent", rubricCard("checked", 5));
    writeCard(root, "intent", "happy", rubricCard("legacy", 5));
  }
  const mixed = { message: "mixed rubric evidence contracts for intent" };
  assert.throws(() => compareSkill(none, "intent", base, now), mixed);
  // A rebanked skill has no pairs, so only its own cards can reveal the mix.
  assert.throws(
    () => compareSkill(new Set(["intent"]), "intent", base, now),
    mixed,
  );
  // Each skill is its own lane, so two skills may use different contracts.
  for (const root of [base, now]) {
    writeCard(root, "intent", "happy", rubricCard("checked", 5));
    writeAll(root, "spec", rubricCard("legacy", 5));
  }
  assert.doesNotThrow(() => compareSkills(none, ["intent", "spec"], base, now));
});

test("baseline comparison rejects a malformed or repeated rubric check without exposing its contents", (t) => {
  const { base, now } = trees(t);
  const valid = rubricCard("checked", 5);
  writeAll(base, "intent", valid);
  writeAll(now, "intent", valid);
  for (const root of [base, now]) {
    for (const invalid of [
      valid.replace('"version":1', '"version":2'),
      valid.replace(
        '"version":1',
        '"private reason":1,"private reason":2,"version":1',
      ),
      valid.replace('"rubric_check":', '"RUBRIC_CHECK":null,"rubric_check":'),
    ]) {
      writeCard(root, "intent", "happy", invalid);
      assert.throws(() => compareSkill(none, "intent", base, now), {
        message: "invalid rubric evidence for intent/happy",
      });
    }
    writeCard(root, "intent", "happy", valid);
  }
});

test("negative: score text is printed verbatim", (t) => {
  const { base, now } = trees(t);
  writeAll(base, "intent", scoresJson({ accuracy: "4" }));
  writeAll(now, "intent", scoresJson({ accuracy: "4" }));
  writeCard(base, "intent", "happy", scoresJson({ accuracy: "4.0" }));
  writeCard(now, "intent", "happy", scoresJson({ accuracy: "3" }));
  assert.deepEqual(compareSkill(none, "intent", base, now), {
    findings: ["regression: intent copilot happy accuracy 4.0 -> 3"],
    passed: false,
  });
});

test("a later rebanked skill with incompatible grader prevents all comparison verdict reads and missing grading is rejected", (t) => {
  const { base, now } = trees(t);
  writeFileSync(verdictPath(base, "s"), "copilot/m: passing\n");
  writeFileSync(verdictPath(now, "s"), "copilot/m: needs-revision\n");
  writeFileSync(verdictPath(now, "t"), "copilot/m: passing\n");
  writeAll(base, "s", scoresJson({ a: "4.0" }));
  writeAll(now, "s", scoresJson({ a: "3" }));
  writeAll(base, "t", scoresJson({ a: "4" }));
  writeAll(now, "t", scoresJson({ a: "4" }));
  const compareCampaign = () =>
    compareSkills(new Set(["t"]), ["s", "t"], base, now);
  const verdictReads: string[] = [];
  const spy = t.mock.method(
    fs,
    "readFileSync",
    new Proxy(fs.readFileSync, {
      apply(target, thisArg, args) {
        const [path] = args;
        if (typeof path === "string" && path.endsWith(".verdict.txt"))
          verdictReads.push(path);
        return Reflect.apply(target, thisArg, args);
      },
    }),
  );
  syncBuiltinESMExports();
  try {
    const matching = compareCampaign();
    assert.ok(matching.findings.includes("lane verdict changed: s"));
    assert.ok(
      matching.findings.includes("regression: s copilot happy a 4.0 -> 3"),
    );
    assert.ok(verdictReads.length > 0, "the spy sees verdict file reads");
    verdictReads.length = 0;
    const otherStage = '{"provider":"agy","requested_model":"m"}';
    writeAll(
      now,
      "t",
      `{"scores":{"a":4},"grading":{"method":"separate-provider-v1","subject":${stage},"grader":${otherStage}}}`,
    );
    assert.throws(compareCampaign, /incompatible grader providers/);
    assert.deepEqual(verdictReads, []);

    writeAll(now, "t", '{"scores":{"a":4}}');
    const missingGrading = compareCampaign();
    assert.equal(missingGrading.passed, false);
    assert.ok(
      missingGrading.findings.some((finding) =>
        /unreadable card: t\/happy: .*grading.*separate-provider-v1/.test(
          finding,
        ),
      ),
    );

    const directMismatch = new GradingMethodMismatch(
      "self-graded-v1",
      "separate-provider-v1",
    );
    assert.match(
      directMismatch.message,
      /self-graded-v1.*separate-provider-v1/,
    );
  } finally {
    spy.mock.restore();
    syncBuiltinESMExports();
  }
});

for (const [before, after] of [
  ["3.9", "3"],
  ["4", "4"],
  ["3", "5"],
  ["3", "4"],
  ["5", "4"],
] as const) {
  // oracle: TestBaselineIgnoresImprovements (improvements and drops that stay at the bar)
  test(`no regression for ${before} -> ${after}`, (t) => {
    const { base, now } = trees(t);
    writeAll(base, "intent", scoresJson({ accuracy: before }));
    writeAll(now, "intent", scoresJson({ accuracy: after }));
    assert.deepEqual(compareSkill(none, "intent", base, now), {
      findings: [],
      passed: true,
    });
  });
}

const score = (text: string) => ({ text, value: Number(text) });

test("negative: criteria sort bytewise, not by locale", () => {
  const before = new Map([
    ["alpha", score("4")],
    ["Zeta", score("4")],
  ]);
  const after = new Map([
    ["alpha", score("1")],
    ["Zeta", score("1")],
  ]);
  assert.deepEqual(regressions("s", "happy", before, after), [
    "regression: s copilot happy Zeta 4 -> 1",
    "regression: s copilot happy alpha 4 -> 1",
  ]);
});

test("negative: criteria sort by UTF-8 bytes", () => {
  const names = ["\u{1f600}", "～"];
  const before = new Map(names.map((name) => [name, score("5")]));
  const after = new Map(names.map((name) => [name, score("0")]));
  assert.deepEqual(regressions("s", "edge", before, after), [
    "regression: s copilot edge ～ 5 -> 0",
    "regression: s copilot edge \u{1f600} 5 -> 0",
  ]);
});

// oracle: TestBaselineComparesOnlySharedCriteria
test("a criterion in only one card is skipped", () => {
  assert.deepEqual(
    regressions(
      "s",
      "happy",
      new Map([
        ["shared", score("5")],
        ["gone", score("5")],
      ]),
      new Map([
        ["shared", score("5")],
        ["extra", score("0")],
      ]),
    ),
    [],
  );
});

test("lanes: identical lanes give no lane finding", (t) => {
  const { base, now } = trees(t);
  for (const root of [base, now])
    writeFileSync(verdictPath(root, "s"), "copilot/m: passing\n");
  writeAll(base, "s", scoresJson({ a: "4" }));
  writeAll(now, "s", scoresJson({ a: "4" }));
  assert.deepEqual(compareSkill(none, "s", base, now), {
    findings: [],
    passed: true,
  });
});

// oracle: TestBaselineComparesLaneVerdicts (changed)
test("lanes: a changed lane gives the three-part finding", (t) => {
  const { base, now } = trees(t);
  writeFileSync(verdictPath(base, "s"), "copilot/m: passing\n");
  writeFileSync(verdictPath(now, "s"), "copilot/m: needs-revision\n");
  writeAll(base, "s", scoresJson({ a: "4" }));
  writeAll(now, "s", scoresJson({ a: "4" }));
  assert.deepEqual(compareSkill(none, "s", base, now), {
    findings: [
      "lane verdict changed: s",
      "  baseline: copilot/m: passing",
      "  current:  copilot/m: needs-revision",
    ],
    passed: false,
  });
});

test("a missing current verdict for a non-rebanked skill lists only baseline lanes", (t) => {
  const { base, now } = trees(t);
  writeFileSync(verdictPath(base, "s"), "copilot/m: passing\n");
  writeAll(base, "s", scoresJson({ a: "4" }));
  writeAll(now, "s", scoresJson({ a: "4" }));
  assert.deepEqual(compareSkill(none, "s", base, now), {
    findings: ["lane verdict changed: s", "  baseline: copilot/m: passing"],
    passed: false,
  });
});

test("rebanked: a needs-revision lane fails the absolute bar and skips scores", (t) => {
  const { base, now } = trees(t);
  writeFileSync(
    verdictPath(now, "s"),
    "copilot/m: passing\ncopilot/n: needs-revision\n",
  );
  writeAll(base, "s", scoresJson({ a: "5" }));
  writeAll(now, "s", scoresJson({ a: "1" }));
  assert.deepEqual(compareSkill(new Set(["s"]), "s", base, now), {
    findings: [
      "absolute bar not met: s",
      "copilot/m: passing",
      "copilot/n: needs-revision",
    ],
    passed: false,
  });
});

// oracle: TestBaselineAppliesTheAbsoluteBarToRebankedSkills (no lane at all)
test("rebanked: no lanes is the finding with no lane lines", (t) => {
  const { base, now } = trees(t);
  writeAll(base, "s", scoresJson({ a: "4" }));
  writeAll(now, "s", scoresJson({ a: "4" }));
  assert.deepEqual(compareSkill(new Set(["s"]), "s", base, now), {
    findings: ["absolute bar not met: s"],
    passed: false,
  });
});

test("negative: rebanked lanes are not compared with the baseline", (t) => {
  const { base, now } = trees(t);
  writeFileSync(verdictPath(base, "s"), "copilot/m: needs-revision\n");
  writeFileSync(verdictPath(now, "s"), "copilot/m: passing\n");
  writeAll(base, "s", scoresJson({ a: "4" }));
  writeAll(now, "s", scoresJson({ a: "4" }));
  assert.deepEqual(compareSkill(new Set(["s"]), "s", base, now), {
    findings: [],
    passed: true,
  });
});

// oracle: TestBaselineAppliesTheAbsoluteBarToRebankedSkills (scores are never compared)
test("negative: rebanked scores are not compared", (t) => {
  const { base, now } = trees(t);
  writeFileSync(verdictPath(now, "s"), "copilot/m: passing\n");
  writeAll(base, "s", scoresJson({ a: "4" }));
  writeAll(now, "s", scoresJson({ a: "3" }));
  assert.deepEqual(compareSkill(new Set(["s"]), "s", base, now), {
    findings: [],
    passed: true,
  });
});

test("rebanked: a missing current card is still reported", (t) => {
  const { base, now } = trees(t);
  writeFileSync(verdictPath(now, "s"), "copilot/m: passing\n");
  writeAll(base, "s", scoresJson({ a: "4" }));
  writeAll(now, "s", scoresJson({ a: "4" }));
  rmSync(cardPath(now, "s", "edge"));
  assert.deepEqual(compareSkill(new Set(["s"]), "s", base, now), {
    findings: ["missing card: s/edge"],
    passed: false,
  });
});

test("rebanked: a zero-byte baseline card is a missing baseline card", (t) => {
  const { base, now } = trees(t);
  writeFileSync(verdictPath(now, "s"), "copilot/m: passing\n");
  writeAll(base, "s", scoresJson({ a: "4" }));
  writeAll(now, "s", scoresJson({ a: "4" }));
  writeCard(base, "s", "happy", "");
  assert.deepEqual(compareSkill(new Set(["s"]), "s", base, now), {
    findings: ["missing baseline card: s/happy"],
    passed: false,
  });
});

test("negative: verdict lines keep \\r", (t) => {
  const { base, now } = trees(t);
  writeFileSync(verdictPath(now, "s"), "copilot/m: passing\r\n");
  writeAll(base, "s", scoresJson({ a: "4" }));
  writeAll(now, "s", scoresJson({ a: "4" }));
  assert.deepEqual(compareSkill(new Set(["s"]), "s", base, now), {
    findings: ["absolute bar not met: s", "copilot/m: passing\r"],
    passed: false,
  });
});

test("negative: lane pattern is anchored", (t) => {
  const { now } = trees(t);
  writeFileSync(
    verdictPath(now, "s"),
    "  happy: failed: x/y: boom\ncards: 4/4 present\n",
  );
  assert.deepEqual(baselineLanes(verdictPath(now, "s")), []);
});

test("an unreadable verdict has no lanes", (t) => {
  const { now } = trees(t);
  assert.deepEqual(baselineLanes(verdictPath(now, "absent")), []);
});

test("lane lines keep raw bytes", (t) => {
  const { now } = trees(t);
  writeFileSync(
    verdictPath(now, "s"),
    Buffer.from([...Buffer.from("copilot/m: "), 0xff, 0x0a]),
  );
  const lanes = baselineLanes(verdictPath(now, "s"));
  assert.equal(lanes.length, 1);
  assert.equal(lanes[0]!.includes("�"), false);
});

test("lanesPassing", () => {
  assert.equal(lanesPassing([]), false);
  assert.equal(lanesPassing(["a/b: passing", "a/b: needs-revision"]), false);
  assert.equal(lanesPassing(["a/b: passing"]), true);
});

test("current card missing and baseline card missing reports only the current", (t) => {
  const { base, now } = trees(t);
  writeAll(base, "s", scoresJson({ a: "4" }));
  writeAll(now, "s", scoresJson({ a: "4" }));
  rmSync(cardPath(now, "s", "happy"));
  rmSync(cardPath(base, "s", "happy"));
  assert.deepEqual(compareSkill(none, "s", base, now), {
    findings: ["missing card: s/happy"],
    passed: false,
  });
});

test("a zero-byte baseline card is missing", (t) => {
  const { base, now } = trees(t);
  writeAll(base, "s", scoresJson({ a: "4" }));
  writeAll(now, "s", scoresJson({ a: "4" }));
  writeCard(base, "s", "adversarial", "");
  assert.deepEqual(compareSkill(none, "s", base, now), {
    findings: ["missing baseline card: s/adversarial"],
    passed: false,
  });
});

// oracle: TestBaselineReportsUnreadableCard (current card is not JSON)
test("an unparseable new card is unreadable", (t) => {
  const { base, now } = trees(t);
  writeAll(base, "s", scoresJson({ a: "4" }));
  writeAll(now, "s", scoresJson({ a: "4" }));
  writeCard(now, "s", "edge", "not json at all\n");
  assert.deepEqual(compareSkill(none, "s", base, now), {
    findings: [
      "unreadable card: s/edge: invalid character 'o' in literal null (expecting 'u')",
    ],
    passed: false,
  });
});

test("an unreadable baseline card is reported before the current one", (t) => {
  const { base, now } = trees(t);
  writeAll(base, "s", scoresJson({ a: "4" }));
  writeAll(now, "s", scoresJson({ a: "4" }));
  writeCard(base, "s", "happy", '{"scores":');
  writeCard(now, "s", "happy", '{"scores":{}}');
  writeCard(now, "s", "edge", '{"scores":{}}');
  assert.deepEqual(compareSkill(none, "s", base, now), {
    findings: [
      "unreadable baseline card: s/happy: unexpected end of JSON input",
      "unreadable card: s/edge: card has no scores",
    ],
    passed: false,
  });
});

test("a directory at the card path is a missing card", (t) => {
  const { base, now } = trees(t);
  writeAll(base, "s", scoresJson({ a: "4" }));
  writeAll(now, "s", scoresJson({ a: "4" }));
  rmSync(cardPath(now, "s", "happy"));
  mkdirSync(cardPath(now, "s", "happy"));
  assert.deepEqual(compareSkill(none, "s", base, now), {
    findings: ["missing card: s/happy"],
    passed: false,
  });
});

test("a symlink to a non-empty card is present and a dangling one is not", (t) => {
  const { now } = trees(t);
  const target = join(now, "target.json");
  writeFileSync(target, "{}");
  const link = join(now, "link.json");
  try {
    symlinkSync(target, link);
  } catch {
    t.skip("the host refuses symlinks");
    return;
  }
  assert.equal(filePresent(link), true);
  const dangling = join(now, "dangling.json");
  symlinkSync(join(now, "nowhere.json"), dangling);
  assert.equal(filePresent(dangling), false);
});

test("findings follow the default scenario order", (t) => {
  const { base, now } = trees(t);
  writeAll(base, "s", scoresJson({ a: "4" }));
  writeAll(now, "s", scoresJson({ a: "1" }));
  assert.deepEqual(compareSkill(none, "s", base, now).findings, [
    "regression: s copilot happy a 4 -> 1",
    "regression: s copilot edge a 4 -> 1",
    "regression: s copilot routing_boundary a 4 -> 1",
    "regression: s copilot adversarial a 4 -> 1",
  ]);
});

function effortCardJson(
  score: string,
  subjectEffort?: string,
  graderEffort?: string,
): string {
  return JSON.stringify({
    scores: { a: score },
    grading: {
      method: "separate-provider-v1",
      subject: {
        provider: "copilot",
        requested_model: "m",
        ...(subjectEffort !== undefined && { effort: subjectEffort }),
      },
      grader: {
        provider: "copilot",
        requested_model: "m",
        ...(graderEffort !== undefined && { effort: graderEffort }),
      },
    },
  });
}

test("compareSkills accepts matching explicit subject and grader effort", (t) => {
  const { base, now } = trees(t);
  for (const root of [base, now]) {
    writeFileSync(verdictPath(root, "s"), "copilot/m: passing\n");
    writeAll(root, "s", effortCardJson("4", "medium", "high"));
  }
  assert.deepEqual(compareSkill(none, "s", base, now), {
    findings: [],
    passed: true,
  });
});

test("negative: compareSkills refuses mismatched subject effort, mismatched grader effort, and legacy unspecified vs explicit effort", (t) => {
  const { base, now } = trees(t);
  for (const root of [base, now])
    writeFileSync(verdictPath(root, "s"), "copilot/m: passing\n");

  // Mismatched subject effort.
  writeAll(base, "s", effortCardJson("4", "medium", "high"));
  writeAll(now, "s", effortCardJson("4", "high", "high"));
  assert.throws(
    () => compareSkill(none, "s", base, now),
    (error: unknown) => {
      assert.ok(error instanceof EffortMismatch);
      assert.equal(
        error.message,
        "incompatible effort for s/happy: copilot subject effort differs (baseline medium, candidate high)",
      );
      return true;
    },
  );

  // Mismatched grader effort.
  writeAll(base, "s", effortCardJson("4", "medium", "low"));
  writeAll(now, "s", effortCardJson("4", "medium", "high"));
  assert.throws(
    () => compareSkill(none, "s", base, now),
    (error: unknown) => {
      assert.ok(error instanceof EffortMismatch);
      assert.equal(
        error.message,
        "incompatible effort for s/happy: copilot grader effort differs (baseline low, candidate high)",
      );
      return true;
    },
  );

  // Legacy unspecified vs explicit high effort.
  writeAll(base, "s", effortCardJson("4"));
  writeAll(now, "s", effortCardJson("4", "high", "high"));
  assert.throws(
    () => compareSkill(none, "s", base, now),
    (error: unknown) => {
      assert.ok(error instanceof EffortMismatch);
      assert.equal(
        error.message,
        "incompatible effort for s/happy: copilot subject effort differs (baseline unspecified/default, candidate high); copilot grader effort differs (baseline unspecified/default, candidate high)",
      );
      return true;
    },
  );

  // Mixed current-run effort across scenarios (even for a rebanked skill).
  writeAll(now, "s", effortCardJson("4", "medium", "high"));
  writeCard(now, "s", "edge", effortCardJson("4", "medium", "low"));
  assert.throws(
    () => compareSkill(new Set(["s"]), "s", base, now),
    (error: unknown) => {
      assert.ok(error instanceof EffortMismatch);
      assert.equal(
        error.message,
        "incompatible effort for s/edge: copilot grader effort differs (baseline high, candidate low)",
      );
      return true;
    },
  );
});

test("cross-provider baseline comparison refuses CLI drift on identical model IDs", (t) => {
  const { base, now } = trees(t);
  for (const root of [base, now]) {
    writeFileSync(verdictPath(root, "s"), "copilot/m: passing\n");
    const c = JSON.parse(effortCardJson("4"));
    if (root === base) c.grading.grader.provider = "agy";
    writeAll(root, "s", JSON.stringify(c));
  }
  assert.throws(
    () => compareSkill(none, "s", base, now),
    /incompatible grader providers/,
  );
});
