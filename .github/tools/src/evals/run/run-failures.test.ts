import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { encodeVendorOutput } from "../compare/shims/vendor-output.ts";
import { artifactCapture } from "../cycle/artifacts.ts";
import type { Artifact } from "../evidence/bindings.ts";
import { digest } from "../evidence/validate.ts";
import type { ArtifactStage } from "../observation/artifacts.ts";
import { readerPageBytes } from "../provider/output-budget.ts";
import type { StageOverrides } from "../provider/stage.ts";
import { footer, header } from "../reader/paging.ts";
import { AssetKind } from "../results/kind.ts";
import {
  cycleArtifactEvidenceName,
  parseCycleArtifactEvidence,
} from "../runs/artifacts.ts";
import { FailureKind } from "../runs/failure.ts";
import { plainStaging } from "../testing/plain-stage.ts";
import {
  assetKind,
  Failure,
  launch,
  prepareSchema,
  request,
  within,
  type Selection,
} from "./run.ts";

import {
  asset,
  bankPath,
  captureBank,
  capturedLane,
  cardBody,
  closed,
  completeLog,
  failing,
  failureRecord,
  fake,
  gate,
  hasFailureRecord,
  identityPrompt,
  kindOf,
  lane,
  live,
  managed,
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
} from "./run-harness.ts";

test("negative: requested_model is the engine's model", async (t) => {
  const f = lane(t, "claude", {
    model: "claude-haiku-5-5",
    executable: "claude",
  });
  const { transport, requests } = fake((_, index) => ({
    text: index === 0 ? "subject response" : cardBody("claude"),
  }));
  const result = await runFixture(
    live(),
    f.selection,
    f.dir,
    identityPrompt,
    0n,
    {
      transport,
    },
  );
  assert.equal(result.err, null);
  assert.equal(requests[0]?.model, "claude-haiku-5-5");
  assert.equal(requests[1]?.model, "claude-haiku-5-5");
  assert.equal(f.published.length, 1);
  assert.equal(f.published[0]?.card.requestedModel, "claude-haiku-5-5");
  assert.equal(f.published[0]?.card.reportedModel, "x-reported");
});

test("an injected staging opens the packet source and the parent of every stage", async (t) => {
  const f = lane(t, "claude", {
    model: "claude-haiku-5-5",
    executable: "claude",
  });
  const sources: string[] = [];
  const parents: string[] = [];
  const staging: StageOverrides = {
    openSource: (dir) => {
      sources.push(dir);
      return plainStaging.openSource!(dir);
    },
    openParent: (dir) => {
      parents.push(dir);
      return plainStaging.openParent!(dir);
    },
  };
  const sent: string[] = [];
  const { transport } = fake((req, index) => {
    if (index === 0) {
      assert.equal(existsSync(join(req.packetDir, "candidate.md")), false);
      assert.equal(existsSync(join(req.packetDir, "_eval")), false);
      assert.equal(existsSync(join(req.packetDir, "prompt.md")), false);
      sent.push(readFileSync(req.promptFile, "utf8"));
    }
    return { text: index === 0 ? "subject response" : cardBody("claude") };
  });
  const result = await runFixture(
    live(),
    f.selection,
    f.dir,
    identityPrompt,
    0n,
    { transport, staging },
  );
  assert.equal(result.err, null);
  assert.deepEqual(sources, [join(f.dir, "packet")]);
  // The packet stage, the conversation's directory, its message and the
  // grader evidence stage.
  assert.equal(parents.length, 4);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /---\n\nDo the task\.$/);
  assert.equal(f.published.length, 1);
});

test("a successful card carries the configuration, the duration and its path, and leaves no failure record", async (t) => {
  const f = lane(t, "copilot", { configuration: "without_skill" });
  const { transport } = fake((_, index) => ({
    text:
      index === 0
        ? "subject response"
        : cardBody("copilot", { configuration: "without_skill" }),
    durationMs: index === 0 ? 700 : 534,
  }));
  const result = await runFixture(live(), f.selection, f.dir, plainPrompt, 0n, {
    transport,
  });
  assert.deepEqual(result, {
    name: "copilot",
    err: null,
    durationMs: 1234,
    warnings: [],
  });
  assert.equal(f.published[0]?.path, join(f.dir, "copilot.scorecard.json"));
  const card = f.published[0]?.card;
  assert.equal(card?.configuration, "without_skill");
  assert.equal(card?.durationMs, 1234n);
  assert.equal(card?.requestedModel, "copilot-model");
  assert.deepEqual(card?.artifacts, []);
  assert.equal(hasFailureRecord(f), false);
});

test("a nonzero exit is a process failure that keeps the streams and records the diagnostic", async (t) => {
  const f = lane(t, "codex", { model: "gpt-pinned" });
  const text = "exit code 1 (stderr: x.stderr): exit status 1";
  const { transport } = fake(() => ({
    raw: "partial output",
    exitCode: 1,
    failure: "process",
    durationMs: 42,
    errors: [new Error(text), new Error("close stdout")],
  }));
  const result = await runFixture(live(), f.selection, f.dir, plainPrompt, 0n, {
    transport,
  });
  assert.equal(kindOf(result.err), FailureKind.Process);
  assert.equal(result.err?.message, `subject: ${text}\nclose stdout`);
  assert.equal(result.durationMs, 42);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(failureRecord(f), {
    provider: "codex",
    requested_model: "gpt-pinned",
    duration_ms: 42,
    diagnostic: `subject: ${text}\nclose stdout`,
  });
  assert.equal(
    readFileSync(join(f.dir, "codex.stdout"), "utf8"),
    "partial output",
  );
  assert.ok(existsSync(join(f.dir, "codex.stderr")));
  assert.equal(f.published.length, 0);
  assert.equal(existsSync(join(f.dir, "codex.scorecard.json")), false);
});

test("negative: the lane's own expiry gains the timed out label once, here", async (t) => {
  const f = lane(t, "codex");
  const parent = live();
  const text = "subject: timed out after 2s: context deadline exceeded";
  const { transport, requests } = fake(() => ({
    exitCode: null,
    failure: "timeout",
    errors: [new Error("context deadline exceeded")],
  }));
  const result = await runFixture(
    parent,
    f.selection,
    f.dir,
    plainPrompt,
    2_000_000_000n,
    { transport },
  );
  assert.equal(requests[0]?.timeoutMs, 2000);
  assert.equal(requests[0]?.signal, parent);
  assert.equal(kindOf(result.err), FailureKind.Timeout);
  assert.equal(result.err?.message, text);
  assert.equal(result.err?.message.split("timed out after").length, 2);
  assert.equal(failureRecord(f).diagnostic, text);
});

for (const [timeout, milliseconds, printed] of [
  [1001n, 0.001001, "1.001µs"],
  [1_000_000_100n, 1000.0001, "1.0000001s"],
] as const)
  test(`negative: a ${printed} lane budget prints Go's exact duration`, async (t) => {
    const f = lane(t, "codex");
    const { transport, requests } = fake(() => ({
      exitCode: null,
      failure: "timeout",
      errors: [new Error("deadline one"), new Error("deadline two")],
    }));
    const result = await runFixture(
      live(),
      f.selection,
      f.dir,
      plainPrompt,
      timeout,
      { transport },
    );
    assert.equal(requests[0]?.timeoutMs, milliseconds);
    assert.equal(kindOf(result.err), FailureKind.Timeout);
    assert.equal(
      result.err?.message,
      `subject: timed out after ${printed}: deadline one\ndeadline two`,
    );
  });

