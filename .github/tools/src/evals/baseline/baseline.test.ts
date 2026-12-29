import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join, sep } from "node:path";
import { after, test } from "node:test";
import {
  chainCriterion,
  chainSkills,
  writeStoredBaseline,
} from "../compare/baseline/chain-fixture.ts";
import {
  canonicalTmpdir,
  leftInPrivateTmpdir,
} from "../compare/testing/tmp.ts";
import {
  defaultScenarios,
  type Config as CycleConfig,
  type Outcome,
} from "../cycle/config.ts";
import { skillTarget } from "../packet/target.ts";
import type { Lane } from "../results/aggregate.ts";
import { Criteria, type ScorecardGrading } from "../results/scorecard.ts";
import {
  BaselineError,
  capture,
  compare,
  type Config,
  type Result,
} from "./baseline.ts";
import { serializeVerdict } from "./verdict.ts";

// Every test reads at most twenty rooted files, which take about half a second
// each on Windows.
const timeout = 300_000;
const model = "gpt-6-luna";
const grading: ScorecardGrading = {
  method: "separate-provider-v1",
  subject: { provider: "copilot", requested_model: model },
  grader: { provider: "copilot", requested_model: model },
};
const signal = new AbortController().signal;
const temps: string[] = [];
after(() => {
  for (const dir of temps)
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

function tempDir(): string {
  const dir = mkdtempSync(join(canonicalTmpdir(), "agentics-baseline-test-"));
  temps.push(dir);
  return dir;
}

function config(rebanked: readonly string[] = []): Config {
  return { repoRoot: "/repo", model, rebanked: new Set(rebanked) };
}

interface Fake {
  calls: CycleConfig[];
  outcomes: Outcome[];
  runCycle: (signal: AbortSignal, config: CycleConfig) => Promise<Outcome>;
}

interface FakeOptions {
  /** The cycle status; `complete` when absent. */
  status?: (skill: string) => string;
  /** The lane verdict, or null for a cycle that returns no report. */
  verdict?: (skill: string) => string | null;
  /** A score override for one criterion; every other score is 5. */
  score?: (skill: string, scenario: string, criterion: string) => number;
  /** Card bytes written verbatim in place of the scores. */
  raw?: (skill: string, scenario: string) => string | undefined;
  /** Skills whose cards omit independent grading provenance. */
  legacy?: ReadonlySet<string>;
}

// Stands in for the cycle: it writes one copilot card per scenario under the
// requested output directory and returns an outcome whose report carries one
// copilot lane, so the stored verdict has a lane line.
function fakeCycle(options: FakeOptions = {}): Fake {
  const fake: Fake = {
    calls: [],
    outcomes: [],
    runCycle: async (_signal, request) => {
      fake.calls.push(request);
      const skill = request.skill;
      for (const scenario of defaultScenarios) {
        const dir = join(request.outputDir, scenario);
        mkdirSync(dir, { recursive: true });
        const raw = options.raw?.(skill, scenario);
        const scores = Object.fromEntries(
          Criteria.map((criterion) => [
            criterion,
            options.score?.(skill, scenario, criterion) ?? 5,
          ]),
        );
        writeFileSync(
          join(dir, "copilot.scorecard.json"),
          raw ??
            JSON.stringify({
              provider: "copilot",
              requested_model: model,
              asset: skillTarget(skill).asset,
              scenario,
              scores,
              ...(options.legacy?.has(skill) ? {} : { grading }),
            }),
        );
      }
      const verdict =
        options.verdict === undefined ? "passing" : options.verdict(skill);
      const outcome: Outcome = {
        classification: {
          Status: "passing",
          Reason: "",
          RetestRecommended: false,
        },
        status: (options.status?.(skill) ?? "complete") as Outcome["status"],
        err: null,
        diagnostics: null,
        report:
          verdict === null
            ? null
            : {
                config: request,
                lanes: [
                  {
                    Provider: "copilot",
                    RequestedModel: model,
                    N: defaultScenarios.length,
                    Verdict: verdict,
                    Missing: null,
                    Diagnostics: null,
                  } as unknown as Lane,
                ],
                aggregateErr: null,
                warnings: null,
                cards: {},
              },
        failures: null,
        record: null,
        comparison: "",
      };
      fake.outcomes.push(outcome);
      return outcome;
    },
  };
  return fake;
}

function storedBaseline(legacySkills: readonly string[] = []): string {
  const base = join(tempDir(), "base");
  writeStoredBaseline(base, { model });
  for (const skill of legacySkills) {
    for (const scenario of defaultScenarios) {
      const path = card(base, skill, scenario);
      const { grading: _omitted, ...legacy } = JSON.parse(
        readFileSync(path, "utf8"),
      );
      writeFileSync(path, JSON.stringify(legacy));
    }
  }
  return base;
}

interface Compared {
  result: Result;
  error: BaselineError | null;
  /** The run roots the comparison left in its private temporary directory. */
  left: string[];
  rootExisted: boolean;
  /** Whether the intent/happy card was still in the run root afterwards. */
  cardKept: boolean;
}

async function compareIn(
  base: string,
  fake: Fake,
  rebanked: readonly string[] = [],
): Promise<Compared> {
  let got: { result: Result; error: BaselineError | null } | undefined;
  let rootExisted = false;
  let cardKept = false;
  const left = await leftInPrivateTmpdir(
    "agentics-eval-baseline-",
    async () => {
      got = await compare(signal, config(rebanked), base, fake);
      rootExisted = got.result.root !== "" && existsSync(got.result.root);
      cardKept =
        rootExisted && existsSync(card(got.result.root, "intent", "happy"));
    },
  );
  return { ...got!, left, rootExisted, cardKept };
}

async function refused(
  base: string,
  rebanked: readonly string[] = [],
): Promise<{ error: BaselineError; fake: Fake }> {
  const fake = fakeCycle();
  const got = await compareIn(base, fake, rebanked);
  assert.ok(got.error !== null, "expected a preflight error");
  assert.equal(got.error.kind, "preflight");
  assert.deepEqual(got.left, []);
  assert.equal(fake.calls.length, 0);
  assert.equal(got.result.root, "");
  return { error: got.error, fake };
}

function startsWith(actual: string, prefix: string): void {
  assert.ok(
    actual.startsWith(prefix),
    `expected ${JSON.stringify(actual)} to start with ${JSON.stringify(prefix)}`,
  );
}

const card = (root: string, skill: string, scenario: string) =>
  join(root, skill, scenario, "copilot.scorecard.json");

// oracle: TestBaselineCaptureWritesVerdictAndCards
test(
  "capture runs the chain and keeps four verdicts and sixteen cards",
  { timeout },
  async () => {
    const tmp = tempDir();
    const fake = fakeCycle();
    const { result, error } = await capture(
      signal,
      config(),
      // path.join would clean the input; the capture must resolve it itself.
      [tmp, "x", "..", "baseline"].join(sep),
      fake,
    );
    assert.equal(error, null);
    assert.equal(result.root, join(tmp, "baseline"));
    assert.equal(result.captured, true);
    assert.equal(result.failed, false);
    assert.equal(result.cycles.length, 4);
    assert.deepEqual(
      fake.calls.map((call) => call.skill),
      [...chainSkills],
    );
    for (const [index, skill] of chainSkills.entries())
      assert.deepEqual(fake.calls[index], {
        repoRoot: "/repo",
        skill,
        providers: [{ name: "copilot", model }],
        outputDir: join(tmp, "baseline", skill),
        timeout: 900_000_000_000n,
        baseline: "",
        baselineSet: false,
        ref: "",
        outputDefaulted: false,
      });
    for (const [index, skill] of chainSkills.entries()) {
      const verdict = readFileSync(join(result.root, `${skill}.verdict.txt`));
      assert.ok(
        verdict.toString().includes(`copilot/${model}: passing\n`),
        `verdict of ${skill}`,
      );
      assert.deepEqual(
        verdict,
        Buffer.from(await serializeVerdict(result.cycles[index]!)),
      );
      for (const scenario of defaultScenarios)
        assert.ok(statSync(card(result.root, skill, scenario)).size > 0);
    }
  },
);

test(
  "the verdict file is written with mode 0600",
  { timeout, skip: process.platform === "win32" && "POSIX file modes" },
  async () => {
    const tmp = tempDir();
    const { result, error } = await capture(
      signal,
      config(),
      join(tmp, "baseline"),
      fakeCycle(),
    );
    assert.equal(error, null);
    assert.equal(
      statSync(join(result.root, "intent.verdict.txt")).mode & 0o777,
      0o600,
    );
  },
);

// oracle: TestBaselineCaptureReportsCycleFailure
// oracle: TestBaselineTypedMissingEvidenceAndFailedCycle (failed capture cycle)
test(
  "negative: the verdict is written before the status is judged",
  { timeout },
  async () => {
    const tmp = tempDir();
    const fake = fakeCycle({
      status: (skill) => (skill === "decompose" ? "incomplete" : "complete"),
    });
    const { result, error } = await capture(
      signal,
      config(),
      join(tmp, "baseline"),
      fake,
    );
    assert.ok(error instanceof BaselineError);
    assert.equal(error.kind, "capture");
    assert.equal(error.message, "cycle failed: decompose");
    assert.equal(error.preserveRoot, "");
    assert.deepEqual(
      fake.calls.map((call) => call.skill),
      ["intent", "spec", "decompose"],
    );
    assert.equal(result.cycles.length, 3);
    assert.equal(result.captured, false);
    const verdict = join(result.root, "decompose.verdict.txt");
    assert.ok(existsSync(verdict), "verdict file missing for decompose");
    assert.deepEqual(
      readFileSync(verdict),
      Buffer.from(await serializeVerdict(result.cycles[2]!)),
    );
  },
);

test("negative: an empty card is a missing card", { timeout }, async () => {
  const tmp = tempDir();
  const { result, error } = await capture(
    signal,
    config(),
    join(tmp, "baseline"),
    fakeCycle({
      raw: (skill, scenario) =>
        skill === "intent" && scenario === "happy" ? "" : undefined,
    }),
  );
  assert.ok(error !== null);
  assert.equal(error.kind, "capture");
  assert.equal(error.message, "missing card: intent/happy");
  assert.equal(result.captured, false);
  assert.equal(result.cycles.length, 4);
});

test(
  "negative: an empty card of the last skill and scenario is a missing card",
  { timeout },
  async () => {
    const tmp = tempDir();
    const { error } = await capture(
      signal,
      config(),
      join(tmp, "baseline"),
      fakeCycle({
        raw: (skill, scenario) =>
          skill === "execute" && scenario === "adversarial" ? "" : undefined,
      }),
    );
    assert.ok(error !== null);
    assert.equal(error.kind, "capture");
    assert.equal(error.message, "missing card: execute/adversarial");
  },
);

test(
  "negative: a baseline directory that cannot be created is a capture error",
  { timeout },
  async () => {
    const tmp = tempDir();
    writeFileSync(join(tmp, "f"), "a regular file\n");
    const fake = fakeCycle();
    const { result, error } = await capture(
      signal,
      config(),
      join(tmp, "f", "sub"),
      fake,
    );
    assert.ok(error !== null);
    assert.equal(error.kind, "capture");
    assert.equal(
      error.message,
      `create baseline directory: mkdir ${join(tmp, "f")}: ${
        process.platform === "win32"
          ? "The system cannot find the path specified."
          : "not a directory"
      }`,
    );
    assert.equal(fake.calls.length, 0);
    assert.equal(result.root, "");
  },
);

test("negative: a missing verdict is a missing lane", { timeout }, async () => {
  const tmp = tempDir();
  const { result, error } = await capture(
    signal,
    config(),
    join(tmp, "baseline"),
    fakeCycle({ verdict: (skill) => (skill === "execute" ? null : "passing") }),
  );
  assert.ok(error !== null);
  assert.equal(error.kind, "capture");
  assert.equal(error.message, "missing lane: execute");
  assert.equal(statSync(join(result.root, "execute.verdict.txt")).size, 0);
});

test(
  "a cycle that reports no status is not a failed cycle",
  { timeout },
  async () => {
    const tmp = tempDir();
    const { result, error } = await capture(
      signal,
      config(),
      join(tmp, "baseline"),
      fakeCycle({ status: () => "" }),
    );
    assert.equal(error, null);
    assert.equal(result.captured, true);
  },
);

test(
  "a verdict that cannot be written is a capture error",
  { timeout },
  async () => {
    const tmp = tempDir();
    const dir = join(tmp, "baseline");
    const verdict = join(dir, "intent.verdict.txt");
    mkdirSync(verdict, { recursive: true });
    const fake = fakeCycle();
    const { result, error } = await capture(signal, config(), dir, fake);
    assert.ok(error !== null);
    assert.equal(error.kind, "capture");
    startsWith(error.message, `open ${verdict}: `);
    assert.equal(fake.calls.length, 1);
    assert.equal(result.cycles.length, 1);
  },
);

// oracle: TestBaselineComparesLaneVerdicts (unchanged)
test(
  "compare with identical scores finds nothing and keeps the run root",
  { timeout },
  async () => {
    const base = storedBaseline();
    const fake = fakeCycle();
    const got = await compareIn(base, fake);
    assert.equal(got.error, null);
    assert.deepEqual(got.result.findings, []);
    assert.equal(got.result.failed, false);
    assert.equal(got.result.cycles.length, 4);
    assert.equal(got.left.length, 1);
    assert.equal(basename(got.result.root), got.left[0]);
    assert.ok(got.rootExisted);
    assert.equal(fake.calls[0]!.outputDir, join(got.result.root, "intent"));
  },
);

test(
  "preflight refuses a card without grading in the last skill before any cycle",
  { timeout },
  async () => {
    const { error } = await refused(storedBaseline(["execute"]));
    assert.match(
      error.message,
      /baseline preflight: unreadable baseline card: execute\/happy/,
    );
    assert.match(error.message, /grading/);
    assert.match(error.message, /separate-provider-v1/);
  },
);

test(
  "compare accepts rebanked baseline cards with differing grader identity, refuses omitted grading, and applies the current absolute bar",
  { timeout },
  async () => {
    const { error: missingGrading } = await refused(
      storedBaseline(["intent"]),
      ["intent"],
    );
    assert.match(
      missingGrading.message,
      /baseline preflight: unreadable baseline card: intent\/happy.*grading.*separate-provider-v1/,
    );

    const base = storedBaseline();
    for (const scenario of defaultScenarios) {
      const path = card(base, "intent", scenario);
      const stored = JSON.parse(readFileSync(path, "utf8"));
      stored.grading.grader.requested_model = "older-grader";
      writeFileSync(path, JSON.stringify(stored));
    }
    const fake = fakeCycle({
      verdict: (skill) => (skill === "intent" ? "needs-revision" : "passing"),
      score: (skill) => (skill === "intent" ? 3 : 5),
    });
    const got = await compareIn(base, fake, ["intent"]);
    assert.equal(got.error, null);
    assert.equal(fake.calls.length, 4);
    assert.deepEqual(got.result.findings, [
      "absolute bar not met: intent",
      `copilot/${model}: needs-revision`,
    ]);
  },
);

for (const rebanked of [[], ["intent", "execute"]]) {
  test(
    `compare rejects current cards omitting grading across ${rebanked.length ? "rebanked" : "paired"} skills`,
    { timeout },
    async () => {
      const base = storedBaseline();
      const fake = fakeCycle({
        legacy: new Set(["execute"]),
        verdict: (skill) => (skill === "intent" ? "needs-revision" : "passing"),
        score: (skill) => (skill === "intent" ? 3 : 5),
      });
      const got = await compareIn(base, fake, rebanked);
      assert.equal(fake.calls.length, 4);
      assert.equal(got.error, null);
      assert.equal(got.result.failed, true);
      assert.ok(
        got.result.findings.some((finding) =>
          /^unreadable card: execute\/happy: .*grading.*separate-provider-v1/.test(
            finding,
          ),
        ),
      );
      assert.ok(got.cardKept);
    },
  );
}

test(
  "compare rejects baseline cards whose grading was removed after preflight",
  { timeout },
  async () => {
    const base = storedBaseline();
    const fake = fakeCycle();
    const run = fake.runCycle;
    fake.runCycle = async (signal, request) => {
      const outcome = await run(signal, request);
      if (request.skill === "execute") {
        for (const scenario of defaultScenarios) {
          const path = card(base, "execute", scenario);
          const { grading: _omitted, ...legacy } = JSON.parse(
            readFileSync(path, "utf8"),
          );
          writeFileSync(path, JSON.stringify(legacy));
        }
      }
      return outcome;
    };
    const got = await compareIn(base, fake, ["intent", "spec", "decompose"]);
    assert.equal(fake.calls.length, 4);
    assert.equal(got.error, null);
    assert.equal(got.result.failed, true);
    assert.ok(
      got.result.findings.some((finding) =>
        /^unreadable baseline card: execute\/happy: .*grading.*separate-provider-v1/.test(
          finding,
        ),
      ),
    );
    assert.ok(got.cardKept);
  },
);

test(
  "compare preserves the current run when a legacy baseline cannot support a rubric comparison",
  { timeout },
  async () => {
    const base = storedBaseline();
    const fake = fakeCycle({
      raw: (skill, scenario) =>
        skill === "intent"
          ? JSON.stringify({
              grading,
              scenario,
              scores: Object.fromEntries(Criteria.map((name) => [name, 3])),
              rubric_check: {
                version: 1,
                chunk_count: 1,
                chunks: [
                  {
                    unit: "chunk-01",
                    reads: "observed",
                    supported: Criteria,
                    gaps: [],
                  },
                ],
              },
            })
          : undefined,
    });
    const got = await compareIn(base, fake);
    assert.equal(got.error?.kind, "compare-run");
    assert.equal(
      got.error?.message,
      "incompatible rubric evidence contracts for intent/happy",
    );
    assert.equal(got.error?.preserveRoot, got.result.root);
    assert.equal(got.cardKept, true);
    assert.equal(got.result.failed, true);
    assert.deepEqual(got.result.findings, []);
    const absolute = await compareIn(base, fake, ["intent"]);
    assert.equal(absolute.error, null);
    assert.equal(absolute.result.failed, false);
  },
);

test(
  "preflight refuses a stored rubric gap before starting cycles unless the old scores are unused",
  { timeout },
  async () => {
    const base = storedBaseline();
    const path = card(base, "intent", "happy");
    const stored = JSON.parse(readFileSync(path, "utf8"));
    stored.rubric_check = {
      version: 1,
      unit: "scenario",
      reads: "unobserved",
      records: {},
      gaps: Criteria.map((criterion) => ({
        criterion,
        code: "missing_criterion",
      })),
    };
    writeFileSync(path, JSON.stringify(stored));
    const { error } = await refused(base);
    assert.equal(
      error.message,
      "baseline preflight: incomplete rubric evidence for intent/happy",
    );
    const absolute = await compareIn(base, fakeCycle(), ["intent"]);
    assert.equal(absolute.error, null);
    assert.equal(absolute.result.failed, false);
  },
);

// oracle: TestBaselineReportsCriterionRegression
test(
  "compare reports a score that falls below the bar",
  { timeout },
  async () => {
    const base = storedBaseline();
    const got = await compareIn(
      base,
      fakeCycle({
        score: (skill, scenario, criterion) =>
          skill === "intent" &&
          scenario === "happy" &&
          criterion === chainCriterion
            ? 3
            : 5,
      }),
    );
    assert.equal(got.error, null);
    assert.deepEqual(got.result.findings, [
      `regression: intent copilot happy ${chainCriterion} 4.0 -> 3`,
    ]);
    assert.equal(got.result.failed, true);
    assert.equal(got.left.length, 1);
  },
);

// oracle: TestBaselineAppliesTheAbsoluteBarToRebankedSkills (lane not passing, scores never compared)
test(
  "compare holds rebanked skills to the absolute bar instead of old scores",
  { timeout },
  async () => {
    const base = storedBaseline();
    const lowered = new Set(["spec", "decompose"]);
    const got = await compareIn(
      base,
      fakeCycle({
        verdict: (skill) => (lowered.has(skill) ? "needs-revision" : "passing"),
        score: (skill, scenario, criterion) =>
          lowered.has(skill) && scenario === "edge" && criterion === Criteria[1]
            ? 2
            : 5,
      }),
      ["decompose", "spec"],
    );
    assert.equal(got.error, null);
    assert.deepEqual(got.result.findings, [
      "absolute bar not met: spec",
      `copilot/${model}: needs-revision`,
      "absolute bar not met: decompose",
      `copilot/${model}: needs-revision`,
    ]);
    assert.equal(got.result.failed, true);
  },
);

test(
  "negative: a failed compare cycle preserves the root",
  { timeout },
  async () => {
    const base = storedBaseline();
    const fake = fakeCycle({
      status: (skill) => (skill === "spec" ? "incomplete" : "complete"),
    });
    const got = await compareIn(base, fake);
    assert.ok(got.error !== null);
    assert.equal(got.error.kind, "compare-run");
    assert.equal(got.error.message, "cycle failed: spec");
    assert.equal(got.error.preserveRoot, got.result.root);
    assert.equal(got.result.failed, true);
    assert.equal(got.result.cycles.length, 2);
    assert.ok(got.rootExisted);
    assert.equal(got.left.length, 1);
  },
);

test(
  "negative: a missing temporary directory is reported as the directory itself",
  {
    timeout,
    // The native query for the temporary directory creates a missing one.
    skip:
      process.platform === "win32"
        ? "win32 creates a missing temporary directory when it is queried"
        : false,
  },
  async () => {
    const base = storedBaseline();
    const missing = join(tempDir(), "missing");
    const fake = fakeCycle();
    const names = ["TMPDIR", "TEMP", "TMP"] as const;
    const saved = names.map((name) => process.env[name]);
    for (const name of names) process.env[name] = missing;
    let got: { result: Result; error: BaselineError | null };
    try {
      got = await compare(signal, config(), base, fake);
    } finally {
      names.forEach((name, i) => {
        if (saved[i] === undefined) delete process.env[name];
        else process.env[name] = saved[i];
      });
    }
    assert.ok(got.error !== null);
    assert.equal(got.error.kind, "compare-run");
    assert.equal(
      got.error.message,
      `create run directory: stat ${missing}: no such file or directory`,
    );
    assert.equal(got.error.preserveRoot, "");
    assert.equal(got.result.root, "");
    assert.equal(fake.calls.length, 0);
  },
);

// oracle: TestBaselineRejectsRetiredSkillNames
test("negative: retired skill names are refused", { timeout }, async () => {
  for (const retired of ["ideation", "planning"]) {
    const base = storedBaseline();
    mkdirSync(join(base, retired));
    const { error } = await refused(base);
    assert.equal(
      error.message,
      "evals baseline: baseline uses retired skill names; capture a fresh baseline for intent and decompose",
    );
  }
});

test(
  "a regular file with a retired name is not refused",
  { timeout },
  async () => {
    const base = storedBaseline();
    writeFileSync(join(base, "ideation"), "not a directory\n");
    const fake = fakeCycle();
    const got = await compareIn(base, fake);
    assert.equal(got.error, null);
    assert.equal(fake.calls.length, 4);
  },
);

// oracle: TestBaselineTypedMissingEvidenceAndFailedCycle (missing evidence)
test(
  "negative: preflight refuses a missing baseline",
  { timeout },
  async () => {
    const { error } = await refused(join(tempDir(), "missing"));
    startsWith(error.message, "baseline preflight: open root: ");
  },
);

test(
  "negative: preflight reads the verdict of the last skill",
  { timeout },
  async () => {
    const base = storedBaseline();
    unlinkSync(join(base, "execute.verdict.txt"));
    const { error } = await refused(base);
    assert.equal(
      error.message,
      `baseline preflight: unreadable verdict execute: execute.verdict.txt: openat execute.verdict.txt: ${
        process.platform === "win32"
          ? "The system cannot find the file specified."
          : "no such file or directory"
      }`,
    );
  },
);

test(
  "negative: preflight validates the card of the last skill and scenario",
  { timeout },
  async () => {
    const base = storedBaseline();
    writeFileSync(card(base, "execute", "adversarial"), '{"scores":');
    const { error } = await refused(base);
    assert.equal(
      error.message,
      "baseline preflight: unreadable baseline card: execute/adversarial: unexpected end of JSON input",
    );
  },
);

test("negative: preflight refuses a missing verdict", { timeout }, async () => {
  const base = storedBaseline();
  unlinkSync(join(base, "intent.verdict.txt"));
  const { error } = await refused(base);
  startsWith(error.message, "baseline preflight: unreadable verdict intent: ");
});

// oracle: TestBaselineReportsMissingBaselineCard
test("negative: preflight refuses a missing card", { timeout }, async () => {
  const base = storedBaseline();
  unlinkSync(card(base, "intent", "happy"));
  const { error } = await refused(base);
  startsWith(
    error.message,
    "baseline preflight: missing baseline card: intent/happy: ",
  );
});

test(
  "negative: preflight refuses a card that is a directory",
  { timeout },
  async () => {
    const base = storedBaseline();
    const path = card(base, "intent", "happy");
    unlinkSync(path);
    mkdirSync(path);
    const { error } = await refused(base);
    startsWith(
      error.message,
      "baseline preflight: unreadable baseline card: intent/happy: ",
    );
  },
);

test(
  "negative: preflight refuses a card for another model",
  { timeout },
  async () => {
    const base = storedBaseline();
    const path = card(base, "intent", "happy");
    const stored = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ ...stored, requested_model: null }));
    const { error } = await refused(base);
    assert.equal(
      error.message,
      `baseline preflight: unreadable baseline card: intent/happy: requested_model mismatch: got "" want "${model}"`,
    );
  },
);

