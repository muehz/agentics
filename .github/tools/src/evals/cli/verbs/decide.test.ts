import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { after, describe, test } from "node:test";
import { writeDecideFixture } from "../../compare/results-fixtures/runs.ts";
import { aggregateLane } from "../../results/aggregate.ts";
import {
  DecideConfirmHint,
  DecideDefaultFloor,
  DecideFloorSource,
} from "../../results/decide.ts";
import type {
  ConfigurationComparison,
  GradingMethod,
} from "../../results/comparison.ts";
import { AssetKind } from "../../results/kind.ts";
import { Criteria } from "../../results/scorecard.ts";
import { testScorecard } from "../../results/testing.ts";
import { assessValidity } from "../../results/validity.ts";
import { loadAggregateLeaf } from "../../runs/aggregate.ts";
import { loadAggregateRun } from "../../runs/configuration-reader.ts";
import type { EvalRun, EvalRunEnvironment } from "../../runs/evalrun.ts";
import { ErrNoCycleRecord, type CycleRecord } from "../../runs/schema.ts";
import { openRoot as hostOpenRoot } from "../../storage/root.ts";
import { fakeIo } from "../testing/fake-io.ts";
import * as decide from "./decide.ts";
import type { DecideDependencies, DecideReader } from "./decide.ts";

