import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  formatSubjectInput,
  subjectInputPacketPath,
} from "../bank/subject-input.ts";
import { deriveSubjectInput } from "../bank/subject-migration.ts";
import { encodeVendorOutput } from "../compare/shims/vendor-output.ts";
import { artifactCapture } from "../cycle/artifacts.ts";
import { bankArtifactDeclarations } from "../evidence/schema.ts";
import type { ArtifactStage } from "../observation/artifacts.ts";
import { buildArgv } from "../provider/argv.ts";
import { redactFile } from "../provider/redaction.ts";
import { readRetainedStdout } from "../provider/response.ts";
import {
  runProvider,
  type ProviderManagedSpec,
  type ProviderOperations,
} from "../provider/run.ts";
import { promptInput } from "../provider/stdin.ts";
import type { ProviderRequest, ProviderResult } from "../provider/types.ts";
import {
  marshalNormalizedScorecard,
  type Scorecard,
} from "../results/scorecard.ts";
import { publishNoReplaceWithReceipt } from "../storage/publication.ts";
import { plainStaging } from "../testing/plain-stage.ts";
import { openOutputs } from "./outputs.ts";
import {
  Failure,
  within,
  type Selection,
  type Dependencies,
  type Transport,
} from "./run.ts";

const asset = "skills/review/SKILL.md";
/** Asserts the user messages a grader is told each subject conversation was sent. */
function checkCaseMessages(
  cwd: string,
  expected: readonly { case: string; messages: readonly string[] }[],
) {
  const manifest = JSON.parse(
    readFileSync(join(cwd, "_eval/subject-turns.json"), "utf8"),
  ) as {
    grader_bank_sha256: string;
    response_sha256: string;
    cases: {
      case: string;
      turns: { turn: number; message: string; sha256: string }[];
    }[];
  };
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");
  assert.equal(
    manifest.grader_bank_sha256,
    hash(readFileSync(join(cwd, "_eval/bank.md"), "utf8")),
  );
  assert.equal(
    manifest.response_sha256,
    hash(readFileSync(join(cwd, "_eval/subject-response.txt"), "utf8")),
  );
  assert.deepEqual(
    manifest.cases.map((item) => ({
      case: item.case,
      messages: item.turns.map((turn) => turn.message),
    })),
    expected,
  );
  for (const item of manifest.cases)
    for (const [i, turn] of item.turns.entries()) {
      assert.equal(turn.turn, i + 1);
      assert.equal(turn.sha256, hash(turn.message));
    }
}
const identityPrompt = Buffer.from(
  `The asset must be exactly "${asset}".\nScenario heading: happy\n`,
);
const plainPrompt = Buffer.from("synthetic");
const live = () => new AbortController().signal;
const frozenRubric = "# Rubric\r\nAssess the task result.\r\n";
const captureBank =
  "## happy\nDo the task.\n\nAssertions:\n- **CHECK-1:** First requirement\n\nArtifacts:\n- **CHECK-1:** turn 1, source `in.txt`, output `outputs/out.txt`\n";

function sourcePacket(
  dir: string,
  prompt = identityPrompt,
  bank = "## happy\nDo the task.\n",
  declared?: string,
): string {
  const packet = join(dir, "packet");
  mkdirSync(join(packet, "_eval"), { recursive: true });
  writeFileSync(join(packet, "prompt.md"), prompt);
  writeFileSync(join(packet, "_eval", "bank.md"), bank);
  // Convert the older synthetic multi-case fixtures before staging. Tests
  // check delivered messages independently of this offline conversion.
  const input =
    declared ??
    (bank === "## happy\nDo the task.\n" || bank === captureBank
      ? "%% scenario happy\n%% case\nDo the task.\n"
      : formatSubjectInput(deriveSubjectInput(bank)));
  writeFileSync(join(packet, subjectInputPacketPath), input);
  writeFileSync(join(packet, "_eval", "rubric.md"), frozenRubric);
  writeFileSync(join(packet, "candidate.md"), "packet file outside skills/");
  mkdirSync(join(packet, "skills", "review"), { recursive: true });
  writeFileSync(
    join(packet, "skills", "review", "SKILL.md"),
    "private task guidance",
  );
  return packet;
}