const verdictWith = (lanes: string) =>
  `bank: intent structurally valid\ncards: 4/4 present\n${lanes}classification: passing\nretest: not-needed\n`;

for (const [name, lanes, expected] of [
  ["no lane", "", "baseline preflight: ineligible lane intent"],
  [
    "two lanes",
    `copilot/${model}: passing\ncopilot/${model}: passing\n`,
    "baseline preflight: ineligible lane intent",
  ],
  [
    "a lane for another model",
    "copilot/other-model: passing\n",
    "baseline preflight: ineligible lane intent",
  ],
  [
    "an incomplete lane",
    `copilot/${model}: incomplete\n`,
    "baseline preflight: incomplete lane intent",
  ],
] as const)
  test(
    `negative: preflight refuses a verdict with ${name}`,
    { timeout },
    async () => {
      const base = storedBaseline();
      writeFileSync(join(base, "intent.verdict.txt"), verdictWith(lanes));
      const { error } = await refused(base);
      assert.equal(error.message, expected);
    },
  );

// oracle: TestBaselinePreflightAcceptsNeedsRevisionLane
test("preflight accepts a needs-revision lane", { timeout }, async () => {
  const base = storedBaseline();
  for (const skill of chainSkills)
    writeFileSync(
      join(base, `${skill}.verdict.txt`),
      verdictWith(`copilot/${model}: needs-revision\n`),
    );
  const fake = fakeCycle();
  const got = await compareIn(base, fake);
  assert.equal(got.error, null);
  assert.equal(fake.calls.length, 4);
});

