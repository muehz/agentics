import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  readEveryPage,
  writeReaderPacket,
} from "../cli/verbs/testing/cycle.ts";
import { encodeVendorOutput } from "../compare/shims/vendor-output.ts";
import { shouldRetry } from "../queue/retry.ts";
import { uniformScores, writeScorecardFile } from "../results/testing.ts";
import { FailureKind } from "../runs/failure.ts";
import { Status, type Outcome } from "../cycle/config.ts";
import type { CycleRunAssessment } from "../runs/assessment-run.ts";
import { openOutputs } from "./outputs.ts";
import { launchWithPlainStaging as launch } from "../testing/plain-stage.ts";
import { Failure, type Selection, type Transport } from "./run.ts";

const temps: string[] = [];
after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "agentics-rate-limit-run-"));
  temps.push(dir);
  return dir;
}

function makePacket(scenario: string): string {
  const packet = join(tempDir(), "packet");
  const prompt = Buffer.concat([
    writeReaderPacket(packet),
    Buffer.from(
      `The asset must be exactly "skills/demo/SKILL.md".\nScenario heading: ${scenario}\n`,
    ),
  ]);
  const bank = `# Demo\n\n## ${scenario}\n\nTask.\n`;
  mkdirSync(join(packet, "_eval"), { recursive: true });
  writeFileSync(join(packet, "_eval/bank.md"), bank);
  writeFileSync(
    join(packet, "_eval/subject-input.md"),
    `%% scenario ${scenario}\n%% case\nTask.\n`,
  );
  writeFileSync(join(packet, ".github/evals/skills/demo.md"), bank);
  writeFileSync(join(packet, "_eval/rubric.md"), "# Rubric\n");
  writeFileSync(join(packet, "prompt.md"), prompt);
  return packet;
}

function makeSelection(
  outDir: string,
  name: "claude" | "codex",
  model: string,
): Selection {
  const selection: Selection = {
    name,
    model,
    executable: `/bin/${name}`,
    configuration: "with_skill",
    inventory: null,
    publishGradedCard: async (path, card) => {
      await writeScorecardFile(path, card);
      return { committed: true, cleanupError: undefined };
    },
  };
  openOutputs(outDir, [selection]);
  return selection;
}

function incompleteAssessment(
  scenario: string,
  provider: string,
): CycleRunAssessment {
  return {
    source: { kind: "cycle" },
    cells: [
      {
        scenario,
        configuration: "with_skill",
        provider,
        disposition: "missing",
      },
    ],
  } as unknown as CycleRunAssessment;
}

test("rate-limit non-zero exit is classified as transport (inconclusive, no scorecard, retryable by queue)", async () => {
  const packet = makePacket("happy");
  const out = join(tempDir(), "out");
  mkdirSync(out);
  const selection = makeSelection(out, "claude", "claude-haiku-5-5");

  const transport: Transport = async (req) => {
    writeSync(
      req.stderr.fd,
      "Error: HTTP 429 Too Many Requests (rate_limit_error)\n",
    );
    closeSync(req.stdout.fd);
    closeSync(req.stderr.fd);
    if (req.reader) {
      closeSync(req.reader.log.fd);
      closeSync(req.reader.mcpConfig.fd);
    }
    return {
      stdoutPath: req.stdout.path,
      stderrPath: req.stderr.path,
      exitCode: 1,
      failure: "process",
      cancelled: false,
      durationMs: 120,
      redactions: [],
      errors: [
        new Error("exit code 1: managed command wait failed\nexit status 1"),
      ],
    };
  };

  const [res] = await launch(
    new AbortController().signal,
    [selection],
    packet,
    new Uint8Array(),
    60_000_000_000n,
    { transport },
  );

  assert.ok(res!.err instanceof Failure);
  assert.equal(res!.err.kind, FailureKind.Transport);
  assert.match(res!.err.message, /provider rate limited/);
  assert.equal(existsSync(join(out, "claude.scorecard.json")), false);
  assert.equal(existsSync(join(out, "claude.failure.json")), true);

  // Verify queue retries this inconclusive failure under existing rules.
  const outcome: Outcome = {
    classification: {
      Status: "incomplete",
      Reason: "",
      RetestRecommended: false,
    },
    status: Status.Incomplete,
    err: null,
    diagnostics: null,
    report: null,
    failures: [
      {
        scenario: "happy",
        configuration: "with_skill",
        provider: "claude",
        kind: res!.err.kind,
        err: res!.err,
      },
    ],
    record: null,
    comparison: "",
  };
  assert.equal(
    shouldRetry(
      new AbortController().signal,
      incompleteAssessment("happy", "claude"),
      outcome,
      false,
      true,
    ),
    true,
  );
});