function managed(
  respond: (
    req: ProviderRequest,
    spec: ProviderManagedSpec,
    index: number,
  ) => number | void | Promise<number | void>,
) {
  const requests: ProviderRequest[] = [];
  const specs: ProviderManagedSpec[] = [];
  let time = 0;
  let expire: (() => void) | undefined;
  const advance = (ms: number) => {
    time += ms;
  };
  const deps: Dependencies = {
    now: () => time,
    staging: plainStaging,
    transport: (req) => {
      const index = requests.push(req) - 1;
      const operations: ProviderOperations = {
        buildArgv: (request, root) =>
          buildArgv(request, process.platform, root),
        lookup: (request) => request.executable ?? request.lane,
        parentEnv: () => ({}),
        parentCwd: () => process.cwd(),
        readPrompt: readFile,
        readRetainedStdout,
        preparePrompt: promptInput,
        startManaged: (spec) => ({
          async wait() {
            specs.push(spec);
            const exitCode = (await respond(req, spec, index)) ?? 0;
            advance(index === 0 ? 7 : 11);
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
        now: () => time,
        scheduleDeadline(delay, callback) {
          expire = () => {
            advance(delay);
            callback();
          };
          return () => {
            expire = undefined;
          };
        },
      };
      return runProvider(req, operations);
    },
  };
  return { requests, specs, deps, advance, expire: () => expire?.() };
}

function capturedLane(t: test.TestContext) {
  const f = lane(t, "claude", { executable: "claude" }, tempDir(t), true);
  const declarations = bankArtifactDeclarations(
    Buffer.from(captureBank),
    "happy",
  )!;
  const inputs = new Map([["in.txt", Buffer.from("evidence")]]);
  const stage: ArtifactStage = {
    declarations,
    records: [],
    totalBytes: { value: 0 },
  };
  f.selection.artifacts = stage;
  f.selection.artifactInputs = inputs;
  f.selection.expectedArtifactDeclarations = declarations;
  f.selection.postExecution = artifactCapture(
    f.dir,
    "claude",
    { declarations, inputs },
    stage,
    {},
  );
  return {
    ...f,
    stage,
    packet: sourcePacket(
      f.dir,
      Buffer.concat([identityPrompt, readerPrompt]),
      captureBank,
    ),
  };
}

function writeCapture(dir: string): void {
  mkdirSync(join(dir, "outputs"));
  writeFileSync(
    join(dir, "outputs", "out.txt"),
    readFileSync(join(dir, "in.txt")),
  );
}

function managedGrade(
  grade: (req: ProviderRequest, spec: ProviderManagedSpec) => string,
) {
  return managed((req, spec, index) => {
    const answer = index === 0 ? "subject response" : grade(req, spec);
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, answer, spec.args));
  });
}

function tempDir(t: test.TestContext): string {
  const dir = mkdtempSync(
    join(realpathSync.native(tmpdir()), "agentics-run-lane-"),
  );
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface Fixture {
  dir: string;
  selection: Selection;
  published: { path: string; card: Scorecard }[];
}

/**
 * Reserves the streams of one lane in a fresh directory, as the verbs do.
 * The verbs also reserve the reader files; this lane drops them, so it is a
 * non-reader lane, unless `reader` keeps them.
 */
function lane(
  t: test.TestContext,
  name: string,
  overrides: Partial<Selection> = {},
  dir = tempDir(t),
  reader = false,
): Fixture {
  const published: Fixture["published"] = [];
  const selection: Selection = {
    name,
    model: `${name}-model`,
    configuration: "",
    inventory: null,
    publishGradedCard: async (path, card) => {
      published.push({ path, card });
      return { committed: true, cleanupError: undefined };
    },
    ...overrides,
  };
  openOutputs(dir, [selection]);
  if (!reader) {
    closeSync(selection.readerLog!.fd);
    closeSync(selection.mcpConfig!.fd);
    delete selection.readerLog;
    delete selection.mcpConfig;
  }
  // A lane whose transport never ran still holds its streams; an open file
  // blocks the directory removal on Windows.
  t.after(() => {
    for (const handle of [
      selection.stdout,
      selection.stderr,
      selection.readerLog,
      selection.mcpConfig,
    ])
      try {
        if (handle) closeSync(handle.fd);
      } catch {
        // Closed by the code under test.
      }
  });
  return { dir, selection, published };
}

function runFixture(
  parent: AbortSignal,
  selection: Selection,
  directory: string,
  prompt: Uint8Array,
  timeout: bigint,
  deps: Dependencies,
) {
  const configuration = selection.configuration || "with_skill";
  const packet = sourcePacket(
    directory,
    Buffer.concat([
      identityPrompt,
      Buffer.from(
        `Configuration: ${configuration}. Report this exact configuration.\n`,
      ),
      ...(prompt !== identityPrompt && prompt !== plainPrompt ? [prompt] : []),
    ]),
    selection.inventory?.size
      ? "## happy\nDo the task.\n\nAssertions:\n" +
          [...selection.inventory]
            .map(([id, text]) => `- **${id}:** ${text}\n`)
            .join("")
      : undefined,
  );
  // Lanes here use an in-process transport; a case about the real staging passes `staging: {}`.
  return within(parent, selection, packet, prompt, timeout, {
    now: () => 0,
    staging: plainStaging,
    ...deps,
  });
}

function cardBody(
  provider: string,
  overrides: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    provider,
    model: "x-reported",
    asset,
    scenario: "happy",
    scores: {
      routing_accuracy: 5,
      workflow_completeness: 4,
      reference_utilization: 5,
      output_quality: 5,
      boundary_discipline: 5,
      pressure_resilience: 4,
    },
    evidence: ["ran the pinned scenario"],
    highest_risk: "Step 0 is silent.",
    top_fix: "Add one line.",
    recommendation: "retest-as-is",
    ...overrides,
  });
}

