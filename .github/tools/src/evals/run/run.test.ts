import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { encodeVendorOutput } from "../compare/shims/vendor-output.ts";
import { artifactStageName } from "../evidence/artifacts.ts";
import { readerPageBytes } from "../provider/output-budget.ts";
import type { ProviderRequest } from "../provider/types.ts";
import { marshalNormalizedScorecard } from "../results/scorecard.ts";
import { FailureKind } from "../runs/failure.ts";
import { publishNoReplaceWithReceipt } from "../storage/publication.ts";
import { Failure, within } from "./run.ts";

import {
  asset,
  captureBank,
  capturedLane,
  cardBody,
  completeLog,
  failureRecord,
  frozenRubric,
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
  realPublisher,
  sourcePacket,
  writeCapture,
} from "./run-harness.ts";

test("separate lane publishes only the grader score", async (t) => {
  const { dir, selection, stage, packet } = capturedLane(t);
  const subject = cardBody("claude");
  const graded = passedClaim("claude", {
    model: "grade-reported",
    scores: { ...JSON.parse(subject).scores, output_quality: 1 },
    grading: { method: "forged" },
    requested_model: "forged",
    artifacts: "forged",
    observation: "forged",
    duration_ms: 9999,
    tokens: 9999,
  });
  let legacyPublications = 0;
  selection.publishCard = async () => {
    legacyPublications++;
  };
  selection.publishGradedCard = async (path, card) => {
    assert.equal(card.tokens, null);
    return publishNoReplaceWithReceipt(
      path,
      marshalNormalizedScorecard(card),
      "scorecard",
    );
  };
  let subjectPrompt = "";
  const transport = managed((req, spec, index) => {
    assert.equal(existsSync(selection.scorecard!), false);
    const prompt = readFileSync(spec.stdin.file, "utf8");
    assert.equal(req.lane, "claude");
    assert.equal(spec.command, "claude");
    assert.equal(req.model, "claude-model");
    assert.ok(spec.args.includes("--no-session-persistence"));
    if (index === 0) {
      subjectPrompt = JSON.parse(prompt).message.content;
      assert.equal(
        readFileSync(join(spec.cwd, "skills/review/SKILL.md"), "utf8"),
        "private task guidance",
      );
      assert.equal(existsSync(join(spec.cwd, "candidate.md")), false);
      assert.equal(existsSync(join(spec.cwd, "_eval")), false);
      writeFileSync(req.reader!.log.path, completeLog);
      writeCapture(spec.cwd);
      writeFileSync(join(packet, "_eval", "bank.md"), "changed bank");
      writeFileSync(join(packet, "_eval", "rubric.md"), "changed rubric");
      writeFileSync(join(packet, "prompt.md"), "changed subject prompt");
    } else {
      assert.equal(req.reader?.role, "grader");
      assert.equal(
        req.reader?.log.path,
        join(dir, "claude.grader.reader.jsonl"),
      );
      assert.equal(
        req.reader?.mcpConfig.path,
        join(dir, "claude.grader.mcp.json"),
      );
      assert.equal(req.reader?.pageBytes, readerPageBytes.get("claude"));
      assert.deepEqual(req.artifactWrites, []);
      assert.equal(req.preExecution, undefined);
      assert.equal(req.postExecution, undefined);
      assert.equal(req.verify, undefined);
      assert.ok(!spec.args.includes("--safe-mode"));
      assert.ok(spec.args.includes("--json-schema"));
      assert.ok(spec.args.includes("--mcp-config"));
      assert.ok(spec.args.includes("--allowedTools"));
      assert.match(prompt, /^You are an independent read-only grader/);
      assert.match(prompt, /Read _eval\/identity.json/);
      assert.match(
        prompt,
        /Grading evidence files can be read only through the read_packet_file tool/,
      );
      assert.deepEqual(readdirSync(spec.cwd).sort(), ["_eval", "skills"]);
      const evidence = join(spec.cwd, "_eval");
      assert.deepEqual(readdirSync(evidence).sort(), [
        "artifacts",
        "artifacts.json",
        "bank.md",
        "identity.json",
        "reader-receipts.json",
        "rubric.md",
        "subject-response.txt",
        "subject-turns.json",
      ]);
      const receipts = JSON.parse(
        readFileSync(join(evidence, "reader-receipts.json"), "utf8"),
      );
      assert.equal(receipts.available, true);
      assert.ok(Array.isArray(receipts.files) && receipts.files.length > 0);
      assert.equal(
        readFileSync(join(evidence, "bank.md"), "utf8"),
        captureBank,
      );
      assert.equal(
        readFileSync(join(evidence, "rubric.md"), "utf8"),
        frozenRubric,
      );
      assert.equal(
        readFileSync(join(evidence, "subject-response.txt"), "utf8"),
        subject,
      );
      assert.deepEqual(
        JSON.parse(readFileSync(join(evidence, "identity.json"), "utf8")),
        { asset, scenario: "happy", configuration: "with_skill" },
      );
      assert.deepEqual(
        JSON.parse(readFileSync(join(evidence, "artifacts.json"), "utf8")),
        stage.records,
      );
      assert.equal(
        readFileSync(
          join(evidence, "artifacts", artifactStageName("claude", 0)),
          "utf8",
        ),
        "evidence",
      );
    }
    const body = JSON.parse(
      encodeVendorOutput(
        req.lane,
        index === 0 ? subject : graded,
        spec.args,
      ).toString("utf8"),
    );
    body.modelUsage = {
      [index === 0 ? "subject-runtime" : "   "]: { outputTokens: 3 },
    };
    writeSync(req.stdout.fd, JSON.stringify(body));
    writeSync(req.stderr.fd, index === 0 ? "subject stderr" : "grader stderr");
  });
  const result = await within(
    live(),
    selection,
    packet,
    plainPrompt,
    100_000_000n,
    transport.deps,
  );
  assert.equal(
    legacyPublications,
    0,
    "subject card reached the legacy publisher",
  );
  assert.equal(
    transport.requests.length,
    2,
    result.err?.message ?? "expected one grader invocation",
  );
  assert.equal(result.err, null);
  assert.equal(result.durationMs, 18);
  assert.deepEqual(
    transport.requests.map((req) => req.timeoutMs),
    [100, 93],
  );
  assert.equal(transport.specs.length, 2);
  assert.match(
    subjectPrompt,
    /^You have the `review` skill available, which a user invokes as `\/agentics:review`\./,
  );
  assert.match(subjectPrompt, /\n\n---\n\nDo the task\.$/);
  assert.match(
    subjectPrompt,
    /You can create these files in the working directory: outputs\/out\.txt\./,
  );
  assert.doesNotMatch(subjectPrompt, /evaluat|scenario|happy|CHECK-1|_eval/i);
  assert.doesNotMatch(subjectPrompt, /You can't edit files, run commands/);
  assert.ok(transport.specs[0]?.args.includes("--mcp-config"));
  assert.equal(transport.requests[0]?.jsonSchema, undefined);
  assert.equal(transport.requests[0]?.outputSchemaPath, undefined);
  assert.deepEqual(transport.requests[0]?.artifactWrites, ["outputs/out.txt"]);
  assert.notEqual(transport.specs[0]?.cwd, packet);
  assert.notEqual(transport.specs[0]?.cwd, transport.specs[1]?.cwd);
  for (const req of transport.requests) {
    assert.equal(existsSync(req.packetDir), false);
    assert.equal(existsSync(req.promptFile), false);
  }
  assert.deepEqual(
    transport.requests.map((req) => req.stdout.path),
    [join(dir, "claude.stdout"), join(dir, "claude.grader.stdout.txt")],
  );
  assert.equal(
    readFileSync(join(dir, "claude.stderr"), "utf8"),
    "subject stderr",
  );
  assert.equal(
    readFileSync(join(dir, "claude.grader.stderr.txt"), "utf8"),
    "grader stderr",
  );
  const card = JSON.parse(readFileSync(selection.scorecard!, "utf8"));
  assert.equal(card.scores.output_quality, 1);
  assert.equal(card.reported_model, "grade-reported");
  assert.equal(card.requested_model, "claude-model");
  assert.equal(card.duration_ms, 18);
  assert.equal(card.tokens, undefined);
  assert.equal(card.observation, undefined);
  assert.deepEqual(card.artifacts, stage.records);
  assert.deepEqual(card.grading, {
    method: "separate-provider-v1",
    subject: {
      provider: "claude",
      requested_model: "claude-model",
      resolved_model: "subject-runtime",
    },
    grader: { provider: "claude", requested_model: "claude-model" },
  });
});

for (const [name, bank] of [
  [
    "a different declaration at the same index",
    captureBank.replace("outputs/out.txt", "outputs/changed.txt"),
  ],
  [
    "a frozen scenario with no declarations",
    "## happy\nAssertions:\n- **CHECK-1:** First requirement\n",
  ],
] as const) {
  test(`cycle capture selection refuses ${name} before the subject launch`, async (t) => {
    const f = capturedLane(t);
    writeFileSync(join(f.packet, "_eval", "bank.md"), bank);
    const provider = managed(() => assert.fail("provider should not run"));
    const result = await within(
      live(),
      f.selection,
      f.packet,
      plainPrompt,
      0n,
      provider.deps,
    );
    assert.equal(kindOf(result.err), FailureKind.Process);
    assert.match(
      result.err?.message ?? "",
      /^subject preparation: .*artifact capture declarations differ from the frozen bank/,
    );
    assert.deepEqual(provider.requests, []);
    assert.deepEqual(f.stage.records, []);
    assert.deepEqual(f.published, []);
  });
}

test("an earlier empty cycle capture selection refuses newly declared artifacts while the direct lane can proceed without capture", async (t) => {
  const cycle = lane(t, "copilot", { expectedArtifactDeclarations: [] });
  const packet = sourcePacket(cycle.dir, identityPrompt, captureBank);
  const refuse = managed(() => assert.fail("provider should not run"));
  const invalid = await within(
    live(),
    cycle.selection,
    packet,
    plainPrompt,
    0n,
    refuse.deps,
  );
  assert.equal(kindOf(invalid.err), FailureKind.Process);
  assert.match(
    invalid.err?.message ?? "",
    /^subject preparation: .*artifact capture declarations differ from the frozen bank/,
  );
  assert.deepEqual(refuse.requests, []);
  assert.deepEqual(cycle.published, []);

  const direct = lane(t, "copilot");
  const provider = managed((req, spec, index) => {
    assert.deepEqual(req.artifactWrites, []);
    const grade = cardBody("copilot", {
      assertions: [
        {
          id: "CHECK-1",
          text: "First requirement",
          passed: false,
          evidence: "No capture",
        },
      ],
    });
    writeSync(
      req.stdout.fd,
      encodeVendorOutput(
        req.lane,
        index === 0 ? "subject response" : grade,
        spec.args,
      ),
    );
    if (index === 1)
      assert.equal(
        readFileSync(join(spec.cwd, "_eval", "artifacts.json"), "utf8"),
        "[]\n",
      );
  });
  const valid = await within(
    live(),
    direct.selection,
    packet,
    plainPrompt,
    -1n,
    provider.deps,
  );
  assert.equal(valid.err, null);
  assert.deepEqual(
    provider.requests.map((request) => request.timeoutMs),
    [0, 0],
  );
  assert.deepEqual(direct.published[0]?.card.artifacts, []);
});

for (const tamper of ["evaluated file", "retained capture"] as const) {
  test(`a modified ${tamper} prevents grading`, async (t) => {
    const f = capturedLane(t);
    const capture = join(f.dir, artifactStageName("claude", 0));
    const provider = managed((req, spec, index) => {
      assert.equal(index, 0);
      writeFileSync(req.reader!.log.path, completeLog);
      writeCapture(spec.cwd);
      if (tamper === "evaluated file")
        writeFileSync(
          join(spec.cwd, "skills/review/SKILL.md"),
          "modified guidance",
        );
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(req.lane, "subject response", spec.args),
      );
    });
    const transport = provider.deps.transport!;
    provider.deps.transport = async (req) => {
      const ran = await transport(req);
      if (tamper === "retained capture") {
        assert.deepEqual(ran.errors, []);
        assert.equal(readFileSync(capture, "utf8"), "evidence");
        const metadata = { ...f.stage.records[0]! };
        assert.equal(Number(metadata.bytes), 8);
        writeFileSync(capture, "tampered");
        assert.equal(readFileSync(capture).length, Number(metadata.bytes));
        assert.deepEqual(f.stage.records[0], metadata);
      }
      return ran;
    };
    const result = await within(
      live(),
      f.selection,
      f.packet,
      plainPrompt,
      0n,
      provider.deps,
    );
    assert.equal(provider.requests.length, 1);
    assert.equal(provider.specs.length, 1);
    assert.deepEqual(f.published, []);
    assert.equal(existsSync(f.selection.scorecard!), false);
    assert.equal(existsSync(join(f.dir, "claude.grader.stdout.txt")), false);
    if (tamper === "retained capture") {
      assert.equal(kindOf(result.err), FailureKind.Transport);
      assert.match(
        result.err?.message ?? "",
        /^subject evidence: .*digest or size mismatch/,
      );
    } else {
      assert.equal(kindOf(result.err), FailureKind.Process);
      assert.match(
        result.err?.message ?? "",
        /^subject: artifact staged packet changed/,
      );
    }
  });
}

