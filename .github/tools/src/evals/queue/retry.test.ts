import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  cycleRecordText,
  pairedControl as defaultControl,
  type CycleRecordInput,
} from "../compare/results-fixtures/runs.ts";
import { Status, type Failure, type Outcome } from "../cycle/config.ts";
import { AssetKind } from "../results/kind.ts";
import { marshalNormalizedScorecard } from "../results/scorecard.ts";
import { testScorecard, uniformScores } from "../results/testing.ts";
import { memoryRoot, type Tree } from "../storage/testing.ts";
import {
  loadAggregateLeaf,
  type ExcludedScorecard,
} from "../runs/aggregate.ts";
import {
  loadAggregateRun,
  type RunLoaderEnvironment,
} from "../runs/configuration-reader.ts";
import {
  assessCycleRun,
  type CycleRunAssessment,
} from "../runs/assessment-run.ts";
import type { EvalRunEnvironment, EvalRunHooks } from "../runs/evalrun.ts";
import { FailureKind } from "../runs/failure.ts";
import {
  configurationManifestVersion,
  encodeConfigurationManifest,
} from "../runs/manifest.ts";
import { decodeCycleRecord } from "../runs/schema.ts";
import { retainedCycleExit, retryableKind, shouldRetry } from "./retry.ts";

const hooks: EvalRunHooks = {
  assetIdentity(asset) {
    const match = /^skills\/([^/]+)\/SKILL\.md$/.exec(asset);
    if (match === null) throw new Error(`unsupported asset "${asset}"`);
    return { kind: "skill", name: match[1]! };
  },
  validateName: () => {},
  inspectPacket: () => ({
    skill: "",
    bank: "",
    rubric: "",
    harness: "",
    shared: "",
    scenario: "",
    fixture: "",
    paths: null,
  }),
  validatePacket: () => {},
  kindForAsset: () => AssetKind.Skill,
  validAsset: () => true,
  extractOutput: (_provider, raw) => ({ final: raw, warnings: [] }),
};

const OUTPUT = join("out", "runs", "one");
const SCENARIOS = ["happy", "edge"];
const PROVIDERS = ["claude", "codex"];
const CONFIGURATIONS = ["with_skill", "old_skill"];

type Loaded = Pick<EvalRunEnvironment, "loadLeaf" | "loadRun">;

interface Served {
  environment: Loaded;
  leafCalls: unknown[][];
  runCalls: unknown[][];
}

/**
 * Serves `tree` to both loaders from memory, so no case pays for host file
 * system operations, and records each loader call's arguments.
 */
function serve(tree: Tree, override: Partial<Loaded> = {}): Served {
  const served: Served = {
    leafCalls: [],
    runCalls: [],
    environment: {
      loadLeaf(...args) {
        served.leafCalls.push(args);
        if (override.loadLeaf !== undefined) return override.loadLeaf(...args);
        const [
          reader,
          results,
          scenarios,
          providers,
          asset,
          configuration,
          models,
        ] = args;
        return loadAggregateLeaf(
          reader,
          results,
          scenarios,
          providers,
          asset,
          configuration,
          models,
          memoryRoot(tree),
          ".",
        );
      },
      loadRun(...args) {
        served.runCalls.push(args);
        if (override.loadRun !== undefined) return override.loadRun(...args);
        const [reader, results, scenarios, providers, es, ep] = args;
        return loadAggregateRun(reader, results, scenarios, providers, es, ep, {
          checkRoot: () => {},
          openRoot: async () => memoryRoot(tree),
          validateManifest: async () => {},
        } satisfies RunLoaderEnvironment);
      },
    },
  };
  return served;
}

const cardOf = (configuration: string, provider: string, scenario: string) =>
  marshalNormalizedScorecard(
    testScorecard({
      configuration,
      provider,
      scenario,
      requestedModel: `${provider}-model`,
      scores: uniformScores(configuration === "with_skill" ? 5 : 4),
    }),
  );

const cellKey = (configuration: string, provider: string, scenario: string) =>
  `${configuration}/${provider}/${scenario}`;