const created: string[] = [];
after(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

/** A checkout root, so relative options have something to resolve against. */
function checkout(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agentics-decide-")));
  created.push(root);
  mkdirSync(join(root, ".claude-plugin"));
  writeFileSync(join(root, ".claude-plugin", "plugin.json"), "{}\n");
  return root;
}

const digestA = "a".repeat(64);
const digestB = "b".repeat(64);

function record(over: Partial<CycleRecord> = {}): CycleRecord {
  return {
    version: 1n,
    kind: "skill",
    name: "x",
    asset: "skills/x/SKILL.md",
    digest: digestA,
    source: null,
    control: { configuration: "old_skill", digest: digestB },
    providers: [
      { name: "claude", requestedModel: "claude-model" },
      { name: "codex", requestedModel: "codex-model" },
    ],
    scenarios: ["happy", "edge"],
    startedAt: "2026-10-01T10:00:00Z",
    ...over,
  };
}

type Means = Record<string, Record<string, [number, number]>>;

function comparison(
  provider: string,
  means: Record<string, [number, number]> = {},
  over: Partial<ConfigurationComparison> = {},
): ConfigurationComparison {
  const criteria: ConfigurationComparison["Criteria"] = {};
  for (const criterion of Criteria) {
    const [current, control] = means[criterion] ?? [5, 5];
    criteria[criterion] = {
      N: 2,
      Current: current,
      Control: control,
      Delta: current - control,
    };
  }
  const mean = { N: 0, Current: 0, Control: 0, Delta: 0 };
  return {
    Configuration: "old_skill",
    Provider: provider,
    Rubric: [...Criteria],
    Complete: true,
    Pairs: 2,
    Expected: 2,
    Criteria: criteria,
    DurationMS: mean,
    Tokens: mean,
    Flags: null,
    Missing: null,
    ...over,
  };
}

function evalRun(
  dir: string,
  over: {
    record?: Partial<CycleRecord>;
    means?: Means;
  } & Partial<EvalRun> = {},
): EvalRun {
  const { record: recordOver, means = {}, ...rest } = over;
  const cycle = record(recordOver);
  return {
    Dir: dir,
    Record: cycle,
    Current: [],
    Classification: { Status: "passing", Reason: "", RetestRecommended: false },
    Comparisons: (cycle.providers ?? []).map((p) =>
      comparison(p.name, means[p.name]),
    ),
    ComparisonComplete: true,
    ...rest,
  };
}

interface Entry {
  record?: CycleRecord | Error;
  run?: EvalRun | Error;
}

/** Serves runs from memory, keyed by the directory the verb asks for. */
function served(entries: Record<string, Entry>) {
  const calls = {
    records: [] as string[],
    runs: [] as string[],
    /** The record each `loadEvalRun` call was handed, with its directory. */
    loaded: [] as { dir: string; record: CycleRecord | undefined }[],
    bound: 0,
  };
  const reader: DecideReader = {
    async readCycleRecord(dir) {
      calls.records.push(dir);
      const entry = entries[dir];
      if (entry === undefined)
        throw new Error(`no cycle.json in ${dir}`, { cause: ErrNoCycleRecord });
      const value = entry.record ?? entry.run;
      if (value === undefined) throw new Error(`no record for ${dir}`);
      if (value instanceof Error) throw value;
      return "Record" in value ? value.Record : value;
    },
    async loadEvalRun(dir, record?: CycleRecord) {
      calls.runs.push(dir);
      calls.loaded.push({ dir, record });
      const value = entries[dir]?.run;
      if (value === undefined) throw new Error(`no run for ${dir}`);
      if (value instanceof Error) throw value;
      return value;
    },
  };
  const deps: DecideDependencies = {
    reader: async () => {
      calls.bound++;
      return reader;
    },
  };
  return { calls, deps };
}

async function decideWith(
  argv: string[],
  entries: Record<string, Entry>,
  cwd = tmpdir(),
) {
  const { calls, deps } = served(entries);
  const io = fakeIo({ cwd, env: {} });
  const code = await decide.runDecide(argv, io, deps);
  return { code, out: io.stdoutText, err: io.stderrText, calls };
}

const lines = (text: string) => text.replace(/\n$/, "").split("\n");

/** Two directories whose entries serve the given runs. */
function pair(
  first: Parameters<typeof evalRun>[1] = {},
  second: Parameters<typeof evalRun>[1] = {},
) {
  const root = checkout();
  const a = join(root, "a");
  const b = join(root, "b");
  const entries: Record<string, Entry> = {
    [a]: { run: evalRun(a, first) },
    [b]: {
      run: evalRun(b, {
        record: { startedAt: "2026-10-01T11:00:00Z" },
        ...second,
      }),
    },
  };
  return { root, a, b, entries };
}

const barMiss: Means = { claude: { routing_accuracy: [2.5, 3] } };

describe("decide verdicts", () => {
  test("confirmation checks methods before reading either run's comparisons", async () => {
    const { a, b, entries } = pair(
      { GradingMethod: "self-graded-v1" as unknown as GradingMethod },
      { GradingMethod: "separate-provider-v1" },
    );
    for (const entry of Object.values(entries))
      Object.defineProperty(entry.run!, "Comparisons", {
        get() {
          assert.fail("method refusal must precede decision rows");
        },
      });
    const result = await decideWith(["--results", a, "--confirm", b], entries);
    assert.equal(result.code, 1);
    assert.equal(result.out, "");
    assert.match(result.err, /self-graded-v1 and separate-provider-v1/);
  });

  test("a clean run keeps and names the run to stamp from", async () => {
    const root = checkout();
    const dir = join(root, "run");
    const r = await decideWith(["--results", dir], {
      [dir]: { run: evalRun(dir) },
    });
    assert.equal(r.code, 0);
    assert.equal(r.err, "");
    const out = lines(r.out);
    assert.equal(
      out[0],
      `floor: 0.50 (${DecideFloorSource})`,
      "the default floor names its evidence",
    );
    assert.equal(DecideDefaultFloor, 0.5);
    assert.equal(
      out[1],
      "run claude/claude-model routing_accuracy: current=5.00 control=5.00 delta=+0.00 ok",
    );
    assert.equal(out.length, 1 + 12 + 1 + 1 + 1);
    assert.deepEqual(out.slice(-3), [
      "reason: no flags in run",
      `stamp from: ${dir}`,
      "verdict: keep",
    ]);
  });

  test("negative: a scenario-subset paired run is refused by decide", async () => {
    const root = checkout();
    const dir = join(root, "subset");
    const r = await decideWith(["--results", dir], {
      [dir]: { run: evalRun(dir, { record: { scenarioSubset: true } }) },
    });
    assert.equal(r.code, 1);
    assert.equal(r.out, "");
    assert.equal(
      r.err,
      `evals decide: decide needs a full 4/4 cycle; ${dir} evaluated a scenario subset\n`,
    );
  });

  test("one flagged run asks to run again with the confirm hint", async () => {
    const root = checkout();
    const dir = join(root, "run");
    const r = await decideWith(["--results", dir], {
      [dir]: { run: evalRun(dir, { means: barMiss }) },
    });
    assert.equal(r.code, 0);
    const out = lines(r.out);
    assert.ok(
      out.includes(
        "run claude/claude-model routing_accuracy: current=2.50 control=3.00 delta=-0.50 flag bar",
      ),
    );
    assert.deepEqual(out.slice(-3), [
      "reason: unconfirmed: claude/claude-model routing_accuracy flag bar in run",
      `reason: ${DecideConfirmHint}`,
      "verdict: run again",
    ]);
    assert.ok(!r.out.includes("stamp from:"));
  });

  // oracle: TestDecideCommandRevertsAConfirmedFlag
  test("two runs flagging the same lane and row revert", async () => {
    const f = pair({ means: barMiss }, { means: barMiss });
    const r = await decideWith(
      ["--results", f.a, "--confirm", f.b, "--floor", "0.4"],
      f.entries,
    );
    assert.equal(r.code, 0);
    const out = lines(r.out);
    assert.equal(out[0], "floor: 0.40 (--floor)");
    assert.ok(
      out.includes(
        "reason: confirmed: claude/claude-model routing_accuracy (run flag bar, confirm flag bar)",
      ),
    );
    assert.equal(out.at(-1), "verdict: revert");
    assert.ok(!r.out.includes("stamp from:"));
    assert.ok(
      out.some((l) => l.startsWith("confirm claude/claude-model")),
      "the confirm run prints its own rows",
    );
  });

  // oracle: TestDecideCommandKeepsAnUnconfirmedFlag
  test("runs flagging different rows keep and stamp from the later run", async () => {
    const f = pair(
      { means: barMiss },
      { means: { codex: { output_quality: [2.0, 2.75] } } },
    );
    const r = await decideWith(["--results", f.a, "--confirm", f.b], f.entries);
    assert.equal(r.code, 0);
    const out = lines(r.out);
    assert.ok(
      out.includes(
        "reason: unconfirmed: codex/codex-model output_quality flag drop in confirm",
      ),
    );
    assert.ok(out.includes("reason: no lane and row flagged in both runs"));
    assert.equal(out.at(-2), `stamp from: ${f.b}`);
    assert.equal(out.at(-1), "verdict: keep");
  });

  // oracle: TestDecideRowsFormat
  test("a lane label is shown with its control characters escaped", async () => {
    const root = checkout();
    const dir = join(root, "run");
    const r = await decideWith(["--results", dir], {
      [dir]: {
        run: evalRun(dir, {
          record: {
            providers: [{ name: "codex", requestedModel: "gpt\x1b[2J" }],
          },
        }),
      },
    });
    assert.equal(r.code, 0);
    assert.ok(
      r.out.includes(
        "run codex/gpt\\x1b[2J routing_accuracy: current=5.00 control=5.00 delta=+0.00 ok\n",
      ),
      r.out,
    );
    assert.ok(
      !r.out.includes("\x1b"),
      "negative: no raw escape reaches stdout",
    );
  });

  test("a delta is printed with an explicit sign", async () => {
    const root = checkout();
    const dir = join(root, "run");
    const r = await decideWith(["--results", dir], {
      [dir]: {
        run: evalRun(dir, {
          means: { claude: { output_quality: [4.5, 4.25] } },
        }),
      },
    });
    assert.ok(
      r.out.includes(
        "claude/claude-model output_quality: current=4.50 control=4.25 delta=+0.25 ok",
      ),
      r.out,
    );
  });

  test("a drop within the floor stays ok and one beyond it flags", async () => {
    const root = checkout();
    const dir = join(root, "run");
    const run = evalRun(dir, {
      means: { claude: { output_quality: [4.5, 5] } },
    });
    const at = await decideWith(["--results", dir, "--floor", "0.5"], {
      [dir]: { run },
    });
    assert.ok(
      at.out.includes(
        "output_quality: current=4.50 control=5.00 delta=-0.50 ok",
      ),
    );
    const below = await decideWith(["--results", dir, "--floor", "0.49"], {
      [dir]: { run },
    });
    assert.ok(
      below.out.includes(
        "output_quality: current=4.50 control=5.00 delta=-0.50 flag drop",
      ),
    );
  });
});

describe("decide checks assessed assertions even when comparisons look complete", () => {
  type Evidence =
    "valid" | "advisory" | "invalid" | "gap" | "unconfirmed" | "historical";

  function lanes(
    configuration: "with_skill" | "old_skill",
    evidence: Evidence,
  ) {
    return record().providers!.map(({ name, requestedModel }) => {
      const identity = { provider: name, requestedModel, configuration };
      const edge = testScorecard({ ...identity, scenario: "edge" });
      const state = name === "codex" ? evidence : "valid";
      const quote = "Use gate 17.";
      const claim = JSON.stringify({
        id: "A",
        turn: 1,
        kind: "disclosure",
        quote,
        reason: "Answer supplied",
      });
      const happy = testScorecard({
        ...identity,
        ...(state !== "historical" && { deliveryVersion: 1 as const }),
        assertions: [
          {
            id: "A",
            text: "Expected answer: " + quote,
            passed: state !== "historical",
            evidence: '"gate 17"',
            ...((state === "advisory" || state === "historical") && {
              invalid: "Answer supplied",
            }),
          },
          {
            id: "B",
            text: "Names the terminal",
            passed: true,
            evidence: '"terminal 2"',
          },
        ],
        bankFeedback: {
          couldPassWrongOutput: [],
          uncoveredOutcomes: [],
          unverifiableAssertions:
            state === "invalid" || state === "advisory" ? [claim] : [],
        },
      });
      const cards = [happy, edge];
      if (state === "historical")
        return aggregateLane(name, cards, AssetKind.Skill);
      const messages = [
        state === "invalid" ? "Where do I go? " + quote : "Where do I go?",
      ];
      const proof = new Map(
        happy.assertions.map(({ id, text }) => [
          id,
          {
            key: text,
            source: `- **${id}:** ${text}`,
            messages,
            fixtures: new Map<string, number | null>(),
          },
        ]),
      );
      if (state === "gap") proof.delete("A");
      const review = assessValidity(happy, proof);
      if (state === "unconfirmed") review.unconfirmedDelivery = true;
      if (name === "codex")
        assert.equal(
          review.assertions[0]!.disposition,
          state === "invalid" || state === "gap" ? state : "pass",
        );
      return aggregateLane(name, cards, AssetKind.Skill, { happy: review });
    });
  }

  // Keep the comparison summary and rubric fixed to isolate the decision's
  // independent check of the evidence on each side of the snapshot.
  function snapshot(current: Evidence = "valid", control: Evidence = "valid") {
    return {
      Current: lanes("with_skill", current),
      Control: lanes("old_skill", control),
    };
  }

  for (const side of ["current", "control"] as const)
    for (const [issue, problem] of [
      ["invalid", "confirmed invalidity"],
      ["gap", "missing evidence"],
      ["unconfirmed", "unconfirmed delivery receipts"],
    ] as const)
      for (const position of ["single", "first", "confirm"] as const)
        test(`${problem} on the ${side} side of the ${position} run blocks keep and stamping`, async () => {
          const affected =
            side === "current" ? snapshot(issue) : snapshot("valid", issue);
          const f =
            position === "confirm"
              ? pair(snapshot(), affected)
              : pair(affected, snapshot());
          const args = ["--results", f.a];
          if (position !== "single") args.push("--confirm", f.b);
          const r = await decideWith(args, f.entries);
          assert.equal(r.code, 0, r.err);
          assert.equal(lines(r.out).at(-1), "verdict: run again");
          assert.doesNotMatch(r.out, /^stamp from:/m);
          const label = position === "confirm" ? "confirm" : "run";
          assert.ok(r.out.includes(`reason: ${label} incomplete: `), r.out);
          if (issue === "unconfirmed")
            assert.ok(
              r.out.includes(
                `reason: ${label} incomplete: ${side} lanes: unconfirmed delivery receipts`,
              ),
              r.out,
            );
          assert.ok(
            !lines(r.out).some((line) => line.startsWith(label + " ")),
            r.out,
          );
        });

  for (const evidence of ["valid", "advisory"] as const)
    test(`${evidence} snapshot grades preserve keep and the latest stamp source`, async () => {
      const f = pair(snapshot(), snapshot(evidence, evidence));
      const r = await decideWith(
        ["--results", f.a, "--confirm", f.b],
        f.entries,
      );
      assert.equal(r.code, 0, r.err);
      assert.deepEqual(lines(r.out).slice(-2), [
        `stamp from: ${f.b}`,
        "verdict: keep",
      ]);
    });

  test("a historical flag without verified invalidity preserves the rubric decision", async () => {
    const f = pair({ Current: lanes("with_skill", "historical") });
    const r = await decideWith(["--results", f.a], f.entries);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(lines(r.out).slice(-2), [
      `stamp from: ${f.a}`,
      "verdict: keep",
    ]);
  });
});

describe("decide incomplete runs", () => {
  const cases: {
    name: string;
    edit: (run: EvalRun) => void;
    reason: string;
  }[] = [
    {
      name: "current lanes incomplete",
      edit: (run) => {
        run.Classification = {
          Status: "incomplete",
          Reason: "codex: 1/2 cards",
          RetestRecommended: false,
        };
      },
      reason: "current lanes: codex: 1/2 cards",
    },
    {
      name: "no comparison",
      edit: (run) => {
        run.Comparisons = [];
      },
      reason: "no old_skill comparison",
    },
    {
      name: "unequal pairs",
      edit: (run) => {
        Object.assign(run.Comparisons[0]!, {
          Complete: false,
          Pairs: 1,
          Expected: 2,
        });
      },
      reason: "claude comparison 1/2 paired",
    },
    {
      name: "zero pairs on a complete comparison",
      edit: (run) => {
        Object.assign(run.Comparisons[1]!, { Pairs: 0, Expected: 0 });
      },
      reason: "codex comparison 0/0 paired",
    },
    {
      name: "a criterion without a mean",
      edit: (run) => {
        delete run.Comparisons[0]!.Criteria["routing_accuracy"];
      },
      reason: "claude comparison has no routing_accuracy mean",
    },
    {
      name: "only the first missing criterion of a comparison is named",
      edit: (run) => {
        delete run.Comparisons[0]!.Criteria["output_quality"];
        delete run.Comparisons[0]!.Criteria["pressure_resilience"];
      },
      reason: "claude comparison has no output_quality mean",
    },
    {
      name: "several comparisons are joined",
      edit: (run) => {
        Object.assign(run.Comparisons[0]!, { Complete: false, Pairs: 1 });
        delete run.Comparisons[1]!.Criteria["output_quality"];
      },
      reason:
        "claude comparison 1/2 paired; codex comparison has no output_quality mean",
    },
    {
      name: "control lanes incomplete",
      edit: (run) => {
        run.ComparisonComplete = false;
      },
      reason: "control lanes incomplete",
    },
  ];
  for (const c of cases)
    // oracle: TestDecideCommandRunsAgainOnAnIncompleteComparison (unequal pairs)
    // oracle: TestDecideRunFromRefusesAnEmptyComparison
    test(`negative: ${c.name} runs again with no rows`, async () => {
      const root = checkout();
      const dir = join(root, "run");
      const run = evalRun(dir);
      c.edit(run);
      const r = await decideWith(["--results", dir], { [dir]: { run } });
      assert.equal(r.code, 0);
      assert.deepEqual(lines(r.out), [
        `floor: 0.50 (${DecideFloorSource})`,
        `reason: run incomplete: ${c.reason}`,
        "verdict: run again",
      ]);
    });

  test("an incomplete confirm run names itself", async () => {
    const f = pair({}, { ComparisonComplete: false });
    const r = await decideWith(["--results", f.a, "--confirm", f.b], f.entries);
    assert.equal(r.code, 0);
    assert.deepEqual(lines(r.out).slice(-2), [
      "reason: confirm incomplete: control lanes incomplete",
      "verdict: run again",
    ]);
  });
});

describe("decide --floor", () => {
  const accepted: [string, string][] = [
    ["0", "0.00"],
    ["0.25", "0.25"],
    ["4.99", "4.99"],
    ["0.4", "0.40"],
    ["-0", "0.00"],
    ["00.50", "0.50"],
  ];
  for (const [value, printed] of accepted)
    // oracle: TestDecideFloorArgument (accepted values)
    test(`accepts ${value} and prints floor: ${printed} (--floor)`, async () => {
      const root = checkout();
      const dir = join(root, "run");
      const r = await decideWith(["--results", dir, "--floor", value], {
        [dir]: { run: evalRun(dir) },
      });
      assert.equal(r.code, 0, r.err);
      assert.equal(lines(r.out)[0], `floor: ${printed} (--floor)`);
    });

  const range = (value: string) =>
    `evals decide: --floor takes a decimal from 0 up to, but not including, 5; got ${JSON.stringify(value)}\n`;
  const refused: [string, string, string][] = [
    ["negative: the upper bound is excluded", "5", range("5")],
    ["negative: above the upper bound", "5.0", range("5.0")],
    ["negative: below zero", "-1", range("-1")],
    ["negative: a small negative", "-0.01", range("-0.01")],
    ["negative: exponent form", "1e1", range("1e1")],
    ["negative: a small exponent form", "5e-1", range("5e-1")],
    ["negative: no leading digit", ".5", range(".5")],
    ["negative: a plus sign", "+.5", range("+.5")],
    ["negative: text", "abc", range("abc")],
    ["negative: NaN", "NaN", range("NaN")],
    ["negative: Inf", "Inf", range("Inf")],
    ["negative: hex float", "0x1p-1", range("0x1p-1")],
    ["negative: trailing space", "0.5 ", range("0.5 ")],
    ["negative: an empty value", "", range("")],
    [
      "negative: a third decimal place",
      "0.505",
      'evals decide: --floor takes at most two decimal places; got "0.505"\n',
    ],
    [
      "negative: a thousandth",
      "0.004",
      'evals decide: --floor takes at most two decimal places; got "0.004"\n',
    ],
  ];
  for (const [name, value, message] of refused)
    // oracle: TestDecideFloorArgument (refused values)
    test(`${name} is refused with exit 2`, async () => {
      const root = checkout();
      const dir = join(root, "run");
      const r = await decideWith(["--results", dir, "--floor", value], {
        [dir]: { run: evalRun(dir) },
      });
      assert.equal(r.code, 2);
      assert.equal(r.err, message);
      assert.equal(r.out, "");
      assert.equal(r.calls.bound, 0, "no run is read for a refused floor");
    });

  test("negative: --floor= with an empty value is refused, not defaulted", async () => {
    const root = checkout();
    const dir = join(root, "run");
    const r = await decideWith(["--results", dir, "--floor="], {
      [dir]: { run: evalRun(dir) },
    });
    assert.equal(r.code, 2);
    assert.equal(r.err, range(""));
  });

  test("negative: -0 is accepted as positive zero", () => {
    assert.ok(Object.is(decide.parseDecideFloor("-0"), 0));
    assert.ok(Object.is(decide.parseDecideFloor("-0.00"), 0));
  });
});

describe("decide arguments", () => {
  // oracle: TestDecideFloorArgument (a missing --results)
  test("negative: --results is required", async () => {
    for (const argv of [[], ["--results", ""], ["--confirm", "x"]]) {
      const r = await decideWith(argv, {});
      assert.equal(r.code, 2, argv.join(" "));
      assert.equal(r.err, "evals decide: --results is required\n");
      assert.equal(r.calls.bound, 0);
    }
  });

  test("negative: a stray argument is refused", async () => {
    const root = checkout();
    const dir = join(root, "run");
    const r = await decideWith(["--results", dir, "stray"], {
      [dir]: { run: evalRun(dir) },
    });
    assert.equal(r.code, 2);
    assert.equal(r.err, "evals decide: --results is required\n");
  });

  // oracle: TestDecideHelpAndUnknownFlag (help)
  test("--help prints the flags on stdout and exits 0", async () => {
    const r = await decideWith(["--help"], {});
    assert.equal(r.code, 0);
    assert.ok(r.out.startsWith("Usage of evals decide:\n"));
    for (const flag of ["-results", "-confirm", "-floor"])
      assert.ok(r.out.includes(flag), flag);
    assert.ok(
      r.out.includes(
        "a decimal from 0 up to, but not including, 5 (default 0.50)",
      ),
    );
    assert.equal(r.err, "");
  });

  // oracle: TestDecideHelpAndUnknownFlag (unknown flag)
  test("negative: an unknown flag exits 2 with the usage", async () => {
    const r = await decideWith(["--bogus"], {});
    assert.equal(r.code, 2);
    assert.ok(r.err.startsWith("flag provided but not defined: -bogus\n"));
    assert.ok(r.err.includes("Usage of evals decide:"));
  });

  test("negative: a relative --results resolves against the checkout root", async () => {
    const root = checkout();
    mkdirSync(join(root, "nested"));
    const dir = join(root, "runs", "a");
    const r = await decideWith(
      ["--results", join("runs", "a")],
      { [dir]: { run: evalRun(dir) } },
      join(root, "nested"),
    );
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.calls.records, [dir]);
    assert.deepEqual(r.calls.runs, [dir]);
    assert.equal(lines(r.out).at(-2), `stamp from: ${dir}`);
  });

  test("negative: a relative --confirm is anchored as well", async () => {
    const f = pair();
    const r = await decideWith(
      ["--results", f.a, "--confirm", "b"],
      f.entries,
      f.root,
    );
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.calls.records, [f.a, f.b]);
  });

  // oracle: TestDecideRefusesAPathOutsideTheRepository
  test("negative: a path that escapes the root exits 2", async () => {
    const root = checkout();
    const r = await decideWith(
      ["--results", join("..", "..", "outside")],
      {},
      root,
    );
    assert.equal(r.code, 2);
    assert.ok(r.err.startsWith("evals decide: --results "), r.err);
    assert.ok(r.err.includes("resolves outside the repository root"), r.err);
    assert.equal(r.out, "");
    assert.equal(r.calls.bound, 0);
  });

  test("negative: an escaping --confirm exits 2 naming --confirm", async () => {
    const f = pair();
    const r = await decideWith(
      ["--results", f.a, "--confirm", join("..", "..", "outside")],
      f.entries,
      f.root,
    );
    assert.equal(r.code, 2);
    assert.ok(r.err.startsWith("evals decide: --confirm "), r.err);
  });

  test("negative: a relative path with no checkout above exits 2", async () => {
    const bare = realpathSync(
      mkdtempSync(join(tmpdir(), "agentics-decide-bare-")),
    );
    created.push(bare);
    const r = await decideWith(["--results", "runs"], {}, bare);
    assert.equal(r.code, 2);
    assert.ok(r.err.includes("no agentics checkout was found"), r.err);
  });

  test("the reader is bound only once an invocation gets past its arguments", async () => {
    const root = checkout();
    const dir = join(root, "run");
    const ok = await decideWith(["--results", dir], {
      [dir]: { run: evalRun(dir) },
    });
    assert.equal(ok.calls.bound, 1);
    const refused = await decideWith(["--results", dir, "--floor", "9"], {});
    assert.equal(refused.calls.bound, 0);
  });
});

