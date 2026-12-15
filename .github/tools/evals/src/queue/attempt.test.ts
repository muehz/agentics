import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { Writer } from "../cli/io.ts";
import {
  cycleRecordText,
  pairedControl,
  type CycleRecordInput,
} from "../compare/results-fixtures/runs.ts";
import {
  Status as CycleStatus,
  type Config,
  type Failure,
  type Outcome,
} from "../cycle/config.ts";
import { AssetKind } from "../results/kind.ts";
import { marshalNormalizedScorecard } from "../results/scorecard.ts";
import { testScorecard, uniformScores } from "../results/testing.ts";
import { loadAggregateLeaf } from "../runs/aggregate.ts";
import { loadAggregateRun } from "../runs/configuration-reader.ts";
import type { EvalRunEnvironment, EvalRunHooks } from "../runs/evalrun.ts";
import { FailureKind } from "../runs/failure.ts";
import { decodeCycleRecord, type CycleRecord } from "../runs/schema.ts";
import { memoryRoot, type Tree } from "../storage/testing.ts";
import { attemptComplete, runEntry } from "./attempt.ts";
import type { AttemptStream } from "./attempts.ts";
import { createQueueSink } from "./events.ts";
import type {
  Dependencies,
  EndEvent,
  Entry,
  Event,
  QueueHooks,
  QueueRun,
} from "./types.ts";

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

const ID = "x-entry";
const ASSET = "skills/x/SKILL.md";
const recordInput: CycleRecordInput = {
  providers: [{ name: "claude", requestedModel: "claude-model" }],
  scenarios: ["happy"],
};

const recordOf = (input: CycleRecordInput = {}): CycleRecord =>
  decodeCycleRecord(Buffer.from(cycleRecordText({ ...recordInput, ...input })));

const card = () =>
  marshalNormalizedScorecard(
    testScorecard({
      configuration: "with_skill",
      provider: "claude",
      scenario: "happy",
      requestedModel: "claude-model",
      scores: uniformScores(5),
    }),
  );

/** A current-only run that holds its record and every card. */
const completeTree = (): Tree => ({
  "cycle.json": Buffer.from(cycleRecordText(recordInput)),
  "happy/claude.scorecard.json": card(),
});

/** A current-only run that holds its record but no card. */
const cardlessTree = (): Tree => ({
  "cycle.json": Buffer.from(cycleRecordText(recordInput)),
});

/** Serves each output directory's retained run from memory; an unknown directory is empty. */
function serve(trees: Map<string, Tree>): EvalRunEnvironment {
  const tree = (dir: string) => trees.get(dir) ?? {};
  return {
    async openRoot(dir) {
      return memoryRoot(tree(dir));
    },
    loadLeaf: (reader, results, scenarios, providers, asset, c, models) =>
      loadAggregateLeaf(
        reader,
        results,
        scenarios,
        providers,
        asset,
        c,
        models,
        memoryRoot(tree(results)),
        ".",
      ),
    loadRun: (reader, results, scenarios, providers, es, ep) =>
      loadAggregateRun(reader, results, scenarios, providers, es, ep, {
        checkRoot: () => {},
        openRoot: async () => memoryRoot(tree(results)),
        validateManifest: async () => {},
      }),
  };
}

/**
 * Serves like `serve` and counts, per directory, the loader calls and the
 * `openRoot` calls. Every loader call after the first for a directory is
 * served that directory's tree from `later` when it has one; `openRoot` is
 * counted but never switches the tree.
 */
function countingServe(
  trees: Map<string, Tree>,
  later: Map<string, Tree> = new Map(),
): {
  environment: EvalRunEnvironment;
  loads: Map<string, number>;
  opens: Map<string, number>;
} {
  const loads = new Map<string, number>();
  const opens = new Map<string, number>();
  const bump = (counts: Map<string, number>, dir: string) => {
    const n = (counts.get(dir) ?? 0) + 1;
    counts.set(dir, n);
    return n;
  };
  const loaded = (dir: string): Tree => {
    const n = bump(loads, dir);
    return (n > 1 ? later.get(dir) : undefined) ?? trees.get(dir) ?? {};
  };
  return {
    loads,
    opens,
    environment: {
      async openRoot(dir) {
        bump(opens, dir);
        return memoryRoot(trees.get(dir) ?? {});
      },
      loadLeaf: (reader, results, scenarios, providers, asset, c, models) =>
        loadAggregateLeaf(
          reader,
          results,
          scenarios,
          providers,
          asset,
          c,
          models,
          memoryRoot(loaded(results)),
          ".",
        ),
      loadRun: (reader, results, scenarios, providers, es, ep) =>
        loadAggregateRun(reader, results, scenarios, providers, es, ep, {
          checkRoot: () => {},
          openRoot: async () => memoryRoot(loaded(results)),
          validateManifest: async () => {},
        }),
    },
  };
}

