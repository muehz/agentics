import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import {
  editSkill,
  recordText,
  writeCheckout,
  type CheckoutOptions,
  type RecordEntry,
} from "../compare/results-fixtures/repo.ts";
import {
  cycleRecordText,
  type CycleRecordInput,
} from "../compare/results-fixtures/runs.ts";
import { computeRootDigest } from "../digest/digest.ts";
import { parseRecord } from "../record/evalrecord.ts";
import { rewrite, type Values } from "../record/rewrite.ts";
import { aggregateLane } from "../results/aggregate.ts";
import {
  classifyLanes,
  comparisonEligible,
} from "../results/classification.ts";
import { AssetKind } from "../results/kind.ts";
import { Criteria, type RubricCheck } from "../results/scorecard.ts";
import { testScorecard } from "../results/testing.ts";
import { assessValidity } from "../results/validity.ts";
import { loadAggregateLeaf } from "../runs/aggregate.ts";
import { loadAggregateRun } from "../runs/configuration-reader.ts";
import {
  loadEvalRun,
  type EvalRun,
  type EvalRunHooks,
} from "../runs/evalrun.ts";
import type { PacketInventory } from "../runs/reader.ts";
import { decodeCycleRecord, ErrNoCycleRecord } from "../runs/schema.ts";
import { publishFile, PublishedCloseError } from "../storage/publication.ts";
import { memoryRoot } from "../storage/testing.ts";
import {
  stamp,
  stampAttempts,
  stampDigest,
  stampStatus,
  type StampDeps,
  type StampRequest,
} from "./stamp.ts";

const RESULTS = "retained-run";
const base = mkdtempSync(path.join(tmpdir(), "agentics-stamp-"));
after(() => rmSync(base, { recursive: true, force: true }));
let checkouts = 0;

interface Checkout {
  root: string;
  record: string;
  digest: string;
}

/**
 * Builds a checkout whose record holds an entry on each side of the stamped
 * skill, so a write that strays outside the fixture entry changes bytes a
 * test compares.
 */
function checkout(
  options: Pick<
    CheckoutOptions,
    "lineEnding" | "comments" | "withoutRecord"
  > = {},
): Checkout {
  const root = path.join(base, `checkout-${++checkouts}`);
  const digests = writeCheckout(root, {
    ...options,
    skills: [
      { name: "alpha" },
      { name: "fixture", record: null },
      { name: "zulu" },
    ],
  });
  return {
    root,
    record: path.join(root, ".github", "evals", "skills.yaml"),
    digest: digests.get("fixture")!,
  };
}

function evalRun(
  input: CycleRecordInput = {},
  status = "passing",
  reason = "",
): EvalRun {
  return {
    Dir: RESULTS,
    Record: decodeCycleRecord(
      Buffer.from(cycleRecordText({ name: "fixture", ...input })),
    ),
    Current: [],
    Classification: {
      Status: status,
      Reason: reason,
      RetestRecommended: false,
    },
    Comparisons: [],
    ComparisonComplete: true,
    GradingMethod: "separate-provider-v1",
  };
}

interface PublishCall {
  file: string;
  data: Buffer;
  perm: number;
}

/** Writes with node:fs, so a case pays no storage-root queries. */
function diskPublisher(
  calls: PublishCall[],
  edit: (call: number, data: Buffer) => Buffer = (_call, data) => data,
): NonNullable<StampDeps["publish"]> {
  return async (file, data, perm) => {
    calls.push({ file, data: Buffer.from(data), perm });
    writeFileSync(file, edit(calls.length, Buffer.from(data)));
  };
}

function deps(run: EvalRun, overrides: Partial<StampDeps> = {}): StampDeps {
  return {
    reader: {
      async loadEvalRun(dir) {
        assert.equal(dir, RESULTS);
        return run;
      },
    },
    assetPath: (_kind, name) => `skills/${name}/SKILL.md`,
    publish: diskPublisher([]),
    ...overrides,
  };
}

const request = (root: string, overrides: Partial<StampRequest> = {}) => ({
  root,
  results: RESULTS,
  kind: "skill",
  name: "fixture",
  ...overrides,
});

const entries = (fixture?: RecordEntry) => {
  const map = new Map<string, RecordEntry>([
    ["alpha", { status: "not-run", lastEvaluated: "never" }],
    ["zulu", { status: "not-run", lastEvaluated: "never" }],
  ]);
  if (fixture !== undefined) map.set("fixture", fixture);
  return map;
};

/** Asserts the refusal text and that the record's bytes did not move. */
async function assertRefusal(
  repo: Checkout,
  stampDeps: StampDeps,
  want: string,
  overrides: Partial<StampRequest> = {},
) {
  const before = readFileSync(repo.record);
  const { error } = await stamp(request(repo.root, overrides), stampDeps);
  assert.equal(error?.message, want);
  assert.deepEqual(readFileSync(repo.record), before);
}