describe("decide refusals", () => {
  const dirOf = () => join(checkout(), "run");

  // oracle: TestDecideRefusesRunsItCannotJudge (no cycle.json)
  test("negative: a missing cycle.json names the directory and the cycle verb", async () => {
    const dir = dirOf();
    const r = await decideWith(["--results", dir], {});
    assert.equal(r.code, 1);
    assert.equal(
      r.err,
      `evals decide: no cycle.json in ${dir}: decide needs a run from evals cycle\n`,
    );
    assert.equal(r.out, "");
  });

  // oracle: TestDecideRefusesRunsItCannotJudge (unreadable cycle.json)
  test("negative: an unreadable record is reported as the reader words it", async () => {
    const dir = dirOf();
    const r = await decideWith(["--results", dir], {
      [dir]: {
        record: new Error(`${join(dir, "cycle.json")}: version 0, want 1`),
      },
    });
    assert.equal(r.code, 1);
    assert.equal(
      r.err,
      `evals decide: ${join(dir, "cycle.json")}: version 0, want 1\n`,
    );
  });

  // oracle: TestDecideRefusesRunsItCannotJudge (current-only)
  test("negative: a current-only run has no control", async () => {
    const dir = dirOf();
    const r = await decideWith(["--results", dir], {
      [dir]: { record: record({ control: null }) },
    });
    assert.equal(r.code, 1);
    assert.equal(
      r.err,
      `evals decide: decide needs a paired run; ${dir} has no control\n`,
    );
    assert.equal(r.out, "");
  });

  // oracle: TestDecideRefusesRunsItCannotJudge (without_skill)
  test("negative: a without_skill control is refused", async () => {
    const dir = dirOf();
    const r = await decideWith(["--results", dir], {
      [dir]: {
        record: record({
          control: { configuration: "without_skill", digest: null },
        }),
      },
    });
    assert.equal(r.code, 1);
    assert.equal(
      r.err,
      `evals decide: decide needs an old_skill control; ${dir} has without_skill\n`,
    );
  });

  // oracle: TestDecideRefusesRunsItCannotJudge (without_skill confirm)
  test("negative: the confirm run is held to the same control rule", async () => {
    const f = pair();
    f.entries[f.b] = {
      run: evalRun(f.b, {
        record: { control: { configuration: "without_skill", digest: null } },
      }),
    };
    const r = await decideWith(["--results", f.a, "--confirm", f.b], f.entries);
    assert.equal(r.code, 1);
    assert.equal(
      r.err,
      `evals decide: decide needs an old_skill control; ${f.b} has without_skill\n`,
    );
  });

  // oracle: TestDecideRefusesMissingDigest
  test("negative: a record without a digest is refused", async () => {
    const dir = dirOf();
    const r = await decideWith(["--results", dir], {
      [dir]: { record: record({ digest: null }) },
    });
    assert.equal(r.code, 1);
    assert.equal(
      r.err,
      `evals decide: ${dir} records no digest; rerun the cycle\n`,
    );
  });

  // oracle: TestDecideRefusesMissingControlDigest
  test("negative: a record without a control digest is refused", async () => {
    const dir = dirOf();
    const r = await decideWith(["--results", dir], {
      [dir]: {
        record: record({
          control: { configuration: "old_skill", digest: null },
        }),
      },
    });
    assert.equal(r.code, 1);
    assert.equal(
      r.err,
      `evals decide: ${dir} records no control digest; rerun the cycle\n`,
    );
  });

  test("negative: a run that fails to load names its directory", async () => {
    const dir = dirOf();
    const r = await decideWith(["--results", dir], {
      [dir]: { record: record(), run: new Error("load paired run: boom") },
    });
    assert.equal(r.code, 1);
    assert.equal(r.err, `evals decide: ${dir}: load paired run: boom\n`);
    assert.equal(r.out, "");
  });

  // oracle: TestDecideRefusesRunsItCannotJudge (no configurations.json)
  test("a load error that already names the directory is not prefixed again", async () => {
    const dir = dirOf();
    const r = await decideWith(["--results", dir], {
      [dir]: { record: record(), run: new Error(`${dir} has no manifest`) },
    });
    assert.equal(r.err, `evals decide: ${dir} has no manifest\n`);
  });

  test("negative: a bare control-binding refusal is printed after the directory", async () => {
    const dir = dirOf();
    const text =
      "cycle.json control without_skill is not in configurations.json";
    const r = await decideWith(["--results", dir], {
      [dir]: { record: record(), run: new Error(text) },
    });
    assert.equal(r.code, 1);
    assert.equal(r.err, `evals decide: ${dir}: ${text}\n`);
    assert.equal(r.out, "");
  });

  test("a control-binding refusal that already names the directory is printed once", async () => {
    const dir = dirOf();
    const text = `cycle.json names an old_skill control, but ${dir} has no configurations.json`;
    const r = await decideWith(["--results", dir], {
      [dir]: { record: record(), run: new Error(text) },
    });
    assert.equal(r.code, 1);
    assert.equal(r.err, `evals decide: ${text}\n`);
  });

  // oracle: TestDecideRefusesRunsItCannotJudge (unnamed confirm error)
  test("negative: the confirm run's load failure is attributed to it", async () => {
    const f = pair();
    f.entries[f.b] = { record: record(), run: new Error("load paired run: x") };
    const r = await decideWith(["--results", f.a, "--confirm", f.b], f.entries);
    assert.equal(r.code, 1);
    assert.equal(r.err, `evals decide: ${f.b}: load paired run: x\n`);
  });

  const disagreements: {
    name: string;
    edit: Partial<CycleRecord>;
    message: (a: string, b: string) => string;
  }[] = [
    {
      name: "kind",
      edit: { kind: "agent" },
      message: (a, b) =>
        `runs evaluated different content: kind skill in ${a}, agent in ${b}`,
    },
    {
      name: "name",
      edit: { name: "y" },
      message: (a, b) =>
        `runs evaluated different content: name x in ${a}, y in ${b}`,
    },
    {
      name: "digest",
      edit: { digest: "c".repeat(64) },
      message: (a, b) =>
        `runs evaluated different content: digest ${digestA} in ${a}, ${"c".repeat(64)} in ${b}`,
    },
    {
      name: "control digest",
      edit: { control: { configuration: "old_skill", digest: "d".repeat(64) } },
      message: (a, b) =>
        `runs evaluated different content: control digest ${digestB} in ${a}, ${"d".repeat(64)} in ${b}`,
    },
    {
      name: "scenarios",
      edit: { scenarios: ["happy"] },
      message: (a, b) =>
        `runs evaluated different content: scenarios edge happy in ${a}, happy in ${b}`,
    },
    {
      name: "colliding scenario lists",
      edit: { scenarios: ["a b", "c"] },
      message: (a, b) =>
        `runs evaluated different content: scenarios edge happy in ${a}, a b c in ${b}`,
    },
    {
      name: "lanes",
      edit: {
        providers: [
          { name: "claude", requestedModel: "claude-model" },
          { name: "codex", requestedModel: "other-model" },
        ],
      },
      message: (a, b) =>
        `runs selected different lanes: claude/claude-model codex/codex-model in ${a}, claude/claude-model codex/other-model in ${b}`,
    },
  ];
  for (const c of disagreements)
    // oracle: TestDecideRefusesDifferentContent
    // oracle: TestDecideRefusesDifferentLanes (different lanes)
    test(`negative: runs differing in ${c.name} refuse to confirm each other`, async () => {
      // Both runs flag the same row, so without the check the verdict is revert.
      const f = pair({ means: barMiss }, { means: barMiss, record: c.edit });
      const r = await decideWith(
        ["--results", f.a, "--confirm", f.b],
        f.entries,
      );
      assert.equal(r.code, 1);
      assert.equal(r.err, `evals decide: ${c.message(f.a, f.b)}\n`);
      assert.equal(r.out, "");
      assert.deepEqual(r.calls.runs, [], "no run is loaded for a mismatch");
    });

  // oracle: TestDecideRefusesCollidingScenarioLists
  test("negative: scenario lists that print the same still refuse to confirm each other", async () => {
    // Both runs flag the same row, so without the check the verdict is revert.
    const f = pair(
      { means: barMiss, record: { scenarios: ["a", "b c"] } },
      { means: barMiss, record: { scenarios: ["a b", "c"] } },
    );
    const r = await decideWith(["--results", f.a, "--confirm", f.b], f.entries);
    assert.equal(r.code, 1);
    assert.equal(
      r.err,
      `evals decide: runs evaluated different content: scenarios a b c in ${f.a}, a b c in ${f.b}\n`,
    );
    assert.equal(r.out, "");
  });

  // oracle: TestDecideAgreementIgnoresScenarioOrder
  test("negative: the same scenarios in another order agree", async () => {
    const f = pair(
      { record: { scenarios: ["happy", "edge"] } },
      { record: { scenarios: ["edge", "happy"] } },
    );
    const r = await decideWith(["--results", f.a, "--confirm", f.b], f.entries);
    assert.equal(r.code, 0, r.err);
  });

  // oracle: TestDecideRefusesDifferentLanes (the same lanes in another order)
  test("negative: the same lanes in another order agree", async () => {
    const f = pair(
      {},
      {
        record: {
          providers: [
            { name: "codex", requestedModel: "codex-model" },
            { name: "claude", requestedModel: "claude-model" },
          ],
        },
      },
    );
    const r = await decideWith(["--results", f.a, "--confirm", f.b], f.entries);
    assert.equal(r.code, 0, r.err);
    assert.equal(lines(r.out).at(-1), "verdict: keep");
  });
});

