import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { publishScorecard } from "../cli/publish-scorecard.ts";
import { encodeVendorOutput } from "../compare/shims/vendor-output.ts";
import {
  ErrQuoteAbsent,
  InventoryError,
  type Artifact,
  type Case,
} from "../evidence/bindings.ts";
import { digest } from "../evidence/validate.ts";
import {
  ProviderTransportError,
  type ProviderRequest,
  type ProviderResult,
} from "../provider/types.ts";
import { AssetKind, MaxNormalizedScorecardBytes } from "../results/kind.ts";
import { parseStoredScorecard } from "../results/scorecard-parse.ts";
import {
  marshalNormalizedScorecard,
  type Scorecard,
} from "../results/scorecard.ts";
import { uniformScores } from "../results/testing.ts";
import type { SelectionRequest } from "../run/run.ts";
import type { ArtifactStage, InputReader } from "./artifacts.ts";
import {
  readObservationFailure,
  regradable,
  run,
  setAsideRefusedGrade,
} from "./run.ts";
import type { Selection } from "./stage.ts";

const win32 = process.platform === "win32";
const missing = win32
  ? "The system cannot find the file specified."
  : "no such file or directory";
const second = 1_000_000_000n;
const asset = "skills/x/SKILL.md";
const rubricText = "RUBRIC-MARKER: weigh the delivered result\n";
const bankText = "BANK-MARKER\n- A1: frozen\n";
const assertionText = "ASSERTION-MARKER the answer names the file";
const schemaText = '{"type":"object","title":"SCHEMA-MARKER"}';

function bytes(text: string): Buffer {
  return Buffer.from(text);
}

function testCase(extra: Partial<Case> = {}): Case {
  return {
    version: 1,
    asset,
    scenario: "happy",
    bank_sha256: "b".repeat(64),
    files: ["a.txt", "docs/guide.md"],
    turns: ["first question", "second <question>"],
    assertions: [{ id: "A1", text: assertionText }],
    ...extra,
  };
}

const inputFiles = (): Map<string, Buffer> =>
  new Map([
    ["a.txt", bytes("alpha\n")],
    ["docs/guide.md", bytes("guide\n")],
  ]);

function citation(turn: number, quote: string): Record<string, unknown> {
  return { turn, quote, reason: "it says so", actions: [] };
}

/** A grader reply for `c`; `extra` replaces whole members. */
function cardText(
  c: Case,
  provider: string,
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    provider,
    model: "reported-model",
    asset: c.asset,
    scenario: c.scenario,
    assertions: (c.assertions ?? []).map((a) => ({
      id: a.id,
      text: a.text,
      passed: true,
      evidence: citation(1, "first answer"),
    })),
    scores: uniformScores(),
    evidence: ["graded the transcript"],
    highest_risk: "risk",
    top_fix: "fix",
    recommendation: "retest-as-is",
    ...extra,
  });
}

function listing(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(directory, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join("/"),
    )
    .sort();
}

interface Call {
  /** The stage name, taken from the retained stdout file. */
  stage: string;
  grader: boolean;
  directory: string;
  /** Files in the stage's tree when the provider started, slash-separated. */
  files: string[];
  prompt: string;
  /** Names in the output directory when the provider started. */
  retained: string[];
  request: ProviderRequest;
  /** The artifact stage the selection's transport was built with. */
  artifacts: ArtifactStage | null;
}

interface Scenario {
  provider?: "claude" | "codex";
  c?: Case;
  files?: Map<string, Buffer>;
  selection?: Partial<Selection>;
  signal?: AbortSignal;
  timeout?: bigint;
  /** The text the provider answers with, by call. */
  reply?: (call: Call, index: number) => string;
  /** Optional raw stdout override around the default vendor-encoded output, by call. */
  raw?: (
    call: Call,
    index: number,
    encoded: Buffer,
  ) => Buffer | string | undefined;
  /** Optional outer Claude result fields, by call. */
  measurements?: readonly (
    | {
        usage: { input_tokens?: number; output_tokens: number };
        num_turns: number;
      }
    | undefined
  )[];
  /** Runs inside the provider call, while the tree still exists. */
  during?: (call: Call, index: number) => void;
  /** Runs after the provider closed its streams. */
  afterClose?: (call: Call, index: number) => void;
  finish?: (
    result: ProviderResult,
    call: Call,
    index: number,
  ) => ProviderResult;
  /** Reported durations in milliseconds, by call. */
  durations?: readonly number[];
}

interface Outcome {
  calls: Call[];
  output: string;
  warnings: string;
  error: Error | undefined;
  /** The order the selection's card callbacks ran in. */
  callbacks: string[];
  published: { path: string; card: Scorecard } | undefined;
  caseBytes: Buffer;
  inputs: Buffer;
  selection: Selection;
}

const cleanups: string[] = [];
after(async () => {
  for (const base of cleanups)
    await rm(base, { recursive: true, force: true, maxRetries: 5 });
});

const unusedReader: InputReader = async () => {
  throw new Error("the capture hook never runs under the recording provider");
};

