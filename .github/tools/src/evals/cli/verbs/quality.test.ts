import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { readSuite } from "../../quality/suite.ts";
import type { summarize } from "../../quality/summary.ts";
import { writeCalibrationFixture } from "../../quality/testing/calibration-fixture.ts";
import type { compareOutcomes } from "../../quality/transitions.ts";
import { main } from "../main.ts";
import { fakeIo } from "../testing/fake-io.ts";

const cli = fileURLToPath(new URL("../main.ts", import.meta.url));
const exampleSuite = fileURLToPath(
  new URL("../../fixtures/quality/example", import.meta.url),
);
const exampleEvidence = fileURLToPath(
  new URL("../../fixtures/quality/current.json", import.meta.url),
);

async function copyExample(t: TestContext) {
  const cwd = await mkdtemp(path.join(tmpdir(), "quality-cli-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const suite = path.join(cwd, "suite");
  await cp(exampleSuite, suite, { recursive: true });
  return { cwd, suite };
}

async function invoke(cwd: string, ...args: string[]) {
  const io = fakeIo({ cwd, env: {} });
  const status = await main(["quality", ...args], io);
  return { status, stdout: io.stdoutBytes, stderr: io.stderrText };
}

function processRun(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [cli, "quality", ...args], {
    cwd,
  });
  assert.ifError(result.error);
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr.toString(),
  };
}

test("quality --help lists the offline operations and their required options", async () => {
  const io = fakeIo({ cwd: process.cwd(), env: {} });
  assert.equal(await main(["quality", "--help"], io), 0);
  assert.match(io.stdoutText, /quality check --suite DIR\n/);
  assert.match(io.stdoutText, /quality preview --suite DIR --case ID\n/);
  assert.match(io.stdoutText, /quality report --suite DIR --evidence FILE\n/);
  assert.match(
    io.stdoutText,
    /quality calibrate --suite DIR --evidence FILE --labels FILE\n/,
  );
  assert.equal(io.stderrText, "");
});

test("check prints only the versioned identity, counts and byte-ordered groups outside a checkout", async (t) => {
  const { cwd, suite } = await copyExample(t);
  const file = path.join(suite, "rubrics.json");
  const rubrics = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify(rubrics.reverse()));
  const { sha256, counts, groups } = await readSuite(cwd, suite);
  assert.equal(counts.groups, 3);
  assert.equal(counts.eligible_cases, 4);
  assert.deepEqual(
    groups.map((g) => [g.group, g.disposition]),
    [
      ["AB", "development"],
      ["CD", "development"],
      ["EF", "policy"],
    ],
  );
  const expected = {
    status: 0,
    stdout: Buffer.from(
      JSON.stringify({
        version: 1,
        operation: "check",
        suite_sha256: sha256,
        counts,
        groups,
      }) + "\n",
    ),
    stderr: "",
  };
  assert.deepEqual(await invoke(cwd, "check", "--suite", "suite"), expected);
  assert.deepEqual(processRun(cwd, "check", "--suite", suite), expected);
});

for (const [label, file, content, diagnostic] of [
  [
    "malformed JSON",
    "rubrics.json",
    '{"private":',
    "rubrics.json: invalid JSON",
  ],
  [
    "over 16 MiB",
    "inputs.json",
    () => Buffer.alloc(16 * 1024 * 1024 + 1),
    "inputs.json: file exceeds 16 MiB",
  ],
  [
    "duplicate key",
    "taxonomy.json",
    '{"private":1,"private":2}',
    "taxonomy.json: duplicate JSON property",
  ],
  [
    "missing file",
    "rubrics.json",
    null,
    "rubrics.json: expected a readable regular file",
  ],
  [
    "unknown version",
    "taxonomy.json",
    '{"version":2,"revision":"private","modes":[]}',
    "taxonomy.version: expected version 1",
  ],
] as const) {
  test("invalid suite gives a safe diagnostic for " + label, async (t) => {
    const { cwd, suite } = await copyExample(t);
    const target = path.join(suite, file);
    if (content === null) await rm(target);
    else
      await writeFile(
        target,
        typeof content === "function" ? content() : content,
      );
    const expected = {
      status: 1,
      stdout: Buffer.alloc(0),
      stderr: "evals: " + diagnostic + "\n",
    };
    assert.deepEqual(await invoke(cwd, "check", "--suite", suite), expected);
    assert.deepEqual(processRun(cwd, "check", "--suite", "suite"), expected);
  });
}