describe("stamp records a complete run", () => {
  test("a passing run adds the entry in alphabetical position with the run's UTC date and method", async () => {
    const repo = checkout();
    const calls: PublishCall[] = [];
    const run = evalRun({ digest: repo.digest });
    const { outcome, error } = await stamp(
      request(repo.root),
      deps(run, { publish: diskPublisher(calls) }),
    );
    assert.equal(error, null);
    const want = recordText(
      entries({
        status: "passing",
        lastEvaluated: "2026-01-02",
        digest: repo.digest,
      }),
    ).replace("  zulu:", "    grading-method: separate-provider-v1\n  zulu:");
    assert.equal(readFileSync(repo.record, "latin1"), want);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.file, repo.record);
    assert.deepEqual(outcome, {
      asset: "skills/fixture/SKILL.md",
      values: {
        lastEvaluated: "2026-01-02",
        status: "passing",
        digest: repo.digest,
        gradingMethod: "separate-provider-v1",
      },
      run,
      warnings: [],
    });
  });

  test("negative: started_at with a negative offset stamps the UTC date", async () => {
    const repo = checkout();
    const { outcome, error } = await stamp(
      request(repo.root),
      deps(
        evalRun({
          digest: repo.digest,
          startedAt: "2026-09-30T23:30:00-02:00",
        }),
      ),
    );
    assert.equal(error, null);
    assert.equal(outcome.values.lastEvaluated, "2026-10-01");
    assert.match(
      readFileSync(repo.record, "latin1"),
      /  fixture:\n    last-evaluated: 2026-10-01\n/,
    );
  });

  test("negative: a second stamp of the same values writes nothing", async () => {
    const repo = checkout();
    const calls: PublishCall[] = [];
    const stampDeps = deps(evalRun({ digest: repo.digest }), {
      publish: diskPublisher(calls),
    });
    assert.equal((await stamp(request(repo.root), stampDeps)).error, null);
    assert.equal(calls.length, 1);
    const stamped = readFileSync(repo.record);
    const second = await stamp(request(repo.root), stampDeps);
    assert.equal(second.error, null);
    assert.equal(calls.length, 1);
    assert.deepEqual(readFileSync(repo.record), stamped);
    assert.equal(second.outcome.values.status, "passing");
  });

  for (const [classification, status] of [
    ["provider-divergent", "needs-revision"],
    ["needs-revision", "needs-revision"],
  ] as const)
    test(`negative: a ${classification} run writes ${status}`, async () => {
      const repo = checkout();
      const { error } = await stamp(
        request(repo.root),
        deps(evalRun({ digest: repo.digest }, classification)),
      );
      assert.equal(error, null);
      assert.match(
        readFileSync(repo.record, "latin1"),
        new RegExp(
          `  fixture:\\n    last-evaluated: 2026-01-02\\n    eval-status: ${status}\\n`,
        ),
      );
    });

  test("negative: a CRLF record with a comment keeps both", async () => {
    const repo = checkout({ lineEnding: "crlf", comments: true });
    const original = readFileSync(repo.record);
    const values: Values = {
      lastEvaluated: "2026-01-02",
      status: "passing",
      digest: repo.digest,
      gradingMethod: "separate-provider-v1",
    };
    const calls: PublishCall[] = [];
    const { error } = await stamp(
      request(repo.root),
      deps(evalRun({ digest: repo.digest }), { publish: diskPublisher(calls) }),
    );
    assert.equal(error, null);
    const written = readFileSync(repo.record);
    assert.deepEqual(written, rewrite(original, "fixture", values));
    assert.deepEqual(calls[0]!.data, written);
    const text = written.toString("latin1");
    assert.ok(
      text.includes("# Evaluation record: edit by hand with care.\r\n"),
    );
    assert.ok(text.includes("  # notes on zulu\r\n"));
    assert.ok(!/[^\r]\n/.test(text));
  });

  test("negative: the publish keeps the record's permission bits", async () => {
    const repo = checkout();
    // Windows exposes only the read-only bit, so a distinctive mode can be
    // set and checked only on POSIX.
    const posix = process.platform !== "win32";
    if (posix) chmodSync(repo.record, 0o640);
    const calls: PublishCall[] = [];
    const { error } = await stamp(
      request(repo.root),
      deps(evalRun({ digest: repo.digest }), { publish: diskPublisher(calls) }),
    );
    assert.equal(error, null);
    if (posix) assert.equal(calls[0]!.perm, 0o640);
    else {
      assert.equal(calls[0]!.perm, statSync(repo.record).mode & 0o777);
      assert.notEqual(calls[0]!.perm, 0);
    }
  });
});

