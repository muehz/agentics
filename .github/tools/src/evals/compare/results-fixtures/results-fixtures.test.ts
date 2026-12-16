import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Criteria } from "../../results/scorecard.ts";
import { computeRootDigest } from "../../digest/digest.ts";
import {
  cardVariants,
  insideRoot,
  invalidCardKinds,
  laneCard,
  writeCard,
  writeCardVariant,
  writeLaneCards,
  type CardLane,
  type CardVariantName,
  type InvalidCardKind,
} from "./cards.ts";
import {
  checkoutDigest,
  editSkill,
  recordText,
  writeCheckout,
} from "./repo.ts";
import {
  copyPairedBase,
  cycleRecordText,
  decideFixtures,
  pairedBase,
  pairedVariants,
  writeCurrentRun,
  writeCycleRecord,
  writeDecideFixture,
  writePairedRun,
  type DecideFixtureName,
  type PairedVariantName,
} from "./runs.ts";

const scratch: string[] = [];
function temp(): string {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), "fixtures-"));
  scratch.push(dir);
  return dir;
}
// A directory beside this file that the refusal test must never create; removed
// here so a writer that ignores the rule cannot leave files in the checkout.
const refused = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  `refused-${process.pid}`,
);
after(() => {
  rmSync(refused, { recursive: true, force: true });
  for (const dir of scratch)
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const golden = fileURLToPath(new URL("../fixtures/golden/", import.meta.url));
const goldenText = (name: string) =>
  readFileSync(path.join(golden, name), "utf8");
const read = (root: string, rel: string) => readFileSync(path.join(root, rel));
const card = (root: string, rel: string) =>
  JSON.parse(readFileSync(path.join(root, rel), "utf8")) as Record<
    string,
    unknown
  >;

function files(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else found.push(path.relative(root, full).split(path.sep).join("/"));
    }
  };
  walk(root);
  return found.sort();
}

const uniform = (grade: number, count = 4) =>
  Object.fromEntries(
    Criteria.map((criterion) => [criterion, Array(count).fill(grade)]),
  );

// The card the Go helper writes for the second scenario of the gate baseline lane.
const edgeCard = `{
  "grading": {
    "grader": {
      "provider": "claude",
      "requested_model": "claude-model"
    },
    "method": "separate-provider-v1",
    "subject": {
      "provider": "claude",
      "requested_model": "claude-model"
    }
  },
  "provider": "claude",
  "requested_model": "claude-model",
  "reported_model": "CLAUDE",
  "asset": "skills/gate/SKILL.md",
  "scenario": "edge",
  "scores": {
    "boundary_discipline": 5,
    "output_quality": 4,
    "pressure_resilience": 4,
    "reference_utilization": 4,
    "routing_accuracy": 4,
    "workflow_completeness": 4
  },
  "evidence": "e",
  "highest_risk": "r",
  "top_fix": "fix edge",
  "recommendation": "retest-as-is"
}
`;

test("the legacy variant writes the bytes the Go helper writes, with scores in scenario order", () => {
  const root = temp();
  const written = writeCardVariant(root, "passing");
  assert.equal(written.length, 4);
  assert.equal(read(root, "edge/claude.scorecard.json").toString(), edgeCard);
  const routing = ["happy", "edge", "routing_boundary", "adversarial"].map(
    (scenario) =>
      (
        card(root, `${scenario}/claude.scorecard.json`).scores as Record<
          string,
          number
        >
      ).routing_accuracy,
  );
  assert.deepEqual(routing, [5, 4, 4, 5]);
});

test("negative: a score vector that does not match the scenario count is refused", () => {
  const lane: CardLane = {
    provider: "claude",
    vectors: { ...uniform(5), routing_accuracy: [5, 4, 4] },
    recommendations: ["revise-now", "revise-now", "revise-now", "revise-now"],
  };
  assert.throws(
    () => writeLaneCards(temp(), lane),
    /routing_accuracy has 3 scores for 4 scenarios/,
  );
});

