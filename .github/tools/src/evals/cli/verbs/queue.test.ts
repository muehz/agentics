import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { after, describe, test } from "node:test";
import replyToGrade, {
  fixtureGraderPaths,
  graderIdentity,
  separateGradingEnv,
} from "../../compare/provider/responders.ts";
import { encodeVendorOutput } from "../../compare/shims/vendor-output.ts";
import { defaultScenarios } from "../../cycle/config.ts";
import { claudeReplay } from "../../cycle/testing/run.ts";
import { buildArgv } from "../../provider/argv.ts";
import { redactFile } from "../../provider/redaction.ts";
import { readRetainedStdout } from "../../provider/response.ts";
import { runProvider } from "../../provider/run.ts";
import { promptInput } from "../../provider/stdin.ts";
import { probePrompt } from "../../queue/probe.ts";
import { run as runEntries } from "../../queue/run.ts";
import { pagesFor } from "../../reader/paging.ts";
import { clean } from "../../repo/paths.ts";
import { marker } from "../../repo/root.ts";
import {
  Status,
  type Dependencies,
  type Entry,
  type Event,
  type Options,
  type Result,
} from "../../queue/types.ts";
import { launch, type Transport } from "../../run/run.ts";
import { cycleDependencies, runPresentedCycle } from "../cycle-run.ts";
import { retainedRunReader } from "../retained-reader.ts";
import { fakeIo, type FakeIo } from "../testing/fake-io.ts";
import {
  presentQueueEvent,
  probeQueueProvider,
  queueExitCode,
  run,
  runQueue,
  type QueueVerbDependencies,
} from "./queue.ts";
import { bankChunks, fixtureBox, slow } from "./testing/cycle.ts";

function markReadPages(
  log: string,
  packet: string,
  paths: readonly string[],
  pageBytes: number,
): void {
  const records: Record<string, unknown>[] = [{ tool: "start", pageBytes }];
  for (const path of paths) {
    const bytes = readFileSync(join(packet, ...path.split("/")));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const pages = pagesFor(bytes, Buffer.byteLength(path), pageBytes).length;
    for (let page = 1; page <= pages; page++)
      records.push({
        tool: "read_packet_file",
        path,
        page,
        pages,
        sha256,
        ok: true,
      });
  }
  writeFileSync(log, records.map((r) => JSON.stringify(r) + "\n").join(""));
}

type QueueLogRow =
  | { event: "probe"; provider: string; model: string; ok: boolean }
  | { event: "start"; entry: string; attempt: number }
  | {
      event: "end";
      entry: string;
      attempt: number;
      exit: number;
      retry: boolean;
      failures: {
        scenario: string;
        configuration: string;
        provider: string;
        kind: string;
      }[];
    };