// Runs an observation with a recording provider in place of a process. Every
// run has its own output directory and its own parent for stage trees.
async function observe(scenario: Scenario = {}): Promise<Outcome> {
  const base = await mkdtemp(path.join(tmpdir(), "agentics-observe-run-test-"));
  cleanups.push(base);
  const output = path.join(base, "out");
  const temp = path.join(base, "tmp");
  await mkdir(output);
  await mkdir(temp);

  const provider = scenario.provider ?? "claude";
  const c = scenario.c ?? testCase();
  const caseBytes = bytes(JSON.stringify(c));
  const inputs = bytes("inputs-manifest\n");
  const calls: Call[] = [];
  const callbacks: string[] = [];
  let published: Outcome["published"];
  let built: ArtifactStage | null = null;
  const selection: Selection = {
    readInput: unusedReader,
    name: provider,
    model: "requested-model",
    configuration: "with_skill",
    kind: AssetKind.Skill,
    schema: bytes(schemaText),
    artifacts: null,
    transport: (artifacts): SelectionRequest => {
      built = artifacts;
      return {
        lane: provider,
        model: "requested-model",
        artifactWrites: [],
        preExecution: async () => {},
        verify: async () => {},
      };
    },
    validateRetained: async (directory) => {
      callbacks.push(`validateRetained ${directory}`);
    },
    publishCard: async (file, card) => {
      callbacks.push("publishCard");
      published = { path: file, card };
    },
    env: {},
    ...scenario.selection,
  };
  const reply =
    scenario.reply ??
    ((call: Call, index: number) =>
      call.grader
        ? cardText(c, provider)
        : ["first answer", "second answer"][index]!);

  let warnings = "";
  let error: Error | undefined;
  try {
    await run(
      scenario.signal ?? new AbortController().signal,
      selection,
      c,
      caseBytes,
      bytes(bankText),
      bytes(rubricText),
      inputs,
      scenario.files ?? inputFiles(),
      output,
      scenario.timeout ?? 90n * second,
      {
        write(chunk) {
          warnings +=
            typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
        },
      },
      {
        tempRoot: async () => temp,
        transport: async (request) => {
          const index = calls.length;
          const stage = path.basename(request.stdout.path, ".stdout");
          const call: Call = {
            stage,
            grader: !stage.includes(".turn-"),
            directory: request.packetDir,
            files: listing(request.packetDir),
            prompt: readFileSync(request.promptFile, "utf8"),
            retained: readdirSync(output).sort(),
            request,
            artifacts: built,
          };
          calls.push(call);
          // Like the real provider run, this closes both streams it was
          // handed; Windows refuses to rename a file that is still open.
          try {
            const raw = encodeVendorOutput(
              request.lane,
              reply(call, index),
              [],
            );
            const measurements = scenario.measurements?.[index];
            const payload = measurements
              ? bytes(
                  JSON.stringify({
                    ...JSON.parse(raw.toString()),
                    ...measurements,
                  }),
                )
              : raw;
            const override = scenario.raw?.(call, index, payload);
            writeSync(
              request.stdout.fd,
              override === undefined
                ? payload
                : typeof override === "string"
                  ? bytes(override)
                  : override,
            );
            scenario.during?.(call, index);
          } finally {
            closeSync(request.stdout.fd);
            closeSync(request.stderr.fd);
          }
          scenario.afterClose?.(call, index);
          const result: ProviderResult = {
            stdoutPath: request.stdout.path,
            stderrPath: request.stderr.path,
            exitCode: 0,
            cancelled: false,
            durationMs: scenario.durations?.[index] ?? 1,
            redactions: [],
            errors: [],
          };
          return scenario.finish?.(result, call, index) ?? result;
        },
      },
    );
  } catch (caught) {
    error = caught as Error;
  }
  return {
    calls,
    output,
    warnings,
    error,
    callbacks,
    published,
    caseBytes,
    inputs,
    selection,
  };
}

function succeeded(outcome: Outcome): void {
  assert.ifError(outcome.error);
}

const retained = (outcome: Outcome, name: string) =>
  readFileSync(path.join(outcome.output, name), "utf8");

// One two-turn Claude observation serves the cases that only read what a
// successful run did. Its grader reply carries members the launcher owns.
let sharedRun: Promise<Outcome> | undefined;
const launcherRecord: Artifact = {
  file: "forged.bin",
  source: "a.txt",
  path: "out.txt",
  assertion_id: "A1",
  present: true,
  bytes: 3,
  sha256: "c".repeat(64),
  matches: true,
};
function twoTurns(): Promise<Outcome> {
  sharedRun ??= observe({
    timeout: 1_500_000n,
    durations: [10.6, 20.6, 30.9],
    reply: (call, index) =>
      call.grader
        ? cardText(testCase(), "claude", {
            artifacts: [launcherRecord],
            tokens: 5,
            duration_ms: 1,
          })
        : ["first answer", "second answer"][index]!,
    during: (call, index) => {
      if (index === 0)
        writeFileSync(path.join(call.directory, "scratch.txt"), "turn one");
    },
  });
  return sharedRun;
}

const graderOnly = [
  "_eval/bank.md",
  "_eval/case.json",
  "_eval/conversation.json",
  "_eval/rubric.md",
];
const subjectOnly = ["a.txt", "docs/guide.md"];

test("negative: subject and grader run in distinct directories", async () => {
  const outcome = await twoTurns();
  const directories = new Set(outcome.calls.map((call) => call.directory));
  assert.equal(directories.size, 3, "expected 3 distinct directories");
  assert.deepEqual(
    outcome.calls.map(({ stage, grader, request }) => [
      stage,
      grader,
      request.lane,
      request.model,
    ]),
    [
      ["claude.turn-001", false, "claude", "requested-model"],
      ["claude.turn-002", false, "claude", "requested-model"],
      ["claude", true, "claude", "requested-model"],
    ],
  );
  succeeded(outcome);
  for (const call of outcome.calls) {
    assert.equal(existsSync(call.directory), false);
    // The stage budget reaches the provider untouched.
    assert.equal(call.request.timeoutMs, 1.5);
    assert.equal(call.request.outputSchemaPath, undefined);
  }
});

test("negative: subject tree holds no grader files", async () => {
  const outcome = await twoTurns();
  for (const call of outcome.calls.filter((call) => !call.grader)) {
    for (const name of call.files)
      assert.ok(
        !name.startsWith("_eval/"),
        `subject tree holds grader file ${name}`,
      );
    assert.deepEqual(call.files, subjectOnly);
  }
  succeeded(outcome);
});

test("negative: the grader tree holds the case inputs and the grading files", async () => {
  const outcome = await twoTurns();
  const grader = outcome.calls.find((call) => call.grader);
  assert.ok(grader, "the grader never ran");
  assert.deepEqual(grader.files, [...graderOnly, ...subjectOnly]);
  succeeded(outcome);
});