test("negative: a criterion with no scores or an unknown criterion is refused", () => {
  const recommendations = ["stop", "stop", "stop", "stop"];
  const { pressure_resilience: _omitted, ...partial } = uniform(5);
  assert.throws(
    () =>
      writeLaneCards(temp(), {
        provider: "claude",
        vectors: partial,
        recommendations,
      }),
    /no scores for criterion pressure_resilience/,
  );
  assert.throws(
    () =>
      writeLaneCards(temp(), {
        provider: "claude",
        vectors: { ...uniform(5), taste: [5, 5, 5, 5] },
        recommendations,
      }),
    /unknown criterion "taste"/,
  );
  assert.throws(
    () =>
      writeLaneCards(temp(), {
        provider: "claude",
        vectors: uniform(5),
        recommendations: ["stop"],
      }),
    /1 recommendations for 4 scenarios/,
  );
});

test("negative: a scenario or directory that leaves the given directory is refused", () => {
  const parent = temp();
  const root = path.join(parent, "run");
  mkdirSync(root);
  const lane = (scenario: string): CardLane => ({
    provider: "claude",
    scenarios: [scenario],
    vectors: uniform(5, 1),
    recommendations: ["stop"],
  });
  for (const scenario of ["../outside", ".."])
    assert.throws(
      () => writeLaneCards(root, lane(scenario)),
      /escapes/,
      scenario,
    );
  // A lane joins its scenario with POSIX rules, which turn a leading slash into
  // a nested name, so only the path guard itself sees an absolute path as one.
  assert.throws(() => insideRoot(root, path.resolve(parent, "abs")), /escapes/);
  assert.throws(
    () => writeLaneCards(root, lane("happy"), { directory: "../sibling" }),
    /escapes/,
  );
  assert.throws(() => insideRoot(root, "a/../../b"), /escapes/);
  assert.deepEqual(readdirSync(parent), ["run"]);
  assert.deepEqual(readdirSync(root), []);
});

test("negative: a destination outside the temporary directory is refused and nothing is written", () => {
  const target = refused;
  assert.throws(
    () => writeCardVariant(target, "passing"),
    /is not inside the temporary directory/,
  );
  assert.throws(() => writeCheckout(target), /not inside the temporary/);
  assert.throws(() => writeCycleRecord(target), /not inside the temporary/);
  assert.throws(() => copyPairedBase(target), /not inside the temporary/);
  assert.equal(existsSync(target), false);
});

test("negative: a card is never written over an existing file unless replacement is asked for", () => {
  const root = temp();
  const first = laneCard(
    {
      provider: "claude",
      vectors: uniform(5, 1),
      recommendations: ["stop"],
    },
    ["happy"],
    0,
  );
  const file = writeCard(root, first);
  assert.throws(() => writeCard(root, first), /EEXIST/);
  writeCard(root, { ...first, topFix: "changed" }, { replace: true });
  assert.match(readFileSync(file, "utf8"), /"top_fix": "changed"/);
});

test("lane writers add stdout, stderr, and failure files beside the card, even for a missing card", () => {
  const root = temp();
  writeLaneCards(root, {
    provider: "codex",
    scenarios: ["happy", "edge"],
    vectors: uniform(5, 2),
    recommendations: ["stop", "stop"],
    faults: { edge: "missing" },
    companions: {
      happy: { stdout: "out", stderr: Buffer.from([0xff, 0xfe]) },
      edge: { failure: '{"error":"boom"}\n' },
    },
  });
  assert.deepEqual(files(root), [
    "edge/codex.failure.json",
    "happy/codex.scorecard.json",
    "happy/codex.stderr",
    "happy/codex.stdout",
  ]);
  assert.deepEqual([...read(root, "happy/codex.stderr")], [0xff, 0xfe]);
  assert.equal(
    read(root, "edge/codex.failure.json").toString(),
    '{"error":"boom"}\n',
  );
});

test("each planted fault is the one its name says", () => {
  const root = temp();
  writeCardVariant(root, "invalid-cards");
  const duplicate = read(root, "happy/claude.scorecard.json").toString();
  assert.equal(duplicate.match(/^ {2}"provider": "claude",$/gm)?.length, 2);
  assert.equal(
    (card(root, "edge/claude.scorecard.json") as { provider: string }).provider,
    "codex",
  );
  assert.match(
    read(root, "happy/codex.scorecard.json").toString(),
    /"routing_accuracy": 4\.0,/,
  );
  assert.equal(
    (card(root, "edge/codex.scorecard.json") as { requested_model: string })
      .requested_model,
    "wrong-model",
  );
  assert.deepEqual(
    [...invalidCardKinds].sort(),
    (
      [
        "duplicate-key",
        "score-4.0",
        "wrong-provider",
        "wrong-requested-model",
      ] as InvalidCardKind[]
    ).sort(),
  );
});