/** A current-only run directory holding every with_skill card except `skip`. */
function currentTree(skip: readonly string[] = []): Tree {
  const tree: Tree = {};
  for (const p of PROVIDERS)
    for (const s of SCENARIOS)
      if (!skip.includes(cellKey("with_skill", p, s)))
        tree[`${s}/${p}.scorecard.json`] = cardOf("with_skill", p, s);
  return tree;
}

/** A paired run directory: the manifest and every card of both configurations except `skip`. */
function pairedTree(skip: readonly string[] = []): Tree {
  const tree: Tree = {
    "configurations.json": Buffer.from(
      encodeConfigurationManifest({
        version: configurationManifestVersion,
        kind: "skill",
        asset: "x",
        providers: PROVIDERS.map((name) => ({
          name,
          requestedModel: `${name}-model`,
        })),
        scenarios: SCENARIOS,
        configurations: CONFIGURATIONS.map((name) => ({
          name,
          root: name === "with_skill" ? "." : `controls/${name}`,
          snapshot: name === "with_skill" ? "" : "v1",
          packets: new Map(
            SCENARIOS.map((s) => [s, Buffer.from(`"${name}/${s}"`)] as const),
          ),
        })),
      }),
    ),
  };
  for (const c of CONFIGURATIONS)
    for (const s of SCENARIOS)
      for (const p of PROVIDERS)
        if (!skip.includes(cellKey(c, p, s)))
          tree[
            `${c === "with_skill" ? "" : `controls/${c}/`}${s}/${p}.scorecard.json`
          ] = cardOf(c, p, s);
  return tree;
}

const recordOf = (input: CycleRecordInput = {}) =>
  decodeCycleRecord(
    Buffer.from(cycleRecordText({ scenarios: SCENARIOS, ...input })),
  );

const pairedRecord = () => recordOf({ control: defaultControl });

const failure = (
  configuration: string,
  provider: string,
  scenario: string,
  kind: FailureKind | "",
): Failure => ({ scenario, configuration, provider, kind, err: null });

/** One failure of `kind` for every cell of each configuration. */
const failAll = (
  kind: FailureKind | "",
  ...configurations: string[]
): Failure[] =>
  configurations.flatMap((c) =>
    PROVIDERS.flatMap((p) => SCENARIOS.map((s) => failure(c, p, s, kind))),
  );

const outcomeOf = (overrides: Partial<Outcome> = {}): Outcome => ({
  classification: { Status: "", Reason: "", RetestRecommended: false },
  status: Status.Incomplete,
  err: null,
  diagnostics: null,
  report: null,
  failures: null,
  record: recordOf(),
  comparison: "",
  ...overrides,
});

const live = () => new AbortController().signal;

/**
 * Assesses the outcome's record from the served environment the way an
 * attempt does, and asks the retry rule about it: no record is no assessment,
 * and a rejected assessment is none either.
 */
const ask = async (
  served: Served,
  outcome: Outcome,
  complete = false,
  retriesLeft = true,
  signal = live(),
) => {
  let assessment: CycleRunAssessment | null = null;
  try {
    if (outcome.record !== null)
      assessment = await assessCycleRun(
        hooks,
        OUTPUT,
        outcome.record,
        served.environment,
      );
  } catch {
    assessment = null;
  }
  return shouldRetry(signal, assessment, outcome, complete, retriesLeft);
};

/** A current-only attempt missing claude/edge, with one failure of `kind` for it. */
const oneMissing = (kind: FailureKind | "") => ({
  served: serve(currentTree([cellKey("with_skill", "claude", "edge")])),
  outcome: outcomeOf({
    failures: [failure("with_skill", "claude", "edge", kind)],
  }),
});