test("negative: a subject prompt carries no rubric, bank, schema or assertion text", async () => {
  const outcome = await twoTurns();
  const [one, two, grader] = outcome.calls as [Call, Call, Call];
  for (const call of [one, two]) {
    for (const marker of [
      "RUBRIC-MARKER",
      "BANK-MARKER",
      "SCHEMA-MARKER",
      "ASSERTION-MARKER",
    ])
      assert.ok(
        !call.prompt.includes(marker),
        `${call.stage} prompt holds ${marker}`,
      );
    assert.ok(call.prompt.startsWith("AGENTICS_OBSERVE_SUBJECT_V1\n"));
    assert.ok(
      call.prompt.includes(
        `Apply the skill at ${asset} and its permitted references.`,
      ),
    );
    assert.ok(
      call.prompt.includes(
        "Read-only execution: do not modify files or call external services.\n",
      ),
    );
  }
  assert.ok(grader.prompt.startsWith("AGENTICS_OBSERVE_GRADER_V1\n"));
  for (const marker of ["RUBRIC-MARKER", "BANK-MARKER", "SCHEMA-MARKER"])
    assert.ok(grader.prompt.includes(marker));
  assert.ok(grader.prompt.includes(outcome.caseBytes.toString()));
});

test("negative: a later turn receives earlier turns only as the message array", async () => {
  const outcome = await twoTurns();
  const [one, two] = outcome.calls as [Call, Call];
  assert.ok(
    one.prompt.endsWith('\n[{"content":"first question","role":"user"}]'),
  );
  // Keys are sorted and HTML-significant characters are escaped, as Go's
  // encoder writes a map of strings.
  assert.ok(
    two.prompt.endsWith(
      '\n[{"content":"first question","role":"user"},' +
        '{"content":"first answer","role":"assistant"},' +
        '{"content":"second \\u003cquestion\\u003e","role":"user"}]',
    ),
    two.prompt,
  );
  assert.ok(!two.files.includes("scratch.txt"));
  assert.deepEqual(two.files, subjectOnly);
});

test("negative: the transcript is published before the grader runs", async () => {
  const outcome = await twoTurns();
  succeeded(outcome);
  const [one, two, grader] = outcome.calls as [Call, Call, Call];
  assert.ok(!one.retained.includes("claude.transcript.json"));
  assert.ok(!two.retained.includes("claude.transcript.json"));
  assert.ok(grader.retained.includes("claude.transcript.json"));

  const transcript = retained(outcome, "claude.transcript.json");
  const turn = (user: string, assistant: string, durationMs: number) => ({
    user,
    assistant,
    raw_output: encodeVendorOutput("claude", assistant, []).toString(),
    duration_ms: durationMs,
  });
  // Two-space indentation, no trailing newline, and each turn's duration
  // truncated to whole milliseconds.
  assert.equal(
    transcript,
    JSON.stringify(
      {
        inputs_sha256: digest(outcome.inputs),
        version: 1,
        provider: "claude",
        requested_model: "requested-model",
        configuration: "with_skill",
        asset,
        scenario: "happy",
        case_sha256: digest(outcome.caseBytes),
        bank_sha256: "b".repeat(64),
        turns: [
          turn("first question", "first answer", 10),
          turn("second <question>", "second answer", 20),
        ],
      },
      null,
      2,
    )
      .replaceAll("<", "\\u003c")
      .replaceAll(">", "\\u003e"),
  );
  assert.equal(
    outcome.published?.card.observation?.transcript_sha256,
    digest(bytes(transcript)),
  );
});

test("negative: the published card carries the launcher's binding, the summed duration, and nothing the grader claimed for them", async () => {
  const outcome = await twoTurns();
  succeeded(outcome);
  const { published } = outcome;
  assert.ok(published);
  assert.equal(
    published.path,
    path.join(outcome.output, "claude.scorecard.json"),
  );
  const card = published.card;
  // Capture records belong to the launcher, never the grader.
  assert.deepEqual(card.artifacts, []);
  assert.equal(card.tokens, null);
  // 10.6 + 20.6 + 30.9 summed and truncated once, not 10 + 20 + 30.
  assert.equal(card.durationMs, 62n);
  assert.deepEqual(card.observation, {
    case_sha256: digest(outcome.caseBytes),
    transcript_sha256: digest(
      readFileSync(path.join(outcome.output, "claude.transcript.json")),
    ),
    bank_sha256: "b".repeat(64),
    inputs_sha256: digest(outcome.inputs),
    rubric_sha256: digest(bytes(rubricText)),
  });
  assert.equal(card.provider, "claude");
  assert.equal(card.requestedModel, "requested-model");
  assert.equal(card.reportedModel, "reported-model");
  assert.equal(card.grading, undefined);
  assert.deepEqual(outcome.callbacks, [
    `validateRetained ${outcome.output}`,
    "publishCard",
  ]);
  // A Claude observation retains no schema file.
  assert.ok(!readdirSync(outcome.output).includes("claude.schema.json"));
  assert.equal(outcome.warnings, "");
});

const oneTurn = () => testCase({ turns: ["first question"] });
const absentQuote = (c: Case, provider = "claude") =>
  cardText(c, provider, {
    assertions: [
      {
        id: "A1",
        text: assertionText,
        passed: true,
        evidence: citation(1, "words never delivered"),
      },
    ],
  });
const absentQuoteMessage =
  'observation assertion "A1": observation citation quote absent from assistant output';

const measuredCall = (
  input_tokens: number | undefined,
  output_tokens: number,
  num_turns = 1,
) => ({ usage: { input_tokens, output_tokens }, num_turns });

test("observed usage counts each subject once and both grades on the same transcript", async () => {
  const c = testCase();
  const outcome = await observe({
    c,
    measurements: [
      measuredCall(2, 3),
      measuredCall(5, 0),
      measuredCall(7, 1, 2),
      measuredCall(11, 4),
    ],
    reply: (call, index) =>
      !call.grader
        ? ["first answer", "second answer"][index]!
        : index === 2
          ? absentQuote(c)
          : cardText(c, "claude", {
              tokens: 999,
              observed_usage: { subject: { tokens: 999 } },
            }),
    selection: { publishCard: publishScorecard },
  });
  succeeded(outcome);
  assert.deepEqual(
    outcome.calls.map((call) => call.stage),
    ["claude.turn-001", "claude.turn-002", "claude", "claude"],
  );
  assert.equal(outcome.calls[2]!.prompt, outcome.calls[3]!.prompt);
  assert.match(outcome.warnings, /citation quote absent/);
  const transcript = retained(outcome, "claude.transcript.json");
  const { turns } = JSON.parse(transcript);
  assert.equal(
    turns[0].raw_output,
    retained(outcome, "claude.turn-001.stdout"),
  );
  assert.equal(
    turns[1].raw_output,
    retained(outcome, "claude.turn-002.stdout"),
  );
  assert.equal(
    JSON.parse(retained(outcome, "claude.grade-1.stdout")).usage.input_tokens,
    7,
  );
  const card = parseStoredScorecard(
    bytes(retained(outcome, "claude.scorecard.json")),
    "claude",
    c.scenario,
    asset,
    AssetKind.Skill,
  );
  assert.equal(card.observation?.transcript_sha256, digest(bytes(transcript)));
  assert.equal(card.durationMs, 4n);
  assert.deepEqual(card.observedUsage, {
    subject: { input_tokens: 7n, output_tokens: 3n, tokens: 10n, turns: 2n },
    grader: { input_tokens: 18n, output_tokens: 5n, tokens: 23n, turns: 3n },
  });
  assert.equal(card.tokens, 33n);
});