describe("stamp checks verified current grades alongside the rubric", () => {
  test("a current rubric gap prevents stamping while a legacy control only prevents comparison", async () => {
    const checked: RubricCheck = {
      version: 1,
      chunk_count: 1,
      chunks: [
        {
          unit: "chunk-01",
          reads: "observed",
          supported: [...Criteria],
          gaps: [],
        },
      ],
    };
    const gap: RubricCheck = {
      version: 1,
      unit: "scenario",
      reads: "observed",
      records: {},
      gaps: Criteria.map((criterion) => ({
        criterion,
        code: "missing_criterion",
      })),
    };
    const outcomes = [];
    for (const [current, control] of [
      [checked, checked],
      [checked, undefined],
      [gap, checked],
    ] as const) {
      const repo = checkout();
      const run = evalRun({ digest: repo.digest });
      const scenarios = run.Record.scenarios!;
      const lanes = (check?: RubricCheck) =>
        run.Record.providers!.map(({ name, requestedModel }) =>
          aggregateLane(
            name,
            scenarios.map((scenario, index) =>
              testScorecard({
                provider: name,
                requestedModel,
                scenario,
                asset: run.Record.asset,
                rubricCheck: index > 0 && check === gap ? checked : check,
              }),
            ),
            AssetKind.Skill,
          ),
        );
      run.Current = lanes(current);
      run.Control = lanes(control);
      run.Classification = classifyLanes(run.Current, scenarios.length);
      run.ComparisonComplete = comparisonEligible(
        run.Current,
        run.Control,
        scenarios.length,
      );
      const calls: PublishCall[] = [];
      const stampDeps = deps(run, { publish: diskPublisher(calls) });
      if (current === gap) {
        await assertRefusal(
          repo,
          stampDeps,
          `results are incomplete: ${run.Classification.Reason}; stamp needs a complete run`,
        );
        assert.equal(calls.length, 0);
      } else {
        const { outcome, error } = await stamp(request(repo.root), stampDeps);
        assert.equal(error, null);
        assert.equal(outcome.values?.status, "passing");
        assert.equal(calls.length, 1);
        outcomes.push(outcome.values);
      }
      assert.equal(run.ComparisonComplete, current === control);
    }
    assert.deepEqual(outcomes[0], outcomes[1]);
  });

  function assessedRun(
    digest: string,
    evidence:
      "confirmed" | "gap" | "unconfirmed" | "advisory" | "historical" | "clean",
  ) {
    const run = evalRun({ digest });
    const scenarios = run.Record.scenarios!;
    run.Current = run.Record.providers!.map(({ name, requestedModel }) => {
      const cards = scenarios.map((scenario) =>
        testScorecard({
          provider: name,
          requestedModel,
          scenario,
          asset: run.Record.asset,
        }),
      );
      if (name !== "codex") return aggregateLane(name, cards, AssetKind.Skill);
      const card = cards[0]!;
      const quote = "Expected answer: route via gate 17";
      card.assertions = [
        { id: "A", text: quote, passed: true, evidence: '"e"' },
        { id: "B", text: "Names the route", passed: true, evidence: '"e"' },
        { id: "C", text: "Names the airport", passed: false, evidence: '"e"' },
      ];
      if (evidence === "historical") {
        Object.assign(card.assertions[0]!, {
          invalid: "Grader flag",
          passed: false,
        });
        return aggregateLane(name, cards, AssetKind.Skill);
      }
      card.deliveryVersion = 1;
      if (evidence === "confirmed" || evidence === "advisory")
        card.bankFeedback = {
          couldPassWrongOutput: [],
          uncoveredOutcomes: [],
          unverifiableAssertions: [
            JSON.stringify({
              id: "A",
              turn: 1,
              kind: "disclosure",
              quote,
              reason: "Answer supplied",
            }),
          ],
        };
      const messages = [evidence === "confirmed" ? quote : "Report the route."];
      const proof = new Map(
        card.assertions.map(
          ({ id, text }) =>
            [
              id,
              { key: text, source: text, messages, fixtures: new Map() },
            ] as const,
        ),
      );
      if (evidence === "gap") proof.delete("A");
      const review = assessValidity(card, proof);
      if (evidence === "unconfirmed") review.unconfirmedDelivery = true;
      if (evidence === "advisory")
        assert.equal(review.feedback[0]?.status, "rejected");
      return aggregateLane(name, cards, AssetKind.Skill, {
        [card.scenario]: review,
      });
    });
    run.Classification = classifyLanes(run.Current, scenarios.length);
    return run;
  }

  for (const [evidence, problem, refusal] of [
    [
      "confirmed",
      "confirmed invalidity",
      "results contain confirmed invalid assertions; cannot stamp passing",
    ],
    [
      "gap",
      "missing proof",
      "results lack required assertion evidence; cannot stamp passing",
    ],
  ] as const)
    test(`negative: ${problem} blocks a passing stamp even with scored siblings`, async () => {
      const repo = checkout({ comments: true, lineEnding: "crlf" });
      const run = assessedRun(repo.digest, evidence);
      const lane = run.Current[1]!;
      const calls: PublishCall[] = [];
      const stampDeps = deps(run, { publish: diskPublisher(calls) });
      assert.deepEqual(lane.Assertions, { Passed: 1, Failed: 1, Total: 2 });
      if (evidence === "confirmed")
        assert.equal(lane.HasConfirmedInvalidity, true);
      else {
        assert.equal(lane.AssertionGaps?.[0]?.ID, "A");
        assert.equal(run.Classification.Status, "incomplete");
        await assertRefusal(
          repo,
          stampDeps,
          `results are incomplete: ${run.Classification.Reason}; stamp needs a complete run`,
        );
        assert.equal(calls.length, 0);
        // Isolate the stamp gate from the aggregate's usual incomplete verdict.
        lane.Verdict = "passing";
        run.Classification = classifyLanes(
          run.Current,
          run.Record.scenarios!.length,
        );
      }
      assert.equal(run.Classification.Status, "passing");
      await assertRefusal(repo, stampDeps, refusal);
      assert.equal(calls.length, 0);
    });

  test("negative: staging-verified non-Claude lane with UnconfirmedDelivery blocks a passing stamp and preserves skills.yaml bytes", async () => {
    const repo = checkout({ comments: true, lineEnding: "crlf" });
    const before = readFileSync(repo.record);
    const run = assessedRun(repo.digest, "unconfirmed");
    const calls: PublishCall[] = [];
    const stampDeps = deps(run, { publish: diskPublisher(calls) });
    assert.equal(run.Current[1]!.UnconfirmedDelivery, true);
    assert.equal(run.Classification.Status, "passing");
    assert.equal(run.Current[1]!.Verdict, "passing");
    await assertRefusal(
      repo,
      stampDeps,
      "results lack confirmed delivery receipts; cannot stamp passing",
    );
    assert.equal(calls.length, 0);
    assert.deepEqual(readFileSync(repo.record), before);
  });

  for (const evidence of [
    "advisory",
    "historical",
    "clean",
    "control-only",
  ] as const)
    test(`${evidence} evidence allows a passing stamp`, async () => {
      const repo = checkout();
      const run = assessedRun(
        repo.digest,
        evidence === "control-only" ? "clean" : evidence,
      );
      if (evidence === "historical")
        assert.equal(run.Current[1]!.InvalidAssertions?.[0]?.ID, "A");
      if (evidence === "control-only") {
        run.Record.control = { configuration: "without_skill", digest: null };
        run.Control = assessedRun(repo.digest, "confirmed").Current;
        run.ComparisonComplete = false;
      }
      const { error } = await stamp(request(repo.root), deps(run));
      assert.equal(error, null);
      assert.equal(
        parseRecord(readFileSync(repo.record)).skills.fixture?.status,
        "passing",
      );
    });
});

