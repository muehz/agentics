import assert from "node:assert/strict";
import { closeSync, existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type {
  ArtifactLane,
  Config,
  Failure,
  LaneRequest,
  Outcome,
  Warning,
} from "../cycle/config.ts";
import type { PreflightPlan } from "../cycle/preflight.ts";
import type { Lane } from "../results/aggregate.ts";
import type { CycleClassification } from "../results/classification.ts";
import type { Scorecard } from "../results/scorecard.ts";
import { testScorecard, writeScorecardFile } from "../results/testing.ts";
import { Failure as RunFailure, type Selection } from "../run/run.ts";
import type { ArtifactStage } from "../observation/artifacts.ts";
import {
  cycleDependencies,
  cycleExitCode,
  presentCycleReport,
  reserveCycleOutput,
  runPresentedCycle,
  type CycleRunDependencies,
} from "./cycle-run.ts";
import type { Writer } from "./io.ts";
import {
  publishGradedScorecard,
  publishScorecard,
} from "./publish-scorecard.ts";
import { retainedRunReader } from "./retained-reader.ts";

function sink(): { writer: Writer; text: () => string } {
  const chunks: Buffer[] = [];
  return {
    writer: { write: (chunk) => void chunks.push(Buffer.from(chunk)) },
    text: () => Buffer.concat(chunks).toString("utf8"),
  };
}

function config(overrides: Partial<Config> = {}): Config {
  return {
    repoRoot: "repo",
    skill: "demo",
    providers: [
      { name: "claude", model: "m1" },
      { name: "codex", model: "m2" },
    ],
    // Never created. A fixed name in the shared temporary directory could be
    // planted by another user, so the default stays under the made-up
    // repository root and a test that reads or writes makes its own directory.
    outputDir: join("repo", "cycle-run-absent-results"),
    timeout: 2_000_000_000n,
    baseline: "",
    baselineSet: false,
    ref: "",
    outputDefaulted: false,
    ...overrides,
  };
}

const zeroCost = { N: 0, Mean: 0, Min: 0n, Max: 0n, Spread: 0n };

function lane(provider: string, overrides: Partial<Lane> = {}): Lane {
  return {
    Provider: provider,
    RequestedModel: "",
    ReportedModels: null,
    N: 4,
    Overall: 0,
    MinScenario: 0,
    Verdict: "passing",
    ByCriterion: {},
    ScenarioOveralls: null,
    Recommendations: null,
    TopFixes: null,
    Missing: null,
    Diagnostics: null,
    Assertions: { Passed: 0, Total: 0 },
    ScenarioAssertions: null,
    AdjudicatedAssertions: { Passed: 0, Total: 0 },
    DurationMS: zeroCost,
    Tokens: zeroCost,
    ...overrides,
  };
}

const classification = (
  status: string,
  retest: boolean,
): CycleClassification => ({
  Status: status,
  Reason: "",
  RetestRecommended: retest,
});

const failure = (
  provider: string,
  scenario: string,
  kind: Failure["kind"],
  text: string,
): Failure => ({
  scenario,
  configuration: "",
  provider,
  kind,
  err: new Error(text),
});

interface Presented {
  cfg?: Config;
  lanes?: Lane[] | null;
  status?: CycleClassification;
  aggregateErr?: Error | null;
  failures?: Failure[] | null;
  warnings?: Warning[] | null;
  resultsRoot?: string;
  cards?: Record<string, Record<string, Scorecard>> | null;
}

async function present(input: Presented): Promise<string> {
  const out = sink();
  const cfg = input.cfg ?? config();
  await presentCycleReport(
    out.writer,
    cfg,
    input.lanes ?? null,
    input.status ?? classification("complete", false),
    input.aggregateErr ?? null,
    input.failures ?? null,
    input.warnings ?? null,
    input.resultsRoot ?? cfg.outputDir,
    input.cards ?? null,
  );
  return out.text();
}

test("the report prints every section in order with collapsed failure text", async () => {
  const lanes = [
    lane("claude", { Diagnostics: ["claude/edge: unreadable card"] }),
    lane("codex", { N: 0, Verdict: "" }),
  ];
  const failures = [
    failure(
      "codex",
      "happy",
      "timeout",
      "timed out after 2s:\n  deadline \t exceeded",
    ),
  ];
  const warnings = [
    { scenario: "edge", provider: "claude", message: "recovered" },
  ];
  assert.equal(
    await present({
      lanes,
      failures,
      warnings,
      status: classification("incomplete", true),
    }),
    [
      "claude/edge: unreadable card",
      "bank: demo structurally valid",
      "cards: 4/8 present",
      "claude/m1: passing",
      "  edge: warning: recovered",
      "codex/m2: incomplete",
      "  happy: failed: timeout: timed out after 2s: deadline exceeded",
      "classification: incomplete",
      "retest: recommended",
      "",
    ].join("\n"),
  );
  const settled = await present({
    lanes: [lane("claude"), lane("codex", { Verdict: "needs-revision" })],
    status: classification("complete", false),
  });
  assert.ok(
    settled.endsWith(
      "codex/m2: needs-revision\nclassification: complete\nretest: not-needed\n",
    ),
    settled,
  );
});

test("negative: a lane short of the scenario count, with a missing scenario, or with an error verdict is incomplete", async () => {
  for (const shape of [
    { N: 3 },
    { Missing: ["edge"] },
    { Verdict: "error" },
  ] satisfies Partial<Lane>[]) {
    const text = await present({
      cfg: config({ providers: [{ name: "claude", model: "m1" }] }),
      lanes: [lane("claude", shape)],
    });
    assert.ok(text.includes("claude/m1: incomplete\n"), text);
  }
});

test("negative: an aggregate error prints first, counts retained cards and marks every lane incomplete", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cycle-run-aggregate-"));
  try {
    // One retained card, so the count differs from both the lanes' 8 and zero.
    await mkdir(join(dir, "happy"));
    await writeScorecardFile(
      join(dir, "happy", "claude.scorecard.json"),
      testScorecard({
        provider: "claude",
        requestedModel: "m1",
        asset: "skills/demo/SKILL.md",
        scenario: "happy",
      }),
    );
    const text = await present({
      cfg: config({ outputDir: dir }),
      lanes: [lane("claude", { Diagnostics: ["lane note"] }), lane("codex")],
      aggregateErr: new Error("aggregate interrupted"),
      cards: null,
    });
    assert.equal(
      text,
      [
        "aggregate: aggregate interrupted",
        "lane note",
        "bank: demo structurally valid",
        "cards: 1/8 present",
        "claude/m1: incomplete",
        "codex/m2: incomplete",
        "classification: complete",
        "retest: not-needed",
        "",
      ].join("\n"),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("negative: control characters in a model or warning print as escapes", async () => {
  const text = await present({
    cfg: config({ providers: [{ name: "claude", model: "m\x1b[31m" }] }),
    warnings: [{ scenario: "happy", provider: "claude", message: "bell\x07" }],
  });
  assert.ok(text.includes("claude/m\\x1b[31m: incomplete\n"), text);
  assert.ok(text.includes("  happy: warning: bell\\a\n"), text);
  assert.ok(!text.includes("\x1b"), text);
});

test("an unclassified failure reads unknown and stays under its own provider", async () => {
  const text = await present({
    failures: [
      failure("claude", "edge", "", "plain"),
      failure("codex", "happy", "process", "exit 1"),
    ],
  });
  assert.ok(
    text.includes(
      "claude/m1: incomplete\n  edge: failed: unknown: plain\ncodex/m2: incomplete\n  happy: failed: process: exit 1\n",
    ),
    text,
  );
});

test("a truncated failure prints its kind and message under the Codex lane", async () => {
  const message =
    "codex read 40001 bytes in one command (cat x.md), over its 40000-byte output budget; 1 of 1 commands were over";
  const text = await present({
    failures: [failure("codex", "happy", "truncated", message)],
  });
  assert.ok(
    text.includes(
      `codex/m2: incomplete\n  happy: failed: truncated: ${message}\n`,
    ),
    text,
  );
});

test("sub-scenario coverage prints between the provider lines and the classification", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cycle-run-coverage-"));
  try {
    await mkdir(join(dir, "packets", "happy"), { recursive: true });
    await writeFile(
      join(dir, "packets", "happy", "prompt.md"),
      "Header\n\nSub-scenarios under this heading:\n- s1: one\n- s2: two\n\nrest\n",
    );
    const card = testScorecard({
      scenario: "happy",
      assertions: [{ id: "s1-a", text: "t", passed: true, evidence: '"e"' }],
    });
    const text = await present({
      cfg: config({ providers: [{ name: "claude", model: "m1" }] }),
      lanes: [lane("claude")],
      resultsRoot: dir,
      cards: { claude: { happy: card } },
    });
    assert.ok(
      text.endsWith(
        `claude/m1: passing\n\nsub-scenario coverage\n${"claude".padEnd(26)} happy 1/2\nclassification: complete\nretest: not-needed\n`,
      ),
      text,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("sub-scenario coverage counts explicit ids from the pinned bank", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cycle-run-coverage-"));
  try {
    await mkdir(join(dir, "packets", "happy", "_eval"), { recursive: true });
    await writeFile(
      join(dir, "packets", "happy", "prompt.md"),
      "Pinned scenario bank: _eval/bank.md\n\nSub-scenarios under this heading:\n- s1: one\n- s2: two\n\nrest\n",
    );
    await writeFile(
      join(dir, "packets", "happy", "_eval", "bank.md"),
      "## happy\n\n### one\n\nAssertions:\n\n- **DOCS-B1:** a\n\n### two\n\nAssertions:\n\n- **DOCS-X1:** b\n",
    );
    const card = testScorecard({
      scenario: "happy",
      assertions: ["DOCS-B1", "DOCS-X1"].map((id) => ({
        id,
        text: "t",
        passed: true,
        evidence: '"e"',
      })),
    });
    const text = await present({
      cfg: config({ providers: [{ name: "claude", model: "m1" }] }),
      lanes: [lane("claude")],
      resultsRoot: dir,
      cards: { claude: { happy: card } },
    });
    assert.ok(
      text.endsWith(
        `claude/m1: passing\n\nsub-scenario coverage\n${"claude".padEnd(26)} happy 2/2\nclassification: complete\nretest: not-needed\n`,
      ),
      text,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** Records every raw chunk the report writes, with the type it was written as. */
function recorder(): {
  writer: Writer;
  chunks: { type: string; text: string }[];
} {
  const chunks: { type: string; text: string }[] = [];
  return {
    chunks,
    writer: {
      write: (chunk) =>
        void chunks.push({
          type: typeof chunk === "string" ? "string" : "bytes",
          text: Buffer.from(chunk).toString("utf8"),
        }),
    },
  };
}

test("the block is one string write between the provider lines and the classification", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cycle-run-coverage-"));
  try {
    await mkdir(join(dir, "packets", "happy"), { recursive: true });
    await mkdir(join(dir, "packets", "edge"), { recursive: true });
    const listing =
      "Header\n\nSub-scenarios under this heading:\n- s1: one\n- s2: two\n\nrest\n";
    await writeFile(join(dir, "packets", "happy", "prompt.md"), listing);
    await writeFile(join(dir, "packets", "edge", "prompt.md"), listing);
    const out = recorder();
    const cfg = config({ providers: [{ name: "claude", model: "m1" }] });
    await presentCycleReport(
      out.writer,
      cfg,
      [lane("claude")],
      classification("complete", false),
      null,
      null,
      null,
      dir,
      {
        claude: {
          happy: testScorecard({
            scenario: "happy",
            assertions: [
              { id: "s1-a", text: "t", passed: true, evidence: "e" },
            ],
          }),
          edge: testScorecard({ scenario: "edge" }),
        },
      },
    );
    const block = `\nsub-scenario coverage\n${"claude".padEnd(26)} happy 1/2  edge 0/2\n`;
    const at = out.chunks.findIndex((c) => c.text.includes("sub-scenario"));
    assert.ok(at > 0, "the block is written");
    assert.deepEqual(out.chunks[at], { type: "string", text: block });
    assert.equal(
      out.chunks.filter((c) => c.text.includes("sub-scenario coverage")).length,
      1,
    );
    assert.deepEqual(out.chunks[at - 1], {
      type: "bytes",
      text: "claude/m1: passing\n",
    });
    assert.deepEqual(out.chunks[at + 1], {
      type: "bytes",
      text: "classification: complete\n",
    });
    // Every other line is written as bytes, the block alone as a string.
    assert.deepEqual(
      out.chunks.filter((c) => c.type === "string").map((c) => c.text),
      [block],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("negative: no cell, no write of the block", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cycle-run-coverage-"));
  try {
    await mkdir(join(dir, "packets", "happy"), { recursive: true });
    await writeFile(
      join(dir, "packets", "happy", "prompt.md"),
      "Sub-scenarios under this heading:\n- s1: one\n\n",
    );
    const out = recorder();
    // The prompt lists ids, but the provider has no card for the scenario.
    await presentCycleReport(
      out.writer,
      config({ providers: [{ name: "claude", model: "m1" }] }),
      [lane("claude")],
      classification("complete", false),
      null,
      null,
      null,
      dir,
      { claude: {} },
    );
    assert.ok(out.chunks.length > 0);
    assert.ok(
      !out.chunks.some((c) => c.text.includes("sub-scenario coverage")),
    );
    assert.ok(out.chunks.every((c) => c.type === "bytes"));
    assert.equal(
      out.chunks.at(-3)?.text,
      "claude/m1: passing\n",
      "the provider line is followed by the classification",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("negative: a failure with no error prints the text of a null error", async () => {
  const text = await present({
    cfg: config({ providers: [{ name: "claude", model: "m1" }] }),
    failures: [
      {
        scenario: "happy",
        configuration: "",
        provider: "claude",
        kind: "",
        err: null,
      },
    ],
  });
  assert.ok(text.split("\n").includes("  happy: failed: unknown: null"), text);
});

test("every line is one bytes chunk, in order, and classification and retest are two chunks", async () => {
  const out = recorder();
  await presentCycleReport(
    out.writer,
    config(),
    [lane("claude", { Diagnostics: ["note one", "note two"] }), lane("codex")],
    classification("incomplete", true),
    new Error("aggregate interrupted"),
    [failure("claude", "edge", "process", "exit 1")],
    [{ scenario: "happy", provider: "codex", message: "slow" }],
    config().outputDir,
    null,
  );
  assert.deepEqual(
    out.chunks.map((c) => c.text),
    [
      "aggregate: aggregate interrupted\n",
      "note one\n",
      "note two\n",
      "bank: demo structurally valid\n",
      "cards: 0/8 present\n",
      "claude/m1: incomplete\n",
      "  edge: failed: process: exit 1\n",
      "codex/m2: incomplete\n",
      "  happy: warning: slow\n",
      "classification: incomplete\n",
      "retest: recommended\n",
    ],
  );
  assert.ok(out.chunks.every((c) => c.type === "bytes"));
});

test("a message with a newline is one chunk per line and the same bytes", async () => {
  const out = recorder();
  await presentCycleReport(
    out.writer,
    config(),
    null,
    classification("complete", false),
    new Error("first\nsecond"),
    null,
    null,
    config().outputDir,
    null,
  );
  const texts = out.chunks.map((c) => c.text);
  assert.ok(
    texts.join("").startsWith("aggregate: first\nsecond\nbank: demo "),
    "the chunks joined are the bytes the single chunk held",
  );
  assert.deepEqual(texts.slice(0, 2), ["aggregate: first\n", "second\n"]);
  assert.ok(texts[0]?.startsWith("aggregate: "));
  assert.ok(texts.every((text) => text.endsWith("\n")));
});

test("the card count reads the report config's directory and the block reads the results root", async () => {
  const withCard = await mkdtemp(join(tmpdir(), "cycle-run-roots-card-"));
  const withPrompt = await mkdtemp(join(tmpdir(), "cycle-run-roots-prompt-"));
  try {
    await mkdir(join(withCard, "happy"));
    await writeScorecardFile(
      join(withCard, "happy", "claude.scorecard.json"),
      testScorecard({
        provider: "claude",
        requestedModel: "m1",
        asset: "skills/demo/SKILL.md",
        scenario: "happy",
      }),
    );
    await mkdir(join(withPrompt, "packets", "happy"), { recursive: true });
    await writeFile(
      join(withPrompt, "packets", "happy", "prompt.md"),
      "Header\n\nSub-scenarios under this heading:\n- s1: one\n- s2: two\n\nrest\n",
    );
    const cards = {
      claude: {
        happy: testScorecard({
          scenario: "happy",
          assertions: [{ id: "s1-a", text: "t", passed: true, evidence: "e" }],
        }),
      },
    };
    const forward = await present({
      cfg: config({ outputDir: withCard }),
      aggregateErr: new Error("aggregate interrupted"),
      resultsRoot: withPrompt,
      cards,
    });
    assert.ok(forward.includes("cards: 1/8 present\n"), forward);
    assert.ok(forward.includes("\nsub-scenario coverage\n"), forward);
    const swapped = await present({
      cfg: config({ outputDir: withPrompt }),
      aggregateErr: new Error("aggregate interrupted"),
      resultsRoot: withCard,
      cards,
    });
    assert.ok(swapped.includes("cards: 0/8 present\n"), swapped);
    assert.ok(!swapped.includes("sub-scenario coverage"), swapped);
  } finally {
    await rm(withCard, { recursive: true, force: true });
    await rm(withPrompt, { recursive: true, force: true });
  }
});

test("negative: the block's write is awaited before the classification is written", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cycle-run-await-"));
  try {
    await mkdir(join(dir, "packets", "happy"), { recursive: true });
    await writeFile(
      join(dir, "packets", "happy", "prompt.md"),
      "Header\n\nSub-scenarios under this heading:\n- s1: one\n- s2: two\n\nrest\n",
    );
    const chunks: { type: string; text: string }[] = [];
    let settle: () => void = () => {};
    let blockBegan: () => void = () => {};
    const began = new Promise<void>((resolve) => {
      blockBegan = resolve;
    });
    const writer: Writer = {
      write: (chunk) => {
        chunks.push({
          type: typeof chunk === "string" ? "string" : "bytes",
          text: Buffer.from(chunk).toString("utf8"),
        });
        if (typeof chunk !== "string") return undefined;
        blockBegan();
        return new Promise<void>((resolve) => {
          settle = resolve;
        });
      },
    };
    const done = presentCycleReport(
      writer,
      config({ providers: [{ name: "claude", model: "m1" }] }),
      [lane("claude")],
      classification("complete", false),
      null,
      null,
      null,
      dir,
      {
        claude: {
          happy: testScorecard({
            scenario: "happy",
            assertions: [
              { id: "s1-a", text: "t", passed: true, evidence: "e" },
            ],
          }),
        },
      },
    );
    await began;
    // Every head line was written before the block's write began.
    assert.deepEqual(
      chunks.map((c) => c.text),
      [
        "bank: demo structurally valid\n",
        "cards: 4/4 present\n",
        "claude/m1: passing\n",
        `\nsub-scenario coverage\n${"claude".padEnd(26)} happy 1/2\n`,
      ],
    );
    // The write stays pending across several turns of the event loop.
    for (let turn = 0; turn < 3; turn++)
      await new Promise<void>((resolve) => setImmediate(resolve));
    assert.ok(!chunks.some((c) => c.text.includes("classification:")));
    settle();
    await done;
    assert.deepEqual(
      chunks.slice(-2).map((c) => c.text),
      ["classification: complete\n", "retest: not-needed\n"],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("negative: a failure or warning of an unconfigured provider is not printed", async () => {
  const text = await present({
    cfg: config({ providers: [{ name: "claude", model: "m1" }] }),
    failures: [failure("gemini", "edge", "process", "exit 1")],
    warnings: [{ scenario: "happy", provider: "gemini", message: "slow" }],
  });
  assert.equal(
    text,
    [
      "bank: demo structurally valid",
      "cards: 0/4 present",
      "claude/m1: incomplete",
      "classification: complete",
      "retest: not-needed",
      "",
    ].join("\n"),
  );
});

test("negative: no providers prints cards 0/0 and no provider line", async () => {
  const text = await present({ cfg: config({ providers: [] }) });
  assert.equal(
    text,
    [
      "bank: demo structurally valid",
      "cards: 0/0 present",
      "classification: complete",
      "retest: not-needed",
      "",
    ].join("\n"),
  );
});

test("negative: exit codes follow the cycle status", () => {
  assert.equal(cycleExitCode("complete"), 0);
  assert.equal(cycleExitCode(""), 0);
  assert.equal(cycleExitCode("argument-rejected"), 2);
  assert.equal(cycleExitCode("preflight-rejected"), 3);
  assert.equal(cycleExitCode("incomplete"), 1);
});

test("negative: a defaulted output is reserved with a suffix and released only when empty", async () => {
  const parent = await mkdtemp(join(tmpdir(), "cycle-run-reserve-"));
  try {
    const base = join(parent, "evidence", "run");
    const first = config({ outputDir: base, outputDefaulted: true });
    const firstOut = sink();
    const releaseFirst = reserveCycleOutput(first, firstOut.writer);
    assert.equal(first.outputDir, base);
    assert.equal(firstOut.text(), `out: ${base}\n`);

    const second = config({ outputDir: base, outputDefaulted: true });
    const secondOut = sink();
    const releaseSecond = reserveCycleOutput(second, secondOut.writer);
    assert.equal(second.outputDir, `${base}-2`);
    assert.equal(secondOut.text(), `out: ${base}-2\n`);
    if (process.platform !== "win32")
      assert.equal(statSync(`${base}-2`).mode & 0o777, 0o700);

    await writeFile(join(base, "kept"), "x");
    releaseFirst();
    assert.ok(existsSync(join(base, "kept")));
    releaseSecond();
    assert.ok(!existsSync(`${base}-2`));
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test("negative: a chosen output is neither created nor printed", async () => {
  const parent = await mkdtemp(join(tmpdir(), "cycle-run-chosen-"));
  try {
    const chosen = join(parent, "chosen");
    const cfg = config({ outputDir: chosen });
    const out = sink();
    const release = reserveCycleOutput(cfg, out.writer);
    release();
    assert.equal(out.text(), "");
    assert.equal(cfg.outputDir, chosen);
    assert.ok(!existsSync(chosen));
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

function outcome(overrides: Partial<Outcome> = {}): Outcome {
  return {
    classification: classification("incomplete", false),
    status: "incomplete",
    err: null,
    diagnostics: null,
    report: null,
    failures: null,
    record: null,
    comparison: "",
    ...overrides,
  };
}

test("diagnostics go to stderr with the cycle prefix and a null report prints nothing", async () => {
  const produced = outcome({
    diagnostics: [new Error("a"), new Error("b")],
  });
  const stdout = sink();
  const stderr = sink();
  const signal = new AbortController().signal;
  const cfg = config();
  const env = { PATH: "p" };
  const deps = { reader: retainedRunReader };
  const seen: unknown[] = [];
  const returned = await runPresentedCycle(
    signal,
    cfg,
    stdout.writer,
    stderr.writer,
    deps,
    env,
    async (...args) => {
      seen.push(...args);
      return produced;
    },
  );
  assert.equal(returned, produced);
  assert.deepEqual(seen, [signal, cfg, deps, env]);
  assert.equal(seen[3], env);
  assert.equal(stderr.text(), "evals cycle: a\nevals cycle: b\n");
  assert.equal(stdout.text(), "");
});

test("a report is presented against the caller's results root, then a non-empty comparison", async () => {
  // Only the caller's root holds a packet prompt, so the coverage block
  // appears only when the prompts are read from there.
  const dir = await mkdtemp(join(tmpdir(), "cycle-run-caller-root-"));
  try {
    await mkdir(join(dir, "packets", "happy"), { recursive: true });
    await writeFile(
      join(dir, "packets", "happy", "prompt.md"),
      "Header\n\nSub-scenarios under this heading:\n- s1: one\n- s2: two\n\nrest\n",
    );
    const card = testScorecard({
      scenario: "happy",
      assertions: [{ id: "s1-a", text: "t", passed: true, evidence: '"e"' }],
    });
    const reported = config({ outputDir: join(dir, "elsewhere") });
    const produced = outcome({
      classification: classification("complete", false),
      status: "complete",
      report: {
        config: reported,
        lanes: [lane("claude"), lane("codex")],
        aggregateErr: null,
        warnings: null,
        cards: { claude: { happy: card } },
      },
      comparison: "improved",
    });
    const stdout = sink();
    const stderr = sink();
    await runPresentedCycle(
      new AbortController().signal,
      config({ outputDir: dir }),
      stdout.writer,
      stderr.writer,
      { reader: retainedRunReader },
      {},
      async () => produced,
    );
    assert.equal(stderr.text(), "");
    assert.equal(
      stdout.text(),
      [
        "bank: demo structurally valid",
        "cards: 8/8 present",
        "claude/m1: passing",
        "codex/m2: passing",
        "",
        "sub-scenario coverage",
        `${"claude".padEnd(26)} happy 1/2`,
        "classification: complete",
        "retest: not-needed",
        "comparison: improved",
        "",
      ].join("\n"),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

interface LaunchCall {
  signal: AbortSignal;
  selections: Selection[];
  packet: string;
  prompt: Uint8Array;
  timeout: bigint;
  present: string[];
}

function wiring(
  resultsDir: string,
  results: (selections: Selection[]) => {
    name: string;
    err: Error | null;
    warnings: string[];
  }[] = (selections) =>
    selections.map((s) => ({ name: s.name, err: null, warnings: [] })),
) {
  const env = { PATH: "fake-path" };
  const calls: LaunchCall[] = [];
  const preflightEnvs: unknown[] = [];
  const deps: CycleRunDependencies = {
    cleanupTimeout: 1_000_000_000n,
    env,
    preflight: (cfg, given): PreflightPlan => {
      preflightEnvs.push(given);
      return {
        config: cfg,
        runners: [
          { name: "claude", model: "m1", executable: "/bin/claude" },
          { name: "codex", model: "m2", executable: "/bin/codex" },
        ],
      };
    },
    launch: async (signal, selections, packet, prompt, timeout) => {
      const present = [];
      for (const s of selections)
        for (const suffix of [".stdout", ".stderr"])
          if (existsSync(join(resultsDir, s.name + suffix)))
            present.push(s.name + suffix);
      // The transport closes the streams; without it Windows cannot remove them.
      for (const s of selections) {
        if (s.stdout) closeSync(s.stdout.fd);
        if (s.stderr) closeSync(s.stderr.fd);
      }
      calls.push({
        signal,
        selections: [...selections],
        packet,
        prompt,
        timeout,
        present,
      });
      return results([...selections]).map((r) => ({ ...r, durationMs: 0 }));
    },
  };
  return { env, calls, preflightEnvs, deps };
}

function laneRequest(
  cfg: Config,
  resultsDir: string,
  captures = new Map<string, ArtifactLane>(),
): LaneRequest {
  return {
    config: cfg,
    configuration: "with_skill",
    scenario: "happy",
    packet: join(resultsDir, "packet"),
    resultsDir,
    expectedArtifactDeclarations: [],
    captures,
  };
}

test("the launch binds one selection per preflight runner and opens their streams first", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cycle-run-launch-"));
  try {
    const { env, calls, preflightEnvs, deps } = wiring(dir);
    const owned = cycleDependencies(deps);
    const cfg = config({ outputDir: dir, timeout: 7n });
    await owned.preflight!(cfg);
    assert.deepEqual(preflightEnvs, [env]);
    assert.equal(preflightEnvs[0], env);

    const stage: ArtifactStage = {
      declarations: [
        { turn: 1, source: "f", path: "outputs/o", assertion_id: "a" },
      ],
      records: [],
      totalBytes: { value: 0 },
    };
    const inputs = new Map([["f", new Uint8Array([9])]]);
    const capture = async () => {};
    const request = laneRequest(
      cfg,
      dir,
      new Map([["codex", { inputs, stage, capture }]]),
    );
    request.expectedArtifactDeclarations = stage.declarations!;
    const signal = new AbortController().signal;
    const attempts = await owned.launch!(signal, request);

    assert.equal(calls.length, 1);
    const call = calls[0]!;
    assert.equal(call.signal, signal);
    assert.equal(call.packet, request.packet);
    assert.equal(call.prompt.length, 0);
    assert.equal(call.timeout, 7n);
    assert.deepEqual(call.present, [
      "claude.stdout",
      "claude.stderr",
      "codex.stdout",
      "codex.stderr",
    ]);
    const [claude, codex] = call.selections;
    for (const [selection, name, model, executable] of [
      [claude, "claude", "m1", "/bin/claude"],
      [codex, "codex", "m2", "/bin/codex"],
    ] as const) {
      assert.equal(selection!.name, name);
      assert.equal(selection!.model, model);
      assert.equal(selection!.executable, executable);
      assert.equal(selection!.cleanupTimeout, 1_000_000_000n);
      assert.equal(selection!.env, env);
      assert.equal(selection!.configuration, "with_skill");
      assert.equal(selection!.inventory, null);
      assert.equal(selection!.expectedArtifactDeclarations, stage.declarations);
      assert.equal(selection!.publishCard, publishScorecard);
      assert.equal(selection!.publishGradedCard, publishGradedScorecard);
      assert.equal(selection!.scorecard, join(dir, `${name}.scorecard.json`));
    }
    assert.equal(claude!.artifactLifecycle, undefined);
    assert.equal(claude!.artifactInputs, undefined);
    assert.equal(claude!.artifacts, undefined);
    assert.equal(claude!.postExecution, undefined);
    assert.ok(codex!.artifactLifecycle);
    assert.equal(codex!.artifactLifecycle.inputs, inputs);
    assert.equal(codex!.artifactLifecycle.stage, stage);
    assert.equal(codex!.artifactLifecycle.capture, capture);
    assert.equal(codex!.artifactInputs, inputs);
    assert.equal(codex!.artifacts, stage);
    assert.equal(codex!.postExecution, capture);
    assert.deepEqual(attempts, [
      { provider: "claude", kind: "", err: null, warnings: [] },
      { provider: "codex", kind: "", err: null, warnings: [] },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("negative: an existing card refuses the launch before any provider starts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cycle-run-collide-"));
  try {
    const { calls, deps } = wiring(dir);
    const owned = cycleDependencies(deps);
    const cfg = config({ outputDir: dir });
    await owned.preflight!(cfg);
    const card = join(dir, "claude.scorecard.json");
    await writeFile(card, "{}");
    await assert.rejects(
      owned.launch!(new AbortController().signal, laneRequest(cfg, dir)),
      (error: Error) => error.message === `open ${card}: file exists`,
    );
    assert.equal(calls.length, 0);
    assert.deepEqual(await readdir(dir), ["claude.scorecard.json"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("negative: results become attempts with the failure kind of a classified error", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cycle-run-attempts-"));
  try {
    const timeout = new RunFailure("timeout", new Error("deadline"));
    const plain = new Error("unclassified");
    const { calls, deps } = wiring(dir, () => [
      { name: "claude", err: null, warnings: ["w1"] },
      { name: "codex", err: timeout, warnings: [] },
      { name: "copilot", err: plain, warnings: ["w2"] },
    ]);
    const owned = cycleDependencies(deps);
    const cfg = config({ outputDir: dir });
    await owned.preflight!(cfg);
    const attempts = await owned.launch!(
      new AbortController().signal,
      laneRequest(cfg, dir),
    );
    assert.deepEqual(
      calls[0]?.selections.map((s) => s.expectedArtifactDeclarations),
      [[], []],
    );
    assert.deepEqual(attempts, [
      { provider: "claude", kind: "", err: null, warnings: ["w1"] },
      { provider: "codex", kind: "timeout", err: timeout, warnings: [] },
      { provider: "copilot", kind: "", err: plain, warnings: ["w2"] },
    ]);
    assert.equal(attempts[1]!.err, timeout);
    assert.equal(attempts[2]!.err, plain);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("negative: the preflight closure passes the caller's environment and its refusal", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cycle-run-preflight-"));
  try {
    const { calls, deps } = wiring(dir);
    const before = cycleDependencies(deps);
    const cfg = config({ outputDir: dir });
    assert.deepEqual(
      await before.launch!(new AbortController().signal, laneRequest(cfg, dir)),
      [],
    );
    assert.deepEqual(calls[0]!.selections, []);
    assert.deepEqual(await readdir(dir), []);

    const refusal = new Error("refused");
    const seen: unknown[] = [];
    const refusing = cycleDependencies({
      ...deps,
      preflight: (_cfg, env) => {
        seen.push(env);
        throw refusal;
      },
    });
    await assert.rejects(
      refusing.preflight!(cfg),
      (error) => error === refusal,
    );
    assert.equal(seen[0], deps.env);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("injected packet builders replace the defaults and the readers are bound", () => {
  const legacy = async () => [];
  const controlled = async () => {
    throw new Error("unused");
  };
  const injected = cycleDependencies({
    cleanupTimeout: 0n,
    env: {},
    packetBuilders: { legacy, controlled },
  });
  assert.equal(injected.packetBuilder, legacy);
  assert.equal(injected.configurationPacketBuilder, controlled);
  assert.equal(injected.reader, retainedRunReader);
  assert.equal(typeof injected.validateManifest, "function");
  assert.equal(typeof injected.aggregateLoader, "function");
  assert.equal(injected.exportSymlink, undefined);

  const plain = cycleDependencies({ cleanupTimeout: 0n, env: {} });
  assert.equal(plain.packetBuilder, undefined);
  assert.equal(plain.configurationPacketBuilder, undefined);
});

test("cross-provider cycle checks the selected judge model and reserves both slots in stable order", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cross-cycle-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { deps, calls } = wiring(dir);
  const cfg = config({
    providers: [
      {
        name: "codex",
        model: "m",
        graderProvider: "agy",
        graderModel: "selected",
      },
    ],
  });
  deps.preflight = () => ({
    config: cfg,
    runners: [
      { ...cfg.providers[0]!, executable: "codex", graderExecutable: "agy" },
    ],
  });
  const owned = cycleDependencies(deps);
  await owned.preflight!(cfg);
  const req = laneRequest(cfg, dir);
  const events: string[] = [];
  req.acquireProviderSlot = async (name) => {
    events.push(name);
    return () => {
      events.push("-" + name);
    };
  };
  await owned.launch!(new AbortController().signal, req);
  const selection = calls[0]!.selections[0]!;
  closeSync(selection.readerLog!.fd);
  closeSync(selection.mcpConfig!.fd);
  const release = await selection.acquireProviderSlot!();
  release();
  assert.deepEqual(events, ["agy", "codex", "-codex", "-agy"]);
  await mkdir(join(dir, "happy"));
  const card = testScorecard({
    scenario: "happy",
    provider: "codex",
    requestedModel: "m",
    graderModel: "different",
    grading: {
      method: "separate-provider-v1",
      subject: { provider: "codex", requested_model: "m" },
      grader: { provider: "agy", requested_model: "different" },
    },
  });
  await writeScorecardFile(join(dir, "happy", "codex.scorecard.json"), card);
  const { leaf } = await owned.aggregateLoader!(
    dir,
    ["happy"],
    ["codex"],
    card.asset,
  );
  assert.equal(leaf.Lanes[0]!.N, 0);
  assert.match(leaf.Lanes[0]!.Diagnostics![0]!, /grader_model mismatch/);
});