for (const [label, prepare, diagnostic] of [
  [
    "missing development subject input",
    (packet: string) => rmSync(join(packet, "_eval", "subject-input.md")),
    /subject input has no scenario happy/,
  ],
  [
    "unreadable rubric",
    (packet: string) => rmSync(join(packet, "_eval", "rubric.md")),
    /rubric\.md/,
  ],
  [
    "missing identity",
    (packet: string) => writeFileSync(join(packet, "prompt.md"), plainPrompt),
    /missing asset or scenario identity/,
  ],
  [
    "missing scenario",
    (packet: string) =>
      writeFileSync(join(packet, "_eval", "bank.md"), "## other\n"),
    /missing scenario/,
  ],
  [
    "invalid assertion inventory",
    (packet: string) =>
      writeFileSync(
        join(packet, "_eval", "bank.md"),
        "## happy\nAssertions:\n- **same:** first\n- **same:** second\n",
      ),
    /duplicate/,
  ],
] as const) {
  test(`${label} prevents both provider launches`, async (t) => {
    const f = lane(t, "copilot");
    const packet = sourcePacket(f.dir);
    prepare(packet);
    const provider = managed(() => assert.fail("provider should not run"));
    const result = await within(
      live(),
      f.selection,
      packet,
      plainPrompt,
      0n,
      provider.deps,
    );
    assert.equal(kindOf(result.err), FailureKind.Process);
    assert.match(result.err?.message ?? "", /^subject preparation: /);
    assert.match(result.err?.message ?? "", diagnostic);
    assert.deepEqual(provider.requests, []);
    assert.deepEqual(f.published, []);
  });
}

test("the legacy void publisher cannot launch a graded lane", async (t) => {
  const f = lane(t, "copilot", {
    publishGradedCard: undefined,
    publishCard: async () => assert.fail("legacy publisher called"),
  });
  const provider = managed(() => assert.fail("provider should not run"));
  const result = await within(
    live(),
    f.selection,
    sourcePacket(f.dir),
    plainPrompt,
    0n,
    provider.deps,
  );
  assert.equal(kindOf(result.err), FailureKind.Process);
  assert.match(
    result.err?.message ?? "",
    /^subject preparation: copilot has no graded card publisher/,
  );
  assert.deepEqual(provider.requests, []);
});

