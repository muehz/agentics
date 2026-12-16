import assert from "node:assert/strict";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import {
  Status as CycleStatus,
  type Config,
  type Outcome,
} from "../cycle/config.ts";
import { FailureKind } from "../runs/failure.ts";
import { decodeCycleRecord } from "../runs/schema.ts";
import { AssetKind } from "../results/kind.ts";
import { loadAggregateLeaf } from "../runs/aggregate.ts";
import { loadAggregateRun } from "../runs/configuration-reader.ts";
import type { EvalRunEnvironment, EvalRunHooks } from "../runs/evalrun.ts";
import { cycleRecordText } from "../compare/results-fixtures/runs.ts";
import { marshalNormalizedScorecard } from "../results/scorecard.ts";
import { testScorecard, uniformScores } from "../results/testing.ts";
import { memoryRoot, type Tree } from "../storage/testing.ts";
import { openQueueLog } from "./attempts.ts";
import { run, type QueueLogHandle } from "./run.ts";
import {
  Status,
  type Dependencies,
  type Entry,
  type Event,
  type Options,
  type ProbeFunction,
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

const recordInput = {
  providers: [{ name: "claude", requestedModel: "claude-model" }],
  scenarios: ["happy"],
};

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

interface World {
  base: string;
  repo: string;
  root: string;
  observed: Event[];
  entries: Entry[];
  options: Options;
  deps: Dependencies;
}

/** "retryable" leaves a record without its card and one transport failure, so a retry is owed. */
type Cycle = (
  config: Config,
) => Promise<"complete" | "incomplete" | "retryable">;

/** A scratch directory holding a repository with the skills named, and a deps built over a fake cycle. */
async function withWorld(
  body: (world: World) => Promise<void>,
  setup: {
    cycle?: Cycle;
    probe?: ProbeFunction;
    observe?: (event: Event) => void;
    skills?: string[];
  } = {},
): Promise<void> {
  const base = mkdtempSync(join(tmpdir(), "queue-run-"));
  try {
    const repo = join(base, "repo");
    const skills = setup.skills ?? ["a", "b"];
    for (const skill of skills) {
      mkdirSync(join(repo, "skills", skill), { recursive: true });
      writeFileSync(join(repo, "skills", skill, "SKILL.md"), "# skill\n");
    }
    const root = join(base, "queue");
    const trees = new Map<string, Tree>();
    const observed: Event[] = [];
    const entries: Entry[] = skills.map((skill, index) => ({
      id: `entry-${index + 1}`,
      line: index + 1,
      config: {
        repoRoot: repo,
        skill,
        providers: [{ name: "claude", model: "claude-model" }],
        outputDir: "shared-output",
        timeout: 0n,
        baseline: "",
        baselineSet: false,
        ref: "",
        outputDefaulted: false,
      },
    }));
    const cycle = setup.cycle ?? (async () => "complete" as const);
    const deps: Dependencies = {
      reader: hooks,
      environment: serve(trees),
      async run(_signal, config) {
        const result = await cycle(config);
        if (result === "retryable") {
          trees.set(config.outputDir, {
            "cycle.json": Buffer.from(cycleRecordText(recordInput)),
          });
          return {
            ...outcomeOf(CycleStatus.Incomplete),
            record: decodeCycleRecord(
              Buffer.from(cycleRecordText(recordInput)),
            ),
            failures: [
              {
                scenario: "happy",
                configuration: "with_skill",
                provider: "claude",
                kind: FailureKind.Transport,
                err: new Error("transport broke"),
              },
            ],
          };
        }
        if (result === "complete") trees.set(config.outputDir, completeTree());
        return outcomeOf(
          result === "complete" ? CycleStatus.Complete : CycleStatus.Incomplete,
        );
      },
      probe:
        setup.probe ?? (async () => ({ answer: "ok", tail: "", error: null })),
      observe: (event) => {
        observed.push(event);
        setup.observe?.(event);
      },
    };
    await body({
      base,
      repo,
      root,
      observed,
      entries,
      options: { root, jobs: 1, retries: 0, probe: false },
      deps,
    });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

const never = new AbortController().signal;
const diagnostics = (events: Event[]) =>
  events.flatMap((e) => (e.event === "diagnostic" ? [e.error.message] : []));
const logLines = (root: string) =>
  readFileSync(join(root, "queue.jsonl"), "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

function trySymlink(target: string, link: string): boolean {
  try {
    symlinkSync(target, link, "dir");
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") return false;
    throw error;
  }
}

/**
 * The real log with its descriptor closed underneath, so the handle's own close fails and labels the failure.
 * The reason is Node's text; Go's is "input/output error"-style, a recorded gap in the Go error mapping.
 */
function failingClose(root: string): QueueLogHandle {
  const log = openQueueLog(root);
  return {
    write: (data) => log.write(data),
    close() {
      closeSync(log.fd);
      log.close();
    },
  };
}

describe("run", () => {
  // oracle: TestQueueCreatesPrivateFiles (queue root 0700)
  test("claims the root, runs both entries, and releases the lock", async () => {
    await withWorld(async ({ root, entries, options, deps, observed }) => {
      const result = await run(never, entries, options, deps);
      assert.deepEqual(result, { status: Status.Complete, error: null });
      assert.equal(existsSync(join(root, "queue.lock")), false);
      const text = readFileSync(join(root, "queue.jsonl"), "utf8");
      assert.equal(text.split("\n").length, 5);
      assert.ok(text.endsWith("\n"));
      assert.deepEqual(
        logLines(root).map((l) => [l.event, l.entry, l.line]),
        [
          ["start", "entry-1", 1],
          ["end", "entry-1", undefined],
          ["start", "entry-2", 2],
          ["end", "entry-2", undefined],
        ],
      );
      assert.ok(observed.some((e) => e.event === "summary"));
      if (process.platform !== "win32")
        assert.equal(statSync(root).mode & 0o777, 0o700);
    });
  });

  // oracle: TestRunReturnsTypedRefusalWithoutPresentation
  test("negative: a missing asset is invalid-entries and claims nothing", async () => {
    await withWorld(async ({ root, entries, options, deps, observed }) => {
      entries[0]!.config.skill = "ghost";
      const result = await run(never, entries, options, deps);
      assert.equal(result.status, Status.InvalidEntries);
      assert.equal(result.error?.message, "line 1: skill ghost not found");
      assert.equal(existsSync(root), false);
      assert.deepEqual(observed, []);
    });
  });

  test("negative: a symlinked root is refused and nothing is written through it", async (t) => {
    await withWorld(
      async ({ base, root, entries, options, deps, observed }) => {
        const target = join(base, "target");
        mkdirSync(target);
        if (!trySymlink(target, root)) return t.skip("symlinks unavailable");
        const result = await run(never, entries, options, deps);
        assert.equal(result.status, Status.RootRejected);
        assert.equal(
          result.error?.message,
          `queue root must not be a symlink: ${root}`,
        );
        assert.deepEqual(readdirSync(target), []);
        assert.deepEqual(observed, []);
      },
    );
  });

  // oracle: TestRunReturnsTypedRefusalWithoutPresentation (a root refusal presents nothing)
  test("negative: an existing lock is refused and left untouched", async () => {
    await withWorld(async ({ root, entries, options, deps, observed }) => {
      mkdirSync(root);
      const lock = join(root, "queue.lock");
      writeFileSync(lock, "4242 held-elsewhere\n");
      const result = await run(never, entries, options, deps);
      assert.equal(result.status, Status.RootRejected);
      assert.equal(
        result.error?.message,
        `queue root is locked by pid 4242: ${lock}; remove the file if that process is gone`,
      );
      assert.equal(readFileSync(lock, "utf8"), "4242 held-elsewhere\n");
      assert.equal(existsSync(join(root, "queue.jsonl")), false);
      assert.deepEqual(observed, []);
    });
  });

  // oracle: TestRunReturnsTypedRefusalWithoutPresentation (is not a lock file)
  test("negative: a lock that is a directory is refused", async () => {
    await withWorld(async ({ root, entries, options, deps }) => {
      mkdirSync(join(root, "queue.lock"), { recursive: true });
      const result = await run(never, entries, options, deps);
      assert.equal(result.status, Status.RootRejected);
      assert.equal(
        result.error?.message,
        `${join(root, "queue.lock")} is not a lock file; queue will not use this root until it is moved aside`,
      );
      assert.equal(existsSync(join(root, "queue.jsonl")), false);
    });
  });

  test("negative: create queue root is reported", async () => {
    await withWorld(async ({ base, entries, options, deps, observed }) => {
      const file = join(base, "file");
      writeFileSync(file, "x");
      const root = join(file, "queue");
      const result = await run(never, entries, { ...options, root }, deps);
      assert.equal(result.status, Status.RootRejected);
      assert.equal(
        result.error?.message,
        process.platform === "win32"
          ? `create queue root: mkdir ${file}: The system cannot find the path specified.`
          : `create queue root: mkdir ${file}: not a directory`,
      );
      assert.deepEqual(observed, []);
    });
  });

  test(
    "negative: open queue root is reported",
    {
      skip:
        process.platform === "win32"
          ? "mode bits cannot deny the owner on win32"
          : process.getuid !== undefined && process.getuid() === 0
            ? "root ignores mode bits"
            : false,
    },
    async () => {
      await withWorld(async ({ root, entries, options, deps }) => {
        mkdirSync(root, { mode: 0o700 });
        chmodSync(root, 0o000);
        try {
          const result = await run(never, entries, options, deps);
          assert.equal(result.status, Status.RootRejected);
          assert.match(result.error?.message ?? "", /^open queue root: /);
        } finally {
          chmodSync(root, 0o700);
        }
        assert.equal(existsSync(join(root, "queue.lock")), false);
      });
    },
  );

  test("negative: a failing log open is reported and the lock is released", async () => {
    await withWorld(async ({ root, entries, options, deps }) => {
      const result = await run(never, entries, options, deps, {
        openLog() {
          throw new Error("disk on fire");
        },
      });
      assert.equal(result.status, Status.RootRejected);
      assert.equal(result.error?.message, "open queue.jsonl: disk on fire");
      assert.equal(existsSync(join(root, "queue.lock")), false);
    });
  });

  test("negative: the lock is released after a throw", async () => {
    await withWorld(
      async ({ root, entries, options, deps }) => {
        await assert.rejects(
          run(never, entries, options, deps),
          /observer boom/,
        );
        assert.equal(
          existsSync(join(root, "queue.lock")),
          false,
          "queue.lock still present",
        );
        assert.deepEqual(
          logLines(root).map((l) => l.event),
          ["start", "end", "start", "end"],
        );
      },
      {
        observe(event) {
          if (event.event === "summary") throw new Error("observer boom");
        },
      },
    );
  });

  // oracle: TestQueueRecoversEntryPanic
  test("a throwing cycle is recovered as an incomplete entry and the lock is released", async () => {
    await withWorld(
      async ({ root, entries, options, deps, observed }) => {
        const result = await run(never, entries, options, deps);
        assert.equal(result.status, Status.Incomplete);
        assert.equal(existsSync(join(root, "queue.lock")), false);
        const ends = logLines(root).filter((l) => l.event === "end");
        assert.equal(ends.length, 2);
        assert.deepEqual(
          ends.map((l) => (l.failures as { message: string }[])[0]!.message),
          ["panic: cycle boom", "panic: cycle boom"],
        );
        assert.ok(
          observed.some(
            (e) => e.event === "panic" && e.message === "panic: cycle boom",
          ),
        );
      },
      {
        async cycle() {
          throw new Error("cycle boom");
        },
      },
    );
  });

  // oracle: TestQueueEventsAndRetainedExitWithoutCommandWriters
  test("negative: each cycle status reaches the observer as start, end with its retained exit, and summary", async () => {
    await withWorld(
      async ({ base, entries, options, deps, observed }) => {
        for (const [status, exit] of [
          [CycleStatus.Complete, 0],
          [CycleStatus.Incomplete, 1],
          [CycleStatus.ArgumentRejected, 2],
          [CycleStatus.PreflightRejected, 3],
        ] as const) {
          observed.length = 0;
          const result = await run(
            never,
            entries,
            { ...options, root: join(base, status) },
            { ...deps, run: async () => outcomeOf(status) },
          );
          assert.equal(result.status, Status.Incomplete, status);
          assert.deepEqual(
            observed.map((e) => e.event),
            ["start", "end", "summary"],
            status,
          );
          const [, end, summary] = observed;
          assert.equal(end?.event === "end" && end.exit, exit, status);
          assert.equal(
            summary?.event === "summary" && summary.incomplete,
            1,
            status,
          );
        }
      },
      { skills: ["a"] },
    );
  });

  // oracle: TestQueueUnlockKeepsReplacedLock
  test("negative: a replaced lock survives the run", async () => {
    await withWorld(
      async ({ root, entries, options, deps }) => {
        const result = await run(never, entries, options, deps);
        assert.equal(result.status, Status.Complete);
        assert.equal(
          readFileSync(join(root, "queue.lock"), "utf8"),
          "98765 replacement-owner\n",
        );
      },
      {
        async cycle(config) {
          const lock = join(dirname(dirname(config.outputDir)), "queue.lock");
          writeFileSync(lock, "98765 replacement-owner\n");
          return "complete";
        },
      },
    );
  });

  test("negative: a failing log close downgrades complete", async () => {
    await withWorld(async ({ root, entries, options, deps, observed }) => {
      const result = await run(never, entries, options, deps, {
        openLog: failingClose,
      });
      assert.equal(result.status, Status.Incomplete);
      const warned = diagnostics(observed).filter((d) =>
        d.startsWith("close queue.jsonl"),
      );
      assert.deepEqual(warned, [
        `close queue.jsonl: close ${join(root, "queue.jsonl")}: EBADF: bad file descriptor, close`,
      ]);
      assert.equal(existsSync(join(root, "queue.lock")), false);
    });
  });

  test("a failing log close keeps an incomplete status and still warns", async () => {
    await withWorld(
      async ({ root, entries, options, deps, observed }) => {
        const result = await run(never, entries, options, deps, {
          openLog: failingClose,
        });
        assert.equal(result.status, Status.Incomplete);
        assert.equal(
          diagnostics(observed).filter((d) => d.startsWith("close queue.jsonl"))
            .length,
          1,
        );
        assert.equal(existsSync(join(root, "queue.lock")), false);
      },
      { cycle: async () => "incomplete" },
    );
  });

  test("negative: probe true rejects the queue on a failed probe and runs no cycle", async () => {
    let cycles = 0;
    await withWorld(
      async ({ root, entries, options, deps }) => {
        const result = await run(
          never,
          entries,
          { ...options, probe: true },
          deps,
        );
        assert.deepEqual(result, { status: Status.ProbeRejected, error: null });
        assert.equal(cycles, 0, "expected 0 cycle calls");
        assert.equal(existsSync(join(root, "queue.lock")), false);
      },
      {
        probe: async () => ({ answer: "no", tail: "", error: null }),
        async cycle() {
          cycles++;
          return "complete";
        },
      },
    );
  });

  test("a failing log close keeps a probe-rejected status", async () => {
    await withWorld(
      async ({ entries, options, deps, observed }) => {
        const result = await run(
          never,
          entries,
          { ...options, probe: true },
          deps,
          {
            openLog: failingClose,
          },
        );
        assert.equal(result.status, Status.ProbeRejected);
        assert.equal(
          diagnostics(observed).filter((d) => d.startsWith("close queue.jsonl"))
            .length,
          1,
        );
      },
      { probe: async () => ({ answer: "no", tail: "", error: null }) },
    );
  });

  test("negative: retries one runs a second attempt and retries zero does not", async () => {
    for (const retries of [0, 1]) {
      const dirs: string[] = [];
      await withWorld(
        async ({ root, entries, options, deps }) => {
          const result = await run(
            never,
            entries.slice(0, 1),
            { ...options, retries },
            deps,
          );
          assert.equal(
            result.status,
            retries === 1 ? Status.Complete : Status.Incomplete,
          );
          assert.deepEqual(
            dirs.map((d) => d.slice(root.length + 1)),
            retries === 1
              ? [join("entry-1", "attempt-1"), join("entry-1", "attempt-2")]
              : [join("entry-1", "attempt-1")],
          );
        },
        {
          async cycle(config) {
            dirs.push(config.outputDir);
            return dirs.length === 1 ? "retryable" : "complete";
          },
        },
      );
    }
  });

  test(
    "negative: jobs two runs both entries at once and jobs one never overlaps",
    { timeout: 20000 },
    async () => {
      for (const jobs of [2, 1]) {
        let inFlight = 0;
        let peak = 0;
        let release!: () => void;
        const together = new Promise<void>((resolve) => (release = resolve));
        await withWorld(
          async ({ entries, options, deps }) => {
            const result = await run(
              never,
              entries,
              { ...options, jobs },
              deps,
            );
            assert.equal(result.status, Status.Complete);
            assert.equal(
              peak,
              jobs,
              `expected ${jobs} cycles in flight at once`,
            );
          },
          {
            async cycle() {
              inFlight++;
              peak = Math.max(peak, inFlight);
              if (inFlight === 2) release();
              if (jobs === 2) await together;
              else await new Promise((resolve) => setImmediate(resolve));
              inFlight--;
              return "complete";
            },
          },
        );
      }
    },
  );

  test("the log is closed when the queue throws", async () => {
    let closes = 0;
    await withWorld(
      async ({ entries, options, deps }) => {
        await assert.rejects(
          run(never, entries, options, deps, {
            openLog(root) {
              const log = openQueueLog(root);
              return {
                write: (data) => log.write(data),
                close() {
                  closes++;
                  log.close();
                },
              };
            },
          }),
          /observer boom/,
        );
        assert.equal(closes, 1, "expected the log closed once");
      },
      {
        observe(event) {
          if (event.event === "summary") throw new Error("observer boom");
        },
      },
    );
  });

  test("an aborted signal still claims and releases the root", async () => {
    await withWorld(async ({ root, entries, options, deps }) => {
      const controller = new AbortController();
      controller.abort();
      const result = await run(controller.signal, entries, options, deps);
      assert.equal(result.status, Status.Incomplete);
      assert.equal(existsSync(join(root, "queue.lock")), false);
      assert.deepEqual(
        logLines(root).filter((l) => l.event === "start"),
        [],
      );
    });
  });
});