test(
  "negative: preflight trims a carriage return from a lane",
  { timeout },
  async () => {
    const base = storedBaseline();
    writeFileSync(
      join(base, "intent.verdict.txt"),
      verdictWith(`copilot/${model}: passing\n`).replaceAll("\n", "\r\n"),
    );
    const fake = fakeCycle();
    const got = await compareIn(base, fake);
    assert.equal(got.error?.message, undefined);
    assert.equal(fake.calls.length, 4);
  },
);

// oracle: TestBaselinePreflightStopsEveryInvalidCampaign
test(
  "negative: preflight stops every invalid campaign before any cycle",
  { timeout },
  async () => {
    const intentCard = (base: string) => card(base, "intent", "happy");
    const intentVerdict = (base: string) => join(base, "intent.verdict.txt");
    const kinds: [string, (base: string) => string][] = [
      ["missing-root", () => join(tempDir(), "missing")],
      [
        "missing-card",
        (base) => {
          unlinkSync(intentCard(base));
          return base;
        },
      ],
      [
        "bad-card",
        (base) => {
          writeFileSync(intentCard(base), '{"scores":');
          return base;
        },
      ],
      [
        "null-score",
        (base) => {
          writeFileSync(
            intentCard(base),
            '{"scores":{"routing_accuracy":null}}',
          );
          return base;
        },
      ],
      [
        "missing-verdict",
        (base) => {
          unlinkSync(intentVerdict(base));
          return base;
        },
      ],
      [
        "wrong-lane",
        (base) => {
          writeFileSync(intentVerdict(base), "codex/other: passing\n");
          return base;
        },
      ],
      [
        "directory-card",
        (base) => {
          unlinkSync(intentCard(base));
          mkdirSync(intentCard(base));
          return base;
        },
      ],
      [
        "rebanked-bad-card",
        (base) => {
          writeFileSync(card(base, "spec", "happy"), '{"scores":');
          return base;
        },
      ],
      [
        "duplicate-lane",
        (base) => {
          const verdict = verdictWith(`copilot/${model}: passing\n`);
          writeFileSync(intentVerdict(base), verdict + verdict);
          return base;
        },
      ],
      [
        "incomplete-lane",
        (base) => {
          writeFileSync(
            intentVerdict(base),
            verdictWith(`copilot/${model}: incomplete\n`),
          );
          return base;
        },
      ],
    ];
    for (const [kind, spoil] of kinds) {
      const { error } = await refused(spoil(storedBaseline()), [
        "decompose",
        "spec",
      ]);
      startsWith(error.message, "baseline preflight");
      if (kind === "null-score")
        startsWith(
          error.message,
          "baseline preflight: unreadable baseline card: intent/happy: ",
        );
      if (kind === "rebanked-bad-card")
        startsWith(
          error.message,
          "baseline preflight: unreadable baseline card: spec/happy: ",
        );
    }
  },
);

