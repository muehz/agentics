import assert from "node:assert/strict";
import { hash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  allocateFuzzShares,
  discoverFuzzTargets,
  fuzzBudgetMs,
  fuzzKey,
  main,
  parseFuzzListing,
  runFuzzTargets,
  verifyFuzzResults,
  verifyFuzzSchedule,
  weeklyFuzzPassed,
  type FuzzTarget,
} from "./ci-fuzz.ts";

const required = [
  "cmd/hook/FuzzGroupedPreTool",
  "internal/argv/FuzzReadGit",
  "internal/argv/FuzzScan",
  "internal/commandguard/FuzzGhStripDoubleQuotes",
  "internal/contract/FuzzJSONCodecParity",
  "internal/flow/FuzzFlowParse",
  "internal/pathshape/FuzzPathShape",
  "internal/provider/FuzzNormalize",
  "internal/settings/FuzzSettings",
  "internal/shellwords/FuzzParse",
  "internal/toolcall/FuzzCall",
];

function listing(keys: string[]): string {
  const packages = new Set<string>();
  const events = keys.map((key) => {
    const slash = key.lastIndexOf("/");
    const Package = "github.com/muehz/agentics/hooks/go/" + key.slice(0, slash);
    packages.add(Package);
    return JSON.stringify({
      Package,
      Action: "output",
      Output: key.slice(slash + 1) + "\n",
    });
  });
  for (const Package of packages)
    events.push(JSON.stringify({ Package, Action: "pass" }));
  return events.join("\r\n");
}