describe("shouldRetry: failure kinds", () => {
  for (const kind of [
    FailureKind.Process,
    FailureKind.Timeout,
    FailureKind.Transport,
    FailureKind.Grader,
    FailureKind.Truncated,
  ])
    // oracle: TestRetryableAttemptRequiresEveryMissingIdentity (retryable kinds)
    test(`one missing card with a ${kind} failure is retried`, async () => {
      const { served, outcome } = oneMissing(kind);
      assert.equal(
        await ask(served, outcome),
        true,
        `expected a retry for ${kind}`,
      );
      assert.equal(served.leafCalls.length, 1);
    });

  // oracle: TestRetryableAttemptRequiresEveryMissingIdentity (io, scorecard, cancelled and empty kinds)
  test("negative: scorecard, io, cancelled, incomplete_read and empty failures are not retried", async () => {
    for (const kind of [
      FailureKind.Scorecard,
      FailureKind.IO,
      FailureKind.Cancelled,
      FailureKind.IncompleteRead,
      "",
    ] as const) {
      const { served, outcome } = oneMissing(kind);
      assert.equal(
        await ask(served, outcome),
        false,
        `expected no retry for ${kind === "" ? "the empty kind" : kind}`,
      );
    }
  });

  // oracle: TestRetryableAttemptRequiresEveryMissingIdentity (two missing cards)
  test("negative: a mixed set is not retried", async () => {
    const served = serve(
      currentTree([
        cellKey("with_skill", "claude", "edge"),
        cellKey("with_skill", "codex", "happy"),
      ]),
    );
    for (const failures of [
      [
        failure("with_skill", "claude", "edge", FailureKind.Transport),
        failure("with_skill", "codex", "happy", FailureKind.Scorecard),
      ],
      [
        failure("with_skill", "claude", "edge", FailureKind.Scorecard),
        failure("with_skill", "codex", "happy", FailureKind.Transport),
      ],
    ])
      assert.equal(
        await ask(served, outcomeOf({ failures })),
        false,
        "expected no retry for a mixed set",
      );
    assert.equal(
      await ask(
        served,
        outcomeOf({
          failures: [
            failure("with_skill", "claude", "edge", FailureKind.Transport),
            failure("with_skill", "codex", "happy", FailureKind.Timeout),
          ],
        }),
      ),
      true,
      "expected a retry when both missing cards failed retryably",
    );
  });

  test("negative: a non-retryable failure on the same cell blocks a retry", async () => {
    for (const order of [
      [FailureKind.Transport, FailureKind.Scorecard],
      [FailureKind.Scorecard, FailureKind.Transport],
    ] as const) {
      const { served, outcome } = oneMissing(order[0]);
      outcome.failures!.push(failure("with_skill", "claude", "edge", order[1]));
      assert.equal(
        await ask(served, outcome),
        false,
        "expected no retry when one failure of a cell is not retryable",
      );
    }
  });

  test("retryableKind accepts exactly process, timeout, transport, grader and truncated", () => {
    assert.deepEqual(
      [...Object.values(FailureKind), "" as const].filter((k) =>
        retryableKind(k),
      ),
      ["process", "timeout", "transport", "grader", "truncated"],
    );
    assert.equal(retryableKind("incomplete_read" as FailureKind), false);
  });
});

