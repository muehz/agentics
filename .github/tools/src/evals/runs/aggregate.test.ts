import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { renameSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, test } from "node:test";
import { canonicalTmpdir } from "../compare/testing/tmp.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { AssetKind, MaxNormalizedScorecardBytes } from "../results/kind.ts";
import {
  Criteria,
  marshalNormalizedScorecard,
  type Scorecard,
} from "../results/scorecard.ts";
import { testScorecard, writeScorecardFile } from "../results/testing.ts";
import { openRoot, type Root } from "../storage/root.ts";
import { memoryRoot, type Tree } from "../storage/testing.ts";
import {
  loadAggregateLeaf,
  openSubRoot,
  type AggregateHooks,
} from "./aggregate.ts";
import { loadAggregateRun } from "./configuration-reader.ts";

const sha = (data: Uint8Array | string) =>
  createHash("sha256").update(data).digest("hex");
const bytes = (text: string) => Buffer.from(text);
const citation = (quote = "answer") =>
  JSON.stringify({ turn: 1, quote, reason: "r" });

const hooks: AggregateHooks = {
  kindForAsset: () => AssetKind.Skill,
  validAsset: () => true,
  extractOutput: (_provider, raw) => ({ final: raw, warnings: [] }),
};

const card = (overrides: Partial<Scorecard> = {}) =>
  marshalNormalizedScorecard(testScorecard(overrides));

const separateGrading: NonNullable<Scorecard["grading"]> = {
  method: "separate-provider-v1",
  subject: { provider: "codex", requested_model: "codex-model" },
  grader: { provider: "claude", requested_model: "grader" },
};

const RESULTS = join("out", "runs", "with_skill");
const diagPath = (scenario: string, provider = "codex") =>
  join(RESULTS, scenario, `${provider}.scorecard.json`);

/** Loads in manifest mode under `with_skill/` of a memory root. */
function manifest(
  tree: Tree,
  scenarios: string[],
  options: {
    providers?: string[];
    asset?: string;
    configuration?: string;
    models?: Record<string, string> | null;
    reader?: AggregateHooks;
    wrap?: (root: Root) => Root;
  } = {},
) {
  const prefixed: Tree = {};
  for (const [name, value] of Object.entries(tree))
    prefixed[`with_skill/${name}`] = value;
  return loadAggregateLeaf(
    options.reader ?? hooks,
    RESULTS,
    scenarios,
    options.providers ?? ["codex"],
    options.asset ?? "",
    options.configuration ?? "",
    options.models ?? null,
    (options.wrap ?? ((root) => root))(memoryRoot(prefixed)),
    "with_skill",
  );
}

/**
 * Wraps a root so that every method delegates to it and each file it opens is
 * counted by its path with slashes: the card view resolves names through the
 * parent, and Windows passes native separators. An open that fails counts
 * nothing. The wrapper leaves `openRoot` out, so a card view resolves through
 * it. A path in `later` serves the bytes of that tree on every open after its
 * first, as a file rewritten once its first handle closed would; a memory tree
 * cannot be rewritten in place, so a second tree holds the second versions.
 */
function counting(later: Tree = {}) {
  const opens = new Map<string, number>();
  const second = memoryRoot(later);
  const wrap = (inner: Root): Root => ({
    open: async (name, flags) => {
      const key = name.replaceAll("\\", "/");
      const reopened = Object.hasOwn(later, key) && opens.has(key);
      const file = await (reopened ? second : inner).open(name, flags);
      opens.set(key, (opens.get(key) ?? 0) + 1);
      return file;
    },
    lstat: (name) => inner.lstat(name),
    stat: (name) => inner.stat(name),
    readDir: (name, options) => inner.readDir(name, options),
    readlink: (name) => inner.readlink(name),
    close: () => inner.close(),
  });
  return { opens, wrap };
}

// ---- an observed card with retained evidence, review, and adjudication ----

/** Builds the retained files of an observed `happy` card for codex. */
function observed(decision: string, adjudication = false): Tree {
  const bank = bytes("## happy\nAssertions:\n- **a:** exact\n- **b:** other\n");
  const files: Record<string, Buffer> = {
    "observation.rubric.md": bytes("rubric"),
    "observation.bank.md": bank,
    "observation.inputs.json": bytes("{}"),
    "codex.turn-001.stdout": bytes("answer text"),
  };
  files["observation.case.json"] = bytes(
    JSON.stringify({
      version: 1,
      asset: "skills/x/SKILL.md",
      scenario: "happy",
      bank_sha256: sha(bank),
      files: [],
      turns: ["do"],
      assertions: [
        { id: "a", text: "exact" },
        { id: "b", text: "other" },
      ],
    }),
  );
  files["codex.transcript.json"] = bytes(
    JSON.stringify({
      version: 1,
      provider: "codex",
      requested_model: "codex-model",
      configuration: "with_skill",
      asset: "skills/x/SKILL.md",
      scenario: "happy",
      inputs_sha256: sha("{}"),
      bank_sha256: sha(bank),
      turns: [
        {
          user: "do",
          assistant: "answer text",
          raw_output: "answer text",
          duration_ms: 5,
        },
      ],
      case_sha256: sha(files["observation.case.json"]),
    }),
  );
  const cardBytes = card({
    assertions: [
      { id: "a", text: "exact", passed: true, evidence: citation() },
      { id: "b", text: "other", passed: false, evidence: citation() },
    ],
    observation: {
      rubric_sha256: sha(files["observation.rubric.md"]!),
      inputs_sha256: sha(files["observation.inputs.json"]!),
      case_sha256: sha(files["observation.case.json"]),
      transcript_sha256: sha(files["codex.transcript.json"]),
      bank_sha256: sha(bank),
    },
  });
  files["codex.scorecard.json"] = cardBytes;
  files["codex.prompt.txt"] = bytes("prompt");
  files["codex.stdout"] = bytes("stdout");
  files["codex.review.json"] = bytes(
    JSON.stringify({
      version: 1,
      scorecard_sha256: sha(cardBytes),
      grader_prompt_sha256: sha("prompt"),
      grader_stdout_sha256: sha("stdout"),
      reviewer: "rev",
      reviewer_kind: "human",
      independent: true,
      decision,
      summary: "ok",
      assertions: [
        { id: "a", passed: true, reason: "r" },
        { id: "b", passed: false, reason: "r" },
      ],
    }),
  );
  if (adjudication)
    files["codex.adjudication.json"] = bytes(
      JSON.stringify({
        version: 1,
        scorecard_sha256: sha(cardBytes),
        grader_prompt_sha256: sha("prompt"),
        grader_stdout_sha256: sha("stdout"),
        source_review_sha256: sha(files["codex.review.json"]),
        reviewer: "adj",
        reviewer_kind: "human",
        independent: true,
        summary: "fixed",
        assertions: [
          { id: "a", passed: false, reason: "r", evidence: citation() },
          { id: "b", passed: true, reason: "r", evidence: citation() },
        ],
      }),
    );
  const tree: Tree = {};
  for (const [name, data] of Object.entries(files))
    tree[`happy/${name}`] = data;
  return tree;
}