const outcomeOf = (overrides: Partial<Outcome> = {}): Outcome => ({
  classification: { Status: "", Reason: "", RetestRecommended: false },
  status: CycleStatus.Incomplete,
  err: null,
  diagnostics: null,
  report: null,
  failures: null,
  record: null,
  comparison: "",
  ...overrides,
});

const transport = (): Failure => ({
  scenario: "happy",
  configuration: "with_skill",
  provider: "claude",
  kind: FailureKind.Transport,
  err: new Error("transport broke"),
});

/** One attempt's scripted result: the outcome and the run it leaves behind. */
interface Step {
  outcome?: Outcome;
  tree?: Tree;
  throws?: unknown;
  during?: (stdout: Writer, stderr: Writer) => void;
}

const completing = (): Step => ({
  outcome: outcomeOf({
    status: CycleStatus.Complete,
    record: recordOf(),
    classification: {
      Status: "passing",
      Reason: "",
      RetestRecommended: false,
    },
  }),
  tree: completeTree(),
});

/** A cycle with one transport failure and one missing card. */
const retryable = (): Step => ({
  outcome: outcomeOf({ record: recordOf(), failures: [transport()] }),
  tree: cardlessTree(),
});

interface Harness {
  root: string;
  q: QueueRun;
  entry: Entry;
  observed: Event[];
  logged: string[];
  calls: { outputDir: string; stdout: Writer; stderr: Writer }[];
  controller: AbortController;
  startedCalls: () => number;
  run(first?: bigint): Promise<boolean>;
}

function harness(
  root: string,
  steps: Step[],
  options: {
    retries?: number;
    hooks?: QueueHooks;
    observe?: (event: Event, h: Harness) => void;
    environment?: EvalRunEnvironment;
    trees?: Map<string, Tree>;
  } = {},
): Harness {
  const trees = options.trees ?? new Map<string, Tree>();
  const observed: Event[] = [];
  const logged: string[] = [];
  const calls: Harness["calls"] = [];
  const controller = new AbortController();
  let started = 0;
  const deps: Dependencies = {
    reader: hooks,
    environment: options.environment ?? serve(trees),
    async run(_signal, config, stdout, stderr) {
      calls.push({ outputDir: config.outputDir, stdout, stderr });
      const step = steps[calls.length - 1];
      if (step === undefined) throw new Error("unexpected cycle call");
      stdout.write(`report ${calls.length}\n`);
      stderr.write(`diagnostics ${calls.length}\n`);
      step.during?.(stdout, stderr);
      if (step.throws !== undefined) throw step.throws;
      if (step.tree !== undefined) trees.set(config.outputDir, step.tree);
      return step.outcome!;
    },
    probe: async () => ({ answer: "", tail: "", error: null }),
  };
  const sink = createQueueSink({
    log: { write: (data) => logged.push(Buffer.from(data).toString("utf8")) },
    observe: (event) => {
      observed.push(event);
      options.observe?.(event, h);
    },
  });
  const config: Config = {
    repoRoot: "repo",
    skill: "x",
    providers: [{ name: "claude", model: "claude-model" }],
    outputDir: "shared-output",
    timeout: 0n,
    baseline: "",
    baselineSet: false,
    ref: "",
    outputDefaulted: false,
  };
  const h: Harness = {
    root,
    q: {
      root,
      jobs: 1,
      retries: options.retries ?? 0,
      probeFirst: false,
      deps,
      sink,
      ...(options.hooks !== undefined ? { hooks: options.hooks } : {}),
    },
    entry: { id: ID, line: 7, config },
    observed,
    logged,
    calls,
    controller,
    startedCalls: () => started,
    run: (first = 1n) =>
      runEntry(controller.signal, h.q, h.entry, first, () => {
        started++;
      }),
  };
  return h;
}