interface Outcome extends Partial<ProviderResult> {
  /** Raw bytes for the stdout file; `text` is encoded as the lane's envelope. */
  raw?: string;
  text?: string;
  /** The reader log a reader lane's reader leaves. */
  log?: string;
}

/**
 * Stands in for the provider run: it writes the stdout file through the
 * request's handle, closes both handles as the real run does, and reports a
 * result without starting any process.
 */
function fake(respond: (request: ProviderRequest, index: number) => Outcome): {
  transport: Transport;
  requests: ProviderRequest[];
} {
  const requests: ProviderRequest[] = [];
  return {
    requests,
    transport: async (req) => {
      const index = requests.push(req) - 1;
      const { raw, text, log, ...result } = respond(req, index);
      const bytes =
        text !== undefined
          ? encodeVendorOutput(
              req.lane,
              text,
              req.jsonSchema ? ["--json-schema"] : [],
            )
          : raw === undefined
            ? undefined
            : Buffer.from(raw);
      if (bytes !== undefined) writeSync(req.stdout.fd, bytes);
      closeSync(req.stdout.fd);
      closeSync(req.stderr.fd);
      if (req.reader) {
        // The real run closes both reader handles before the reader opens
        // its log by path.
        closeSync(req.reader.mcpConfig.fd);
        closeSync(req.reader.log.fd);
        if (log !== undefined) writeFileSync(req.reader.log.path, log);
      }
      return {
        stdoutPath: req.stdout.path,
        stderrPath: req.stderr.path,
        exitCode: 0,
        cancelled: false,
        durationMs: 0,
        redactions: [],
        errors: [],
        ...result,
      };
    },
  };
}

const failing = (text = "exit status 1") =>
  fake(() => ({
    exitCode: 1,
    failure: "process",
    durationMs: 7,
    errors: [new Error(text)],
  }));

function kindOf(error: Error | null): string {
  assert.ok(error instanceof Failure, `not a Failure: ${String(error)}`);
  return error.kind;
}

function failureRecord(f: Fixture): Record<string, unknown> {
  return JSON.parse(
    readFileSync(join(f.dir, `${f.selection.name}.failure.json`), "utf8"),
  ) as Record<string, unknown>;
}

const hasFailureRecord = (f: Fixture) =>
  existsSync(join(f.dir, `${f.selection.name}.failure.json`));

function closed(fd: number): boolean {
  try {
    fstatSync(fd);
    return false;
  } catch {
    return true;
  }
}

function gate() {
  let open!: () => void;
  const ready = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, ready };
}