describe("stamp refuses runs it cannot record", () => {
  for (const method of [undefined, "self-graded-v1", "future-method"])
    test(`negative: a complete assessment with unverified method ${method} writes nothing`, async () => {
      const repo = checkout();
      const run = evalRun({ digest: repo.digest });
      Object.defineProperty(run, "GradingMethod", { value: method });
      const calls: PublishCall[] = [];
      await assertRefusal(
        repo,
        deps(run, { publish: diskPublisher(calls) }),
        "results have no verified grading method; rerun the cycle",
      );
      assert.equal(calls.length, 0);
    });

  // oracle: TestStampRefusesAnotherAsset
  test("negative: a run of another asset refuses", async () => {
    const repo = checkout();
    await assertRefusal(
      repo,
      deps(evalRun({ name: "other", digest: repo.digest })),
      "results evaluated skill other, not skill fixture",
    );
    await assertRefusal(
      repo,
      deps(evalRun({ digest: repo.digest })),
      "results evaluated skill fixture, not agent fixture",
      { kind: "agent" },
    );
  });

  // oracle: TestStampRefusesRecordWithoutDigest
  test("negative: a record without a digest refuses", async () => {
    const repo = checkout();
    await assertRefusal(
      repo,
      deps(evalRun({ digest: null })),
      "results record no digest; rerun the cycle",
    );
  });

  // oracle: TestStampRefusesIncompleteRun
  test("negative: an incomplete run refuses", async () => {
    const repo = checkout();
    await assertRefusal(
      repo,
      deps(
        evalRun(
          { digest: repo.digest },
          "incomplete",
          "codex has 3 cards, want 4; codex lane has missing cards: edge",
        ),
      ),
      "results are incomplete: codex has 3 cards, want 4; codex lane has missing cards: edge; stamp needs a complete run",
    );
  });

  test("negative: an iteration run with skipped controls refuses", async () => {
    const repo = checkout();
    const run = evalRun({ digest: repo.digest });
    run.Record.controlsSkipped = true;
    await assertRefusal(
      repo,
      deps(run),
      "results skipped controls (--skip-controls); stamp needs a full cycle",
    );
  });

  test("negative: an iteration run with a scenario subset refuses", async () => {
    const repo = checkout();
    const run = evalRun({
      digest: repo.digest,
      scenarios: ["edge", "routing_boundary"],
    });
    run.Record.scenarioSubset = true;
    await assertRefusal(
      repo,
      deps(run),
      "results evaluated an incomplete scenario subset (edge, routing_boundary); stamp needs a full 4/4 cycle",
    );
  });

  // oracle: TestStampRefusesChangedContent
  test("negative: content changed after the run refuses", async () => {
    const repo = checkout();
    const current = editSkill(repo.root, "fixture", "Edited after the run.");
    assert.notEqual(current, repo.digest);
    const before = readFileSync(repo.record);
    const run = evalRun({ digest: repo.digest });
    const { outcome, error } = await stamp(request(repo.root), deps(run));
    assert.equal(
      error?.message,
      `content changed after the run: results evaluated ${repo.digest}, current ${current}; rerun the cycle`,
    );
    assert.deepEqual(readFileSync(repo.record), before);
    // The asset and run are known by then; the values are not.
    assert.equal(outcome.asset, "skills/fixture/SKILL.md");
    assert.equal(outcome.run, run);
    assert.deepEqual(outcome.values, {
      lastEvaluated: "",
      status: "",
      digest: "",
    });
  });

  describe("negative: refusal order", () => {
    const stale = "0".repeat(64);
    const reason =
      "codex has 3 cards, want 4; codex lane has missing cards: edge";
    for (const [name, input, want] of [
      [
        "asset before digest",
        { name: "other", digest: null },
        "results evaluated skill other, not skill fixture",
      ],
      [
        "digest before incomplete",
        { digest: null },
        "results record no digest; rerun the cycle",
      ],
      [
        "incomplete before content",
        { digest: stale },
        `results are incomplete: ${reason}; stamp needs a complete run`,
      ],
    ] as const)
      // oracle: TestStampRefusalOrder (one case per refusal pair)
      test(`negative: ${name}`, async () => {
        const repo = checkout();
        const stampDeps = deps(evalRun(input, "incomplete", reason), {
          assetPath: () => {
            throw new Error("asset path was resolved before the run checks");
          },
        });
        await assertRefusal(repo, stampDeps, want);
      });
  });

  test("negative: a classification with no stamp status refuses", async () => {
    const repo = checkout();
    await assertRefusal(
      repo,
      deps(evalRun({ digest: repo.digest }, 'x"y')),
      'classification "x\\"y" has no stamp status',
    );
  });

  test("negative: a missing record refuses", async () => {
    const repo = checkout({ withoutRecord: true });
    const { error } = await stamp(
      request(repo.root),
      deps(evalRun({ digest: repo.digest })),
    );
    assert.equal(
      error?.message,
      `no .github/evals/skills.yaml in ${repo.root}`,
    );
  });

  test("negative: a record below a file reports the stat error Go reports", async () => {
    const root = path.join(base, "file-parent");
    mkdirSync(path.join(root, ".github"), { recursive: true });
    writeFileSync(path.join(root, ".github", "evals"), "not a directory\n");
    const { error } = await stamp(
      request(root),
      deps(evalRun({ digest: "0".repeat(64) }), {
        digest: () => "0".repeat(64),
      }),
    );
    // Windows reports a path through a file as not found, as Go's
    // ERROR_PATH_NOT_FOUND does.
    assert.equal(
      error?.message,
      process.platform === "win32"
        ? `no .github/evals/skills.yaml in ${root}`
        : `stat ${path.join(root, ".github", "evals", "skills.yaml")}: not a directory`,
    );
  });

  test("negative: a run without cycle.json asks for a run from evals cycle", async () => {
    const repo = checkout();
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
    const hooks: EvalRunHooks = {
      assetIdentity: () => ({ kind: "skill", name: "fixture" }),
      validateName: () => {},
      inspectPacket: inventory,
      validatePacket: () => {},
      kindForAsset: () => AssetKind.Skill,
      validAsset: () => true,
      extractOutput: (_provider, raw) => ({ final: raw, warnings: [] }),
    };
    const reader = {
      loadEvalRun: (dir: string) =>
        loadEvalRun(hooks, dir, {
          openRoot: async () => memoryRoot({}),
          loadLeaf: loadAggregateLeaf,
          loadRun: loadAggregateRun,
        }),
    };
    await assertRefusal(
      repo,
      { ...deps(evalRun()), reader },
      `no cycle.json in ${RESULTS}: stamp needs a run from evals cycle`,
    );
    const nested = new Error("load: no cycle.json in x", {
      cause: new AggregateError([new Error("other"), ErrNoCycleRecord]),
    });
    await assertRefusal(
      repo,
      {
        ...deps(evalRun()),
        reader: { loadEvalRun: async () => Promise.reject(nested) },
      },
      "load: no cycle.json in x: stamp needs a run from evals cycle",
    );
    // The same words without the marker are another load error.
    await assertRefusal(
      repo,
      {
        ...deps(evalRun()),
        reader: {
          loadEvalRun: async () => Promise.reject(new Error("no cycle.json")),
        },
      },
      "no cycle.json",
    );
  });

  test("negative: asset path, digest and started_at errors refuse", async () => {
    const repo = checkout();
    await assertRefusal(
      repo,
      deps(evalRun({ digest: repo.digest }), {
        assetPath: () => {
          throw new Error("no asset path");
        },
      }),
      "no asset path",
    );
    await assertRefusal(
      repo,
      deps(evalRun({ digest: repo.digest }), {
        digest: async () => Promise.reject(new Error("unreadable")),
      }),
      "digest skills/fixture/SKILL.md: unreadable",
    );
    const run = evalRun({ digest: repo.digest });
    run.Record.startedAt = "yesterday";
    await assertRefusal(
      repo,
      deps(run),
      'started_at "yesterday" is not an RFC 3339 time',
    );
  });

  test("negative: a record that does not parse refuses with the parse error", async () => {
    const repo = checkout();
    writeFileSync(repo.record, "skills: [\n");
    let want = "";
    try {
      parseRecord(readFileSync(repo.record));
    } catch (error) {
      want = (error as Error).message;
    }
    assert.notEqual(want, "");
    await assertRefusal(repo, deps(evalRun({ digest: repo.digest })), want);
  });
});