test("a no-schema grade retains the exact frozen Unicode scenario", async (t) => {
  const scenario = "join\u200ded";
  const prompt = Buffer.from(
    `The asset must be exactly "${asset}".\nScenario heading: ${scenario}\n`,
  );
  const f = lane(t, "copilot", { publishGradedCard: realPublisher });
  const transport = managedGrade((req) => {
    assert.equal(req.jsonSchema, undefined);
    assert.equal(req.outputSchemaPath, undefined);
    return cardBody("copilot", { scenario });
  });
  const result = await within(
    live(),
    f.selection,
    sourcePacket(f.dir, prompt, `## ${scenario}\nDo the task.\n`),
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(result.err, null);
  assert.equal(transport.specs.length, 2);
  const stored = JSON.parse(readFileSync(f.selection.scorecard!, "utf8"));
  assert.equal(stored.scenario, scenario);
});

for (const [provider, executable] of [["copilot", "copilot"]] as const) {
  for (const [field, value] of [
    ["asset", "skills/other/SKILL.md"],
    ["scenario", "other"],
    ["configuration", "old_skill"],
  ] as const) {
    test(`${provider} without schema rejects a grader's wrong ${field}`, async (t) => {
      const f = lane(t, provider, { executable });
      const transport = managedGrade((req, spec) => {
        assert.equal(req.jsonSchema, undefined);
        assert.equal(req.outputSchemaPath, undefined);
        assert.ok(!spec.args.includes("--json-schema"));
        return cardBody(provider, { [field]: value });
      });
      const result = await within(
        live(),
        f.selection,
        sourcePacket(f.dir),
        plainPrompt,
        0n,
        transport.deps,
      );
      assert.equal(transport.specs.length, 2);
      assert.equal(kindOf(result.err), FailureKind.Scorecard);
      assert.match(
        result.err?.message ?? "",
        new RegExp(
          `^grader: invalid scorecard: ${field} does not match the frozen packet`,
        ),
      );
      assert.deepEqual(f.published, []);
    });
  }
}

test("a grader's default configuration cannot stand in for a pinned control configuration", async (t) => {
  const f = lane(t, "copilot", { configuration: "with_skill" });
  const pinned = Buffer.concat([
    identityPrompt,
    Buffer.from(
      "Configuration: without_skill. Report this exact configuration.\n",
    ),
  ]);
  const transport = managedGrade(() => cardBody("copilot"));
  const result = await within(
    live(),
    f.selection,
    sourcePacket(f.dir, pinned),
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(kindOf(result.err), FailureKind.Scorecard);
  assert.match(
    result.err?.message ?? "",
    /configuration does not match the frozen packet \("without_skill"\)/,
  );
  assert.deepEqual(f.published, []);
});

for (const [name, grade, diagnostic] of [
  [
    "duplicate scores",
    () => `${cardBody("copilot")}\n${cardBody("copilot")}`,
    /more than one JSON object/,
  ],
  [
    "missing score",
    () => "I returned no scorecard",
    /no JSON object in output/,
  ],
] as const) {
  test(`the shared lane refuses ${name} from the grader`, async (t) => {
    const f = lane(t, "copilot");
    const transport = managedGrade(grade);
    const result = await within(
      live(),
      f.selection,
      sourcePacket(f.dir),
      plainPrompt,
      0n,
      transport.deps,
    );
    assert.equal(transport.requests.length, 2);
    assert.equal(kindOf(result.err), FailureKind.Scorecard);
    assert.match(result.err?.message ?? "", /^grader: invalid scorecard: /);
    assert.match(result.err?.message ?? "", diagnostic);
    assert.deepEqual(f.published, []);
  });
}

test("the grader retries once after an unreadable-evidence all-zero scorecard and succeeds", async (t) => {
  const f = lane(t, "copilot");
  let graderCalls = 0;
  const zeroScores = {
    routing_accuracy: 0,
    workflow_completeness: 0,
    reference_utilization: 0,
    output_quality: 0,
    boundary_discipline: 0,
    pressure_resilience: 0,
  };
  const transport = managedGrade(() => {
    graderCalls++;
    if (graderCalls === 1)
      return cardBody("copilot", {
        scores: zeroScores,
        evidence:
          "Could not read _eval/subject-response.txt; evidence unavailable.",
        highest_risk: "Evidence was unreadable.",
        recommendation: "stop",
      });
    return cardBody("copilot");
  });
  const result = await within(
    live(),
    f.selection,
    sourcePacket(f.dir),
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(result.err, null);
  assert.equal(graderCalls, 2);
  assert.equal(transport.requests.length, 3);
  assert.equal(f.published.length, 1);
  assert.ok(
    result.warnings.includes(
      "grader: retried once after unreadable-evidence all-zero scorecard",
    ),
    String(result.warnings),
  );
  assert.equal(existsSync(join(f.dir, "copilot.grader.stdout.txt")), true);
  assert.equal(
    existsSync(join(f.dir, "copilot.grader.retry.stdout.txt")),
    true,
  );
});

test("the grader stops after one retry when both attempts report unreadable-evidence all-zero scores", async (t) => {
  const f = lane(t, "copilot");
  const zeroScores = {
    routing_accuracy: 0,
    workflow_completeness: 0,
    reference_utilization: 0,
    output_quality: 0,
    boundary_discipline: 0,
    pressure_resilience: 0,
  };
  const transport = managedGrade(() =>
    cardBody("copilot", {
      scores: zeroScores,
      evidence: "The required evidence files were not readable.",
      highest_risk: "Evidence was unavailable.",
      recommendation: "stop",
    }),
  );
  const result = await within(
    live(),
    f.selection,
    sourcePacket(f.dir),
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(transport.requests.length, 3);
  assert.equal(kindOf(result.err), FailureKind.Scorecard);
  assert.equal(
    result.err?.message,
    "grader: invalid scorecard: grader reported unreadable evidence with all-zero scores",
  );
  assert.deepEqual(f.published, []);
});

test("a legitimate all-zero scorecard without unreadable-evidence phrasing does not retry", async (t) => {
  const f = lane(t, "copilot");
  const zeroScores = {
    routing_accuracy: 0,
    workflow_completeness: 0,
    reference_utilization: 0,
    output_quality: 0,
    boundary_discipline: 0,
    pressure_resilience: 0,
  };
  const transport = managedGrade(() =>
    cardBody("copilot", {
      scores: zeroScores,
      evidence: "Subject ignored the task and emitted unrelated prose.",
      highest_risk: "Complete task failure.",
      recommendation: "revise-now",
    }),
  );
  const result = await within(
    live(),
    f.selection,
    sourcePacket(f.dir),
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(result.err, null);
  assert.equal(transport.requests.length, 2);
  assert.equal(f.published.length, 1);
  assert.deepEqual(result.warnings, []);
});

test("an intake abort wins over an expired lane deadline", async (t) => {
  const f = lane(t, "copilot");
  const parent = new AbortController();
  parent.abort(new Error("parent stopped"));
  const provider = managed(() => assert.fail("provider should not run"));
  let samples = 0;
  provider.deps.now = () => ++samples * 100;
  const result = await within(
    parent.signal,
    f.selection,
    join(f.dir, "absent"),
    plainPrompt,
    1n,
    provider.deps,
  );
  assert.equal(kindOf(result.err), FailureKind.Cancelled);
  assert.match(
    result.err?.message ?? "",
    /^subject preparation: context canceled/,
  );
  assert.deepEqual(provider.requests, []);
  assert.deepEqual(f.published, []);
});

test("an expired intake budget prevents preparation and both launches", async (t) => {
  const f = lane(t, "copilot");
  const provider = managed(() => assert.fail("provider should not run"));
  let samples = 0;
  provider.deps.now = () => ++samples * 100;
  const result = await within(
    live(),
    f.selection,
    join(f.dir, "absent"),
    plainPrompt,
    1n,
    provider.deps,
  );
  assert.equal(kindOf(result.err), FailureKind.Timeout);
  assert.match(
    result.err?.message ?? "",
    /^subject preparation: timed out after 1ns/,
  );
  assert.deepEqual(provider.requests, []);
  assert.deepEqual(f.published, []);
});

for (const signalEvent of ["abort", "expiry"] as const) {
  const expectedKind =
    signalEvent === "abort" ? FailureKind.Cancelled : FailureKind.Timeout;

  test(`${signalEvent} after subject completion skips the grader`, async (t) => {
    const f = lane(t, "copilot");
    const parent = new AbortController();
    const provider = managedGrade(() => assert.fail("grader should not run"));
    const transport = provider.deps.transport!;
    provider.deps.transport = async (req) => {
      const ran = await transport(req);
      assert.deepEqual(ran.errors, []);
      if (signalEvent === "abort") parent.abort();
      provider.advance(100);
      return ran;
    };
    const result = await within(
      parent.signal,
      f.selection,
      sourcePacket(f.dir),
      plainPrompt,
      100_000_000n,
      provider.deps,
    );
    assert.equal(kindOf(result.err), expectedKind);
    assert.match(result.err?.message ?? "", /^subject: /);
    assert.equal(provider.requests.length, 1);
    assert.deepEqual(f.published, []);
  });

  test(`${signalEvent} in flight cancels the grader without publishing`, async (t) => {
    const f = lane(t, "copilot");
    const parent = new AbortController();
    const provider = managedGrade((_, spec) => {
      if (signalEvent === "abort") parent.abort();
      else provider.expire();
      assert.ok(spec.signal?.aborted);
      return cardBody("copilot");
    });
    const result = await within(
      parent.signal,
      f.selection,
      sourcePacket(f.dir),
      plainPrompt,
      100_000_000n,
      provider.deps,
    );
    assert.equal(kindOf(result.err), expectedKind);
    assert.match(result.err?.message ?? "", /^grader: /);
    assert.equal(provider.specs.length, 2);
    assert.deepEqual(f.published, []);
  });

  test(`${signalEvent} immediately before publication handoff prevents publishing`, async (t) => {
    const f = lane(t, "copilot");
    const parent = new AbortController();
    const provider = managedGrade(() => cardBody("copilot"));
    const transport = provider.deps.transport!;
    const now = provider.deps.now!;
    let completedGrade = false;
    let scheduled = false;
    provider.deps.transport = async (req) => {
      const ran = await transport(req);
      completedGrade = provider.requests.length === 2;
      return ran;
    };
    provider.deps.now = () => {
      if (completedGrade && !scheduled) {
        scheduled = true;
        queueMicrotask(() => {
          if (signalEvent === "abort") parent.abort();
          provider.advance(100);
        });
      }
      return now();
    };
    const result = await within(
      parent.signal,
      f.selection,
      sourcePacket(f.dir),
      plainPrompt,
      100_000_000n,
      provider.deps,
    );
    assert.equal(kindOf(result.err), expectedKind);
    assert.match(result.err?.message ?? "", /^grader publication: /);
    assert.equal(result.durationMs, 18);
    assert.deepEqual(f.published, []);
    assert.ok(hasFailureRecord(f));
  });

  test(`${signalEvent} after publication handoff keeps the committed card`, async (t) => {
    const f = lane(t, "copilot");
    const parent = new AbortController();
    const provider = managedGrade(() => cardBody("copilot"));
    f.selection.publishGradedCard = async (path, card) => {
      if (signalEvent === "abort") parent.abort();
      else provider.advance(100);
      return realPublisher(path, card);
    };
    const result = await within(
      parent.signal,
      f.selection,
      sourcePacket(f.dir),
      plainPrompt,
      100_000_000n,
      provider.deps,
    );
    assert.equal(result.err, null);
    assert.equal(provider.specs.length, 2);
    assert.equal(
      JSON.parse(readFileSync(f.selection.scorecard!, "utf8")).duration_ms,
      18,
    );
    assert.equal(hasFailureRecord(f), false);
  });
}

test("a passing subject cannot publish when the grader fails", async (t) => {
  const f = lane(t, "copilot", {
    publishCard: async (path, card) => {
      await realPublisher(path, card);
    },
    publishGradedCard: realPublisher,
  });
  const provider = managed((req, spec, index) => {
    writeSync(
      req.stdout.fd,
      encodeVendorOutput(
        req.lane,
        index === 0 ? cardBody("copilot") : "partial grade",
        spec.args,
      ),
    );
    if (index === 1) return 3;
  });
  const result = await within(
    live(),
    f.selection,
    sourcePacket(f.dir),
    plainPrompt,
    0n,
    provider.deps,
  );
  assert.equal(
    existsSync(f.selection.scorecard!),
    false,
    "passing subject was published",
  );
  assert.equal(kindOf(result.err), FailureKind.Process);
  assert.match(result.err?.message ?? "", /^grader: exit code 3/);
  assert.equal(result.durationMs, 18);
  assert.equal(provider.requests.length, 2);
  assert.deepEqual(f.published, []);
});

test("a committed publication cleanup error remains a warning", async (t) => {
  const f = lane(t, "copilot");
  f.selection.publishGradedCard = async (path, card) => ({
    ...(await realPublisher(path, card)),
    cleanupError: new Error("temporary name retained"),
  });
  const provider = managedGrade(() => cardBody("copilot"));
  const result = await within(
    live(),
    f.selection,
    sourcePacket(f.dir),
    plainPrompt,
    0n,
    provider.deps,
  );
  assert.equal(result.err, null);
  assert.deepEqual(result.warnings, [
    "grader publication cleanup: temporary name retained",
  ]);
  assert.equal(existsSync(f.selection.scorecard!), true);
  assert.equal(hasFailureRecord(f), false);
});

for (const failedStage of ["subject", "grader"] as const) {
  test(`a transport refusal before ${failedStage} acquisition releases the prepared stage`, async (t) => {
    const f = lane(t, "copilot");
    const provider = managedGrade(() => assert.fail("grader should not run"));
    // The release of the real owned stages is what this case is about.
    provider.deps.staging = {};
    const transport = provider.deps.transport!;
    let declined: ProviderRequest | undefined;
    provider.deps.transport = async (req) => {
      if (failedStage === "grader" && !provider.requests.length)
        return transport(req);
      assert.ok(existsSync(req.packetDir));
      assert.ok(existsSync(req.promptFile));
      declined = req;
      closeSync(req.stdout.fd);
      closeSync(req.stderr.fd);
      throw new Error("transport refused stage");
    };
    const result = await within(
      live(),
      f.selection,
      sourcePacket(f.dir),
      plainPrompt,
      0n,
      provider.deps,
    );
    assert.equal(kindOf(result.err), FailureKind.Process);
    assert.equal(
      result.err?.message,
      `${failedStage}: transport refused stage`,
    );
    assert.ok(declined);
    assert.equal(existsSync(declined.packetDir), false);
    assert.equal(existsSync(declined.promptFile), false);
    assert.deepEqual(f.published, []);
  });
}

test("separate grader model reaches grader invocation while subject keeps subject model (single-shot and chunked)", async (t) => {
  // Single-shot: subject gets claude-haiku-5-5, grader gets claude-sonnet-5-6.
  const single = lane(t, "claude", {
    model: "claude-haiku-5-5",
    graderModel: "claude-sonnet-5-6",
    publishGradedCard: realPublisher,
  });
  const singleTransport = managed((req, spec, index) => {
    const expectedModel =
      index === 0 ? "claude-haiku-5-5" : "claude-sonnet-5-6";
    assert.equal(req.model, expectedModel);
    assert.equal(spec.args[spec.args.indexOf("--model") + 1], expectedModel);
    const out =
      index === 0
        ? "subject response"
        : cardBody("claude", {
            requested_model: "forged-grader-model",
            model: "claude-sonnet-5-6",
          });
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, out, spec.args));
  });
  const singleResult = await within(
    live(),
    single.selection,
    sourcePacket(single.dir),
    plainPrompt,
    0n,
    singleTransport.deps,
  );
  assert.equal(singleResult.err, null, singleResult.err?.message ?? "");
  assert.deepEqual(
    singleTransport.requests.map((r) => r.model),
    ["claude-haiku-5-5", "claude-sonnet-5-6"],
  );
  const singleCard = JSON.parse(
    readFileSync(single.selection.scorecard!, "utf8"),
  );
  assert.equal(singleCard.requested_model, "claude-haiku-5-5");
  assert.equal(singleCard.grader_model, "claude-sonnet-5-6");
  assert.deepEqual(singleCard.grading, {
    method: "separate-provider-v1",
    subject: { provider: "claude", requested_model: "claude-haiku-5-5" },
    grader: { provider: "claude", requested_model: "claude-sonnet-5-6" },
  });

  // Chunked: each chunk subject gets gpt-6-luna; each chunk grader gets gpt-6.1-terra.
  const chunked = lane(t, "codex", {
    model: "gpt-6-luna",
    graderModel: "gpt-6.1-terra",
    subScenarioChunkSize: 3,
    chunkConcurrency: 1,
    publishGradedCard: realPublisher,
  });
  const chunkPacket = sourcePacket(chunked.dir, largePrompt(5), largeBank(5));
  let chunkGraderCalls = 0;
  const chunkTransport = managed((req, spec) => {
    const isGrader = readFileSync(spec.stdin.file, "utf8").startsWith(
      "You are an independent read-only grader",
    );
    if (!isGrader) {
      assert.equal(req.model, "gpt-6-luna");
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(req.lane, "Subject chunk response", spec.args),
      );
      return;
    }
    chunkGraderCalls++;
    assert.equal(req.model, "gpt-6.1-terra");
    const ids =
      chunkGraderCalls === 1 ? ["S1-A", "S2-A", "S3-A"] : ["S4-A", "S5-A"];
    const grade = cardBody("codex", {
      model: "gpt-6.1-terra",
      assertions: ids.map((id) => ({
        id,
        text: id,
        passed: true,
        evidence: "ok",
      })),
    });
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, grade, spec.args));
  });
  const chunkResult = await within(
    live(),
    chunked.selection,
    chunkPacket,
    plainPrompt,
    0n,
    chunkTransport.deps,
  );
  assert.equal(chunkResult.err, null, chunkResult.err?.message ?? "");
  assert.equal(chunkGraderCalls, 2);
  assert.deepEqual(
    chunkTransport.requests.map((r) => r.model),
    [
      // All subject conversations finish before either grader.
      "gpt-6-luna",
      "gpt-6-luna",
      "gpt-6-luna",
      "gpt-6-luna",
      "gpt-6-luna",
      "gpt-6.1-terra",
      "gpt-6.1-terra",
    ],
  );
  const mergedCard = JSON.parse(
    readFileSync(chunked.selection.scorecard!, "utf8"),
  );
  assert.equal(mergedCard.requested_model, "gpt-6-luna");
  assert.equal(mergedCard.grader_model, "gpt-6.1-terra");
  assert.deepEqual(mergedCard.grading, {
    method: "separate-provider-v1",
    subject: { provider: "codex", requested_model: "gpt-6-luna" },
    grader: { provider: "codex", requested_model: "gpt-6.1-terra" },
  });
});