test("observed usage requires coverage of every subject and refused inventory grade", async () => {
  const c = testCase();
  const outcome = await observe({
    c,
    measurements: [
      undefined,
      measuredCall(2, 3),
      measuredCall(undefined, 0),
      measuredCall(4, 5),
    ],
    reply: (call, index) =>
      !call.grader
        ? "first answer"
        : cardText(
            c,
            "claude",
            index === 2
              ? { assertions: [] }
              : { tokens: 999, OBSERVED_USAGE: { grader: { turns: 999 } } },
          ),
  });
  succeeded(outcome);
  assert.match(outcome.warnings, /inventory mismatch/);
  assert.equal(outcome.calls.length, 4);
  assert.deepEqual(outcome.published?.card.observedUsage, {
    grader: { output_tokens: 5n, turns: 2n },
  });
  assert.equal(outcome.published?.card.tokens, null);
});

test("observed usage omits a grader with no measurements on the refused attempt", async () => {
  const c = oneTurn();
  const outcome = await observe({
    c,
    measurements: [measuredCall(0, 0), undefined, measuredCall(2, 3)],
    reply: (call, index) =>
      !call.grader
        ? "first answer"
        : index === 1
          ? absentQuote(c)
          : cardText(c, "claude"),
  });
  succeeded(outcome);
  assert.deepEqual(outcome.published?.card.observedUsage, {
    subject: { input_tokens: 0n, output_tokens: 0n, tokens: 0n, turns: 1n },
  });
  assert.equal(outcome.published?.card.tokens, null);
});

test("observed usage retains only grader counts with no subject calls", async () => {
  const outcome = await observe({
    c: testCase({ turns: [], assertions: [] }),
    measurements: [measuredCall(0, 1)],
  });
  succeeded(outcome);
  assert.equal(outcome.calls.length, 1);
  assert.deepEqual(outcome.published?.card.observedUsage, {
    grader: { input_tokens: 0n, output_tokens: 1n, tokens: 1n, turns: 1n },
  });
  assert.equal(outcome.published?.card.tokens, null);
});

test("observed usage never publishes a twice-refused grade", async () => {
  const c = oneTurn();
  const outcome = await observe({
    c,
    measurements: [measuredCall(1, 1), measuredCall(2, 2), measuredCall(3, 3)],
    reply: (call) => (call.grader ? absentQuote(c) : "first answer"),
    selection: { publishCard: publishScorecard },
  });
  assert.equal(outcome.error?.message, absentQuoteMessage);
  assert.equal(outcome.calls.length, 3);
  assert.equal(
    existsSync(path.join(outcome.output, "claude.scorecard.json")),
    false,
  );
});

test("observed usage fits before observation validation and a single publication at the byte limit", async () => {
  const c = oneTurn();
  const measurements = [measuredCall(1, 2), measuredCall(1, 2)];
  const seed = await observe({ c, measurements });
  succeeded(seed);
  const counts = { input_tokens: 1n, output_tokens: 2n, tokens: 3n, turns: 1n };
  const usage = { subject: counts, grader: counts };
  for (const mode of ["enriched", "base", "over"]) {
    const expected = {
      ...seed.published!.card,
      topFix: "é",
      observedUsage: mode === "enriched" ? usage : undefined,
      tokens: mode === "enriched" ? 6n : null,
    };
    const padding =
      MaxNormalizedScorecardBytes - marshalNormalizedScorecard(expected).length;
    expected.topFix += "x".repeat(padding + Number(mode === "over"));
    let validated: Scorecard | undefined;
    let writes = 0;
    const outcome = await observe({
      c,
      measurements,
      reply: (call) =>
        call.grader
          ? cardText(c, "claude", { top_fix: expected.topFix })
          : "first answer",
      selection: {
        validateRetained: async (_, card) => {
          validated = card;
        },
        publishCard: async (file, card) => {
          writes++;
          assert.equal(validated, card);
          await publishScorecard(file, card);
        },
      },
    });
    assert.equal(outcome.calls.length, 2);
    assert.equal(outcome.warnings, "");
    const file = path.join(outcome.output, "claude.scorecard.json");
    if (mode === "over") {
      assert.equal(
        outcome.error?.message,
        "serialize scorecard: 1048577 bytes exceeds 1048576-byte limit",
      );
      assert.equal(writes, 0);
      assert.equal(existsSync(file), false);
      continue;
    }
    succeeded(outcome);
    assert.equal(writes, 1);
    const raw = readFileSync(file);
    assert.equal(raw.length, MaxNormalizedScorecardBytes);
    assert.equal(raw.at(-1), 10);
    const card = parseStoredScorecard(
      raw,
      "claude",
      c.scenario,
      asset,
      AssetKind.Skill,
    );
    assert.deepEqual(card.observedUsage, expected.observedUsage);
    assert.equal(card.tokens, expected.tokens);
    assert.ok(raw.equals(marshalNormalizedScorecard(expected)));
  }
});