describe("stamp shares the record with other writers", () => {
  // oracle: TestStampKeepsEntryPublishedByConcurrentStamp
  test("negative: another process editing the record between read and publish keeps both entries", async () => {
    const repo = checkout();
    let rewrites = 0;
    const { error } = await stamp(
      request(repo.root),
      deps(evalRun({ digest: repo.digest }), {
        rewrite(data, name, values) {
          if (++rewrites === 1) {
            const other = Buffer.from(data)
              .toString("latin1")
              .replace(
                "  alpha:\n    last-evaluated: never\n    eval-status: not-run\n",
                "  alpha:\n    last-evaluated: 2026-02-03\n    eval-status: passing\n    grading-method: separate-provider-v1\n",
              );
            writeFileSync(repo.record, other, "latin1");
          }
          return rewrite(data, name, values);
        },
      }),
    );
    assert.equal(error, null);
    assert.equal(rewrites, 2);
    const got = readFileSync(repo.record, "latin1");
    assert.ok(
      got.includes(
        "  alpha:\n    last-evaluated: 2026-02-03\n    eval-status: passing\n    grading-method: separate-provider-v1\n",
      ),
      got,
    );
    assert.ok(
      got.includes(
        `  fixture:\n    last-evaluated: 2026-01-02\n    eval-status: passing\n    eval-digest: ${repo.digest}\n    grading-method: separate-provider-v1\n`,
      ),
      got,
    );
  });

  // oracle: TestStampRefusesRecordThatKeepsChanging
  test("negative: a record that keeps changing refuses after exactly three rewrites", async () => {
    const repo = checkout();
    let rewrites = 0;
    const calls: PublishCall[] = [];
    const { error } = await stamp(
      request(repo.root),
      deps(evalRun({ digest: repo.digest }), {
        publish: diskPublisher(calls),
        rewrite(data, name, values) {
          rewrites++;
          writeFileSync(
            repo.record,
            Buffer.concat([
              Buffer.from(`# edit ${rewrites}\n`),
              Buffer.from(data),
            ]),
          );
          return rewrite(data, name, values);
        },
      }),
    );
    assert.equal(
      error?.message,
      ".github/evals/skills.yaml kept changing while stamping; rerun the stamp",
    );
    assert.equal(stampAttempts, 3);
    assert.equal(rewrites, 3);
    assert.equal(calls.length, 0);
    assert.ok(
      !readFileSync(repo.record, "latin1").includes("eval-status: passing"),
    );
  });
});