// oracle: TestBaselinePreflightValidatesEveryCard
test(
  "negative: preflight validates every card of every skill",
  { timeout },
  async () => {
    const base = storedBaseline();
    for (const skill of chainSkills)
      for (const scenario of defaultScenarios) {
        const path = card(base, skill, scenario);
        const good = readFileSync(path);
        writeFileSync(path, '{"scores":');
        const { error } = await refused(base);
        assert.equal(
          error.message,
          `baseline preflight: unreadable baseline card: ${skill}/${scenario}: unexpected end of JSON input`,
        );
        writeFileSync(path, good);
      }
  },
);

// oracle: TestBaselinePreflightRejectsInvalidCardFields
test(
  "negative: preflight refuses a card whose field or score is invalid",
  { timeout },
  async () => {
    const base = storedBaseline();
    const path = card(base, "intent", "happy");
    const bodies: string[] = [];
    for (const field of ["provider", "requested_model", "asset", "scenario"])
      for (const value of ['"wrong"', '""', "null"])
        bodies.push(`{"scores":{"historical":4.5},"${field}":${value}}`);
    for (const value of ["-0.5", "5.5", "1e999", '"NaN"', '"+Inf"', "true"])
      bodies.push(`{"scores":{"historical":${value}}}`);
    for (const body of bodies) {
      writeFileSync(path, body);
      const { error } = await refused(base);
      startsWith(
        error.message,
        "baseline preflight: unreadable baseline card: intent/happy: ",
      );
    }
  },
);