test("negative: a card refused for an absent quote is regraded once on the same transcript", async () => {
  const c = oneTurn();
  const refused = absentQuote(c);
  const outcome = await observe({
    c,
    durations: [100, 200, 300, 400],
    reply: (call, index) =>
      !call.grader
        ? "first answer"
        : index === 1
          ? refused
          : cardText(c, "claude"),
  });
  assert.equal(
    outcome.calls.filter((call) => call.grader).length,
    2,
    "expected the grader to run twice",
  );
  succeeded(outcome);
  assert.equal(outcome.calls.length, 3);
  const [, first, again] = outcome.calls as [Call, Call, Call];
  assert.notEqual(first.directory, again.directory);
  assert.equal(first.prompt, again.prompt);
  assert.deepEqual(first.files, again.files);
  assert.equal(
    outcome.warnings,
    `evals observe: warning: claude: grader card refused, re-grading once on the same transcript: ${absentQuoteMessage}\n`,
  );
  // The refused grade is set aside before the second one is retained.
  assert.ok(again.retained.includes("claude.grade-1.prompt.txt"));
  assert.ok(again.retained.includes("claude.grade-1.stdout"));
  assert.ok(again.retained.includes("claude.grade-1.stderr"));
  assert.equal(
    retained(outcome, "claude.grade-1.stdout"),
    encodeVendorOutput("claude", refused, []).toString(),
  );
  assert.equal(retained(outcome, "claude.grade-1.prompt.txt"), first.prompt);
  assert.equal(
    retained(outcome, "claude.stdout"),
    encodeVendorOutput("claude", cardText(c, "claude"), []).toString(),
  );
  // The refused grade's time counts: 100 + 200 + 300, and no fourth stage ran.
  assert.equal(outcome.published?.card.durationMs, 600n);
});

test("negative: a second refusal is final", async () => {
  const c = oneTurn();
  const outcome = await observe({
    c,
    reply: (call, index) =>
      !call.grader
        ? "first answer"
        : cardText(c, "claude", {
            assertions: [
              {
                id: "A1",
                text: assertionText,
                passed: true,
                evidence: citation(1, `missing words ${index}`),
              },
            ],
          }),
  });
  assert.equal(outcome.calls.length, 3, "expected exactly two grades");
  assert.equal(outcome.error?.message, absentQuoteMessage);
  assert.equal(outcome.warnings.split("\n").length, 2);
  assert.equal(outcome.published, undefined);
  assert.deepEqual(outcome.callbacks, []);
  // Only the first refusal is set aside.
  assert.ok(
    retained(outcome, "claude.grade-1.stdout").includes("missing words 1"),
  );
  assert.ok(retained(outcome, "claude.stdout").includes("missing words 2"));
});

test("negative: a card that cannot be parsed is final and unlabelled", async () => {
  const outcome = await observe({
    c: oneTurn(),
    reply: (call) => (call.grader ? "this is not a card" : "first answer"),
  });
  assert.equal(outcome.calls.length, 2);
  assert.equal(outcome.error?.message, "no JSON object in output");
  assert.equal(outcome.warnings, "");
  assert.ok(!readdirSync(outcome.output).includes("claude.grade-1.stdout"));
  assert.equal(outcome.published, undefined);
});

test("negative: an inventory refusal is regraded once", async () => {
  const c = oneTurn();
  const outcome = await observe({
    c,
    reply: (call, index) =>
      !call.grader
        ? "first answer"
        : index === 1
          ? cardText(c, "claude", { assertions: [] })
          : cardText(c, "claude"),
  });
  assert.equal(outcome.calls.length, 3, "expected the grader to run twice");
  succeeded(outcome);
  assert.equal(
    outcome.warnings,
    "evals observe: warning: claude: grader card refused, re-grading once on the same transcript: observation card assertion inventory mismatch\n",
  );
});

test("a card with rewritten assertion text is published on the first grade", async () => {
  const c = oneTurn();
  const evidence = citation(1, "first answer");
  const outcome = await observe({
    c,
    reply: (call) =>
      !call.grader
        ? "first answer"
        : cardText(c, "claude", {
            assertions: [
              {
                id: "A1",
                text: assertionText.replace(
                  "ASSERTION-MARKER",
                  "`ASSERTION-MARKER`",
                ),
                passed: false,
                evidence,
              },
            ],
          }),
  });
  assert.equal(outcome.calls.length, 2, "expected one grade");
  succeeded(outcome);
  assert.equal(outcome.warnings, "");
  assert.deepEqual(outcome.published?.card.assertions, [
    {
      id: "A1",
      text: assertionText,
      passed: false,
      evidence: JSON.stringify(evidence),
    },
  ]);
});

test("negative: an unknown assertion id is refused and regraded once", async () => {
  const c = oneTurn();
  const outcome = await observe({
    c,
    reply: (call, index) =>
      !call.grader
        ? "first answer"
        : index === 1
          ? cardText(c, "claude", {
              assertions: [
                {
                  id: "zz",
                  text: assertionText,
                  passed: true,
                  evidence: citation(1, "first answer"),
                },
              ],
            })
          : cardText(c, "claude"),
  });
  assert.equal(outcome.calls.length, 3, "expected the grader to run twice");
  succeeded(outcome);
  assert.equal(
    outcome.warnings,
    'evals observe: warning: claude: grader card refused, re-grading once on the same transcript: observation card assertion text mismatch for "zz"\n',
  );
});

test("negative: a repeated assertion id is refused and regraded once", async () => {
  const c = testCase({
    turns: ["first question"],
    assertions: [
      { id: "A1", text: assertionText },
      { id: "A2", text: "second assertion" },
    ],
  });
  const row = {
    id: "A1",
    text: assertionText,
    passed: true,
    evidence: citation(1, "first answer"),
  };
  const outcome = await observe({
    c,
    reply: (call, index) =>
      !call.grader
        ? "first answer"
        : index === 1
          ? cardText(c, "claude", { assertions: [row, row] })
          : cardText(c, "claude"),
  });
  assert.equal(outcome.calls.length, 3, "expected the grader to run twice");
  succeeded(outcome);
  assert.equal(
    outcome.warnings,
    'evals observe: warning: claude: grader card refused, re-grading once on the same transcript: observation card duplicate assertion "A1"\n',
  );
});