describe("stamp reads its write back", () => {
  // oracle: TestStampRefusesPublishThatChangesBytesOutsideTheEntry
  test("negative: a publish that changes bytes outside the entry is restored and refused", async () => {
    const repo = checkout();
    const original = readFileSync(repo.record);
    const calls: PublishCall[] = [];
    const publish = diskPublisher(calls, (call, data) =>
      // Same parsed values, one blank line fewer.
      call === 1
        ? Buffer.from(
            data.toString("latin1").replace("\n\nsettings:", "\nsettings:"),
            "latin1",
          )
        : data,
    );
    const { error } = await stamp(
      request(repo.root),
      deps(evalRun({ digest: repo.digest }), { publish }),
    );
    assert.equal(
      error?.message,
      "stamp did not record only skills.fixture in .github/evals/skills.yaml",
    );
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1]!.data, original);
    assert.deepEqual(readFileSync(repo.record), original);
  });

  test("negative: a rewrite that changes another entry is restored and refused", async () => {
    const repo = checkout();
    const original = readFileSync(repo.record);
    const calls: PublishCall[] = [];
    const { error } = await stamp(
      request(repo.root),
      deps(evalRun({ digest: repo.digest }), {
        publish: diskPublisher(calls),
        rewrite: (data, name, values) =>
          Buffer.from(
            Buffer.from(rewrite(data, name, values))
              .toString("latin1")
              .replace(
                "  zulu:\n    last-evaluated: never\n",
                "  zulu:\n    last-evaluated: 2026-01-01\n",
              ),
            "latin1",
          ),
      }),
    );
    assert.equal(
      error?.message,
      "stamp did not record only skills.fixture in .github/evals/skills.yaml",
    );
    assert.equal(calls.length, 2);
    assert.deepEqual(readFileSync(repo.record), original);
  });

  // The publisher writes the rewrite's bytes, so the byte comparison passes
  // and only the parsed comparison can refuse each of these.
  for (const [change, from, to] of [
    [
      "model-ladders-reviewed",
      "model-ladders-reviewed: 2026-01-01\n",
      "model-ladders-reviewed: 2026-02-02\n",
    ],
    [
      "settings.copilot-model",
      "  copilot-model: gpt-test\n",
      "  copilot-model: gpt-other\n",
    ],
    [
      "settings.copilot-version",
      "  copilot-version: 1.0.0\n",
      "  copilot-version: 2.0.0\n",
    ],
    [
      "another skill's presence",
      "  alpha:\n    last-evaluated: never\n    eval-status: not-run\n",
      "",
    ],
  ] as const)
    test(`negative: a rewrite that changes ${change} is restored and refused`, async () => {
      const repo = checkout();
      const original = readFileSync(repo.record);
      assert.ok(original.toString("latin1").includes(from));
      const calls: PublishCall[] = [];
      const { error } = await stamp(
        request(repo.root),
        deps(evalRun({ digest: repo.digest }), {
          publish: diskPublisher(calls),
          rewrite: (data, name, values) =>
            Buffer.from(
              Buffer.from(rewrite(data, name, values))
                .toString("latin1")
                .replace(from, to),
              "latin1",
            ),
        }),
      );
      assert.equal(
        error?.message,
        "stamp did not record only skills.fixture in .github/evals/skills.yaml",
      );
      assert.equal(calls.length, 2);
      assert.deepEqual(readFileSync(repo.record), original);
    });

  test("negative: a stamped record that does not parse is restored and refused", async () => {
    const repo = checkout();
    const original = readFileSync(repo.record);
    const unparsable = Buffer.from("skills: [\n");
    let want = "";
    try {
      parseRecord(unparsable);
    } catch (error) {
      want = `stamped record does not parse: ${(error as Error).message}`;
    }
    assert.notEqual(want, "");
    const { error } = await stamp(
      request(repo.root),
      deps(evalRun({ digest: repo.digest }), { rewrite: () => unparsable }),
    );
    assert.equal(error?.message, want);
    assert.deepEqual(readFileSync(repo.record), original);
  });

  test("negative: a record that cannot be read back is restored and refused", async () => {
    const repo = checkout();
    const original = readFileSync(repo.record);
    let calls = 0;
    const { error } = await stamp(
      request(repo.root),
      deps(evalRun({ digest: repo.digest }), {
        async publish(file, data) {
          if (++calls === 1) unlinkSync(file);
          else writeFileSync(file, data);
        },
      }),
    );
    const missing =
      process.platform === "win32"
        ? "The system cannot find the file specified."
        : "no such file or directory";
    assert.equal(
      error?.message,
      `read .github/evals/skills.yaml after stamping: open ${repo.record}: ${missing}`,
    );
    assert.equal(calls, 2);
    assert.deepEqual(readFileSync(repo.record), original);
  });

  test("negative: a failed restore reports both messages", async () => {
    const repo = checkout();
    let calls = 0;
    const { error } = await stamp(
      request(repo.root),
      deps(evalRun({ digest: repo.digest }), {
        async publish(file, data) {
          if (++calls > 1) throw new Error("disk full");
          writeFileSync(
            file,
            Buffer.concat([Buffer.from(data), Buffer.from("\n")]),
          );
        },
      }),
    );
    assert.equal(
      error?.message,
      "stamp did not record only skills.fixture in .github/evals/skills.yaml, and restoring the original failed: disk full",
    );
    assert.equal(calls, 2);
  });

  test("negative: a failed publish refuses and leaves the record", async () => {
    const repo = checkout();
    let calls = 0;
    await assertRefusal(
      repo,
      deps(evalRun({ digest: repo.digest }), {
        async publish() {
          calls++;
          throw new Error("rename failed");
        },
      }),
      "write .github/evals/skills.yaml: rename failed",
    );
    assert.equal(calls, 1);
  });

  test("the read-back accepts an entry that existed only through a merge key", async () => {
    // Further Notes #63: readBack's key-set rule accepts a record whose entry
    // exists only through a merge key, which rewrite refuses. The
    // merged-entry-count-refused vector in src/record/vectors/rewrite.json
    // is the same shape refused by rewrite.
    const repo = checkout();
    writeFileSync(
      repo.record,
      readFileSync(repo.record, "latin1").replace(
        "skills:\n",
        "skills:\n  <<: {fixture: {last-evaluated: never, eval-status: not-run}}\n",
      ),
      "latin1",
    );
    const calls: PublishCall[] = [];
    const { error } = await stamp(
      request(repo.root),
      deps(evalRun({ digest: repo.digest }), {
        publish: diskPublisher(calls),
        rewrite: (data, _name, values) =>
          Buffer.from(
            Buffer.from(data)
              .toString("latin1")
              .replace(
                "  zulu:\n",
                `  fixture:\n    last-evaluated: ${values.lastEvaluated}\n    eval-status: ${values.status}\n    eval-digest: ${values.digest}\n    grading-method: ${values.gradingMethod}\n  zulu:\n`,
              ),
            "latin1",
          ),
      }),
    );
    assert.equal(error, null);
    assert.equal(calls.length, 1);
    assert.deepEqual(readFileSync(repo.record), calls[0]!.data);
  });

  test("a rewrite that adds another skill is restored and refused", async () => {
    const repo = checkout();
    const original = readFileSync(repo.record);
    const calls: PublishCall[] = [];
    const { error } = await stamp(
      request(repo.root),
      deps(evalRun({ digest: repo.digest }), {
        publish: diskPublisher(calls),
        rewrite: (data, name, values) =>
          Buffer.from(
            Buffer.from(rewrite(data, name, values))
              .toString("latin1")
              .replace(
                "  zulu:\n",
                "  extra:\n    last-evaluated: never\n    eval-status: not-run\n  zulu:\n",
              ),
            "latin1",
          ),
      }),
    );
    assert.equal(
      error?.message,
      "stamp did not record only skills.fixture in .github/evals/skills.yaml",
    );
    assert.equal(calls.length, 2);
    assert.deepEqual(readFileSync(repo.record), original);
  });
});

