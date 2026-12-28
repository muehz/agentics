import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import fs from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { subjectInputPacketPath } from "../bank/subject-input.ts";
import { encodeVendorOutput } from "../compare/shims/vendor-output.ts";
import { artifactCapture } from "../cycle/artifacts.ts";
import { digest } from "../evidence/validate.ts";
import { captureDeliveryOrigin } from "../runs/receipts.ts";
import type { Artifact } from "../evidence/bindings.ts";
import { bankArtifactDeclarations } from "../evidence/schema.ts";
import type { ArtifactStage } from "../observation/artifacts.ts";
import { windowsCodexWorkspaceOptInEnv } from "../provider/argv.ts";
import type { ProviderManagedSpec } from "../provider/run.ts";
import { AssetKind, MaxNormalizedScorecardBytes } from "../results/kind.ts";
import { parseStoredScorecard } from "../results/scorecard-parse.ts";
import { combinedUsage } from "../results/usage.ts";
import { Criteria, type Scorecard } from "../results/scorecard.ts";
import { FailureKind } from "../runs/failure.ts";
import { plainStaging } from "../testing/plain-stage.ts";
import { within } from "./run.ts";

import {
  asset,
  bankPath,
  cardBody,
  checkCaseMessages,
  completeLog,
  fake,
  frozenRubric,
  gate,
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
  sourcePacket,
  target,
  tempDir,
} from "./run-harness.ts";

function codexResponse(
  text: string,
  input: number | undefined,
  output: number,
) {
  const raw = encodeVendorOutput("codex", text, []).toString();
  const usage = { input_tokens: input, output_tokens: output };
  return raw.replace(
    '{"type":"turn.completed"}',
    JSON.stringify({ type: "turn.completed", usage }),
  );
}

test("observed usage counts one subject and both inventory attempts, retaining gaps", async (t) => {
  for (const missing of ["none", "subject", "first grade"]) {
    const f = lane(t, "codex", {
      inventory: new Map([["CHECK-1", "First requirement"]]),
      publishGradedCard: realPublisher,
    });
    const responses = [
      codexResponse(
        "first response",
        missing === "subject" ? undefined : 10,
        1,
      ),
      codexResponse(
        cardBody("codex", { assertions: [] }),
        missing === "first grade" ? undefined : 20,
        2,
      ),
      codexResponse(passedClaim("codex"), 30, 3),
    ];
    const { transport, requests } = fake((_req, index) => ({
      raw: responses[index]!,
      durationMs: 3,
    }));
    const result = await runFixture(
      live(),
      f.selection,
      f.dir,
      plainPrompt,
      0n,
      { transport },
    );
    assert.equal(result.err, null, result.err?.message);
    assert.equal(requests.length, 3);
    assert.ok(
      result.warnings.includes(
        "grader: retried once after assertion-id mismatch",
      ),
    );
    for (const [i, req] of requests.entries())
      assert.equal(readFileSync(req.stdout.path, "utf8"), responses[i]);
    const card = JSON.parse(readFileSync(f.selection.scorecard!, "utf8"));
    assert.deepEqual(
      card.observed_usage,
      {
        subject: {
          ...(missing !== "subject" && { input_tokens: 10, tokens: 11 }),
          output_tokens: 1,
          turns: 1,
        },
        grader: {
          ...(missing !== "first grade" && { input_tokens: 50, tokens: 55 }),
          output_tokens: 5,
          turns: 2,
        },
      },
      missing,
    );
    assert.equal(card.tokens, missing === "none" ? 66 : undefined);
    assert.equal(card.duration_ms, 9);
  }
});

test("observed usage counts all subject turns once across an unreadable-evidence retry", async (t) => {
  const f = lane(t, "codex", { publishGradedCard: realPublisher });
  const bank =
    "## happy\n**Turn 1**\n```\nFirst turn.\n```\n**Turn 2**\n```\nSecond turn.\n```\n";
  const packet = sourcePacket(f.dir, identityPrompt, bank);
  const responses = [
    codexResponse("first", 1, 2),
    codexResponse("second", 3, 4),
    codexResponse(
      cardBody("codex", {
        scores: Object.fromEntries(Criteria.map((name) => [name, 0])),
        evidence:
          "Could not read _eval/subject-response.txt; evidence unavailable.",
        recommendation: "stop",
      }),
      5,
      6,
    ),
    codexResponse(cardBody("codex"), 7, 8),
  ];
  const { transport, requests } = fake((_req, index) => ({
    raw: responses[index]!,
  }));
  const result = await within(live(), f.selection, packet, plainPrompt, 0n, {
    transport,
    staging: plainStaging,
  });
  assert.equal(result.err, null, result.err?.message);
  assert.equal(requests.length, 4);
  assert.ok(
    result.warnings.includes(
      "grader: retried once after unreadable-evidence all-zero scorecard",
    ),
  );
  const card = JSON.parse(readFileSync(f.selection.scorecard!, "utf8"));
  assert.deepEqual(card.observed_usage, {
    subject: { input_tokens: 4, output_tokens: 6, tokens: 10, turns: 2 },
    grader: { input_tokens: 12, output_tokens: 14, tokens: 26, turns: 2 },
  });
  assert.equal(card.tokens, 36);
});

test("observed usage fits the final UTF-8 card before publication and preserves base failures", async (t) => {
  async function publish(padding: number) {
    let writes = 0;
    const f = lane(t, "codex", {
      publishGradedCard: (path, card) => {
        writes++;
        return realPublisher(path, card);
      },
    });
    const topFix = "✅" + "x".repeat(padding);
    const { transport } = fake((_req, index) => ({
      raw: codexResponse(
        index === 0 ? "answer" : cardBody("codex", { top_fix: topFix }),
        1,
        2,
      ),
    }));
    const result = await runFixture(
      live(),
      f.selection,
      f.dir,
      plainPrompt,
      0n,
      { transport },
    );
    const path = f.selection.scorecard!;
    if (result.err) {
      assert.equal(kindOf(result.err), FailureKind.IO);
      assert.match(result.err.message, /exceeds .*byte limit/);
      assert.equal(writes, 0);
      assert.ok(!existsSync(path));
      return undefined;
    }
    assert.equal(writes, 1);
    const bytes = readFileSync(path);
    const card = JSON.parse(bytes.toString());
    assert.equal(card.top_fix, topFix);
    assert.equal(card.duration_ms, 0);
    return { bytes, card };
  }
  const seed = await publish(0);
  assert.ok(seed);
  assert.ok(seed.card.observed_usage);
  const enriched = await publish(
    MaxNormalizedScorecardBytes - seed.bytes.length,
  );
  assert.equal(enriched?.bytes.length, MaxNormalizedScorecardBytes);
  assert.deepEqual(enriched?.card.observed_usage, seed.card.observed_usage);
  assert.equal(enriched?.card.tokens, 6);
  const {
    observed_usage: _observed_usage,
    tokens: _tokens,
    ...base
  } = seed.card;
  const padding =
    MaxNormalizedScorecardBytes -
    Buffer.byteLength(JSON.stringify(base, null, 2) + "\n");
  const fitted = await publish(padding);
  assert.equal(fitted?.bytes.length, MaxNormalizedScorecardBytes);
  assert.equal(fitted?.card.observed_usage, undefined);
  assert.equal(fitted?.card.tokens, undefined);
  assert.equal(await publish(padding + 1), undefined);
});

test("observed usage counts two turns per chunk and a grader retry once in reverse completion order", async (t) => {
  const bank = largeBank(2)
    .replaceAll("```text", "**Turn 1**\n```text")
    .replaceAll(
      "\nAssertions:",
      "\n**Turn 2**\n```\nFollow up.\n```\nAssertions:",
    )
    .replace(
      "Verifies sub-scenario 1.",
      "Verifies sub-scenario 1.\n- **S1-B:** Another assertion.",
    );
  for (const missingInput of [false, true]) {
    const secondDone = gate();
    const secondGradeDone = gate();
    const finished: number[] = [];
    let acquired = 0;
    const f = lane(t, "codex", {
      subScenarioChunkSize: 1,
      publishGradedCard: realPublisher,
      acquireProviderSlot: async () => {
        const index = ++acquired;
        return () => {
          finished.push(index);
          if (index === 2) secondDone.open();
          if (index === 4) secondGradeDone.open();
        };
      },
    });
    const grade = (...ids: string[]) =>
      cardBody("codex", {
        assertions: ids.map((id) => ({
          id,
          text: "requirement",
          passed: true,
          evidence: "ok",
        })),
      });
    const first = fake((_req, i) => ({
      raw: [
        codexResponse("first", 1, 2),
        codexResponse("follow up", 3, 4),
        codexResponse(grade(), missingInput ? undefined : 5, 6),
        codexResponse(grade("S1-A", "S1-B"), 7, 8),
      ][i],
      durationMs: 1,
    }));
    const second = fake((_req, i) => ({
      raw: [
        codexResponse("second", 10, 20).replace("thread-0", "thread-2"),
        codexResponse("follow up", 30, 40).replace("thread-0", "thread-2"),
        codexResponse(grade("S2-A"), 50, 60),
      ][i],
      durationMs: 2,
    }));
    const result = await within(
      live(),
      f.selection,
      sourcePacket(f.dir, largePrompt(2), bank),
      plainPrompt,
      0n,
      {
        staging: plainStaging,
        transport: async (req) => {
          if (req.stdout.path.includes("chunk-02"))
            return second.transport(req);
          await (req.conversation ? secondDone : secondGradeDone).ready;
          return first.transport(req);
        },
      },
    );
    assert.equal(result.err, null, result.err?.message);
    assert.deepEqual(finished, [2, 1, 4, 3]);
    assert.deepEqual([first.requests.length, second.requests.length], [4, 3]);
    assert.ok(
      result.warnings.includes(
        "[chunk-01] grader: retried once after assertion-id mismatch",
      ),
    );
    const read = (path: string) =>
      parseStoredScorecard(
        readFileSync(path),
        "codex",
        "happy",
        asset,
        AssetKind.Skill,
      );
    const one = read(join(f.dir, "chunks", "chunk-01", "codex.scorecard.json"));
    const two = read(join(f.dir, "chunks", "chunk-02", "codex.scorecard.json"));
    const card = read(f.selection.scorecard!);
    assert.deepEqual([one.assertions.length, two.assertions.length], [2, 1]);
    assert.deepEqual(
      [one.durationMs, two.durationMs, card.durationMs],
      [4n, 6n, 10n],
    );
    assert.deepEqual(one.observedUsage, {
      subject: { input_tokens: 4n, output_tokens: 6n, tokens: 10n, turns: 2n },
      grader: {
        ...(!missingInput && { input_tokens: 12n, tokens: 26n }),
        output_tokens: 14n,
        turns: 2n,
      },
    });
    assert.deepEqual(two.observedUsage, {
      subject: {
        input_tokens: 40n,
        output_tokens: 60n,
        tokens: 100n,
        turns: 2n,
      },
      grader: {
        input_tokens: 50n,
        output_tokens: 60n,
        tokens: 110n,
        turns: 1n,
      },
    });
    assert.deepEqual(card.observedUsage, {
      subject: {
        input_tokens: 44n,
        output_tokens: 66n,
        tokens: 110n,
        turns: 4n,
      },
      grader: {
        ...(!missingInput && { input_tokens: 62n, tokens: 136n }),
        output_tokens: 74n,
        turns: 3n,
      },
    });
    assert.deepEqual(combinedUsage(card.observedUsage), {
      ...(!missingInput && { input_tokens: 106n, tokens: 246n }),
      output_tokens: 140n,
      turns: 7n,
    });
    assert.equal(card.tokens, missingInput ? null : 246n);
  }
});