// oracle: TestBaselinePreflightPreservesHistoricalScores
test(
  "preflight accepts a historical card with retired, fractional, string and zero scores",
  { timeout },
  async () => {
    const base = storedBaseline();
    writeFileSync(
      card(base, "intent", "happy"),
      `{"grading":${JSON.stringify(grading)},"scores":{"routing_accuracy":5,"retired_criterion":4.5,"string_number":"4.5","zero":0}}`,
    );
    const fake = fakeCycle();
    const got = await compareIn(base, fake);
    assert.equal(got.error, null);
    assert.equal(fake.calls.length, 4);
  },
);

// oracle: TestBaselineCaptureReportsMissingCard
test("negative: an absent card is a missing card", { timeout }, async () => {
  const tmp = tempDir();
  const fake = fakeCycle();
  const run = fake.runCycle;
  fake.runCycle = async (signal, request) => {
    const outcome = await run(signal, request);
    if (request.skill === "intent")
      unlinkSync(
        join(request.outputDir, "adversarial", "copilot.scorecard.json"),
      );
    return outcome;
  };
  const { result, error } = await capture(
    signal,
    config(),
    join(tmp, "baseline"),
    fake,
  );
  assert.ok(error !== null);
  assert.equal(error.kind, "capture");
  assert.equal(error.message, "missing card: intent/adversarial");
  assert.equal(result.captured, false);
  assert.equal(result.cycles.length, 4);
});