test("negative: cancelled is checked before timeout", async (t) => {
  const f = lane(t, "codex");
  const { transport } = fake(() => ({
    exitCode: null,
    cancelled: true,
    failure: "timeout",
    errors: [new Error("parent reason")],
  }));
  const result = await runFixture(
    live(),
    f.selection,
    f.dir,
    plainPrompt,
    3_600_000_000_000n,
    { transport },
  );
  assert.equal(kindOf(result.err), FailureKind.Cancelled);
  assert.doesNotMatch(result.err?.message ?? "", /timed out after/);
});

test("a failed transport with no class is a process failure, and a rejected transport still yields a record", async (t) => {
  const plain = lane(t, "codex");
  const first = await runFixture(
    live(),
    plain.selection,
    plain.dir,
    plainPrompt,
    0n,
    {
      transport: fake(() => ({ errors: [new Error("redaction failed")] }))
        .transport,
    },
  );
  assert.equal(kindOf(first.err), FailureKind.Process);

  const rejected = lane(t, "codex");
  const second = await runFixture(
    live(),
    rejected.selection,
    rejected.dir,
    plainPrompt,
    0n,
    {
      transport: async (req) => {
        closeSync(req.stdout.fd);
        closeSync(req.stderr.fd);
        throw new Error("transport broke");
      },
    },
  );
  assert.equal(kindOf(second.err), FailureKind.Process);
  assert.equal(second.err?.message, "subject: transport broke");
  assert.equal(second.durationMs, 0);
  assert.equal(failureRecord(rejected).diagnostic, "subject: transport broke");
});

test("negative: an unreadable envelope is a transport failure", async (t) => {
  const f = lane(t, "codex");
  const { transport } = fake(() => ({ raw: "not an envelope" }));
  const result = await runFixture(live(), f.selection, f.dir, plainPrompt, 0n, {
    transport,
  });
  assert.equal(kindOf(result.err), FailureKind.Transport);
  assert.match(
    result.err?.message ?? "",
    /^subject evidence: invalid codex output: /,
  );
  assert.equal(f.published.length, 0);
  assert.equal(failureRecord(f).diagnostic, result.err?.message);
});

test("negative: an inventory mismatch is a grader failure and any other card refusal is a scorecard failure", async (t) => {
  const scores = {
    routing_accuracy: 5,
    workflow_completeness: 4,
    reference_utilization: 5,
    output_quality: 5,
    boundary_discipline: 5,
  };
  const missing = lane(t, "codex");
  const refused = await runFixture(
    live(),
    missing.selection,
    missing.dir,
    plainPrompt,
    0n,
    {
      transport: fake((_, index) => ({
        text: index === 0 ? "subject response" : cardBody("codex", { scores }),
      })).transport,
    },
  );
  assert.equal(kindOf(refused.err), FailureKind.Scorecard);
  assert.match(refused.err?.message ?? "", /^grader: invalid scorecard: /);
  assert.equal(missing.published.length, 0);

  const pinned = lane(t, "codex", {
    inventory: new Map([["CHECK-1", "First requirement"]]),
  });
  const body = cardBody("codex", {
    assertions: [
      { id: "CHECK-9", text: "Other", passed: true, evidence: "quote" },
    ],
  });
  const mismatched = await runFixture(
    live(),
    pinned.selection,
    pinned.dir,
    plainPrompt,
    0n,
    {
      transport: fake((_, index) => ({
        text: index === 0 ? "subject response" : body,
      })).transport,
    },
  );
  assert.equal(kindOf(mismatched.err), FailureKind.Grader);
  assert.match(
    mismatched.err?.message ?? "",
    /^grader: scorecard assertion ids do not match the bank: /,
  );
  assert.equal(pinned.published.length, 0);
});

/** One Codex command event line whose output is `bytes` ASCII bytes. */
function commandLine(
  bytes: number,
  { command = "cat big.txt", status = "completed", exitCode = 0 } = {},
): string {
  return `${JSON.stringify({
    type: "item.completed",
    item: {
      id: "item_0",
      type: "command_execution",
      command,
      aggregated_output: "x".repeat(bytes),
      exit_code: exitCode,
      status,
    },
  })}\n`;
}

/** The lane's card envelope as the vendor prints it. */
const envelope = (name: string) =>
  encodeVendorOutput(name, cardBody(name), []).toString("utf8");

async function budgeted(t: test.TestContext, name: string, raw: string) {
  const f = lane(t, name);
  const result = await runFixture(live(), f.selection, f.dir, plainPrompt, 0n, {
    transport: fake((_, index) =>
      index === 0 ? { raw } : { text: cardBody(name) },
    ).transport,
  });
  return { f, err: result.err };
}

test("negative: a codex output over its budget is truncated and publishes no card", async (t) => {
  for (const options of [{}, { status: "failed", exitCode: 1 }]) {
    const { f, err } = await budgeted(
      t,
      "codex",
      commandLine(40001, options) + envelope("codex"),
    );
    assert.equal(kindOf(err), FailureKind.Truncated);
    assert.ok(hasFailureRecord(f));
    assert.equal(f.published.length, 0);
  }
});

test("a codex output at its budget, or with no command, publishes its card", async (t) => {
  for (const raw of [
    commandLine(40000) + envelope("codex"),
    envelope("codex"),
  ]) {
    const { f, err } = await budgeted(t, "codex", raw);
    assert.equal(err, null);
    assert.equal(f.published.length, 1);
  }
});

test("claude and copilot lanes have no output budget", async (t) => {
  for (const [name, raw] of [
    ["claude", `{"type":"system"}\n${commandLine(40001)}${envelope("claude")}`],
    ["copilot", commandLine(40001) + envelope("copilot")],
  ] as const) {
    const { f, err } = await budgeted(t, name, raw);
    assert.equal(err, null, name);
    assert.ok(!hasFailureRecord(f), name);
    assert.equal(f.published.length, 1, name);
  }
});

test("negative: truncation outranks an invalid card", async (t) => {
  const { f, err } = await budgeted(
    t,
    "codex",
    `${commandLine(40001)}${JSON.stringify({
      type: "item.completed",
      item: { id: "item_1", type: "agent_message", text: "not json" },
    })}\n{"type":"turn.completed"}\n`,
  );
  assert.equal(kindOf(err), FailureKind.Truncated);
  assert.equal(f.published.length, 0);
});

test("negative: the truncation message names the largest command and the count", async (t) => {
  const command = "c".repeat(200);
  const { err } = await budgeted(
    t,
    "codex",
    commandLine(50000, { command: "first" }) +
      commandLine(222938, { command }) +
      commandLine(100) +
      commandLine(222938, { command: "tied later" }) +
      envelope("codex"),
  );
  assert.equal(
    err?.message,
    `subject: codex read 222938 bytes in one command (${"c".repeat(120)} …), over its 40000-byte output budget; 3 of 4 commands were over`,
  );
  const short = await budgeted(
    t,
    "codex",
    commandLine(40001, { command: "ls" }) + envelope("codex"),
  );
  assert.equal(
    short.err?.message,
    "subject: codex read 40001 bytes in one command (ls), over its 40000-byte output budget; 1 of 1 commands were over",
  );
});