test(
  "queue retries the complete lane and holds its job through the final grader",
  { ...slow, timeout: process.platform === "win32" ? slow.timeout : 240_000 },
  async (t) => {
    const box = fixtureBox();
    const out = join(temp(), "out");
    const bin = temp();
    // Only lookup uses this executable; the recording managed boundary never runs it.
    writeFileSync(
      join(bin, process.platform === "win32" ? "claude.exe" : "claude"),
      "",
      { mode: 0o700 },
    );
    const env = { PATH: bin };
    const file = join(box.root, "queue.txt");
    const retryModel = "retry-model";
    const failedModel = "subject-failure-model";
    const asset = "skills/handoff/SKILL.md";
    writeFileSync(
      file,
      [
        "--skill handoff --claude " + retryModel,
        "--skill handoff --claude " + failedModel,
        "",
      ].join("\n"),
    );
    let reachedGrader!: () => void;
    const waiting = new Promise<void>((resolve) => (reachedGrader = resolve));
    let releaseGrader!: () => void;
    const released = new Promise<void>((resolve) => (releaseGrader = resolve));
    const calls: {
      entry: string;
      attempt: string;
      asset: string;
      scenario: string;
      configuration: string;
      stage: "subject" | "grader";
      lane: string;
      model: string;
    }[] = [];
    const probes: string[][] = [];
    const rows = (): QueueLogRow[] =>
      readFileSync(join(out, "queue.jsonl"), "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line));
    const transport: Transport = (req) =>
      runProvider(req, {
        buildArgv: (request, root) =>
          buildArgv(request, process.platform, root),
        lookup: (request) => request.executable!,
        parentEnv: () => ({}),
        parentCwd: () => box.root,
        readPrompt: readFile,
        readRetainedStdout,
        preparePrompt: promptInput,
        startManaged: (spec) => ({
          async wait() {
            const stdin = readFileSync(spec.stdin.file, "utf8");
            let answer = "ok";
            let exitCode = 0;
            if (stdin === probePrompt) {
              probes.push([req.lane, req.model]);
            } else {
              const [entry, attempt, scenario] = relative(
                out,
                req.stdout.path,
              ).split(sep);
              assert.ok(entry && attempt && scenario);
              assert.equal(req.lane, "claude");
              const grade = stdin.startsWith(
                "You are an independent read-only grader. ",
              );
              if (grade) {
                const identity = graderIdentity(spec.cwd);
                assert.deepEqual(identity, {
                  asset,
                  scenario,
                  configuration: "with_skill",
                });
                assert.match(
                  readFileSync(
                    join(spec.cwd, "_eval", "subject-response.txt"),
                    "utf8",
                  ),
                  /Queue subject completed/,
                );
                assert.ok(req.reader);
                assert.equal(req.reader.role, "grader");
                markReadPages(
                  req.reader.log.path,
                  spec.cwd,
                  fixtureGraderPaths(stdin),
                  req.reader.pageBytes,
                );
                if (
                  req.model === retryModel &&
                  attempt === "attempt-2" &&
                  scenario === "adversarial"
                ) {
                  reachedGrader();
                  await released;
                }
                const wrongAssertion =
                  req.model === retryModel &&
                  attempt === "attempt-1" &&
                  scenario === "happy";
                const card = replyToGrade({
                  lane: req.lane,
                  argv: [...spec.args],
                  cwd: spec.cwd,
                  cwdFiles: readdirSync(join(spec.cwd, "_eval")).map(
                    (path) => "_eval/" + path,
                  ),
                  stdin,
                  env: {
                    ...separateGradingEnv,
                    AGENTICS_EVAL_SHIM_MODE: wrongAssertion
                      ? "bad-assertions"
                      : "ok",
                  },
                  pid: 0,
                  callIndex: calls.length,
                });
                assert.ok(card.text);
                answer = card.text;
              } else {
                assert.doesNotMatch(
                  stdin,
                  /evaluation subject|Scenario heading/,
                );
                assert.equal(req.reader?.role, "session");
                assert.ok(req.reader);
                // Only a conversation's first message names the skill to read.
                const target = /read `([^`]+)` in full/.exec(stdin)?.[1];
                if (req.model === failedModel && scenario === "happy")
                  exitCode = 16;
                else
                  markReadPages(
                    req.reader.log.path,
                    spec.cwd,
                    target === undefined ? [] : [target],
                    req.reader.pageBytes,
                  );
                answer = "Queue subject completed.";
              }
              calls.push({
                entry,
                attempt,
                asset,
                scenario,
                configuration: "with_skill",
                stage: grade ? "grader" : "subject",
                lane: req.lane,
                model: req.model,
              });
            }
            assert.ok("file" in spec.stdout);
            if (
              exitCode === 0 &&
              req.lane === "claude" &&
              req.deliveryId !== undefined
            )
              writeSync(spec.stdout.file, claudeReplay(req));
            writeSync(
              spec.stdout.file,
              encodeVendorOutput(req.lane, answer, spec.args),
            );
            return {
              exitCode,
              signal: null,
              timedOut: false,
              cancelled: false,
              stopped: false,
              outputLimit: false,
              pipeTimeout: false,
              cleanupTimedOut: false,
              errors: [],
              captured: {},
              launcherPid: null,
              targetPid: null,
            };
          },
        }),
        close: async (fd) => closeSync(fd),
        redactFile,
        now: () => performance.now(),
        scheduleDeadline(ms, expire) {
          const timer = setTimeout(expire, ms);
          return () => clearTimeout(timer);
        },
      });
    const got = fakeIo({ cwd: box.root, env });
    const finished = runQueue(
      [
        "--file",
        file,
        "--out",
        out,
        "--jobs",
        "1",
        "--retries",
        "1",
        "--probe",
      ],
      { ...got, signal: t.signal },
      {
        run: runEntries,
        probe: (signal, target, timeout) =>
          probeQueueProvider(signal, target, timeout, {
            env,
            cwd: box.root,
            cleanupTimeout: 1_000_000_000n,
            transport,
          }),
        cycle: {
          dependencies: (options) =>
            cycleDependencies({
              ...options,
              launch: (
                signal,
                selections,
                packet,
                prompt,
                budget,
                _deps,
                lanes,
              ) =>
                launch(
                  signal,
                  selections,
                  packet,
                  prompt,
                  budget,
                  { transport },
                  lanes,
                ),
            }),
          present: runPresentedCycle,
        },
      },
    );
    let first: string;
    try {
      await Promise.race([
        waiting,
        finished.then(() =>
          assert.fail(
            "queue ended before the held grader\n" +
              got.stdoutText +
              got.stderrText,
          ),
        ),
      ]);
      const starts = rows().filter((r) => r.event === "start");
      assert.equal(starts.length, 2, "the waiting entry did not yet get a job");
      first = starts[0]!.entry;
      assert.deepEqual(
        starts.map(({ entry, attempt }) => [entry, attempt]),
        [
          [first, 1],
          [first, 2],
        ],
      );
      assert.ok(calls.every(({ entry }) => entry === first));
    } finally {
      releaseGrader();
      await finished;
    }

    assert.equal(await finished, 1, got.stdoutText + got.stderrText);
    assert.deepEqual(probes, [
      ["claude", retryModel],
      ["claude", failedModel],
    ]);
    const events = rows();
    assert.deepEqual(
      events
        .filter((r) => r.event === "probe")
        .map(({ provider, model, ok }) => [provider, model, ok]),
      [
        ["claude", retryModel, true],
        ["claude", failedModel, true],
      ],
    );
    const starts = events.filter((r) => r.event === "start");
    const second = starts[2]!.entry;
    assert.notEqual(first, second);
    const attempts = events.flatMap((e) => {
      if (e.event === "start") return [["start", e.entry, e.attempt]];
      if (e.event === "end")
        return [["end", e.entry, e.attempt, e.exit, e.retry]];
      return [];
    });
    assert.deepEqual(
      attempts,
      [
        ["start", first, 1],
        ["end", first, 1, 1, true],
        ["start", first, 2],
        ["end", first, 2, 0, false],
        ["start", second, 1],
        ["end", second, 1, 1, true],
        ["start", second, 2],
        ["end", second, 2, 1, false],
      ],
      got.stdoutText + got.stderrText,
    );
    assert.deepEqual(
      events
        .filter((r) => r.event === "end")
        .map(({ failures }) =>
          failures.map(({ scenario, configuration, provider, kind }) => [
            scenario,
            configuration,
            provider,
            kind,
          ]),
        ),
      [
        [["happy", "with_skill", "claude", "grader"]],
        [],
        [["happy", "with_skill", "claude", "process"]],
        [["happy", "with_skill", "claude", "process"]],
      ],
    );
    const chunks = bankChunks(box.root);
    const expected = (
      entry: string,
      attempt: number,
      model: string,
      happyStages: readonly ("subject" | "grader")[],
    ) =>
      defaultScenarios.flatMap((scenario) =>
        (scenario === "happy"
          ? happyStages
          : // Each chunk of a chunked heading is graded.
            [
              "subject" as const,
              ...Array.from(
                { length: chunks(asset, scenario) },
                () => "grader" as const,
              ),
            ]
        ).map((stage) => ({
          entry,
          attempt: "attempt-" + attempt,
          asset,
          scenario,
          configuration: "with_skill",
          stage,
          lane: "claude",
          model,
        })),
      );
    const expectedAttempts = [
      // Attempt 1's `happy` grader returns mismatched assertion IDs, triggering
      // up to 2 bounded assertion-ID retries (3 grader invocations total).
      expected(first, 1, retryModel, ["subject", "grader", "grader", "grader"]),
      expected(first, 2, retryModel, ["subject", "grader"]),
      expected(second, 1, failedModel, ["subject"]),
      expected(second, 2, failedModel, ["subject"]),
    ];
    const byScenarioAndStage = (
      a: { scenario: string; stage: string },
      b: { scenario: string; stage: string },
    ) => a.scenario.localeCompare(b.scenario) || a.stage.localeCompare(b.stage);
    // How many subject calls a scenario takes follows from its cases and
    // their turns, so they count once per scenario here.
    const subjects = new Set<string>();
    const stages = calls.filter(({ entry, attempt, scenario, stage }) => {
      if (stage !== "subject") return true;
      const key = [entry, attempt, scenario].join("\0");
      if (subjects.has(key)) return false;
      subjects.add(key);
      return true;
    });
    let offset = 0;
    for (const attempt of expectedAttempts) {
      const end = offset + attempt.length;
      assert.deepEqual(
        stages.slice(offset, end).sort(byScenarioAndStage),
        attempt.sort(byScenarioAndStage),
      );
      offset = end;
    }
    assert.equal(stages.length, offset);
    const firstFailure = join(out, first, "attempt-1", "happy");
    const secondFailure = join(out, second, "attempt-1", "happy");
    assert.ok(existsSync(join(firstFailure, "claude.grader.stdout.txt")));
    assert.ok(existsSync(join(firstFailure, "claude.grader.retry.stdout.txt")));
    assert.ok(
      existsSync(join(firstFailure, "claude.grader.retry-3.stdout.txt")),
    );
    assert.ok(!existsSync(join(firstFailure, "claude.scorecard.json")));
    assert.ok(!existsSync(join(secondFailure, "claude.grader.stdout.txt")));
    assert.ok(!existsSync(join(secondFailure, "claude.scorecard.json")));
    assert.match(
      JSON.parse(
        readFileSync(join(firstFailure, "claude.failure.json"), "utf8"),
      ).diagnostic,
      /^grader: .*assertion ids/,
    );
    assert.match(
      JSON.parse(
        readFileSync(join(secondFailure, "claude.failure.json"), "utf8"),
      ).diagnostic,
      /^subject: .*exit code 16/,
    );
    for (const scenario of defaultScenarios) {
      const card = JSON.parse(
        readFileSync(
          join(out, first, "attempt-2", scenario, "claude.scorecard.json"),
          "utf8",
        ),
      );
      assert.deepEqual(card.grading, {
        method: "separate-provider-v1",
        subject: { provider: "claude", requested_model: retryModel },
        grader: { provider: "claude", requested_model: retryModel },
      });
    }
  },
);

const directories: string[] = [];
after(() => {
  for (const directory of directories)
    rmSync(directory, { recursive: true, force: true });
});

function temp(): string {
  const directory = mkdtempSync(join(tmpdir(), "queue-verb-"));
  directories.push(directory);
  return directory;
}

// A private checkout holding the marker and, when given, the queue file.
function checkout(lines?: string): { repo: string; file: string } {
  const repo = temp();
  mkdirSync(join(repo, ".claude-plugin"));
  writeFileSync(join(repo, marker), "{}");
  const file = join(repo, "queue.txt");
  if (lines !== undefined) writeFileSync(file, lines);
  return { repo, file };
}

function io(cwd: string): FakeIo {
  return fakeIo({ cwd, env: {} });
}

interface Call {
  signal: AbortSignal;
  entries: readonly Entry[];
  options: Options;
  deps: Dependencies;
}

function fakeRunner(
  result: Result,
  calls: Call[] = [],
  during?: (deps: Dependencies) => void,
): QueueVerbDependencies {
  return {
    run: async (signal, entries, options, deps) => {
      calls.push({ signal, entries, options, deps });
      during?.(deps);
      return result;
    },
    probe: async () => ({ answer: "ok", tail: "", error: null }),
  };
}

const usage =
  "Usage of evals queue:\n" +
  "  -file string\n    \tqueue file: one line of cycle flags per cycle\n" +
  "  -jobs int\n    \tcycles to run at once (at least 1)\n" +
  "  -out string\n    \tqueue root for entry attempts, queue.lock, and queue.jsonl\n" +
  "  -probe\n    \task each provider and model to reply ok before the first cycle\n" +
  "  -repo string\n    \trepository root (default: the enclosing agentics checkout)\n" +
  "  -retries int\n    \tnew whole attempts after a process, timeout, or transport failure (default 1)\n";

const complete: Result = { status: Status.Complete, error: null };

describe("queue arguments", () => {
  const cases: { name: string; args: string[]; message: string }[] = [
    {
      name: "positional",
      args: ["extra", "--file", "f", "--out", "x", "--jobs", "1"],
      message: "unexpected positional arguments",
    },
    {
      name: "missing file",
      args: ["--out", "x", "--jobs", "1"],
      message: "--file and --out are required",
    },
    {
      name: "missing out",
      args: ["--file", "f", "--jobs", "1"],
      message: "--file and --out are required",
    },
    {
      name: "jobs unset",
      args: ["--file", "f", "--out", "x"],
      message: "--jobs must be at least 1",
    },
    {
      name: "retries negative",
      args: ["--file", "f", "--out", "x", "--jobs", "1", "--retries", "-1"],
      message: "--retries must be 0 or more",
    },
  ];
  // oracle: TestQueueFlagErrors (missing file, jobs unset, retries negative)
  // oracle: TestQueueRefusesBeforeAnyCycle (positional)
  for (const item of cases)
    test(`${item.name} exits 2 before the runner`, async () => {
      const { repo } = checkout();
      const calls: Call[] = [];
      const streams = io(repo);
      const code = await runQueue(
        ["--repo", repo, ...item.args],
        streams,
        fakeRunner(complete, calls),
      );
      assert.equal(code, 2);
      assert.equal(streams.stderrText, `evals queue: ${item.message}\n`);
      assert.equal(streams.stdoutText, "");
      assert.equal(calls.length, 0);
    });

  test("negative: the flag checks run before the file is read", async () => {
    const { repo } = checkout();
    const streams = io(repo);
    const code = await runQueue(
      ["--repo", repo, "--file", "missing.txt", "--out", "x", "--jobs=0"],
      streams,
      fakeRunner(complete),
    );
    assert.equal(code, 2);
    assert.equal(
      streams.stderrText,
      "evals queue: --jobs must be at least 1\n",
    );
  });

  // oracle: TestQueueRequiresCheckoutWithoutRepo
  test("no checkout and no --repo names the marker", async () => {
    const cwd = temp();
    const streams = io(cwd);
    const code = await runQueue(
      ["--file", "f", "--out", "x", "--jobs", "1"],
      streams,
      fakeRunner(complete),
    );
    assert.equal(code, 2);
    assert.equal(
      streams.stderrText,
      `evals queue: no agentics checkout found above the working directory (missing ${marker}); pass --repo\n`,
    );
  });

  // oracle: TestQueueRefusesBeforeAnyCycle (missing file)
  test("a missing queue file reports read --file", async () => {
    const { repo, file } = checkout();
    const streams = io(repo);
    const code = await runQueue(
      ["--repo", repo, "--file", "queue.txt", "--out", "x", "--jobs", "1"],
      streams,
      fakeRunner(complete),
    );
    assert.equal(code, 2);
    const reason =
      process.platform === "win32"
        ? "The system cannot find the file specified."
        : "no such file or directory";
    assert.equal(
      streams.stderrText,
      `evals queue: read --file: open ${file}: ${reason}\n`,
    );
  });

  test("negative: a relative --repo is made absolute", async () => {
    const parent = temp();
    const repo = join(parent, "repo");
    mkdirSync(join(repo, ".claude-plugin"), { recursive: true });
    writeFileSync(join(repo, marker), "{}");
    writeFileSync(join(repo, "queue.txt"), "--skill fixture --claude c\n");
    const calls: Call[] = [];
    const code = await runQueue(
      ["--repo", "repo", "--file", "queue.txt", "--out", "out", "--jobs", "1"],
      io(parent),
      fakeRunner(complete, calls),
    );
    assert.equal(code, 0);
    assert.equal(calls[0]!.options.root, join(repo, "out"));
    assert.equal(calls[0]!.entries[0]!.config.repoRoot, repo);
  });

  test("negative: a --file outside the repository is refused", async () => {
    const { repo } = checkout();
    const streams = io(repo);
    const calls: Call[] = [];
    const code = await runQueue(
      ["--repo", repo, "--file", "../x", "--out", "out", "--jobs", "1"],
      streams,
      fakeRunner(complete, calls),
    );
    assert.equal(code, 2);
    assert.equal(
      streams.stderrText,
      `evals queue: --file "../x" resolves outside the repository root ${repo}: ${join(dirname(repo), "x")}\n`,
    );
    assert.equal(calls.length, 0);
  });

  test("a line without a provider reports the line and the cycle message", async () => {
    const { repo } = checkout("--skill fixture\n");
    const streams = io(repo);
    const code = await runQueue(
      ["--repo", repo, "--file", "queue.txt", "--out", "x", "--jobs", "1"],
      streams,
      fakeRunner(complete),
    );
    assert.equal(code, 2);
    assert.equal(
      streams.stderrText,
      "evals queue: line 1: select at least one provider\n",
    );
  });

  test("a line asking for help is refused", async () => {
    const { repo } = checkout("--skill x -h\n");
    const streams = io(repo);
    const code = await runQueue(
      ["--repo", repo, "--file", "queue.txt", "--out", "x", "--jobs", "1"],
      streams,
      fakeRunner(complete),
    );
    assert.equal(code, 2);
    assert.equal(
      streams.stderrText,
      "evals queue: line 1: help is not a cycle flag\n",
    );
  });

  // oracle: TestQueueRefusesQuotedLineBeforeAnyCycle
  test("negative: a quoted line refuses the queue before the runner", async () => {
    const { repo } = checkout(
      '--skill fixture --claude c\n--skill fixture --claude "c"\n',
    );
    const calls: Call[] = [];
    const streams = io(repo);
    const code = await runQueue(
      ["--repo", repo, "--file", "queue.txt", "--out", "x", "--jobs", "1"],
      streams,
      fakeRunner(complete, calls),
    );
    assert.equal(code, 2);
    assert.ok(
      streams.stderrText.startsWith(
        "evals queue: line 2: quotes are not supported",
      ),
      streams.stderrText,
    );
    assert.equal(streams.stdoutText, "");
    assert.equal(calls.length, 0);
  });

  test("-h prints the usage on stdout and exits 0", async () => {
    const streams = io(temp());
    const code = await runQueue(["-h"], streams, fakeRunner(complete));
    assert.equal(code, 0);
    assert.equal(streams.stdoutText, usage);
    assert.equal(streams.stderrText, "");
  });

  // oracle: TestQueueUnknownFlagPrintsDiagnosticAndFullUsage
  test("an unknown flag prints the diagnostic and the full usage", async () => {
    const streams = io(temp());
    const code = await runQueue(["--unknown"], streams, fakeRunner(complete));
    assert.equal(code, 2);
    assert.equal(
      streams.stderrText,
      `flag provided but not defined: -unknown\n${usage}`,
    );
    assert.equal(streams.stdoutText, "");
  });
});

describe("queue run", () => {
  test("hands the resolved options and entries to the runner", async () => {
    const { repo } = checkout(
      "# a comment\n--skill fixture --claude c\n\n--skill fixture --claude c\n",
    );
    const calls: Call[] = [];
    const streams = io(temp());
    const code = await runQueue(
      ["--repo", repo, "--file", "queue.txt", "--out", "out", "--jobs", "3"],
      streams,
      fakeRunner(complete, calls),
    );
    assert.equal(code, 0);
    assert.equal(streams.stderrText, "");
    assert.equal(calls.length, 1);
    const [call] = calls;
    assert.deepEqual(call!.options, {
      root: clean(join(repo, "out")),
      jobs: 3,
      retries: 1,
      probe: false,
    });
    assert.equal(call!.entries.length, 2);
    assert.match(call!.entries[0]!.id, /^skill-fixture-[0-9a-f]{8}$/);
    assert.equal(call!.entries[1]!.id, `${call!.entries[0]!.id}-2`);
    assert.equal(call!.entries[0]!.line, 2);
    assert.equal(call!.deps.reader, retainedRunReader);
    assert.equal(call!.signal, streams.signal);
  });

  test("hands the injected probe to the runner", async () => {
    const { repo } = checkout("--skill fixture --claude c\n");
    const calls: Call[] = [];
    const deps = fakeRunner(complete, calls);
    await runQueue(
      ["--repo", repo, "--file", "queue.txt", "--out", "out", "--jobs", "1"],
      io(temp()),
      deps,
    );
    assert.equal(calls[0]!.deps.probe, deps.probe);
  });

  test("each cycle builds its own dependencies from the environment", async () => {
    const { repo } = checkout("--skill fixture --claude c\n");
    const calls: Call[] = [];
    const built: Parameters<typeof cycleDependencies>[0][] = [];
    const presented: unknown[] = [];
    const env = { MARKER: "1" };
    const deps: QueueVerbDependencies = {
      ...fakeRunner(complete, calls),
      cycle: {
        dependencies: (options) => {
          built.push(options);
          return { built: built.length } as unknown as ReturnType<
            typeof cycleDependencies
          >;
        },
        present: (async (...args: unknown[]) => {
          presented.push(args[4]);
          return {};
        }) as unknown as typeof runPresentedCycle,
      },
    };
    await runQueue(
      ["--repo", repo, "--file", "queue.txt", "--out", "out", "--jobs", "1"],
      fakeIo({ cwd: temp(), env }),
      deps,
    );
    const out = { write: () => undefined };
    const config = calls[0]!.entries[0]!.config;
    const signal = new AbortController().signal;
    await calls[0]!.deps.run(signal, config, out, out);
    await calls[0]!.deps.run(signal, config, out, out);
    assert.equal(built.length, 2);
    for (const options of built) {
      assert.equal(options.cleanupTimeout, 1_000_000_000n);
      assert.equal(options.env, env);
    }
    assert.deepEqual(presented, [{ built: 1 }, { built: 2 }]);
  });

  test("negative: a failed attempt-stream write does not fail the cycle", async () => {
    const { repo } = checkout("--skill fixture --claude c\n");
    const calls: Call[] = [];
    const wrote: string[] = [];
    const deps: QueueVerbDependencies = {
      ...fakeRunner(complete, calls),
      cycle: {
        dependencies: () =>
          ({}) as unknown as ReturnType<typeof cycleDependencies>,
        present: (async (
          _signal: AbortSignal,
          _config: unknown,
          stdout: { write(chunk: string): unknown },
          stderr: { write(chunk: string): unknown },
        ) => {
          stdout.write("report\n");
          stderr.write("diagnostic\n");
          wrote.push("presented");
          return { ok: true };
        }) as unknown as typeof runPresentedCycle,
      },
    };
    await runQueue(
      ["--repo", repo, "--file", "queue.txt", "--out", "out", "--jobs", "1"],
      io(temp()),
      deps,
    );
    const broken = {
      write: () => {
        throw new Error("write attempt-1.stdout: EBADF: bad file descriptor");
      },
    };
    const outcome = await calls[0]!.deps.run(
      new AbortController().signal,
      calls[0]!.entries[0]!.config,
      broken,
      broken,
    );
    assert.deepEqual(wrote, ["presented"]);
    assert.deepEqual(outcome, { ok: true } as unknown as typeof outcome);
  });

  test("passes --retries and --probe through", async () => {
    const { repo } = checkout("--skill fixture --claude c\n");
    const calls: Call[] = [];
    await runQueue(
      [
        "--repo",
        repo,
        "--file",
        "queue.txt",
        "--out",
        "out",
        "--jobs",
        "1",
        "--retries",
        "0",
        "--probe",
      ],
      io(temp()),
      fakeRunner(complete, calls),
    );
    assert.equal(calls[0]!.options.retries, 0);
    assert.equal(calls[0]!.options.probe, true);
  });

  test("events the runner reports are presented", async () => {
    const { repo } = checkout("--skill fixture --claude c\n");
    const streams = io(temp());
    await runQueue(
      ["--repo", repo, "--file", "queue.txt", "--out", "out", "--jobs", "1"],
      streams,
      fakeRunner(complete, [], (deps) =>
        deps.observe?.({
          event: "summary",
          complete: 1,
          incomplete: 0,
          skipped: 0,
        }),
      ),
    );
    assert.equal(
      streams.stdoutText,
      "queue: 1 complete, 0 incomplete, 0 skipped\n",
    );
  });

  const statuses: [Result["status"], number][] = [
    [Status.Complete, 0],
    [Status.InvalidEntries, 2],
    [Status.RootRejected, 3],
    [Status.ProbeRejected, 3],
    [Status.Incomplete, 1],
  ];
  for (const [status, want] of statuses)
    test(`status ${status} exits ${want}`, () => {
      assert.equal(
        queueExitCode(status),
        want,
        `${status}: expected ${want}, got ${queueExitCode(status)}`,
      );
    });

  test("negative: probe rejection exits 3", async () => {
    const { repo } = checkout("--skill fixture --claude c\n");
    const code = await runQueue(
      ["--repo", repo, "--file", "queue.txt", "--out", "out", "--jobs", "1"],
      io(temp()),
      fakeRunner({ status: Status.ProbeRejected, error: null }),
    );
    assert.equal(code, 3, `expected 3, got ${code}`);
  });

  test("negative: the result error is printed", async () => {
    const { repo } = checkout("--skill fixture --claude c\n");
    const streams = io(temp());
    const code = await runQueue(
      ["--repo", repo, "--file", "queue.txt", "--out", "out", "--jobs", "1"],
      streams,
      fakeRunner({
        status: Status.RootRejected,
        error: new Error("queue root must not be a symlink: r"),
      }),
    );
    assert.equal(code, 3);
    assert.equal(
      streams.stderrText,
      "evals queue: queue root must not be a symlink: r\n",
    );
  });

  test("the registry verb refuses without a runner call on bad arguments", async () => {
    const streams = io(temp());
    assert.equal(await run(["--file", "f"], streams), 2);
    assert.equal(
      streams.stderrText,
      "evals queue: --file and --out are required\n",
    );
  });
});

describe("queue presentation", () => {
  const time = "2026-01-01T00:00:00Z";
  function present(event: Event): { out: string; err: string } {
    const streams = io(temp());
    presentQueueEvent(streams.stdout, streams.stderr, event);
    return { out: streams.stdoutText, err: streams.stderrText };
  }
  const end = {
    time,
    event: "end" as const,
    entry: "e1",
    attempt: 2n,
    asset: "skills/x/SKILL.md",
    commit: null,
    digest: null,
    comparison: null,
    failures: [],
    exit: 0,
  };

  test("start", () => {
    assert.deepEqual(
      present({
        time,
        event: "start",
        entry: "e1",
        attempt: 1n,
        asset: "a",
        line: 1,
      }),
      { out: "start e1 attempt 1\n", err: "" },
    );
  });
  test("skip", () => {
    assert.deepEqual(
      present({ time, event: "skip", entry: "e1", attempt: 3n }),
      { out: "skip e1: complete at attempt 3\n", err: "" },
    );
  });
  test("end with a classification", () => {
    assert.deepEqual(
      present({ ...end, classification: "improved", retry: false }),
      { out: "end e1 attempt 2: improved\n", err: "" },
    );
  });
  test("end without a classification and with a retry", () => {
    assert.deepEqual(present({ ...end, classification: null, retry: true }), {
      out: "end e1 attempt 2: none retry\n",
      err: "",
    });
  });
  test("probe escapes a control character in the model", () => {
    assert.deepEqual(
      present({
        time,
        event: "probe",
        provider: "claude",
        model: "m\n1",
        ok: true,
      }),
      { out: "probe claude/m\\n1: ok\n", err: "" },
    );
    assert.equal(
      present({
        time,
        event: "probe",
        provider: "codex",
        model: "m",
        ok: false,
      }).out,
      "probe codex/m: failed\n",
    );
  });
  test("summary", () => {
    assert.deepEqual(
      present({ event: "summary", complete: 4, incomplete: 2, skipped: 1 }),
      { out: "queue: 4 complete, 2 incomplete, 1 skipped\n", err: "" },
    );
  });
  test("diagnostic", () => {
    assert.deepEqual(
      present({ event: "diagnostic", error: new Error("disk full") }),
      { out: "", err: "evals queue: disk full\n" },
    );
  });
  test("panic escapes the message", () => {
    assert.deepEqual(
      present({
        event: "panic",
        entry: "e1",
        attempt: 2n,
        message: "bad\tnews",
      }),
      {
        out: "",
        err: "evals queue: e1 attempt-2: failed: unknown: bad\\tnews\n",
      },
    );
  });
  test("negative: a probe failure reason is printed raw", () => {
    assert.deepEqual(
      present({
        event: "probe-failure",
        target: { name: "claude", model: "m" },
        answer: "",
        tail: "t",
        error: new Error("first\nsecond\tthird"),
      }),
      {
        out: "",
        err: "evals queue: probe failed: claude/m: first\nsecond\tthird; last output:\nt\n",
      },
    );
  });
  test("probe failure with an error leaves the reason unescaped", () => {
    assert.deepEqual(
      present({
        event: "probe-failure",
        target: { name: "claude", model: "m\n1" },
        answer: "",
        tail: "last line",
        error: new Error("exit code 1"),
      }),
      {
        out: "",
        err: "evals queue: probe failed: claude/m\\n1: exit code 1; last output:\nlast line\n",
      },
    );
  });
  test("probe failure without an error quotes the answer", () => {
    assert.deepEqual(
      present({
        event: "probe-failure",
        target: { name: "codex", model: "m" },
        answer: 'say "no"\n',
        tail: "",
        error: null,
      }),
      {
        out: "",
        err: 'evals queue: probe failed: codex/m: answered "say \\"no\\"\\n"; last output:\n\n',
      },
    );
  });
  test("probe and probe-failure display effort when set", () => {
    assert.deepEqual(
      present({
        time,
        event: "probe",
        provider: "claude",
        model: "claude-haiku-5-5",
        effort: "high",
        ok: true,
      }),
      { out: "probe claude/claude-haiku-5-5 (effort: high): ok\n", err: "" },
    );
    assert.deepEqual(
      present({
        event: "probe-failure",
        target: { name: "codex", model: "gpt-6.1-terra", effort: "high" },
        answer: "",
        tail: "bad effort",
        error: new Error("exit code 1"),
      }),
      {
        out: "",
        err: "evals queue: probe failed: codex/gpt-6.1-terra (effort: high): exit code 1; last output:\nbad effort\n",
      },
    );
  });
});

test("probeQueueProvider forwards target effort into the provider request and argv", async () => {
  const bin = temp();
  for (const name of ["claude", "codex", "copilot", "agy"]) {
    writeFileSync(
      join(bin, process.platform === "win32" ? `${name}.exe` : name),
      "",
      { mode: 0o700 },
    );
  }
  const seen: { lane: string; effort?: string; argv: string[] }[] = [];
  const transport: Transport = async (req) => {
    const argv = buildArgv(req, process.platform);
    seen.push({ lane: req.lane, effort: req.effort, argv });
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, "ok", argv));
    closeSync(req.stdout.fd);
    closeSync(req.stderr.fd);
    return {
      stdoutPath: req.stdout.path,
      stderrPath: req.stderr.path,
      exitCode: 0,
      cancelled: false,
      durationMs: 1,
      redactions: [],
      errors: [],
    };
  };
  for (const target of [
    { name: "claude", model: "claude-haiku-5-5", effort: "high" as const },
    { name: "codex", model: "gpt-6.1-terra", effort: "xhigh" as const },
    { name: "copilot", model: "gpt-5.4-mini", effort: "medium" as const },
    { name: "agy", model: "unseen-id", effort: "low" as const },
  ]) {
    const res = await probeQueueProvider(
      new AbortController().signal,
      target,
      5_000_000_000n,
      {
        env: { PATH: bin },
        cwd: bin,
        cleanupTimeout: 1_000_000_000n,
        transport,
      },
    );
    assert.equal(res.error, null, String(res.error));
    assert.equal(res.answer, "ok");
  }
  assert.equal(seen[0]!.effort, "high");
  assert.equal(seen[0]!.argv[seen[0]!.argv.indexOf("--effort") + 1], "high");
  assert.equal(seen[1]!.effort, "xhigh");
  assert.ok(seen[1]!.argv.includes('model_reasoning_effort="xhigh"'));
  assert.equal(seen[3]!.argv[seen[3]!.argv.indexOf("--effort") + 1], "low");
  assert.equal(seen[2]!.effort, "medium");
  assert.equal(
    seen[2]!.argv[seen[2]!.argv.indexOf("--reasoning-effort") + 1],
    "medium",
  );
});

test("cross-provider queue parses independent CLI, model and effort with probe enabled", async () => {
  const { repo, file } = checkout(
    "--skill alpha --agy new --agy-grader-provider codex --agy-grader new --agy-grader-effort xhigh\n",
  );
  const calls: Call[] = [];
  const got = io(repo);
  assert.equal(
    await runQueue(
      ["--file", file, "--jobs", "1", "--out", join(temp(), "out"), "--probe"],
      got,
      fakeRunner(complete, calls),
    ),
    0,
    got.stderrText,
  );
  assert.deepEqual(calls[0]!.entries[0]!.config.providers, [
    {
      name: "agy",
      model: "new",
      graderProvider: "codex",
      graderEffort: "xhigh",
    },
  ]);
});