async function withRoot(body: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "queue-attempt-"));
  try {
    await body(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const attemptDir = (root: string, k: number) => join(root, ID, `attempt-${k}`);

const kinds = (events: Event[]) => events.map((e) => e.event);
const ends = (events: Event[]) =>
  events.filter((e): e is EndEvent => e.event === "end");
const warnings = (events: Event[]) =>
  events.flatMap((e) => (e.event === "diagnostic" ? [e.error.message] : []));

/** The end event without its clock-dependent head. */
function endBody(event: EndEvent) {
  const { time: _time, ...rest } = event;
  return rest;
}

describe("runEntry: one attempt", () => {
  test("a completing cycle logs start and end in attempt-1", () =>
    withRoot(async (root) => {
      const h = harness(root, [completing()]);
      const complete = await h.run();
      assert.equal(complete, true);
      assert.deepEqual(kinds(h.observed), ["start", "end"]);
      const [start] = h.observed;
      assert.ok(start?.event === "start");
      assert.deepEqual(
        { ...start, time: "" },
        {
          time: "",
          event: "start",
          entry: ID,
          attempt: 1n,
          asset: ASSET,
          line: 7,
        },
      );
      assert.equal(ends(h.observed)[0]!.retry, false);
      assert.deepEqual(
        h.calls.map((c) => c.outputDir),
        [attemptDir(root, 1)],
      );
      assert.equal(
        h.entry.config.outputDir,
        "shared-output",
        "expected the entry config to be copied, not mutated",
      );
      assert.equal(
        readFileSync(join(root, ID, "attempt-1.stdout"), "utf8"),
        "report 1\n",
      );
      assert.equal(
        readFileSync(join(root, ID, "attempt-1.stderr"), "utf8"),
        "diagnostics 1\n",
      );
      assert.equal(h.logged.length, 2);
      assert.equal(h.startedCalls(), 1, "expected started once");
    }));

  test("the same retryable failure with no retries runs once", () =>
    withRoot(async (root) => {
      const h = harness(root, [retryable()], { retries: 0 });
      assert.equal(await h.run(), false);
      assert.equal(h.calls.length, 1);
      assert.deepEqual(
        ends(h.observed).map((e) => e.retry),
        [false],
      );
    }));

  test("an attempt with a record and every card is complete", () =>
    withRoot(async (root) => {
      const h = harness(
        root,
        [{ outcome: outcomeOf({ record: recordOf() }), tree: completeTree() }],
        { retries: 1 },
      );
      assert.equal(await h.run(), true);
      assert.deepEqual(
        ends(h.observed).map((e) => e.retry),
        [false],
      );
      assert.equal(h.calls.length, 1);
    }));

  test("negative: a stream open failure emits no event and runs no cycle", () =>
    withRoot(async (root) => {
      writeFileSync(join(root, ID), "not a directory");
      const h = harness(root, [completing()]);
      assert.equal(await h.run(), false);
      assert.equal(h.calls.length, 0, "expected 0 cycle calls");
      assert.deepEqual(
        kinds(h.observed),
        ["diagnostic"],
        "expected no event after a stream open failure",
      );
      assert.deepEqual(warnings(h.observed), [
        `${ID} attempt-1: entry directory ${ID} is not a directory`,
      ]);
      assert.deepEqual(h.logged, []);
      assert.equal(h.startedCalls(), 1, "expected started once");
    }));

  test("hooks run before the start event and before the cycle", () =>
    withRoot(async (root) => {
      const order: string[] = [];
      const h = harness(root, [completing()], {
        hooks: {
          async beforeStart(entry) {
            order.push(`beforeStart ${entry.id}`);
          },
          async beforeCycle(entry) {
            order.push(`beforeCycle ${entry.id}`);
          },
        },
        observe: (event) => order.push(`event ${event.event}`),
      });
      const run = h.q.deps.run;
      h.q.deps.run = (...args) => {
        order.push("cycle");
        return run(...args);
      };
      await runEntry(h.controller.signal, h.q, h.entry, 1n, () => {
        order.push("started");
      });
      assert.deepEqual(order, [
        `beforeStart ${ID}`,
        "event start",
        "started",
        `beforeCycle ${ID}`,
        "cycle",
        "event end",
      ]);
    }));

  test("a close failure after the cycle is warned", () =>
    withRoot(async (root) => {
      const step = completing();
      step.during = (stdout) => closeSync((stdout as AttemptStream).fd);
      const h = harness(root, [step]);
      assert.equal(await h.run(), true);
      const [warning] = warnings(h.observed);
      assert.equal(
        warning,
        `${ID} attempt-1: close streams: close ${join(root, ID, "attempt-1.stdout")}: EBADF: bad file descriptor, close`,
      );
      assert.deepEqual(kinds(h.observed), ["start", "diagnostic", "end"]);
    }));

  test("a rejected completeness read is incomplete, not a panic", () =>
    withRoot(async (root) => {
      const environment = serve(new Map());
      environment.openRoot = async () => {
        throw new Error("disk gone");
      };
      const h = harness(root, [completing()], { environment });
      assert.equal(await h.run(), false);
      assert.deepEqual(kinds(h.observed), ["start", "end"]);
      assert.equal(ends(h.observed)[0]!.exit, 0);
    }));
});

describe("runEntry: retries", () => {
  test("negative: a retry starts a new attempt directory", () =>
    withRoot(async (root) => {
      const h = harness(root, [retryable(), completing()], { retries: 1 });
      const first: Record<string, Buffer> = {};
      const runs = h.q.deps.run;
      h.q.deps.run = async (signal, config, stdout, stderr) => {
        if (h.calls.length === 1)
          for (const suffix of [".stdout", ".stderr"])
            first[suffix] = readFileSync(join(root, ID, `attempt-1${suffix}`));
        return runs(signal, config, stdout, stderr);
      };
      const complete = await h.run();
      assert.equal(
        h.calls[1]?.outputDir,
        attemptDir(root, 2),
        "expected the second cycle in attempt-2",
      );
      assert.equal(complete, true);
      assert.deepEqual(
        ends(h.observed).map((e) => [e.attempt, e.retry]),
        [
          [1n, true],
          [2n, false],
        ],
      );
      for (const suffix of [".stdout", ".stderr"])
        assert.deepEqual(
          readFileSync(join(root, ID, `attempt-1${suffix}`)),
          first[suffix],
          "attempt-1 changed after the retry",
        );
      assert.equal(h.startedCalls(), 1, "expected started once");
    }));

  test("negative: an abort after the retry decision starts no attempt", () =>
    withRoot(async (root) => {
      const h = harness(root, [retryable(), completing()], {
        retries: 1,
        observe: (event, self) => {
          if (event.event === "end" && event.retry) self.controller.abort();
        },
      });
      const complete = await h.run();
      assert.equal(
        h.calls.length,
        1,
        `expected 1 cycle call, got ${h.calls.length}`,
      );
      assert.equal(complete, false);
      assert.deepEqual(
        ends(h.observed).map((e) => e.retry),
        [true],
      );
      assert.deepEqual(
        readdirSync(join(root, ID)).filter((n) => n.startsWith("attempt-2")),
        [],
      );
    }));

  test("negative: the retry budget counts from the first attempt", () =>
    withRoot(async (root) => {
      const h = harness(root, [retryable(), retryable()], { retries: 1 });
      assert.equal(await h.run(2n), false);
      const retries = ends(h.observed).map((e) => [e.attempt, e.retry]);
      assert.deepEqual(retries[0], [2n, true], "expected a retry at attempt 2");
      assert.deepEqual(retries, [
        [2n, true],
        [3n, false],
      ]);
      assert.deepEqual(
        h.calls.map((c) => c.outputDir),
        [attemptDir(root, 2), attemptDir(root, 3)],
      );
    }));

  test("negative: a retry past the largest int64 wraps and still counts one retry", () =>
    withRoot(async (root) => {
      const h = harness(root, [retryable(), retryable()], { retries: 1 });
      assert.equal(await h.run(9223372036854775807n), false);
      assert.deepEqual(
        ends(h.observed).map((e) => [e.attempt, e.retry]),
        [
          [9223372036854775807n, true],
          [-9223372036854775808n, false],
        ],
      );
      assert.deepEqual(
        h.calls.map((c) => c.outputDir),
        [
          join(root, ID, "attempt-9223372036854775807"),
          join(root, ID, "attempt--9223372036854775808"),
        ],
      );
      assert.match(
        h.logged.at(-1)!,
        /"event":"end","entry":"[^"]+","attempt":-9223372036854775808,/,
      );
    }));

  test("negative: an unreadable cycle.json leaves the attempt incomplete but a recorded failure still retries", () =>
    withRoot(async (root) => {
      // The in-memory record names one missing card with a transport failure,
      // but the attempt directory holds no cycle.json: done is false while the
      // retry decision still reads the record.
      const cycleless = (): Step => ({ ...retryable(), tree: {} });
      const h = harness(root, [cycleless(), completing()], { retries: 1 });
      assert.equal(await h.run(), true);
      assert.deepEqual(
        ends(h.observed).map((e) => [e.attempt, e.retry]),
        [
          [1n, true],
          [2n, false],
        ],
      );
      assert.equal(h.calls.length, 2, "expected the next attempt to start");
      assert.deepEqual(
        h.calls.map((c) => c.outputDir),
        [attemptDir(root, 1), attemptDir(root, 2)],
      );
      assert.equal(h.startedCalls(), 1, "expected started once");
    }));

  test("negative: an unreadable cycle.json with no retries left ends incomplete", () =>
    withRoot(async (root) => {
      const h = harness(root, [{ ...retryable(), tree: {} }], { retries: 0 });
      assert.equal(await h.run(), false);
      assert.equal(h.calls.length, 1);
      assert.deepEqual(
        ends(h.observed).map((e) => e.retry),
        [false],
      );
    }));

  test("an outcome without a record is never retried, and a complete disk run is complete", async () => {
    const attempt = async (step: Step) => {
      let result!: { complete: boolean; retries: boolean[]; calls: number };
      await withRoot(async (root) => {
        const h = harness(root, [step, completing()], { retries: 1 });
        const complete = await h.run();
        result = {
          complete,
          retries: ends(h.observed).map((e) => e.retry),
          calls: h.calls.length,
        };
      });
      return result;
    };
    // A null record with a cycle.json and every card on disk is complete.
    assert.deepEqual(
      await attempt({
        outcome: outcomeOf({ record: null }),
        tree: completeTree(),
      }),
      { complete: true, retries: [false], calls: 1 },
    );
    // A null record with a cycle.json, a missing card and a transport failure
    // is incomplete, and the failure does not make it retry.
    assert.deepEqual(
      await attempt({
        outcome: outcomeOf({ record: null, failures: [transport()] }),
        tree: cardlessTree(),
      }),
      { complete: false, retries: [false], calls: 1 },
    );
    // The same run with the record in memory is retried.
    assert.deepEqual(await attempt(retryable()), {
      complete: true,
      retries: [true, false],
      calls: 2,
    });
  });
});

describe("runEntry: one assessment per attempt", () => {
  /** The run `counted` served for attempt 1, loaded and opened how often. */
  const countsOf = (
    root: string,
    counted: ReturnType<typeof countingServe>,
  ) => ({
    loads: counted.loads.get(attemptDir(root, 1)) ?? 0,
    opens: counted.opens.get(attemptDir(root, 1)) ?? 0,
  });

  test("an attempt loads its run once, and done and retry agree", () =>
    withRoot(async (root) => {
      const trees = new Map<string, Tree>();
      // The first load sees no card; any later load would see every card.
      const counted = countingServe(
        trees,
        new Map([[attemptDir(root, 1), completeTree()]]),
      );
      const h = harness(root, [retryable(), completing()], {
        retries: 1,
        trees,
        environment: counted.environment,
      });
      assert.equal(await h.run(), true);
      assert.deepEqual(
        ends(h.observed).map((e) => [e.attempt, e.retry]),
        [
          [1n, true],
          [2n, false],
        ],
        "expected the card the first load saw missing to be retried",
      );
      assert.equal(countsOf(root, counted).loads, 1);
    }));

  test("an attempt reads cycle.json once", () =>
    withRoot(async (root) => {
      const trees = new Map<string, Tree>();
      const counted = countingServe(trees);
      const h = harness(root, [retryable()], {
        retries: 1,
        trees,
        environment: counted.environment,
      });
      await h.run();
      assert.equal(countsOf(root, counted).opens, 1);
    }));

  test("an attempt with a record and an unreadable cycle.json loads once and retries", () =>
    withRoot(async (root) => {
      const trees = new Map<string, Tree>();
      const counted = countingServe(trees);
      const h = harness(root, [{ ...retryable(), tree: {} }, completing()], {
        retries: 1,
        trees,
        environment: counted.environment,
      });
      assert.equal(await h.run(), true);
      assert.deepEqual(
        ends(h.observed).map((e) => [e.attempt, e.retry]),
        [
          [1n, true],
          [2n, false],
        ],
      );
      assert.deepEqual(countsOf(root, counted), { loads: 1, opens: 1 });
    }));

  test("every guard still loads once", () =>
    withRoot(async (root) => {
      const trees = new Map<string, Tree>();
      const counted = countingServe(trees);
      const step = retryable();
      step.outcome = {
        ...step.outcome!,
        status: CycleStatus.PreflightRejected,
      };
      const h = harness(root, [step], {
        retries: 1,
        trees,
        environment: counted.environment,
      });
      assert.equal(await h.run(), false);
      assert.deepEqual(
        ends(h.observed).map((e) => e.retry),
        [false],
      );
      assert.equal(h.calls.length, 1);
      assert.equal(countsOf(root, counted).loads, 1);
    }));

  test("a refused control binding loads once, is incomplete, and is retried", () =>
    withRoot(async (root) => {
      const trees = new Map<string, Tree>();
      const counted = countingServe(trees);
      const paired = {
        ...recordInput,
        control: pairedControl,
      } satisfies CycleRecordInput;
      const failures = ["with_skill", pairedControl.configuration].map(
        (configuration): Failure => ({
          scenario: "happy",
          configuration,
          provider: "claude",
          kind: FailureKind.Transport,
          err: new Error("transport broke"),
        }),
      );
      // The attempt directory holds the record and no configurations.json, so
      // the record is read and validated and its control cannot be bound.
      const h = harness(
        root,
        [
          {
            outcome: outcomeOf({ record: recordOf(paired), failures }),
            tree: { "cycle.json": Buffer.from(cycleRecordText(paired)) },
          },
          completing(),
        ],
        { retries: 1, trees, environment: counted.environment },
      );
      assert.equal(await h.run(), true);
      assert.deepEqual(
        ends(h.observed).map((e) => [e.attempt, e.retry]),
        [
          [1n, true],
          [2n, false],
        ],
        "expected every card to count as missing and be retried",
      );
      assert.equal(countsOf(root, counted).loads, 1);
    }));
});

describe("runEntry: a thrown attempt", () => {
  // oracle: TestQueueRecoversEntryPanic (no retry, empty failure identity)
  test("negative: a thrown attempt ends the entry without retry", () =>
    withRoot(async (root) => {
      const h = harness(root, [{ throws: new Error("boom") }], { retries: 2 });
      const complete = await h.run();
      assert.equal(complete, false);
      assert.deepEqual(kinds(h.observed), ["start", "panic", "end"]);
      assert.deepEqual(h.observed[1], {
        event: "panic",
        entry: ID,
        attempt: 1n,
        message: "panic: boom",
      });
      assert.deepEqual(endBody(ends(h.observed)[0]!), {
        event: "end",
        entry: ID,
        attempt: 1n,
        asset: ASSET,
        commit: null,
        digest: null,
        classification: null,
        comparison: null,
        failures: [
          {
            scenario: "",
            configuration: "",
            provider: "",
            kind: "",
            message: "panic: boom",
          },
        ],
        exit: 1,
        retry: false,
      });
      assert.match(
        h.logged[1]!,
        /"failures":\[\{"scenario":"","configuration":"","provider":"","kind":"","message":"panic: boom"\}\],"exit":1,"retry":false\}\n$/,
      );
      assert.equal(h.calls.length, 1);
      assert.equal(existsSync(attemptDir(root, 2) + ".stdout"), false);
      for (const suffix of [".stdout", ".stderr"] as const)
        assert.throws(
          () =>
            (suffix === ".stdout"
              ? h.calls[0]!.stdout
              : h.calls[0]!.stderr
            ).write("late"),
          {
            message: `write ${join(root, ID, `attempt-1${suffix}`)}: file already closed`,
          },
        );
      assert.equal(h.startedCalls(), 1, "expected started once");
    }));

  test("a thrown non-error is printed with its string form", () =>
    withRoot(async (root) => {
      const h = harness(root, [{ throws: "plain" }]);
      assert.equal(await h.run(), false);
      assert.equal(ends(h.observed)[0]!.failures[0]!.message, "panic: plain");
    }));
});