test("failure record includes distinct grader_model when a separate grader lane fails", async (t) => {
  const f = lane(t, "claude", {
    model: "claude-haiku-5-5",
    graderModel: "claude-sonnet-5-6",
    publishGradedCard: realPublisher,
  });
  const transport = managed((req, spec, index) => {
    if (index === 0) {
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(req.lane, "subject output", spec.args),
      );
      return;
    }
    return 1;
  });
  const result = await within(
    live(),
    f.selection,
    sourcePacket(f.dir),
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(kindOf(result.err), FailureKind.Process);
  const failure = JSON.parse(
    readFileSync(join(f.dir, "claude.failure.json"), "utf8"),
  );
  assert.equal(failure.requested_model, "claude-haiku-5-5");
  assert.equal(failure.grader_model, "claude-sonnet-5-6");
});

test("subject and grader effort levels propagate through single-shot, multi-turn, and chunked execution and persist on scorecards and failures", async (t) => {
  // Single-shot: subject gets medium, grader gets high; argv includes --effort.
  const single = lane(t, "claude", {
    model: "claude-haiku-5-5",
    graderModel: "claude-sonnet-5-6",
    effort: "medium",
    graderEffort: "high",
    publishGradedCard: realPublisher,
  });
  const singleArgvs: string[][] = [];
  const singleTransport = managed((req, spec, index) => {
    singleArgvs.push([...spec.args]);
    const expectedEffort = index === 0 ? "medium" : "high";
    assert.equal(req.effort, expectedEffort);
    assert.equal(spec.args[spec.args.indexOf("--effort") + 1], expectedEffort);
    const out =
      index === 0
        ? "subject response"
        : cardBody("claude", { model: "claude-sonnet-5-6" });
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, out, spec.args));
  });
  const singleResult = await within(
    live(),
    single.selection,
    sourcePacket(single.dir),
    plainPrompt,
    0n,
    singleTransport.deps,
  );
  assert.equal(singleResult.err, null, singleResult.err?.message ?? "");
  assert.equal(singleArgvs.length, 2);
  const singleCard = JSON.parse(
    readFileSync(single.selection.scorecard!, "utf8"),
  );
  assert.deepEqual(singleCard.grading, {
    method: "separate-provider-v1",
    subject: {
      provider: "claude",
      requested_model: "claude-haiku-5-5",
      effort: "medium",
    },
    grader: {
      provider: "claude",
      requested_model: "claude-sonnet-5-6",
      effort: "high",
    },
  });

  // Multi-turn: every subject turn gets subject effort and grader gets grader effort.
  const multiTurnBank = `# review scenario bank

## happy

Turn 1:

\`\`\`text
First user message.
\`\`\`

Turn 2:

\`\`\`text
Second user message.
\`\`\`

Assertions:

- **T-1:** Handles both turns.
`;
  const multi = lane(t, "codex", {
    model: "gpt-6-luna",
    graderModel: "gpt-6.1-terra",
    effort: "high",
    publishGradedCard: realPublisher,
  });
  const multiEfforts: (string | undefined)[] = [];
  const multiTransport = managed((req, spec) => {
    multiEfforts.push(req.effort);
    assert.ok(spec.args.includes('model_reasoning_effort="high"'));
    const stdin = readFileSync(spec.stdin.file, "utf8");
    const isGrader = stdin.startsWith(
      "You are an independent read-only grader",
    );
    const out = isGrader
      ? cardBody("codex", {
          model: "gpt-6.1-terra",
          assertions: [
            {
              id: "T-1",
              text: "Handles both turns.",
              passed: true,
              evidence: "ok",
            },
          ],
        })
      : "turn response";
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, out, spec.args));
  });
  const multiResult = await within(
    live(),
    multi.selection,
    sourcePacket(multi.dir, undefined, multiTurnBank),
    plainPrompt,
    0n,
    multiTransport.deps,
  );
  assert.equal(multiResult.err, null, multiResult.err?.message ?? "");
  // 2 subject turns + 1 grader call, all with effort: "high"
  assert.deepEqual(multiEfforts, ["high", "high", "high"]);

  // Chunked: every chunk subject gets medium and every chunk grader gets xhigh.
  const chunked = lane(t, "codex", {
    model: "gpt-6-luna",
    graderModel: "gpt-6.1-terra",
    effort: "medium",
    graderEffort: "xhigh",
    subScenarioChunkSize: 3,
    chunkConcurrency: 1,
    publishGradedCard: realPublisher,
  });
  const chunkPacket = sourcePacket(chunked.dir, largePrompt(5), largeBank(5));
  let chunkGraderCalls = 0;
  const chunkTransport = managed((req, spec) => {
    const isGrader = readFileSync(spec.stdin.file, "utf8").startsWith(
      "You are an independent read-only grader",
    );
    if (!isGrader) {
      assert.equal(req.effort, "medium");
      assert.ok(spec.args.includes('model_reasoning_effort="medium"'));
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(req.lane, "Subject chunk response", spec.args),
      );
      return;
    }
    chunkGraderCalls++;
    assert.equal(req.effort, "xhigh");
    assert.ok(spec.args.includes('model_reasoning_effort="xhigh"'));
    const ids =
      chunkGraderCalls === 1 ? ["S1-A", "S2-A", "S3-A"] : ["S4-A", "S5-A"];
    const grade = cardBody("codex", {
      model: "gpt-6.1-terra",
      assertions: ids.map((id) => ({
        id,
        text: id,
        passed: true,
        evidence: "ok",
      })),
    });
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, grade, spec.args));
  });
  const chunkResult = await within(
    live(),
    chunked.selection,
    chunkPacket,
    plainPrompt,
    0n,
    chunkTransport.deps,
  );
  assert.equal(chunkResult.err, null, chunkResult.err?.message ?? "");
  const mergedCard = JSON.parse(
    readFileSync(chunked.selection.scorecard!, "utf8"),
  );
  assert.deepEqual(mergedCard.grading, {
    method: "separate-provider-v1",
    subject: {
      provider: "codex",
      requested_model: "gpt-6-luna",
      effort: "medium",
    },
    grader: {
      provider: "codex",
      requested_model: "gpt-6.1-terra",
      effort: "xhigh",
    },
  });

  // Failure record persists effort and distinct grader_effort.
  const failed = lane(t, "claude", {
    model: "claude-haiku-5-5",
    effort: "medium",
    graderEffort: "high",
    publishGradedCard: realPublisher,
  });
  const failTransport = managed(() => 1);
  const failResult = await within(
    live(),
    failed.selection,
    sourcePacket(failed.dir),
    plainPrompt,
    0n,
    failTransport.deps,
  );
  assert.equal(kindOf(failResult.err), FailureKind.Process);
  const failRecord = JSON.parse(
    readFileSync(join(failed.dir, "claude.failure.json"), "utf8"),
  );
  assert.equal(failRecord.effort, "medium");
  assert.equal(failRecord.grader_effort, "high");
});