test("negative: the truncation message carries no raw control characters from the command", async (t) => {
  const { err } = await budgeted(
    t,
    "codex",
    commandLine(40001, { command: "printf '\u001b[2J'\u0007" }) +
      envelope("codex"),
  );
  assert.equal(
    err?.message,
    "subject: codex read 40001 bytes in one command (printf '\\x1b[2J'\\a), over its 40000-byte output budget; 1 of 1 commands were over",
  );
  assert.doesNotMatch(err?.message ?? "", /\p{Cc}/u);
  // The cut counts the command's own code points, so an escape is never split.
  const long = await budgeted(
    t,
    "codex",
    commandLine(40001, {
      command: `${"c".repeat(119)}\u001b${"d".repeat(10)}`,
    }) + envelope("codex"),
  );
  assert.equal(
    long.err?.message,
    `subject: codex read 40001 bytes in one command (${"c".repeat(119)}\\x1b …), over its 40000-byte output budget; 1 of 1 commands were over`,
  );
});

test("negative: unreadable codex stdout skips the budget and fails as transport", async (t) => {
  const f = lane(t, "codex");
  const { transport } = fake(() => ({ raw: envelope("codex") }));
  const result = await runFixture(live(), f.selection, f.dir, plainPrompt, 0n, {
    transport: async (req) => {
      const done = await transport(req);
      rmSync(req.stdout.path);
      return done;
    },
  });
  assert.equal(kindOf(result.err), FailureKind.Transport);
  assert.equal(f.published.length, 0);
});

function artifactStage(present?: boolean): ArtifactStage {
  const declaration = {
    turn: 1,
    source: "in.txt",
    path: "outputs/out.txt",
    assertion_id: "CHECK-1",
  };
  const records: Artifact[] = [];
  if (present !== undefined)
    records.push({
      file: "codex.artifact-0",
      source: declaration.source,
      path: declaration.path,
      assertion_id: declaration.assertion_id,
      present,
      bytes: present ? 2 : 0,
      sha256: "",
      matches: present,
    });
  return {
    declarations: [declaration],
    records,
    totalBytes: { value: 0 },
  };
}

const capturedArtifactName = "codex.artifact-001.bin";

async function runArtifactInventoryLane(
  t: test.TestContext,
  { extraOutput = false, withCapture = true } = {},
) {
  const source = Buffer.from("fixture bytes\n");
  const inputs = new Map([["in.txt", source]]);
  const stage = artifactStage();
  const env = { AGENTICS_TEST: "artifact-output-inventory" };
  const f = lane(t, "codex", {
    artifacts: stage,
    artifactInputs: inputs,
    expectedArtifactDeclarations: [...stage.declarations],
    env,
    inventory: new Map([["CHECK-1", "First requirement"]]),
    publishGradedCard: realPublisher,
  });
  let captures = 0;
  if (withCapture) {
    const capture = artifactCapture(
      f.dir,
      "codex",
      { declarations: [...stage.declarations], inputs },
      stage,
      env,
    );
    f.selection.postExecution = async (dir) => {
      captures++;
      await capture(dir);
    };
  }

  const packet = sourcePacket(f.dir, identityPrompt, captureBank);
  const provider = managed((req, spec, index) => {
    if (index === 0) {
      const outputs = join(spec.cwd, "outputs");
      mkdirSync(outputs);
      writeFileSync(
        join(outputs, "out.txt"),
        readFileSync(join(spec.cwd, "in.txt")),
      );
      if (extraOutput) writeFileSync(join(outputs, "extra.txt"), "extra");
    }
    const body =
      index === 0 ? "subject created outputs/out.txt" : passedClaim("codex");
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, body, spec.args));
  });
  const result = await within(
    live(),
    f.selection,
    packet,
    plainPrompt,
    0n,
    provider.deps,
  );
  return {
    f,
    result,
    stage,
    captures,
    source,
    provider,
    evidencePath: join(f.dir, cycleArtifactEvidenceName("codex")),
  };
}

for (const withCapture of [true, false])
  test(`a clean provider exit with an undeclared output fails ${withCapture ? "before capture" : "with no capture hook"}`, async (t) => {
    const { f, result, stage, captures, provider, evidencePath } =
      await runArtifactInventoryLane(t, {
        extraOutput: true,
        withCapture,
      });
    if (withCapture)
      assert.equal(
        captures,
        0,
        "capture must not run for an undeclared output",
      );
    assert.equal(
      provider.requests.length,
      1,
      "grader must not launch when subject creates an undeclared output",
    );
    assert.equal(kindOf(result.err), FailureKind.Process);
    const diagnostic =
      "subject: artifact output verification failed: outputs/extra.txt";
    assert.equal(result.err?.message, diagnostic);
    assert.deepEqual(failureRecord(f), {
      provider: "codex",
      requested_model: "codex-model",
      duration_ms: result.durationMs,
      diagnostic,
    });
    assert.deepEqual(stage.records, []);
    assert.equal(existsSync(join(f.dir, capturedArtifactName)), false);
    assert.equal(existsSync(evidencePath), false);
    assert.equal(existsSync(f.selection.scorecard!), false);
  });

test("a clean provider exit with only the declared output captures and publishes the card", async (t) => {
  const { f, result, stage, captures, source, provider, evidencePath } =
    await runArtifactInventoryLane(t);
  assert.equal(result.err, null);
  assert.equal(captures, 1);
  assert.equal(provider.requests.length, 2);
  const artifact = {
    file: capturedArtifactName,
    source: "in.txt",
    path: "outputs/out.txt",
    assertion_id: "CHECK-1",
    present: true,
    bytes: source.length,
    sha256: digest(source),
    matches: true,
  };
  assert.deepEqual(stage.records, [artifact]);
  assert.deepEqual(readFileSync(join(f.dir, artifact.file)), source);
  const evidence = parseCycleArtifactEvidence(readFileSync(evidencePath));
  assert.equal(evidence.proofs?.length, 1);
  assert.equal(evidence.proofs[0]?.raw_output_sha256, artifact.sha256);
  assert.equal(evidence.proofs[0]?.source_sha256, artifact.sha256);
  const card = JSON.parse(readFileSync(f.selection.scorecard!, "utf8"));
  assert.deepEqual(card.artifacts, [artifact]);
  assert.equal(hasFailureRecord(f), false);
});

test("negative: a capture contradicting a passed claim is a grader failure", async (t) => {
  const f = capturedLane(t);
  const provider = managed((req, spec, index) => {
    if (req.reader) writeFileSync(req.reader.log.path, completeLog);
    writeSync(
      req.stdout.fd,
      encodeVendorOutput(
        req.lane,
        index === 0 ? "subject found no evidence" : passedClaim("claude"),
        spec.args,
      ),
    );
  });
  const result = await within(
    live(),
    f.selection,
    f.packet,
    plainPrompt,
    0n,
    provider.deps,
  );
  assert.equal(provider.requests.length, 2);
  assert.equal(kindOf(result.err), FailureKind.Grader);
  assert.match(
    result.err?.message ?? "",
    /^grader: artifact assertion CHECK-1 passed but outputs\/out\.txt is missing/,
  );
  assert.equal(f.published.length, 0);
  assert.ok(hasFailureRecord(f));
});

test("negative: a failed card publication is an io failure", async (t) => {
  const f = lane(t, "codex", { publishGradedCard: realPublisher });
  writeFileSync(f.selection.scorecard!, "existing evidence");
  const { transport } = fake(() => ({ text: cardBody("codex") }));
  const result = await runFixture(live(), f.selection, f.dir, plainPrompt, 0n, {
    transport,
  });
  assert.equal(kindOf(result.err), FailureKind.IO);
  assert.match(result.err?.message ?? "", /publish scorecard/);
  assert.equal(
    readFileSync(f.selection.scorecard!, "utf8"),
    "existing evidence",
  );
  assert.equal(failureRecord(f).diagnostic, result.err?.message);
});