const passedClaim = (
  provider: string,
  overrides: Record<string, unknown> = {},
) =>
  cardBody(provider, {
    assertions: [
      {
        id: "CHECK-1",
        text: "First requirement",
        passed: true,
        evidence: "quote",
      },
    ],
    ...overrides,
  });

const realPublisher = (path: string, card: Scorecard) =>
  publishNoReplaceWithReceipt(
    path,
    marshalNormalizedScorecard(card),
    "scorecard",
  );

function workspace(t: test.TestContext): string {
  const dir = tempDir(t);
  writeFileSync(join(dir, "prompt.md"), "guidance");
  return dir;
}

const target = "skills/review/SKILL.md";
const bankPath = "evals/skills/review.md";
const rubric = "skills/review/references/rubric.md";
const readerPrompt = Buffer.from(
  "synthetic\n" +
    `Target: ${target} - read it in full first, plus any referenced files it tells you to load\n` +
    `Pinned scenario bank: ${bankPath}\n` +
    `Rubric: ${rubric}\n`,
);
const sha = createHash("sha256").update("## happy\n").digest("hex");
const startRecord = `${JSON.stringify({ ts: "t", tool: "start", files: 3, pageBytes: 30000 })}\n`;
const served = (path: string, page: number, pages: number) =>
  `${JSON.stringify({ ts: "t", tool: "read_packet_file", path, page, pages, bytes: 1, sha256: sha, ok: true })}\n`;
const completeLog =
  startRecord +
  served(target, 1, 1) +
  served(bankPath, 1, 2) +
  served(bankPath, 2, 2) +
  served(rubric, 1, 1);

/** A reader lane whose provider leaves `log` and, for Copilot, `raw` before its card. */

function largeBank(subCount: number, withArtifacts = false): string {
  const blocks = Array.from({ length: subCount }, (_, i) => {
    const n = i + 1;
    return [
      `### Sub ${n}`,
      "```text",
      `Run task ${n}.`,
      "```",
      "Assertions:",
      `- **S${n}-A:** Verifies sub-scenario ${n}.`,
      ...(withArtifacts && n === 1
        ? [
            "Artifacts:",
            "- **S1-A:** turn 1, source `in.txt`, output `outputs/out.txt`",
          ]
        : []),
      "",
    ].join("\n");
  });
  return [
    "# Pinned eval scenarios: review",
    "",
    "Global bank preamble.",
    "",
    "## happy",
    "Category lead instructions.",
    "",
    ...blocks,
    "## edge",
    "### Edge 1",
    "Assertions:",
    "- **E1-A:** Edge assertion.",
    "",
  ].join("\n");
}

function largePrompt(
  subCount: number,
  configuration: "with_skill" | "without_skill" = "with_skill",
) {
  const subs = Array.from(
    { length: subCount },
    (_, i) => `- s${i + 1}: Sub ${i + 1}`,
  ).join("\n");
  return Buffer.from(
    [
      configuration === "without_skill"
        ? "Target guidance: absent. Solve the scenario without the target skill; do not search for or load it."
        : `Target: ${asset} - read it in full first`,
      "Pinned scenario bank: _eval/bank.md",
      "Scenario heading: happy",
      "Rubric: _eval/rubric.md",
      `The asset must be exactly "${asset}".`,
      "",
      "Sub-scenarios under this heading:",
      "- s0: lead scenario (text before the first ###)",
      subs,
      "Exercise every listed sub-scenario, not only the lead. Cover each in the rubric scores and narrative evidence.",
      "",
      `Configuration: ${configuration}. Report this exact configuration.`,
      "",
    ].join("\n"),
  );
}

export {
  asset,
  bankPath,
  captureBank,
  capturedLane,
  cardBody,
  checkCaseMessages,
  closed,
  completeLog,
  failing,
  failureRecord,
  fake,
  frozenRubric,
  gate,
  hasFailureRecord,
  identityPrompt,
  kindOf,
  lane,
  largeBank,
  largePrompt,
  live,
  managed,
  managedGrade,
  passedClaim,
  plainPrompt,
  readerPrompt,
  realPublisher,
  rubric,
  runFixture,
  served,
  sha,
  sourcePacket,
  startRecord,
  target,
  tempDir,
  workspace,
  writeCapture,
};
