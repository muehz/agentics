import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import {
  cases,
  checkMissingDirectory,
  checkStream,
  checkUsage,
  completed,
  limitOf,
  mainTs,
  plain,
  resolveCli,
  runCli,
  sandboxSkip,
  scenarioNamed,
  sideOf,
  verbs,
  withFlag,
  type Cli,
  type Observation,
} from "./verbs-harness.ts";

let scratch: string;
before(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "agentics-progress-contract-"));
});
after(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

// Usage: every verb's -h names no progress flag.
const helpArgv: readonly string[][] = [
  ["run", "-h"],
  ["cycle", "-h"],
  ["dispatch", "-h"],
  ["dispatch", "run", "-h"],
  ["observe", "-h"],
  ["trigger", "-h"],
  ["queue", "-h"],
  ["baseline", "-h"],
  ["baseline", "--capture", "DIR", "-h"],
];

async function usageOf(
  cli: Cli,
  argv: readonly string[],
  cwd: string,
): Promise<Observation> {
  const result = await runCli(cli, [...argv], { cwd, timeoutMs: 120000 });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    files: new Map(),
  } satisfies Observation;
}

describe("usage of the seven verbs", () => {
  let cwd: string;
  const cli = resolveCli();

  before(async () => {
    cwd = mkdtempSync(path.join(scratch, "usage-"));
  });

  for (const argv of helpArgv) {
    const label = `evals ${argv.join(" ")}`;
    test(`${label}: names no progress flag`, async () => {
      const side = await usageOf(cli, argv, cwd);
      assert.equal(side.exitCode, 0, `${label} exit code`);
      checkUsage(side);
    });
  }
});

// Each negative runs the real CLI behind a wrapper that makes one seeded
// defect, and checks that the contract helper rejects it with its exact text.
describe("seeded defects in the progress contract", () => {
  let dir: string;
  before(() => {
    dir = mkdtempSync(path.join(scratch, "wrappers-"));
  });

  function wrapper(name: string, transform: string): Cli {
    const file = path.join(dir, `${name}.mjs`);
    writeFileSync(
      file,
      `import { spawnSync } from "node:child_process";
const child = spawnSync(
  process.execPath,
  ["--disable-warning=ExperimentalWarning", ${JSON.stringify(mainTs)}, ...process.argv.slice(2)],
  { stdio: ["ignore", "pipe", "pipe"], env: process.env, cwd: process.cwd(), maxBuffer: 1 << 28 },
);
let out = child.stdout;
let err = child.stderr;
${transform}
process.stdout.write(out);
process.stderr.write(err);
process.exitCode = child.status ?? 1;
`,
    );
    return resolveCli(file);
  }

  const dispatchVerb = verbs.find((v) => v.run === "dispatch")!;

  test(
    "negative: a repeated report line fails the missing-directory case",
    { skip: sandboxSkip, timeout: limitOf(dispatchVerb.sink) },
    async () => {
      const repeating = wrapper(
        "repeat-report",
        `err = Buffer.from(
  err.toString().split(/(?<=\\n)/).flatMap((line) =>
    line.startsWith("evals dispatch: progress: ") ? [line, line] : [line]).join(""));`,
      );
      const unflagged = await plain(dispatchVerb.sink, repeating);
      const target = path.join(dir, "missing", "progress.jsonl");
      const flagged = completed(
        await sideOf(
          withFlag(scenarioNamed(dispatchVerb.sink), target),
          repeating,
        ),
        "dispatch with a missing directory",
      );
      assert.throws(
        () => checkMissingDirectory("dispatch", flagged, unflagged),
        {
          message: "expected 1 stderr line, got 2",
        },
      );
    },
  );

  test("negative: a usage line naming the flag fails the usage case", async () => {
    const appending = wrapper(
      "append-usage",
      `out = Buffer.concat([out, Buffer.from("  -progress string\\n")]);`,
    );
    const side = await usageOf(appending, ["cycle", "-h"], dir);
    assert.throws(() => checkUsage(side), {
      message: "progress appears in usage",
    });
  });
  // assert.deepEqual appends its diff of the difference list to the message.
  const changedRun = (flag: string): string =>
    [
      `--progress ${flag} changed the run`,
      "+ actual - expected",
      "",
      "+ [",
      `+   'stdout differs at byte 40: left="" right="x"'`,
      "+ ]",
      "- []",
      "",
    ].join("\n");

  const appendOnFlag = (name: string): Cli =>
    wrapper(
      name,
      `if (process.argv.includes("--progress")) out = Buffer.concat([out, Buffer.from("x")]);`,
    );

  test(
    "negative: a flag that changes stdout fails the file comparison",
    { skip: sandboxSkip, timeout: 2 * limitOf(dispatchVerb.sink) },
    async () => {
      const changing = appendOnFlag("append-on-flag-file");
      await assert.rejects(
        cases.file(dispatchVerb, dispatchVerb.sink, false, changing, dir),
        { message: changedRun("<file>") },
      );
    },
  );

  test(
    "negative: a flag that changes stdout fails the dash comparison",
    { skip: sandboxSkip, timeout: 2 * limitOf(dispatchVerb.sink) },
    async () => {
      const changing = appendOnFlag("append-on-flag-dash");
      await assert.rejects(
        cases.dash(dispatchVerb, dispatchVerb.sink, false, changing),
        { message: changedRun("-") },
      );
    },
  );
});