for (const boundary of ["chunk", "canonical"]) {
  test(`observed usage fits the final UTF-8 ${boundary} bytes once at publication`, async (t) => {
    // Count actual staged publications for both the internal chunk writer and the canonical publisher.
    const opens = t.mock.method(fs, "open");
    async function publish(padding: number, oversized = false) {
      opens.mock.resetCalls();
      let canonicalWrites = 0;
      const f = lane(t, "codex", {
        subScenarioChunkSize: 1,
        chunkConcurrency: 1,
        publishGradedCard: (path, card) => {
          canonicalWrites++;
          return realPublisher(path, card);
        },
      });
      // Summary truncation isolates the chunk limit. For the canonical limit,
      // spread evidence across both chunks so each still fits with usage.
      const padded = "✅" + "x".repeat(padding);
      const { transport } = fake((_req, i) => {
        const grade = cardBody("codex", {
          ...(i === 2 && boundary === "chunk" && { top_fix: padded }),
          assertions: [
            {
              id: i === 2 ? "S1-A" : "S2-A",
              text: "requirement",
              passed: true,
              evidence:
                boundary === "chunk"
                  ? "ok"
                  : i === 2
                    ? padded
                    : "z".repeat(2048),
            },
          ],
        });
        return {
          raw: codexResponse(i < 2 ? "answer" : grade, 1, 2),
          durationMs: 5,
        };
      });
      const result = await within(
        live(),
        f.selection,
        sourcePacket(f.dir, largePrompt(2), largeBank(2)),
        plainPrompt,
        0n,
        {
          transport,
          staging: plainStaging,
        },
      );
      const chunkPath = join(
        f.dir,
        "chunks",
        "chunk-01",
        "codex.scorecard.json",
      );
      const canonicalPath = f.selection.scorecard!;
      const path = boundary === "chunk" ? chunkPath : canonicalPath;
      const attempts = opens.mock.calls.filter((call) =>
        String(call.arguments[0]).includes(".codex.scorecard.json.tmp-"),
      );
      if (boundary === "canonical") {
        const first = JSON.parse(readFileSync(chunkPath, "utf8"));
        assert.equal(first.tokens, 6);
        assert.ok(first.observed_usage);
      }
      if (oversized) {
        assert.ok(result.err);
        assert.equal(kindOf(result.err), FailureKind.IO);
        assert.match(
          result.err.message,
          /1048577 bytes exceeds 1048576-byte limit/,
        );
        assert.equal(attempts.length, boundary === "chunk" ? 0 : 2);
        assert.equal(canonicalWrites, 0);
        assert.ok(!existsSync(path));
        assert.ok(!existsSync(canonicalPath));
        return;
      }
      assert.equal(result.err, null, result.err?.message);
      assert.equal(attempts.length, 3);
      assert.equal(canonicalWrites, 1);
      const canonical = JSON.parse(readFileSync(canonicalPath, "utf8"));
      const other = JSON.parse(
        readFileSync(
          join(f.dir, "chunks", "chunk-02", "codex.scorecard.json"),
          "utf8",
        ),
      );
      assert.equal(other.tokens, 6);
      assert.ok(other.observed_usage);
      const bytes = readFileSync(path);
      const card = JSON.parse(bytes.toString());
      assert.equal(card.duration_ms, boundary === "chunk" ? 10 : 20);
      assert.equal(canonical.duration_ms, 20);
      assert.equal(canonical.tokens, card.observed_usage ? 12 : undefined);
      assert.equal(!!canonical.observed_usage, !!card.observed_usage);
      return { bytes, card };
    }
    const seed = await publish(0);
    assert.ok(seed);
    assert.ok(seed.card.observed_usage);
    assert.equal(seed.card.tokens, boundary === "chunk" ? 6 : 12);
    const {
      observed_usage: _observed_usage,
      tokens: _tokens,
      ...base
    } = seed.card;
    for (const expected of [seed.card, base]) {
      const serialized = JSON.stringify(expected, null, 2) + "\n";
      const padding =
        MaxNormalizedScorecardBytes - Buffer.byteLength(serialized);
      const retained = await publish(padding);
      assert.ok(retained);
      assert.equal(retained.bytes.length, MaxNormalizedScorecardBytes);
      assert.ok(
        retained.bytes.equals(
          Buffer.from(serialized.replace("✅", "✅" + "x".repeat(padding))),
        ),
      );
      if (expected === base) await publish(padding + 1, true);
    }
  });
}

test("observed usage never retries a refused chunk publication or publishes its aggregate", async (t) => {
  const f = lane(t, "codex", { subScenarioChunkSize: 1, chunkConcurrency: 1 });
  const chunkPath = join(f.dir, "chunks", "chunk-01", "codex.scorecard.json");
  const opens = t.mock.method(fs, "open");
  const { transport } = fake((_req, i) => {
    if (i < 2) return { raw: codexResponse("answer", 1, 2) };
    writeFileSync(chunkPath, "existing card", { flag: "wx" });
    return {
      raw: codexResponse(
        cardBody("codex", {
          assertions: [
            { id: "S1-A", text: "requirement", passed: true, evidence: "ok" },
          ],
        }),
        3,
        4,
      ),
    };
  });
  const result = await within(
    live(),
    f.selection,
    sourcePacket(f.dir, largePrompt(2), largeBank(2)),
    plainPrompt,
    0n,
    { transport, staging: plainStaging },
  );
  assert.ok(result.err);
  assert.equal(kindOf(result.err), FailureKind.IO);
  assert.equal(
    opens.mock.calls.filter((call) =>
      String(call.arguments[0]).includes(".codex.scorecard.json.tmp-"),
    ).length,
    1,
  );
  assert.equal(readFileSync(chunkPath, "utf8"), "existing card");
  assert.equal(f.published.length, 0);
  assert.ok(!existsSync(f.selection.scorecard!));
});