test("Go listing keeps new functions and same-name functions across packages", () => {
  const keys = [
    ...required,
    "internal/argv/FuzzParse",
    "internal/argv/FuzzParseMore",
  ];
  const discovered = parseFuzzListing(listing(keys.toReversed()));
  assert.deepEqual(discovered.map(fuzzKey), keys.toSorted());
  assert.deepEqual(
    allocateFuzzShares(discovered, 60_000).map(fuzzKey),
    keys.toSorted(),
  );
  for (const missing of required) {
    const reduced = required.filter((key) => key !== missing);
    assert.throws(() => parseFuzzListing(listing(reduced)), {
      message: "Missing required fuzz target: " + missing,
    });
    const moved = keys.map((key) =>
      key === missing ? key.replace(/.*\//, "other/") : key,
    );
    assert.throws(() => parseFuzzListing(listing(moved)), {
      message: "Missing required fuzz target: " + missing,
    });
  }
  assert.throws(
    () => parseFuzzListing(listing([...required, "internal/argv/FuzzScan"])),
    /Duplicate fuzz target: internal\/argv\/FuzzScan/,
  );
});

test("reject incomplete and malformed Go output without printing untrusted lines", () => {
  const valid = listing(required);
  assert.throws(
    () => parseFuzzListing(valid.slice(0, valid.lastIndexOf("\r\n"))),
    /Incomplete Go fuzz listing/,
  );
  assert.throws(() => parseFuzzListing(valid + "\nsynthetic-marker"), {
    message: "Malformed Go fuzz listing",
  });
  assert.throws(
    () => parseFuzzListing(listing([...required, "../FuzzBad"])),
    /Invalid Go fuzz identity/,
  );
  assert.throws(
    () =>
      parseFuzzListing(
        listing([...required, "other/FuzzBad synthetic-marker"]),
      ),
    { message: "Invalid Go fuzz identity" },
  );
});

test("both budgets cover every required target and reject the original two-search schedule", () => {
  const discovered = parseFuzzListing(listing(required));
  const original = discovered.filter(
    (t) => t.name === "FuzzParse" || t.name === "FuzzNormalize",
  );
  assert.equal(original.length, 2);
  assert.throws(
    () =>
      verifyFuzzSchedule(
        discovered,
        allocateFuzzShares(original, 60_000),
        60_000,
      ),
    /schedule count differs/,
  );
  for (const [event, total] of [
    ["pull_request", 60_000],
    ["workflow_dispatch", 60_000],
    ["schedule", 600_000],
  ] as const) {
    const shares = allocateFuzzShares(
      discovered.toReversed(),
      fuzzBudgetMs(event),
    );
    assert.deepEqual(shares.map(fuzzKey), required);
    const base = Math.floor(total / required.length);
    const remainder = total % required.length;
    assert.deepEqual(
      shares.map((t) => t.milliseconds),
      required.map((_, i) => (i < remainder ? base + 1 : base)),
    );
    verifyFuzzSchedule(discovered, shares, total);
  }
});

const targets: FuzzTarget[] = [
  { packagePath: "pkg/sub", name: "FuzzA" },
  { packagePath: "pkg", name: "FuzzZ" },
  { packagePath: "pkg", name: "FuzzA" },
];

test("a complete schedule cannot mask a skip or process failure followed by success", () => {
  const passed = allocateFuzzShares(targets, 8).map((share) => ({
    ...share,
    outcome: "success" as const,
    exitCode: 0,
    unsafeLog: false,
  }));
  verifyFuzzResults(targets, passed, 8);
  assert.throws(
    () => verifyFuzzResults(targets, passed.slice(1), 8),
    /schedule count differs/,
  );
  for (const change of [
    { outcome: "skipped" },
    { outcome: "failure" },
    { exitCode: 17 },
    { unsafeLog: true },
  ] as const) {
    const results = passed.map((result, i) =>
      i === 0 ? { ...result, ...change } : result,
    );
    verifyFuzzSchedule(targets, results, 8);
    assert.throws(() => verifyFuzzResults(targets, results, 8), {
      message: "Unsuccessful fuzz target: pkg/FuzzA",
    });
  }
});

const primary = { packagePath: "pkg", name: "FuzzA" };
const progress =
  "fuzz: elapsed: 1s, execs: 31 (31/sec), new interesting: 0 (total: 1)\n";

function transcript(
  { packagePath, name }: FuzzTarget,
  end = "pass",
  output: string | string[] = progress,
) {
  const Package = "github.com/muehz/agentics/hooks/go/" + packagePath;
  const line = (Action: string, Test?: string, Output?: string) =>
    JSON.stringify({
      Package,
      Action,
      Test,
      Output,
      Time: new Date(Date.now() + (Action === "start" ? 5 : 8)).toISOString(),
    });
  return [
    line("start"),
    line("run", name),
    ...[output].flat().map((text) => line("output", name, text)),
    line(end, name),
    line(end === "fail" ? "fail" : "pass"),
  ].join("\n");
}

test("launch each exact search once and retain a skip and process failure before a pass", () => {
  const calls: string[][] = [];
  const outputs = [
    transcript(primary, "skip", ""),
    transcript(targets[1]!),
    transcript(targets[0]!),
  ];
  const result = runFuzzTargets(
    "root",
    targets,
    8,
    (command, args, { cwd }) => {
      calls.push([cwd, command, ...args]);
      return {
        status: calls.length === 2 ? 17 : 0,
        stdout: outputs.shift()!,
        stderr: "private-stderr",
      };
    },
  );
  const prefix = [
    "root",
    "go",
    "test",
    "-C",
    "hooks/go",
    "-json",
    "-count=1",
    "-run",
    "^$",
    "-fuzz",
  ];
  assert.deepEqual(calls, [
    [...prefix, "^FuzzA$", "-fuzztime=3ms", "./pkg"],
    [...prefix, "^FuzzZ$", "-fuzztime=3ms", "./pkg"],
    [...prefix, "^FuzzA$", "-fuzztime=2ms", "./pkg/sub"],
  ]);
  assert.deepEqual(
    result.results.map((r) => [fuzzKey(r), r.outcome, r.exitCode]),
    [
      ["pkg/FuzzA", "skipped", 0],
      ["pkg/FuzzZ", "failure", 17],
      ["pkg/sub/FuzzA", "success", 0],
    ],
  );
  assert.equal(result.ok, false);
  assert.doesNotMatch(JSON.stringify(result), /private-stderr/);
});

function search(stdout: string, status: number | null = 0, stderr = "") {
  return runFuzzTargets("root", [primary], 1, () => ({
    stdout,
    status,
    stderr,
  }));
}

for (const label of ["gathering baseline coverage", "testing seed corpus"]) {
  test(
    label + " must finish and leave at least one execution for active search",
    () => {
      const warmup = (counts: string) =>
        "fuzz: elapsed: 0s, " + label + ": " + counts + " completed";
      const start = warmup("0/2") + "\n";
      const partial = warmup("1/2") + "\n";
      const finished = warmup("2/2") + ", now fuzzing with 1 workers\n";
      const stats = (execs: number) =>
        "fuzz: elapsed: 1s, execs: " +
        execs +
        " (0/sec)" +
        (label === "testing seed corpus"
          ? ""
          : ", new interesting: 0 (total: 2)") +
        "\n";
      const run = (...lines: string[]) =>
        search(transcript(primary, "pass", lines));
      assert.equal(run(start, partial, finished, stats(3)).ok, true);
      assert.equal(run(start, finished, stats(2), stats(3)).ok, true);
      for (const lines of [
        [start, finished, stats(2)],
        [start, partial],
        [start, partial, stats(3)],
        [start, finished],
        [start, warmup("1/1") + ", now fuzzing with 1 workers\n", stats(2)],
      ]) {
        const report = run(...lines);
        assert.equal(report.ok, false);
        assert.equal(report.results[0]?.outcome, "incomplete");
      }
    },
  );
}

test("an empty corpus has execution counters without a warmup announcement", () => {
  const run = (count: number) =>
    search(
      transcript(primary, "pass", [
        "warning: starting with empty corpus\n",
        "fuzz: elapsed: 0s, execs: 0 (0/sec)\n",
        "fuzz: elapsed: 1s, execs: " + count + " (0/sec)\n",
      ]),
    );
  assert.equal(run(0).ok, false);
  assert.equal(run(1).ok, true);
});

const seedFailure = "failure while testing seed corpus entry: ";

function failedSeed(lines: string[], files: string[] = []) {
  return runFuzzTargets(
    "root",
    [primary],
    1,
    () => ({
      status: 1,
      stdout: transcript(primary, "fail", lines),
      stderr: "private-stderr",
    }),
    new Set(files),
  ).results[0]!;
}

test("replay the exact existing seed without claiming a fresh crash file", () => {
  for (const id of [
    "seed#0",
    "seed#12",
    "replay124",
    "case-v1.2",
    "0abc123456789def",
  ]) {
    const result = failedSeed(
      [
        "fuzz: elapsed: 0s, gathering baseline coverage: 0/13 completed\n",
        seedFailure + "FuzzA/" + id + "\n",
        "fuzz: elapsed: 0s, gathering baseline coverage: 1/13 completed\n",
      ],
      id.startsWith("seed#") ? [] : ["pkg/testdata/fuzz/FuzzA/" + id],
    );
    assert.equal(result.outcome, "failure");
    assert.equal(result.corpusId, null);
    assert.equal(
      result.replay,
      "go test -C hooks/go -count=1 -run '^FuzzA$/^" +
        id.replaceAll(".", "\\.") +
        "$' ./pkg",
    );
    assert.equal(result.seedId, id);
    assert.doesNotMatch(JSON.stringify(result), /private-stderr/);
  }
});

test("withhold ambiguous, malformed and unverified seed identities from process metadata", () => {
  const marker = "AGX_SYNTH_SECRET_MARKER_7F3A9C";
  const line = (id: string) => seedFailure + "FuzzA/" + id + "\n";
  const valid = line("seed#1");
  for (const lines of [
    [seedFailure + "FuzzZ/seed#1\n"],
    [line("seed#01")],
    [line("seed#1;private-output")],
    [line("private-output")],
    [line("../private-output")],
    [line("private'.*")],
    [line(marker)],
    [valid, valid],
    [
      valid,
      "    Failing input written to testdata/fuzz/FuzzA/0abc123456789def\n",
    ],
  ]) {
    const result = failedSeed(lines, [
      "other/testdata/fuzz/FuzzA/private-output",
      "pkg/testdata/fuzz/FuzzA/private'.*",
      "pkg/testdata/fuzz/FuzzA/" + marker,
    ]);
    assert.equal(result.seedId, null);
    assert.equal(result.corpusId, null);
    assert.equal(
      result.replay,
      "go test -C hooks/go -count=1 -run '^FuzzA$' ./pkg",
    );
    assert.equal(result.unsafeLog, lines.includes(line(marker)));
    assert.doesNotMatch(JSON.stringify(result), /private|AGX_SYNTH/);
  }
});

test("require one full active search in the right package even at the 1 ms boundary", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
  const valid = transcript(primary);
  const [start, run, stats, pass, end] = valid.split("\n");
  for (const broken of [
    [start, end].join("\n"),
    [start, stats, pass, end].join("\n"),
    [start, run, pass, end].join("\n"),
    [start, run, run, stats, pass, end].join("\n"),
    [start, run, stats, pass, pass, end].join("\n"),
    [start, run, stats, end].join("\n"),
    [start, run, stats, pass].join("\n"),
    [start, run, pass, stats, end].join("\n"),
    valid.replace("execs: 31", "execs: 0"),
    valid.replace("1s, execs: 31 (31/sec)", "s, execs: 31 ("),
    valid.replace("1s, execs: 31 (31/sec)", "1s, execs: 31 (private)"),
    valid.replace(
      '"Action":"output"',
      '"Action":"output","OutputType":"error"',
    ),
    valid.replace('"Action":"run"', '"Action":"run","Output":"private-output"'),
    valid.replace("FuzzA", "FuzzAMore"),
    valid.replace("/pkg", "/pkg/sub"),
    valid + "\nprivate-output",
  ]) {
    const report = search(broken);
    assert.equal(report.ok, false);
    assert.equal(report.results[0]?.outcome, "incomplete");
    assert.doesNotMatch(JSON.stringify(report), /private-output/);
  }
  const result = runFuzzTargets("root", [primary], 1, () => {
    t.mock.timers.tick(11);
    return { status: 0, stdout: valid, stderr: "" };
  });
  assert.equal(result.ok, true);
  assert.equal(result.elapsedMs, 11);
  const observed = result.results[0]!;
  assert.equal(observed.milliseconds, 1);
  assert.equal(observed.buildMs, 5);
  assert.equal(observed.startupMs, 3);
  assert.equal(observed.elapsedMs, 11);
});