describe("runEntry: end event fields", () => {
  async function endOf(
    outcome: Partial<Outcome>,
  ): Promise<{ end: EndEvent; line: string }> {
    let result!: { end: EndEvent; line: string };
    await withRoot(async (root) => {
      const h = harness(root, [{ outcome: outcomeOf(outcome) }]);
      await h.run();
      result = { end: ends(h.observed)[0]!, line: h.logged[1]! };
    });
    return result;
  }

  test("negative: the commit is recorded when the source has one", async () => {
    const { end } = await endOf({
      record: recordOf({ source: { kind: "ref", commit: "abc123" } }),
    });
    assert.equal(end.commit, "abc123", "expected commit abc123");
  });

  test("negative: an empty commit is null", async () => {
    const { end } = await endOf({
      record: recordOf({ source: { kind: "ref", commit: "" } }),
    });
    assert.equal(
      end.commit,
      null,
      "expected no commit for an empty source commit",
    );
  });

  test("a non-string commit is null", async () => {
    const { end } = await endOf({
      record: recordOf({ source: { kind: "ref", commit: 5 } }),
    });
    assert.equal(end.commit, null);
  });

  test("a null source has no commit", async () => {
    const { end } = await endOf({ record: { ...recordOf(), source: null } });
    assert.equal(end.commit, null);
  });

  test("the digest comes from the record", async () => {
    assert.equal(
      (await endOf({ record: recordOf({ digest: "d".repeat(64) }) })).end
        .digest,
      "d".repeat(64),
    );
    assert.equal(
      (await endOf({ record: recordOf({ digest: null }) })).end.digest,
      null,
    );
    assert.equal((await endOf({ record: null })).end.digest, null);
  });

  test("the classification is null when empty", async () => {
    assert.equal(
      (await endOf({})).end.classification,
      null,
      "expected no classification when empty",
    );
    const { end } = await endOf({
      classification: {
        Status: "regressed",
        Reason: "",
        RetestRecommended: false,
      },
    });
    assert.equal(end.classification, "regressed");
  });

  test("the comparison passes through", async () => {
    const { end } = await endOf({
      record: recordOf({ control: pairedControl }),
      comparison: "improved",
    });
    assert.equal(end.comparison, "improved");
  });

  test("negative: a paired record with no comparison is incomplete", async () => {
    const { end } = await endOf({
      record: recordOf({ control: pairedControl }),
    });
    assert.equal(
      end.comparison,
      "incomplete",
      'expected comparison "incomplete"',
    );
  });

  test("a current-only record has no comparison", async () => {
    assert.equal((await endOf({ record: recordOf() })).end.comparison, null);
  });

  test("an argument-rejected cycle retains exit 2", async () => {
    const { end } = await endOf({ status: CycleStatus.ArgumentRejected });
    assert.equal(end.exit, 2);
  });

  test("negative: cycle failure records carry no message", async () => {
    const { end, line } = await endOf({ failures: [transport()] });
    assert.deepEqual(
      end.failures,
      [
        {
          scenario: "happy",
          configuration: "with_skill",
          provider: "claude",
          kind: "transport",
          message: "",
        },
      ],
      "expected no message on a cycle failure record",
    );
    assert.ok(
      line.includes(
        '"failures":[{"scenario":"happy","configuration":"with_skill","provider":"claude","kind":"transport"}]',
      ),
      "expected no message on a cycle failure record",
    );
  });

  test("no failures are an empty list", async () => {
    const { end, line } = await endOf({});
    assert.deepEqual(end.failures, []);
    assert.ok(line.includes('"failures":[]'));
  });
});

describe("attemptComplete", () => {
  const deps = (trees: Map<string, Tree>, environment = serve(trees)) => ({
    reader: hooks,
    environment,
  });

  test("a complete run is complete", async () => {
    const trees = new Map([["run", completeTree()]]);
    assert.equal(await attemptComplete(deps(trees), "run"), true);
  });

  test("negative: a run with a missing card is incomplete", async () => {
    const trees = new Map([["run", cardlessTree()]]);
    assert.equal(await attemptComplete(deps(trees), "run"), false);
  });

  test("a run without cycle.json is incomplete", async () => {
    assert.equal(await attemptComplete(deps(new Map()), "run"), false);
  });

  test("negative: a rejected load is incomplete", async () => {
    const trees = new Map([["run", completeTree()]]);
    const environment = serve(trees);
    environment.loadLeaf = async () => {
      throw new Error("read failed");
    };
    assert.equal(await attemptComplete(deps(trees, environment), "run"), false);
  });
});