test("rejects missing, repeated, unknown and operation-inappropriate arguments before reading files", async (t) => {
  const { cwd } = await copyExample(t);
  const check = ["check", "--suite", "suite"];
  const preview = ["preview", "--suite", "suite", "--case", "A"];
  const report = ["report", "--suite", "suite", "--evidence", "current.json"];
  const calibrate = [
    "calibrate",
    ...report.slice(1),
    "--labels",
    "labels.json",
  ];
  for (const args of [
    calibrate.slice(0, -2),
    ["calibrate", "--suite", "suite", "--labels", "labels.json"],
    ["calibrate", "--evidence", "current.json", "--labels", "labels.json"],
    [...calibrate, "--labels", "again"],
    [...calibrate, "--evidence", "again"],
    [...calibrate, "--case", "A"],
    ["report", "--suite", "suite"],
    ["report", "--evidence", "missing"],
    [...report, "--evidence", "private"],
    [...report, "--case", "A"],
    [...report, "--labels", "private"],
    [...check, "--case", "A"],
    [],
    ["unknown"],
    ["--help", "extra"],
    ["check"],
    ["check", "--suite"],
    ["check", "--suite", ""],
    ["check", "--suite", "--help"],
    ["check", "--suite=suite"],
    [...check, "--suite", "suite"],
    [...check, "extra"],
    [...check, "--unknown", "private"],
    ["preview", "--suite", "suite"],
    ["preview", "--case", "A"],
    ["preview", "--case", "A", "--suite", "--case"],
    ["preview", "--suite", "suite", "--case"],
    ["preview", "--suite", "suite", "--case", " A"],
    [...preview, "--case", "B"],
    [...preview, "--evidence", "private"],
    [...preview, "--help"],
    ["preview", "--case", "private\n", "--suite", "missing"],
  ]) {
    const result = await invoke(cwd, ...args);
    assert.equal(result.status, 2, JSON.stringify(args));
    assert.equal(result.stdout.length, 0);
    assert.match(result.stderr, /quality/);
    assert.doesNotMatch(result.stderr, /private/);
  }
  const invalid = processRun(cwd, ...preview, "extra");
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout.length, 0);
  assert.match(invalid.stderr, /quality/);
});

for (const [args, diagnostic] of [
  [["report", "--suite", "private"], "--evidence: required"],
  [
    ["check", "--suite", "private", "--suite", "private-again"],
    "--suite: repeated",
  ],
  [["preview", "--suite", "private", "--case"], "--case: missing value"],
  [["private-operation"], "operation: unknown"],
  [["check", "--suite", "private", "private-extra"], "argument 4: unexpected"],
] as const) {
  test("quality argument diagnostic for " + diagnostic, async () => {
    const result = await invoke(process.cwd(), ...args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout.length, 0);
    assert.doesNotMatch(result.stderr, /private/);
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
  });
}

test("preview emits the exact request and facts bytes even for unsupported protocols", async (t) => {
  const { cwd, suite } = await copyExample(t);
  const file = path.join(suite, "inputs.json");
  const inputs = JSON.parse(await readFile(file, "utf8"));
  inputs[0].request = inputs[1].request = 'Is "café" open?\n☕';
  inputs[0].facts = "12\\13\t<open>&\r\n";
  await writeFile(file, JSON.stringify(inputs));
  const rubrics = path.join(suite, "rubrics.json");
  const rows = JSON.parse(await readFile(rubrics, "utf8"));
  rows[0].protocol = "service";
  await writeFile(rubrics, JSON.stringify(rows));
  const expected = {
    status: 0,
    stdout: Buffer.from(
      '{"request":"Is \\"café\\" open?\\n☕","facts":"12\\\\13\\t<open>&\\r\\n"}\n',
    ),
    stderr: "",
  };
  assert.deepEqual(
    await invoke(cwd, "preview", "--case", "A", "--suite", suite),
    expected,
  );
  assert.deepEqual(
    processRun(cwd, "preview", "--suite", "suite", "--case", "A"),
    expected,
  );
});