describe("stamp keeps publications that landed", () => {
  const changesZulu: StampDeps["rewrite"] = (data, name, values) =>
    Buffer.from(
      Buffer.from(rewrite(data, name, values))
        .toString("latin1")
        .replace(
          "  zulu:\n    last-evaluated: never\n",
          "  zulu:\n    last-evaluated: 2026-01-01\n",
        ),
      "latin1",
    );

  for (const [variant, closeError] of [
    [
      "direct",
      (name: string) =>
        new PublishedCloseError(name, new Error("root close failed")),
    ],
    [
      "joined",
      (name: string) =>
        new AggregateError(
          [
            new Error("sync failed"),
            new PublishedCloseError(name, new Error("root close failed")),
          ],
          "joined",
        ),
    ],
  ] as const)
    // oracle: TestStampWarningSurvivesReadBackAndRestoreFailures (direct and joined close warning)
    test(`negative: a ${variant} close warning survives read-back and restore failures`, async () => {
      const repo = checkout();
      let writes = 0;
      const { outcome, error } = await stamp(
        request(repo.root),
        deps(evalRun({ digest: repo.digest }), {
          rewrite: changesZulu,
          async publish(file, data) {
            if (++writes > 1) throw new Error("disk full");
            writeFileSync(file, data);
            throw closeError(path.basename(file));
          },
        }),
      );
      assert.equal(
        error?.message,
        "stamp did not record only skills.fixture in .github/evals/skills.yaml, and restoring the original failed: disk full",
      );
      assert.equal(outcome.warnings.length, 1);
      const warning = outcome.warnings[0]!;
      const closed =
        warning instanceof AggregateError
          ? warning.errors.find((e) => e instanceof PublishedCloseError)
          : warning;
      assert.ok(closed instanceof PublishedCloseError, String(warning));
      assert.equal(writes, 2);
      assert.ok(
        readFileSync(repo.record, "latin1").includes("eval-status: passing"),
      );
    });

  test("negative: a close warning on the stamp publish counts as success", async () => {
    const repo = checkout();
    const { outcome, error } = await stamp(
      request(repo.root),
      deps(evalRun({ digest: repo.digest }), {
        async publish(file, data) {
          writeFileSync(file, data);
          throw new Error("wrapped", {
            cause: new PublishedCloseError(
              path.basename(file),
              new Error("root close failed"),
            ),
          });
        },
      }),
    );
    assert.equal(error, null);
    assert.equal(outcome.warnings.length, 1);
    assert.equal(outcome.warnings[0]!.message, "wrapped");
  });

  const slowStorage =
    process.platform !== "win32" || Boolean(process.env.AGENTICS_EVALS_SLOW);
  test(
    "negative: a real publication whose root close fails is a warning",
    {
      skip:
        !slowStorage &&
        "storage roots take seconds on Windows (AGENTICS_EVALS_SLOW=1)",
    },
    async () => {
      const repo = checkout();
      let writes = 0;
      const { outcome, error } = await stamp(
        request(repo.root),
        deps(evalRun({ digest: repo.digest }), {
          rewrite: changesZulu,
          async publish(file, data, perm) {
            if (++writes > 1) throw new Error("disk full");
            await publishFile(
              path.dirname(file),
              path.basename(file),
              data,
              perm,
              {
                async closeRoot(root) {
                  await root.close();
                  throw new Error("root close failed");
                },
              },
            );
          },
        }),
      );
      assert.equal(
        error?.message,
        "stamp did not record only skills.fixture in .github/evals/skills.yaml, and restoring the original failed: disk full",
      );
      assert.equal(outcome.warnings.length, 1);
      assert.ok(outcome.warnings[0] instanceof PublishedCloseError);
      assert.equal(writes, 2);
    },
  );
});