describe("manifest mode", () => {
  test("a retained rubric gap survives alongside read diagnostics and leaves no scored scenario", async () => {
    const { leaf, error } = await manifest(
      {
        "happy/codex.scorecard.json": card({
          rubricCheck: {
            version: 1,
            unit: "scenario",
            reads: "unobserved",
            records: {},
            gaps: Criteria.map((criterion) => ({
              criterion,
              code: "missing_criterion",
            })),
          },
        }),
        "edge/codex.scorecard.json": card({
          scenario: "edge",
          provider: "claude",
        }),
      },
      ["happy", "edge"],
    );
    assert.equal(error, null);
    const lane = leaf.Lanes[0]!;
    assert.deepEqual(lane.Missing, ["edge"]);
    assert.deepEqual(lane.Unscored, ["happy"]);
    assert.equal(lane.N, 0);
    assert.equal(lane.Verdict, "error");
    assert.equal(leaf.Cards.codex!.happy!.scores.routing_accuracy, 5);
    assert.deepEqual(lane.Diagnostics, [
      `${diagPath("edge")}: provider "claude" does not match expected provider "codex"`,
      "happy: rubric gap routing_accuracy (missing_criterion)",
    ]);
  });

  test("an empty card cannot hide missing delivery proof, while a historical rubric remains readable", async () => {
    const { leaf, error } = await manifest(
      {
        "happy/codex.scorecard.json": card(),
        "packets/happy/_eval/subject-input.md": bytes(
          "%% scenario happy\n%% case\nCheck.\n",
        ),
        "packets/happy/_eval/bank.md": bytes(
          "## happy\nAssertions:\n- **H-1:** Required.\n",
        ),
        "edge/codex.scorecard.json": card({ scenario: "edge" }),
      },
      ["happy", "edge"],
    );
    assert.equal(error, null);
    const lane = leaf.Lanes[0]!;
    assert.equal(lane.N, 1);
    assert.equal(lane.Verdict, "error");
    assert.deepEqual(lane.ScenarioOveralls, [5]);
    assert.equal(lane.InvalidAssertions, undefined);
    assert.equal(lane.AssertionGaps?.[0]?.Scenario, "happy");
    assert.match(lane.AssertionGaps?.[0]?.Reason ?? "", /delivery/);
    assert.equal(leaf.Validity?.codex?.edge, undefined);
  });

  test("cards omitting grading are rejected at parse time while keeping accepted and excluded evidence", async () => {
    const betaGrading: NonNullable<Scorecard["grading"]> = {
      method: "separate-provider-v1",
      subject: { provider: "codex", requested_model: "codex-model" },
      grader: { provider: "codex", requested_model: "codex-model" },
    };
    const { leaf, errors, error } = await manifest(
      {
        ...observed("rejected", true),
        "alpha/codex.scorecard.json": card({
          scenario: "alpha",
          grading: undefined,
        }),
        "beta/codex.scorecard.json": card({
          scenario: "beta",
          grading: betaGrading,
        }),
      },
      ["happy", "alpha", "beta"],
    );

    assert.equal(error, null);
    assert.deepEqual(errors, []);
    assert.equal(leaf.Cards.codex!.alpha, undefined);
    assert.deepEqual(leaf.Cards.codex!.beta!.grading, betaGrading);
    assert.equal(leaf.Lanes.length, 1);
    assert.deepEqual(leaf.Lanes[0]!.Missing, ["happy", "alpha"]);
    assert.ok(
      leaf.Lanes[0]!.Diagnostics?.some((d) =>
        /alpha.*grading.*separate-provider-v1/.test(d),
      ),
      JSON.stringify(leaf.Lanes[0]!.Diagnostics),
    );
    const excluded = leaf.ExcludedCards.codex!.happy!;
    assert.ok(excluded.Card.observation);
    assert.equal(excluded.Diagnostic, "semantic review rejected");
    assert.equal(excluded.Adjudication?.reviewer, "adj");
  });

  test("accepted cards aggregate into one lane per provider in provider order", async () => {
    const { leaf, errors, error } = await manifest(
      {
        "alpha/codex.scorecard.json": card({ scenario: "alpha" }),
        "beta/codex.scorecard.json": card({ scenario: "beta" }),
        "alpha/claude.scorecard.json": card({
          scenario: "alpha",
          provider: "claude",
          requestedModel: "claude-model",
        }),
      },
      ["alpha", "beta"],
      { providers: ["codex", "claude"] },
    );
    assert.equal(error, null);
    assert.deepEqual(errors, []);
    assert.deepEqual(
      leaf.Lanes.map((l) => [l.Provider, l.N, l.RequestedModel, l.Verdict]),
      [
        ["codex", 2, "codex-model", "passing"],
        ["claude", 1, "claude-model", "passing"],
      ],
    );
    assert.deepEqual(leaf.Lanes[1]!.Missing, ["beta"]);
    assert.equal(leaf.Lanes[0]!.Missing, null);
    assert.equal(leaf.Lanes[0]!.Diagnostics, null);
    assert.deepEqual(Object.keys(leaf.Cards.codex!), ["alpha", "beta"]);
    assert.equal(leaf.Cards.claude!.alpha!.provider, "claude");
    assert.deepEqual(leaf.ExcludedCards, { codex: {}, claude: {} });
  });

  test("negative: a provider and a scenario named __proto__ stay own keys", async () => {
    const { leaf, error } = await manifest(
      {
        "__proto__/__proto__.scorecard.json": card({
          scenario: "__proto__",
          provider: "__proto__",
        }),
      },
      ["__proto__"],
      { providers: ["__proto__"] },
    );
    assert.equal(error, null);
    assert.deepEqual(Object.keys(leaf.Cards), ["__proto__"]);
    assert.deepEqual(Object.keys(leaf.Cards["__proto__"]!), ["__proto__"]);
    assert.deepEqual(Object.keys(leaf.ExcludedCards), ["__proto__"]);
    assert.equal(leaf.Lanes[0]!.N, 1);
  });

  test("negative: a card with another requested_model counts as missing", async () => {
    const { leaf, error } = await manifest(
      {
        "alpha/codex.scorecard.json": card({
          scenario: "alpha",
          configuration: "with_skill",
        }),
        "beta/codex.scorecard.json": card({
          scenario: "beta",
          configuration: "with_skill",
          requestedModel: "other",
        }),
      },
      ["alpha", "beta"],
      { configuration: "with_skill", models: { codex: "codex-model" } },
    );
    assert.equal(error, null);
    const lane = leaf.Lanes[0]!;
    assert.equal(lane.N, 1);
    assert.deepEqual(lane.Missing, ["beta"]);
    assert.deepEqual(lane.Diagnostics, [
      `${diagPath("beta")}: configuration/requested_model mismatch: got "with_skill"/"other", want "with_skill"/"codex-model"`,
    ]);
    assert.deepEqual(Object.keys(leaf.Cards.codex!), ["alpha"]);
  });

  test("negative: a card of another configuration counts as missing", async () => {
    const { leaf } = await manifest(
      {
        "alpha/codex.scorecard.json": card({
          scenario: "alpha",
          configuration: "without_skill",
        }),
      },
      ["alpha"],
      { configuration: "with_skill", models: { codex: "codex-model" } },
    );
    assert.deepEqual(leaf.Lanes[0]!.Diagnostics, [
      `${diagPath("alpha")}: configuration/requested_model mismatch: got "without_skill"/"codex-model", want "with_skill"/"codex-model"`,
    ]);
  });

  test("negative: a provider without a pinned model expects an empty requested_model", async () => {
    const { leaf } = await manifest(
      {
        "alpha/codex.scorecard.json": card({
          scenario: "alpha",
          configuration: "with_skill",
        }),
      },
      ["alpha"],
      { configuration: "with_skill", models: { claude: "codex-model" } },
    );
    assert.deepEqual(leaf.Lanes[0]!.Diagnostics, [
      `${diagPath("alpha")}: configuration/requested_model mismatch: got "with_skill"/"codex-model", want "with_skill"/""`,
    ]);
  });

  test("negative: a card whose requested_model differs from the lane counts as missing", async () => {
    const { leaf, error } = await manifest(
      {
        "alpha/codex.scorecard.json": card({ scenario: "alpha" }),
        "beta/codex.scorecard.json": card({
          scenario: "beta",
          requestedModel: "second-model",
        }),
      },
      ["alpha", "beta"],
    );
    assert.equal(error, null);
    const lane = leaf.Lanes[0]!;
    assert.equal(lane.N, 1);
    assert.equal(lane.RequestedModel, "codex-model");
    assert.deepEqual(lane.Missing, ["beta"]);
    assert.deepEqual(lane.Diagnostics, [
      `${diagPath("beta")}: requested_model "second-model" does not match lane requested_model "codex-model"`,
    ]);
  });

  test("negative: invalid and unreadable cards are missing, and only read failures join the error", async () => {
    const duplicate = Buffer.from(
      card({ scenario: "dup" })
        .toString()
        .replace('"top_fix": "fix",', '"top_fix": "fix",\n  "top_fix": "fix",'),
    );
    const decimal = Buffer.from(
      card({ scenario: "decimal" })
        .toString()
        .replace('"output_quality": 5', '"output_quality": 4.0'),
    );
    const { leaf, errors, error } = await manifest(
      {
        "foreign/codex.scorecard.json": card({
          scenario: "foreign",
          provider: "claude",
        }),
        "decimal/codex.scorecard.json": decimal,
        "dup/codex.scorecard.json": duplicate,
        "unreadable/codex.scorecard.json": "dir",
        "valid/codex.scorecard.json": card({ scenario: "valid" }),
      },
      ["foreign", "decimal", "absent", "dup", "unreadable", "valid"],
    );
    const lane = leaf.Lanes[0]!;
    assert.equal(lane.N, 1);
    assert.deepEqual(lane.Missing, [
      "foreign",
      "decimal",
      "absent",
      "dup",
      "unreadable",
    ]);
    const unreadable = `${diagPath("unreadable")}: packet input with_skill/unreadable/codex.scorecard.json is not a regular file`;
    assert.deepEqual(lane.Diagnostics, [
      `${diagPath("foreign")}: provider "claude" does not match expected provider "codex"`,
      `${diagPath("decimal")}: scores.output_quality = 4.0, want an integer`,
      `${diagPath("dup")}: invalid JSON: duplicate JSON property "top_fix"`,
      unreadable,
    ]);
    assert.deepEqual(
      errors.map((e) => e.message),
      [unreadable],
    );
    assert.equal(error?.message, unreadable);
  });

  test("negative: read errors join in cell order across providers", async () => {
    const { errors, error } = await manifest(
      {
        "alpha/codex.scorecard.json": "dir",
        "beta/codex.scorecard.json": "dir",
        "alpha/claude.scorecard.json": "dir",
      },
      ["alpha", "beta"],
      { providers: ["codex", "claude"] },
    );
    const expected = [
      [diagPath("alpha"), "with_skill/alpha/codex.scorecard.json"],
      [diagPath("beta"), "with_skill/beta/codex.scorecard.json"],
      [diagPath("alpha", "claude"), "with_skill/alpha/claude.scorecard.json"],
    ].map(
      ([file, rel]) => `${file}: packet input ${rel} is not a regular file`,
    );
    assert.deepEqual(
      errors.map((e) => e.message),
      expected,
    );
    assert.ok(error instanceof AggregateError);
    assert.equal(error.message, expected.join("\n"));
    assert.deepEqual(error.errors, errors);
  });

  // oracle: TestAggregateReadErrorsRetainOtherObservations
  test("negative: an unreadable or oversized card keeps every other card, and each read error joins", async () => {
    const scenarios = ["happy", "edge", "adversarial"];
    const providers = ["codex", "claude"];
    const bad = diagPath("edge");
    const secondBad = diagPath("edge", "claude");
    for (const [kind, value, reason] of [
      [
        "unreadable",
        "dir",
        "packet input with_skill/edge/codex.scorecard.json is not a regular file",
      ],
      [
        "oversized",
        Buffer.alloc(MaxNormalizedScorecardBytes + 1, 32),
        `read with_skill/edge/codex.scorecard.json: input exceeds ${MaxNormalizedScorecardBytes}-byte limit`,
      ],
    ] as const) {
      const tree: Tree = {};
      for (const s of scenarios)
        for (const p of providers)
          tree[`${s}/${p}.scorecard.json`] = card({ scenario: s, provider: p });
      tree["edge/codex.scorecard.json"] = value;
      const first = await manifest(tree, scenarios, { providers });
      assert.equal(first.error?.message, `${bad}: ${reason}`, kind);
      assert.equal(first.leaf.Lanes.length, 2, kind);
      assert.deepEqual(
        Object.keys(first.leaf.Cards.codex!),
        ["happy", "adversarial"],
        kind,
      );
      assert.deepEqual(Object.keys(first.leaf.Cards.claude!), scenarios, kind);
      assert.deepEqual(first.leaf.Lanes[0]!.Missing, ["edge"], kind);
      assert.deepEqual(
        first.leaf.Lanes[0]!.Diagnostics,
        [`${bad}: ${reason}`],
        kind,
      );

      tree["edge/claude.scorecard.json"] = "dir";
      const second = await manifest(tree, scenarios, { providers });
      assert.deepEqual(
        second.errors.map((e) => e.message),
        [
          `${bad}: ${reason}`,
          `${secondBad}: packet input with_skill/edge/claude.scorecard.json is not a regular file`,
        ],
        kind,
      );
      assert.deepEqual(
        Object.keys(second.leaf.Cards.codex!),
        ["happy", "adversarial"],
        kind,
      );
      assert.deepEqual(
        Object.keys(second.leaf.Cards.claude!),
        ["happy", "adversarial"],
        kind,
      );
    }
  });

  // oracle: TestNormalizedCardReadersEnforceExactLimit
  test("negative: a card of exactly the normalized bound is read, and one byte more is refused", async () => {
    const base = card({ highestRisk: "" }).length;
    const exact = card({
      highestRisk: "x".repeat(MaxNormalizedScorecardBytes - base),
    });
    assert.equal(exact.length, MaxNormalizedScorecardBytes);
    const at = await manifest({ "happy/codex.scorecard.json": exact }, [
      "happy",
    ]);
    assert.equal(at.error, null);
    assert.equal(at.leaf.Lanes[0]!.N, 1);
    // A trailing space keeps the JSON valid, so only the byte bound refuses it.
    const over = await manifest(
      { "happy/codex.scorecard.json": Buffer.concat([exact, bytes(" ")]) },
      ["happy"],
    );
    assert.equal(
      over.error?.message,
      `${diagPath("happy")}: read with_skill/happy/codex.scorecard.json: input exceeds ${MaxNormalizedScorecardBytes}-byte limit`,
    );
    assert.equal(over.leaf.Lanes[0]!.N, 0);
  });

  test("negative: a missing card or directory adds no diagnostic and no error", async () => {
    const { leaf, errors, error } = await manifest({}, ["alpha", "beta"]);
    const lane = leaf.Lanes[0]!;
    assert.deepEqual(lane.Missing, ["alpha", "beta"]);
    assert.equal(lane.Diagnostics, null);
    assert.equal(lane.Verdict, "error");
    assert.equal(lane.N, 0);
    assert.deepEqual(errors, []);
    assert.equal(error, null);
    assert.deepEqual(leaf.Cards, { codex: {} });
  });

  test("no providers yield no lanes and empty card maps", async () => {
    const { leaf, error } = await manifest({}, ["alpha"], { providers: [] });
    assert.deepEqual(leaf, { Lanes: [], Cards: {}, ExcludedCards: {} });
    assert.equal(error, null);
  });

  test("negative: the first accepted card fixes the expected asset across providers, and the lane model resets per provider", async () => {
    const { leaf } = await manifest(
      {
        "alpha/codex.scorecard.json": card({ scenario: "alpha" }),
        "alpha/claude.scorecard.json": card({
          scenario: "alpha",
          provider: "claude",
          asset: "skills/y/SKILL.md",
        }),
        "beta/claude.scorecard.json": card({
          scenario: "beta",
          provider: "claude",
          requestedModel: "claude-model",
        }),
      },
      ["alpha", "beta"],
      { providers: ["codex", "claude"] },
    );
    const claude = leaf.Lanes[1]!;
    assert.deepEqual(claude.Diagnostics, [
      `${diagPath("alpha", "claude")}: asset "skills/y/SKILL.md" does not match expected asset "skills/x/SKILL.md"`,
    ]);
    assert.equal(claude.N, 1);
    assert.equal(claude.RequestedModel, "claude-model");
  });

  test("a given expected asset is enforced from the first card", async () => {
    const { leaf } = await manifest(
      { "alpha/codex.scorecard.json": card({ scenario: "alpha" }) },
      ["alpha"],
      { asset: "skills/z/SKILL.md" },
    );
    assert.deepEqual(leaf.Lanes[0]!.Diagnostics, [
      `${diagPath("alpha")}: asset "skills/x/SKILL.md" does not match expected asset "skills/z/SKILL.md"`,
    ]);
  });

  test("an observed card with an accepted review counts", async () => {
    const { leaf } = await manifest(observed("accepted"), ["happy"]);
    const lane = leaf.Lanes[0]!;
    assert.equal(lane.N, 1);
    assert.equal(lane.Missing, null);
    assert.deepEqual(lane.Assertions, { Passed: 1, Total: 2 });
    assert.deepEqual(lane.AdjudicatedAssertions, { Passed: 0, Total: 0 });
    assert.deepEqual(leaf.ExcludedCards, { codex: {} });
  });

  test("a verified observation remains scoreable alongside a separate model grade", async () => {
    const { leaf, error } = await manifest(
      {
        ...observed("accepted"),
        "edge/codex.scorecard.json": card({
          scenario: "edge",
          grading: separateGrading,
        }),
      },
      ["happy", "edge"],
    );
    assert.equal(error, null);
    const lane = leaf.Lanes[0]!;
    assert.equal(lane.N, 2);
    assert.equal(lane.Overall, 5);
    assert.equal(lane.Missing, null);
    assert.deepEqual(lane.Assertions, { Passed: 1, Total: 2 });
    assert.ok(leaf.Cards.codex!.happy!.observation);
  });

  test("negative: an observed card with a rejected review is excluded and kept", async () => {
    const { leaf, error } = await manifest(observed("rejected"), ["happy"]);
    const lane = leaf.Lanes[0]!;
    assert.equal(error, null);
    assert.equal(lane.N, 0);
    assert.deepEqual(lane.Missing, ["happy"]);
    assert.deepEqual(lane.Diagnostics, [
      `${diagPath("happy")}: semantic review rejected`,
    ]);
    assert.deepEqual(leaf.Cards, { codex: {} });
    const excluded = leaf.ExcludedCards.codex!.happy!;
    assert.equal(excluded.Diagnostic, "semantic review rejected");
    assert.equal(excluded.Card.scenario, "happy");
    assert.equal(excluded.Adjudication, null);
    assert.equal(excluded.AdjudicationDiagnostic, "");
    assert.deepEqual(lane.AdjudicatedAssertions, { Passed: 0, Total: 0 });
  });

  test("negative: adjudicated assertion counts accumulate only from excluded cards", async () => {
    const { leaf } = await manifest(observed("rejected", true), ["happy"]);
    const lane = leaf.Lanes[0]!;
    const excluded = leaf.ExcludedCards.codex!.happy!;
    assert.equal(excluded.Adjudication?.reviewer, "adj");
    assert.deepEqual(lane.AdjudicatedAssertions, { Passed: 1, Total: 2 });
    assert.deepEqual(lane.Assertions, { Passed: 0, Total: 0 });
    assert.deepEqual(lane.Diagnostics, [
      `${diagPath("happy")}: semantic review rejected`,
    ]);
  });

  test("negative: an adjudication that fails to load adds its own diagnostic", async () => {
    const tree = observed("unresolved", true);
    const { leaf } = await manifest(tree, ["happy"]);
    const excluded = leaf.ExcludedCards.codex!.happy!;
    const cause =
      "assertion adjudication requires explicitly rejected source review";
    assert.equal(excluded.Diagnostic, "semantic review unresolved");
    assert.equal(excluded.Adjudication, null);
    assert.equal(excluded.AdjudicationDiagnostic, cause);
    assert.deepEqual(leaf.Lanes[0]!.Diagnostics, [
      `${diagPath("happy")}: semantic review unresolved`,
      `${diagPath("happy")}: adjudication: ${cause}`,
    ]);
    assert.deepEqual(leaf.Lanes[0]!.AdjudicatedAssertions, {
      Passed: 0,
      Total: 0,
    });
  });

  test("negative: an excluded first card still pins the lane model and the asset", async () => {
    const { leaf } = await manifest(
      {
        ...observed("rejected"),
        "later/codex.scorecard.json": card({
          scenario: "later",
          requestedModel: "second-model",
        }),
        "other/codex.scorecard.json": card({
          scenario: "other",
          asset: "skills/y/SKILL.md",
        }),
      },
      ["happy", "later", "other"],
    );
    assert.deepEqual(leaf.Lanes[0]!.Diagnostics, [
      `${diagPath("happy")}: semantic review rejected`,
      `${diagPath("later")}: requested_model "second-model" does not match lane requested_model "codex-model"`,
      `${diagPath("other")}: asset "skills/y/SKILL.md" does not match expected asset "skills/x/SKILL.md"`,
    ]);
  });

  test("negative: a failed retained-evidence check comes before the model checks", async () => {
    const tree = observed("accepted");
    tree["happy/observation.rubric.md"] = bytes("changed");
    const { leaf } = await manifest(tree, ["happy"], {
      configuration: "with_skill",
      models: { codex: "codex-model" },
    });
    assert.deepEqual(leaf.Lanes[0]!.Diagnostics, [
      `${diagPath("happy")}: observation rubric digest mismatch`,
    ]);
  });

  describe("review stages stay lazy", () => {
    const happy = (name: string) => `with_skill/happy/${name}`;

    test("an accepted observed card never opens its adjudication file", async () => {
      const { opens, wrap } = counting();
      const { leaf, error } = await manifest(
        observed("accepted", true),
        ["happy"],
        { wrap },
      );
      assert.equal(error, null);
      assert.equal(leaf.Lanes[0]!.N, 1);
      assert.equal(opens.get(happy("codex.adjudication.json")), undefined);
      assert.equal(opens.get(happy("codex.review.json")), 1);
    });

    test("a model mismatch on an observed card opens no review file", async () => {
      const { opens, wrap } = counting();
      const { leaf, error } = await manifest(observed("rejected"), ["happy"], {
        configuration: "with_skill",
        models: { codex: "other-model" },
        wrap,
      });
      assert.equal(error, null);
      assert.deepEqual(leaf.Lanes[0]!.Diagnostics, [
        `${diagPath("happy")}: configuration/requested_model mismatch: got "with_skill"/"codex-model", want "with_skill"/"other-model"`,
      ]);
      for (const name of ["review.json", "prompt.txt", "stdout"])
        assert.equal(opens.get(happy(`codex.${name}`)), undefined, name);
    });

    test("a card without a binding opens no review file", async () => {
      const { opens, wrap } = counting();
      const { leaf, error } = await manifest(
        {
          "happy/codex.scorecard.json": card({ scenario: "happy" }),
          "happy/codex.review.json": bytes('{"decision":"rejected"}'),
        },
        ["happy"],
        { wrap },
      );
      assert.equal(error, null);
      assert.equal(leaf.Lanes[0]!.N, 1);
      assert.equal(opens.get(happy("codex.review.json")), undefined);
    });

    test("an excluded card without an adjudication file reads each file once", async () => {
      const { opens, wrap } = counting();
      const { leaf } = await manifest(observed("rejected"), ["happy"], {
        wrap,
      });
      assert.equal(leaf.ExcludedCards.codex!.happy!.Adjudication, null);
      for (const name of [
        "observation.rubric.md",
        "observation.case.json",
        "observation.bank.md",
        "observation.inputs.json",
        "codex.transcript.json",
        "codex.turn-001.stdout",
        "codex.review.json",
        "codex.prompt.txt",
        "codex.stdout",
      ])
        assert.equal(opens.get(happy(name)), 1, name);
      assert.equal(opens.get(happy("codex.adjudication.json")), undefined);
    });

    const evidence = [
      "observation.rubric.md",
      "observation.case.json",
      "observation.bank.md",
      "observation.inputs.json",
      "codex.transcript.json",
      "codex.turn-001.stdout",
      "codex.review.json",
      "codex.prompt.txt",
      "codex.stdout",
      "codex.adjudication.json",
    ];

    test("one excluded card: the observation set and the review are each read once, and an adjudication is judged against the same review that excluded the card", async () => {
      const second = observed("accepted", true);
      const { opens, wrap } = counting({
        [happy("codex.review.json")]: second["happy/codex.review.json"]!,
        [happy("observation.rubric.md")]: bytes("changed"),
      });
      const { leaf, error } = await manifest(
        observed("rejected", true),
        ["happy"],
        { wrap },
      );
      assert.equal(error, null);
      const lane = leaf.Lanes[0]!;
      const excluded = leaf.ExcludedCards.codex!.happy!;
      assert.equal(excluded.Diagnostic, "semantic review rejected");
      assert.equal(excluded.AdjudicationDiagnostic, "");
      assert.equal(excluded.Adjudication?.reviewer, "adj");
      assert.deepEqual(lane.Diagnostics, [
        `${diagPath("happy")}: semantic review rejected`,
      ]);
      assert.deepEqual(lane.AdjudicatedAssertions, { Passed: 1, Total: 2 });
      for (const name of evidence)
        assert.equal(opens.get(happy(name)), 1, name);
    });

    test("an excluded card with an adjudication opens each evidence file once", async () => {
      const { opens, wrap } = counting();
      const { leaf } = await manifest(observed("rejected", true), ["happy"], {
        wrap,
      });
      assert.equal(
        leaf.ExcludedCards.codex!.happy!.Adjudication?.reviewer,
        "adj",
      );
      for (const name of evidence)
        assert.equal(opens.get(happy(name)), 1, name);
    });
  });

  test("negative: bounded scenario sub-root cache closes evicted roots before opening new ones", async () => {
    const scenarios = Array.from({ length: 24 }, (_, i) => `s${i}`);
    const providers = ["codex", "claude"];
    const tree: Tree = {};
    for (const s of scenarios) {
      tree[`${s}/codex.scorecard.json`] = card({ scenario: s });
      tree[`${s}/claude.scorecard.json`] = card({
        scenario: s,
        provider: "claude",
        requestedModel: "claude-model",
      });
    }

    const runTracked = async (
      scenarioList: string[],
      options: { maxHandles: number; failFirstClose?: boolean },
    ) => {
      let activeOpen = 0;
      let peakOpen = 0;
      let totalOpened = 0;
      let totalClosed = 0;
      let closedCount = 0;
      const wrap = (inner: Root): Root => ({
        open: (name, flags) => inner.open(name, flags),
        lstat: (name) => inner.lstat(name),
        stat: (name) => inner.stat(name),
        readDir: (name, opts) => inner.readDir(name, opts),
        readlink: (name) => inner.readlink(name),
        openRoot: async (name) => {
          if (activeOpen >= options.maxHandles) {
            throw new Error(
              `EMFILE: open sub-root limit ${options.maxHandles} exceeded for ${name}`,
            );
          }
          const sub = await openSubRoot(inner, name.replaceAll("\\", "/"));
          activeOpen++;
          totalOpened++;
          if (activeOpen > peakOpen) peakOpen = activeOpen;
          let closed = false;
          return {
            ...sub,
            close: async () => {
              if (closed) return;
              closed = true;
              activeOpen--;
              totalClosed++;
              closedCount++;
              await sub.close();
              if (options.failFirstClose && closedCount === 1) {
                throw new Error("simulated close error");
              }
            },
          };
        },
        close: () => inner.close(),
      });
      const result = await manifest(tree, scenarioList, { providers, wrap });
      return { result, activeOpen, peakOpen, totalOpened, totalClosed };
    };

    // Under a strict 16-handle limit, all 24 scenarios x 2 providers succeed
    // because idle roots are evicted and closed before opening new ones, even
    // when an evicted handle's close() rejects.
    const bounded = await runTracked(scenarios, {
      maxHandles: 16,
      failFirstClose: true,
    });
    assert.equal(bounded.result.error, null);
    assert.equal(bounded.result.leaf.Lanes[0]!.N, 24);
    assert.equal(bounded.result.leaf.Lanes[1]!.N, 24);
    assert.equal(bounded.result.leaf.Lanes[0]!.Diagnostics, null);
    assert.equal(bounded.result.leaf.Lanes[1]!.Diagnostics, null);
    assert.equal(bounded.peakOpen, 16);
    assert.equal(bounded.activeOpen, 0);
    assert.equal(bounded.totalClosed, bounded.totalOpened);
    assert.ok(bounded.totalOpened > 24);

    // Within the bound, each scenario sub-root is opened once and reused across providers.
    const reused = await runTracked(scenarios.slice(0, 4), { maxHandles: 16 });
    assert.equal(reused.result.error, null);
    assert.equal(reused.result.leaf.Lanes[0]!.N, 4);
    assert.equal(reused.result.leaf.Lanes[1]!.N, 4);
    assert.equal(reused.totalOpened, 4);
    assert.equal(reused.peakOpen, 4);
    assert.equal(reused.totalClosed, 4);
    assert.equal(reused.activeOpen, 0);
  });
});