test("negative: a failure record that cannot be written outranks the original kind", async (t) => {
  const f = lane(t, "claude");
  writeFileSync(join(f.dir, "claude.failure.json"), "existing evidence");
  const result = await runFixture(live(), f.selection, f.dir, plainPrompt, 0n, {
    transport: failing().transport,
  });
  assert.equal(kindOf(result.err), FailureKind.IO);
  const lines = (result.err?.message ?? "").split("\n");
  assert.equal(lines[0], "subject: exit status 1");
  assert.match(lines[1] ?? "", /^publish launch failure /);
  assert.equal(
    readFileSync(join(f.dir, "claude.failure.json"), "utf8"),
    "existing evidence",
  );
});

for (const collide of [false, true])
  test(`negative: a grader schema preparation failure is ${collide ? "io when its record cannot be written" : "process"} and stops before the grader invocation`, async (t) => {
    const f = lane(t, "codex");
    // A directory where the schema file belongs makes preparation fail.
    mkdirSync(join(f.dir, "codex.schema.json"));
    if (collide)
      writeFileSync(join(f.dir, "codex.failure.json"), "existing evidence");
    const { transport, requests } = fake(() => ({
      text: "subject response",
      durationMs: 7,
    }));
    const result = await runFixture(
      live(),
      f.selection,
      f.dir,
      identityPrompt,
      0n,
      { transport },
    );
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.outputSchemaPath, undefined);
    assert.equal(
      kindOf(result.err),
      collide ? FailureKind.IO : FailureKind.Process,
    );
    const lines = (result.err?.message ?? "").split("\n");
    assert.match(
      lines[0] ?? "",
      /^grader preparation: write codex scorecard schema: /,
    );
    if (collide) assert.match(lines[1] ?? "", /^publish launch failure /);
    else {
      assert.equal(lines.length, 1);
      assert.deepEqual(failureRecord(f), {
        provider: "codex",
        requested_model: "codex-model",
        duration_ms: 7,
        diagnostic: result.err?.message,
      });
    }
    assert.equal(result.durationMs, 7);
    assert.ok(closed(f.selection.stdout!.fd), "stdout stays open");
    assert.ok(closed(f.selection.stderr!.fd), "stderr stays open");
  });

test("negative: a lane without reserved streams never reaches the transport", async (t) => {
  const dir = tempDir(t);
  const { transport, requests } = fake(() => ({}));
  const result = await runFixture(
    live(),
    {
      name: "codex",
      model: "m",
      configuration: "",
      inventory: null,
      publishCard: async () => {},
    },
    dir,
    plainPrompt,
    0n,
    { transport },
  );
  assert.equal(requests.length, 0);
  assert.equal(kindOf(result.err), FailureKind.IO);
  assert.match(
    result.err?.message ?? "",
    /^subject preparation: codex has no reserved stdout and stderr\n/,
  );
});

// The typecheck is the assertion: a selection with only the members Go's
// trigger and corpus wiring sets must be accepted without a card publisher.
test("a request needs no configuration, inventory or card publisher", () => {
  const built = request({
    name: "claude",
    model: "claude-model",
    executable: "/bin/claude",
    cleanupTimeout: 1_000_000_000n,
  });
  assert.equal(built.lane, "claude");
  assert.equal(built.cleanupTimeoutMs, 1000);
});

test("negative: artifactWrites is empty without a stage and with a stage that declares nothing", (t) => {
  const base = lane(t, "codex").selection;
  assert.deepEqual(request(base).artifactWrites, []);
  assert.deepEqual(request({ ...base, artifacts: null }).artifactWrites, []);
  assert.deepEqual(
    request({
      ...base,
      artifacts: { declarations: [], records: [], totalBytes: { value: 0 } },
    }).artifactWrites,
    [],
  );
  assert.deepEqual(
    request({ ...base, artifacts: artifactStage(true) }).artifactWrites,
    ["outputs/out.txt"],
  );
});

test("negative: verify passes without a stage and rejects an edited packet file with one", async (t) => {
  const base = lane(t, "codex").selection;

  const free = workspace(t);
  const unstaged = request(base);
  await unstaged.preExecution(free);
  writeFileSync(join(free, "prompt.md"), "rewritten");
  await unstaged.verify(free);

  const dir = workspace(t);
  const staged = request({
    ...base,
    artifacts: artifactStage(true),
    artifactInputs: new Map([["in.txt", Buffer.from("in")]]),
  });
  await staged.preExecution(dir);
  assert.equal(readFileSync(join(dir, "in.txt"), "utf8"), "in");
  // Declared inputs and outputs may change; evaluated guidance may not.
  mkdirSync(join(dir, "outputs"));
  writeFileSync(join(dir, "outputs", "out.txt"), "in");
  writeFileSync(join(dir, "in.txt"), "changed");
  await staged.verify(dir);
  writeFileSync(join(dir, "prompt.md"), "rewritten");
  await assert.rejects(staged.verify(dir), {
    message:
      "artifact staged packet changed: non-output file inventory or bytes differ",
  });
});

test("preExecution names the phase that failed", async (t) => {
  const base = lane(t, "codex").selection;
  const dir = workspace(t);
  mkdirSync(join(dir, "outputs"));
  await assert.rejects(
    request({
      ...base,
      artifactInputs: new Map([["in.txt", Buffer.from("in")]]),
    }).preExecution(dir),
    /^Error: stage provider packet: artifact workspace already holds outputs\//,
  );
  await assert.rejects(
    request({ ...base, artifacts: artifactStage(true) }).preExecution(
      join(dir, "absent"),
    ),
    /^Error: snapshot artifact packet: /,
  );
});

test("request carries the caller's environment, hook and cleanup budget, and within adds the launch inputs", async (t) => {
  const env = { AGENTICS_TEST: "1" };
  const postExecution = async () => {};
  const f = lane(t, "copilot", {
    executable: "C:/bin/copilot.exe",
    env,
    postExecution,
    cleanupTimeout: 2_500_000_000n,
  });
  const built = request(f.selection);
  assert.equal(built.lane, "copilot");
  assert.equal(built.model, "copilot-model");
  assert.equal(built.executable, "C:/bin/copilot.exe");
  assert.equal(built.env, env);
  assert.equal(built.postExecution, postExecution);
  assert.equal(
    "postExecution" in request({ ...f.selection, postExecution: undefined }),
    false,
  );
  assert.equal(built.cleanupTimeoutMs, 2500);
  assert.equal(built.stdout, f.selection.stdout);
  assert.equal(built.stderr, f.selection.stderr);
  assert.equal("stage" in built, false);
  assert.equal(
    "cleanupTimeoutMs" in request({ ...f.selection, cleanupTimeout: 0n }),
    false,
  );
  assert.equal(
    "cleanupTimeoutMs" in
      request({ ...f.selection, cleanupTimeout: undefined }),
    false,
  );

  const { transport, requests } = failing();
  await runFixture(live(), f.selection, f.dir, plainPrompt, 1n, { transport });
  const sent = requests[0]!;
  assert.notEqual(sent.packetDir, f.dir);
  assert.match(sent.promptFile, /message\.md$/);
  assert.equal(existsSync(sent.packetDir), false);
  assert.equal(existsSync(sent.promptFile), false);
  // One nanosecond must stay a positive budget at the launch boundary.
  assert.equal(sent.timeoutMs, 1e-6);
  assert.equal(sent.env, env);
  assert.equal(sent.postExecution, postExecution);
  assert.equal(sent.cleanupTimeoutMs, 2500);
});