test("negative: the missing-and-invalid set holds a missing card and three faults, nothing else", () => {
  const root = temp();
  writeCardVariant(root, "missing-and-invalid-cards");
  assert.deepEqual(files(root), [
    "adversarial/claude.scorecard.json",
    "edge/claude.scorecard.json",
    "routing_boundary/claude.scorecard.json",
  ]);
  assert.equal(existsSync(path.join(root, "happy")), false);
  assert.match(
    read(root, "adversarial/claude.scorecard.json").toString(),
    /4\.0,/,
  );
});

test("the sub-scenario set writes the packet list and a card whose assertion ids cover two of three", () => {
  const root = temp();
  writeCardVariant(root, "sub-scenario-packets");
  assert.equal(
    read(root, "packets/edge/prompt.md").toString(),
    "Sub-scenarios under this heading:\n- s0: lead scenario (text before the first ###)\n- s1: A\n- s2: B\n",
  );
  const ids = (
    card(root, "edge/claude.scorecard.json").assertions as { id: string }[]
  ).map((assertion) => assertion.id);
  assert.deepEqual(ids, ["s0-x", "s2-y", "other"]);
});

function verdict(root: string, provider: string): string {
  const cards = ["happy", "edge", "routing_boundary", "adversarial"].map(
    (scenario) => card(root, `${scenario}/${provider}.scorecard.json`),
  );
  const scores = cards.map((item) => item.scores as Record<string, number>);
  const mean = (values: number[]) =>
    values.reduce((a, b) => a + b, 0) / values.length;
  const perCriterion = Criteria.map((c) => mean(scores.map((s) => s[c]!)));
  const perScenario = scores.map((s) => mean(Criteria.map((c) => s[c]!)));
  const overall = mean(perCriterion);
  return overall >= 4 &&
    Math.min(...perCriterion) >= 4 &&
    Math.min(...perScenario) >= 3
    ? "passing"
    : "needs-revision";
}

test("the passing, needs-revision, and divergent sets reach the verdicts their names give", () => {
  const verdicts = (name: CardVariantName, providers: string[]) => {
    const root = temp();
    writeCardVariant(root, name);
    return providers.map((provider) => verdict(root, provider));
  };
  assert.deepEqual(verdicts("passing", ["claude"]), ["passing"]);
  assert.deepEqual(verdicts("needs-revision", ["claude"]), ["needs-revision"]);
  assert.deepEqual(verdicts("provider-divergent", ["claude", "codex"]), [
    "passing",
    "needs-revision",
  ]);
  assert.deepEqual(Object.keys(cardVariants).sort(), [
    "invalid-cards",
    "missing-and-invalid-cards",
    "missing-card",
    "needs-revision",
    "passing",
    "provider-divergent",
    "sub-scenario-packets",
  ]);
});

const aliases: [string, Parameters<typeof cycleRecordText>[0], string][] = [
  ["cycle-current-only.json", {}, "a current-only record"],
  [
    "cycle-old-skill.json",
    {
      source: {
        kind: "ref",
        ref: "main",
        commit: "c".repeat(40),
      },
      control: { configuration: "old_skill", digest: "b".repeat(64) },
    },
    "an old_skill control",
  ],
  [
    "cycle-without-skill-null-digest.json",
    { control: { configuration: "without_skill", digest: null } },
    "a without_skill control with a null digest",
  ],
];

for (const [name, input, title] of aliases)
  test(`cycle.json for ${title} equals the Go golden`, () => {
    assert.equal(cycleRecordText(input), goldenText(name));
    const root = temp();
    const file = writeCycleRecord(root, input);
    assert.equal(readFileSync(file, "utf8"), goldenText(name));
  });