describe("stamp policy helpers", () => {
  test("negative: stampStatus maps only complete classifications", () => {
    assert.equal(stampStatus("passing"), "passing");
    assert.equal(stampStatus("needs-revision"), "needs-revision");
    assert.equal(stampStatus("provider-divergent"), "needs-revision");
    for (const other of ["incomplete", "", "Passing", "x"])
      assert.equal(stampStatus(other), "");
  });

  test("negative: stampDigest digests skills and refuses another kind", () => {
    const repo = checkout();
    assert.equal(
      stampDigest(repo.root, "skill", "fixture"),
      computeRootDigest(repo.root, "fixture"),
    );
    assert.equal(stampDigest(repo.root, "skill", "fixture"), repo.digest);
    assert.throws(() => stampDigest(repo.root, "agent\n", "fixture"), {
      message: 'unknown asset kind "agent\\n"',
    });
  });

  test("negative: the default digest refuses an unknown kind through the stamp", async () => {
    const repo = checkout();
    const run = evalRun({ kind: "agent", digest: repo.digest });
    await assertRefusal(
      repo,
      { reader: deps(run).reader, assetPath: () => "agents/fixture.md" },
      'digest agents/fixture.md: unknown asset kind "agent"',
      { kind: "agent" },
    );
  });
});