describe("shouldRetry: missing cards", () => {
  test("negative: a missing card with no failure is not retried", async () => {
    const { served, outcome } = oneMissing(FailureKind.Transport);
    outcome.failures = null;
    assert.equal(
      await ask(served, outcome),
      false,
      "expected no retry without a failure",
    );
    outcome.failures = [];
    assert.equal(
      await ask(served, outcome),
      false,
      "expected no retry without a failure",
    );
  });

  // oracle: TestRetryableAttemptRequiresEveryMissingIdentity (identity match)
  test("negative: a failure must match scenario, configuration and provider", async () => {
    for (const [field, other] of [
      [
        "scenario",
        failure("with_skill", "claude", "happy", FailureKind.Transport),
      ],
      [
        "configuration",
        failure("old_skill", "claude", "edge", FailureKind.Transport),
      ],
      [
        "provider",
        failure("with_skill", "codex", "edge", FailureKind.Transport),
      ],
    ] as const) {
      const { served, outcome } = oneMissing(FailureKind.Transport);
      outcome.failures = [other];
      assert.equal(
        await ask(served, outcome),
        false,
        `expected no retry for a failure on another ${field}`,
      );
    }
  });

  // oracle: TestRetryableAttemptRequiresEveryMissingIdentity (complete attempt)
  test("negative: an incomplete attempt with no missing card is not retried", async () => {
    const served = serve(currentTree());
    assert.equal(
      await ask(
        served,
        outcomeOf({ failures: failAll(FailureKind.Transport, "with_skill") }),
      ),
      false,
      "expected no retry without a missing card",
    );
    assert.equal(served.leafCalls.length, 1);
  });

  // oracle: TestRetryableAttemptRequiresEveryMissingIdentity (unrecorded failure for one missing card)
  test("an empty run directory counts every current card as missing", async () => {
    const served = serve({});
    assert.equal(
      await ask(
        served,
        outcomeOf({ failures: failAll(FailureKind.Process, "with_skill") }),
      ),
      true,
    );
    const failures = failAll(FailureKind.Process, "with_skill");
    failures.shift();
    assert.equal(
      await ask(served, outcomeOf({ failures })),
      false,
      "expected no retry when one missing card has no failure",
    );
  });

  test("the current-only loader is called with the record's identity", async () => {
    const { served, outcome } = oneMissing(FailureKind.Transport);
    await ask(served, outcome);
    assert.deepEqual(served.leafCalls, [
      [
        hooks,
        OUTPUT,
        SCENARIOS,
        PROVIDERS,
        "skills/x/SKILL.md",
        "with_skill",
        { claude: "claude-model", codex: "codex-model" },
        null,
        "",
        true,
        { claude: "claude-model", codex: "codex-model" },
        {
          claude: { subject: undefined, grader: undefined },
          codex: { subject: undefined, grader: undefined },
        },
        { claude: "claude", codex: "codex" },
      ],
    ]);
    assert.deepEqual(served.runCalls, []);
  });

  test("a record without scenarios loads with an empty selection", async () => {
    const served = serve({});
    const record = { ...recordOf(), scenarios: null };
    assert.equal(
      await ask(
        served,
        outcomeOf({
          record,
          failures: failAll(FailureKind.Process, "with_skill"),
        }),
      ),
      false,
    );
    assert.deepEqual(served.leafCalls[0]![2], []);
  });

  test("negative: a loader error is not retried", async () => {
    const leaf = serve(
      {},
      {
        loadLeaf: async () => ({
          leaf: { Lanes: [], Cards: {}, ExcludedCards: {} },
          errors: [new Error("x")],
          error: new Error("x"),
        }),
      },
    );
    assert.equal(
      await ask(
        leaf,
        outcomeOf({ failures: failAll(FailureKind.Process, "with_skill") }),
      ),
      false,
      "expected no retry after a leaf loader error",
    );
    // The partial run the loader returns alongside its error would retry on
    // its own, so only the error check refuses here.
    const partial = pairedTree([cellKey("old_skill", "claude", "edge")]);
    const run = serve(partial, {
      loadRun: async (...args) => {
        const result = await serve(partial).environment.loadRun(...args);
        return { ...result, errors: [new Error("x")], error: new Error("x") };
      },
    });
    assert.equal(
      await ask(
        run,
        outcomeOf({
          record: pairedRecord(),
          failures: failAll(FailureKind.Process, ...CONFIGURATIONS),
        }),
      ),
      false,
      "expected no retry after a run loader error",
    );
    assert.equal(run.runCalls.length, 1);
  });

  test("negative: a rejected loader is not retried", async () => {
    const leaf = serve({}, { loadLeaf: () => Promise.reject(new Error("x")) });
    assert.equal(
      await ask(
        leaf,
        outcomeOf({ failures: failAll(FailureKind.Process, "with_skill") }),
      ),
      false,
    );
    const run = serve({}, { loadRun: () => Promise.reject(new Error("x")) });
    assert.equal(
      await ask(
        run,
        outcomeOf({
          record: pairedRecord(),
          failures: failAll(FailureKind.Process, ...CONFIGURATIONS),
        }),
      ),
      false,
    );
  });

  test("negative: no cycle record is not retried", async () => {
    const served = serve({});
    assert.equal(
      await ask(
        served,
        outcomeOf({
          record: null,
          failures: failAll(FailureKind.Process, "with_skill"),
        }),
      ),
      false,
      "expected no retry without a cycle record",
    );
    assert.deepEqual(served.leafCalls, []);
    assert.deepEqual(served.runCalls, []);
  });

  /**
   * A current-only run whose claude/edge card sits in ExcludedCards and not in
   * Cards, with every other card accepted.
   */
  const excludedOnly = () => {
    const base = serve(currentTree([cellKey("with_skill", "claude", "edge")]));
    const excluded: ExcludedScorecard = {
      Card: testScorecard({
        configuration: "with_skill",
        provider: "claude",
        scenario: "edge",
        requestedModel: "claude-model",
        scores: uniformScores(5),
      }),
      Diagnostic: "rejected",
      Adjudication: null,
      AdjudicationDiagnostic: "",
    };
    return serve(
      {},
      {
        loadLeaf: async (...args) => {
          const loaded = await base.environment.loadLeaf(...args);
          loaded.leaf.ExcludedCards["claude"] = { edge: excluded };
          return loaded;
        },
      },
    );
  };

  test("an excluded card counts as missing and is retried with a retryable failure", async () => {
    const served = excludedOnly();
    assert.equal(
      await ask(
        served,
        outcomeOf({
          failures: [
            failure("with_skill", "claude", "edge", FailureKind.Transport),
          ],
        }),
      ),
      true,
      "expected the excluded card to count as the one missing card",
    );
    assert.equal(served.leafCalls.length, 1);
  });

  test("negative: an excluded card with no failure record is not retried", async () => {
    const served = excludedOnly();
    for (const failures of [null, []])
      assert.equal(
        await ask(served, outcomeOf({ failures })),
        false,
        "expected no retry for an excluded card without a failure",
      );
  });
});