test("editing a private answer changes only the binding, leaving swapped answers and paraphrases for author review", async (t) => {
  const { cwd, suite } = await copyExample(t);
  const file = path.join(suite, "rubrics.json");
  const rows = JSON.parse(await readFile(file, "utf8"));
  const key = rows[0].expected;
  [key.A, key.B] = [key.B, key.A];
  async function capture() {
    await writeFile(file, JSON.stringify(rows));
    const check = await invoke(cwd, "check", "--suite", suite);
    assert.equal(check.status, 0, check.stderr);
    const preview = await invoke(
      cwd,
      "preview",
      "--suite",
      suite,
      "--case",
      "A",
    );
    assert.equal(preview.status, 0, preview.stderr);
    return {
      hash: JSON.parse(check.stdout.toString()).suite_sha256,
      view: preview.stdout,
    };
  }
  const swapped = await capture();
  key.A = "It is a quarter past noon UTC and registration ended at midday.";
  const nearCopy = await capture();
  assert.notEqual(swapped.hash, nearCopy.hash);
  assert.deepEqual(swapped.view, nearCopy.view);
  assert.equal(
    nearCopy.view.toString(),
    '{"request":"Can I still register for the workshop?","facts":"Registration closes at noon UTC today. It is 11:45 UTC."}\n',
  );
});

test("preview refuses even an unselected case containing the other case's answer", async (t) => {
  const { cwd, suite } = await copyExample(t);
  const file = path.join(suite, "rubrics.json");
  const rows = JSON.parse(await readFile(file, "utf8"));
  rows[0].expected.A = "It is\n 12:15 UTC.";
  await writeFile(file, JSON.stringify(rows));
  const expected = {
    status: 1,
    stdout: Buffer.alloc(0),
    stderr: "evals: inputs.B.facts: contains a private answer\n",
  };
  assert.deepEqual(
    await invoke(cwd, "preview", "--suite", suite, "--case", "C"),
    expected,
  );
  assert.deepEqual(
    processRun(cwd, "preview", "--suite", "suite", "--case", "C"),
    expected,
  );
});

test("unknown selectors fail with exit 2 and no public payload", async (t) => {
  const { cwd, suite } = await copyExample(t);
  const expected = {
    status: 2,
    stdout: Buffer.alloc(0),
    stderr: "evals quality: --case: unknown case a\n",
  };
  assert.deepEqual(
    await invoke(cwd, "preview", "--suite", suite, "--case", "a"),
    expected,
  );
  assert.deepEqual(
    processRun(cwd, "preview", "--suite", "suite", "--case", "a"),
    expected,
  );
});

const reportArgs = ["report", "--suite", "suite", "--evidence", "current.json"];
const original = await readFile(exampleEvidence, "utf8");

async function reportExample(t: TestContext) {
  const { cwd, suite } = await copyExample(t);
  const file = path.join(cwd, "current.json");
  const evidence = JSON.parse(original);
  async function run(real = false) {
    await writeFile(file, JSON.stringify(evidence));
    return report(
      real ? processRun(cwd, ...reportArgs) : await invoke(cwd, ...reportArgs),
    );
  }
  return { cwd, suite, file, evidence, run };
}

function report(result: {
  status: number | null;
  stdout: Buffer;
  stderr: string;
}) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const text = result.stdout.toString();
  const data = JSON.parse(text);
  assert.equal(text, JSON.stringify(data) + "\n");
  assert.doesNotMatch(
    text,
    /"response"|"quote"|"reason"|registration|cutoff|quality-cli-|private/i,
  );
  return data as ReturnType<typeof summarize> &
    ReturnType<typeof compareOutcomes> & {
      cohort: { environment: string; method: string };
      evidence_sha256: string;
      slots: { case_id: string; configuration: string }[];
      groups: { disposition: string }[];
    };
}