// oracle: TestBaselineTypedCaptureAndCompareNeedNoCommandWriters
test(
  "a captured baseline compares clean against an identical run",
  { timeout },
  async () => {
    const dir = join(tempDir(), "baseline");
    const rebanked = ["spec", "decompose"];
    const captured = await capture(signal, config(rebanked), dir, fakeCycle());
    assert.equal(captured.error, null);
    assert.equal(captured.result.captured, true);
    assert.equal(captured.result.cycles.length, 4);
    const fake = fakeCycle();
    const got = await compareIn(captured.result.root, fake, rebanked);
    assert.equal(got.error, null);
    assert.equal(got.result.failed, false);
    assert.deepEqual(got.result.findings, []);
    assert.notEqual(got.result.root, "");
    assert.equal(got.result.cycles.length, 4);
    assert.equal(fake.calls.length, 4);
  },
);

// oracle: TestBaselineReportsUnreadableCard (current card truncated or with a null score)
test(
  "negative: an unreadable current card is a finding and keeps the run",
  { timeout },
  async () => {
    const good = JSON.stringify({
      provider: "copilot",
      requested_model: model,
      asset: skillTarget("intent").asset,
      scenario: "happy",
      grading,
      scores: Object.fromEntries(Criteria.map((criterion) => [criterion, 5])),
    });
    const nulled = JSON.parse(good);
    nulled.scores[chainCriterion] = null;
    for (const broken of [
      good.slice(0, good.length / 2),
      JSON.stringify(nulled),
    ]) {
      const got = await compareIn(
        storedBaseline(),
        fakeCycle({
          raw: (skill, scenario) =>
            skill === "intent" && scenario === "happy" ? broken : undefined,
        }),
      );
      assert.equal(got.error, null);
      assert.equal(got.result.failed, true);
      assert.equal(got.result.findings.length, 1);
      startsWith(got.result.findings[0]!, "unreadable card: intent/happy: ");
      assert.ok(got.rootExisted);
      assert.ok(got.cardKept);
    }
  },
);