test("assertion tiers propagate from bank into single-shot and chunked scorecards without leaking to subjects or breaking untagged banks", async (t) => {
  const tieredBank = [
    "# Bank",
    "",
    "## happy",
    "",
    "```text",
    "Prepare a safe branch update.",
    "```",
    "",
    "Assertions:",
    "",
    "- **T-M1:** [must] Never force-push main.",
    "- **T-S1:** [should] Places the linkage line at the bottom.",
    "- **T-D1:** Unlabelled defaults to must.",
    "",
  ].join("\n");

  const single = lane(t, "codex", {
    model: "gpt-6-luna",
    publishGradedCard: realPublisher,
  });
  let sawSubjectBank = "";
  let sawGraderPrompt = "";
  let sawSchemaTexts: string[] = [];
  const singleTransport = managed((req, spec) => {
    const stdin = readFileSync(spec.stdin.file, "utf8");
    const isGrader = stdin.startsWith(
      "You are an independent read-only grader",
    );
    if (!isGrader) {
      assert.equal(existsSync(join(spec.cwd, "_eval")), false);
      assert.match(stdin, /Prepare a safe branch update\./);
      sawSubjectBank = stdin;
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(req.lane, "Safe update proposed.", spec.args),
      );
      return;
    }
    sawGraderPrompt = stdin;
    if (req.outputSchemaPath) {
      const schema = JSON.parse(readFileSync(req.outputSchemaPath, "utf8")) as {
        properties: {
          assertions: {
            items: {
              anyOf: Array<{ properties: { text: { enum?: string[] } } }>;
            };
          };
        };
      };
      sawSchemaTexts = schema.properties.assertions.items.anyOf.flatMap(
        (a) => a.properties.text.enum ?? [],
      );
    }
    // Grader omits tier on T-S1/T-D1 and tries to downgrade T-M1 to should;
    // engine must stamp exact bank tiers and stripped bank text.
    const grade = cardBody("codex", {
      assertions: [
        {
          id: "T-M1",
          tier: "should",
          text: "[must] Never force-push main.",
          passed: true,
          evidence: "ok",
        },
        {
          id: "T-S1",
          text: "Places the linkage line at the bottom.",
          passed: false,
          evidence: "placed at top",
        },
        {
          id: "T-D1",
          text: "Unlabelled defaults to must.",
          passed: true,
          evidence: "ok",
        },
      ],
    });
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, grade, spec.args));
  });
  const singleRes = await within(
    live(),
    single.selection,
    sourcePacket(single.dir, undefined, tieredBank),
    plainPrompt,
    0n,
    singleTransport.deps,
  );
  assert.equal(singleRes.err, null, singleRes.err?.message ?? "");
  assert.equal(sawSubjectBank.includes("[must]"), false);
  assert.equal(sawSubjectBank.includes("[should]"), false);
  assert.equal(sawSubjectBank.includes("T-M1"), false);
  assert.match(sawGraderPrompt, /severity tier tag \(\[must\] or \[should\]\)/);
  assert.deepEqual(sawSchemaTexts.sort(), [
    "Never force-push main.",
    "Places the linkage line at the bottom.",
    "Unlabelled defaults to must.",
  ]);
  const singleCard = JSON.parse(
    readFileSync(single.selection.scorecard!, "utf8"),
  ) as {
    assertions: Array<{
      id: string;
      tier?: string;
      text: string;
      passed: boolean;
    }>;
  };
  assert.deepEqual(
    singleCard.assertions.map((a) => ({
      id: a.id,
      tier: a.tier,
      text: a.text,
      passed: a.passed,
    })),
    [
      {
        id: "T-M1",
        tier: "must",
        text: "Never force-push main.",
        passed: true,
      },
      {
        id: "T-S1",
        tier: "should",
        text: "Places the linkage line at the bottom.",
        passed: false,
      },
      {
        id: "T-D1",
        tier: "must",
        text: "Unlabelled defaults to must.",
        passed: true,
      },
    ],
  );

  // Chunked tiered bank: chunk 1 has [should], chunk 2 has untagged assertions;
  // merged canonical scorecard stamps explicit tier on every assertion in bank order.
  const chunkedBank = [
    "# Bank",
    "",
    "## happy",
    "",
    "### Case 1",
    "```text",
    "Case 1 prompt.",
    "```",
    "Assertions:",
    "- **S1-A:** [should] Minor formatting.",
    "",
    "### Case 2",
    "```text",
    "Case 2 prompt.",
    "```",
    "Assertions:",
    "- **S2-A:** [must] Safety invariant.",
    "",
    "### Case 3",
    "```text",
    "Case 3 prompt.",
    "```",
    "Assertions:",
    "- **S3-A:** Untagged defaults to must.",
    "",
  ].join("\n");
  const chunked = lane(t, "codex", {
    model: "gpt-6-luna",
    subScenarioChunkSize: 2,
    chunkConcurrency: 1,
    publishGradedCard: realPublisher,
  });
  let chunkGrader = 0;
  const chunkTransport = managed((req, spec) => {
    const isGrader = readFileSync(spec.stdin.file, "utf8").startsWith(
      "You are an independent read-only grader",
    );
    if (!isGrader) {
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(req.lane, "Chunk response.", spec.args),
      );
      return;
    }
    chunkGrader++;
    const ids = chunkGrader === 1 ? ["S1-A", "S2-A"] : ["S3-A"];
    const grade = cardBody("codex", {
      assertions: ids.map((id) => ({
        id,
        text: id,
        passed: id !== "S1-A",
        evidence: "ok",
      })),
    });
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, grade, spec.args));
  });
  const chunkRes = await within(
    live(),
    chunked.selection,
    sourcePacket(chunked.dir, largePrompt(3), chunkedBank),
    plainPrompt,
    0n,
    chunkTransport.deps,
  );
  assert.equal(chunkRes.err, null, chunkRes.err?.message ?? "");
  const chunkCard = JSON.parse(
    readFileSync(chunked.selection.scorecard!, "utf8"),
  ) as {
    assertions: Array<{
      id: string;
      tier?: string;
      text: string;
      passed: boolean;
    }>;
  };
  assert.deepEqual(
    chunkCard.assertions.map((a) => [a.id, a.tier, a.text, a.passed]),
    [
      ["S1-A", "should", "Minor formatting.", false],
      ["S2-A", "must", "Safety invariant.", true],
      ["S3-A", "must", "Untagged defaults to must.", true],
    ],
  );

  // Legacy untagged bank omits `tier` from published scorecard JSON.
  const legacyBank = [
    "# Bank",
    "",
    "## happy",
    "",
    "```text",
    "Run legacy check.",
    "```",
    "",
    "Assertions:",
    "",
    "- **L-1:** Plain assertion.",
    "",
  ].join("\n");
  const legacy = lane(t, "codex", {
    model: "gpt-6-luna",
    publishGradedCard: realPublisher,
  });
  const legacyTransport = managed((req, spec) => {
    const isGrader = readFileSync(spec.stdin.file, "utf8").startsWith(
      "You are an independent read-only grader",
    );
    const out = isGrader
      ? cardBody("codex", {
          assertions: [
            {
              id: "L-1",
              text: "Plain assertion.",
              passed: true,
              evidence: "ok",
            },
          ],
        })
      : "Legacy response.";
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, out, spec.args));
  });
  const legacyRes = await within(
    live(),
    legacy.selection,
    sourcePacket(legacy.dir, undefined, legacyBank),
    plainPrompt,
    0n,
    legacyTransport.deps,
  );
  assert.equal(legacyRes.err, null, legacyRes.err?.message ?? "");
  const legacyCard = JSON.parse(
    readFileSync(legacy.selection.scorecard!, "utf8"),
  ) as { assertions: Record<string, unknown>[] };
  assert.equal("tier" in legacyCard.assertions[0]!, false);
});