describe("shouldRetry: paired runs", () => {
  test("a paired record without scenarios reaches the run loader unnormalized", async () => {
    const served = serve(pairedTree());
    const record = { ...pairedRecord(), scenarios: null };
    assert.equal(
      await ask(
        served,
        outcomeOf({
          record,
          failures: failAll(FailureKind.Timeout, ...CONFIGURATIONS),
        }),
      ),
      false,
      "expected no missing card when the selection is empty",
    );
    assert.deepEqual(served.runCalls, [
      [hooks, OUTPUT, null, PROVIDERS, true, true, undefined, record],
    ]);
    assert.deepEqual(served.leafCalls, []);
    // A current-only record normalizes the same null to an empty selection.
    const current = serve({});
    assert.equal(
      await ask(
        current,
        outcomeOf({
          record: { ...recordOf(), scenarios: null },
          failures: failAll(FailureKind.Timeout, "with_skill"),
        }),
      ),
      false,
      "expected an empty missing list for a current-only record",
    );
    assert.deepEqual(current.leafCalls[0]![2], []);
    assert.deepEqual(current.runCalls, []);
  });

  test("a paired run missing only a control card with a timeout failure is retried", async () => {
    const served = serve(pairedTree([cellKey("old_skill", "claude", "edge")]));
    const outcome = outcomeOf({
      record: pairedRecord(),
      failures: [failure("old_skill", "claude", "edge", FailureKind.Timeout)],
    });
    assert.equal(await ask(served, outcome), true);
    assert.deepEqual(served.runCalls, [
      [
        hooks,
        OUTPUT,
        SCENARIOS,
        PROVIDERS,
        true,
        true,
        undefined,
        outcome.record,
      ],
    ]);
    assert.deepEqual(served.leafCalls, []);
  });

  test("negative: a paired control card failure on the current configuration is not retried", async () => {
    const served = serve(pairedTree([cellKey("old_skill", "claude", "edge")]));
    const outcome = outcomeOf({
      record: pairedRecord(),
      failures: [failure("with_skill", "claude", "edge", FailureKind.Timeout)],
    });
    assert.equal(
      await ask(served, outcome),
      false,
      "expected the control card to be named by the control configuration",
    );
  });

  test("a paired run with every card present is not retried", async () => {
    const served = serve(pairedTree());
    assert.equal(
      await ask(
        served,
        outcomeOf({
          record: pairedRecord(),
          failures: failAll(FailureKind.Timeout, ...CONFIGURATIONS),
        }),
      ),
      false,
    );
  });

  test("negative: a refused control binding counts every card as missing", async () => {
    // An empty directory has no configurations.json, so the record's
    // control cannot be bound to the run.
    const record = pairedRecord();
    assert.equal(
      await ask(
        serve({}),
        outcomeOf({
          record,
          failures: failAll(FailureKind.Timeout, "with_skill"),
        }),
      ),
      false,
      "expected the control cards to count as missing",
    );
    assert.equal(
      await ask(
        serve({}),
        outcomeOf({
          record,
          failures: failAll(FailureKind.Timeout, ...CONFIGURATIONS),
        }),
      ),
      true,
      "expected a retry when every current and control card failed",
    );
  });

  test("negative: a refused control binding discards the current cards too", async () => {
    // Every current card is present, but a manifest naming another roster
    // cannot vouch for them, so they count as missing as well.
    const record = recordOf({
      control: defaultControl,
      providers: [
        { name: "claude", requestedModel: "other-model" },
        { name: "codex", requestedModel: "codex-model" },
      ],
    });
    assert.equal(
      await ask(
        serve(pairedTree()),
        outcomeOf({
          record,
          failures: failAll(FailureKind.Timeout, "old_skill"),
        }),
      ),
      false,
      "expected the current cards to count as missing",
    );
    assert.equal(
      await ask(
        serve(pairedTree()),
        outcomeOf({
          record,
          failures: failAll(FailureKind.Timeout, ...CONFIGURATIONS),
        }),
      ),
      true,
      "expected a retry when every current and control card failed",
    );
  });
});