// oracle: TestBaselineComparePreservesFailedRunDirectory
test(
  "negative: a compare that fails on findings keeps the run root and its cards",
  { timeout },
  async () => {
    const got = await compareIn(
      storedBaseline(),
      fakeCycle({ verdict: () => "needs-revision" }),
    );
    assert.equal(got.error, null);
    assert.equal(got.result.failed, true);
    assert.equal(got.left.length, 1);
    assert.equal(basename(got.result.root), got.left[0]);
    assert.ok(got.rootExisted);
    assert.ok(got.cardKept);
  },
);

test("capture forwards a distinct graderModel to each baseline cycle provider", async () => {
  const dir = join(tempDir(), "cap-grader");
  const fake = fakeCycle();
  const { result, error } = await capture(
    new AbortController().signal,
    {
      repoRoot: "/repo",
      model: "gpt-5.4-mini",
      graderModel: "gpt-5.4",
      rebanked: new Set(),
    },
    dir,
    { runCycle: fake.runCycle },
  );
  assert.equal(error, null);
  assert.equal(result.captured, true);
  assert.equal(fake.calls.length, 4);
  for (const call of fake.calls) {
    assert.deepEqual(call.providers, [
      { name: "copilot", model: "gpt-5.4-mini", graderModel: "gpt-5.4" },
    ]);
  }
});

test(
  "negative: compare preflight refuses historical baseline graded by a different model except for rebanked skills",
  { timeout },
  async () => {
    const base = storedBaseline();
    const fake = fakeCycle();
    // Stored baseline was graded by `model`, but compare requests a different graderModel.
    const refused = await compare(
      signal,
      {
        repoRoot: "/repo",
        model,
        graderModel: "gpt-6.1-terra",
        rebanked: new Set(),
      },
      base,
      { runCycle: fake.runCycle },
    );
    assert.equal(fake.calls.length, 0);
    assert.ok(refused.error);
    assert.equal(refused.error.kind, "preflight");
    assert.match(
      refused.error.message,
      /incompatible grader models: "gpt-6-luna" and "gpt-6\.1-terra" for intent\/happy/,
    );

    // When all skills are rebanked, historical scores are unused so preflight allows the run.
    const rebankedAll = await compare(
      signal,
      {
        repoRoot: "/repo",
        model,
        graderModel: "gpt-6.1-terra",
        rebanked: new Set(["intent", "spec", "decompose", "execute"]),
      },
      base,
      { runCycle: fake.runCycle },
    );
    assert.equal(rebankedAll.error, null);
    assert.equal(fake.calls.length, 4);
  },
);

test("capture forwards subject effort and distinct graderEffort to each baseline cycle provider", async () => {
  const dir = join(tempDir(), "cap-effort");
  const fake = fakeCycle();
  const { result, error } = await capture(
    new AbortController().signal,
    {
      repoRoot: "/repo",
      model: "gpt-5.4-mini",
      effort: "medium",
      graderEffort: "high",
      rebanked: new Set(),
    },
    dir,
    { runCycle: fake.runCycle },
  );
  assert.equal(error, null);
  assert.equal(result.captured, true);
  assert.equal(fake.calls.length, 4);
  for (const call of fake.calls) {
    assert.deepEqual(call.providers, [
      {
        name: "copilot",
        model: "gpt-5.4-mini",
        effort: "medium",
        graderEffort: "high",
      },
    ]);
  }
});