// Literal streams, one defect each, so every rule of checkStream is shown to
// reject its violation with its own message.
describe("seeded defects in the stream check", () => {
  const stamp = { v: 1, ts: "2026-01-01T00:00:00Z", run: "run" };
  const line = (fields: Record<string, unknown>): string =>
    JSON.stringify({ ...stamp, ...fields });
  const start = line({
    event: "run.start",
    scenarios: [],
    configurations: [],
    lanes: [],
  });
  const end = line({ event: "run.end", outcome: "ok", durationMs: 1, exit: 0 });
  const laneFields = {
    scenario: "s",
    configuration: "c",
    lane: "claude",
    model: "m",
  };
  const laneStart = line({ event: "lane.start", ...laneFields });
  const laneEnd = line({
    event: "lane.end",
    ...laneFields,
    outcome: "ok",
    durationMs: 1,
  });
  const want = { run: "run", exit: 0, launches: false };
  const key = '["s","c","claude","m",null]';

  test("a well-formed stream is accepted", () => {
    assert.deepEqual(
      checkStream([start, laneStart, laneEnd, end], {
        ...want,
        launches: true,
      }),
      ["run.start", "lane.start", "lane.end", "run.end"],
    );
  });

  const rejected: [string, string[], Partial<typeof want>, string][] = [
    ["an empty stream", [], {}, "stream is empty"],
    [
      "a line the validator rejects",
      [start, '{"v":1}', end],
      {},
      "line 2: ts must be UTC RFC 3339 with second precision; run must be a non-empty string; unknown event (missing)",
    ],
    [
      "a stream without run.start",
      [laneStart, laneEnd, end],
      {},
      "first event is lane.start, want run.start",
    ],
    [
      "a stream without run.end",
      [start, laneStart, laneEnd],
      {},
      "last event is lane.end, want run.end",
    ],
    [
      "an event after run.end",
      [start, end, laneStart],
      {},
      "last event is lane.start, want run.end",
    ],
    [
      "two run.start events",
      [start, start, end],
      {},
      "expected 1 run.start, got 2",
    ],
    ["two run.end events", [start, end, end], {}, "expected 1 run.end, got 2"],
    [
      "a run other than the verb",
      [start, end],
      { run: "cycle" },
      "event 1 run is run, want cycle",
    ],
    [
      "an exit other than the returned code",
      [start, end],
      { exit: 3 },
      "run.end exit is 0, want 3",
    ],
    [
      "a lane.end without its lane.start",
      [start, laneEnd, end],
      {},
      `lane.end without lane.start: ${key}`,
    ],
    [
      "a lane.start never ended",
      [start, laneStart, end],
      {},
      `unbalanced lanes: ${key}`,
    ],
    [
      "a launching row without a lane.start",
      [start, end],
      { launches: true },
      "no lane.start in a launching row",
    ],
  ];
  for (const [what, lines, override, message] of rejected) {
    test(`negative: ${what} fails the stream check`, () => {
      assert.throws(() => checkStream(lines, { ...want, ...override }), {
        message,
      });
    });
  }
});