test("negative: any other refusal is final", async () => {
  const c = oneTurn();
  const outcome = await observe({
    c,
    reply: (call) =>
      call.grader
        ? cardText(c, "claude", {
            assertions: [
              {
                id: "A1",
                text: assertionText,
                passed: true,
                evidence: citation(2, "first answer"),
              },
            ],
          })
        : "first answer",
  });
  assert.equal(outcome.calls.length, 2, "expected one grade");
  assert.equal(
    outcome.error?.message,
    'observation assertion "A1": observation citation turn out of range',
  );
  assert.equal(outcome.warnings, "");
  assert.ok(!readdirSync(outcome.output).includes("claude.grade-1.stdout"));
});

test("negative: regradable follows the cause chain and never the message text", () => {
  assert.equal(regradable(ErrQuoteAbsent), true);
  assert.equal(
    regradable(
      new Error("outer", { cause: new Error("x", { cause: ErrQuoteAbsent }) }),
    ),
    true,
  );
  assert.equal(regradable(new InventoryError("anything")), true);
  assert.equal(
    regradable(new Error("outer", { cause: new InventoryError("inner") })),
    true,
  );
  assert.equal(regradable(new Error(ErrQuoteAbsent.message)), false);
  assert.equal(
    regradable(new Error("observation card assertion inventory mismatch")),
    false,
  );
  assert.equal(regradable("observation citation quote absent"), false);
  assert.equal(regradable(undefined), false);
});

test("negative: a refused grade that cannot be set aside stops the run", async () => {
  const c = oneTurn();
  const outcome = await observe({
    c,
    reply: (call) => (call.grader ? absentQuote(c) : "first answer"),
    afterClose: (call) => {
      if (call.grader) unlinkSync(call.request.stderr.path);
    },
  });
  assert.equal(outcome.calls.length, 2, "expected no second grade");
  const from = path.join(outcome.output, "claude.stderr");
  const to = path.join(outcome.output, "claude.grade-1.stderr");
  assert.equal(outcome.error?.message, `rename ${from} ${to}: ${missing}`);
  // The warning precedes the renames, which stop at the first failure.
  assert.match(outcome.warnings, /^evals observe: warning: claude: /);
  assert.deepEqual(
    readdirSync(outcome.output)
      .filter((name) => !name.includes(".turn-"))
      .sort(),
    [
      "claude.grade-1.prompt.txt",
      "claude.grade-1.stdout",
      "claude.transcript.json",
    ],
  );
});

test("setAsideRefusedGrade renames the prompt, stdout and stderr in that order", async () => {
  const base = await mkdtemp(path.join(tmpdir(), "agentics-observe-run-test-"));
  cleanups.push(base);
  for (const suffix of ["prompt.txt", "stdout", "stderr"])
    writeFileSync(path.join(base, `p.${suffix}`), suffix);
  await setAsideRefusedGrade(base, "p");
  assert.deepEqual(readdirSync(base).sort(), [
    "p.grade-1.prompt.txt",
    "p.grade-1.stderr",
    "p.grade-1.stdout",
  ]);
  // With no prompt to move, nothing after it is moved either.
  writeFileSync(path.join(base, "q.stdout"), "kept");
  await assert.rejects(setAsideRefusedGrade(base, "q"), {
    message: `rename ${path.join(base, "q.prompt.txt")} ${path.join(base, "q.grade-1.prompt.txt")}: ${missing}`,
  });
  assert.ok(existsSync(path.join(base, "q.stdout")));
});

test("negative: a Codex grader gets the schema file and subject turns do not", async () => {
  const c = oneTurn();
  const outcome = await observe({ provider: "codex", c });
  succeeded(outcome);
  const [subject, grader] = outcome.calls as [Call, Call];
  assert.deepEqual(subject.files, subjectOnly);
  assert.equal(subject.request.outputSchemaPath, undefined);
  assert.ok(!subject.retained.includes("codex.schema.json"));
  assert.deepEqual(grader.files, [
    ...graderOnly.slice(0, 3),
    "_eval/grader-schema.json",
    "_eval/rubric.md",
    ...subjectOnly,
  ]);
  assert.equal(grader.request.outputSchemaPath, "_eval/grader-schema.json");
  // The schema is published before the grader starts.
  assert.ok(grader.retained.includes("codex.schema.json"));
  assert.equal(retained(outcome, "codex.schema.json"), schemaText);
  // The caller's selection keeps its own schema path.
  assert.equal(outcome.selection.outputSchemaPath, undefined);
});

test("tool-free Codex supplies exact inline guidance to both isolated roles", async () => {
  const marker = "FROZEN-SUBJECT-GUIDANCE";
  const outcome = await observe({
    provider: "codex",
    c: oneTurn(),
    selection: { codexToolFree: true },
    files: new Map([[asset, bytes(marker)]]),
  });
  succeeded(outcome);
  const [subject, grader] = outcome.calls as [Call, Call];
  assert.notEqual(subject.directory, grader.directory);
  assert.equal(subject.request.codexToolFree, true);
  assert.equal(grader.request.codexToolFree, true);
  for (const call of [subject, grader]) {
    assert.ok(call.prompt.includes(JSON.stringify({ [asset]: marker })));
    assert.match(call.prompt, /No command, file, network, or service tools/);
  }
  assert.ok(!subject.prompt.includes("BANK-MARKER"));
  assert.ok(!subject.prompt.includes("RUBRIC-MARKER"));
  assert.ok(grader.prompt.includes("BANK-MARKER"));
});

test("the Codex todo-list tool reaches subject turns and never the grader", async () => {
  const outcome = await observe({
    provider: "codex",
    c: oneTurn(),
    selection: { codexToolFree: true, codexPlanTool: true },
  });
  succeeded(outcome);
  const [subject, grader] = outcome.calls as [Call, Call];
  assert.equal(subject.request.codexPlanTool, true);
  assert.equal(grader.request.codexPlanTool, undefined);
  assert.match(subject.prompt, /update_plan todo-list tool is available/);
  assert.match(grader.prompt, /todo_lists records are Codex todo-list items/);
});

test("negative: the todo-list tool is refused outside Codex", async () => {
  const outcome = await observe({
    provider: "claude",
    selection: { codexPlanTool: true },
  });
  assert.match(outcome.error?.message ?? "", /requires Codex/);
  assert.equal(outcome.calls.length, 0);
});

