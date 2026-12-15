import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { retainedRunReader } from "../cli/retained-reader.ts";
import {
  cycleRecordText,
  writeCurrentRun,
  type CycleRecordInput,
} from "../compare/results-fixtures/runs.ts";
import {
  Status as CycleStatus,
  type Config,
  type Outcome,
  type Provider,
} from "../cycle/config.ts";
import { message } from "../platform/error-message.ts";
import { AssetKind } from "../results/kind.ts";
import { marshalNormalizedScorecard } from "../results/scorecard.ts";
import { testScorecard, uniformScores } from "../results/testing.ts";
import { loadAggregateLeaf } from "../runs/aggregate.ts";
import { loadAggregateRun } from "../runs/configuration-reader.ts";
import type { EvalRunEnvironment, EvalRunHooks } from "../runs/evalrun.ts";
import { memoryRoot, type Tree } from "../storage/testing.ts";
import { latestAttempt } from "./attempts.ts";
import { createQueueSink } from "./events.ts";
import { execute } from "./execute.ts";
import {
  Status,
  type Dependencies,
  type Entry,
  type Event,
  type ProbeFunction,
  type QueueHooks,
  type QueueLog,
  type QueueRun,
  type SummaryEvent,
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

const recordInput: CycleRecordInput = {
  providers: [{ name: "claude", requestedModel: "claude-model" }],
  scenarios: ["happy"],
};

/** A current-only run that holds its record and every card. */
const completeTree = (): Tree => ({
  "cycle.json": Buffer.from(cycleRecordText(recordInput)),
  "happy/claude.scorecard.json": marshalNormalizedScorecard(
    testScorecard({
      configuration: "with_skill",
      provider: "claude",
      scenario: "happy",
      requestedModel: "claude-model",
      scores: uniformScores(5),
    }),
  ),
});

/**
 * Serves each output directory's retained run from memory. `everywhere`
 * serves a complete run for every directory, so a skip can only come from a
 * directory the queue chose to judge.
 */
function serve(
  trees: Map<string, Tree>,
  everywhere = false,
): EvalRunEnvironment {
  const tree = (dir: string) =>
    everywhere ? completeTree() : (trees.get(dir) ?? {});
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

const outcomeOf = (status: CycleStatus): Outcome => ({
  classification: { Status: "", Reason: "", RetestRecommended: false },
  status,
  err: null,
  diagnostics: null,
  report: null,
  failures: null,
  record: null,
  comparison: "",
});

function entryOf(
  index: number,
  providers: Provider[] = [{ name: "claude", model: "claude-model" }],
): Entry {
  const config: Config = {
    repoRoot: "repo",
    skill: "x",
    providers,
    outputDir: "shared-output",
    timeout: 0n,
    baseline: "",
    baselineSet: false,
    ref: "",
    outputDefaulted: false,
  };
  return { id: `entry-${index + 1}`, line: index + 1, config };
}

/** What one fake cycle does: whether it leaves a complete run, and anything it waits for. */
type Cycle = (
  index: number,
  config: Config,
  signal: AbortSignal,
) => Promise<"complete" | "incomplete">;

const completes: Cycle = async () => "complete";

interface Harness {
  q: QueueRun;
  controller: AbortController;
  observed: Event[];
  logged: string[];
  calls: string[];
  probed: Provider[];
  trees: Map<string, Tree>;
  execute(): Promise<Status>;
}

function harness(
  root: string,
  entries: Entry[],
  options: {
    jobs?: number;
    cycle?: Cycle;
    probe?: ProbeFunction;
    hooks?: QueueHooks;
    log?: QueueLog;
    everywhere?: boolean;
    realReader?: boolean;
  } = {},
): Harness {
  const trees = new Map<string, Tree>();
  const observed: Event[] = [];
  const logged: string[] = [];
  const calls: string[] = [];
  const probed: Provider[] = [];
  const controller = new AbortController();
  const cycle = options.cycle ?? completes;
  const deps: Dependencies = {
    reader: options.realReader === true ? retainedRunReader : hooks,
    ...(options.realReader === true
      ? {}
      : { environment: serve(trees, options.everywhere) }),
    async run(signal, config) {
      const index = entries.findIndex((e) =>
        config.outputDir.startsWith(join(root, e.id)),
      );
      calls.push(entries[index]!.id);
      const result = await cycle(index, config, signal);
      if (result === "complete" && options.realReader !== true)
        trees.set(config.outputDir, completeTree());
      return outcomeOf(
        result === "complete" ? CycleStatus.Complete : CycleStatus.Incomplete,
      );
    },
    probe:
      options.probe ??
      (async (_signal, target) => {
        probed.push(target);
        return { answer: "ok", tail: "", error: null };
      }),
  };
  const sink = createQueueSink({
    log: options.log ?? {
      write: (data) => logged.push(Buffer.from(data).toString("utf8")),
    },
    observe: (event) => observed.push(event),
  });
  const q: QueueRun = {
    root,
    jobs: options.jobs ?? 1,
    retries: 0,
    probeFirst: options.probe !== undefined,
    deps,
    sink,
    ...(options.hooks !== undefined ? { hooks: options.hooks } : {}),
  };
  return {
    q,
    controller,
    observed,
    logged,
    calls,
    probed,
    trees,
    execute: () => execute(controller.signal, q, entries),
  };
}

async function withRoot(body: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "queue-execute-"));
  try {
    await body(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const kinds = (events: Event[]) => events.map((e) => e.event);
const warnings = (events: Event[]) =>
  events.flatMap((e) => (e.event === "diagnostic" ? [e.error.message] : []));
const summaries = (events: Event[]) =>
  events.filter((e): e is SummaryEvent => e.event === "summary");
const summary = (complete: number, incomplete: number, skipped: number) => ({
  event: "summary",
  complete,
  incomplete,
  skipped,
});
const startsOf = (events: Event[]) =>
  events.flatMap((e) => (e.event === "start" ? [e.entry] : []));
const skipsOf = (events: Event[]) =>
  events.flatMap((e) =>
    e.event === "skip" ? [{ entry: e.entry, attempt: e.attempt }] : [],
  );

/** Leaves a stream file of attempt `k` so the entry's latest attempt is `k`. */
function seedAttempt(root: string, id: string, name: string, data = ""): void {
  mkdirSync(join(root, id), { recursive: true });
  writeFileSync(join(root, id, name), data);
}

/** Creates a real symlink, or reports that this host cannot. */
function trySymlink(target: string, path: string): boolean {
  try {
    symlinkSync(target, path, "dir");
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES") return false;
    throw error;
  }
}

describe("execute: resume", () => {
  test(
    "negative: a complete entry is skipped on resume",
    { timeout: 120_000 },
    () =>
      withRoot(async (root) => {
        const entries = [entryOf(0), entryOf(1)];
        const cycle: Cycle = async (_index, config) => {
          writeCurrentRun(config.outputDir, { variant: "passing" });
          return "complete";
        };
        const first = harness(root, entries, { cycle, realReader: true });
        assert.equal(await first.execute(), Status.Complete);
        assert.deepEqual(kinds(first.observed), [
          "start",
          "end",
          "start",
          "end",
          "summary",
        ]);
        assert.deepEqual(summaries(first.observed), [summary(2, 0, 0)]);

        const second = harness(root, entries, { cycle, realReader: true });
        assert.equal(await second.execute(), Status.Complete);
        assert.equal(
          second.calls.length,
          0,
          `expected 0 cycle calls, got ${second.calls.length}`,
        );
        assert.deepEqual(skipsOf(second.observed), [
          { entry: "entry-1", attempt: 1n },
          { entry: "entry-2", attempt: 1n },
        ]);
        assert.deepEqual(kinds(second.observed), ["skip", "skip", "summary"]);
        assert.deepEqual(summaries(second.observed), [summary(0, 0, 2)]);
        for (const entry of entries)
          for (const name of [
            "attempt-2",
            "attempt-2.stdout",
            "attempt-2.stderr",
          ])
            assert.equal(
              existsSync(join(root, entry.id, name)),
              false,
              `${entry.id}/${name} exists`,
            );
        assert.equal(second.logged.length, 2);
        assert.match(
          second.logged[0]!,
          /^\{"time":"[^"]+","event":"skip","entry":"entry-1","attempt":1\}\n$/,
        );
      }),
  );

  test("negative: resume starts a new attempt directory", () =>
    withRoot(async (root) => {
      const entry = entryOf(0);
      seedAttempt(root, entry.id, "attempt-1.stdout", "earlier report\n");
      const before = readFileSync(join(root, entry.id, "attempt-1.stdout"));
      const h = harness(root, [entry]);
      const status = await h.execute();
      for (const name of ["attempt-2.stdout", "attempt-2.stderr"])
        assert.ok(existsSync(join(root, entry.id, name)), "attempt-2 missing");
      assert.deepEqual(
        readFileSync(join(root, entry.id, "attempt-1.stdout")),
        before,
      );
      assert.deepEqual(readdirSync(join(root, entry.id)).sort(), [
        "attempt-1.stdout",
        "attempt-2.stderr",
        "attempt-2.stdout",
      ]);
      const start = h.observed.find((e) => e.event === "start");
      assert.ok(start?.event === "start");
      assert.equal(start.attempt, 2n);
      assert.equal(status, Status.Complete);
    }));

  test("a stream file alone counts as the latest attempt", () =>
    withRoot(async (root) => {
      const entry = entryOf(0);
      seedAttempt(root, entry.id, "attempt-3.stderr");
      const h = harness(root, [entry]);
      assert.equal(await h.execute(), Status.Complete);
      const start = h.observed.find((e) => e.event === "start");
      assert.ok(start?.event === "start");
      assert.equal(start.attempt, 4n);
      assert.ok(existsSync(join(root, entry.id, "attempt-4.stdout")));
    }));

  test("negative: resume judges the latest attempt, not the first", () =>
    withRoot(async (root) => {
      const entry = entryOf(0);
      seedAttempt(root, entry.id, "attempt-1.stdout");
      seedAttempt(root, entry.id, "attempt-2.stdout");
      const h = harness(root, [entry]);
      h.trees.set(join(root, entry.id, "attempt-2"), completeTree());
      const status = await h.execute();
      assert.equal(
        h.calls.length,
        0,
        `expected 0 cycle calls, got ${h.calls.length}`,
      );
      assert.deepEqual(
        skipsOf(h.observed),
        [{ entry: entry.id, attempt: 2n }],
        "expected a skip of attempt 2",
      );
      assert.deepEqual(summaries(h.observed), [summary(0, 0, 1)]);
      assert.equal(status, Status.Complete);
    }));

  test("negative: a complete earlier attempt does not skip an incomplete latest one", () =>
    withRoot(async (root) => {
      const entry = entryOf(0);
      seedAttempt(root, entry.id, "attempt-1.stdout");
      seedAttempt(root, entry.id, "attempt-2.stdout");
      const h = harness(root, [entry]);
      h.trees.set(join(root, entry.id, "attempt-1"), completeTree());
      const status = await h.execute();
      const starts = h.observed.flatMap((e) =>
        e.event === "start" ? [e.attempt] : [],
      );
      assert.deepEqual(
        starts,
        [3n],
        `expected a start of attempt 3, got [${starts.join(",")}]`,
      );
      assert.deepEqual(skipsOf(h.observed), []);
      assert.ok(existsSync(join(root, entry.id, "attempt-3.stdout")));
      assert.equal(status, Status.Complete);
    }));

  test("the summary counts complete, skipped and incomplete entries", () =>
    withRoot(async (root) => {
      const entries = [entryOf(0), entryOf(1), entryOf(2)];
      seedAttempt(root, entries[0]!.id, "attempt-1.stdout");
      const h = harness(root, entries, {
        cycle: async (index) => (index === 1 ? "complete" : "incomplete"),
      });
      h.trees.set(join(root, entries[0]!.id, "attempt-1"), completeTree());
      assert.equal(await h.execute(), Status.Incomplete);
      assert.deepEqual(skipsOf(h.observed), [
        { entry: "entry-1", attempt: 1n },
      ]);
      assert.deepEqual(h.calls, ["entry-2", "entry-3"]);
      assert.deepEqual(summaries(h.observed), [summary(1, 1, 1)]);
      assert.equal(h.observed.at(-1)?.event, "summary");
    }));
});

describe("execute: resume beyond 2^53", () => {
  const startsWithAttempt = (events: Event[]) =>
    events.flatMap((e) => (e.event === "start" ? [e.attempt] : []));
  /** The logged line without its clock-dependent time field. */
  const untimed = (line: string) => line.replace(/^\{"time":"[^"]+",/, "{");

  test("negative: resume judges attempt-9007199254740993, not its rounded neighbour", () =>
    withRoot(async (root) => {
      const entry = entryOf(0);
      seedAttempt(root, entry.id, "attempt-9007199254740992.stdout");
      seedAttempt(root, entry.id, "attempt-9007199254740993.stderr");
      const h = harness(root, [entry]);
      h.trees.set(
        join(root, entry.id, "attempt-9007199254740993"),
        completeTree(),
      );
      assert.equal(await h.execute(), Status.Complete);
      assert.deepEqual(h.calls, []);
      assert.deepEqual(skipsOf(h.observed), [
        { entry: entry.id, attempt: 9007199254740993n },
      ]);
      assert.deepEqual(h.logged.map(untimed), [
        `{"event":"skip","entry":"entry-1","attempt":9007199254740993}\n`,
      ]);
    }));

  test("negative: resume after attempt-9007199254740993 starts attempt-9007199254740994", () =>
    withRoot(async (root) => {
      const entry = entryOf(0);
      seedAttempt(root, entry.id, "attempt-9007199254740992.stdout");
      mkdirSync(join(root, entry.id, "attempt-9007199254740993"));
      const h = harness(root, [entry]);
      assert.equal(await h.execute(), Status.Complete);
      assert.deepEqual(startsWithAttempt(h.observed), [9007199254740994n]);
      assert.deepEqual(readdirSync(join(root, entry.id)).sort(), [
        "attempt-9007199254740992.stdout",
        "attempt-9007199254740993",
        "attempt-9007199254740994.stderr",
        "attempt-9007199254740994.stdout",
      ]);
      assert.equal(
        untimed(h.logged[0]!),
        `{"event":"start","entry":"entry-1","attempt":9007199254740994,"asset":"skills/x/SKILL.md","line":1}\n`,
      );
      assert.match(
        h.logged[1]!,
        /"event":"end","entry":"entry-1","attempt":9007199254740994,/,
      );
    }));

  test("negative: a complete attempt-9223372036854775807 is skipped at that number", () =>
    withRoot(async (root) => {
      const entry = entryOf(0);
      seedAttempt(root, entry.id, "attempt-9223372036854775807.stdout");
      const h = harness(root, [entry]);
      h.trees.set(
        join(root, entry.id, "attempt-9223372036854775807"),
        completeTree(),
      );
      assert.equal(await h.execute(), Status.Complete);
      assert.deepEqual(h.logged.map(untimed), [
        `{"event":"skip","entry":"entry-1","attempt":9223372036854775807}\n`,
      ]);
    }));

  test("negative: the attempt after the largest int64 wraps to the smallest, as Go's int does", () =>
    withRoot(async (root) => {
      const entry = entryOf(0);
      seedAttempt(root, entry.id, "attempt-9223372036854775807.stdout");
      const h = harness(root, [entry]);
      assert.equal(await h.execute(), Status.Complete);
      assert.deepEqual(startsWithAttempt(h.observed), [-9223372036854775808n]);
      for (const suffix of [".stdout", ".stderr"])
        assert.ok(
          existsSync(
            join(root, entry.id, `attempt--9223372036854775808${suffix}`),
          ),
          `attempt--9223372036854775808${suffix} missing`,
        );
      assert.equal(
        untimed(h.logged[0]!),
        `{"event":"start","entry":"entry-1","attempt":-9223372036854775808,"asset":"skills/x/SKILL.md","line":1}\n`,
      );
      // The wrapped name is not an attempt name, so the next resume still
      // finds attempt-9223372036854775807 the latest.
      assert.equal(latestAttempt(join(root, entry.id)), 9223372036854775807n);
    }));
});

describe("execute: entry refusals", () => {
  test("negative: a symlinked entry is rejected before resume", async (t) =>
    withRoot(async (root) => {
      const outside = mkdtempSync(join(tmpdir(), "queue-execute-outside-"));
      try {
        const entries = [
          entryOf(0, [{ name: "codex", model: "codex-only" }]),
          entryOf(1),
        ];
        const id = entries[0]!.id;
        mkdirSync(join(outside, "attempt-1"));
        if (!trySymlink(outside, join(root, id))) {
          t.skip("symlinks cannot be created on this host");
          return;
        }
        const probed: Provider[] = [];
        const h = harness(root, entries, {
          everywhere: true,
          probe: async (_signal, target) => {
            probed.push(target);
            return { answer: "ok", tail: "", error: null };
          },
        });
        const status = await h.execute();
        assert.deepEqual(
          skipsOf(h.observed).filter((s) => s.entry === id),
          [],
          "expected no skip event for a symlinked entry",
        );
        assert.equal(status, Status.Incomplete);
        assert.deepEqual(warnings(h.observed), [
          `${id} attempt-1: entry directory ${id} is a symlink; queue will not follow it`,
        ]);
        assert.deepEqual(startsOf(h.observed), ["entry-2"]);
        assert.deepEqual(probed, [{ name: "claude", model: "claude-model" }]);
        assert.deepEqual(summaries(h.observed), [summary(1, 1, 0)]);
        assert.deepEqual(readdirSync(outside), ["attempt-1"]);
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    }));

  // oracle: TestQueueRefusesLateEntrySymlink
  test("an entry symlinked after dispatch began is refused without events", async (t) =>
    withRoot(async (root) => {
      const outside = mkdtempSync(join(tmpdir(), "queue-execute-outside-"));
      try {
        const probe = join(root, "probe-link");
        if (!trySymlink(outside, probe)) {
          t.skip("symlinks cannot be created on this host");
          return;
        }
        rmSync(probe);
        const entries = [entryOf(0), entryOf(1)];
        const id = entries[1]!.id;
        const h = harness(root, entries, {
          hooks: {
            awaitStart(index) {
              if (index === 0) symlinkSync(outside, join(root, id), "dir");
            },
          },
        });
        assert.equal(await h.execute(), Status.Incomplete);
        assert.deepEqual(warnings(h.observed), [
          `${id} attempt-1: entry directory ${id} is a symlink; queue will not follow it`,
        ]);
        assert.ok(
          !h.logged.some((line) => line.includes(id)),
          `refused entry emitted event: ${h.logged.join("")}`,
        );
        assert.deepEqual(h.calls, ["entry-1"]);
        assert.deepEqual(summaries(h.observed), [summary(1, 1, 0)]);
        assert.deepEqual(readdirSync(outside), []);
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    }));

  test("negative: a listing failure does not run the entry", () =>
    withRoot(async (root) => {
      const entries = [entryOf(0), entryOf(1)];
      const id = entries[0]!.id;
      writeFileSync(join(root, id), "not a directory");
      let expected: string;
      try {
        latestAttempt(join(root, id));
        // Go reads a file at the entry path as a missing directory on win32,
        // so the entry is released and the attempt runner refuses it.
        expected = `${id} attempt-1: entry directory ${id} is not a directory`;
      } catch (error) {
        expected = `${id}: ${message(error)}`;
      }
      const h = harness(root, entries);
      assert.equal(await h.execute(), Status.Incomplete);
      assert.ok(
        !startsOf(h.observed).includes(id),
        `expected no start for ${id}`,
      );
      assert.deepEqual(
        warnings(h.observed),
        [expected],
        `expected only the listing warning for ${id}`,
      );
      assert.deepEqual(h.calls, ["entry-2"]);
      assert.deepEqual(summaries(h.observed), [summary(1, 1, 0)]);
    }));
});

describe("execute: probe", () => {
  test("negative: a failed probe rejects the queue", () =>
    withRoot(async (root) => {
      const h = harness(root, [entryOf(0)], {
        probe: async () => ({ answer: "no", tail: "", error: null }),
      });
      const status = await h.execute();
      assert.equal(
        status,
        Status.ProbeRejected,
        `expected probe-rejected, got ${status}`,
      );
      assert.equal(h.calls.length, 0);
      assert.deepEqual(kinds(h.observed), ["probe", "probe-failure"]);
    }));

  test("negative: an interrupted probe continues to the summary", () =>
    withRoot(async (root) => {
      const entries = [entryOf(0), entryOf(1)];
      seedAttempt(root, entries[0]!.id, "attempt-1.stdout");
      let h: Harness;
      h = harness(root, entries, {
        probe: async () => {
          h.controller.abort();
          return { answer: "", tail: "", error: new Error("interrupted") };
        },
      });
      h.trees.set(join(root, entries[0]!.id, "attempt-1"), completeTree());
      const status = await h.execute();
      assert.equal(
        status,
        Status.Incomplete,
        `expected incomplete, got ${status}`,
      );
      assert.deepEqual(kinds(h.observed), ["diagnostic", "skip", "summary"]);
      assert.deepEqual(warnings(h.observed), [
        "probe interrupted; no cycle started",
      ]);
      assert.equal(h.calls.length, 0);
      assert.deepEqual(summaries(h.observed), [summary(0, 1, 1)]);
    }));

  test("probing runs once over the entries before any attempt", () =>
    withRoot(async (root) => {
      const h = harness(root, [entryOf(0), entryOf(1)], {
        probe: async () => {
          assert.equal(h.calls.length, 0);
          return { answer: "OK.", tail: "", error: null };
        },
      });
      assert.equal(await h.execute(), Status.Complete);
      assert.deepEqual(kinds(h.observed), [
        "probe",
        "start",
        "end",
        "start",
        "end",
        "summary",
      ]);
    }));
});

describe("execute: scheduling", () => {
  test("negative: at most jobs entries run at once", () =>
    withRoot(async (root) => {
      let inFlight = 0;
      let most = 0;
      const h = harness(
        root,
        [0, 1, 2, 3].map((i) => entryOf(i)),
        {
          jobs: 2,
          cycle: async (index) => {
            inFlight++;
            most = Math.max(most, inFlight);
            // The second entry finishes first, so start order cannot follow
            // completion order by accident.
            await new Promise((resolve) =>
              setTimeout(resolve, index === 1 ? 5 : 30),
            );
            inFlight--;
            return "complete";
          },
        },
      );
      assert.equal(await h.execute(), Status.Complete);
      assert.ok(most <= 2, `expected at most 2 cycles in flight, got ${most}`);
      assert.equal(most, 2);
      assert.deepEqual(startsOf(h.observed), [
        "entry-1",
        "entry-2",
        "entry-3",
        "entry-4",
      ]);
      assert.deepEqual(summaries(h.observed), [summary(4, 0, 0)]);
    }));

  // oracle: TestQueueStartsEntriesInFileOrderUnderJobs
  test("negative: starts follow file order under jobs", () =>
    withRoot(async (root) => {
      const entries = [entryOf(0), entryOf(1)];
      let secondStarted!: () => void;
      const second = new Promise<void>((resolve) => (secondStarted = resolve));
      let dispatcherWaiting!: () => void;
      const waiting = new Promise<void>(
        (resolve) => (dispatcherWaiting = resolve),
      );
      const lines: number[] = [];
      const h = harness(root, entries, {
        jobs: 2,
        log: {
          write(data) {
            const event = JSON.parse(Buffer.from(data).toString("utf8")) as {
              event: string;
              entry: string;
              line: number;
            };
            if (event.event !== "start") return;
            lines.push(event.line);
            if (event.entry === entries[1]!.id) secondStarted();
          },
        },
        hooks: {
          async beforeStart(entry) {
            if (entry.id === entries[0]!.id)
              await Promise.race([second, waiting]);
          },
          awaitStart(index) {
            if (index === 0) dispatcherWaiting();
          },
        },
      });
      assert.equal(await h.execute(), Status.Complete);
      assert.deepEqual(
        lines,
        [1, 2],
        `start events by queue line [${lines.join(",")}], want [1,2] (file order)`,
      );
    }));

  test("negative: an abort stops launching", () =>
    withRoot(async (root) => {
      let h: Harness;
      h = harness(root, [entryOf(0), entryOf(1)], {
        cycle: async () => {
          h.controller.abort();
          return "incomplete";
        },
      });
      const status = await h.execute();
      assert.equal(
        h.calls.length,
        1,
        `expected 1 cycle call, got ${h.calls.length}`,
      );
      assert.deepEqual(startsOf(h.observed), ["entry-1"]);
      assert.deepEqual(summaries(h.observed), [summary(0, 2, 0)]);
      assert.equal(status, Status.Incomplete);
    }));

  // oracle: TestQueueLogWriteFailureExitsOne
  test("a lost queue.jsonl write makes a complete queue incomplete after the summary", () =>
    withRoot(async (root) => {
      let writes = 0;
      const h = harness(root, [entryOf(0)], {
        log: {
          write() {
            writes++;
            if (writes > 1) throw new Error("disk full");
          },
        },
      });
      const status = await h.execute();
      assert.equal(
        status,
        Status.Incomplete,
        `expected incomplete, got ${status}`,
      );
      assert.deepEqual(summaries(h.observed), [summary(1, 0, 0)]);
      assert.deepEqual(kinds(h.observed), [
        "start",
        "diagnostic",
        "end",
        "summary",
        "diagnostic",
      ]);
      assert.deepEqual(warnings(h.observed), [
        "write queue.jsonl: disk full",
        "queue.jsonl is missing events after a write failure: disk full",
      ]);
    }));
});