describe("shouldRetry: guards", () => {
  const base = () =>
    outcomeOf({ failures: failAll(FailureKind.Process, "with_skill") });

  test("the base attempt is retried", async () => {
    assert.equal(await ask(serve({}), base()), true);
  });

  const aborted = () => {
    const controller = new AbortController();
    controller.abort();
    return controller.signal;
  };

  for (const [name, call] of [
    ["a complete attempt", (s: Served) => ask(s, base(), true)],
    ["no retries left", (s: Served) => ask(s, base(), false, false)],
    ["an aborted queue", (s: Served) => ask(s, base(), false, true, aborted())],
    [
      "an argument-rejected cycle",
      (s: Served) => ask(s, { ...base(), status: Status.ArgumentRejected }),
    ],
    [
      "a preflight-rejected cycle",
      (s: Served) => ask(s, { ...base(), status: Status.PreflightRejected }),
    ],
  ] as const)
    test(`negative: ${name} is not retried`, async () => {
      const served = serve({});
      assert.equal(await call(served), false, `expected no retry for ${name}`);
    });

  test("the default environment reads the run directory from the host", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentics-retry-"));
    try {
      const record = recordOf({
        providers: [{ name: "claude", requestedModel: "claude-model" }],
        scenarios: ["happy"],
      });
      const outcome = outcomeOf({
        record,
        failures: [
          failure("with_skill", "claude", "happy", FailureKind.Process),
        ],
      });
      assert.equal(
        await shouldRetry(
          live(),
          await assessCycleRun(hooks, dir, record),
          outcome,
          false,
          true,
        ),
        true,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("negative: an unread source is not retried", async () => {
    const record = recordOf();
    const error = new Error("x");
    // The cells name every expected card as missing, so only the explicit
    // `unread` check refuses here.
    const assessment: CycleRunAssessment = {
      dir: OUTPUT,
      record,
      source: { kind: "unread", prefix: "load cards", error },
      binding: null,
      cells: PROVIDERS.flatMap((provider) =>
        SCENARIOS.map((scenario) => ({
          configuration: "with_skill",
          provider,
          scenario,
          disposition: "missing" as const,
        })),
      ),
    };
    assert.equal(
      await shouldRetry(
        live(),
        assessment,
        outcomeOf({
          record,
          failures: failAll(FailureKind.Process, "with_skill"),
        }),
        false,
        true,
      ),
      false,
    );
  });

  test("negative: a null assessment is not retried", async () => {
    assert.equal(
      await shouldRetry(
        live(),
        null,
        outcomeOf({ failures: failAll(FailureKind.Process, "with_skill") }),
        false,
        true,
      ),
      false,
    );
  });
});

describe("retainedCycleExit", () => {
  test("maps each status", () => {
    assert.equal(retainedCycleExit(Status.Complete), 0);
    assert.equal(
      retainedCycleExit(""),
      0,
      "expected the empty status to map to 0",
    );
    assert.equal(retainedCycleExit(Status.ArgumentRejected), 2);
    assert.equal(retainedCycleExit(Status.PreflightRejected), 3);
    assert.equal(retainedCycleExit(Status.Incomplete), 1);
  });
});