describe("decide same-run check", () => {
  const message = (dir: string) =>
    `evals decide: --results and --confirm name the same run: ${dir}\n`;

  // oracle: TestDecideRefusesSameRun
  test("negative: one spelling twice names the same run", async () => {
    const f = pair({ means: barMiss });
    const r = await decideWith(["--results", f.a, "--confirm", f.a], f.entries);
    assert.equal(r.code, 1);
    assert.equal(r.err, message(f.a));
    assert.equal(r.out, "");
    assert.equal(r.calls.bound, 0, "refused before any run is read");
  });

  test("negative: a trailing separator is the same run and is not shown", async () => {
    const f = pair({ means: barMiss });
    const r = await decideWith(
      ["--results", f.a, "--confirm", f.a + sep],
      f.entries,
    );
    assert.equal(r.code, 1);
    assert.equal(r.err, message(f.a));
  });

  test("negative: a trailing separator is cleaned before the run is read", async () => {
    const f = pair();
    const r = await decideWith(["--results", f.a + sep], f.entries);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.calls.records, [f.a]);
    assert.equal(lines(r.out).at(-2), `stamp from: ${f.a}`);
  });

  test("negative: a UNC root without a share keeps its two leading separators", async () => {
    // Windows may give both spellings the same file identity. Use one path
    // there to test the spelling delivered to the reader independently.
    const args = ["--results", "//a"];
    if (process.platform !== "win32") args.push("--confirm", "//a/");
    const r = await decideWith(args, {});
    assert.equal(r.code, 1);
    if (process.platform === "win32") {
      assert.deepEqual(r.calls.records, ["\\\\a"]);
      assert.equal(
        r.err,
        "evals decide: no cycle.json in \\\\a: decide needs a run from evals cycle\n",
      );
    } else {
      assert.equal(r.err, message("/a"));
      assert.deepEqual(r.calls.records, []);
    }
    assert.equal(r.out, "");
  });

  test(
    "negative: a UNC root with its trailing separator is read as spelled",
    {
      skip:
        process.platform === "win32"
          ? false
          : "a UNC root exists only on Windows; POSIX cleans //a/ to /a",
    },
    async () => {
      const r = await decideWith(["--results", "//a/"], {});
      assert.equal(r.code, 1);
      assert.deepEqual(r.calls.records, ["\\\\a\\"]);
    },
  );

  // oracle: TestDecideRefusesSameRun (another spelling)
  test("negative: another spelling of one directory is the same run", async () => {
    const root = checkout();
    const real = join(root, "real");
    mkdirSync(real);
    let alias: string;
    if (process.platform === "win32") alias = real.toUpperCase();
    else {
      alias = join(root, "link");
      symlinkSync(real, alias);
    }
    const entries = {
      [real]: { run: evalRun(real, { means: barMiss }) },
      [alias]: { run: evalRun(alias, { means: barMiss }) },
    };
    const r = await decideWith(
      ["--results", real, "--confirm", alias],
      entries,
    );
    assert.equal(r.code, 1, `${r.out}${r.err}`);
    assert.equal(r.err, message(real));
    assert.equal(r.out, "");
  });

  test("two different directories are two runs", async () => {
    const root = checkout();
    const a = join(root, "a");
    const b = join(root, "b");
    mkdirSync(a);
    mkdirSync(b);
    const r = await decideWith(["--results", a, "--confirm", b], {
      [a]: { run: evalRun(a, { means: barMiss }) },
      [b]: {
        run: evalRun(b, {
          means: barMiss,
          record: { startedAt: "2026-10-01T11:00:00Z" },
        }),
      },
    });
    assert.equal(r.code, 0, r.err);
    assert.equal(lines(r.out).at(-1), "verdict: revert");
  });
});