test("negative: a subject turn keeps the caller's schema path", async () => {
  const c = oneTurn();
  const outcome = await observe({
    provider: "codex",
    c,
    selection: { outputSchemaPath: "a.txt" },
  });
  succeeded(outcome);
  const [subject, grader] = outcome.calls as [Call, Call];
  assert.equal(subject.request.outputSchemaPath, "a.txt");
  assert.equal(grader.request.outputSchemaPath, "_eval/grader-schema.json");
});

test("negative: version-2 turns capture their declared outputs under one budget", async () => {
  const c = testCase({
    version: 2,
    assertions: [
      { id: "A1", text: assertionText },
      { id: "A2", text: "second assertion" },
    ],
    artifacts: [
      { turn: 1, source: "a.txt", path: "out/a.txt", assertion_id: "A1" },
      { turn: 1, source: "a.txt", path: "out/b.txt", assertion_id: "A2" },
    ],
  });
  const captured = "codex.turn-001.artifact-001.bin";
  const records: Artifact[] = [
    {
      file: captured,
      source: "a.txt",
      path: "out/a.txt",
      assertion_id: "A1",
      present: true,
      bytes: 6,
      sha256: digest(bytes("alpha\n")),
      matches: true,
    },
    {
      file: "codex.turn-001.artifact-002.bin",
      source: "a.txt",
      path: "out/b.txt",
      assertion_id: "A2",
      present: false,
      bytes: 0,
      sha256: "",
      matches: false,
    },
  ];
  const outcome = await observe({
    provider: "codex",
    c,
    reply: (call, index) =>
      call.grader
        ? cardText(c, "codex", {
            assertions: [
              {
                id: "A1",
                text: assertionText,
                passed: true,
                evidence: citation(1, "first answer"),
              },
              {
                id: "A2",
                text: "second assertion",
                passed: false,
                evidence: citation(2, "second answer"),
              },
            ],
          })
        : ["first answer", "second answer"][index]!,
    // Stands in for the capture hook, which the recording provider never runs.
    during: (call, index) => {
      if (index !== 0) return;
      assert.ok(call.artifacts);
      call.artifacts.records.push(...records);
      call.artifacts.totalBytes.value += 6;
      writeFileSync(path.join(outputOf(call), captured), "alpha\n");
    },
  });
  succeeded(outcome);
  const [one, two, grader] = outcome.calls as [Call, Call, Call];

  assert.ok(one.prompt.startsWith("AGENTICS_OBSERVE_SUBJECT_V2\n"));
  assert.ok(
    one.prompt.includes(
      'You may write only these declared output files: ["out/a.txt","out/b.txt"]. Keep all supplied input files unchanged. External service calls remain forbidden. Outputs will be captured now and are not restored in later turns; subsequent revisions remain simulated.\n',
    ),
    one.prompt,
  );
  assert.ok(!one.prompt.includes("Read-only execution"));
  assert.ok(
    two.prompt.includes(
      "Read-only execution: do not modify files or call external services.\n",
    ),
  );
  assert.ok(!two.prompt.includes("declared output files"));

  // Every version-2 turn has its own records and the one shared budget.
  assert.ok(one.artifacts && two.artifacts);
  assert.deepEqual(one.artifacts.declarations, c.artifacts);
  assert.deepEqual(two.artifacts.declarations, []);
  assert.notEqual(one.artifacts.records, two.artifacts.records);
  assert.deepEqual(two.artifacts.records, []);
  assert.equal(one.artifacts.totalBytes, two.artifacts.totalBytes);
  assert.equal(two.artifacts.totalBytes.value, 6);
  assert.equal(one.artifacts.captureProof, undefined);
  // The grader runs with the caller's own artifact stage, here none.
  assert.equal(grader.artifacts, null);
  assert.equal(outcome.selection.artifacts, null);

  // Only a present capture is read back, under its retained name.
  assert.deepEqual(two.files, subjectOnly);
  assert.deepEqual(
    grader.files.filter((name) => name.startsWith("_eval/artifacts/")),
    [`_eval/artifacts/${captured}`],
  );
  const transcript = JSON.parse(retained(outcome, "codex.transcript.json")) as {
    turns: { artifacts?: Artifact[] }[];
  };
  assert.deepEqual(transcript.turns[0]!.artifacts, records);
  assert.equal(transcript.turns[1]!.artifacts, undefined);
  assert.ok(grader.prompt.includes("Version-2 artifact records"));
});

// The output directory is the parent of every retained stream.
function outputOf(call: Call): string {
  return path.dirname(call.request.stdout.path);
}

test("negative: a present capture that cannot be read back stops the run before grading", async () => {
  const c = testCase({
    version: 2,
    turns: ["first question"],
    artifacts: [
      { turn: 1, source: "a.txt", path: "out/a.txt", assertion_id: "A1" },
    ],
  });
  const outcome = await observe({
    provider: "codex",
    c,
    during: (call) => {
      call.artifacts?.records.push({
        file: "codex.turn-001.artifact-001.bin",
        source: "a.txt",
        path: "out/a.txt",
        assertion_id: "A1",
        present: true,
        bytes: 6,
        sha256: digest(bytes("alpha\n")),
        matches: true,
      });
    },
  });
  assert.equal(outcome.calls.length, 1, "expected no grader call");
  const file = path.join(outcome.output, "codex.turn-001.artifact-001.bin");
  assert.equal(
    outcome.error?.message,
    `open ${file}: open ${file}: ${missing}`,
  );
});

test("negative: a transcript over the retained evidence limit is refused before grading", async () => {
  // The answer and the raw output that carries it are both retained, so one
  // nine-mebibyte answer passes the per-stage limit and exceeds it together.
  const large = "a".repeat(9 << 20);
  const outcome = await observe({
    c: oneTurn(),
    reply: () => large,
  });
  assert.equal(outcome.calls.length, 1, "expected no grader call");
  assert.equal(
    outcome.error?.message,
    "observation transcript exceeds retained evidence limit",
  );
  assert.ok(!readdirSync(outcome.output).includes("claude.transcript.json"));
});