describe("card root view", () => {
  const parent = () =>
    memoryRoot({ "run/s/a.txt": bytes("a"), "run/b.txt": bytes("b") });

  test("names resolve inside the directory", async () => {
    const view = await openSubRoot(parent(), "run/s");
    assert.deepEqual(await view.readDir("."), [
      { name: "a.txt", isDirectory: false },
    ]);
    assert.ok((await view.lstat("a.txt")).isFile());
  });

  test("negative: a listing limit reaches the parent through the view", async () => {
    const view = await openSubRoot(
      memoryRoot({
        "run/s/a.txt": bytes("a"),
        "run/s/b.txt": bytes("b"),
        "run/s/c.txt": bytes("c"),
      }),
      "run/s",
    );
    assert.equal((await view.readDir(".")).length, 3);
    assert.equal((await view.readDir(".", { limit: 2 })).length, 2);
  });

  test("negative: a name that leaves the directory is refused", async () => {
    const view = await openSubRoot(parent(), "run/s");
    for (const name of ["../b.txt", "x/../../b.txt"])
      await assert.rejects(view.open(name), {
        message: `openat ${name}: path escapes from parent`,
      });
    await assert.rejects(view.lstat("/b.txt"), {
      message: "statat /b.txt: path escapes from parent",
    });
  });

  test("negative: errors name the path inside the view", async () => {
    const view = await openSubRoot(parent(), "run/s");
    await assert.rejects(view.open("gone"), (cause: unknown) => {
      assert.equal(
        (cause as Error).message,
        "openat gone: no such file or directory",
      );
      assert.ok(isNotExist(cause));
      return true;
    });
  });

  test("negative: a file is not opened as a directory", async () => {
    await assert.rejects(openSubRoot(parent(), "run/b.txt"), {
      message: /^openat run[\\/]b\.txt: not a directory$/,
    });
  });

  test("negative: a link to a sibling directory is refused", async (t) => {
    await withResults(async (dir) => {
      await mkdir(join(dir, "run", "s"), { recursive: true });
      await mkdir(join(dir, "run", "shared"));
      await writeFile(join(dir, "run", "shared", "rubric"), "outside");
      try {
        await symlink(
          "../shared/rubric",
          join(dir, "run", "s", "link"),
          "file",
        );
      } catch (cause) {
        const code = (cause as NodeJS.ErrnoException).code ?? "";
        if (!["EPERM", "EACCES", "ENOSYS", "ENOTSUP"].includes(code))
          throw cause;
        t.skip(`native file symlink capability unavailable: ${code}`);
        return;
      }
      const root = await openRoot(dir);
      try {
        const view = await openSubRoot(root, "run/s");
        try {
          await assert.rejects(view.open("link"), {
            message: "openat link: path escapes from parent",
          });
        } finally {
          await view.close();
        }
      } finally {
        await root.close();
      }
    });
  });
});