describe("decide with the wired reader", () => {
  test("an absent snapshot is refused before judging assertion evidence", async () => {
    const root = checkout();
    const { results } = writeDecideFixture(root, "refuse-no-control");
    const io = fakeIo({ cwd: root, env: {} });
    const code = await decide.run(["--results", results], io);
    assert.equal(code, 1);
    assert.equal(
      io.stderrText,
      `evals decide: decide needs a paired run; ${results} has no control\n`,
    );
    assert.equal(io.stdoutText, "");
  });

  test("confirmation treats retained runs whose cards omit grading as incomplete", async () => {
    const root = checkout();
    const { results, confirm } = writeDecideFixture(
      root,
      "keep-two-runs-differ",
    );
    for (const directory of [confirm!, join(confirm!, "controls", "old_skill")])
      for (const scenario of ["happy", "edge"])
        for (const provider of ["claude", "codex"]) {
          const path = join(directory, scenario, `${provider}.scorecard.json`);
          const card = JSON.parse(readFileSync(path, "utf8"));
          delete card.grading;
          writeFileSync(path, JSON.stringify(card));
        }
    const io = fakeIo({ cwd: root, env: {} });
    const code = await decide.run(
      ["--results", results, "--confirm", confirm!],
      io,
    );
    assert.equal(code, 0, io.stderrText);
    assert.equal(io.stderrText, "");
    assert.match(
      io.stdoutText,
      /reason: confirm incomplete: current lanes: claude has 0 cards, want 2/,
    );
    assert.match(io.stdoutText, /\nverdict: run again\n/);
  });

  test("negative: a directory with no cycle.json is refused through the real reader", async () => {
    const root = checkout();
    const dir = join(root, "missing");
    const io = fakeIo({ cwd: root, env: {} });
    const code = await decide.run(["--results", dir], io);
    assert.equal(code, 1);
    assert.equal(
      io.stderrText,
      `evals decide: no cycle.json in ${dir}: decide needs a run from evals cycle\n`,
    );
    assert.equal(io.stdoutText, "");
  });
});