test("report preserves both directions of change, current pairs and reading locations", async (t) => {
  const { cwd, file, evidence, run } = await reportExample(t);
  await writeFile(file, original);
  const result = await invoke(cwd, ...reportArgs);
  const data = report(result);
  assert.deepEqual(
    processRun(cwd, "report", "--evidence", file, "--suite", "suite"),
    result,
  );
  const { version, suite_sha256, rows, ...cohort } = evidence;
  assert.deepEqual(Object.keys(data), [
    "version",
    "operation",
    "suite_sha256",
    "evidence_sha256",
    "cohort",
    "groups",
    "slots",
    "summary",
    "repeatability",
    "contrasts",
    "transitions",
  ]);
  assert.partialDeepStrictEqual(data, {
    version,
    operation: "report",
    suite_sha256,
    cohort,
    evidence_sha256: createHash("sha256").update(original).digest("hex"),
  });
  assert.deepEqual(
    data.groups.map((g) => g.disposition),
    ["development", "development", "policy"],
  );
  assert.deepEqual(
    data.slots.map((s) => s.case_id),
    [..."AABBCCDD"],
  );
  assert.deepEqual(data.slots[1], {
    group: "AB",
    case_id: "A",
    configuration: "with_skill",
    attempt: 1,
    execution_id: "currentA",
    disposition: "pass",
    reading: 1,
    judgments: [
      { reading: 1, verdict: "pass" },
      { reading: 2, verdict: "pass" },
    ],
  });
  assert.deepEqual(
    data.summary.map((s) => [
      s.mode,
      s.configuration,
      s.primary.dispositions.pass,
      s.judge.unanimous,
    ]),
    [
      ["Capacity", "old_skill", 1, 2],
      ["Capacity", "with_skill", 1, 2],
      ["Deadline", "old_skill", 1, 2],
      ["Deadline", "with_skill", 1, 2],
    ],
  );
  assert.deepEqual(
    data.contrasts
      .filter((c) => c.configuration === "with_skill")
      .map((c) => c.counts.one_fail),
    [1, 1],
  );
  assert.deepEqual(
    data.transitions?.flatMap((s) => s.rows.map((r) => [r.case_id, r.outcome])),
    [
      ["C", "both_pass"],
      ["D", "both_fail"],
      ["A", "fixed"],
      ["B", "regressed"],
    ],
  );
  rows.reverse();
  const reordered = await run();
  assert.deepEqual(reordered, {
    ...data,
    evidence_sha256: reordered.evidence_sha256,
  });
});

test("all failures are a successful diagnostic", async (t) => {
  const { evidence, run } = await reportExample(t);
  for (const row of evidence.rows)
    for (const j of row.judgments) j.verdict = "fail";
  const data = await run(true);
  assert.deepEqual(
    data.summary.map((s) => s.primary.pass_rate),
    Array(4).fill({ numerator: 0, denominator: 2 }),
  );
});

test("missing old A excludes only its transition and creates no reading slots", async (t) => {
  const { evidence, run } = await reportExample(t);
  evidence.rows.shift();
  const data = await run(true);
  assert.deepEqual(
    data.summary.map((s) => [
      s.primary.dispositions.missing_execution,
      s.judge.planned,
      s.judge.unanimous,
    ]),
    [
      [0, 4, 2],
      [0, 4, 2],
      [1, 2, 1],
      [0, 4, 2],
    ],
  );
  assert.deepEqual(
    data.summary
      .filter((s) => s.configuration === "with_skill")
      .map((s) => s.primary.pass_rate),
    Array(2).fill({ numerator: 1, denominator: 2 }),
  );
  assert.deepEqual(
    data.transitions?.map((s) => [s.counts.fixed, s.counts.excluded]),
    [
      [0, 0],
      [0, 1],
    ],
  );
  assert.equal(data.transitions?.[1]?.rows[0]?.control_execution_id, null);
});

test("a withheld repeat overrides the passing primary and identifies reading two", async (t) => {
  const { evidence, run } = await reportExample(t);
  evidence.rows[4].judgments[1] = {
    reading: 2,
    verdict: "withhold",
    reason: "private",
  };
  const data = await run(true);
  assert.partialDeepStrictEqual(data.slots[1], {
    execution_id: "currentA",
    disposition: "withhold",
    reading: 2,
  });
  assert.equal(data.summary[3]?.primary.dispositions.withhold, 1);
  assert.deepEqual(data.summary[3]?.primary.pass_rate, {
    numerator: 0,
    denominator: 1,
  });
});

test("another attempt can mix results while a split repeat leaves primary rates alone", async (t) => {
  const { evidence, run } = await reportExample(t);
  evidence.attempts = 2;
  const again = structuredClone(evidence.rows[4]);
  again.attempt = 2;
  again.execution_id = "currentA2";
  for (const j of again.judgments) j.verdict = "fail";
  evidence.rows.push(again);
  const before = await run();
  assert.equal(before.repeatability[1]?.result, "mixed");
  assert.deepEqual(before.summary[3]?.primary.pass_rate, {
    numerator: 1,
    denominator: 3,
  });
  assert.deepEqual(before.summary[3]?.first_attempt.pass_rate, {
    numerator: 1,
    denominator: 2,
  });
  again.judgments[1].verdict = "pass";
  const after = await run();
  assert.deepEqual(after.summary[3]?.primary, before.summary[3]?.primary);
  assert.equal(after.summary[3]?.judge.split, 1);
});