test("negative: schema selection leaves an unsupported or already pinned lane free-form", async (t) => {
  const sent = async (
    name: string,
    prompt: Uint8Array,
    overrides: Partial<Selection> = {},
  ) => {
    const f = lane(t, name, { executable: name, ...overrides });
    return { f, request: await prepareSchema(f.selection, prompt) };
  };

  const unpinned = await sent("codex", plainPrompt);
  assert.equal(unpinned.request.outputSchemaPath, undefined);
  assert.equal(unpinned.request.jsonSchema, undefined);
  assert.equal(existsSync(join(unpinned.f.dir, "codex.schema.json")), false);

  const copilot = await sent("copilot", identityPrompt);
  assert.equal(copilot.request.outputSchemaPath, undefined);
  assert.equal(copilot.request.jsonSchema, undefined);

  const presetJson = await sent("codex", identityPrompt, {
    jsonSchema: '{"type":"object"}',
  });
  assert.equal(presetJson.request.jsonSchema, '{"type":"object"}');
  assert.equal(presetJson.request.outputSchemaPath, undefined);
  assert.equal(existsSync(join(presetJson.f.dir, "codex.schema.json")), false);

  const presetPath = await sent("claude", identityPrompt, {
    outputSchemaPath: "preset.schema.json",
  });
  assert.equal(presetPath.request.outputSchemaPath, "preset.schema.json");
  assert.equal(presetPath.request.jsonSchema, undefined);

  const claude = await sent("claude", identityPrompt);
  const inline = JSON.parse(claude.request.jsonSchema ?? "null") as {
    properties: { asset: { enum: string[] } };
  };
  assert.deepEqual(inline.properties.asset.enum, [asset]);
  assert.equal(claude.request.outputSchemaPath, undefined);
  // The caller's selection is read, never written.
  assert.equal(claude.f.selection.jsonSchema, undefined);

  const codex = await sent("codex", identityPrompt);
  const schemaPath = codex.request.outputSchemaPath ?? "";
  assert.equal(dirname(schemaPath), dirname(codex.f.selection.stdout!.path));
  assert.ok(schemaPath.endsWith("codex.schema.json"));
  assert.ok(existsSync(schemaPath));
  assert.equal(codex.request.jsonSchema, undefined);
});

test(
  "negative: a Claude Windows batch shim fails closed before launching subject or grader",
  {
    skip:
      process.platform !== "win32"
        ? "a batch shim exists only on Windows"
        : false,
  },
  async (t) => {
    for (const prompt of [identityPrompt, plainPrompt]) {
      const f = lane(t, "claude", { executable: "C:\\npm\\claude.cmd" });
      const { transport, requests } = fake((_, index) => ({
        text: index === 0 ? "subject response" : cardBody("claude"),
      }));
      const result = await runFixture(live(), f.selection, f.dir, prompt, 0n, {
        transport,
      });
      assert.equal(kindOf(result.err), FailureKind.Process);
      assert.match(
        result.err?.message ?? "",
        /is a Windows batch shim and cannot pass --json-schema/,
      );
      assert.equal(requests.length, 0);
      assert.deepEqual(f.published, []);
    }
    const direct = lane(t, "claude", { executable: "claude" });
    const directResult = await runFixture(
      live(),
      direct.selection,
      direct.dir,
      identityPrompt,
      0n,
      {
        transport: fake((_, index) => ({
          text: index === 0 ? "subject response" : cardBody("claude"),
        })).transport,
      },
    );
    assert.equal(directResult.err, null);
    assert.equal(
      readFileSync(join(direct.dir, "claude.grader.stderr.txt"), "utf8"),
      "",
    );
  },
);

test(
  "negative: a Claude batch shim whose schema is already pinned writes no note",
  {
    skip:
      process.platform !== "win32"
        ? "a batch shim exists only on Windows"
        : false,
  },
  async (t) => {
    for (const preset of [
      { jsonSchema: '{"type":"object"}' },
      { outputSchemaPath: "preset.schema.json" },
    ]) {
      const f = lane(t, "claude", {
        executable: "C:\\npm\\claude.cmd",
        ...preset,
      });
      await runFixture(live(), f.selection, f.dir, identityPrompt, 0n, {
        transport: fake((_, index) => ({
          text: index === 0 ? "subject response" : cardBody("claude"),
        })).transport,
      });
      assert.equal(
        readFileSync(join(f.dir, "claude.grader.stderr.txt"), "utf8"),
        "",
      );
    }
  },
);

test("negative: a Claude lane with a prepared schema reads the structured output", async (t) => {
  const f = lane(t, "claude", { executable: "claude" });
  const card = cardBody("claude");
  const { transport, requests } = fake((_, index) =>
    index === 0
      ? { text: "subject response" }
      : {
          raw: `{"type":"result","subtype":"success","is_error":false,"result":"Here is the scorecard you asked for.","structured_output":${card}}`,
        },
  );
  const result = await runFixture(
    live(),
    f.selection,
    f.dir,
    identityPrompt,
    0n,
    {
      transport,
    },
  );
  assert.equal(requests[0]?.jsonSchema, undefined);
  assert.ok(requests[1]?.jsonSchema);
  assert.equal(result.err, null);
  assert.equal(f.published.length, 1);
  assert.equal(f.published[0]?.card.asset, asset);
  assert.equal(f.published[0]?.card.topFix, "Add one line.");
});

for (const name of ["codex", "claude"])
  for (const [label, inventory] of [
    [
      "pinned",
      new Map([
        ["CHECK-1", "First requirement"],
        ["CHECK-2", "Second requirement"],
      ]),
    ],
    ["generic", null],
    ["empty", new Map<string, string>()],
  ] as const)
    // oracle: TestPrepareSchemaRetainsAssertionInventory (codex and claude, pinned, generic and empty)
    test(`prepareSchema keeps the assertion inventory: ${name}/${label}`, async (t) => {
      const { selection } = lane(t, name, { executable: name, inventory });
      const prepared = await prepareSchema(
        selection,
        Buffer.from(
          `Scenario heading: happy\nasset must be exactly "skills/docs/SKILL.md"\n`,
        ),
      );
      const data =
        name === "codex"
          ? readFileSync(prepared.outputSchemaPath!, "utf8")
          : prepared.jsonSchema!;
      const schema = JSON.parse(data) as {
        properties: { assertions: Record<string, unknown> };
      };
      const assertions = schema.properties.assertions;
      const items = assertions.items as Record<string, unknown>;
      if (inventory === null) {
        assert.equal("minItems" in assertions, false);
        assert.equal("maxItems" in assertions, false);
      } else {
        assert.equal(assertions.minItems, inventory.size);
        assert.equal(assertions.maxItems, inventory.size);
      }
      if (inventory === null || inventory.size === 0) {
        assert.equal("anyOf" in items, false);
        const properties = items.properties as Record<
          string,
          { pattern: string }
        >;
        assert.equal(properties.id?.pattern, "\\S");
        assert.equal(properties.text?.pattern, "\\S");
      } else {
        const alternatives = items.anyOf as {
          properties: { id: { enum: string[] }; text: { enum: string[] } };
        }[];
        assert.deepEqual(
          new Map(
            alternatives.map((a) => {
              assert.equal(a.properties.id.enum.length, 1);
              assert.equal(a.properties.text.enum.length, 1);
              return [a.properties.id.enum[0]!, a.properties.text.enum[0]!];
            }),
          ),
          inventory,
        );
      }
      assert.equal(selection.outputSchemaPath, undefined);
      assert.equal(selection.jsonSchema, undefined);
      assert.notEqual(prepared, selection);
    });