/**
 * Host loaders whose `openRoot` counts the roots opened per directory. When
 * `rewrite` names a directory, its `cycle.json` is rewritten once the first
 * root opened for it has closed, so a read that follows sees the second version
 * and the first read sees the first.
 */
function observedEnvironment(rewrite?: { dir: string; started: string }) {
  const opens = new Map<string, number>();
  const rewritten = { done: false };
  const environment: EvalRunEnvironment = {
    async openRoot(dir) {
      const key = resolve(dir);
      const nth = (opens.get(key) ?? 0) + 1;
      opens.set(key, nth);
      const root = await hostOpenRoot(dir);
      const close = root.close.bind(root);
      root.close = async () => {
        await close();
        if (
          rewrite !== undefined &&
          nth === 1 &&
          key === resolve(rewrite.dir)
        ) {
          const file = join(rewrite.dir, "cycle.json");
          const text = JSON.parse(readFileSync(file, "utf8")) as Record<
            string,
            unknown
          >;
          text["started_at"] = rewrite.started;
          writeFileSync(file, `${JSON.stringify(text, null, 2)}\n`);
          rewritten.done = true;
        }
      };
      return root;
    },
    loadLeaf: loadAggregateLeaf,
    loadRun: loadAggregateRun,
  };
  return { environment, opens, rewritten };
}