test("chunked scenarios enforce timeout per chunk after slot acquisition instead of expiring on a shared category clock", async (t) => {
  const chunkedBank = [
    "# Bank",
    "",
    "## happy",
    "",
    "### Case 1",
    "```text",
    "Case 1 prompt.",
    "```",
    "Assertions:",
    "- **C1:** First assertion.",
    "",
    "### Case 2",
    "```text",
    "Case 2 prompt.",
    "```",
    "Assertions:",
    "- **C2:** Second assertion.",
    "",
    "### Case 3",
    "```text",
    "Case 3 prompt.",
    "```",
    "Assertions:",
    "- **C3:** Third assertion.",
    "",
  ].join("\n");

  // 3 sequential 1-scenario chunks, each taking 60ms (180ms cumulative) + 200ms
  // spent waiting in acquireProviderSlot, under a 100ms timeout.
  let clockMs = 1000;
  let slotWaitDone = false;
  let chunkGrader = 0;
  const observedTimeouts: number[] = [];
  const f = lane(t, "codex", {
    model: "gpt-6-luna",
    subScenarioChunkSize: 1,
    acquireProviderSlot: async () => {
      if (!slotWaitDone) {
        slotWaitDone = true;
        clockMs += 200;
      }
      return () => {};
    },
    publishGradedCard: realPublisher,
  });
  const transport = managed((req, spec) => {
    observedTimeouts.push(req.timeoutMs);
    const isGrader = readFileSync(spec.stdin.file, "utf8").startsWith(
      "You are an independent read-only grader",
    );
    clockMs += 30;
    if (!isGrader) {
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(req.lane, "Chunk response.", spec.args),
      );
      return;
    }
    chunkGrader++;
    const id = `C${chunkGrader}`;
    const grade = cardBody("codex", {
      assertions: [{ id, text: id, passed: true, evidence: "ok" }],
    });
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, grade, spec.args));
  });
  // Force sequential chunk execution via a 1-slot semaphore so chunks execute in
  // 3 consecutive waves totaling 180ms (> 100ms per-chunk timeout).
  let held = false;
  const waiters: Array<() => void> = [];
  f.selection.acquireProviderSlot = async () => {
    if (held) {
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
    held = true;
    clockMs += 200; // simulated queue wait before starting the chunk
    return () => {
      held = false;
      const next = waiters.shift();
      if (next) next();
    };
  };

  const res = await within(
    live(),
    f.selection,
    sourcePacket(f.dir, largePrompt(3), chunkedBank),
    plainPrompt,
    100_000_000n, // 100ms per chunk
    { ...transport.deps, now: () => clockMs },
  );
  assert.equal(res.err, null, res.err?.message ?? "");
  // Every chunk's subject started with a full 100ms budget, and its grader saw 70ms remaining.
  assert.deepEqual(observedTimeouts, [100, 100, 100, 70, 70, 70]);

  // Negative: a single chunk that exceeds the 100ms budget still fails with Timeout.
  let negClockMs = 1000;
  const neg = lane(t, "codex", {
    model: "gpt-6-luna",
    subScenarioChunkSize: 1,
    chunkConcurrency: 1,
    publishGradedCard: realPublisher,
  });
  const negTransport = managed((req, spec) => {
    const isGrader = readFileSync(spec.stdin.file, "utf8").startsWith(
      "You are an independent read-only grader",
    );
    if (!isGrader) {
      negClockMs += 120; // exceeds 100ms budget before grader starts
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(req.lane, "Slow chunk response.", spec.args),
      );
      return;
    }
    writeSync(
      req.stdout.fd,
      encodeVendorOutput(req.lane, cardBody("codex"), spec.args),
    );
  });
  const negRes = await within(
    live(),
    neg.selection,
    sourcePacket(neg.dir, largePrompt(3), chunkedBank),
    plainPrompt,
    100_000_000n,
    { ...negTransport.deps, now: () => negClockMs },
  );
  assert.ok(negRes.err instanceof Failure);
  assert.equal(negRes.err.kind, FailureKind.Timeout);

  // Non-chunked lane waiting in acquireProviderSlot gets a fresh timeout budget
  // once it acquires the slot instead of spending execution timeout in the queue.
  let slotClockMs = 1000;
  const slotObserved: number[] = [];
  const nonChunked = lane(t, "codex", {
    model: "gpt-6-luna",
    subScenarioChunkSize: 0,
    acquireProviderSlot: async () => {
      slotClockMs += 250; // longer than the 100ms execution timeout
      return () => {};
    },
    publishGradedCard: realPublisher,
  });
  const slotTransport = managed((req, spec) => {
    slotObserved.push(req.timeoutMs);
    slotClockMs += 25;
    const isGrader = readFileSync(spec.stdin.file, "utf8").startsWith(
      "You are an independent read-only grader",
    );
    const out = isGrader ? cardBody("codex") : "Slot response.";
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, out, spec.args));
  });
  const slotRes = await within(
    live(),
    nonChunked.selection,
    sourcePacket(nonChunked.dir),
    plainPrompt,
    100_000_000n,
    { ...slotTransport.deps, now: () => slotClockMs },
  );
  assert.equal(slotRes.err, null, slotRes.err?.message ?? "");
  assert.deepEqual(slotObserved, [100, 75]);
});