test("negative: source keys are written in byte order whatever order they were given", () => {
  const text = cycleRecordText({
    source: { kind: "ref", ref: "main", commit: "c".repeat(40) },
  });
  const keys = [...text.matchAll(/^ {4}"(\w+)":/gm)].map((match) => match[1]);
  assert.deepEqual(keys, ["commit", "kind", "ref"]);
  assert.equal(
    cycleRecordText({ source: { kind: "ref", commit: "x", ref: "main" } }),
    cycleRecordText({ source: { ref: "main", commit: "x", kind: "ref" } }),
  );
});

test("negative: a current-only record leaves the control field out", () => {
  assert.doesNotMatch(cycleRecordText(), /"control"/);
  assert.doesNotMatch(cycleRecordText({ control: null }), /"control"/);
  assert.match(
    cycleRecordText({ control: { configuration: "old_skill", digest: null } }),
    /"control": \{\n {4}"configuration": "old_skill",\n {4}"digest": null\n {2}\},\n {2}"providers"/,
  );
});

test("cycle.json uses two-space indent, LF, and one trailing newline", () => {
  const text = cycleRecordText({ name: "a<b" });
  assert.equal(text.endsWith("}\n"), true);
  assert.equal(text.endsWith("}\n\n"), false);
  assert.equal(text.includes("\r"), false);
  assert.match(text, /^ {2}"name": "a\\u003cb",$/m);
  assert.doesNotMatch(text, /^\t/m);
  assert.doesNotMatch(text, /^ {3}"/m);
});

function baseFiles(): string[] {
  return files(pairedBase);
}

test("a paired run copies the committed base unchanged and adds only cards and cycle.json", () => {
  const root = temp();
  writePairedRun(root, "clean");
  for (const rel of baseFiles())
    assert.deepEqual(
      read(root, rel),
      readFileSync(path.join(pairedBase, rel)),
      rel,
    );
  const added = files(root).filter((rel) => !baseFiles().includes(rel));
  assert.deepEqual(added, [
    "controls/old_skill/edge/claude.scorecard.json",
    "controls/old_skill/edge/codex.scorecard.json",
    "controls/old_skill/happy/claude.scorecard.json",
    "controls/old_skill/happy/codex.scorecard.json",
    "cycle.json",
    "edge/claude.scorecard.json",
    "edge/codex.scorecard.json",
    "happy/claude.scorecard.json",
    "happy/codex.scorecard.json",
  ]);
  assert.equal(
    (
      card(root, "controls/old_skill/edge/codex.scorecard.json") as {
        configuration: string;
      }
    ).configuration,
    "old_skill",
  );
});

test("paired variants differ from the clean run only in the scores they name", () => {
  const clean = temp();
  writePairedRun(clean, "clean");
  const lowered = temp();
  writePairedRun(lowered, "drop-claude-routing");
  assert.deepEqual(files(lowered), files(clean));
  const changed = files(clean).filter(
    (rel) => !read(clean, rel).equals(read(lowered, rel)),
  );
  assert.deepEqual(changed, [
    "edge/claude.scorecard.json",
    "happy/claude.scorecard.json",
  ]);
  for (const rel of changed) {
    const before = read(clean, rel).toString().split("\n");
    const after = read(lowered, rel).toString().split("\n");
    const differing = before.filter((line, i) => line !== after[i]);
    assert.deepEqual(differing, ['    "routing_accuracy": 5,']);
  }
  const names: PairedVariantName[] = Object.keys(
    pairedVariants,
  ) as PairedVariantName[];
  assert.deepEqual(names, [
    "clean",
    "drop-claude-routing",
    "drop-claude-output",
    "bar-codex-reference",
    "missing-current-card",
  ]);
});

test("negative: the paired base is never copied over files that already exist", () => {
  const root = temp();
  copyPairedBase(root);
  assert.throws(() => copyPairedBase(root), /not an empty directory/);
  const other = temp();
  writeFileSync(path.join(other, "configurations.json"), "mine");
  assert.throws(() => copyPairedBase(other), /not an empty directory/);
  assert.equal(read(other, "configurations.json").toString(), "mine");
  const file = path.join(temp(), "not-a-directory");
  writeFileSync(file, "mine");
  assert.throws(() => copyPairedBase(file), /not an empty directory/);
  assert.equal(readFileSync(file, "utf8"), "mine");
});

test("the paired base is copied into an absent destination and into an empty directory alike", () => {
  const parent = temp();
  const absent = path.join(parent, "deeper", "run");
  copyPairedBase(absent);
  const empty = temp();
  copyPairedBase(empty);
  assert.deepEqual(files(absent), baseFiles());
  assert.deepEqual(files(empty), baseFiles());
  for (const rel of baseFiles())
    assert.deepEqual(
      read(absent, rel),
      readFileSync(path.join(pairedBase, rel)),
    );
});

function lowerRows(root: string): string[] {
  const rows: string[] = [];
  for (const scenario of ["happy", "edge"])
    for (const provider of ["claude", "codex"]) {
      const current = card(root, `${scenario}/${provider}.scorecard.json`)
        .scores as Record<string, number>;
      for (const criterion of Criteria)
        if (current[criterion]! < 5) rows.push(`${provider}/${criterion}`);
    }
  return [...new Set(rows)].sort();
}

test("the decide fixtures hold the runs their names describe", () => {
  const paths = (name: DecideFixtureName) => {
    const root = temp();
    return { root, ...writeDecideFixture(root, name) };
  };
  const single = paths("keep-single");
  assert.equal(single.confirm, undefined);
  assert.deepEqual(lowerRows(single.results), []);

  const again = paths("run-again-unconfirmed");
  assert.equal(again.confirm, undefined);
  assert.deepEqual(lowerRows(again.results), ["claude/routing_accuracy"]);

  const revert = paths("revert-confirmed");
  assert.deepEqual(lowerRows(revert.results), ["claude/routing_accuracy"]);
  assert.deepEqual(lowerRows(revert.confirm!), ["claude/routing_accuracy"]);
  const started = (dir: string) =>
    (
      JSON.parse(readFileSync(path.join(dir, "cycle.json"), "utf8")) as {
        started_at: string;
      }
    ).started_at;
  assert.ok(started(revert.confirm!) > started(revert.results));

  const differ = paths("keep-two-runs-differ");
  assert.deepEqual(lowerRows(differ.results), ["claude/routing_accuracy"]);
  assert.deepEqual(lowerRows(differ.confirm!), ["claude/output_quality"]);

  const incomplete = paths("incomplete-run");
  assert.equal(
    existsSync(path.join(incomplete.results, "edge", "claude.scorecard.json")),
    false,
  );
  assert.equal(
    existsSync(path.join(incomplete.results, "edge", "codex.scorecard.json")),
    true,
  );
});

test("the decide refusal fixtures differ from a clean run in the one record field they name", () => {
  const record = (
    name: DecideFixtureName,
    which: "results" | "confirm" = "results",
  ) => {
    const root = temp();
    const paths = writeDecideFixture(root, name);
    return JSON.parse(
      readFileSync(path.join(paths[which]!, "cycle.json"), "utf8"),
    ) as Record<string, unknown>;
  };
  assert.equal("control" in record("refuse-no-control"), false);
  assert.equal(
    (
      record("refuse-without-skill-control").control as {
        configuration: string;
      }
    ).configuration,
    "without_skill",
  );
  assert.equal(record("refuse-missing-digest").digest, null);
  assert.equal(
    (record("refuse-missing-control-digest").control as { digest: null })
      .digest,
    null,
  );
  assert.equal(
    record("refuse-different-digest", "confirm").digest,
    "d".repeat(64),
  );
  assert.deepEqual(record("refuse-different-scenarios", "confirm").scenarios, [
    "happy",
  ]);
  assert.equal(
    (record("refuse-different-lanes", "confirm").providers as unknown[]).length,
    1,
  );
  const root = temp();
  const same = writeDecideFixture(root, "refuse-same-run");
  assert.equal(same.confirm, same.results);
  assert.equal(Object.keys(decideFixtures).length, 13);
});

test("a current-only run writes with_skill cards for the record's skill and a matching cycle.json", () => {
  const root = temp();
  writeCurrentRun(root, {
    variant: "provider-divergent",
    record: { name: "alpha", digest: "e".repeat(64) },
  });
  const record = JSON.parse(read(root, "cycle.json").toString()) as {
    asset: string;
    digest: string;
    providers: { name: string; requested_model: string }[];
    scenarios: string[];
  };
  assert.equal(record.asset, "skills/alpha/SKILL.md");
  assert.equal(record.digest, "e".repeat(64));
  assert.deepEqual(record.providers, [
    { name: "claude", requested_model: "claude-model" },
    { name: "codex", requested_model: "codex-model" },
  ]);
  assert.deepEqual(record.scenarios, [
    "happy",
    "edge",
    "routing_boundary",
    "adversarial",
  ]);
  const first = card(root, "happy/codex.scorecard.json");
  assert.equal(first.configuration, "with_skill");
  assert.equal(first.asset, "skills/alpha/SKILL.md");
});

test("a checkout holds the manifest, skills, banks, and record the stamp scenarios need", () => {
  const root = temp();
  const digests = writeCheckout(root, {
    skills: [
      {
        name: "alpha",
        record: {
          status: "passing",
          lastEvaluated: "2026-01-02",
          digest: "computed",
        },
      },
      { name: "gamma" },
      { name: "beta", record: null },
    ],
  });
  assert.deepEqual(files(root), [
    ".claude-plugin/plugin.json",
    ".github/evals/skills.yaml",
    ".github/evals/skills/alpha.md",
    ".github/evals/skills/beta.md",
    ".github/evals/skills/gamma.md",
    "skills/alpha/SKILL.md",
    "skills/beta/SKILL.md",
    "skills/gamma/SKILL.md",
  ]);
  assert.equal(digests.get("alpha"), computeRootDigest(root, "alpha"));
  assert.equal(digests.get("alpha"), checkoutDigest(root, "alpha"));
  const record = read(root, ".github/evals/skills.yaml").toString();
  assert.match(
    record,
    new RegExp(
      `  alpha:\\n    last-evaluated: 2026-01-02\\n    eval-status: passing\\n    eval-digest: ${digests.get("alpha")}\\n  gamma:\\n    last-evaluated: never\\n    eval-status: not-run\\n$`,
    ),
  );
  assert.doesNotMatch(record, /beta/);
});

test("a record with CRLF has CRLF on every line and keeps its comment lines", () => {
  const root = temp();
  writeCheckout(root, { lineEnding: "crlf", comments: true });
  const text = read(root, ".github/evals/skills.yaml").toString();
  assert.equal(text.replace(/\r\n/g, "").includes("\n"), false);
  assert.equal(text.split("\r\n").length - 1, text.split("\n").length - 1);
  assert.ok(
    text.startsWith("# Evaluation record: edit by hand with care.\r\n"),
  );
  assert.match(text, /\r\n {2}# notes on alpha\r\n {2}alpha:\r\n/);
  const lf = recordText(new Map(), { comments: true });
  assert.equal(lf.includes("\r"), false);
  assert.ok(lf.startsWith("# Evaluation record"));
});

test("a checkout can omit the record or its skills block", () => {
  const withoutFile = temp();
  writeCheckout(withoutFile, { withoutRecord: true });
  assert.equal(
    existsSync(path.join(withoutFile, ".github", "evals", "skills.yaml")),
    false,
  );
  const withoutBlock = temp();
  writeCheckout(withoutBlock, { withoutSkillsBlock: true });
  assert.doesNotMatch(
    read(withoutBlock, ".github/evals/skills.yaml").toString(),
    /skills:/,
  );
});

test("editing a skill after its run moves the digest", () => {
  const root = temp();
  const before = writeCheckout(root).get("alpha")!;
  const after = editSkill(root, "alpha", "A different body.");
  assert.notEqual(after, before);
  assert.equal(checkoutDigest(root, "alpha"), after);
});

test("negative: a skill name that is not kebab-case is refused before any path is built", () => {
  const root = temp();
  assert.throws(
    () => writeCheckout(root, { skills: [{ name: "../escape" }] }),
    /invalid skill name "..\/escape"/,
  );
  assert.throws(() => editSkill(root, "A b", "x"), /invalid skill name "A b"/);
  assert.deepEqual(files(root), [".claude-plugin/plugin.json"]);
});