test("report separates local results and leaves an empty primary rate undefined without a control", async (t) => {
  const { cwd, suite, evidence, run } = await reportExample(t);
  const rubrics = path.join(suite, "rubrics.json");
  const rows = JSON.parse(await readFile(rubrics, "utf8"));
  rows[1].stage = "local";
  rows[1].mode = rows[0].mode;
  await writeFile(rubrics, JSON.stringify(rows));
  evidence.suite_sha256 = (await readSuite(cwd, suite)).sha256;
  delete evidence.configurations.old_skill;
  evidence.rows = evidence.rows.slice(4, 6);
  const data = await run();
  assert.deepEqual(
    data.summary.map((s) => [s.stage, s.primary.pass_rate]),
    [
      ["development", { numerator: 1, denominator: 2 }],
      ["local", null],
    ],
  );
  assert.equal(Object.hasOwn(data, "transitions"), false);
});

test("changing host or method starts a fresh report in the same process", async (t) => {
  const { evidence, run } = await reportExample(t);
  const digests = new Set<string>();
  for (const [environment, method] of [
    ["offline", "text.1"],
    ["other", "text.1"],
    ["other", "text.2"],
  ]) {
    Object.assign(evidence, { environment, method });
    const data = await run();
    assert.equal(data.cohort.environment, environment);
    assert.equal(data.cohort.method, method);
    assert.equal(
      data.summary.reduce((n, s) => n + s.primary.observed, 0),
      8,
    );
    digests.add(data.evidence_sha256);
  }
  assert.equal(digests.size, 3);
});

test("a swapped case binding fails before any report bytes", async (t) => {
  const { cwd, evidence, file } = await reportExample(t);
  evidence.rows[0].case_id = "B";
  evidence.rows[1].case_id = "A";
  await writeFile(file, JSON.stringify(evidence));
  const expected = {
    status: 1,
    stdout: Buffer.alloc(0),
    stderr: "evals: evidence.rows[0].B.view_sha256: mismatch\n",
  };
  assert.deepEqual(await invoke(cwd, ...reportArgs), expected);
  assert.deepEqual(processRun(cwd, ...reportArgs), expected);
});