describe("decide reads each run once", () => {
  /** Decides the two-run fixture through the wired reader. */
  async function decideFixture(
    rewrite: boolean,
    over: Partial<EvalRunEnvironment> = {},
  ) {
    const root = checkout();
    const paths = writeDecideFixture(root, "keep-two-runs-differ");
    const observed = observedEnvironment(
      rewrite
        ? { dir: paths.results, started: "2026-01-04T03:04:05Z" }
        : undefined,
    );
    const io = fakeIo({ cwd: root, env: {} });
    const code = await decide.runDecide(
      ["--results", paths.results, "--confirm", paths.confirm!],
      io,
      { environment: { ...observed.environment, ...over } },
    );
    return { code, io, paths, root, ...observed };
  }

  test("decide reads cycle.json once per directory", async () => {
    const r = await decideFixture(false);
    assert.equal(r.code, 0, r.io.stderrText);
    assert.deepEqual(
      [...r.opens.entries()].sort(),
      [
        [resolve(r.paths.results), 1],
        [resolve(r.paths.confirm!), 1],
      ].sort(),
    );
  });

  test("the rows and the stamp source come from the record the agreement check read", async () => {
    const plain = await decideFixture(false);
    assert.equal(plain.code, 0, plain.io.stderrText);
    const baseline = lines(plain.io.stdoutText);
    assert.deepEqual(baseline.slice(-2), [
      `stamp from: ${plain.paths.confirm}`,
      "verdict: keep",
    ]);

    const changed = await decideFixture(true);
    assert.equal(changed.code, 0, changed.io.stderrText);
    assert.ok(
      changed.rewritten.done,
      "the first run's cycle.json was rewritten",
    );
    assert.equal(
      JSON.parse(
        readFileSync(join(changed.paths.results, "cycle.json"), "utf8"),
      ).started_at,
      "2026-01-04T03:04:05Z",
    );
    assert.equal(
      changed.io.stdoutText.replaceAll(changed.root, "<root>"),
      plain.io.stdoutText.replaceAll(plain.root, "<root>"),
    );
    assert.equal(
      lines(changed.io.stdoutText).at(-2),
      `stamp from: ${changed.paths.confirm}`,
    );
  });

  test("the fake loader receives the record the agreement check read", async () => {
    const f = pair();
    const { calls, deps } = served(f.entries);
    const io = fakeIo({ cwd: f.root, env: {} });
    const code = await decide.runDecide(
      ["--results", f.a, "--confirm", f.b],
      io,
      deps,
    );
    assert.equal(code, 0, io.stderrText);
    assert.deepEqual(calls.records, [f.a, f.b], "each directory is read once");
    assert.deepEqual(
      calls.loaded.map((l) => l.dir),
      [f.a, f.b],
    );
    for (const l of calls.loaded)
      assert.strictEqual(l.record, (f.entries[l.dir]!.run as EvalRun).Record);
  });

  test("negative: an environment is ignored when a reader is given", async () => {
    const f = pair();
    const { calls, deps } = served(f.entries);
    const observed = observedEnvironment();
    const io = fakeIo({ cwd: f.root, env: {} });
    const code = await decide.runDecide(["--results", f.a], io, {
      ...deps,
      environment: observed.environment,
    });
    assert.equal(code, 0, io.stderrText);
    assert.equal(observed.opens.size, 0);
    assert.deepEqual(calls.records, [f.a]);
  });

  test("negative: a rejected load is prefixed with its directory, as a rejected assessment is", async () => {
    const thrown = await decideFixture(false, {
      loadRun: async () => {
        throw new Error("loader broke");
      },
    });
    assert.equal(thrown.code, 1);
    assert.equal(
      thrown.io.stderrText,
      `evals decide: ${thrown.paths.results}: loader broke\n`,
    );
    assert.equal(thrown.io.stdoutText, "");
    const unread = await decideFixture(false, {
      loadRun: async (...args) => ({
        ...(await loadAggregateRun(...args)),
        error: new Error("cards broke"),
      }),
    });
    assert.equal(unread.code, 1);
    assert.equal(
      unread.io.stderrText,
      `evals decide: ${unread.paths.results}: load paired run: cards broke\n`,
    );
  });

  test("negative: confirmation refuses runs whose lane grader models differ", async () => {
    const f = pair(
      {
        record: {
          providers: [
            {
              name: "claude",
              requestedModel: "claude-haiku-5-5",
              graderModel: "claude-sonnet-5-6",
            },
          ],
        },
      },
      {
        record: {
          providers: [
            {
              name: "claude",
              requestedModel: "claude-haiku-5-5",
              graderModel: "claude-opus-4",
            },
          ],
        },
      },
    );
    const r = await decideWith(["--results", f.a, "--confirm", f.b], f.entries);
    assert.equal(r.code, 1);
    assert.equal(r.out, "");
    assert.match(r.err, /different lanes/);
    assert.match(r.err, /\[grader:claude-sonnet-5-6\]/);
    assert.match(r.err, /\[grader:claude-opus-4\]/);
  });

  test("negative: confirmation refuses runs whose lane effort levels differ", async () => {
    const f = pair(
      {
        record: {
          providers: [
            {
              name: "codex",
              requestedModel: "gpt-6-luna",
              effort: "medium",
              graderEffort: "high",
            },
          ],
        },
      },
      {
        record: {
          providers: [
            {
              name: "codex",
              requestedModel: "gpt-6-luna",
              effort: "high",
            },
          ],
        },
      },
    );
    const r = await decideWith(["--results", f.a, "--confirm", f.b], f.entries);
    assert.equal(r.code, 1);
    assert.equal(r.out, "");
    assert.match(r.err, /different lanes/);
    assert.match(r.err, /\[effort:medium,grader-effort:high\]/);
    assert.match(r.err, /\[effort:high\]/);
    assert.match(
      r.err,
      /codex subject effort differs \(baseline medium, candidate high\)/,
    );
  });

  test("negative: confirmation refuses mismatched grader effort and legacy unspecified vs explicit effort", async () => {
    const graderDiff = pair(
      {
        record: {
          providers: [
            {
              name: "codex",
              requestedModel: "gpt-6-luna",
              effort: "medium",
              graderEffort: "low",
            },
          ],
        },
      },
      {
        record: {
          providers: [
            {
              name: "codex",
              requestedModel: "gpt-6-luna",
              effort: "medium",
              graderEffort: "high",
            },
          ],
        },
      },
    );
    const graderRes = await decideWith(
      ["--results", graderDiff.a, "--confirm", graderDiff.b],
      graderDiff.entries,
    );
    assert.equal(graderRes.code, 1);
    assert.equal(graderRes.out, "");
    assert.match(
      graderRes.err,
      /codex grader effort differs \(baseline low, candidate high\)/,
    );

    const legacyVsExplicit = pair(
      {
        record: {
          providers: [{ name: "codex", requestedModel: "gpt-6-luna" }],
        },
      },
      {
        record: {
          providers: [
            { name: "codex", requestedModel: "gpt-6-luna", effort: "high" },
          ],
        },
      },
    );
    const legacyRes = await decideWith(
      ["--results", legacyVsExplicit.a, "--confirm", legacyVsExplicit.b],
      legacyVsExplicit.entries,
    );
    assert.equal(legacyRes.code, 1);
    assert.equal(legacyRes.out, "");
    assert.match(
      legacyRes.err,
      /codex subject effort differs \(baseline unspecified\/default, candidate high\); codex grader effort differs \(baseline unspecified\/default, candidate high\)/,
    );

    const graderOnly = pair(
      {
        record: {
          providers: [{ name: "codex", requestedModel: "gpt-6-luna" }],
        },
      },
      {
        record: {
          providers: [
            {
              name: "codex",
              requestedModel: "gpt-6-luna",
              graderEffort: "high",
            },
          ],
        },
      },
    );
    const graderOnlyRes = await decideWith(
      ["--results", graderOnly.a, "--confirm", graderOnly.b],
      graderOnly.entries,
    );
    assert.equal(graderOnlyRes.code, 1);
    assert.match(
      graderOnlyRes.err,
      /codex grader effort differs \(baseline unspecified\/default, candidate high\)/,
    );
  });

  test("confirmation accepts runs with matching explicit subject and grader effort", async () => {
    const f = pair(
      {
        record: {
          providers: [
            {
              name: "codex",
              requestedModel: "gpt-6-luna",
              effort: "medium",
              graderEffort: "high",
            },
          ],
        },
        LaneEfforts: { codex: { subject: "medium", grader: "high" } },
      },
      {
        record: {
          providers: [
            {
              name: "codex",
              requestedModel: "gpt-6-luna",
              effort: "medium",
              graderEffort: "high",
            },
          ],
        },
        LaneEfforts: { codex: { subject: "medium", grader: "high" } },
      },
    );
    const r = await decideWith(["--results", f.a, "--confirm", f.b], f.entries);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /verdict: keep/);
  });

  test("negative: confirmation refuses scorecard-level LaneEfforts mismatch even when cycle.json omits effort", async () => {
    const f = pair(
      {
        LaneEfforts: {
          codex: { subject: undefined, grader: undefined },
        },
      },
      {
        LaneEfforts: {
          codex: { subject: undefined, grader: "high" },
        },
      },
    );
    const r = await decideWith(["--results", f.a, "--confirm", f.b], f.entries);
    assert.equal(r.code, 1);
    assert.equal(r.out, "");
    assert.match(
      r.err,
      /evals decide: incompatible effort: codex grader effort differs \(baseline unspecified\/default, candidate high\)/,
    );
  });

  test("tiered assertions print informational by-tier breakdown without altering rubric keep/revert semantics", async () => {
    const dir = resolve(tmpdir(), "agentics-decide-tiered");
    const run = evalRun(dir, {
      Current: [
        {
          Provider: "claude",
          RequestedModel: "claude-model",
          ReportedModels: ["claude-model"],
          N: 2,
          Overall: 5,
          MinScenario: 5,
          Verdict: "passing",
          ByCriterion: {},
          ScenarioOveralls: [5, 5],
          Recommendations: ["stop", "stop"],
          TopFixes: ["none", "none"],
          Missing: null,
          Diagnostics: null,
          Assertions: { Passed: 3, Total: 4 },
          AssertionsByTier: {
            Must: { Passed: 3, Total: 3 },
            Should: { Passed: 0, Total: 1 },
          },
          ScenarioAssertions: null,
          AdjudicatedAssertions: { Passed: 0, Total: 0 },
          DurationMS: { N: 0, Mean: 0, Min: 0n, Max: 0n, Spread: 0n },
          Tokens: { N: 0, Mean: 0, Min: 0n, Max: 0n, Spread: 0n },
        },
        {
          Provider: "codex",
          RequestedModel: "codex-model",
          ReportedModels: ["codex-model"],
          N: 2,
          Overall: 5,
          MinScenario: 5,
          Verdict: "passing",
          ByCriterion: {},
          ScenarioOveralls: [5, 5],
          Recommendations: ["stop", "stop"],
          TopFixes: ["none", "none"],
          Missing: null,
          Diagnostics: null,
          Assertions: { Passed: 3, Total: 4 },
          AssertionsByTier: {
            Must: { Passed: 2, Total: 3 },
            Should: { Passed: 1, Total: 1 },
          },
          ScenarioAssertions: null,
          AdjudicatedAssertions: { Passed: 0, Total: 0 },
          DurationMS: { N: 0, Mean: 0, Min: 0n, Max: 0n, Spread: 0n },
          Tokens: { N: 0, Mean: 0, Min: 0n, Max: 0n, Spread: 0n },
        },
      ],
    });
    const r = await decideWith(["--results", dir], { [dir]: { run } });
    assert.equal(r.code, 0);
    assert.ok(
      r.out.includes(
        "run claude/claude-model assertions: 3/4 (75.00%) [must: 3/3 (100.00%), should: 0/1 (0.00%)] (should-only failures: 1)\n",
      ),
      r.out,
    );
    assert.ok(
      r.out.includes(
        "run codex/codex-model assertions: 3/4 (75.00%) [must: 2/3 (66.67%), should: 1/1 (100.00%)] (must failures: 1)\n",
      ),
      r.out,
    );
    assert.ok(r.out.includes("verdict: keep\n"));
  });
});

test("cross-provider confirmation refuses a different grader CLI for the same model", async () => {
  const runFor = (graderProvider: string) => ({
    record: {
      providers: [{ name: "codex", requestedModel: "any", graderProvider }],
    },
  });
  const f = pair(runFor("agy"), runFor("copilot"));
  const r = await decideWith(["--results", f.a, "--confirm", f.b], f.entries);
  assert.equal(r.code, 1);
  assert.match(r.err, /different lanes.*agy.*copilot/);
});