// ---- real directories: legacy mode and one manifest-mode run root ----

// A run root is a configuration root, which may not have a linked ancestor; the
// temporary directory has one on macOS (/var).
async function withResults<T>(use: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(canonicalTmpdir(), "agentics-aggregate-"));
  try {
    return await use(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function put(dir: string, scenario: string, overrides = {}) {
  await mkdir(join(dir, scenario), { recursive: true });
  const value = testScorecard({ scenario, ...overrides });
  await writeScorecardFile(
    join(dir, scenario, `${value.provider}.scorecard.json`),
    value,
  );
}

describe("legacy mode", () => {
  test("a complete directory of scenarios alpha, beta, gamma and delta yields 4 cards per lane", async () => {
    await withResults(async (dir) => {
      const scenarios = ["alpha", "beta", "gamma", "delta"];
      for (const s of scenarios) {
        await put(dir, s, { configuration: "with_skill" });
        await put(dir, s, {
          configuration: "with_skill",
          provider: "claude",
          requestedModel: "claude-model",
        });
      }
      const { leaf, errors, error } = await loadAggregateLeaf(
        hooks,
        dir,
        scenarios,
        ["codex", "claude"],
        "",
        "with_skill",
        { codex: "codex-model", claude: "claude-model" },
        null,
        "",
      );
      assert.equal(error, null);
      assert.deepEqual(errors, []);
      for (const lane of leaf.Lanes) {
        assert.equal(lane.N, 4);
        assert.equal(lane.Missing, null);
        assert.equal(lane.Diagnostics, null);
      }
      assert.deepEqual(Object.keys(leaf.Cards.claude!), scenarios);
    });
  });

  // oracle: TestNormalizedCardReadersDistinguishMissingAndUnreadable
  test("negative: a missing scenario directory, an unreadable card and a card root that vanished are told apart", async () => {
    await withResults(async (dir) => {
      await mkdir(join(dir, "beta", "codex.scorecard.json"), {
        recursive: true,
      });
      await put(dir, "gamma");
      await put(dir, "delta");
      let parses = 0;
      // The second parse is delta's: moving its directory then makes the card
      // root fail to open after a successful read.
      const reader: AggregateHooks = {
        ...hooks,
        kindForAsset: (asset) => {
          if (++parses === 2)
            renameSync(join(dir, "delta"), join(dir, "moved"));
          return hooks.kindForAsset(asset);
        },
      };
      const { leaf, errors } = await loadAggregateLeaf(
        reader,
        dir,
        ["alpha", "beta", "gamma", "delta"],
        ["codex"],
        "",
        "",
        null,
        null,
        "",
      );
      const lane = leaf.Lanes[0]!;
      const unreadable = `${join(dir, "beta", "codex.scorecard.json")}: packet input codex.scorecard.json is not a regular file`;
      assert.deepEqual(lane.Missing, ["alpha", "beta", "delta"]);
      assert.equal(lane.N, 1);
      const [first, vanished = "", ...rest] = lane.Diagnostics ?? [];
      assert.equal(first, unreadable);
      assert.deepEqual(rest, []);
      // The open failure text is the platform's; the prefix is the contract.
      assert.ok(
        vanished.startsWith(
          `${join(dir, "delta", "codex.scorecard.json")}: open ${join(dir, "delta")}: `,
        ),
        vanished,
      );
      assert.deepEqual(
        errors.map((e) => e.message),
        [unreadable],
      );
    });
  });

  // oracle: TestAggregateLegacyAliasRetainsSafeCards
  test("negative: a legacy run refuses a card linked from outside it and keeps the other cards", async (t) => {
    await withResults(async (dir) => {
      const run = join(dir, "run");
      const scenarios = ["happy", "edge", "adversarial"];
      for (const s of scenarios) await put(run, s);
      const linked = join(run, "edge", "codex.scorecard.json");
      const outside = join(dir, "card.json");
      renameSync(linked, outside);
      try {
        await symlink(outside, linked, "file");
      } catch (cause) {
        const code = (cause as NodeJS.ErrnoException).code ?? "";
        if (!["EPERM", "EACCES", "ENOSYS", "ENOTSUP"].includes(code))
          throw cause;
        t.skip(`native file symlink capability unavailable: ${code}`);
        return;
      }
      const loaded = await loadAggregateRun(
        {
          ...hooks,
          validateName: () => {},
          inspectPacket: () => {
            throw new Error("a legacy run has no packets");
          },
          validatePacket: () => {},
        },
        run,
        scenarios,
        ["codex"],
        true,
        true,
      );
      assert.equal(
        loaded.error?.message,
        `${linked}: controlled input alias edge/codex.scorecard.json`,
      );
      assert.equal(loaded.run.Manifest, null);
      assert.equal(loaded.run.Current.Lanes.length, 1);
      assert.deepEqual(Object.keys(loaded.run.Current.Cards.codex!), [
        "happy",
        "adversarial",
      ]);
    });
  });
});

describe("manifest mode on a real run root", () => {
  test("cards are read relative to the run root and named by native path", async () => {
    await withResults(async (dir) => {
      const results = join(dir, "configurations", "with_skill");
      await put(results, "alpha", { configuration: "with_skill" });
      await put(results, "beta", {
        configuration: "with_skill",
        requestedModel: "other",
      });
      const root = await openRoot(dir);
      try {
        const { leaf, error } = await loadAggregateLeaf(
          hooks,
          results,
          ["alpha", "beta"],
          ["codex"],
          "",
          "with_skill",
          { codex: "codex-model" },
          root,
          "configurations/with_skill",
        );
        assert.equal(error, null);
        const lane = leaf.Lanes[0]!;
        assert.equal(lane.N, 1);
        assert.deepEqual(lane.Diagnostics, [
          `${join(results, "beta", "codex.scorecard.json")}: configuration/requested_model mismatch: got "with_skill"/"other", want "with_skill"/"codex-model"`,
        ]);
      } finally {
        await root.close();
      }
    });
  });

  test("negative: a card whose grader_model disagrees with the pinned or lane grader counts as missing", async () => {
    await withResults(async (dir) => {
      const results = join(dir, "configurations", "with_skill");
      const withGrader = (scenario: string, grader: string) =>
        JSON.stringify({
          ...JSON.parse(
            card({
              scenario,
              configuration: "with_skill",
              requestedModel: "gpt-6-luna",
            }).toString("utf8"),
          ),
          grader_model: grader,
          grading: {
            method: "separate-provider-v1",
            subject: { provider: "codex", requested_model: "gpt-6-luna" },
            grader: { provider: "codex", requested_model: grader },
          },
        });
      await mkdir(join(results, "alpha"), { recursive: true });
      await mkdir(join(results, "beta"), { recursive: true });
      await writeFile(
        join(results, "alpha", "codex.scorecard.json"),
        withGrader("alpha", "gpt-6.1-terra"),
      );
      await writeFile(
        join(results, "beta", "codex.scorecard.json"),
        withGrader("beta", "other-grader"),
      );
      const root = await openRoot(dir);
      try {
        // Pinned grader model rejects beta.
        const pinned = await loadAggregateLeaf(
          hooks,
          results,
          ["alpha", "beta"],
          ["codex"],
          "",
          "with_skill",
          { codex: "gpt-6-luna" },
          root,
          "configurations/with_skill",
          false,
          { codex: "gpt-6.1-terra" },
        );
        assert.equal(pinned.error, null);
        assert.equal(pinned.leaf.Lanes[0]!.N, 1);
        assert.deepEqual(pinned.leaf.Lanes[0]!.GraderModels, ["gpt-6.1-terra"]);
        assert.deepEqual(pinned.leaf.Lanes[0]!.Missing, ["beta"]);
        assert.deepEqual(pinned.leaf.Lanes[0]!.Diagnostics, [
          `${join(results, "beta", "codex.scorecard.json")}: grader_model mismatch: got "other-grader", want "gpt-6.1-terra"`,
        ]);

        // Unpinned within-lane check also rejects beta for differing from alpha's grader.
        const unpinned = await loadAggregateLeaf(
          hooks,
          results,
          ["alpha", "beta"],
          ["codex"],
          "",
          "with_skill",
          { codex: "gpt-6-luna" },
          root,
          "configurations/with_skill",
        );
        assert.equal(unpinned.error, null);
        assert.equal(unpinned.leaf.Lanes[0]!.N, 1);
        assert.deepEqual(unpinned.leaf.Lanes[0]!.Missing, ["beta"]);
        assert.deepEqual(unpinned.leaf.Lanes[0]!.Diagnostics, [
          `${join(results, "beta", "codex.scorecard.json")}: grader_model "other-grader" does not match lane grader_model "gpt-6.1-terra"`,
        ]);
      } finally {
        await root.close();
      }
    });
  });

  test("negative: a card whose subject or grader effort disagrees with pinned or lane effort counts as missing", async () => {
    await withResults(async (dir) => {
      const results = join(dir, "configurations", "with_skill");
      const withEffort = (
        scenario: string,
        provider: string,
        subjectEffort?: string,
        graderEffort?: string,
      ) =>
        JSON.stringify({
          ...JSON.parse(
            card({
              scenario,
              provider,
              configuration: "with_skill",
              requestedModel: `${provider}-model`,
            }).toString("utf8"),
          ),
          grading: {
            method: "separate-provider-v1",
            subject: {
              provider,
              requested_model: `${provider}-model`,
              ...(subjectEffort !== undefined && { effort: subjectEffort }),
            },
            grader: {
              provider,
              requested_model: `${provider}-model`,
              ...(graderEffort !== undefined && { effort: graderEffort }),
            },
          },
        });
      await mkdir(join(results, "alpha"), { recursive: true });
      await mkdir(join(results, "beta"), { recursive: true });
      await writeFile(
        join(results, "alpha", "codex.scorecard.json"),
        withEffort("alpha", "codex", "medium", "high"),
      );
      await writeFile(
        join(results, "beta", "codex.scorecard.json"),
        withEffort("beta", "codex", "medium", "low"),
      );
      await writeFile(
        join(results, "alpha", "claude.scorecard.json"),
        withEffort("alpha", "claude"),
      );
      await writeFile(
        join(results, "beta", "claude.scorecard.json"),
        withEffort("beta", "claude", "high", "high"),
      );
      const root = await openRoot(dir);
      try {
        // Pinned effort accepts alpha and rejects beta on codex (grader low vs high)
        // and rejects beta on claude (explicit high vs pinned unspecified/default).
        const pinned = await loadAggregateLeaf(
          hooks,
          results,
          ["alpha", "beta"],
          ["codex", "claude"],
          "",
          "with_skill",
          { codex: "codex-model", claude: "claude-model" },
          root,
          "configurations/with_skill",
          false,
          null,
          {
            codex: { subject: "medium", grader: "high" },
            claude: { subject: undefined, grader: undefined },
          },
        );
        assert.equal(pinned.error, null);
        const codexLane = pinned.leaf.Lanes.find(
          (l) => l.Provider === "codex",
        )!;
        assert.equal(codexLane.N, 1);
        assert.deepEqual(codexLane.Missing, ["beta"]);
        assert.deepEqual(codexLane.Diagnostics, [
          `${join(results, "beta", "codex.scorecard.json")}: effort mismatch: codex grader effort differs (baseline high, candidate low)`,
        ]);
        const claudeLane = pinned.leaf.Lanes.find(
          (l) => l.Provider === "claude",
        )!;
        assert.equal(claudeLane.N, 1);
        assert.deepEqual(claudeLane.Missing, ["beta"]);
        assert.deepEqual(claudeLane.Diagnostics, [
          `${join(results, "beta", "claude.scorecard.json")}: effort mismatch: claude subject effort differs (baseline unspecified/default, candidate high); claude grader effort differs (baseline unspecified/default, candidate high)`,
        ]);

        // Unpinned within-lane check also rejects beta for differing from alpha's effort.
        const unpinned = await loadAggregateLeaf(
          hooks,
          results,
          ["alpha", "beta"],
          ["codex", "claude"],
          "",
          "with_skill",
          { codex: "codex-model", claude: "claude-model" },
          root,
          "configurations/with_skill",
        );
        assert.equal(unpinned.error, null);
        assert.deepEqual(unpinned.leaf.Lanes[0]!.Missing, ["beta"]);
        assert.deepEqual(unpinned.leaf.Lanes[0]!.Diagnostics, [
          `${join(results, "beta", "codex.scorecard.json")}: effort mismatch: codex grader effort differs (baseline high, candidate low)`,
        ]);
        assert.deepEqual(unpinned.leaf.Lanes[1]!.Missing, ["beta"]);
        assert.deepEqual(unpinned.leaf.Lanes[1]!.Diagnostics, [
          `${join(results, "beta", "claude.scorecard.json")}: effort mismatch: claude subject effort differs (baseline unspecified/default, candidate high); claude grader effort differs (baseline unspecified/default, candidate high)`,
        ]);
      } finally {
        await root.close();
      }
    });
  });
});