test("only an exact Go crash ID for this failed target enters the replay command", () => {
  const id = "0abc123456789def";
  const failed = (path: string) =>
    search(
      transcript(
        primary,
        "fail",
        "    Failing input written to " + path + "\n",
      ),
      1,
      "private-stderr",
    );
  for (const separator of ["/", "\\"]) {
    const report = failed(["testdata", "fuzz", "FuzzA", id].join(separator));
    const result = report.results[0]!;
    assert.equal(result.outcome, "failure");
    assert.equal(result.corpusId, id);
    assert.equal(
      result.replay,
      "go test -C hooks/go -count=1 -run '^FuzzA$/^0abc123456789def$' ./pkg",
    );
    assert.doesNotMatch(JSON.stringify(report), /private-stderr/);
  }
  for (const path of [
    "testdata/fuzz/FuzzZ/" + id,
    "testdata/fuzz/FuzzA/../" + id,
    "testdata/fuzz/FuzzA/private-output",
    "testdata/fuzz/FuzzA/" + id + ";private-output",
  ]) {
    const report = failed(path);
    assert.equal(report.results[0]?.corpusId, null);
    assert.equal(report.results[0]?.exitCode, 1);
    assert.doesNotMatch(
      JSON.stringify(report),
      /private-output|private-stderr/,
    );
  }
});