test("negative: an ended signal stops before the next turn as a plain cancelled context", async () => {
  const reason = new Error("operator pressed stop");
  const before = await observe({ signal: AbortSignal.abort(reason) });
  assert.equal(before.calls.length, 0);
  assert.equal(before.error?.message, "context canceled");
  assert.equal(before.error?.cause, reason);
  assert.deepEqual(readdirSync(before.output), []);

  const controller = new AbortController();
  const between = await observe({
    signal: controller.signal,
    during: () => controller.abort(reason),
  });
  assert.equal(between.calls.length, 1, "expected no second turn");
  assert.equal(between.error?.message, "context canceled");
  assert.ok(
    !readdirSync(between.output).includes("claude.turn-002.prompt.txt"),
  );
});

test("negative: a failed stage is reported under its turn or the grader", async () => {
  const failing = (stage: string) =>
    observe({
      finish: (result, call) =>
        call.stage === stage
          ? { ...result, exitCode: 3, errors: [new Error("provider broke")] }
          : result,
    });
  const turn = await failing("claude.turn-002");
  assert.equal(turn.calls.length, 2);
  assert.equal(turn.error?.message, "subject turn 2: provider broke");
  assert.ok(!readdirSync(turn.output).includes("claude.transcript.json"));

  const grader = await failing("claude");
  assert.equal(grader.calls.length, 3);
  assert.equal(grader.error?.message, "grader: provider broke");
  assert.equal(grader.warnings, "");
  assert.equal(grader.published, undefined);
});

test("negative: a card refused against retained evidence is not published", async () => {
  const outcome = await observe({
    c: oneTurn(),
    selection: {
      validateRetained: async () => {
        throw new Error("retained evidence disagrees");
      },
    },
  });
  assert.equal(outcome.error?.message, "retained evidence disagrees");
  assert.equal(outcome.published, undefined);
});

test("negative: a case with no turns publishes a transcript whose turns are null", async () => {
  const outcome = await observe({ c: testCase({ turns: [], assertions: [] }) });
  succeeded(outcome);
  assert.deepEqual(
    outcome.calls.map((call) => call.stage),
    ["claude"],
  );
  const transcript = retained(outcome, "claude.transcript.json");
  assert.ok(transcript.endsWith('",\n  "turns": null\n}'), transcript);
});

const claudeStreamVariants = [
  [
    "unwrapped stream",
    (resultDoc: Buffer) =>
      `{"type":"system","subtype":"init"}\n${resultDoc.toString("utf8")}\n`,
  ],
  [
    "wrapped stream",
    (resultDoc: Buffer) =>
      [
        '{"type":"command_lifecycle","state":"queued"}',
        '{"type":"command_lifecycle","state":"started"}',
        '{"type":"system","subtype":"init"}',
        resultDoc.toString("utf8"),
        '{"type":"command_lifecycle","state":"completed"}',
      ].join("\n") + "\n",
  ],
] as const;

for (const [modeLabel, claudeTaskTools] of [
  ["ordinary", false],
  ["task-tool", true],
] as const) {
  for (const [streamLabel, wrapStream] of claudeStreamVariants) {
    test(`negative: ${modeLabel} Claude observation grader is JSON-only and rejects ${streamLabel}`, async () => {
      const signal = new AbortController().signal;
      const outcome = await observe({
        signal,
        c: oneTurn(),
        selection: claudeTaskTools ? { claudeTaskTools: true } : {},
        raw: (call, _index, encoded) =>
          call.grader
            ? wrapStream(encoded)
            : claudeTaskTools
              ? claudeStreamVariants[1][1](encoded)
              : undefined,
      });
      assert.equal(outcome.calls.length, 2);
      assert.equal(
        Boolean(outcome.calls[0]?.request.claudeTaskTools),
        claudeTaskTools,
      );
      assert.equal(outcome.calls[1]?.request.claudeTaskTools, undefined);
      assert.equal(
        outcome.error?.message,
        "grader: expected one result document",
      );
      assert.ok(outcome.error?.cause instanceof ProviderTransportError);
      assert.equal(outcome.published, undefined);
      assert.deepEqual(outcome.callbacks, []);
      assert.equal(
        readObservationFailure(outcome.error, signal).stage,
        "grader",
      );
      assert.equal(
        existsSync(path.join(outcome.output, "claude.scorecard.json")),
        false,
      );
    });
  }
}

for (const [streamLabel, wrapStream] of claudeStreamVariants) {
  test(`negative: ordinary Claude observation subject is JSON-only and rejects ${streamLabel}`, async () => {
    const signal = new AbortController().signal;
    const outcome = await observe({
      signal,
      c: oneTurn(),
      raw: (call, _index, encoded) =>
        call.grader ? undefined : wrapStream(encoded),
    });
    assert.equal(
      outcome.error?.message,
      "subject turn 1: expected one result document",
    );
    assert.ok(outcome.error?.cause instanceof ProviderTransportError);
    assert.equal(outcome.calls.length, 1);
    assert.equal(outcome.calls[0]?.request.claudeTaskTools, undefined);
    assert.equal(outcome.published, undefined);
    assert.equal(
      readObservationFailure(outcome.error, signal).stage,
      "subject",
    );
    assert.equal(
      existsSync(path.join(outcome.output, "claude.transcript.json")),
      false,
    );
  });
}

test("Claude observation task-tool subject accepts wrapped stream while JSON-only grader accepts single result", async () => {
  const outcome = await observe({
    c: oneTurn(),
    selection: { claudeTaskTools: true },
    raw: (call, _index, encoded) =>
      call.grader ? undefined : claudeStreamVariants[1][1](encoded),
  });
  succeeded(outcome);
  assert.equal(outcome.calls.length, 2);
  assert.equal(outcome.calls[0]?.request.claudeTaskTools, true);
  assert.equal(outcome.calls[1]?.request.claudeTaskTools, undefined);
  assert.ok(outcome.published);
  assert.equal(outcome.published.card.asset, asset);
});

test("ordinary Claude observation succeeds with JSON-only single result on subject and grader", async () => {
  const outcome = await observe({ c: oneTurn() });
  succeeded(outcome);
  assert.equal(outcome.calls.length, 2);
  assert.equal(outcome.calls[0]?.request.claudeTaskTools, undefined);
  assert.equal(outcome.calls[1]?.request.claudeTaskTools, undefined);
  assert.ok(outcome.published);
  assert.equal(outcome.published.card.asset, asset);
});