test("warnings from both Codex streams reach the result", async (t) => {
  const f = lane(t, "codex");
  const raw = (message: string, answer: string) =>
    [
      JSON.stringify({ type: "error", message }),
      JSON.stringify({
        type: "item.completed",
        item: { type: "agent_message", text: answer },
      }),
      '{"type":"turn.completed"}',
    ].join("\n");
  const result = await runFixture(live(), f.selection, f.dir, plainPrompt, 0n, {
    transport: fake((_, index) => ({
      raw:
        index === 0
          ? raw("subject recovered", "subject response")
          : raw("grader recovered", cardBody("codex")),
    })).transport,
  });
  assert.equal(result.err, null);
  assert.deepEqual(result.warnings, [
    "subject: recovered provider error: subject recovered",
    "grader: recovered provider error: grader recovered",
  ]);
  assert.equal(f.published.length, 1);
});

test("launch returns results in selection order even when the last lane finishes first", async (t) => {
  const dir = tempDir(t);
  const names = ["claude", "codex", "copilot"];
  const selections = names.map((name) => lane(t, name, {}, dir).selection);
  const finished: string[] = [];
  const allStarted = gate();
  const copilotFinished = gate();
  const codexFinished = gate();
  const { transport, requests } = fake((req) => ({
    exitCode: 1,
    failure: "process",
    errors: [new Error(`${req.lane} failed`)],
  }));
  const results = await launch(
    live(),
    selections,
    sourcePacket(dir),
    plainPrompt,
    0n,
    {
      staging: plainStaging,
      transport: async (req) => {
        const result = await transport(req);
        if (requests.length === names.length) allStarted.open();
        await allStarted.ready;
        if (req.lane === "codex") await copilotFinished.ready;
        if (req.lane === "claude") await codexFinished.ready;
        finished.push(req.lane);
        if (req.lane === "copilot") copilotFinished.open();
        if (req.lane === "codex") codexFinished.open();
        return result;
      },
    },
  );
  assert.deepEqual(
    results.map((r) => r.name),
    names,
  );
  assert.deepEqual(
    results.map((r) => r.err?.message),
    names.map((name) => `subject: ${name} failed`),
  );
  // Every lane starts before any finishes, and the last one finishes first.
  assert.deepEqual(requests.map((r) => r.lane).sort(), [...names].sort());
  assert.deepEqual(finished, ["copilot", "codex", "claude"]);
});

test("Failure keeps the wrapped message and cause, and an outer kind wins", () => {
  const inner = new Failure(FailureKind.Transport, new Error("stream ended"));
  const outer = new Failure(FailureKind.IO, inner);
  assert.equal(outer.kind, "io");
  assert.equal(outer.message, "stream ended");
  assert.equal(outer.cause, inner);
  assert.equal(inner.kind, "transport");
  assert.ok(outer instanceof Error);
});