test("reject marker leakage on either stream and redact launch errors", () => {
  const marker = "AGX_SYNTH_SECRET_MARKER_7F3A9C";
  const lines = transcript(primary).split("\n");
  const partial = (Output: string) =>
    JSON.stringify({ ...JSON.parse(lines[2]!), Output });
  lines.splice(3, 0, partial(marker.slice(0, 8)), partial(marker.slice(8)));
  for (const report of [
    search(transcript(primary), 0, marker),
    search(transcript(primary, "pass", progress + marker)),
    search(lines.join("\n")),
    search(
      transcript(primary, "fail", [
        seedFailure + "FuzzA/" + marker.slice(0, 8),
        marker.slice(8) + "\n",
      ]),
      1,
    ),
  ]) {
    assert.equal(report.ok, false);
    assert.equal(report.results[0]?.unsafeLog, true);
    assert.ok(!JSON.stringify(report).includes(marker));
  }
  let calls = 0;
  const report = runFuzzTargets("root", targets, 8, () => {
    calls++;
    throw new Error(marker);
  });
  assert.equal(calls, 3);
  assert.equal(report.ok, false);
  assert.ok(!JSON.stringify(report).includes(marker));
  assert.ok(
    report.results.every((r) => r.exitCode === null && r.outcome === "failure"),
  );
});

test("sort package first, allocate every remaining millisecond and enforce a 1 ms floor", () => {
  const shares = allocateFuzzShares(targets, 8);
  assert.deepEqual(shares.map(fuzzKey), [
    "pkg/FuzzA",
    "pkg/FuzzZ",
    "pkg/sub/FuzzA",
  ]);
  assert.deepEqual(
    shares.map((t) => t.milliseconds),
    [3, 3, 2],
  );
  assert.deepEqual(allocateFuzzShares(targets.toReversed(), 8), shares);
  assert.deepEqual(
    allocateFuzzShares(targets, 3).map((t) => t.milliseconds),
    [1, 1, 1],
  );
  assert.throws(() => allocateFuzzShares([], 60_000), /Empty fuzz inventory/);
  for (const invalid of [2, 3.5, Infinity])
    assert.throws(
      () => allocateFuzzShares(targets, invalid),
      /one whole millisecond/,
    );
  const seven = Array.from({ length: 7 }, (_, i) => ({
    packagePath: "pkg",
    name: "Fuzz" + i,
  }));
  for (const total of [60_000, 600_000]) {
    const schedule = allocateFuzzShares(seven, total);
    assert.equal(
      schedule.reduce((sum, t) => sum + t.milliseconds, 0),
      total,
    );
    assert.ok(schedule.every((t) => t.milliseconds > 0));
  }
});

test("check omissions, additions, duplicates, substitution, order and exact shares against discovery", () => {
  const shares = allocateFuzzShares(targets, 8);
  const verify = (entries: typeof shares) =>
    verifyFuzzSchedule(targets, entries, 8);
  verify(shares);
  const first = shares[0]!;
  assert.throws(() => verify(shares.slice(1)), /schedule count differs/);
  assert.throws(() => verify([...shares, first]), /schedule count differs/);
  assert.throws(
    () => verify(shares.with(1, first)),
    /Expected scheduled fuzz target: pkg\/FuzzZ/,
  );
  assert.throws(
    () => verify(shares.with(0, { ...first, packagePath: "other" })),
    /Expected scheduled fuzz target: pkg\/FuzzA/,
  );
  assert.throws(
    () => verify(shares.toReversed()),
    /Expected scheduled fuzz target/,
  );
  assert.throws(
    () => verify(shares.with(0, { ...first, milliseconds: 0 })),
    /Incorrect fuzz share: pkg\/FuzzA/,
  );
  assert.throws(
    () => verify(shares.map((s, i) => ({ ...s, milliseconds: [2, 3, 3][i]! }))),
    /Incorrect fuzz share/,
  );
});

