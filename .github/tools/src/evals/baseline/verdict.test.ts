import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { formatSubjectInput, subjectInputPath } from "../bank/subject-input.ts";
import { deriveSubjectInput } from "../bank/subject-migration.ts";
import { cycleDependencies, presentCycleReport } from "../cli/cycle-run.ts";
import { attemptCalls, scenarios } from "../cli/verbs/testing/cycle.ts";
import {
  chainCriterion,
  chainSkills,
  writeChainFixture,
  writeStoredBaseline,
} from "../compare/baseline/chain-fixture.ts";
import { createSandbox, type Sandbox } from "../compare/fixture.ts";
import { separateGradingEnv } from "../compare/provider/responders.ts";
import { runWithShimLifecycle } from "../compare/provider/shim-lifecycle.ts";
import { shimServices } from "../compare/provider/shim-services.ts";
import { ownerUnavailable } from "../compare/testing/owner.ts";
import { canonicalTmpdir } from "../compare/testing/tmp.ts";
import type {
  Config,
  Failure,
  Outcome,
  Report,
  Warning,
} from "../cycle/config.ts";
import { run } from "../cycle/run.ts";
import type { Lane } from "../results/aggregate.ts";
import type { Scorecard } from "../results/scorecard.ts";
import { testScorecard, writeScorecardFile } from "../results/testing.ts";
import { serializeVerdict } from "./verdict.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const testdata = fileURLToPath(new URL("./fixtures/", import.meta.url));
const temps: string[] = [];
const sandboxes: Sandbox[] = [];
after(() => {
  for (const sandbox of sandboxes) sandbox.dispose();
  for (const dir of temps)
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

function tempDir(): string {
  const dir = mkdtempSync(join(canonicalTmpdir(), "agentics-verdict-"));
  temps.push(dir);
  return dir;
}

function config(overrides: Partial<Config> = {}): Config {
  return {
    repoRoot: "",
    skill: "intent",
    providers: [{ name: "copilot", model: "m" }],
    // A directory that does not exist reads no prompt.
    outputDir: join(tempDir(), "missing"),
    timeout: 900_000_000_000n,
    baseline: "",
    baselineSet: false,
    ref: "",
    outputDefaulted: false,
    ...overrides,
  };
}

function lane(overrides: Partial<Lane>): Lane {
  return {
    Provider: "copilot",
    N: 4,
    Verdict: "passing",
    Missing: null,
    Diagnostics: null,
    ...overrides,
  } as Lane;
}

function outcome(
  report: Partial<Report> | null,
  extra: {
    failures?: Failure[] | null;
    retest?: boolean;
    status?: string;
  } = {},
): Outcome {
  return {
    classification: {
      Status: extra.status ?? "passing",
      Reason: "",
      RetestRecommended: extra.retest ?? false,
    },
    status: "complete",
    err: null,
    diagnostics: null,
    report:
      report === null
        ? null
        : {
            config: config(),
            lanes: null,
            aggregateErr: null,
            warnings: null,
            cards: null,
            ...report,
          },
    failures: extra.failures ?? null,
    record: null,
    comparison: "",
  };
}

function failure(
  scenario: string,
  kind: Failure["kind"],
  err: Error | null,
  provider = "copilot",
): Failure {
  return { scenario, configuration: "", provider, kind, err };
}

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("utf8");

test("no report: the empty byte array", async () => {
  const bytes = await serializeVerdict(outcome(null));
  assert.ok(bytes instanceof Uint8Array);
  assert.equal(bytes.length, 0);
});

test("negative: the retest line is written", async () => {
  const head =
    "bank: intent structurally valid\ncards: 4/4 present\ncopilot/m: passing\nclassification: passing\n";
  assert.equal(
    text(
      await serializeVerdict(outcome({ lanes: [lane({})] }, { retest: true })),
    ),
    head + "retest: recommended\n",
  );
  assert.equal(
    text(
      await serializeVerdict(outcome({ lanes: [lane({})] }, { retest: false })),
    ),
    head + "retest: not-needed\n",
  );
});

test("negative: a lane verdict needs four cards, nothing missing and a passing or needs-revision verdict", async () => {
  const providers = [
    { name: "a", model: "m" },
    { name: "b", model: "m" },
    { name: "c", model: "m" },
    { name: "d", model: "m" },
    { name: "e", model: "m" },
  ];
  const bytes = await serializeVerdict(
    outcome({
      config: config({ providers }),
      lanes: [
        lane({ Provider: "a", Verdict: "needs-revision" }),
        lane({ Provider: "b", N: 3 }),
        lane({ Provider: "c", Missing: ["edge"] }),
        lane({ Provider: "d", Verdict: "error" }),
      ],
    }),
  );
  assert.equal(
    text(bytes),
    "bank: intent structurally valid\ncards: 15/20 present\na/m: needs-revision\nb/m: incomplete\nc/m: incomplete\nd/m: incomplete\ne/m: incomplete\nclassification: passing\nretest: not-needed\n",
  );
});

test("negative: a report with aggregateErr set: the lanes are ignored and the cards are counted", async () => {
  const dir = tempDir();
  mkdirSync(join(dir, "happy"));
  await writeScorecardFile(
    join(dir, "happy", "copilot.scorecard.json"),
    testScorecard({
      provider: "copilot",
      requestedModel: "m",
      asset: "skills/intent/SKILL.md",
      scenario: "happy",
    }),
  );
  const bytes = await serializeVerdict(
    outcome(
      {
        config: config({ outputDir: dir }),
        lanes: [lane({ Diagnostics: ["edge: card unreadable"] })],
        aggregateErr: new Error("load cards: interrupted"),
      },
      { status: "incomplete" },
    ),
  );
  assert.equal(
    text(bytes),
    "aggregate: load cards: interrupted\nedge: card unreadable\nbank: intent structurally valid\ncards: 1/4 present\ncopilot/m: incomplete\nclassification: incomplete\nretest: not-needed\n",
  );
});

test("lane diagnostics print before the bank line without an aggregate error", async () => {
  const bytes = await serializeVerdict(
    outcome({ lanes: [lane({ Diagnostics: ["first", "second"] })] }),
  );
  assert.equal(
    text(bytes),
    "first\nsecond\nbank: intent structurally valid\ncards: 4/4 present\ncopilot/m: passing\nclassification: passing\nretest: not-needed\n",
  );
});

test("negative: a failure without an error prints an empty message", async () => {
  const bytes = await serializeVerdict(
    outcome({}, { failures: [failure("happy", "", null)] }),
  );
  assert.equal(
    text(bytes),
    "bank: intent structurally valid\ncards: 0/4 present\ncopilot/m: incomplete\n  happy: failed: unknown: \nclassification: passing\nretest: not-needed\n",
  );
});

test("negative: whitespace is Go's", async () => {
  // U+0085 is a Go space; U+FEFF is not, although JavaScript's \s matches it.
  const bytes = await serializeVerdict(
    outcome(
      {},
      {
        failures: [
          failure(
            "happy",
            "scorecard",
            new Error(" a\t  b\n\u0085c\ufeffd \u2028"),
          ),
        ],
      },
    ),
  );
  assert.equal(
    text(bytes),
    "bank: intent structurally valid\ncards: 0/4 present\ncopilot/m: incomplete\n  happy: failed: scorecard: a b c\ufeffd\nclassification: passing\nretest: not-needed\n",
  );
});

test("negative: the model and warnings are escaped, failure text and provider names are not", async () => {
  const bytes = await serializeVerdict(
    outcome(
      {
        config: config({
          providers: [{ name: "copilot", model: "m\u001b1" }],
        }),
        warnings: [
          { scenario: "edge", provider: "copilot", message: "w\u0085x" },
          { scenario: "edge", provider: "other", message: "skipped" },
          { scenario: "adversarial", provider: "copilot", message: "y\u007fz" },
        ] satisfies Warning[],
      },
      {
        failures: [
          failure("happy", "timeout", new Error("e\u001bf")),
          failure("edge", "timeout", new Error("not this lane"), "other"),
        ],
      },
    ),
  );
  assert.equal(
    text(bytes),
    "bank: intent structurally valid\ncards: 0/4 present\ncopilot/m\\x1b1: incomplete\n  happy: failed: timeout: e\u001bf\n  edge: warning: w\\u0085x\n  adversarial: warning: y\\x7fz\nclassification: passing\nretest: not-needed\n",
  );
});

function coverageCard(provider: string, covered: string[]): Scorecard {
  return testScorecard({
    provider,
    asset: "skills/intent/SKILL.md",
    scenario: "happy",
    assertions: covered.map((id) => ({
      id,
      text: "t",
      passed: true,
      evidence: "e",
    })),
  });
}

test("negative: coverage rows pad by runes", async () => {
  const dir = tempDir();
  mkdirSync(join(dir, "packets", "happy"), { recursive: true });
  writeFileSync(
    join(dir, "packets", "happy", "prompt.md"),
    "# Prompt\n\nSub-scenarios under this heading:\n- s0: lead\n- s1: A\n- s2: B\n",
  );
  const astral = "p\u{1f600}";
  const accented = "café";
  const long = "abcdefghijklmnopqrstuvwxyz0123";
  assert.equal(long.length, 30);
  const providers = [astral, accented, long].map((name) => ({
    name,
    model: "m",
  }));
  const bytes = await serializeVerdict(
    outcome({
      config: config({ outputDir: dir, providers }),
      cards: {
        [astral]: { happy: coverageCard(astral, ["s1-a"]) },
        [accented]: { happy: coverageCard(accented, ["s0-a", "s2-b"]) },
        [long]: { happy: coverageCard(long, []) },
      },
    }),
  );
  const lines = text(bytes).split("\n");
  const block = lines.indexOf("sub-scenario coverage");
  assert.ok(block > 0, "coverage block present");
  assert.equal(lines[block - 1], "");
  assert.equal(
    lines[block + 1],
    astral + " ".repeat(24) + " happy 1/3",
    "coverage row width",
  );
  assert.equal(
    lines[block + 2],
    accented + " ".repeat(22) + " happy 2/3",
    "coverage row width",
  );
  assert.equal(lines[block + 3], long + " happy 0/3", "coverage row width");
  assert.equal(lines[block + 4], "classification: passing");
});

test("coverage counts explicit ids the pinned bank declares per sub-scenario", async () => {
  const dir = tempDir();
  mkdirSync(join(dir, "packets", "happy", "_eval"), { recursive: true });
  writeFileSync(
    join(dir, "packets", "happy", "prompt.md"),
    "Pinned scenario bank: _eval/bank.md\n\nSub-scenarios under this heading:\n- s0: lead\n- s1: A\n- s2: B\n",
  );
  writeFileSync(
    join(dir, "packets", "happy", "_eval", "bank.md"),
    "## happy\n\nLead.\n\nAssertions:\n\n- **L-1:** lead\n\n### A\n\nAssertions:\n\n- **A-1:** a\n\n### B\n\nAssertions:\n\n- **B-1:** b\n",
  );
  const bytes = await serializeVerdict(
    outcome({
      config: config({
        outputDir: dir,
        providers: [{ name: "p", model: "m" }],
      }),
      cards: { p: { happy: coverageCard("p", ["L-1", "B-1"]) } },
    }),
  );
  assert.ok(
    text(bytes).includes(
      `\nsub-scenario coverage\n${"p".padEnd(26)} happy 2/3\n`,
    ),
    text(bytes),
  );
});

/**
 * Serializes the outcome as the stored verdict and prints it as the cycle
 * report, requires equal bytes, and returns the text.
 */
async function verdictAndReport(built: Outcome): Promise<string> {
  const chunks: Buffer[] = [];
  const report = built.report!;
  await presentCycleReport(
    { write: (chunk) => chunks.push(Buffer.from(chunk)) },
    report.config,
    report.lanes,
    built.classification,
    report.aggregateErr,
    built.failures,
    report.warnings,
    report.config.outputDir,
    report.cards,
  );
  const printed = Buffer.concat(chunks).toString("latin1");
  const stored = Buffer.from(await serializeVerdict(built)).toString("latin1");
  assert.equal(stored, printed, "the verdict and the cycle report agree");
  return stored;
}

/** The coverage block of a report, or null when it has none. */
function coverageBlock(out: string): string | null {
  const at = out.indexOf("\nsub-scenario coverage\n");
  if (at === -1) return null;
  return out.slice(at, out.indexOf("classification:", at));
}

function scenarioCard(
  provider: string,
  scenario: string,
  covered: string[],
): Scorecard {
  return testScorecard({
    provider,
    asset: "skills/intent/SKILL.md",
    scenario,
    assertions: covered.map((id) => ({
      id,
      text: "t",
      passed: true,
      evidence: "e",
    })),
  });
}

/** A buffer of exactly `size` bytes: `head`, then filler on its own last line. */
function padded(head: string, size: number): Buffer {
  const start = Buffer.from(head);
  return Buffer.concat([start, Buffer.alloc(size - start.length, 0x78)]);
}

const coverageListing =
  "Sub-scenarios under this heading:\n- s1: one\n- s2: two\n\n";

test("a prompt of exactly the bound is read and one byte over is not", async () => {
  const bound = 1 << 20;
  const over = padded(coverageListing, bound + 1);
  assert.equal(over.length, 1048577);
  const at = over.subarray(0, bound);
  assert.equal(at.length, 1048576);
  const coverage = async (prompt: Buffer) => {
    const dir = tempDir();
    mkdirSync(join(dir, "packets", "happy"), { recursive: true });
    mkdirSync(join(dir, "packets", "edge"), { recursive: true });
    writeFileSync(join(dir, "packets", "happy", "prompt.md"), prompt);
    writeFileSync(join(dir, "packets", "edge", "prompt.md"), coverageListing);
    return coverageBlock(
      await verdictAndReport(
        outcome({
          config: config({
            outputDir: dir,
            providers: [{ name: "p", model: "m" }],
          }),
          cards: {
            p: {
              happy: scenarioCard("p", "happy", []),
              edge: scenarioCard("p", "edge", []),
            },
          },
        }),
      ),
    );
  };
  assert.equal(
    await coverage(at),
    `\nsub-scenario coverage\n${"p".padEnd(26)} happy 0/2  edge 0/2\n`,
  );
  assert.equal(
    await coverage(over),
    `\nsub-scenario coverage\n${"p".padEnd(26)} edge 0/2\n`,
  );
});

test("negative: an oversize pinned bank counts prefixes only", async () => {
  const bound = 1 << 20;
  const head =
    "# Docs\n\n## happy\n\n### Build\n\nAssertions:\n\n- **DOCS-B1:** one\n- **DOCS-B2:** two\n\n" +
    "### Questions\n\nAssertions:\n\n- **Q629-DOCS-1:** asks\n\n" +
    "### Refresh\n\nAssertions:\n\n- **DOCS-G1:** refreshes\n";
  const over = padded(head, bound + 1);
  const at = over.subarray(0, bound);
  const coverage = async (bank: Buffer) => {
    const dir = tempDir();
    mkdirSync(join(dir, "packets", "happy", "_eval"), { recursive: true });
    writeFileSync(
      join(dir, "packets", "happy", "prompt.md"),
      "Pinned scenario bank: _eval/bank.md\nScenario heading: happy\n\n" +
        "Sub-scenarios under this heading:\n- s1: Build\n- s2: Questions\n- s3: Refresh\n\nrest\n",
    );
    writeFileSync(join(dir, "packets", "happy", "_eval", "bank.md"), bank);
    return coverageBlock(
      await verdictAndReport(
        outcome({
          config: config({
            outputDir: dir,
            providers: [{ name: "p", model: "m" }],
          }),
          cards: {
            p: {
              happy: scenarioCard("p", "happy", [
                "DOCS-B2",
                "Q629-DOCS-1",
                "s3-x",
              ]),
            },
          },
        }),
      ),
    );
  };
  assert.equal(
    await coverage(at),
    `\nsub-scenario coverage\n${"p".padEnd(26)} happy 3/3\n`,
  );
  assert.equal(
    await coverage(over),
    `\nsub-scenario coverage\n${"p".padEnd(26)} happy 1/3\n`,
  );
});

test("negative: a pinned bank path that leaves the packet folder declares nothing", async () => {
  const bank =
    "## happy\n\n### Build\n\nAssertions:\n\n- **DOCS-B1:** one\n- **DOCS-B2:** two\n";
  const coverage = async (pinned: string) => {
    const dir = tempDir();
    mkdirSync(join(dir, "packets", "happy", "_eval"), { recursive: true });
    mkdirSync(join(dir, "packets", "edge", "_eval"), { recursive: true });
    writeFileSync(
      join(dir, "packets", "happy", "prompt.md"),
      `Pinned scenario bank: ${pinned}\n\n` +
        "Sub-scenarios under this heading:\n- s1: Build\n\nrest\n",
    );
    writeFileSync(join(dir, "packets", "happy", "_eval", "bank.md"), bank);
    writeFileSync(join(dir, "packets", "edge", "_eval", "bank.md"), bank);
    return coverageBlock(
      await verdictAndReport(
        outcome({
          config: config({
            outputDir: dir,
            providers: [{ name: "p", model: "m" }],
          }),
          cards: { p: { happy: scenarioCard("p", "happy", ["DOCS-B2"]) } },
        }),
      ),
    );
  };
  assert.equal(
    await coverage("_eval/bank.md"),
    `\nsub-scenario coverage\n${"p".padEnd(26)} happy 1/1\n`,
  );
  assert.equal(
    await coverage("../edge/_eval/bank.md"),
    `\nsub-scenario coverage\n${"p".padEnd(26)} happy 0/1\n`,
  );
});

test("the coverage rows follow the configured providers", async () => {
  const dir = tempDir();
  mkdirSync(join(dir, "packets", "happy"), { recursive: true });
  writeFileSync(join(dir, "packets", "happy", "prompt.md"), coverageListing);
  const providers = ["b", "a", "c"].map((name) => ({ name, model: "m" }));
  const out = await verdictAndReport(
    outcome({
      config: config({ outputDir: dir, providers }),
      // c has no card, so it has no row.
      cards: {
        a: { happy: scenarioCard("a", "happy", ["s1-x"]) },
        b: { happy: scenarioCard("b", "happy", []) },
      },
    }),
  );
  assert.equal(
    coverageBlock(out),
    `\nsub-scenario coverage\n${"b".padEnd(26)} happy 0/2\n${"a".padEnd(26)} happy 1/2\n`,
  );
});

test("negative: an output directory that will not open gives no block", async () => {
  const dir = tempDir();
  const missing = join(dir, "absent");
  const out = await verdictAndReport(
    outcome({
      config: config({
        outputDir: missing,
        providers: [{ name: "p", model: "m" }],
      }),
      cards: { p: { happy: scenarioCard("p", "happy", ["s1-x"]) } },
    }),
  );
  assert.equal(coverageBlock(out), null);
  assert.ok(!out.includes("sub-scenario coverage"));
  assert.ok(out.includes("p/m: incomplete\nclassification: passing\n"), out);
});

test("negative: an unreadable prompt contributes no ids and does not hide another scenario", async () => {
  const dir = tempDir();
  // A directory where the prompt should be a file: present, but unreadable.
  mkdirSync(join(dir, "packets", "happy", "prompt.md"), { recursive: true });
  mkdirSync(join(dir, "packets", "edge"), { recursive: true });
  writeFileSync(join(dir, "packets", "edge", "prompt.md"), coverageListing);
  const out = await verdictAndReport(
    outcome({
      config: config({
        outputDir: dir,
        providers: [{ name: "p", model: "m" }],
      }),
      cards: {
        p: {
          happy: scenarioCard("p", "happy", ["s1-x"]),
          edge: scenarioCard("p", "edge", ["s2-x"]),
        },
      },
    }),
  );
  assert.equal(
    coverageBlock(out),
    `\nsub-scenario coverage\n${"p".padEnd(26)} edge 1/2\n`,
  );
});

test("negative: no prompt and no cards: the coverage block is absent", async () => {
  const dir = tempDir();
  const bytes = await serializeVerdict(
    outcome({ config: config({ outputDir: dir }), lanes: [lane({})] }),
  );
  assert.equal(
    text(bytes),
    "bank: intent structurally valid\ncards: 4/4 present\ncopilot/m: passing\nclassification: passing\nretest: not-needed\n",
  );
});

test("a prompt without a card adds no coverage row", async () => {
  const dir = tempDir();
  mkdirSync(join(dir, "packets", "happy"), { recursive: true });
  writeFileSync(
    join(dir, "packets", "happy", "prompt.md"),
    "Sub-scenarios under this heading:\n- s0: lead\n",
  );
  const bytes = await serializeVerdict(
    outcome({ config: config({ outputDir: dir }), lanes: [lane({})] }),
  );
  assert.ok(!text(bytes).includes("sub-scenario coverage"));
});

test("a lane of an unconfigured provider adds diagnostics and nothing else", async () => {
  const out = await verdictAndReport(
    outcome({
      lanes: [lane({ Provider: "other", Diagnostics: ["other: unreadable"] })],
    }),
  );
  assert.equal(
    out,
    "other: unreadable\nbank: intent structurally valid\ncards: 0/4 present\ncopilot/m: incomplete\nclassification: passing\nretest: not-needed\n",
  );
  assert.ok(!out.includes("other/"), "no verdict line for the lane");
});

test("negative: no providers prints cards 0/0", async () => {
  const out = await verdictAndReport(
    outcome({ config: config({ providers: [] }), lanes: [lane({})] }),
  );
  assert.equal(
    out,
    "bank: intent structurally valid\ncards: 0/0 present\nclassification: passing\nretest: not-needed\n",
  );
});

test("an invalid-byte marker in a diagnostic and a failure message prints the same bytes in both", async () => {
  // A lone \udc80 stands for the invalid byte 0x80; the report is compared
  // as latin1, so that byte reads back as U+0080.
  const out = await verdictAndReport(
    outcome(
      { lanes: [lane({ Diagnostics: ["d\udc80x"] })] },
      { failures: [failure("happy", "scorecard", new Error("f\udc80g"))] },
    ),
  );
  assert.equal(
    out,
    "d\u0080x\nbank: intent structurally valid\ncards: 4/4 present\ncopilot/m: passing\n  happy: failed: scorecard: f\u0080g\nclassification: passing\nretest: not-needed\n",
  );
  const bytes = Buffer.from(out, "latin1");
  assert.equal(bytes.indexOf(0x80), 1, "the byte 0x80 follows the d");
  assert.equal(bytes.includes(Buffer.from([0xef, 0xbf, 0xbd])), false);
});

/** The chunks the cycle printer writes for the outcome, string or bytes as written. */
async function reportChunks(built: Outcome): Promise<(string | Uint8Array)[]> {
  const chunks: (string | Uint8Array)[] = [];
  const report = built.report!;
  await presentCycleReport(
    { write: (chunk) => chunks.push(chunk) },
    report.config,
    report.lanes,
    built.classification,
    report.aggregateErr,
    built.failures,
    report.warnings,
    report.config.outputDir,
    report.cards,
  );
  return chunks;
}

test("negative: a failure with no error is empty in the verdict and null in the report, and nothing else differs", async () => {
  const built = outcome({}, { failures: [failure("happy", "", null)] });
  const stored = Buffer.from(await serializeVerdict(built)).toString("latin1");
  const printed = Buffer.concat(
    (await reportChunks(built)).map((chunk) => Buffer.from(chunk)),
  ).toString("latin1");
  const verdictLine = "  happy: failed: unknown: \n";
  const reportLine = "  happy: failed: unknown: null\n";
  assert.ok(stored.includes(verdictLine), stored);
  assert.ok(printed.includes(reportLine), printed);
  assert.equal(
    stored.replace(verdictLine, ""),
    printed.replace(reportLine, ""),
  );
  assert.equal(
    stored,
    "bank: intent structurally valid\ncards: 0/4 present\ncopilot/m: incomplete\n  happy: failed: unknown: \nclassification: passing\nretest: not-needed\n",
  );
});

test("negative: a provider name with an invalid-byte marker is encoded in the verdict's block and written as a string by the report", async () => {
  const name = "p\udc80";
  const dir = tempDir();
  mkdirSync(join(dir, "packets", "happy"), { recursive: true });
  writeFileSync(join(dir, "packets", "happy", "prompt.md"), coverageListing);
  const built = outcome({
    config: config({
      outputDir: dir,
      providers: [{ name, model: "m" }],
    }),
    cards: { [name]: { happy: scenarioCard(name, "happy", ["s1-x"]) } },
  });
  const stored = Buffer.from(await serializeVerdict(built)).toString("latin1");
  const chunks = await reportChunks(built);

  const row = `p\u0080${" ".repeat(24)} happy 1/2\n`;
  assert.ok(
    stored.includes(`\nsub-scenario coverage\n${row}`),
    "the verdict's row carries the byte 0x80",
  );
  const strings = chunks.filter(
    (chunk): chunk is string => typeof chunk === "string",
  );
  assert.deepEqual(strings, [
    `\nsub-scenario coverage\np\udc80${" ".repeat(24)} happy 1/2\n`,
  ]);
  assert.equal(
    strings[0]!.charCodeAt("\nsub-scenario coverage\np".length),
    0xdc80,
  );

  // Every other line is equal: the report's string chunk is replaced by the
  // block the verdict holds, and the other chunks are bytes already.
  const printed = chunks
    .map((chunk) =>
      typeof chunk === "string"
        ? chunk.replace(`p\udc80${" ".repeat(24)} happy 1/2\n`, "")
        : Buffer.from(chunk).toString("latin1"),
    )
    .join("");
  assert.equal(stored.replace(row, ""), printed);
});

test("serializeVerdict matches the cycle printer when every failure has an error", async () => {
  const dir = tempDir();
  mkdirSync(join(dir, "packets", "happy"), { recursive: true });
  writeFileSync(
    join(dir, "packets", "happy", "prompt.md"),
    "Sub-scenarios under this heading:\n- s0: lead\n- s1: A\n",
  );
  const built = outcome(
    {
      config: config({
        outputDir: dir,
        providers: [{ name: "copilot", model: "m\u0007" }],
      }),
      lanes: [lane({ Diagnostics: ["d"], Missing: ["edge"] })],
      warnings: [{ scenario: "edge", provider: "copilot", message: "w\tx" }],
      cards: { copilot: { happy: coverageCard("copilot", ["s1-a"]) } },
    },
    {
      failures: [failure("edge", "scorecard", new Error("bad\n  card"))],
      retest: true,
    },
  );
  const chunks: Buffer[] = [];
  const report = built.report!;
  await presentCycleReport(
    { write: (chunk) => chunks.push(Buffer.from(chunk)) },
    report.config,
    report.lanes,
    built.classification,
    report.aggregateErr,
    built.failures,
    report.warnings,
    report.config.outputDir,
    report.cards,
  );
  assert.equal(
    Buffer.from(await serializeVerdict(built)).toString("latin1"),
    Buffer.concat(chunks).toString("latin1"),
  );
});

test("the stored baseline has one passing lane per verdict and the 4.0 criterion", () => {
  const dir = tempDir();
  writeStoredBaseline(dir, { model: "gpt-x" });
  assert.deepEqual(chainSkills, ["intent", "spec", "decompose", "execute"]);
  assert.equal(chainCriterion, "routing_accuracy");
  const lanePattern = /^[^ ]+\/[^ ]+: /;
  for (const skill of chainSkills) {
    const verdict = readFileSync(join(dir, `${skill}.verdict.txt`), "utf8");
    assert.deepEqual(
      verdict.split("\n").filter((line) => lanePattern.test(line)),
      ["copilot/gpt-x: passing"],
    );
    assert.deepEqual(readdirSync(join(dir, skill)).sort(), [
      "adversarial",
      "edge",
      "happy",
      "routing_boundary",
    ]);
    for (const scenario of readdirSync(join(dir, skill))) {
      const card = readFileSync(
        join(dir, skill, scenario, "copilot.scorecard.json"),
        "utf8",
      );
      const parsed = JSON.parse(card);
      assert.equal(parsed.provider, "copilot");
      assert.equal(parsed.requested_model, "gpt-x");
      assert.equal(parsed.asset, `skills/${skill}/SKILL.md`);
      assert.equal(parsed.scenario, scenario);
      assert.equal(Object.keys(parsed.scores).length, 6);
      const stored = skill === "intent" && scenario === "happy";
      assert.equal(card.includes(`"${chainCriterion}":4.0`), stored);
      for (const [criterion, value] of Object.entries(parsed.scores))
        assert.equal(
          value,
          stored && criterion === chainCriterion ? 4 : 5,
          `${skill}/${scenario}/${criterion}`,
        );
    }
  }
});

const cyclesFast =
  process.platform !== "win32" || Boolean(process.env.AGENTICS_EVALS_SLOW);
// A real Copilot cycle stages a subject and a grader per scenario on Windows.
const goldenBudgetMs = 1_800_000;
const slow = {
  timeout: goldenBudgetMs + 300_000,
  skip:
    ownerUnavailable ||
    (!cyclesFast &&
      "a full cycle takes minutes on Windows (AGENTICS_EVALS_SLOW=1)"),
};

async function cycleVerdict(mode: string): Promise<Uint8Array> {
  const box = createSandbox();
  sandboxes.push(box);
  writeChainFixture({ sandbox: box, repoRoot });
  const bank = ".github/evals/skills/intent.md";
  box.write(
    subjectInputPath(bank),
    formatSubjectInput(deriveSubjectInput(box.read(bank).toString())),
  );
  const service = await shimServices({
    lanes: ["copilot"],
    mode,
    env: separateGradingEnv,
    scenarioTimeoutMs: goldenBudgetMs,
  })({ sandbox: box, repoRoot });
  let bytes: Uint8Array = new Uint8Array(0);
  const { records } = await runWithShimLifecycle(service, async (acquired) => {
    const env = acquired.env!;
    const result = await run(
      AbortSignal.timeout(goldenBudgetMs),
      {
        repoRoot: box.root,
        skill: "intent",
        providers: [{ name: "copilot", model: "m" }],
        outputDir: join(tempDir(), "intent"),
        timeout: 900_000_000_000n,
        baseline: "",
        baselineSet: false,
        ref: "",
        outputDefaulted: false,
        // The goldens hold single-shot diagnostics, which name no chunk.
        subScenarioChunkSize: 0,
      },
      cycleDependencies({ cleanupTimeout: 0n, env }),
      env,
    );
    bytes = await serializeVerdict(result);
  });
  const attempts = attemptCalls(records, true);
  assert.deepEqual(
    attempts.map(({ subject }) => subject.scenario).sort(),
    [...scenarios].sort(),
  );
  for (const { subject } of attempts) {
    assert.equal(subject.lane, "copilot");
    assert.equal(subject.asset, "skills/intent/SKILL.md");
    assert.equal(subject.configuration, "with_skill");
  }
  return bytes;
}

for (const [mode, golden] of [
  ["ok", "passing.verdict.txt"],
  ["bad-card", "failed.verdict.txt"],
] as const)
  test(
    `the chain fixture's ${mode} cycle matches ${golden}${mode === "bad-card" ? " with grader diagnostics" : " byte for byte"}`,
    slow,
    async () => {
      const historical = readFileSync(join(testdata, golden), "latin1");
      const expected =
        mode === "bad-card"
          ? historical.replaceAll(
              /^  \S+: failed: scorecard: (?=invalid scorecard: )/gm,
              "$&grader: ",
            )
          : historical;
      assert.equal(
        Buffer.from(await cycleVerdict(mode)).toString("latin1"),
        expected,
      );
    },
  );