async function calibrationExample(t: TestContext) {
  const cwd = await mkdtemp(path.join(tmpdir(), "quality-calibration-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const fixture = await writeCalibrationFixture(cwd);
  return { cwd, ...fixture };
}

test("synthetic judges share the same 100 distinct responses, cases and labels", async (t) => {
  const { always, strict, abstain } = await calibrationExample(t);
  async function population(files: typeof always) {
    const {
      rows,
    }: { rows: { judgments: unknown; response_sha256: string }[] } = JSON.parse(
      await readFile(files.evidence, "utf8"),
    );
    const reviews = JSON.parse(await readFile(files.labels, "utf8")).rows;
    return {
      rows: rows.map(({ judgments: _judgments, ...row }) => row),
      reviews,
    };
  }
  const baseline = await population(always);
  assert.equal(baseline.rows.length, 100);
  assert.equal(
    new Set(baseline.rows.map((row) => row.response_sha256)).size,
    100,
  );
  assert.deepEqual(await population(strict), baseline);
  assert.deepEqual(await population(abstain), baseline);
});

for (const [
  model,
  correct_passes,
  false_passes,
  correct_failures,
  false_failures,
  withheld,
] of [
  ["always", 95, 5, 0, 0, 0],
  ["strict", 90, 0, 5, 5, 0],
  ["abstain", 95, 0, 0, 0, 5],
] as const) {
  test(
    "calibrate reports exact rates and exclusions for the synthetic judge " +
      model,
    async (t) => {
      const fixture = await calibrationExample(t);
      const { cwd, suite_sha256 } = fixture;
      const { args, evidence_sha256, labels_sha256 } = fixture[model];
      const expected = {
        version: 1,
        operation: "calibrate",
        suite_sha256,
        evidence_sha256,
        labels_sha256,
        calibration: [
          {
            split: "qualification",
            mode: "Timing",
            configuration: "with_skill",
            planned: 100,
            missing_execution: 0,
            execution_error: 0,
            exclusions: {
              unlabelled: 0,
              non_independent: 0,
              unresolved: 0,
              ungradeable: withheld,
            },
            eligible: { pass: 95, fail: 5 - withheld },
            excluded: { pass: 0, fail: withheld },
            confusion: {
              correct_passes,
              false_passes,
              correct_failures,
              false_failures,
            },
            failure_detection: withheld
              ? null
              : { numerator: correct_failures, denominator: 5 },
            pass_recognition: { numerator: correct_passes, denominator: 95 },
            agreement: { numerator: 95, denominator: 100 - withheld },
          },
        ],
      };
      const result = processRun(cwd, ...args);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout.toString(), JSON.stringify(expected) + "\n");
      assert.deepEqual(await invoke(cwd, ...args), result);
      assert.deepEqual(processRun(cwd, ...args), result);
    },
  );
}

test("calibrate retains a wholly unlabelled development group with undefined rates", async (t) => {
  const { cwd, always } = await calibrationExample(t);
  const labels = JSON.parse(await readFile(always.labels, "utf8"));
  labels.rows = [];
  labels.splits.AB = "development";
  await writeFile(always.labels, JSON.stringify(labels));
  const args = always.args.map((arg) =>
    path.isAbsolute(arg) ? path.relative(cwd, arg) : arg,
  );
  const result = processRun(cwd, ...args);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(await invoke(cwd, ...args), result);
  assert.partialDeepStrictEqual(
    JSON.parse(result.stdout.toString()).calibration,
    [
      {
        split: "development",
        planned: 100,
        exclusions: { unlabelled: 100 },
        eligible: { pass: 0, fail: 0 },
        failure_detection: null,
        pass_recognition: null,
        agreement: null,
      },
    ],
  );
});

for (const [problem, diagnostic] of [
  ["swapped labels", "labels.evidence_sha256: mismatch"],
  ["malformed label", "labels.rows[99].B50.independent: expected boolean"],
  ["invalid JSON", "labels: invalid JSON"],
  ["wrong suite", "labels.suite_sha256: mismatch"],
] as const) {
  test("calibrate rejects " + problem + " before any output", async (t) => {
    const { cwd, always, strict } = await calibrationExample(t);
    const labels = JSON.parse(await readFile(always.labels, "utf8"));
    if (problem === "swapped labels") await cp(strict.labels, always.labels);
    if (problem === "invalid JSON") await writeFile(always.labels, "{");
    if (problem === "malformed label" || problem === "wrong suite") {
      if (problem === "malformed label") labels.rows[99].independent = "true";
      else labels.suite_sha256 = "0".repeat(64);
      await writeFile(always.labels, JSON.stringify(labels));
    }
    const expected = {
      status: 1,
      stdout: Buffer.alloc(0),
      stderr: "evals: " + diagnostic + "\n",
    };
    assert.deepEqual(processRun(cwd, ...always.args), expected);
    assert.deepEqual(await invoke(cwd, ...always.args), expected);
  });
}

test("calibrate rejects a response repeated across splits even without labels", async (t) => {
  const { cwd, file, evidence } = await reportExample(t);
  const { response, response_sha256, judgments } = evidence.rows[0];
  Object.assign(evidence.rows[2], { response, response_sha256, judgments });
  const bytes = JSON.stringify(evidence);
  await writeFile(file, bytes);
  await writeFile(
    path.join(cwd, "labels.json"),
    JSON.stringify({
      version: 1,
      suite_sha256: evidence.suite_sha256,
      evidence_sha256: createHash("sha256").update(bytes).digest("hex"),
      splits: { AB: "development", CD: "qualification" },
      rows: [],
    }),
  );
  const args = ["calibrate", ...reportArgs.slice(1), "--labels", "labels.json"];
  const expected = {
    status: 1,
    stdout: Buffer.alloc(0),
    stderr: "evals: evidence.rows.oldC.response_sha256: shared across splits\n",
  };
  assert.deepEqual(processRun(cwd, ...args), expected);
  assert.deepEqual(await invoke(cwd, ...args), expected);
});

test("unknown calibration selector exits 2 without a result", async (t) => {
  const { cwd, always } = await calibrationExample(t);
  const args = ["calibration", ...always.args.slice(1)];
  const result = processRun(cwd, ...args);
  assert.equal(result.status, 2);
  assert.equal(result.stdout.length, 0);
  assert.match(result.stderr, /Usage of evals quality:/);
  assert.deepEqual(await invoke(cwd, ...args), result);
});