test("discoverFuzzTargets, parseFuzzListing, and root package paths enforce exact Go invocation, event schema, and marker hygiene", () => {
  const marker = "AGX_SYNTH_SECRET_MARKER_7F3A9C";
  const modulePath = "github.com/muehz/agentics/hooks/go";
  const validListing = listing(required);

  // Exact launch arguments and options are checked.
  let captured: {
    command: string;
    args: string[];
    options: Record<string, unknown>;
  } | null = null;
  const found = discoverFuzzTargets("repo-root", (command, args, options) => {
    captured = { command, args, options: { ...options } };
    return { status: 0, stdout: validListing, stderr: "" };
  });
  assert.equal(found.length, required.length);
  assert.deepEqual(captured, {
    command: "go",
    args: [
      "test",
      "-C",
      "hooks/go",
      "-json",
      "-count=1",
      "-list",
      "^Fuzz",
      "./...",
    ],
    options: {
      cwd: "repo-root",
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 16 * 1024 * 1024,
    },
  });

  // Launch errors, non-zero status, and stderr marker leakage all fail cleanly.
  assert.throws(
    () =>
      discoverFuzzTargets("repo-root", () => ({
        status: 0,
        error: new Error("enoent"),
        stdout: validListing,
        stderr: "",
      })),
    { message: "Go fuzz listing failed" },
  );
  assert.throws(
    () =>
      discoverFuzzTargets("repo-root", () => ({
        status: 2,
        stdout: validListing,
        stderr: "",
      })),
    { message: "Go fuzz listing failed" },
  );
  assert.throws(
    () =>
      discoverFuzzTargets("repo-root", () => ({
        status: 0,
        stdout: validListing,
        stderr: `leak ${marker}`,
      })),
    { message: "Unsafe Go fuzz listing" },
  );

  // Root package "." target, start/skip actions, and non-Fuzz output lines are handled properly.
  const rootListing = [
    JSON.stringify({ Package: modulePath, Action: "start" }),
    JSON.stringify({ Package: modulePath, Action: "output", Output: "ok\n" }),
    JSON.stringify({
      Package: modulePath,
      Action: "output",
      Output: "FuzzRoot\n",
    }),
    JSON.stringify({ Package: modulePath, Action: "pass" }),
    JSON.stringify({ Package: modulePath + "/empty", Action: "skip" }),
    validListing,
  ].join("\n");
  const withRoot = parseFuzzListing(rootListing);
  assert.deepEqual(withRoot[0], { packagePath: ".", name: "FuzzRoot" });

  // Root package missing pass is incomplete.
  assert.throws(
    () =>
      parseFuzzListing(
        [
          JSON.stringify({
            Package: modulePath,
            Action: "output",
            Output: "FuzzRoot\n",
          }),
          validListing,
        ].join("\n"),
      ),
    { message: "Incomplete Go fuzz listing" },
  );

  // Marker in listing stdout (split across Output events) raises Unsafe Go fuzz listing.
  assert.throws(
    () =>
      parseFuzzListing(
        [
          JSON.stringify({
            Package: modulePath,
            Action: "output",
            Output: marker.slice(0, 10),
          }),
          JSON.stringify({
            Package: modulePath,
            Action: "output",
            Output: marker.slice(10) + "\n",
          }),
          validListing,
        ].join("\n"),
      ),
    { message: "Unsafe Go fuzz listing" },
  );

  // Malformed package/event combinations and embedded newline or marker in fuzz identities are rejected.
  for (const badEvent of [
    "null",
    JSON.stringify({ Package: 42, Action: "pass" }),
    JSON.stringify({ Package: modulePath + "extra", Action: "pass" }),
    JSON.stringify({ Package: modulePath, Action: "pass", Test: "TestA" }),
    JSON.stringify({ Package: modulePath, Action: "output", Output: 123 }),
    JSON.stringify({ Package: modulePath, Action: "fail" }),
  ]) {
    assert.throws(
      () => parseFuzzListing(badEvent + "\n" + validListing),
      /Go fuzz listing/,
      badEvent,
    );
  }
  assert.throws(
    () =>
      parseFuzzListing(
        [
          JSON.stringify({
            Package: modulePath,
            Action: "output",
            Output: "FuzzA\nExtra",
          }),
          JSON.stringify({ Package: modulePath, Action: "pass" }),
          validListing,
        ].join("\n"),
      ),
    { message: "Invalid Go fuzz identity" },
  );
  for (const badTarget of [
    { packagePath: 123 as unknown as string, name: "FuzzA" },
    { packagePath: "pkg", name: 123 as unknown as string },
    { packagePath: "pkg", name: "MyFuzzA" },
    { packagePath: "pkg", name: "Fuzz" + marker },
  ]) {
    assert.throws(() => allocateFuzzShares([badTarget], 10), {
      message: "Invalid Go fuzz identity",
    });
  }
});