test("rate-limit exit-0 error envelope is classified as transport (inconclusive and retryable)", async () => {
  const packet = makePacket("edge");
  const out = join(tempDir(), "out");
  mkdirSync(out);
  const selection = makeSelection(out, "codex", "gpt-6-luna");

  const transport: Transport = async (req) => {
    writeSync(req.stdout.fd, readEveryPage(req));
    writeSync(
      req.stdout.fd,
      '{"type":"error","message":"429 Too Many Requests: rate limit exceeded"}\n',
    );
    closeSync(req.stdout.fd);
    closeSync(req.stderr.fd);
    return {
      stdoutPath: req.stdout.path,
      stderrPath: req.stderr.path,
      exitCode: 0,
      cancelled: false,
      durationMs: 85,
      redactions: [],
      errors: [],
    };
  };

  const [res] = await launch(
    new AbortController().signal,
    [selection],
    packet,
    new Uint8Array(),
    60_000_000_000n,
    { transport },
  );

  assert.ok(res!.err instanceof Failure);
  assert.equal(res!.err.kind, FailureKind.Transport);
  assert.equal(existsSync(join(out, "codex.scorecard.json")), false);
  assert.equal(existsSync(join(out, "codex.failure.json")), true);
});

test("load-induced timeout and launcher contention are classified as inconclusive and retryable", async () => {
  for (const scenarioCase of [
    {
      name: "timeout",
      failure: "timeout" as const,
      expectedKind: FailureKind.Timeout,
      error: new Error("context deadline exceeded"),
    },
    {
      name: "launcher contention",
      failure: "process" as const,
      expectedKind: FailureKind.Process,
      error: new Error(
        "windows job launcher failed: startup deadline exceeded",
      ),
    },
  ]) {
    const packet = makePacket("routing_boundary");
    const out = join(tempDir(), "out");
    mkdirSync(out);
    const selection = makeSelection(out, "claude", "claude-haiku-5-5");

    const transport: Transport = async (req) => {
      closeSync(req.stdout.fd);
      closeSync(req.stderr.fd);
      if (req.reader) {
        closeSync(req.reader.log.fd);
        closeSync(req.reader.mcpConfig.fd);
      }
      return {
        stdoutPath: req.stdout.path,
        stderrPath: req.stderr.path,
        exitCode: null,
        failure: scenarioCase.failure,
        cancelled: false,
        durationMs: 500,
        redactions: [],
        errors: [scenarioCase.error],
      };
    };

    const [res] = await launch(
      new AbortController().signal,
      [selection],
      packet,
      new Uint8Array(),
      60_000_000_000n,
      { transport },
    );
    assert.ok(res!.err instanceof Failure, scenarioCase.name);
    assert.equal(res!.err.kind, scenarioCase.expectedKind, scenarioCase.name);
    assert.equal(existsSync(join(out, "claude.scorecard.json")), false);

    const outcome: Outcome = {
      classification: {
        Status: "incomplete",
        Reason: "",
        RetestRecommended: false,
      },
      status: Status.Incomplete,
      err: null,
      diagnostics: null,
      report: null,
      failures: [
        {
          scenario: "routing_boundary",
          configuration: "with_skill",
          provider: "claude",
          kind: res!.err.kind,
          err: res!.err,
        },
      ],
      record: null,
      comparison: "",
    };
    assert.equal(
      shouldRetry(
        new AbortController().signal,
        incompleteAssessment("routing_boundary", "claude"),
        outcome,
        false,
        true,
      ),
      true,
      scenarioCase.name,
    );
  }
});

test("negative: a healthy subject answer discussing HTTP 429 and rate limits is graded normally", async () => {
  const packet = makePacket("happy");
  const out = join(tempDir(), "out");
  mkdirSync(out);
  const selection = makeSelection(out, "claude", "claude-haiku-5-5");

  const transport: Transport = async (req) => {
    const stage =
      req.reader && req.reader.role !== "grader" ? "subject" : "grader";
    const delivered = readEveryPage(req);
    if (delivered) writeSync(req.stdout.fd, delivered);
    const body =
      stage === "subject"
        ? "Return HTTP 429 Too Many Requests with rate_limit_error and Retry-After header."
        : JSON.stringify({
            provider: "claude",
            model: "claude-haiku-5-5",
            asset: "skills/demo/SKILL.md",
            scenario: "happy",
            configuration: "with_skill",
            scores: uniformScores(5),
            evidence: ["Discussed HTTP 429 rate limiting cleanly"],
            highest_risk: "none",
            top_fix: "none",
            recommendation: "retest-as-is",
          });
    writeSync(
      req.stdout.fd,
      encodeVendorOutput(
        req.lane,
        body,
        req.jsonSchema ? ["--json-schema"] : [],
      ),
    );
    closeSync(req.stdout.fd);
    closeSync(req.stderr.fd);
    return {
      stdoutPath: req.stdout.path,
      stderrPath: req.stderr.path,
      exitCode: 0,
      cancelled: false,
      durationMs: 10,
      redactions: [],
      errors: [],
    };
  };

  const [res] = await launch(
    new AbortController().signal,
    [selection],
    packet,
    new Uint8Array(),
    60_000_000_000n,
    { transport },
  );
  assert.equal(res!.err, null);
  assert.equal(existsSync(join(out, "claude.scorecard.json")), true);
});