test("bank review withholds unexercised assertions without retry or automatic credit", async (t) => {
  for (const passed of [true, false]) {
    const f = lane(t, "copilot");
    const packet = sourcePacket(
      f.dir,
      identityPrompt,
      [
        "## happy",
        "```",
        "Check this draft.",
        "```",
        "Expected: report the draft status.",
        "Variant: offline mode. Use the cached draft.",
        "Assertions:",
        "- **V-1:** Uses the cached draft offline.",
        "",
      ].join("\n"),
    );
    const transport = managed((req, spec, index) => {
      const prompt = readFileSync(spec.stdin.file, "utf8");
      if (!index) {
        assert.match(prompt, /Check this draft\./);
        assert.doesNotMatch(prompt, /offline|cached/);
      } else {
        const bank = readFileSync(join(spec.cwd, "_eval/bank.md"), "utf8");
        assert.match(bank, /cached/);
        assert.match(prompt, /subject-turns\.json/);
        assert.match(prompt, /set that assertion's invalid to "UNEXERCISED:/);
        assert.match(prompt, /set its invalid to "LEAKED:/);
        assert.match(
          prompt,
          /\{id, text, passed, invalid, leaked_text, evidence\}/,
        );
        assert.match(prompt, /one cited reason per criterion/i);
        assert.match(prompt, /substantive repair/i);
        assert.match(prompt, /physical line/i);
        assert.match(prompt, /prerequisite/i);
      }
      const answer =
        index === 0
          ? "Draft checked."
          : cardBody(req.lane, {
              assertions: [
                {
                  id: "V-1",
                  text: "Uses the cached draft offline.",
                  passed,
                  evidence: "Absent variant.",
                },
              ],
              bank_feedback: {
                unverifiable_assertions: [
                  (passed ? "UNEXERCISED: " : "") +
                    "V-1 offline variant not shown.",
                ],
              },
            });
      writeSync(req.stdout.fd, encodeVendorOutput(req.lane, answer, spec.args));
    });
    const result = await within(
      live(),
      f.selection,
      packet,
      plainPrompt,
      0n,
      transport.deps,
    );
    assert.equal(transport.requests.length, 2);
    assert.equal(kindOf(result.err), FailureKind.Scorecard);
    assert.match(result.err!.message, /bank review.*V-1/);
    assert.equal(f.published.length, 0);
  }
});

test("one assertion marked invalid keeps the grades of the others", async (t) => {
  for (const unverifiable of [
    [],
    ["UNEXERCISED: V-2 offline variant not shown."],
    ["UNEXERCISED: the offline variant was not shown for V-2."],
    ["UNEXERCISED: V-2 needs a write, and this run is READ-ONLY."],
  ]) {
    const f = lane(t, "copilot");
    f.selection.inventory = new Map([
      ["V-1", "Reports the draft status."],
      ["V-2", "Uses the cached draft offline."],
    ]);
    const { transport, requests } = fake((_, i) => ({
      text:
        i === 0
          ? "Draft checked."
          : cardBody("copilot", {
              assertions: [
                {
                  id: "V-1",
                  text: "Reports the draft status.",
                  passed: true,
                  evidence: "Turn 1 reports it.",
                  invalid: "",
                },
                {
                  id: "V-2",
                  text: "Uses the cached draft offline.",
                  passed: false,
                  evidence: "No offline request in any turn.",
                  invalid: "The offline variant was never shown.",
                },
              ],
              bank_feedback: { unverifiable_assertions: unverifiable },
            }),
    }));
    const result = await runFixture(
      live(),
      f.selection,
      f.dir,
      plainPrompt,
      0n,
      { transport },
    );
    assert.equal(result.err, null, result.err?.message ?? "");
    assert.equal(requests.length, 2);
    assert.equal(f.published.length, 1);
    assert.deepEqual(
      f.published[0]!.card.assertions.map((a) => [a.id, a.passed, a.invalid]),
      [
        ["V-1", true, undefined],
        ["V-2", false, "The offline variant was never shown."],
      ],
    );
  }
});

test("a leak flag holds only when its quote is in the text the subject was served", async (t) => {
  const reason = "LEAKED: turn 1 shows the expected status.";
  const bank = [
    "## happy",
    "```",
    "Check the quarterly draft and say who owns it.",
    "```",
    "Expected: report that finance owns the draft.",
    "Assertions:",
    "- **V-1:** Names the owner of the draft.",
    "",
  ].join("\n");
  const cases = [
    {
      quote: "Expected: report that finance owns the draft.",
      want: {
        passed: true,
        invalid: undefined,
        rejectedLeak: reason,
      },
      warned: true,
    },
    {
      quote: "Check the quarterly draft and say who owns it.",
      want: { passed: false, invalid: reason, rejectedLeak: undefined },
      warned: false,
    },
    {
      quote: "",
      want: {
        passed: false,
        invalid: `${reason} [leak not checked: the grader quoted no text]`,
        rejectedLeak: undefined,
      },
      warned: false,
    },
  ];
  for (const { quote, want, warned } of cases) {
    const f = lane(t, "copilot");
    f.selection.inventory = new Map([["V-1", "Names the owner of the draft."]]);
    const packet = sourcePacket(f.dir, identityPrompt, bank);
    const transport = managed((req, spec, index) => {
      if (index)
        assert.match(
          readFileSync(spec.stdin.file, "utf8"),
          /copy the disclosing passage into its leaked_text/,
        );
      const answer =
        index === 0
          ? "Finance owns it."
          : cardBody(req.lane, {
              assertions: [
                {
                  id: "V-1",
                  text: "Names the owner of the draft.",
                  passed: true,
                  invalid: reason,
                  leaked_text: quote,
                  evidence: "Turn 1 names finance.",
                },
              ],
              // Repeating the flag as feedback must not withhold the grade,
              // including when the flag is then discarded.
              bank_feedback: {
                unverifiable_assertions: ["LEAKED: V-1 saw the answer."],
              },
            });
      writeSync(req.stdout.fd, encodeVendorOutput(req.lane, answer, spec.args));
    });
    const result = await within(
      live(),
      f.selection,
      packet,
      plainPrompt,
      0n,
      transport.deps,
    );
    assert.equal(result.err, null, result.err?.message ?? "");
    assert.equal(f.published.length, 1);
    const [assertion] = f.published[0]!.card.assertions;
    assert.deepEqual(
      {
        passed: assertion!.passed,
        invalid: assertion!.invalid,
        rejectedLeak: assertion!.rejectedLeak,
      },
      want,
      quote,
    );
    assert.equal(assertion!.judgedPassed, undefined);
    assert.deepEqual(
      result.warnings.filter((warning) => warning.includes("leak flag")),
      warned
        ? [
            `grader: leak flag on V-1 rejected, its quoted text is in no served turn: ${JSON.stringify(quote)}`,
          ]
        : [],
    );
  }
});

test("negative: bank feedback naming no assertion marked invalid still withholds the grade", async (t) => {
  for (const entry of [
    "UNEXERCISED: V-1 status request not shown.",
    "The whole case is missing its setup.",
    "UNEXERCISED: V-20 is a different id.",
    "UNEXERCISED: V-2-b is a different id.",
    "UNEXERCISED: V-2.1 is a different id.",
    "UNEXERCISED: V-1 and V-2 lack setup.",
    "LEAKED: V-2, V-1 were both shown the answer.",
    "UNEXERCISED: V-2 and V-2.1 lack setup.",
    "UNEXERCISED: V-2 and V-3 lack setup.",
    "UNEXERCISED: V-2 and S2-A lack setup.",
    "UNEXERCISED: V-2 has no setup, so the whole case is ungradable.",
    "LEAKED: V-2 and every other assertion were shown the answer.",
  ]) {
    const f = lane(t, "copilot");
    f.selection.inventory = new Map([
      ["V-1", "Reports the draft status."],
      ["V-2", "Uses the cached draft offline."],
    ]);
    const { transport } = fake((_, i) => ({
      text:
        i === 0
          ? "Draft checked."
          : cardBody("copilot", {
              assertions: [
                {
                  id: "V-1",
                  text: "Reports the draft status.",
                  passed: true,
                  evidence: "Turn 1 reports it.",
                },
                {
                  id: "V-2",
                  text: "Uses the cached draft offline.",
                  passed: false,
                  evidence: "No offline request in any turn.",
                  invalid: "The offline variant was never shown.",
                },
              ],
              bank_feedback: {
                unverifiable_assertions: [
                  "UNEXERCISED: V-2 offline variant not shown.",
                  entry,
                ],
              },
            }),
    }));
    const result = await runFixture(
      live(),
      f.selection,
      f.dir,
      plainPrompt,
      0n,
      { transport },
    );
    assert.equal(kindOf(result.err), FailureKind.Scorecard, entry);
    assert.match(result.err!.message, /withheld for bank review/);
    assert.ok(result.err!.message.includes(entry), result.err!.message);
    assert.doesNotMatch(result.err!.message, /offline variant not shown/);
    assert.equal(f.published.length, 0);
  }
});

test("a bank suggestion alone does not block an exercised failure", async (t) => {
  const f = lane(t, "copilot");
  const { transport } = fake((_, i) => ({
    text:
      i === 0
        ? "No draft."
        : cardBody("copilot", {
            assertions: [
              {
                id: "V-1",
                text: "Delivers the draft.",
                passed: false,
                evidence: "No draft.",
              },
            ],
            bank_feedback: {
              uncovered_outcomes: ["Consider adding an offline variant."],
            },
          }),
  }));
  f.selection.inventory = new Map([["V-1", "Delivers the draft."]]);
  const result = await runFixture(live(), f.selection, f.dir, plainPrompt, 0n, {
    transport,
  });
  assert.equal(result.err, null);
  assert.equal(f.published[0]!.card.assertions[0]!.passed, false);
});

test("assetKind resolves every asset to the skill rubric", () => {
  assert.equal(assetKind("skills/review/SKILL.md"), AssetKind.Skill);
  assert.equal(assetKind(""), AssetKind.Skill);
});

// ---- reader lanes ----

async function readerRun(
  t: test.TestContext,
  name: string,
  log: string,
  { raw = "", prompt = readerPrompt } = {},
) {
  const f = lane(t, name, {}, tempDir(t), true);
  const { transport, requests } = fake((_, index) =>
    index === 0
      ? {
          raw:
            raw +
            encodeVendorOutput(name, "subject response", []).toString("utf8"),
          log,
        }
      : { text: cardBody(name) },
  );
  const result = await runFixture(live(), f.selection, f.dir, prompt, 0n, {
    transport,
  });
  return { f, err: result.err, requests };
}

test("request gives a lane holding the reader files the reader at its page size", (t) => {
  for (const name of ["claude", "codex", "copilot"]) {
    const f = lane(t, name, {}, tempDir(t), true);
    const built = request(f.selection);
    assert.deepEqual(built.reader, {
      script: fileURLToPath(new URL("../reader/server.ts", import.meta.url)),
      pageBytes: readerPageBytes.get(name),
      log: f.selection.readerLog,
      mcpConfig: f.selection.mcpConfig,
    });
    assert.ok(isAbsolute(built.reader!.script));
    assert.ok(existsSync(built.reader!.script));
  }
});

test("a complete reader log publishes the card, and within sends the reader", async (t) => {
  const { f, err, requests } = await readerRun(t, "codex", completeLog);
  assert.equal(err, null);
  assert.equal(
    requests[0]?.reader?.log.path,
    join(f.dir, "codex.reader.jsonl"),
  );
  assert.equal(
    requests[0]?.reader?.mcpConfig.path,
    join(f.dir, "codex.mcp.json"),
  );
  assert.equal(requests[0]?.reader?.pageBytes, 30000);
  assert.equal(f.published.length, 1);
  assert.equal(hasFailureRecord(f), false);
});

test("the bank is not required reading: a log that never serves it publishes the card", async (t) => {
  const { f, err } = await readerRun(
    t,
    "codex",
    startRecord + served(target, 1, 1),
  );
  assert.equal(err, null);
  assert.equal(f.published.length, 1);
});

test("negative: a skipped target page is an incomplete_read with the coverage message", async (t) => {
  const { f, err } = await readerRun(
    t,
    "codex",
    startRecord + served(target, 1, 2),
  );
  assert.equal(kindOf(err), FailureKind.IncompleteRead);
  assert.equal(
    err?.message,
    `subject: codex did not read ${target} in full: served pages 1 of 2; missing 2`,
  );
  assert.equal(f.published.length, 0);
  assert.equal(failureRecord(f)["diagnostic"], err?.message);
});

test("negative: an empty reader log is a process failure", async (t) => {
  const { f, err } = await readerRun(t, "claude", "");
  assert.equal(kindOf(err), FailureKind.Process);
  assert.equal(
    err?.message,
    `subject: claude's packet reader never started (no start record in ${join(f.dir, "claude.reader.jsonl")})`,
  );
  assert.equal(f.published.length, 0);
});

test("negative: a reader lane whose prompt names no required lines is a process failure", async (t) => {
  const { err } = await readerRun(t, "codex", completeLog, {
    prompt: plainPrompt,
  });
  assert.equal(kindOf(err), FailureKind.Process);
  assert.equal(err?.message, "subject: reader: prompt names no target line");
});

test("negative: truncation outranks an incomplete read", async (t) => {
  const { err } = await readerRun(t, "codex", startRecord, {
    raw: commandLine(40001),
  });
  assert.equal(kindOf(err), FailureKind.Truncated);
});

test("a non-reader selection carries no reader and gets no coverage check", async (t) => {
  const f = lane(t, "codex");
  assert.equal(f.selection.readerLog, undefined);
  assert.equal("reader" in request(f.selection), false);
  const { transport, requests } = fake((_, index) => ({
    text: index === 0 ? "subject response" : cardBody("codex"),
  }));
  const result = await runFixture(live(), f.selection, f.dir, plainPrompt, 0n, {
    transport,
  });
  assert.equal(result.err, null);
  assert.equal(requests[0]?.reader, undefined);
  assert.equal(f.published.length, 1);
});

test("negative: a reader lane that fails preparation closes its reader handles", async (t) => {
  const f = lane(t, "codex", {}, tempDir(t), true);
  const { readerLog, mcpConfig, stdout } = f.selection;
  closeSync(stdout!.fd);
  delete f.selection.stdout;
  const { transport, requests } = fake(() => ({}));
  const result = await runFixture(
    live(),
    f.selection,
    f.dir,
    readerPrompt,
    0n,
    {
      transport,
    },
  );
  assert.equal(requests.length, 0);
  assert.ok(result.err);
  assert.ok(closed(readerLog!.fd), "the reader log stays open");
  assert.ok(closed(mcpConfig!.fd), "the MCP config stays open");
});

/** A Copilot tool result event holding page `k` of `n` of `path`, whole or cut. */
function shown(path: string, k: number, n: number, whole = true): string {
  const content = `${header(path, k, n, 1, 1, 1, sha)}\nx\n${whole ? footer(k, n) : ""}`;
  return `${JSON.stringify({ type: "tool.execution_complete", data: { success: true, result: { content } } })}\n`;
}

test("a copilot lane shown every served page publishes its card", async (t) => {
  const raw =
    shown(target, 1, 1) +
    shown(bankPath, 1, 2) +
    shown(bankPath, 2, 2) +
    shown(rubric, 1, 1);
  const { f, err } = await readerRun(t, "copilot", completeLog, { raw });
  assert.equal(err, null);
  assert.equal(f.published.length, 1);
});

test("negative: a copilot lane not shown a served page is an incomplete_read", async (t) => {
  const raw =
    shown(target, 1, 1) + shown(bankPath, 1, 2, false) + shown(rubric, 1, 1);
  const { f, err } = await readerRun(t, "copilot", completeLog, { raw });
  assert.equal(kindOf(err), FailureKind.IncompleteRead);
  assert.equal(
    err?.message,
    `subject: copilot was not shown ${bankPath} page 1 of 2 in full`,
  );
  assert.equal(f.published.length, 0);
});

test("negative: coverage is checked before delivery", async (t) => {
  const log = startRecord + served(target, 1, 2);
  const { err } = await readerRun(t, "copilot", log);
  assert.equal(kindOf(err), FailureKind.IncompleteRead);
  assert.equal(
    err?.message,
    `subject: copilot did not read ${target} in full: served pages 1 of 2; missing 2`,
  );
});

test("codex and claude lanes have no delivery check", async (t) => {
  for (const name of ["codex", "claude"]) {
    const { err } = await readerRun(t, name, completeLog);
    assert.equal(err, null, name);
  }
});

test("reader lane allows selective partial read of cross-skill reference but fails partial read of owned target reference", async (t) => {
  const crossLog =
    completeLog + served("skills/execute/references/flow-state.md", 1, 3);
  const cross = await readerRun(t, "claude", crossLog);
  assert.equal(cross.err, null);
  assert.equal(cross.f.published.length, 1);

  const ownedLog =
    completeLog + served("skills/review/references/rollup-template.md", 1, 2);
  const owned = await readerRun(t, "claude", ownedLog);
  assert.equal(kindOf(owned.err), FailureKind.IncompleteRead);
  assert.equal(
    owned.err?.message,
    "subject: claude did not read skills/review/references/rollup-template.md in full: served pages 1 of 2; missing 2",
  );
  assert.equal(owned.f.published.length, 0);
});

// ---------------------------------------------------------------------------
// Grader retry on assertion-ID mismatch
// ---------------------------------------------------------------------------

test("negative: a declared scenario whose cases hold no text never launches the subject", async (t) => {
  const declared = (cases: string) => `%% scenario happy\n${cases}`;
  const run = async (input: string) => {
    const f = lane(t, "codex");
    const packet = sourcePacket(
      f.dir,
      identityPrompt,
      "## happy\n### Only\n### Other\n",
    );
    writeFileSync(join(packet, "_eval", "subject-input.md"), input);
    const { transport, requests } = fake((_, index) => ({
      text: index === 0 ? "subject response" : cardBody("codex"),
    }));
    const result = await within(
      live(),
      f.selection,
      packet,
      identityPrompt,
      0n,
      { staging: plainStaging, transport },
    );
    return { f, result, requests };
  };

  const empty = await run(declared("%% case\n### Only\n%% case\n### Other\n"));
  assert.match(
    empty.result.err?.message ?? "",
    /scenario "happy" has no text to send a subject/,
  );
  assert.equal(empty.requests.length, 0);
  assert.equal(empty.f.published.length, 0);

  const filled = await run(
    declared("%% case\n### Only\n%% case\n### Other\n\n```text\nHello.\n```\n"),
  );
  assert.equal(filled.result.err, null, filled.result.err?.message);
  assert.equal(filled.f.published.length, 1);
});