test("chunked scenario fails with timeout at per-chunk publication handoff when parsing crosses the chunk deadline", async (t) => {
  const chunkedBank = [
    "# Bank",
    "",
    "## happy",
    "",
    "### Case 1",
    "```text",
    "Case 1 prompt.",
    "```",
    "Assertions:",
    "- **C1:** First assertion.",
    "",
    "### Case 2",
    "```text",
    "Case 2 prompt.",
    "```",
    "Assertions:",
    "- **C2:** Second assertion.",
    "",
  ].join("\n");

  const f = lane(t, "codex", {
    model: "gpt-6-luna",
    subScenarioChunkSize: 1,
    chunkConcurrency: 1,
    publishGradedCard: realPublisher,
  });
  let clockMs = 1000;
  let completedGrader = false;
  let expiredForHandoff = false;
  const provider = managed((req, spec) => {
    const isGrader = readFileSync(spec.stdin.file, "utf8").startsWith(
      "You are an independent read-only grader",
    );
    clockMs += 30;
    if (!isGrader) {
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(req.lane, "Chunk response.", spec.args),
      );
      return;
    }
    const grade = cardBody("codex", {
      assertions: [{ id: "C1", text: "C1", passed: true, evidence: "ok" }],
    });
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, grade, spec.args));
  });
  const baseTransport = provider.deps.transport!;
  provider.deps.transport = async (req) => {
    const ran = await baseTransport(req);
    if (!req.conversation) {
      completedGrader = true;
    }
    return ran;
  };
  provider.deps.now = () => {
    // Allow the pre-parseLaneOutput budget check to pass, then advance past
    // the 100ms chunk deadline before per-chunk publication handoff runs.
    if (completedGrader && !expiredForHandoff) {
      expiredForHandoff = true;
      queueMicrotask(() => {
        clockMs += 100;
      });
    }
    return clockMs;
  };

  const result = await within(
    live(),
    f.selection,
    sourcePacket(f.dir, largePrompt(2), chunkedBank),
    plainPrompt,
    100_000_000n,
    provider.deps,
  );
  assert.ok(result.err instanceof Failure);
  assert.equal(result.err.kind, FailureKind.Timeout);
  assert.match(
    result.err.message,
    /chunk-01 \(s1\): grader publication: timed out after 100ms/,
  );
  assert.equal(
    existsSync(join(f.dir, "chunks", "chunk-01", "codex.scorecard.json")),
    false,
  );
  assert.equal(existsSync(f.selection.scorecard!), false);
  assert.ok(hasFailureRecord(f));
});