test("readSearch and executeSearch enforce progress/warmup/crash/seed regexes, root package paths, and state transitions", () => {
  const rootTarget: FuzzTarget = { packagePath: ".", name: "FuzzRoot" };
  const makeTranscript = (
    target: FuzzTarget,
    end: string,
    output: string | string[],
    opts: { extraTail?: Record<string, unknown>[]; endAction?: string } = {},
  ) => {
    const Package =
      target.packagePath === "."
        ? "github.com/muehz/agentics/hooks/go"
        : "github.com/muehz/agentics/hooks/go/" + target.packagePath;
    const line = (Action: string, Test?: string, Output?: string) =>
      JSON.stringify({
        Package,
        Action,
        Test,
        Output,
        Time: new Date(Date.now() + (Action === "start" ? 5 : 8)).toISOString(),
      });
    const rows = [
      line("start"),
      line("output", undefined, "package banner\n"),
      line("run", target.name),
      ...[output].flat().map((text) => line("output", target.name, text)),
      line(end, target.name),
      line("output", undefined, "PASS\n"),
      line(opts.endAction ?? (end === "fail" ? "fail" : "pass")),
      ...(opts.extraTail ?? []).map((e) => JSON.stringify(e)),
    ];
    return rows.join("\n");
  };

  // Root package search verifies exact launch options, multi-digit h/m/s/workers/totals, benign elapsed lines, and replay path ".".
  let capturedOpts: Record<string, unknown> | null = null;
  let capturedArgs: string[] = [];
  const rootReport = runFuzzTargets(
    "root",
    [rootTarget],
    10,
    (_cmd, args, options) => {
      capturedArgs = args;
      capturedOpts = { ...options };
      return {
        status: 0,
        stdout: makeTranscript(rootTarget, "pass", [
          "fuzz: elapsed: 12h34m56s, gathering baseline coverage: 0/12 completed",
          "fuzz: elapsed: 12h34m57s, gathering baseline coverage: 12/12 completed, now fuzzing with 12 workers",
          "fuzz: elapsed: 12h34m58s, heartbeat note\n",
          "fuzz: elapsed: 12h34m59s, execs: 15 (10/sec), new interesting: 10 (total: 22)",
        ]),
        stderr: "",
      };
    },
  );
  assert.equal(rootReport.ok, true);
  assert.equal(capturedArgs.at(-1), ".");
  assert.deepEqual(capturedOpts, {
    cwd: "root",
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(
    rootReport.results[0]?.replay,
    "go test -C hooks/go -count=1 -run '^FuzzRoot$' .",
  );

  // Root package seed failure without trailing newline and multi-digit seed#123.
  const rootSeedFail = runFuzzTargets(
    "root",
    [rootTarget],
    1,
    () => ({
      status: 1,
      stdout: makeTranscript(
        rootTarget,
        "fail",
        "\tfailure while testing seed corpus entry: FuzzRoot/case1",
      ),
      stderr: "",
    }),
    new Set(["testdata/fuzz/FuzzRoot/case1"]),
  ).results[0]!;
  assert.equal(rootSeedFail.seedId, "case1");
  assert.equal(
    rootSeedFail.replay,
    "go test -C hooks/go -count=1 -run '^FuzzRoot$/^case1$' .",
  );

  const multiDigitSeed = failedSeed([
    "\tfailure while testing seed corpus entry: FuzzA/seed#123",
  ]);
  assert.equal(multiDigitSeed.seedId, "seed#123");

  // Crash line without trailing newline and tab indentation works; prefixed crash/seed lines do not.
  const tabCrash = search(
    transcript(
      primary,
      "fail",
      "\tFailing input written to testdata/fuzz/FuzzA/0abc123456789def",
    ),
    1,
  ).results[0]!;
  assert.equal(tabCrash.corpusId, "0abc123456789def");

  for (const badCrash of [
    "x Failing input written to testdata/fuzz/FuzzA/0abc123456789def\n",
    "Failing input written to testdata/fuzz/FuzzA/0abc123456789def\n",
  ]) {
    const r = search(
      transcript(primary, "fail", [
        badCrash,
        "    Failing input written to testdata/fuzz/FuzzA/0abc123456789def\n",
      ]),
      1,
    ).results[0]!;
    assert.equal(r.corpusId, null, badCrash);
  }

  for (const badSeed of [
    ["x failure while testing seed corpus entry: FuzzA/seed#1\n"],
    ["failure while testing seed corpus entry: FuzzA/seed#9007199254740992\n"],
    [
      "    Failing input written to testdata/fuzz/FuzzA/0abc123456789def\n",
      "    failure while testing seed corpus entry: FuzzA/seed#1\n",
    ],
  ]) {
    const r = failedSeed(badSeed);
    assert.equal(r.seedId, null, badSeed.join(";"));
  }

  // Warmup/progress/state-machine invalid cases must all become incomplete.
  const invalidOutputCases: string[][] = [
    [
      "fuzz: elapsed: 0s, gathering baseline coverage: 2/3 completed\n",
      "fuzz: elapsed: 1s, gathering baseline coverage: 1/3 completed\n",
    ],
    ["fuzz: elapsed: 0s, gathering baseline coverage: 4/3 completed\n"],
    [
      "fuzz: elapsed: 0s, execs: 1 (1/sec)\n",
      "fuzz: elapsed: 1s, gathering baseline coverage: 1/2 completed\n",
    ],
    [
      "fuzz: elapsed: 0s, gathering baseline coverage: 0/9007199254740992 completed\n",
    ],
    ["fuzz: elapsed: 1s, execs: 9007199254740992 (1/sec)\n"],
    [
      "fuzz: elapsed: 1s, execs: 5 (5/sec)\n",
      "fuzz: elapsed: 2s, execs: 3 (3/sec)\n",
    ],
    ["fuzz: elapsed: xh1m2s, execs: 5 (5/sec)\n"],
    ["fuzz: elapsed: 1hxm2s, execs: 5 (5/sec)\n"],
    ["fuzz: elapsed: 1s, execs: 5 (5/sec) trailing\n"],
    ["fuzz: elapsed: xh1m2s, gathering baseline coverage: 1/1 completed\n"],
    ["fuzz: elapsed: 1hxm2s, gathering baseline coverage: 1/1 completed\n"],
    [
      "fuzz: elapsed: 0s, gathering baseline coverage: 1/1 completed trailing\n",
    ],
    [
      "    Failing input written to testdata/fuzz/FuzzA/0abc123456789def\n",
      progress,
    ],
    ["    failure while testing seed corpus entry: FuzzA/seed#1\n", progress],
  ];
  for (const lines of invalidOutputCases) {
    const r = search(transcript(primary, "pass", lines));
    assert.equal(r.ok, false, lines.join(" | "));
    assert.equal(r.results[0]?.outcome, "incomplete", lines.join(" | "));
    assert.equal(r.results[0]?.corpusId, null);
  }

  // Malformed JSON event sequences: trailing event after done, output in start, wrong Test, non-string Output,
  // non-string Time, OutputType on non-output, package fail/pass mismatch, and empty stdout buildMs===null.
  const pkg = "github.com/muehz/agentics/hooks/go/pkg";
  const nowIso = new Date().toISOString();
  const baseValid = transcript(primary);
  const baseFail = transcript(
    primary,
    "fail",
    "    Failing input written to testdata/fuzz/FuzzA/0abc123456789def\n",
  );
  const brokenTranscripts = [
    "",
    "null",
    baseValid +
      "\n" +
      JSON.stringify({ Package: pkg, Action: "pass", Time: nowIso }),
    JSON.stringify({ Package: pkg, Action: "output", Output: "early\n" }) +
      "\n" +
      baseValid,
    baseValid.replace(
      '"Action":"run"',
      '"Action":"output","Test":"FuzzA","Output":"wrong-phase\\n"}\n{"Package":"' +
        pkg +
        '","Time":"' +
        nowIso +
        '","Action":"run"',
    ),
    baseValid.replace('"Test":"FuzzA","Output":"fuzz:', '"Output":"fuzz:'),
    baseValid.replace(/"Output":"fuzz:[^"]*"/, '"Output":123'),
    baseValid.replace(`"Time":"`, `"OutputType":"err","Time":"`),
    baseValid.replace(/"Time":"[^"]+"/, '"Time":12345'),
    baseValid.replace('"Action":"start"', '"Action":"start","Test":"FuzzA"'),
    makeTranscript(primary, "pass", progress, { endAction: "fail" }),
    makeTranscript(primary, "fail", "", { endAction: "pass" }),
    baseFail.slice(0, baseFail.lastIndexOf("\n")),
    baseValid.replace(
      /"Action":"pass","Time"/,
      '"Action":"pass","Test":"FuzzA","Time"',
    ),
  ];
  for (const broken of brokenTranscripts) {
    const r = search(broken);
    assert.equal(r.ok, false, broken);
    assert.equal(r.results[0]?.outcome, "incomplete", broken);
    assert.equal(r.results[0]?.corpusId, null, broken);
    if (broken === "" || broken === "null") {
      assert.equal(r.results[0]?.buildMs, null);
    }
  }
});

test("weeklyFuzzPassed and main handle workflow context, outputs, crasher collection, and errors", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "agentics-ci-fuzz-main-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "hooks", "go"), { recursive: true });
  const tempDir = path.join(root, "runner-temp");
  mkdirSync(tempDir, { recursive: true });
  const ghOutput = path.join(root, "github-output.txt");
  writeFileSync(ghOutput, "");

  // Missing any single workflow env var returns 1 with clear message.
  for (const env of [
    { GITHUB_OUTPUT: ghOutput, RUNNER_TEMP: tempDir },
    { GITHUB_EVENT_NAME: "pull_request", RUNNER_TEMP: tempDir },
    { GITHUB_EVENT_NAME: "pull_request", GITHUB_OUTPUT: ghOutput },
  ] as NodeJS.ProcessEnv[]) {
    const lines: string[] = [];
    assert.equal(
      main(
        root,
        env,
        () => ({ status: 0, stdout: "", stderr: "" }),
        (l) => lines.push(l),
      ),
      1,
    );
    assert.deepEqual(lines, ["ci-fuzz: missing workflow context"]);
  }

  // Happy path writes inventory + results and passes weeklyFuzzPassed on schedule.
  const validListing = listing(required);
  const discovered = parseFuzzListing(validListing);
  const env: NodeJS.ProcessEnv = {
    GITHUB_EVENT_NAME: "schedule",
    GITHUB_OUTPUT: ghOutput,
    RUNNER_TEMP: tempDir,
  };
  const outLines: string[] = [];
  const okCode = main(
    root,
    env,
    (_cmd, args) => {
      if (args.includes("-list")) {
        return { status: 0, stdout: validListing, stderr: "" };
      }
      const fuzzFlag = args[args.indexOf("-fuzz") + 1]!;
      const name = fuzzFlag.slice(1, -1);
      const pkgArg = args.at(-1)!;
      const packagePath = pkgArg === "." ? "." : pkgArg.slice(2);
      return {
        status: 0,
        stdout: transcript({ packagePath, name }),
        stderr: "",
      };
    },
    (line) => outLines.push(line),
  );
  assert.equal(okCode, 0);
  const ghText = readFileSync(ghOutput, "utf8");
  const invLine = ghText
    .split("\n")
    .find((l) => l.startsWith("inventory="))!
    .slice("inventory=".length);
  const resLine = ghText
    .split("\n")
    .find((l) => l.startsWith("results="))!
    .slice("results=".length);
  assert.equal(weeklyFuzzPassed(invLine, resLine), true);
  assert.equal(weeklyFuzzPassed(resLine, resLine), false);
  assert.equal(weeklyFuzzPassed("{}", "[]"), false);

  // Failure with exitCode=0 (incomplete) returns 1, while non-zero exitCode propagates and stages crashers.
  const ghOutput2 = path.join(root, "github-output-2.txt");
  writeFileSync(ghOutput2, "");
  const incompleteCode = main(
    root,
    { ...env, GITHUB_OUTPUT: ghOutput2 },
    (_cmd, args) => {
      if (args.includes("-list")) {
        return { status: 0, stdout: validListing, stderr: "" };
      }
      return { status: 0, stdout: "", stderr: "" };
    },
    () => {},
  );
  assert.equal(incompleteCode, 1);

  const ghOutput3 = path.join(root, "github-output-3.txt");
  writeFileSync(ghOutput3, "");
  const crashBody = Buffer.from('go test fuzz v1\nstring("boom")\n');
  const crashId = hash("sha256", crashBody, "hex").slice(0, 16);
  const crashTarget = discovered[0]!;
  const crashFile = path.join(
    root,
    "hooks",
    "go",
    crashTarget.packagePath,
    "testdata",
    "fuzz",
    crashTarget.name,
    crashId,
  );
  const crashLines: string[] = [];
  const crashCode = main(
    root,
    { ...env, GITHUB_OUTPUT: ghOutput3 },
    (_cmd, args) => {
      if (args.includes("-list")) {
        return { status: 0, stdout: validListing, stderr: "" };
      }
      const fuzzFlag = args[args.indexOf("-fuzz") + 1]!;
      const name = fuzzFlag.slice(1, -1);
      const pkgArg = args.at(-1)!;
      const packagePath = pkgArg === "." ? "." : pkgArg.slice(2);
      if (
        name === crashTarget.name &&
        packagePath === crashTarget.packagePath
      ) {
        mkdirSync(path.dirname(crashFile), { recursive: true });
        writeFileSync(crashFile, crashBody);
        return {
          status: 17,
          stdout: transcript(
            crashTarget,
            "fail",
            `    Failing input written to testdata/fuzz/${crashTarget.name}/${crashId}\n`,
          ),
          stderr: "",
        };
      }
      return {
        status: 0,
        stdout: transcript({ packagePath, name }),
        stderr: "",
      };
    },
    (line) => crashLines.push(line),
  );
  assert.equal(crashCode, 17);
  assert.match(readFileSync(ghOutput3, "utf8"), /^crashers=.+$/m);
  rmSync(crashFile, { force: true });

  // Unverified crash file triggers collectCrashers failure message.
  const ghOutput4 = path.join(root, "github-output-4.txt");
  writeFileSync(ghOutput4, "");
  const unverifiedLines: string[] = [];
  const unverifiedCode = main(
    root,
    { ...env, GITHUB_OUTPUT: ghOutput4 },
    (_cmd, args) => {
      if (args.includes("-list")) {
        return { status: 0, stdout: validListing, stderr: "" };
      }
      const fuzzFlag = args[args.indexOf("-fuzz") + 1]!;
      const name = fuzzFlag.slice(1, -1);
      const pkgArg = args.at(-1)!;
      const packagePath = pkgArg === "." ? "." : pkgArg.slice(2);
      if (
        name === crashTarget.name &&
        packagePath === crashTarget.packagePath
      ) {
        return {
          status: 0,
          stdout: transcript(
            crashTarget,
            "fail",
            `    Failing input written to testdata/fuzz/${crashTarget.name}/${crashId}\n`,
          ),
          stderr: "",
        };
      }
      return {
        status: 0,
        stdout: transcript({ packagePath, name }),
        stderr: "",
      };
    },
    (line) => unverifiedLines.push(line),
  );
  assert.equal(unverifiedCode, 1);
  assert.ok(unverifiedLines.some((l) => l.startsWith("ci-fuzz: ")));

  // Discovery error returns 1 and writes the fallback message.
  const errLines: string[] = [];
  assert.equal(
    main(
      root,
      env,
      () => ({ status: 1, stdout: "", stderr: "" }),
      (line) => errLines.push(line),
    ),
    1,
  );
  assert.deepEqual(errLines, [
    "ci-fuzz: discovery, corpus snapshot or output failed",
  ]);
});