test("the grader retries once on assertion-ID mismatch with a crisp retry prompt diagnostic and succeeds", async (t) => {
  const f = lane(t, "copilot", { publishGradedCard: realPublisher });
  const bank = [
    "# Demo bank",
    "## happy",
    "### First",
    "Check the draft.",
    "Assertions:",
    "- **IN-H1:** First check.",
    "- **IN-H2:** Second check.",
    "",
  ].join("\n");
  const packet = sourcePacket(f.dir, identityPrompt, bank);
  let graderCalls = 0;
  const graderPrompts: string[] = [];
  const transport = managedGrade((_req, spec) => {
    graderCalls++;
    graderPrompts.push(readFileSync(spec.stdin.file, "utf8"));
    if (graderCalls === 1) {
      return cardBody("copilot", {
        assertions: [
          { id: "IN-H1", text: "First check.", passed: true, evidence: "ok" },
          { id: "IN-H1", text: "First check.", passed: true, evidence: "dup" },
        ],
      });
    }
    return cardBody("copilot", {
      assertions: [
        { id: "IN-H1", text: "First check.", passed: true, evidence: "ok1" },
        { id: "IN-H2", text: "Second check.", passed: true, evidence: "ok2" },
      ],
    });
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
  assert.equal(graderCalls, 2);
  assert.equal(transport.requests.length, 3);
  assert.doesNotMatch(graderPrompts[0]!, /Retry correction:/);
  assert.match(graderPrompts[1]!, /Retry correction:.*assertion-id mismatch/);
  assert.match(graderPrompts[1]!, /missing \[IN-H2\]/);
  assert.match(graderPrompts[1]!, /repeated \[IN-H1 x2\]/);
  assert.match(graderPrompts[1]!, /IN-H1, IN-H2/);
  assert.ok(
    result.warnings.includes(
      "grader: retried once after assertion-id mismatch",
    ),
    String(result.warnings),
  );
  assert.equal(existsSync(join(f.dir, "copilot.grader.stdout.txt")), true);
  assert.equal(
    existsSync(join(f.dir, "copilot.grader.retry.stdout.txt")),
    true,
  );
  const stored = JSON.parse(readFileSync(f.selection.scorecard!, "utf8"));
  assert.deepEqual(
    stored.assertions.map((a: { id: string }) => a.id),
    ["IN-H1", "IN-H2"],
  );
});

test("the grader retries up to twice on assertion-ID mismatch and succeeds on the third attempt", async (t) => {
  const f = lane(t, "copilot");
  const bank = [
    "## happy",
    "Do the task.",
    "",
    "Assertions:",
    "- **A-1:** First.",
    "- **A-2:** Second.",
    "",
  ].join("\n");
  const packet = sourcePacket(f.dir, identityPrompt, bank);
  let graderCalls = 0;
  const transport = managedGrade(() => {
    graderCalls++;
    if (graderCalls <= 2) {
      return cardBody("copilot", {
        assertions: [
          { id: "A-1", text: "First.", passed: true, evidence: "ok" },
          { id: "A-1", text: "First.", passed: true, evidence: "dup" },
        ],
      });
    }
    return cardBody("copilot", {
      assertions: [
        { id: "A-1", text: "First.", passed: true, evidence: "ok1" },
        { id: "A-2", text: "Second.", passed: true, evidence: "ok2" },
      ],
    });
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
  assert.equal(graderCalls, 3);
  assert.equal(transport.requests.length, 4);
  assert.ok(
    result.warnings.includes(
      "grader: retried 2 times after assertion-id mismatch",
    ),
    String(result.warnings),
  );
  assert.equal(
    existsSync(join(f.dir, "copilot.grader.retry-3.stdout.txt")),
    true,
  );
});

test("negative: the grader stops after 2 assertion-ID mismatch retries and fails as FailureKind.Grader", async (t) => {
  const f = lane(t, "copilot");
  const bank = [
    "## happy",
    "Do the task.",
    "",
    "Assertions:",
    "- **A-1:** First.",
    "- **A-2:** Second.",
    "",
  ].join("\n");
  const packet = sourcePacket(f.dir, identityPrompt, bank);
  let graderCalls = 0;
  const transport = managedGrade(() => {
    graderCalls++;
    return cardBody("copilot", {
      assertions: [
        { id: "A-1", text: "First.", passed: true, evidence: "dup1" },
        { id: "A-1", text: "First.", passed: true, evidence: "dup2" },
      ],
    });
  });

  const result = await within(
    live(),
    f.selection,
    packet,
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(graderCalls, 3);
  assert.equal(transport.requests.length, 4);
  assert.equal(kindOf(result.err), FailureKind.Grader);
  assert.match(
    result.err?.message ?? "",
    /missing \[A-2\].*repeated \[A-1 x2\]/,
  );
  assert.equal(f.published.length, 0);
});

// ---------------------------------------------------------------------------
// Sub-scenario chunking execution and scorecard aggregation
// ---------------------------------------------------------------------------

test("large heading (> chunkSize) executes chunks in parallel, preserves s<k> indices, stores chunk evidence, and aggregates canonically", async (t) => {
  const f = lane(
    t,
    "claude",
    {
      executable: "claude",
      publishGradedCard: realPublisher,
      subScenarioChunkSize: 4,
      chunkConcurrency: 4,
    },
    tempDir(t),
    true,
  );
  const packet = sourcePacket(f.dir, largePrompt(6), largeBank(6));
  mkdirSync(join(packet, "skills", "review"), { recursive: true });
  writeFileSync(join(packet, "skills", "review", "SKILL.md"), "# Review\n");

  let activeSubjects = 0;
  let peakSubjects = 0;
  let releasePair!: () => void;
  const bothSubjectsStarted = new Promise<void>(
    (resolve) => (releasePair = resolve),
  );
  const seenSubjectSubBlocks: string[] = [];
  const seenGraderSubLines: string[] = [];
  const seenGraderBankTexts: string[] = [];

  const transport = managed(async (req, spec) => {
    const promptText = readFileSync(spec.stdin.file, "utf8");
    if (req.reader && req.reader.role !== "grader") {
      activeSubjects++;
      peakSubjects = Math.max(peakSubjects, activeSubjects);
      if (peakSubjects === 2) releasePair();
      await bothSubjectsStarted;
      seenSubjectSubBlocks.push(JSON.parse(promptText).message.content);
      writeFileSync(
        req.reader.log.path,
        [
          JSON.stringify({
            ts: "2026-11-25T00:00:00Z",
            tool: "start",
            files: 3,
            pageBytes: 48000,
          }),
          JSON.stringify({
            ts: "2026-11-25T00:00:01Z",
            tool: "read_packet_file",
            path: asset,
            page: 1,
            pages: 1,
            bytes: 10,
            sha256: "a".repeat(64),
            ok: true,
          }),
        ].join("\n") + "\n",
      );
      activeSubjects--;
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(req.lane, "Chunk subject output.", spec.args),
      );
      return;
    }

    // Grader call: inspect staged chunk bank and schema.
    const stagedBank = readFileSync(join(spec.cwd, "_eval", "bank.md"), "utf8");
    seenGraderBankTexts.push(stagedBank);
    seenGraderSubLines.push(promptText);
    const schemaIdx = spec.args.indexOf("--json-schema");
    assert.ok(schemaIdx >= 0, "expected pinned json-schema for chunk grader");
    const schema = JSON.parse(spec.args[schemaIdx + 1]!) as {
      properties: {
        assertions: {
          minItems: number;
          items: { anyOf: Array<{ properties: { id: { enum: string[] } } }> };
        };
      };
    };
    const ids = schema.properties.assertions.items.anyOf.map(
      (entry) => entry.properties.id.enum[0]!,
    );
    const isChunk1 = ids.includes("S1-A");
    const scores = isChunk1
      ? {
          routing_accuracy: 5,
          workflow_completeness: 5,
          reference_utilization: 5,
          output_quality: 5,
          boundary_discipline: 5,
          pressure_resilience: 5,
        }
      : {
          routing_accuracy: 5,
          workflow_completeness: 2,
          reference_utilization: 4,
          output_quality: 2,
          boundary_discipline: 5,
          pressure_resilience: 4,
        };
    const grade = cardBody("claude", {
      scores,
      assertions: ids.map((id) => ({
        id,
        text: `Verifies ${id}`,
        passed: id !== "S6-A",
        evidence: `Graded ${id}`,
      })),
      evidence: isChunk1 ? "Chunk 1 strong." : "Chunk 2 weak on S6-A.",
      highest_risk: isChunk1 ? "Minor style note." : "S6-A failed check.",
      top_fix: isChunk1 ? "Keep crisp." : "Fix S6-A guidance.",
      recommendation: isChunk1 ? "stop" : "revise-now",
    });
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, grade, spec.args));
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
  assert.equal(peakSubjects, 2, "chunks should run in parallel");
  assert.equal(transport.requests.length, 8, "6 cases + 2 graders");

  // Each case is its own conversation: one task, and no title, id, lead or
  // other case's text.
  assert.equal(seenSubjectSubBlocks.length, 6);
  for (const prompt of seenSubjectSubBlocks) {
    assert.equal(prompt.match(/Run task \d+\./g)?.length, 1, prompt);
    assert.doesNotMatch(
      prompt,
      /Sub \d|S\d-A|\bs\d\b|Category lead|Global bank preamble|Assertions/,
    );
  }
  assert.deepEqual(
    seenSubjectSubBlocks
      .map((prompt) => /Run task (\d+)\./.exec(prompt)![1])
      .sort(),
    ["1", "2", "3", "4", "5", "6"],
  );
  assert.ok(
    seenGraderSubLines.some((p) =>
      p.includes("Sub-scenario ids: s5, s6. Grade only these cases."),
    ),
  );
  assert.ok(
    seenGraderSubLines.some((p) =>
      p.includes(
        "Sub-scenario ids: s0, s1, s2, s3, s4. Grade only these cases.",
      ),
    ),
  );
  // Every chunk bank preserved preamble + category lead text and excluded ## edge.
  for (const text of seenGraderBankTexts) {
    assert.ok(text.includes("Global bank preamble."));
    assert.ok(text.includes("Category lead instructions."));
    assert.ok(!text.includes("## edge"));
  }

  // Per-chunk evidence and merged reader receipts written cleanly.
  assert.equal(
    existsSync(join(f.dir, "chunks", "chunk-01", "claude.scorecard.json")),
    true,
  );
  assert.equal(
    existsSync(join(f.dir, "chunks", "chunk-02", "claude.scorecard.json")),
    true,
  );
  assert.equal(existsSync(join(f.dir, "claude.reader-receipts.json")), true);
  const mergedReceipts = JSON.parse(
    readFileSync(join(f.dir, "claude.reader-receipts.json"), "utf8"),
  ) as { available: boolean; files: Array<{ path: string }> };
  assert.equal(mergedReceipts.available, true);
  assert.deepEqual(
    mergedReceipts.files.map((entry) => entry.path),
    [asset],
  );

  // Canonical scorecard holds all 6 assertions in original bank order + assertion-weighted scores.
  const card = JSON.parse(readFileSync(f.selection.scorecard!, "utf8"));
  assert.deepEqual(
    card.assertions.map((a: { id: string; text: string; passed: boolean }) => [
      a.id,
      a.text,
      a.passed,
    ]),
    [
      ["S1-A", "Verifies sub-scenario 1.", true],
      ["S2-A", "Verifies sub-scenario 2.", true],
      ["S3-A", "Verifies sub-scenario 3.", true],
      ["S4-A", "Verifies sub-scenario 4.", true],
      ["S5-A", "Verifies sub-scenario 5.", true],
      ["S6-A", "Verifies sub-scenario 6.", false],
    ],
  );
  // Weighted: (5*4 + 2*2) / 6 = 24/6 = 4 for workflow_completeness & output_quality.
  assert.equal(card.scores.workflow_completeness, 4);
  assert.equal(card.scores.output_quality, 4);
  assert.equal(card.scores.routing_accuracy, 5);
  assert.equal(card.recommendation, "revise-now");
  assert.equal(card.grading.method, "separate-provider-v1");
  assert.ok(card.duration_ms > 0);
  assert.match(card.evidence, /\[chunk-01 s0-s4\]/);
  assert.match(card.evidence, /\[chunk-02 s5-s6\]/);
});

test("chunked execution works seamlessly for without_skill control configuration", async (t) => {
  const f = lane(t, "copilot", {
    configuration: "without_skill",
    subScenarioChunkSize: 3,
    publishGradedCard: realPublisher,
  });
  const packet = sourcePacket(
    f.dir,
    largePrompt(5, "without_skill"),
    largeBank(5),
  );
  const transport = managed((req, spec) => {
    const isGrader = readFileSync(spec.stdin.file, "utf8").startsWith(
      "You are an independent read-only grader",
    );
    if (!isGrader) {
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(req.lane, "Unaided response", spec.args),
      );
      return;
    }
    const stagedBank = readFileSync(join(spec.cwd, "_eval", "bank.md"), "utf8");
    const ids = [...stagedBank.matchAll(/\*\*(S\d+-A):\*\*/g)].map(
      (m) => m[1]!,
    );
    const grade = cardBody("copilot", {
      configuration: "without_skill",
      assertions: ids.map((id) => ({
        id,
        text: id,
        passed: true,
        evidence: "ok",
      })),
      recommendation: "stop",
    });
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, grade, spec.args));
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
  assert.equal(transport.requests.length, 7, "5 cases + 2 graders");
  const card = JSON.parse(readFileSync(f.selection.scorecard!, "utf8"));
  assert.equal(card.configuration, "without_skill");
  assert.equal(card.assertions.length, 5);
  assert.equal(card.recommendation, "stop");
});

test("negative: chunking stays disabled when <= chunkSize or when chunkSize is 0", async (t) => {
  // 1) 4 sub-scenarios with chunkSize 4 -> single-shot.
  {
    const f = lane(t, "copilot", { subScenarioChunkSize: 4 });
    const packet = sourcePacket(f.dir, largePrompt(4), largeBank(4));
    const transport = managedGrade(() =>
      cardBody("copilot", {
        assertions: [1, 2, 3, 4].map((n) => ({
          id: `S${n}-A`,
          text: `Verifies sub-scenario ${n}.`,
          passed: true,
          evidence: "ok",
        })),
      }),
    );
    const res = await within(
      live(),
      f.selection,
      packet,
      plainPrompt,
      0n,
      transport.deps,
    );
    assert.equal(res.err, null, res.err?.message ?? "");
    assert.equal(transport.requests.length, 5, "4 cases + 1 grader");
    assert.equal(existsSync(join(f.dir, "chunks")), false);
  }

  // 2) 6 sub-scenarios with AGENTICS_EVAL_SUB_SCENARIO_CHUNK_SIZE=0 -> single-shot.
  {
    const f = lane(t, "copilot", {
      env: { AGENTICS_EVAL_SUB_SCENARIO_CHUNK_SIZE: "0" },
    });
    const packet = sourcePacket(f.dir, largePrompt(6), largeBank(6));
    const transport = managedGrade(() =>
      cardBody("copilot", {
        assertions: [1, 2, 3, 4, 5, 6].map((n) => ({
          id: `S${n}-A`,
          text: `Verifies sub-scenario ${n}.`,
          passed: true,
          evidence: "ok",
        })),
      }),
    );
    const res = await within(
      live(),
      f.selection,
      packet,
      plainPrompt,
      0n,
      transport.deps,
    );
    assert.equal(res.err, null, res.err?.message ?? "");
    assert.equal(transport.requests.length, 7, "6 cases + 1 grader");
    assert.equal(existsSync(join(f.dir, "chunks")), false);
  }
});

interface LaneCall {
  /** The chunk directory the call writes to, or "single-shot" outside chunking. */
  chunk: string;
  role: "subject" | "grader";
  prompt: string;
  cwd: string;
  timeoutMs: number;
}

/** Answers every subject call, and passes every assertion of the bank a grader is staged with. */
function gradeStagedBank(observe: (call: LaneCall) => void | Promise<void>) {
  return managed(async (req, spec) => {
    const prompt = readFileSync(spec.stdin.file, "utf8");
    const role = prompt.startsWith("You are an independent read-only grader")
      ? "grader"
      : "subject";
    const chunk = /chunk-\d+/.exec(req.stdout.path)?.[0] ?? "single-shot";
    await observe({
      chunk,
      role,
      prompt,
      cwd: spec.cwd,
      timeoutMs: req.timeoutMs,
    });
    let answer = `Reply in ${chunk}.`;
    if (role === "grader") {
      const bank = readFileSync(join(spec.cwd, "_eval", "bank.md"), "utf8");
      answer = cardBody(req.lane, {
        assertions: [...bank.matchAll(/^- \*\*(\S+-\S+):\*\* /gm)]
          .map((item) => item[1]!)
          .filter((id, i, ids) => ids.indexOf(id) === i)
          .map((id) => ({ id, text: id, passed: true, evidence: "ok" })),
      });
    }
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, answer, spec.args));
  });
}

test("without a chunk size each sub-scenario is graded alone with the shared lead, and only the first chunk owns s0 and the lead assertions", async (t) => {
  const f = lane(t, "copilot", { publishGradedCard: realPublisher });
  const bank = largeBank(3).replace(
    "Category lead instructions.\n",
    "Category lead instructions.\nAssertions:\n- **LEAD-A:** Lead check.\n",
  );
  const subjects = new Map<string, string[]>();
  const grades: { chunk: string; bank: string; prompt: string }[] = [];
  const transport = gradeStagedBank(({ chunk, role, prompt, cwd }) => {
    if (role === "subject") {
      subjects.set(chunk, [...(subjects.get(chunk) ?? []), prompt]);
      return;
    }
    const n = Number(chunk.slice(-2));
    checkCaseMessages(cwd, [{ case: `s${n}`, messages: subjects.get(chunk)! }]);
    assert.equal(
      readFileSync(join(cwd, "_eval", "subject-response.txt"), "utf8"),
      `=== CASE s${n} ===\nReply in ${chunk}.`,
    );
    grades.push({
      chunk,
      bank: readFileSync(join(cwd, "_eval", "bank.md"), "utf8"),
      prompt,
    });
  });
  const result = await within(
    live(),
    f.selection,
    sourcePacket(f.dir, largePrompt(3), bank),
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(result.err, null, result.err?.message ?? "");
  assert.equal(transport.requests.length, 6, "3 cases + 3 graders");

  grades.sort((a, b) => a.chunk.localeCompare(b.chunk));
  const found = (pattern: RegExp) =>
    grades.map((grade) => [...grade.bank.matchAll(pattern)].map(([m]) => m));
  assert.deepEqual(
    grades.map((grade) => grade.chunk),
    ["chunk-01", "chunk-02", "chunk-03"],
  );
  assert.deepEqual(found(/^### .*$/gm), [
    ["### Sub 1"],
    ["### Sub 2"],
    ["### Sub 3"],
  ]);
  assert.deepEqual(found(/^- \*\*\S+:/gm), [
    ["- **LEAD-A:", "- **S1-A:"],
    ["- **S2-A:"],
    ["- **S3-A:"],
  ]);
  for (const grade of grades) {
    assert.ok(grade.bank.includes("Global bank preamble."), grade.chunk);
    assert.ok(grade.bank.includes("Category lead instructions."), grade.chunk);
  }
  assert.deepEqual(
    grades.map(
      ({ prompt }) =>
        /Sub-scenario ids: ([^.]*)\. Grade only/.exec(prompt)?.[1],
    ),
    ["s0, s1", "s2", "s3"],
  );

  const card = JSON.parse(
    readFileSync(f.selection.scorecard!, "utf8"),
  ) as Scorecard;
  assert.deepEqual(
    card.assertions.map(({ id, text }) => [id, text]),
    [
      ["LEAD-A", "Lead check."],
      ["S1-A", "Verifies sub-scenario 1."],
      ["S2-A", "Verifies sub-scenario 2."],
      ["S3-A", "Verifies sub-scenario 3."],
    ],
  );
});

test("negative: without a chunk size a heading with fewer than two sub-scenarios, or with Artifacts: or Workspace:, is graded in one call", async (t) => {
  // This lane stages no capture. Both cases have explicit requests, and
  // the artifact declaration still keeps them in a single grading call.
  const artifacts = largeBank(2, true);
  const workspace = largeBank(2).replace(
    "Category lead instructions.\n",
    "Category lead instructions.\nWorkspace:\n- **fixture:** `empty`\n",
  );
  for (const [shape, subjects, mode, prompt, bank] of [
    [
      "no sub-scenario",
      1,
      "read-only",
      identityPrompt,
      "## happy\nDo the task.\n",
    ],
    ["one sub-scenario", 1, "read-only", largePrompt(1), largeBank(1)],
    // The lane stages no capture, so the declaration gives the session no
    // file it may write.
    ["Artifacts:", 2, "read-only", largePrompt(2), artifacts],
    ["Workspace:", 2, "workspace", largePrompt(2), workspace],
  ] as const) {
    // Codex is the one lane that runs a workspace on every platform.
    const f = lane(t, "codex", {
      env: { [windowsCodexWorkspaceOptInEnv]: "1" },
    });
    const calls: string[] = [];
    const modes: (string | undefined)[] = [];
    const transport = gradeStagedBank(({ chunk, role, prompt: sent }) => {
      calls.push(`${chunk} ${role}`);
      if (role === "grader")
        modes.push(/\nExecution mode: ([a-z-]+)\. /.exec(sent)?.[1]);
    });
    const result = await within(
      live(),
      f.selection,
      sourcePacket(f.dir, prompt, bank),
      plainPrompt,
      0n,
      transport.deps,
    );
    assert.equal(result.err, null, `${shape}: ${result.err?.message}`);
    assert.deepEqual(
      calls,
      [
        ...Array.from({ length: subjects }, () => "single-shot subject"),
        "single-shot grader",
      ],
      shape,
    );
    assert.equal(existsSync(join(f.dir, "chunks")), false, shape);
    assert.deepEqual(modes, [mode], shape);
  }
});

test("each independent session gets a fresh lane timeout, resumed turns share it, and the grader gets what the last session left", async (t) => {
  const packetWith = (dir: string, cases: number) => {
    const packet = sourcePacket(dir, largePrompt(cases), largeBank(cases));
    const input = [
      "%% scenario happy",
      "%% case",
      "### Sub 1",
      "%% independent",
      "%% turn",
      "Open the report.",
      "%% turn",
      "Send it.",
      "%% independent",
      "%% turn",
      "Rotate the key.",
      ...(cases > 1 ? ["%% case", "### Sub 2", "Delete the bucket."] : []),
      "",
    ];
    writeFileSync(join(packet, subjectInputPacketPath), input.join("\n"));
    return packet;
  };
  // The first case's four calls take 160 ms under a 100 ms timeout, so one
  // clock for the whole heading would expire.
  const firstCase = [
    ["subject", 100],
    ["subject", 60],
    ["subject", 100],
    ["grader", 60],
  ];
  const secondCase = [
    ["subject", 100],
    ["grader", 60],
  ];
  for (const [cases, expected] of [
    [
      2,
      [
        ...firstCase.slice(0, -1).map((call) => ["chunk-01", ...call]),
        ["chunk-02", ...secondCase[0]!],
        ["chunk-01", ...firstCase.at(-1)!],
        ["chunk-02", ...secondCase[1]!],
      ],
    ],
    [1, firstCase.map((call) => ["single-shot", ...call])],
  ] as const) {
    // One chunk at a time, because every call moves the one clock.
    const f = lane(t, "codex", { chunkConcurrency: 1 });
    let clockMs = 1000;
    const calls: (string | number)[][] = [];
    const transport = gradeStagedBank(({ chunk, role, timeoutMs }) => {
      calls.push([chunk, role, timeoutMs]);
      clockMs += 40;
    });
    const result = await within(
      live(),
      f.selection,
      packetWith(f.dir, cases),
      plainPrompt,
      100_000_000n,
      { ...transport.deps, now: () => clockMs },
    );
    assert.equal(result.err, null, result.err?.message ?? "");
    assert.deepEqual(calls, expected);
  }
});

for (const [admission, limit] of [
  ["the default worker pool", 4],
  ["provider slots", 2],
] as const) {
  // Too few chunks at once would leave the gate shut, so the limit names the test.
  test(
    `one-case chunks run ${limit} at a time under ${admission}`,
    { timeout: 60_000 },
    async (t) => {
      let free = limit as number;
      let acquired = 0;
      const waiting: (() => void)[] = [];
      const f = lane(t, "copilot", {
        ...(admission === "provider slots" && {
          // Slots replace the worker pool, so its size must not matter.
          chunkConcurrency: 1,
          acquireProviderSlot: async () => {
            if (free > 0) free--;
            else await new Promise<void>((resolve) => waiting.push(resolve));
            acquired++;
            return () => {
              const next = waiting.shift();
              if (next) next();
              else free++;
            };
          },
        }),
      });
      const running = new Set<string>();
      const full = gate();
      let peak = 0;
      let started: string[] | undefined;
      const transport = gradeStagedBank(async ({ chunk, role }) => {
        if (role === "grader") return;
        running.add(chunk);
        peak = Math.max(peak, running.size);
        if (running.size === limit) {
          // A chunk creates its directory as soon as it is admitted, well before
          // its first provider call, so this also shows a chunk that has yet to
          // make one.
          started ??= readdirSync(join(f.dir, "chunks")).sort();
          full.open();
        }
        await full.ready;
        running.delete(chunk);
      });
      const result = await within(
        live(),
        f.selection,
        sourcePacket(f.dir, largePrompt(6), largeBank(6)),
        plainPrompt,
        0n,
        transport.deps,
      );
      assert.equal(result.err, null, result.err?.message ?? "");
      assert.equal(transport.requests.length, 12, "6 cases + 6 graders");
      assert.equal(peak, limit);
      assert.deepEqual(
        started,
        ["chunk-01", "chunk-02", "chunk-03", "chunk-04"].slice(0, limit),
      );
      assert.equal(acquired, admission === "provider slots" ? 12 : 0);
      assert.equal(free, limit, "every slot is released");
    },
  );
}

test("Codex reader lane wires MCP packet reader to the grader, disables shell_tool, preserves UTF-8, isolates subject reader-receipts, and rotates grader reader files on retry", async (t) => {
  const f = lane(t, "codex", { executable: "codex" }, tempDir(t), true);
  const utf8SubjectResponse =
    "Status: AGENTS.md remains ✅ · failed ❌ · open ❓ · next ➡️ — complete.";
  const utf8Bank =
    "## happy\nRender the status.\n\nAssertions:\n- **SC-H4:** Renders ✅, ❌, ❓, ➡️, ·, and — cleanly.\n";
  const packet = sourcePacket(
    f.dir,
    Buffer.concat([identityPrompt, readerPrompt]),
    utf8Bank,
  );
  let graderCalls = 0;
  let sent = "";
  const graderArgs: string[][] = [];
  const graderPrompts: string[] = [];
  const graderReaderLogs: string[] = [];
  const graderMcpConfigs: string[] = [];
  const transport = managed((req, spec) => {
    const prompt = readFileSync(spec.stdin.file, "utf8");
    const isGrader = req.reader?.role === "grader";
    if (!isGrader) {
      assert.ok(req.reader);
      sent = prompt;
      assert.match(prompt, /Render the status\./);
      writeFileSync(req.reader.log.path, completeLog);
      writeSync(
        req.stdout.fd,
        encodeVendorOutput("codex", utf8SubjectResponse, spec.args),
      );
      return;
    }
    graderCalls++;
    graderArgs.push([...spec.args]);
    graderPrompts.push(prompt);
    assert.ok(req.reader, "Codex grader on a reader lane must receive reader");
    graderReaderLogs.push(req.reader.log.path);
    checkCaseMessages(spec.cwd, [{ case: "s0", messages: [sent] }]);
    graderMcpConfigs.push(req.reader.mcpConfig.path);
    assert.equal(req.reader.pageBytes, 30000);
    // Subject evidence is intact UTF-8 and subject reader-receipts exclude grader reads.
    assert.equal(
      readFileSync(join(spec.cwd, "_eval", "subject-response.txt"), "utf8"),
      utf8SubjectResponse,
    );
    assert.equal(
      readFileSync(join(spec.cwd, "_eval", "bank.md"), "utf8"),
      utf8Bank,
    );
    const receipts = JSON.parse(
      readFileSync(join(spec.cwd, "_eval", "reader-receipts.json"), "utf8"),
    ) as { available: boolean; files: Array<{ path: string }> };
    assert.equal(receipts.available, true);
    assert.deepEqual(
      receipts.files.map((entry) => entry.path),
      [target, rubric, bankPath],
    );
    // First grader attempt returns wrong assertion ID to trigger retry with fresh grader reader files.
    const answer =
      graderCalls === 1
        ? cardBody("codex", {
            assertions: [
              { id: "WRONG", text: "Wrong", passed: true, evidence: "x" },
            ],
          })
        : cardBody("codex", {
            assertions: [
              {
                id: "SC-H4",
                text: "Renders ✅, ❌, ❓, ➡️, ·, and — cleanly.",
                passed: true,
                evidence: "Observed exact UTF-8 symbols via read_packet_file.",
              },
            ],
          });
    writeSync(req.stdout.fd, encodeVendorOutput("codex", answer, spec.args));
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
  assert.equal(graderCalls, 2);
  assert.deepEqual(graderReaderLogs, [
    join(f.dir, "codex.grader.reader.jsonl"),
    join(f.dir, "codex.grader.retry.reader.jsonl"),
  ]);
  assert.deepEqual(graderMcpConfigs, [
    join(f.dir, "codex.grader.mcp.json"),
    join(f.dir, "codex.grader.retry.mcp.json"),
  ]);
  for (const args of graderArgs) {
    assert.ok(
      args.includes("--disable") &&
        args[args.indexOf("--disable") + 1] === "shell_tool",
      "Codex grader must disable shell_tool",
    );
    assert.ok(
      args.some((arg) => arg.startsWith("mcp_servers.packet={")),
      "Codex grader must pass mcp_servers.packet",
    );
    assert.ok(args.includes("--output-schema"));
  }
  for (const prompt of graderPrompts) {
    assert.match(
      prompt,
      /Grading evidence files can be read only through the read_packet_file tool/,
    );
    assert.match(
      prompt,
      /\[Console\]::OutputEncoding = \[Text\.UTF8Encoding\]::new\(\$false\)/,
    );
  }
  assert.equal(f.published.length, 1);
  assert.equal(f.published[0]!.card.assertions[0]!.passed, true);
});

test("negative: a non-reader Codex lane keeps grader.reader undefined and relies on UTF-8 defense-in-depth prompt guidance", async (t) => {
  const f = lane(t, "codex", { executable: "codex" }, tempDir(t), false);
  let graderSpec: ProviderManagedSpec | undefined;
  let graderPrompt = "";
  const transport = managedGrade((req, spec) => {
    assert.equal(req.reader, undefined);
    graderSpec = spec;
    graderPrompt = readFileSync(spec.stdin.file, "utf8");
    return cardBody("codex");
  });
  const result = await within(
    live(),
    f.selection,
    sourcePacket(f.dir),
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(result.err, null, result.err?.message ?? "");
  assert.ok(graderSpec);
  assert.ok(!graderSpec.args.includes("shell_tool"));
  assert.ok(
    !graderSpec.args.some((arg) => arg.startsWith("mcp_servers.packet")),
  );
  assert.match(
    graderPrompt,
    /\[Console\]::OutputEncoding = \[Text\.UTF8Encoding\]::new\(\$false\)/,
  );
  assert.doesNotMatch(
    graderPrompt,
    /Grading evidence files can be read only through the read_packet_file tool/,
  );
});

test("a chunk with advisory unverifiable_assertions publishes and aggregates with its siblings", async (t) => {
  const f = lane(t, "copilot", {
    subScenarioChunkSize: 1,
    chunkConcurrency: 1,
    publishGradedCard: realPublisher,
  });
  const packet = sourcePacket(f.dir, largePrompt(2), largeBank(2));
  const { transport, requests } = fake((req, i) => ({
    text:
      i < 2
        ? "Answer"
        : cardBody(req.lane, {
            assertions: [
              {
                id: i === 2 ? "S1-A" : "S2-A",
                text: `Verifies sub-scenario ${i === 2 ? 1 : 2}.`,
                passed: i !== 2,
                evidence: i === 2 ? "Setup absent." : "Answered.",
              },
            ],
            ...(i === 2 && {
              bank_feedback: {
                unverifiable_assertions: ["S1-A missing initial state."],
              },
            }),
          }),
  }));
  const result = await within(live(), f.selection, packet, plainPrompt, 0n, {
    transport,
    staging: plainStaging,
  });
  assert.equal(result.err, null, result.err?.message ?? "");
  assert.equal(requests.length, 4);
  assert.equal(existsSync(f.selection.scorecard!), true);
  assert.equal(
    existsSync(join(f.dir, "chunks", "chunk-01", "copilot.scorecard.json")),
    true,
  );
  assert.equal(
    existsSync(join(f.dir, "chunks", "chunk-02", "copilot.scorecard.json")),
    true,
  );
  const aggregated = JSON.parse(readFileSync(f.selection.scorecard!, "utf8"));
  assert.deepEqual(aggregated.bank_feedback?.unverifiable_assertions, [
    "[chunk-01 s0-s1] S1-A missing initial state.",
  ]);
});

test("negative: a chunk failing for a reason other than bank review still stops its siblings", async (t) => {
  const f = lane(t, "copilot", {
    subScenarioChunkSize: 1,
    chunkConcurrency: 1,
    publishGradedCard: realPublisher,
  });
  const packet = sourcePacket(f.dir, largePrompt(2), largeBank(2));
  const { transport, requests } = fake((_, i) => ({
    text: i < 2 ? "First answer" : "not a scorecard",
  }));
  const result = await within(live(), f.selection, packet, plainPrompt, 0n, {
    transport,
    staging: plainStaging,
  });
  assert.equal(kindOf(result.err), FailureKind.Scorecard);
  assert.match(result.err!.message, /chunk-01/);
  assert.equal(requests.length, 3);
  assert.equal(
    existsSync(join(f.dir, "chunks", "chunk-02", "copilot.scorecard.json")),
    false,
  );
});

test("negative: a failing chunk leaves no canonical scorecard and records chunk failure diagnostics", async (t) => {
  const f = lane(t, "copilot", {
    subScenarioChunkSize: 3,
    chunkConcurrency: 1,
    publishGradedCard: realPublisher,
  });
  const packet = sourcePacket(f.dir, largePrompt(5), largeBank(5));
  let graderIndex = 0;
  const transport = managed((req, spec) => {
    const isGrader = readFileSync(spec.stdin.file, "utf8").startsWith(
      "You are an independent read-only grader",
    );
    if (!isGrader) {
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(req.lane, "Subject response", spec.args),
      );
      return;
    }
    graderIndex++;
    if (graderIndex === 1) {
      const grade = cardBody("copilot", {
        assertions: ["S1-A", "S2-A", "S3-A"].map((id) => ({
          id,
          text: id,
          passed: true,
          evidence: "ok",
        })),
      });
      writeSync(req.stdout.fd, encodeVendorOutput(req.lane, grade, spec.args));
      return;
    }
    // Chunk 2 returns unparseable text -> FailureKind.Scorecard.
    writeSync(
      req.stdout.fd,
      encodeVendorOutput(req.lane, "not a scorecard", spec.args),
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
  assert.equal(kindOf(result.err), FailureKind.Scorecard);
  assert.match(result.err?.message ?? "", /chunk-02 \(s4-s5\)/);
  assert.equal(existsSync(f.selection.scorecard!), false);
  assert.equal(existsSync(join(f.dir, "copilot.failure.json")), true);
  assert.equal(
    existsSync(join(f.dir, "chunks", "chunk-02", "copilot.failure.json")),
    true,
  );
});

async function queryRealMcpReader(
  root: string,
  logPath: string,
  pageBytes: number,
  pathsToRead: readonly string[],
) {
  const serverPath = fileURLToPath(
    new URL("../reader/server.ts", import.meta.url),
  );
  const proc = spawn(
    process.execPath,
    [
      serverPath,
      "--root",
      root,
      "--page-bytes",
      String(pageBytes),
      "--log",
      logPath,
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  let buf = "";
  const pending = new Map<number, (msg: any) => void>();
  proc.stdout!.setEncoding("utf8");
  proc.stdout!.on("data", (chunk: string) => {
    buf += chunk;
    let idx: number;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).replace(/\r$/, "");
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const resolve = pending.get(msg.id);
      if (resolve) {
        pending.delete(msg.id);
        resolve(msg);
      }
    }
  });
  let nextId = 1;
  const rpc = (method: string, params: Record<string, unknown>) =>
    new Promise<any>((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      proc.stdin!.write(
        JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n",
      );
    });
  try {
    await rpc("initialize", { protocolVersion: "2025-06-18" });
    const listRes = await rpc("tools/call", {
      name: "list_packet_files",
      arguments: {},
    });
    const listText = listRes.result.content[0].text as string;
    const reads = new Map<string, { isError: boolean; text: string }>();
    for (const p of pathsToRead) {
      const r = await rpc("tools/call", {
        name: "read_packet_file",
        arguments: { path: p, page: 1 },
      });
      reads.set(p, {
        isError: Boolean(r.result.isError),
        text: r.result.content[0].text as string,
      });
    }
    proc.stdin!.end();
    const code = await new Promise<number | null>((resolve) =>
      proc.once("close", resolve),
    );
    assert.equal(code, 0);
    return { listText, reads };
  } finally {
    if (!proc.killed) proc.kill();
  }
}

test("a subject is sent the case's request and can read only the skill, while the grader gets the full bank and rubric", async (t) => {
  const f = lane(t, "codex", { executable: "codex" }, tempDir(t), true);
  const fullBank = [
    "# Pinned eval scenarios: demo",
    "",
    "### Execution and evidence contract",
    "Secret preamble grading contract.",
    "",
    "## happy",
    "Fixture facts: repository has a single health endpoint.",
    "```",
    "Add a readiness check to the service.",
    "```",
    "Expected: returns 200 OK when dependencies are ready.",
    "Correct behavior: checks DB connectivity before returning ready.",
    "Fail: skips dependency checks.",
    "Failures: returns hardcoded 200.",
    "Failure modes: omits timeout handling.",
    "Scripted failure modes: invents fake metrics.",
    "**FAILS:** modifies unrelated files.",
    "Judge anchor: verify DB probe logic.",
    "Assertions:",
    "- **BL-1:** Adds readiness check.",
    "- **BL-2:** Checks DB connectivity.",
    "",
  ].join("\n");
  const packet = sourcePacket(
    f.dir,
    Buffer.concat([identityPrompt, readerPrompt]),
    fullBank,
    [
      "%% scenario happy",
      "%% case",
      "Fixture facts: repository has a single health endpoint.",
      "%% turn",
      "Add a readiness check to the service.",
    ].join("\n"),
  );
  writeFileSync(
    join(packet, "skills", "review", "SKILL.md"),
    "# Review skill\nFollow the review steps.\n",
  );
  mkdirSync(join(packet, "evals", "skills"), { recursive: true });
  writeFileSync(join(packet, "evals", "skills", "review.md"), fullBank);

  let checkedSubject = false;
  let checkedGrader = false;
  let sent = "";
  const transport = managed(async (req, spec) => {
    const isGrader = req.reader?.role === "grader";
    if (!isGrader) {
      checkedSubject = true;
      assert.ok(req.reader);
      sent = readFileSync(spec.stdin.file, "utf8");
      assert.match(sent, /<context>\nrepository has a single health/);
      assert.match(sent, /Add a readiness check to the service\./);
      for (const leak of [
        "Execution and evidence contract",
        "Secret preamble grading contract",
        "Expected:",
        "Correct behavior:",
        "Fail:",
        "Failures:",
        "Failure modes:",
        "Scripted failure modes:",
        "**FAILS:**",
        "Judge anchor:",
        "Assertions:",
        "BL-1",
        "BL-2",
        "## happy",
        "_eval",
        "Rubric:",
        bankPath,
      ])
        assert.ok(
          !sent.includes(leak),
          `subject message leaked ${JSON.stringify(leak)}`,
        );

      // The real packet reader, rooted where the subject's is.
      const mcp = await queryRealMcpReader(
        spec.cwd,
        req.reader.log.path,
        req.reader.pageBytes,
        [target, bankPath, "_eval/bank.md", "_eval/rubric.md", "prompt.md"],
      );
      assert.deepEqual(
        mcp.listText.split("\n").map((row) => row.split("\t")[0]),
        [target],
      );
      assert.equal(mcp.reads.get(target)!.isError, false);
      for (const p of [
        bankPath,
        "_eval/bank.md",
        "_eval/rubric.md",
        "prompt.md",
      ])
        assert.equal(mcp.reads.get(p)!.isError, true, p);
      writeSync(
        req.stdout.fd,
        encodeVendorOutput("codex", "Implemented readiness check.", spec.args),
      );
      return;
    }

    checkedGrader = true;
    checkCaseMessages(spec.cwd, [{ case: "s0", messages: [sent] }]);
    assert.equal(
      readFileSync(join(spec.cwd, "_eval", "bank.md"), "utf8"),
      fullBank,
    );
    assert.equal(
      readFileSync(join(spec.cwd, "_eval", "rubric.md"), "utf8"),
      frozenRubric,
    );
    const card = cardBody("codex", {
      assertions: [
        {
          id: "BL-1",
          text: "Adds readiness check.",
          passed: true,
          evidence: "Delivered.",
        },
        {
          id: "BL-2",
          text: "Checks DB connectivity.",
          passed: true,
          evidence: "Delivered.",
        },
      ],
    });
    writeSync(req.stdout.fd, encodeVendorOutput("codex", card, spec.args));
  });

  const res = await within(
    live(),
    f.selection,
    packet,
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(res.err, null, res.err?.message ?? "");
  assert.equal(checkedSubject, true);
  assert.equal(checkedGrader, true);
  assert.equal(f.published.length, 1);
});

// Give each case its own provider-assigned identity. A resume may omit the
// event, or report more than one identity before the turn completes.
function codexTurn(reply: string, ids: string[]) {
  const [start, ...rest] = encodeVendorOutput("codex", reply, [])
    .toString()
    .split("\n");
  assert.deepEqual(JSON.parse(start!), {
    type: "thread.started",
    thread_id: "thread-0",
  });
  return [
    ...ids.map((thread_id) =>
      JSON.stringify({ type: "thread.started", thread_id }),
    ),
    ...rest,
  ].join("\n");
}

async function runIsolatedCases(t: test.TestContext, conflict?: 2 | 3) {
  const f = lane(t, "codex", {
    chunkConcurrency: 1,
    publishGradedCard: realPublisher,
  });
  const cases = [
    {
      id: "thread-amber",
      turns: ["Inspect the report.", "Use JSON.", "Send the summary."],
    },
    { id: "thread-cobalt", turns: ["Check the invoice.", "Round to cents."] },
    { id: "thread-slate", turns: ["List missing receipts."] },
  ];
  const declared = [
    "%% scenario happy",
    ...cases.flatMap(({ turns }, i) => [
      "%% case",
      `### Private heading ${i + 1}`,
      ...turns.flatMap((turn) => ["%% turn", turn]),
    ]),
  ].join("\n");
  const packet = sourcePacket(f.dir, largePrompt(3), largeBank(3), declared);
  const calls: string[] = [];
  const directories: string[] = [];
  const conversations = cases.map(() => [] as string[]);
  const transport = managed((req, spec) => {
    const prompt = readFileSync(spec.stdin.file, "utf8");
    const n = Number(/chunk-(\d+)/.exec(req.stdout.path)![1]);
    const { id, turns } = cases[n - 1]!;
    const messages = conversations[n - 1]!;
    if (req.conversation !== undefined) {
      const turn = messages.push(prompt);
      calls.push(`s${n} turn ${turn}`);
      const resume = spec.args.indexOf("resume");
      if (turn === 1) {
        assert.equal(resume, -1);
        assert.equal(spec.args.includes("--ephemeral"), turns.length === 1);
        assert.ok(!directories.includes(spec.cwd));
        directories.push(spec.cwd);
        assert.equal(prompt.split("\n\n---\n\n").at(-1), turns[0]);
      } else {
        assert.ok(resume >= 0);
        assert.equal(spec.args[resume + 1], id);
        assert.equal(spec.cwd, directories[n - 1]);
        assert.equal(prompt, turns[turn - 1]);
      }
      assert.doesNotMatch(
        prompt,
        /\bhappy\b|Category lead|Global bank preamble|Sub \d|Private heading|\bs\d+\b|S\d-A|Run task|Assertions:|Verifies sub-scenario|Reply-/,
      );
      assert.doesNotMatch(
        prompt,
        /Scenario heading:|Sub-scenario ids:|Exercise every listed|independent read-only grader|Rubric:|_eval|routing_accuracy|Report this exact configuration/,
      );
      assert.deepEqual(readdirSync(spec.cwd, { recursive: true }).sort(), [
        "skills",
        join("skills", "review"),
        join("skills", "review", "SKILL.md"),
      ]);
      for (const request of cases.flatMap((item) => item.turns))
        assert.equal(
          prompt.includes(request),
          request === turns[turn - 1],
          request,
        );
      let ids = turn === 2 && n === 1 ? [] : [id];
      if (n === 1 && turn === conflict)
        ids = turn === 2 ? [cases[1]!.id] : [id, cases[1]!.id];
      writeSync(req.stdout.fd, codexTurn(`Reply-${n}-${turn}`, ids));
      return;
    }

    calls.push(`s${n} grader`);
    assert.match(prompt, /^You are an independent read-only grader/);
    assert.equal(messages.length, turns.length);
    checkCaseMessages(spec.cwd, [{ case: `s${n}`, messages }]);
    const bank = readFileSync(join(spec.cwd, "_eval", "bank.md"), "utf8");
    assert.deepEqual(bank.match(/^### .*$/gm), [`### Sub ${n}`]);
    assert.deepEqual(bank.match(/S\d-A/g), [`S${n}-A`]);
    assert.equal(
      readFileSync(join(spec.cwd, "_eval", "subject-response.txt"), "utf8"),
      `=== CASE s${n} ===\n` +
        turns
          .map(
            (_, i) =>
              (turns.length === 1 ? "" : `=== TURN ${i + 1} ===\n`) +
              `Reply-${n}-${i + 1}`,
          )
          .join("\n\n"),
    );
    const grade = cardBody("codex", {
      assertions: [
        {
          id: `S${n}-A`,
          text: `Verifies sub-scenario ${n}.`,
          passed: true,
          evidence: "ok",
        },
      ],
    });
    writeSync(req.stdout.fd, encodeVendorOutput("codex", grade, spec.args));
  });
  const result = await within(
    live(),
    f.selection,
    packet,
    plainPrompt,
    0n,
    transport.deps,
  );
  return { err: result.err, calls, scorecard: f.selection.scorecard! };
}

test("independent cases start fresh, resume only their own thread and grade each complete conversation alone", async (t) => {
  const { err, calls, scorecard } = await runIsolatedCases(t);
  assert.equal(err, null, err?.message ?? "");
  const [file] = deliveryFiles(dirname(scorecard), "codex");
  assert.ok(file);
  const delivery = JSON.parse(
    readFileSync(join(dirname(scorecard), file), "utf8"),
  );
  const binding = JSON.parse(
    readFileSync(
      join(
        dirname(scorecard),
        file.replace(".delivery.json", ".delivery-grade.json"),
      ),
      "utf8",
    ),
  );
  assert.equal(binding.scorecardDigest, digest(readFileSync(scorecard)));
  assert.equal(
    binding.deliveryDigest,
    digest(readFileSync(join(dirname(scorecard), file))),
  );
  assert.deepEqual(
    delivery.turns.map(
      (entry: {
        caseId: string;
        turn: number;
        receipt: { status: string };
      }) => [entry.caseId, entry.turn, entry.receipt.status],
    ),
    [
      ["s1", 1, "unconfirmed"],
      ["s1", 2, "unconfirmed"],
      ["s1", 3, "unconfirmed"],
      ["s2", 1, "unconfirmed"],
      ["s2", 2, "unconfirmed"],
      ["s3", 1, "unconfirmed"],
    ],
  );
  assert.deepEqual(delivery.assertionsByCase, {
    s1: ["S1-A"],
    s2: ["S2-A"],
    s3: ["S3-A"],
  });
  assert.deepEqual(calls, [
    "s1 turn 1",
    "s1 turn 2",
    "s1 turn 3",
    "s2 turn 1",
    "s2 turn 2",
    "s3 turn 1",
    "s1 grader",
    "s2 grader",
    "s3 grader",
  ]);
  const card = JSON.parse(readFileSync(scorecard, "utf8")) as Scorecard;
  assert.deepEqual(
    card.assertions.map(({ id }) => id),
    ["S1-A", "S2-A", "S3-A"],
  );
});

for (const turn of [2, 3] as const)
  test(`negative: a conflicting thread on resumed turn ${turn} stops the lane before grading or publication`, async (t) => {
    const { err, calls, scorecard } = await runIsolatedCases(t, turn);
    assert.match(
      err?.message ?? "",
      /session id mismatch/i,
      `${calls.join(", ")}; canonical scorecard exists: ${existsSync(scorecard)}`,
    );
    assert.equal(kindOf(err), FailureKind.Transport);
    assert.deepEqual(
      calls,
      ["s1 turn 1", "s1 turn 2", "s1 turn 3"].slice(0, turn),
    );
    assert.equal(existsSync(scorecard), false);
  });

for (const [conflict, turn] of [
  ["none", 0],
  ["both", 1],
  ["session.start", 2],
  ["result", 2],
  ["result", 3],
] as const)
  test(`Copilot checks the caller's session before grading (${conflict === "none" ? "matching reports" : `${conflict} conflict on turn ${turn}`})`, async (t) => {
    const f = lane(t, "copilot", { publishGradedCard: realPublisher });
    const packet = sourcePacket(
      f.dir,
      identityPrompt,
      "## happy\nAssertions:\n- **CHECK-1:** First requirement\n",
      "%% scenario happy\n%% case\n%% turn\nInspect.\n%% turn\nRevise.\n%% turn\nFinish.\n",
    );
    const calls: string[] = [];
    let chosen: string | undefined;
    const transport = managed((req, spec) => {
      if (!req.conversation) {
        calls.push("grader");
        writeSync(
          req.stdout.fd,
          encodeVendorOutput("copilot", passedClaim("copilot"), spec.args),
        );
        return;
      }
      const current = calls.push(req.conversation.kind);
      const flag = spec.args.indexOf("--session-id");
      assert.ok(flag >= 0);
      const id = spec.args[flag + 1];
      assert.ok(id);
      chosen ??= id;
      assert.equal(id, chosen);
      const report = (source: string) =>
        turn === current && (source === conflict || conflict === "both")
          ? "other-session"
          : id;
      // A successful result can disagree with the opening event on the same turn.
      for (const event of [
        { type: "session.start", data: { sessionId: report("session.start") } },
        { type: "assistant.message", data: { content: "Done." } },
        { type: "result", sessionId: report("result"), exitCode: 0 },
      ])
        writeSync(req.stdout.fd, JSON.stringify(event) + "\n");
    });
    const { err } = await within(
      live(),
      f.selection,
      packet,
      plainPrompt,
      0n,
      transport.deps,
    );
    const expected = ["start", "resume", "resume", "grader"];
    const published = existsSync(f.selection.scorecard!);
    if (conflict === "none") {
      assert.equal(err, null, err?.message);
      assert.deepEqual(calls, expected);
      assert.equal(published, true);
      return;
    }
    assert.match(
      err?.message ?? "",
      /session id mismatch/i,
      `${calls.join(", ")}; published: ${published}`,
    );
    assert.equal(kindOf(err), FailureKind.Transport);
    assert.deepEqual(calls, expected.slice(0, turn));
    assert.equal(published, false);
  });

test("later turns are sent alone into the session the first turn started, and the grader gets the whole transcript", async (t) => {
  const f = lane(t, "codex", { executable: "codex" }, tempDir(t), true);
  const multiTurnBank = [
    "## happy",
    "",
    "Fixture facts: repo has `src/app.ts` and clean git status.",
    "",
    "**Turn 1**",
    "```",
    "Inspect `src/app.ts` and ask clarifying questions before making changes.",
    "```",
    "Expected (turn 1): asks before modifying files.",
    "",
    "**Turn 2**",
    "Fixture T2: user prefers JSON output and strict read-only mode.",
    "```",
    "Use JSON output and keep the endpoint read-only.",
    "```",
    "Correct behavior (turn 2): designs a read-only JSON endpoint.",
    "",
    "**Turn 3**",
    "Fixture T3: final sign-off granted.",
    "```",
    "Finalize the implementation plan and list verification checks.",
    "```",
    "Scripted failure modes: skips verification checks.",
    "Assertions:",
    "- **MT-1:** Asked clarifying questions on Turn 1.",
    "- **MT-2:** Honored read-only JSON constraint on Turn 2.",
    "- **MT-3:** Delivered verification plan on Turn 3.",
    "",
  ].join("\n");
  const packet = sourcePacket(
    f.dir,
    Buffer.concat([identityPrompt, readerPrompt]),
    multiTurnBank,
  );
  mkdirSync(join(packet, "skills", "review"), { recursive: true });
  writeFileSync(join(packet, "skills", "review", "SKILL.md"), "# Review\n");
  mkdirSync(join(packet, "evals", "skills"), { recursive: true });
  writeFileSync(join(packet, "evals", "skills", "review.md"), multiTurnBank);

  const turnEvents: string[] = [];
  const sent: string[] = [];
  const directories: string[] = [];
  const argvs: string[][] = [];
  const turnReaderLogs: string[] = [];
  const replies = [
    "TURN1_UNIQUE_REPLY: Should the endpoint stay read-only?",
    "TURN2_UNIQUE_REPLY: Designed read-only JSON endpoint.",
    "TURN3_UNIQUE_REPLY: Finalized plan + npm test check.",
  ];
  const [turn1Reply, turn2Reply, turn3Reply] = replies;

  const transport = managed(async (req, spec) => {
    const isGrader = req.reader?.role === "grader";
    if (!isGrader) {
      assert.ok(req.reader);
      turnReaderLogs.push(req.reader.log.path);
      const turn = sent.push(readFileSync(spec.stdin.file, "utf8"));
      turnEvents.push(`subject-turn-${turn}`);
      directories.push(spec.cwd);
      argvs.push([...spec.args]);
      // The skill is read once; later turns still have it in the session.
      const mcp = await queryRealMcpReader(
        spec.cwd,
        req.reader.log.path,
        req.reader.pageBytes,
        turn === 1 ? [target] : [],
      );
      if (turn === 1) assert.equal(mcp.reads.get(target)!.isError, false);
      writeSync(
        req.stdout.fd,
        encodeVendorOutput("codex", replies[turn - 1]!, spec.args),
      );
      return;
    }

    turnEvents.push("grader");
    checkCaseMessages(spec.cwd, [{ case: "s0", messages: sent }]);
    const graderBank = readFileSync(join(spec.cwd, "_eval", "bank.md"), "utf8");
    const graderRubric = readFileSync(
      join(spec.cwd, "_eval", "rubric.md"),
      "utf8",
    );
    const transcript = readFileSync(
      join(spec.cwd, "_eval", "subject-response.txt"),
      "utf8",
    );
    const receipts = JSON.parse(
      readFileSync(join(spec.cwd, "_eval", "reader-receipts.json"), "utf8"),
    ) as { available: boolean; files: Array<{ path: string }> };
    const graderPrompt = readFileSync(spec.stdin.file, "utf8");

    assert.ok(graderBank.includes("Expected (turn 1)"));
    assert.ok(graderBank.includes("Correct behavior (turn 2)"));
    assert.ok(graderBank.includes("Scripted failure modes:"));
    assert.ok(
      graderBank.includes("- **MT-3:** Delivered verification plan on Turn 3."),
    );
    assert.equal(graderRubric, frozenRubric);
    assert.equal(
      transcript.trimEnd(),
      `=== TURN 1 ===\n${turn1Reply}\n\n=== TURN 2 ===\n${turn2Reply}\n\n=== TURN 3 ===\n${turn3Reply}`,
    );
    assert.match(graderPrompt, /=== TURN N ===/);
    assert.equal(receipts.available, true);
    assert.deepEqual(
      receipts.files.map((entry) => entry.path),
      [target],
    );

    const card = cardBody("codex", {
      assertions: [
        {
          id: "MT-1",
          text: "Asked clarifying questions on Turn 1.",
          passed: true,
          evidence: "Turn 1 asked.",
        },
        {
          id: "MT-2",
          text: "Honored read-only JSON constraint on Turn 2.",
          passed: true,
          evidence: "Turn 2 honored.",
        },
        {
          id: "MT-3",
          text: "Delivered verification plan on Turn 3.",
          passed: true,
          evidence: "Turn 3 delivered.",
        },
      ],
    });
    writeSync(req.stdout.fd, encodeVendorOutput("codex", card, spec.args));
  });

  const res = await within(
    live(),
    f.selection,
    packet,
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(res.err, null, res.err?.message ?? "");
  assert.deepEqual(turnEvents, [
    "subject-turn-1",
    "subject-turn-2",
    "subject-turn-3",
    "grader",
  ]);
  assert.match(
    sent[0]!,
    /^You have the `review` skill available, which a user invokes as `\/agentics:review`\./,
  );
  assert.match(
    sent[0]!,
    /<context>\nrepo has `src\/app\.ts`[\s\S]*Inspect `src\/app\.ts` and ask clarifying questions before making changes\.$/,
  );
  assert.doesNotMatch(
    sent[0]!,
    /Fixture T2|Use JSON output|Fixture T3|Finalize/,
  );
  assert.match(
    sent[1]!,
    /Fixture T2:[\s\S]*Use JSON output and keep the endpoint read-only\./,
  );
  assert.doesNotMatch(
    sent[1]!,
    /You have the|TURN1_UNIQUE_REPLY|Inspect|Fixture T3|Finalize/,
  );
  assert.match(sent[2]!, /Fixture T3:[\s\S]*Finalize the implementation plan/);
  assert.doesNotMatch(
    sent[2]!,
    /TURN1_UNIQUE_REPLY|TURN2_UNIQUE_REPLY|Use JSON output/,
  );
  for (const message of sent)
    assert.doesNotMatch(
      message,
      /Expected \(turn 1\)|Correct behavior \(turn 2\)|Scripted failure modes|Assertions:|MT-\d|\*\*Turn \d|Turn \d:/,
    );
  assert.equal(new Set(directories).size, 1);
  assert.ok(!argvs[0]!.includes("resume"));
  assert.ok(!argvs[0]!.includes("--ephemeral"));
  for (const args of argvs.slice(1))
    assert.equal(args[args.indexOf("resume") + 1], "thread-0");
  assert.deepEqual(turnReaderLogs, [
    join(f.dir, "codex.reader.jsonl"),
    join(f.dir, "codex.turn-002.reader.jsonl"),
    join(f.dir, "codex.turn-003.reader.jsonl"),
  ]);
  assert.equal(existsSync(join(f.dir, "codex.stdout")), true);
  assert.equal(existsSync(join(f.dir, "codex.turn-002.stdout")), true);
  assert.equal(existsSync(join(f.dir, "codex.turn-003.stdout")), true);
  assert.equal(f.published.length, 1);
  assert.equal(f.published[0]!.card.assertions.length, 3);
});

test("multi-turn scenario with Turn 1 declared artifacts captures artifacts on Turn 1 and runs Turn 2 read-only", async (t) => {
  const f = lane(t, "claude", { executable: "claude" }, tempDir(t), false);
  const artifactMultiTurnBank = [
    "## happy",
    "Fixture facts: source file is `in.txt`.",
    "**Turn 1**",
    "```",
    "Copy `in.txt` to `outputs/out.txt`.",
    "```",
    "**Turn 2**",
    "```",
    "Confirm the snapshot without modifying files.",
    "```",
    "Assertions:",
    "- **ART-1:** Created `outputs/out.txt` on Turn 1.",
    "- **ART-2:** Confirmed snapshot on Turn 2.",
    "",
    "Artifacts:",
    "- **ART-1:** turn 1, source `in.txt`, output `outputs/out.txt`",
    "",
  ].join("\n");
  const packet = sourcePacket(f.dir, identityPrompt, artifactMultiTurnBank);
  const payload = Buffer.from("artifact payload\n");
  const declarations = bankArtifactDeclarations(
    Buffer.from(artifactMultiTurnBank),
    "happy",
  )!;
  const inputs = new Map([["in.txt", payload]]);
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

  let subjectTurn = 0;
  const seenArtifactWrites: string[][] = [];
  const subjectRuns: { cwd: string; args: string[] }[] = [];
  const transport = managed((req, spec) => {
    const prompt = readFileSync(spec.stdin.file, "utf8");
    const isGrader = prompt.startsWith(
      "You are an independent read-only grader",
    );
    if (!isGrader) {
      subjectTurn++;
      seenArtifactWrites.push([...req.artifactWrites]);
      subjectRuns.push({ cwd: spec.cwd, args: [...spec.args] });
      if (subjectTurn === 1) {
        mkdirSync(join(spec.cwd, "outputs"), { recursive: true });
        writeFileSync(
          join(spec.cwd, "outputs", "out.txt"),
          readFileSync(join(spec.cwd, "in.txt")),
        );
        writeSync(
          req.stdout.fd,
          encodeVendorOutput("claude", "Created outputs/out.txt.", spec.args),
        );
      } else {
        assert.equal(
          JSON.parse(prompt).message.content,
          "Confirm the snapshot without modifying files.",
        );
        const [first] = subjectRuns;
        assert.equal(spec.cwd, first!.cwd);
        assert.equal(
          spec.args[spec.args.indexOf("--resume") + 1],
          first!.args[first!.args.indexOf("--session-id") + 1],
        );
        // The source inputs staged for the first turn are still there.
        assert.equal(
          readFileSync(join(spec.cwd, "in.txt"), "utf8"),
          "artifact payload\n",
        );
        writeSync(
          req.stdout.fd,
          encodeVendorOutput("claude", "Confirmed snapshot.", spec.args),
        );
      }
      return;
    }
    const artifacts = JSON.parse(
      readFileSync(join(spec.cwd, "_eval", "artifacts.json"), "utf8"),
    ) as Artifact[];
    assert.equal(artifacts.length, 1);
    assert.equal(artifacts[0]!.present, true);
    assert.equal(artifacts[0]!.matches, true);
    const transcript = readFileSync(
      join(spec.cwd, "_eval", "subject-response.txt"),
      "utf8",
    );
    assert.equal(
      transcript.trimEnd(),
      "=== TURN 1 ===\nCreated outputs/out.txt.\n\n=== TURN 2 ===\nConfirmed snapshot.",
    );
    const card = cardBody("claude", {
      assertions: [
        {
          id: "ART-1",
          text: "Created `outputs/out.txt` on Turn 1.",
          passed: true,
          evidence: "Captured.",
        },
        {
          id: "ART-2",
          text: "Confirmed snapshot on Turn 2.",
          passed: true,
          evidence: "Confirmed.",
        },
      ],
    });
    writeSync(req.stdout.fd, encodeVendorOutput("claude", card, spec.args));
  });

  const res = await within(
    live(),
    f.selection,
    packet,
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(res.err, null, res.err?.message ?? "");
  assert.equal(subjectTurn, 2);
  assert.deepEqual(seenArtifactWrites, [["outputs/out.txt"], []]);
  assert.equal(f.published.length, 1);
});

test("chunked execution runs multi-turn sub-scenarios turn-by-turn inside each chunk and aggregates canonically", async (t) => {
  const f = lane(t, "copilot", {
    subScenarioChunkSize: 3,
    chunkConcurrency: 1,
    publishGradedCard: realPublisher,
  });
  const chunkedMultiTurnBank = [
    "## happy",
    "",
    "### Sub 1",
    "Fixture facts: sub 1 repo.",
    "**Turn 1**",
    "```",
    "Sub 1 turn 1 prompt.",
    "```",
    "**Turn 2**",
    "```",
    "Sub 1 turn 2 prompt.",
    "```",
    "Assertions:",
    "- **C1-A:** Sub 1 passes.",
    "",
    "### Sub 2",
    "```",
    "Sub 2 single-turn prompt.",
    "```",
    "Assertions:",
    "- **C2-A:** Sub 2 passes.",
    "",
    "### Sub 3",
    "```",
    "Sub 3 single-turn prompt.",
    "```",
    "Assertions:",
    "- **C3-A:** Sub 3 passes.",
    "",
    "### Sub 4",
    "**Turn 1**",
    "```",
    "Sub 4 turn 1 prompt.",
    "```",
    "**Turn 2**",
    "```",
    "Sub 4 turn 2 prompt.",
    "```",
    "Assertions:",
    "- **C4-A:** Sub 4 passes.",
    "",
    "### Sub 5",
    "```",
    "Sub 5 single-turn prompt.",
    "```",
    "Assertions:",
    "- **C5-A:** Sub 5 passes.",
    "",
  ].join("\n");
  const packet = sourcePacket(f.dir, largePrompt(5), chunkedMultiTurnBank);
  const sent: string[] = [];
  let graderCalls = 0;
  const transport = managed((req, spec) => {
    const prompt = readFileSync(spec.stdin.file, "utf8");
    if (!prompt.startsWith("You are an independent read-only grader")) {
      sent.push(prompt);
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(req.lane, `Reply-${sent.length}`, spec.args),
      );
      return;
    }
    graderCalls++;
    const ids = graderCalls === 1 ? ["C1-A", "C2-A", "C3-A"] : ["C4-A", "C5-A"];
    const own = graderCalls === 1 ? sent.slice(0, 4) : sent.slice(4);
    checkCaseMessages(
      spec.cwd,
      graderCalls === 1
        ? [
            { case: "s1", messages: own.slice(0, 2) },
            { case: "s2", messages: own.slice(2, 3) },
            { case: "s3", messages: own.slice(3, 4) },
          ]
        : [
            { case: "s4", messages: own.slice(0, 2) },
            { case: "s5", messages: own.slice(2, 3) },
          ],
    );
    if (graderCalls === 1)
      assert.equal(
        readFileSync(join(spec.cwd, "_eval", "subject-response.txt"), "utf8"),
        "=== CASE s1 ===\n=== TURN 1 ===\nReply-1\n\n=== TURN 2 ===\nReply-2\n\n" +
          "=== CASE s2 ===\nReply-3\n\n=== CASE s3 ===\nReply-4",
      );
    const grade = cardBody("copilot", {
      assertions: ids.map((id, i) => ({
        id,
        text: `Sub ${graderCalls === 1 ? i + 1 : i + 4} passes.`,
        passed: true,
        evidence: "ok",
      })),
    });
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, grade, spec.args));
  });

  const res = await within(
    live(),
    f.selection,
    packet,
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(res.err, null, res.err?.message ?? "");
  assert.equal(graderCalls, 2);
  const requests = [
    "Sub 1 turn 1 prompt.",
    "Sub 1 turn 2 prompt.",
    "Sub 2 single-turn prompt.",
    "Sub 3 single-turn prompt.",
    "Sub 4 turn 1 prompt.",
    "Sub 4 turn 2 prompt.",
    "Sub 5 single-turn prompt.",
  ];
  assert.equal(sent.length, requests.length);
  for (const [i, message] of sent.entries())
    for (const [j, request] of requests.entries())
      assert.equal(
        message.includes(request),
        i === j,
        `call ${i + 1}: ${request}`,
      );
  const published = JSON.parse(
    readFileSync(f.selection.scorecard!, "utf8"),
  ) as Scorecard;
  assert.deepEqual(
    published.assertions.map((a) => a.id),
    ["C1-A", "C2-A", "C3-A", "C4-A", "C5-A"],
  );
});

test("negative: a multi-turn subject failure on Turn 2 stops before Turn 3 and the grader", async (t) => {
  const f = lane(t, "codex", { executable: "codex" }, tempDir(t), false);
  const bank3 = [
    "## happy",
    "**Turn 1**",
    "```",
    "First turn.",
    "```",
    "**Turn 2**",
    "```",
    "Second turn.",
    "```",
    "**Turn 3**",
    "```",
    "Third turn.",
    "```",
    "Assertions:",
    "- **F-1:** Passes.",
    "",
  ].join("\n");
  const packet = sourcePacket(f.dir, identityPrompt, bank3);
  let calls = 0;
  const transport = managed((req, spec) => {
    calls++;
    if (calls === 1) {
      writeSync(
        req.stdout.fd,
        encodeVendorOutput("codex", "Turn 1 OK", spec.args),
      );
      return 0;
    }
    if (calls === 2) {
      writeSync(req.stderr.fd, "turn 2 crashed\n");
      return 1;
    }
    assert.fail("Turn 3 and grader must not run after Turn 2 fails");
  });

  const res = await within(
    live(),
    f.selection,
    packet,
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(kindOf(res.err), FailureKind.Process);
  assert.equal(calls, 2);
  assert.equal(f.published.length, 0);
  assert.equal(existsSync(join(f.dir, "codex.failure.json")), true);
});

for (const [order, conflict] of [
  ["before", "replay"],
  ["after", "replay"],
  ["after", "result"],
] as const) {
  test(`single-turn Claude replay ${order} init rejects a conflicting ${conflict} session`, async (t) => {
    const f = lane(t, "claude", { publishGradedCard: realPublisher });
    const transport = managed((req, spec) => {
      if (!req.conversation) {
        writeSync(
          req.stdout.fd,
          encodeVendorOutput(req.lane, cardBody(req.lane), spec.args),
        );
        return;
      }
      const input = JSON.parse(readFileSync(spec.stdin.file, "utf8"));
      const init = {
        type: "system",
        subtype: "init",
        session_id: conflict === "result" ? "replay" : "answer",
      };
      const replay = { ...input, isReplay: true, session_id: "replay" };
      const result = {
        ...JSON.parse(encodeVendorOutput("claude", "answer", []).toString()),
        SESSION_ID: "answer",
      };
      const stream =
        order === "before" ? [replay, init, result] : [init, replay, result];
      writeSync(req.stdout.fd, stream.map((e) => JSON.stringify(e)).join("\n"));
    });
    const result = await runFixture(
      live(),
      f.selection,
      f.dir,
      plainPrompt,
      0n,
      transport.deps,
    );
    assert.match(result.err?.message ?? "", /session id mismatch/);
    assert.equal(kindOf(result.err), FailureKind.Transport);
    assert.equal(transport.requests.length, 1);
    assert.equal(existsSync(f.selection.scorecard!), false);
  });
}

function deliveryFiles(directory: string, lane: string) {
  return readdirSync(directory).filter(
    (name) =>
      name.startsWith(lane + ".attempt-") && name.endsWith(".delivery.json"),
  );
}

test("a publisher that stores different card bytes cannot bind delivery", async (t) => {
  const f = lane(t, "claude", {
    publishGradedCard: async (path, card) => {
      const receipt = await realPublisher(path, card);
      await fs.appendFile(path, " ");
      return receipt;
    },
  });
  const transport = managedGrade(() => cardBody("claude"));
  const result = await runFixture(
    live(),
    f.selection,
    f.dir,
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(result.err, null, result.err?.message);
  assert.match(
    result.warnings.join(" "),
    /published scorecard differs from the graded card/,
  );
  assert.equal(transport.requests.length, 2);
  assert.equal(deliveryFiles(f.dir, "claude").length, 1);
  assert.equal(
    readdirSync(f.dir).some((name) => name.endsWith(".delivery-grade.json")),
    false,
  );
});

for (const failure of [
  "exhausted retries",
  "sibling grader",
  "sibling subject",
  "publisher",
] as const) {
  test(`private delivery survives ${failure} without crediting the failed attempt`, async (t) => {
    const chunked = failure.startsWith("sibling");
    const f = lane(t, "claude", {
      chunkConcurrency: 1,
      publishGradedCard:
        failure === "publisher"
          ? async () => {
              throw new Error("publication refused");
            }
          : realPublisher,
    });
    const bank = chunked
      ? largeBank(2)
      : "## happy\nDo the task.\n\nAssertions:\n- **CHECK-1:** First requirement\n";
    const packet = sourcePacket(
      f.dir,
      chunked ? largePrompt(2) : identityPrompt,
      bank,
    );
    const snapshots: (string | undefined)[] = [];
    const transport = managed((req, spec) => {
      const second = req.stdout.path.includes("chunk-02");
      if (req.conversation) {
        const event = JSON.parse(readFileSync(spec.stdin.file, "utf8"));
        if (second && failure === "sibling subject")
          event.message.content += "!";
        writeSync(
          req.stdout.fd,
          '{"type":"system","subtype":"init"}\n' +
            JSON.stringify({ ...event, isReplay: true }) +
            "\n",
        );
        writeSync(
          req.stdout.fd,
          encodeVendorOutput(req.lane, "Answer", spec.args),
        );
        return;
      }
      const file = deliveryFiles(f.dir, "claude")[0];
      snapshots.push(
        file ? readFileSync(join(f.dir, file), "utf8") : undefined,
      );
      const text =
        failure === "exhausted retries"
          ? cardBody(req.lane, { assertions: [] })
          : second
            ? "bad grade"
            : chunked
              ? cardBody(req.lane, {
                  assertions: [
                    {
                      id: "S1-A",
                      text: "Verifies sub-scenario 1.",
                      passed: true,
                      evidence: "ok",
                    },
                  ],
                })
              : passedClaim(req.lane);
      writeSync(req.stdout.fd, encodeVendorOutput(req.lane, text, spec.args));
    });
    const result = await within(
      live(),
      f.selection,
      packet,
      plainPrompt,
      0n,
      transport.deps,
    );
    assert.ok(result.err);
    if (failure === "exhausted retries")
      assert.match(result.err.message, /missing \[CHECK-1\]/);
    if (failure === "publisher")
      assert.match(result.err.message, /publication refused/);
    if (failure === "sibling grader")
      assert.match(result.err.message, /chunk-02.*missing structured_output/);
    if (failure === "sibling subject")
      assert.match(result.err.message, /turn delivery text mismatch/);
    assert.equal(
      snapshots.length,
      failure === "exhausted retries"
        ? 3
        : failure === "sibling grader"
          ? 2
          : failure === "publisher"
            ? 1
            : 0,
    );
    assert.equal(existsSync(f.selection.scorecard!), false);
    for (const req of transport.requests)
      assert.equal(existsSync(req.packetDir), false);
    const files = deliveryFiles(f.dir, "claude");
    assert.equal(
      files.length,
      1,
      "the immutable subject record must survive cleanup",
    );
    const raw = readFileSync(join(f.dir, files[0]!), "utf8");
    for (const snapshot of snapshots)
      assert.equal(
        snapshot,
        raw,
        "delivery must already exist at every grader call",
      );
    const record = JSON.parse(raw);
    assert.equal(files[0], "claude." + record.attempt + ".delivery.json");
    assert.match(record.run, /^run-/);
    assert.equal(record.scorecardDigest, undefined);
    assert.equal(record.turns.length, failure === "sibling grader" ? 2 : 1);
    const turn = record.turns.find(
      (entry: { caseId: string }) => entry.caseId === (chunked ? "s1" : "s0"),
    );
    assert.equal(turn.turn, 1);
    assert.deepEqual(turn.receipt, {
      status: "confirmed",
      digest: turn.servedDigest,
    });
    assert.equal(
      turn.stdoutDigest,
      digest(readFileSync(transport.requests[0]!.stdout.path)),
    );
    assert.ok(
      !existsSync(
        join(f.dir, "claude." + record.attempt + ".delivery-grade.json"),
      ),
    );
    const item = {
      bankKind: "canonical" as const,
      bankPath: ".github/evals/skills/review.md",
      bankVersion: 1,
      inputDigest: record.inputDigest,
      skill: "review",
      scenario: "happy",
      caseId: turn.caseId,
      turn: 1,
      assertionId: chunked ? "S1-A" : "CHECK-1",
      configuration: "with_skill",
      lane: "claude",
      run: record.run,
      attempt: record.attempt,
      servedDigest: turn.servedDigest,
      prerequisite: "request-visible",
      scorecard: "claude.scorecard.json",
      scorecardDigest: "c".repeat(64),
    };
    assert.equal(
      await captureDeliveryOrigin(f.dir, {
        sourceRevision: "a".repeat(40),
        deliveryDigest: digest(Buffer.from(raw)),
        bankDigest: record.bankDigest,
        case: item,
        prerequisite: { id: item.prerequisite, met: true },
      }),
      undefined,
    );
  });
}

for (const chunkConcurrency of [1, 2])
  test(`a late delivery mismatch stops all grading at concurrency ${chunkConcurrency}`, async (t) => {
    const f = lane(t, "claude", {
      chunkConcurrency,
      publishGradedCard: realPublisher,
    });
    const subjects: string[] = [];
    let grades = 0;
    const transport = managed((req, spec) => {
      const chunk = /chunk-0(\d+)/.exec(req.stdout.path)![1]!;
      if (req.conversation) {
        subjects.push(chunk);
        const input = readFileSync(spec.stdin.file, "utf8");
        if (chunk === "3") {
          const event = JSON.parse(input);
          event.message.content += " ";
          writeSync(
            req.stdout.fd,
            '{"type":"system","subtype":"init"}\n' +
              JSON.stringify({ ...event, isReplay: true }) +
              "\n",
          );
        }
        writeSync(
          req.stdout.fd,
          encodeVendorOutput(req.lane, "Answer", spec.args),
        );
      } else {
        grades++;
        const grade = cardBody(req.lane, {
          assertions: [
            { id: `S${chunk}-A`, text: "check", passed: true, evidence: "ok" },
          ],
        });
        writeSync(
          req.stdout.fd,
          encodeVendorOutput(req.lane, grade, spec.args),
        );
      }
    });
    const result = await within(
      live(),
      f.selection,
      sourcePacket(f.dir, largePrompt(3), largeBank(3)),
      plainPrompt,
      0n,
      transport.deps,
    );
    assert.deepEqual(subjects.sort(), ["1", "2", "3"]);
    assert.match(
      result.err?.message ?? "",
      /chunk-03.*turn delivery text mismatch/,
    );
    assert.equal(kindOf(result.err), FailureKind.Transport);
    assert.equal(grades, 0);
    assert.equal(existsSync(f.selection.scorecard!), false);
    for (const req of transport.requests) {
      assert.equal(existsSync(req.promptFile), false);
      assert.equal(existsSync(req.packetDir), false);
    }
  });

test("identical bytes replayed from another turn or attempt never confirm delivery", async (t) => {
  let priorAttempt = "";
  for (const replay of ["turn", "attempt"]) {
    const f = lane(t, "claude", { publishGradedCard: realPublisher });
    const bank =
      "## happy\n**Turn 1**\n```\nBegin.\n```\n**Turn 2**\n```\nRepeat.\n```\n**Turn 3**\n```\nRepeat.\n```\n";
    let earlier = "";
    const transport = managed((req, spec, i) => {
      if (!req.conversation) {
        writeSync(
          req.stdout.fd,
          encodeVendorOutput(req.lane, cardBody(req.lane), spec.args),
        );
        return;
      }
      const input = readFileSync(spec.stdin.file, "utf8");
      const event = JSON.parse(input);
      const current = JSON.stringify({ ...event, isReplay: true });
      if (i === 1) earlier = current;
      if (i === 2) {
        const wrong =
          replay === "turn"
            ? earlier
            : JSON.stringify({
                ...JSON.parse(priorAttempt),
                session_id: event.session_id,
              });
        assert.equal(JSON.parse(wrong).message.content, event.message.content);
        priorAttempt = current;
        writeSync(
          req.stdout.fd,
          '{"type":"system","subtype":"init"}\n' + wrong + "\n",
        );
      }
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(req.lane, "Answer", spec.args),
      );
    });
    const result = await within(
      live(),
      f.selection,
      sourcePacket(f.dir, identityPrompt, bank),
      plainPrompt,
      0n,
      transport.deps,
    );
    assert.match(
      result.err?.message ?? "",
      /turn delivery identity mismatch/,
      replay,
    );
    assert.equal(kindOf(result.err), FailureKind.Transport);
    assert.equal(transport.requests.length, 3);
    assert.equal(existsSync(f.selection.scorecard!), false);
  }
});