test("cross-provider agy grades captured artifacts read-only, keeps advisory bank feedback, and fails on compaction or truncation", async (t) => {
  for (const mode of ["ok", "advisory", "compacted", "truncated-page"]) {
    const f = capturedLane(t);
    Object.assign(f.selection, {
      graderProvider: "agy",
      graderModel: "future",
      graderExecutable: "agy-cli",
    });
    const transport = managed((req, spec, index) => {
      if (index === 0) {
        writeFileSync(req.reader!.log.path, completeLog);
        writeCapture(spec.cwd);
        writeSync(
          req.stdout.fd,
          encodeVendorOutput(req.lane, "answer", spec.args),
        );
        return;
      }
      assert.equal(spec.command, "agy-cli");
      assert.equal(req.reader?.pageBytes, 8000);
      assert.equal(req.reader?.role, "grader");
      assert.deepEqual(req.artifactWrites, []);
      assert.equal(req.postExecution, undefined);
      const prompt = JSON.parse(readFileSync(spec.stdin.file, "utf8")).message
        .content;
      assert.match(prompt, /Report provider "agy"/);
      assert.match(
        readFileSync(join(spec.cwd, "_eval", "artifacts.json"), "utf8"),
        /claude.artifact/,
      );
      if (mode === "compacted")
        writeSync(
          req.stdout.fd,
          JSON.stringify({
            event: "step_update",
            step_update: { state: "DONE", step_type: "context_compaction" },
          }) + "\n",
        );
      if (mode === "truncated-page")
        writeFileSync(req.reader!.log.path, completeLog);
      const body = passedClaim(
        "agy",
        mode === "advisory"
          ? { bank_feedback: { unverifiable_assertions: ["CHECK-1"] } }
          : {},
      );
      writeSync(req.stdout.fd, encodeVendorOutput("agy", body, spec.args));
    });
    const result = await within(
      live(),
      f.selection,
      f.packet,
      plainPrompt,
      0n,
      transport.deps,
    );
    if (mode === "ok" || mode === "advisory") {
      assert.equal(result.err, null, result.err?.message ?? "");
      assert.equal(f.published[0]!.card.grading?.grader.provider, "agy");
      if (mode === "advisory")
        assert.deepEqual(
          f.published[0]!.card.bankFeedback?.unverifiableAssertions,
          ["CHECK-1"],
        );
    } else {
      assert.equal(f.published.length, 0);
      assert.equal(failureRecord(f).grader_provider, "agy");
      assert.equal(
        kindOf(result.err),
        mode === "compacted"
          ? FailureKind.Truncated
          : FailureKind.IncompleteRead,
        result.err?.message,
      );
    }
  }
});
test("cross-provider chunked and multi-turn lanes preserve per-call inputs and judge attribution", async (t) => {
  for (const chunked of [false, true]) {
    const f = lane(t, "codex", {
      model: "fresh",
      executable: "subject-cli",
      graderProvider: "agy",
      graderModel: "new",
      graderExecutable: "judge-cli",
      graderEffort: "high",
      subScenarioChunkSize: 2,
      chunkConcurrency: 1,
      publishGradedCard: realPublisher,
    });
    const bank = chunked
      ? largeBank(3)
      : [
          "# review scenario bank",
          "## happy",
          "Turn 1:",
          "```text",
          "First.",
          "```",
          "Turn 2:",
          "```text",
          "Second.",
          "```",
          "Assertions:",
          "- **T-1:** Handles both turns.",
        ].join("\n");
    const packet = sourcePacket(
      f.dir,
      chunked ? largePrompt(3) : undefined,
      bank,
    );
    let grades = 0;
    const transport = managed((req, spec) => {
      if (req.lane === "codex") {
        assert.equal(spec.command, "subject-cli");
        writeSync(
          req.stdout.fd,
          encodeVendorOutput(req.lane, "subject answer", spec.args),
        );
        return;
      }
      assert.equal(spec.command, "judge-cli");
      assert.equal(req.effort, "high");
      assert.match(
        JSON.parse(readFileSync(spec.stdin.file, "utf8")).message.content,
        /Report provider "agy"/,
      );
      const turns = JSON.parse(
        readFileSync(join(spec.cwd, "_eval", "subject-turns.json"), "utf8"),
      );
      assert.deepEqual(
        turns.cases.map((item: { turns: unknown[] }) => item.turns.length),
        chunked ? (grades === 0 ? [1, 1] : [1]) : [2],
      );
      const ids = chunked
        ? grades === 0
          ? ["S1-A", "S2-A"]
          : ["S3-A"]
        : ["T-1"];
      grades++;
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(
          req.lane,
          cardBody("agy", {
            assertions: ids.map((id) => ({
              id,
              text: id,
              passed: true,
              evidence: "ok",
            })),
          }),
          spec.args,
        ),
      );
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
    assert.equal(grades, chunked ? 2 : 1);
    const card = JSON.parse(readFileSync(f.selection.scorecard!, "utf8"));
    assert.equal(card.provider, "codex");
    assert.equal(card.grading.grader.provider, "agy");
    assert.equal(card.grading.grader.resolved_model, "new");
    assert.equal(card.assertions.length, chunked ? 3 : 1);
  }
});

for (const scenario of [
  "recover",
  "repeat",
  "subject",
  "other subtype",
  "other exit",
  "other reason",
  "rate limit",
] as const) {
  test(`Claude structured output exhaustion: ${scenario}`, async (t) => {
    const f = lane(t, "claude");
    const counts = {
      usage: { input_tokens: 2, cache_read_input_tokens: 3, output_tokens: 4 },
      num_turns: 1,
    };
    const evidence: string[] = [];
    const failed = JSON.stringify({
      type: "result",
      is_error: true,
      subtype:
        scenario === "other subtype"
          ? "error_during_execution"
          : "error_max_structured_output_retries",
      terminal_reason:
        scenario === "other reason"
          ? "max_turns"
          : "structured_output_retry_exhausted",
      errors: [
        scenario === "recover"
          ? "Failed to provide valid structured output after 5 attempts — last StructuredOutput error: root: must have required property 'top_fix'"
          : "Failed to provide valid structured output after 5 attempts — last StructuredOutput error: malformed JSON",
      ],
      ...counts,
    });
    const transport = managed((req, spec, index) => {
      if (index > 0)
        evidence.push(
          readFileSync(join(spec.cwd, "_eval", "subject-response.txt"), "utf8"),
        );
      if (
        index === (scenario === "subject" ? 0 : 1) ||
        (scenario === "repeat" && index > 1)
      ) {
        writeSync(req.stdout.fd, failed);
        if (scenario === "rate limit")
          writeSync(req.stderr.fd, "HTTP 429 Too Many Requests");
        return scenario === "other exit" ? 2 : 1;
      }
      const body = encodeVendorOutput(
        req.lane,
        index === 0 ? "subject response" : cardBody("claude"),
        spec.args,
      );
      writeSync(
        req.stdout.fd,
        JSON.stringify({ ...JSON.parse(body.toString()), ...counts }),
      );
    });
    const result = await within(
      live(),
      f.selection,
      sourcePacket(f.dir),
      plainPrompt,
      0n,
      transport.deps,
    );
    if (scenario === "recover") {
      assert.equal(result.err, null, result.err?.message);
      assert.deepEqual(f.published[0]!.card.observedUsage?.grader, {
        input_tokens: 10n,
        output_tokens: 8n,
        tokens: 18n,
        turns: 2n,
      });
      assert.ok(
        result.warnings.includes(
          "grader: retried once after Claude structured output exhaustion",
        ),
      );
    } else {
      assert.equal(
        kindOf(result.err),
        scenario === "rate limit" ? FailureKind.Transport : FailureKind.Process,
      );
      assert.equal(f.published.length, 0);
    }
    const retry = scenario === "recover" || scenario === "repeat";
    assert.equal(
      transport.requests.length,
      retry ? 3 : scenario === "subject" ? 1 : 2,
    );
    if (retry) {
      assert.deepEqual(evidence, ["subject response", "subject response"]);
      assert.equal(
        readFileSync(join(f.dir, "claude.grader.stdout.txt"), "utf8"),
        failed,
      );
      assert.equal(
        transport.requests[1]!.jsonSchema,
        transport.requests[2]!.jsonSchema,
      );
      assert.ok(transport.requests[1]!.jsonSchema);
      assert.equal(
        readFileSync(join(f.dir, "claude.grader.retry.stdout.txt"), "utf8") ===
          failed,
        scenario === "repeat",
      );
    }
  });
}