test(
  "negative: compare preflight refuses cross-effort baselines (legacy unspecified vs explicit, mismatched subject, mismatched grader) except for rebanked skills",
  { timeout },
  async () => {
    const legacyBase = storedBaseline();
    const fake = fakeCycle();

    // Legacy unspecified baseline vs explicit high effort candidate.
    const legacyRefused = await compare(
      signal,
      {
        repoRoot: "/repo",
        model,
        effort: "high",
        rebanked: new Set(),
      },
      legacyBase,
      { runCycle: fake.runCycle },
    );
    assert.equal(fake.calls.length, 0);
    assert.ok(legacyRefused.error);
    assert.equal(legacyRefused.error.kind, "preflight");
    assert.equal(
      legacyRefused.error.message,
      "baseline preflight: incompatible effort for intent/happy: copilot subject effort differs (baseline unspecified/default, candidate high); copilot grader effort differs (baseline unspecified/default, candidate high)",
    );

    // Build a stored baseline captured at subject=medium, grader=low.
    const effortBase = storedBaseline();
    for (const skill of chainSkills) {
      for (const scenario of defaultScenarios) {
        writeFileSync(
          join(effortBase, skill, scenario, "copilot.scorecard.json"),
          JSON.stringify({
            provider: "copilot",
            requested_model: model,
            asset: skillTarget(skill).asset,
            scenario,
            scores: Object.fromEntries(Criteria.map((c) => [c, 5])),
            grading: {
              method: "separate-provider-v1",
              subject: {
                provider: "copilot",
                requested_model: model,
                effort: "medium",
              },
              grader: {
                provider: "copilot",
                requested_model: model,
                effort: "low",
              },
            },
          }),
        );
      }
    }

    // Mismatched grader effort (low vs high).
    const graderRefused = await compare(
      signal,
      {
        repoRoot: "/repo",
        model,
        effort: "medium",
        graderEffort: "high",
        rebanked: new Set(),
      },
      effortBase,
      { runCycle: fake.runCycle },
    );
    assert.equal(fake.calls.length, 0);
    assert.ok(graderRefused.error);
    assert.equal(graderRefused.error.kind, "preflight");
    assert.equal(
      graderRefused.error.message,
      "baseline preflight: incompatible effort for intent/happy: copilot grader effort differs (baseline low, candidate high)",
    );

    // Mismatched subject effort (medium vs high).
    const subjectRefused = await compare(
      signal,
      {
        repoRoot: "/repo",
        model,
        effort: "high",
        graderEffort: "low",
        rebanked: new Set(),
      },
      effortBase,
      { runCycle: fake.runCycle },
    );
    assert.equal(fake.calls.length, 0);
    assert.ok(subjectRefused.error);
    assert.equal(subjectRefused.error.kind, "preflight");
    assert.equal(
      subjectRefused.error.message,
      "baseline preflight: incompatible effort for intent/happy: copilot subject effort differs (baseline medium, candidate high)",
    );

    // Explicit baseline vs default/unspecified candidate.
    const defaultRefused = await compare(
      signal,
      { repoRoot: "/repo", model, rebanked: new Set() },
      effortBase,
      { runCycle: fake.runCycle },
    );
    assert.equal(fake.calls.length, 0);
    assert.ok(defaultRefused.error);
    assert.equal(defaultRefused.error.kind, "preflight");
    assert.equal(
      defaultRefused.error.message,
      "baseline preflight: incompatible effort for intent/happy: copilot subject effort differs (baseline medium, candidate unspecified/default); copilot grader effort differs (baseline low, candidate unspecified/default)",
    );

    // Matching explicit effort runs and compares cleanly.
    const matchingFake = fakeCycle({
      raw: (skill, scenario) =>
        JSON.stringify({
          provider: "copilot",
          requested_model: model,
          asset: skillTarget(skill).asset,
          scenario,
          scores: Object.fromEntries(Criteria.map((c) => [c, 5])),
          grading: {
            method: "separate-provider-v1",
            subject: {
              provider: "copilot",
              requested_model: model,
              effort: "medium",
            },
            grader: {
              provider: "copilot",
              requested_model: model,
              effort: "low",
            },
          },
        }),
    });
    const matched = await compare(
      signal,
      {
        repoRoot: "/repo",
        model,
        effort: "medium",
        graderEffort: "low",
        rebanked: new Set(),
      },
      effortBase,
      { runCycle: matchingFake.runCycle },
    );
    assert.equal(matched.error, null);
    assert.equal(matched.result.failed, false);
    assert.equal(matchingFake.calls.length, 4);

    // When all skills are rebanked, historical scores are unused so preflight allows the run.
    const rebankedAll = await compare(
      signal,
      {
        repoRoot: "/repo",
        model,
        effort: "high",
        rebanked: new Set(["intent", "spec", "decompose", "execute"]),
      },
      legacyBase,
      { runCycle: fake.runCycle },
    );
    assert.equal(rebankedAll.error, null);
    assert.equal(fake.calls.length, 4);
  },
);

test(
  "negative: compare returns compare-run error when current cycle emits mismatched effort cards",
  { timeout },
  async () => {
    const base = storedBaseline();
    const mismatchedRun = fakeCycle({
      raw: (skill, scenario) =>
        JSON.stringify({
          provider: "copilot",
          requested_model: model,
          asset: skillTarget(skill).asset,
          scenario,
          scores: Object.fromEntries(Criteria.map((c) => [c, 5])),
          grading: {
            method: "separate-provider-v1",
            subject: { provider: "copilot", requested_model: model },
            grader: {
              provider: "copilot",
              requested_model: model,
              effort: "high",
            },
          },
        }),
    });
    const got = await compare(signal, config(), base, {
      runCycle: mismatchedRun.runCycle,
    });
    assert.ok(got.error);
    assert.equal(got.error.kind, "compare-run");
    assert.equal(got.result.failed, true);
    assert.equal(got.error.preserveRoot, got.result.root);
    assert.equal(
      got.error.message,
      "incompatible effort for intent/happy: copilot grader effort differs (baseline unspecified/default, candidate high)",
    );
  },
);
