/** Exercise the live grading boundary through a retained report, without model calls. */
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  rmSync,
  readFileSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { encodeVendorOutput } from "../compare/shims/vendor-output.ts";
import { digest } from "../evidence/validate.ts";
import { pagesFor } from "../reader/paging.ts";
import { AssetKind } from "../results/kind.ts";
import { Criteria } from "../results/scorecard.ts";
import type { CriterionEvidence } from "../results/criterion-evidence.ts";
import { loadAggregateLeaf } from "../runs/aggregate.ts";
import { within } from "./run.ts";
import {
  asset,
  cardBody,
  identityPrompt,
  lane,
  largeBank,
  largePrompt,
  live,
  managed,
  plainPrompt,
  realPublisher,
  sourcePacket,
  tempDir,
} from "./run-harness.ts";

const answer = "Group A edits log.ts. Then group B edits log.ts.";
const rubric = {
  kind: "rubric",
  source: "_eval/rubric.md",
  quote: "Assess the task result.",
} as const;
const template = "Only tasks within the same group must edit disjoint files.";
const guidance = { kind: "guidance", source: asset, quote: template } as const;
const response = "_eval/subject-response.txt";
function declarations(
  quote = answer,
  id = "s0",
  turn = 1,
): Record<string, CriterionEvidence> {
  return Object.fromEntries(
    Criteria.map((name) => [
      name,
      {
        basis: "rubric",
        reason: `For ${name}, the response identifies the requested file and its status.`,
        observation: { case: id, turn, source: response, quote },
        rules: [rubric],
      } satisfies CriterionEvidence,
    ]),
  );
}

const bank =
  "## happy\nDo the task.\n\nAssertions:\n- **CHECK-1:** Identify a file.\n";
const assertions = [
  { id: "CHECK-1", text: "Identify a file.", passed: true, evidence: "log.ts" },
];
const high = Object.fromEntries(Criteria.map((name) => [name, 4]));

function reads(cwd: string, pageBytes: number, omitLast: boolean) {
  const events: unknown[] = [{ tool: "start", pageBytes }];
  for (const path of [asset, response, rubric.source]) {
    const bytes = readFileSync(join(cwd, path));
    const ranges = pagesFor(bytes, Buffer.byteLength(path), pageBytes);
    for (const [index, { start, end }] of ranges.entries()) {
      if (omitLast && path === rubric.source && index === ranges.length - 1)
        continue;
      events.push({
        tool: "read_packet_file",
        ok: true,
        path,
        page: index + 1,
        pages: ranges.length,
        bytes: end - start,
        sha256: digest(bytes),
      });
    }
  }
  return events.map((event) => JSON.stringify(event) + "\n").join("");
}

interface Example {
  replies?: string[];
  low?: boolean;
  configuration?: "old_skill" | "without_skill";
  reader?: "complete" | "partial" | "retry";
  chunks?: boolean;
  copilot?: boolean;
  slash?: boolean;
  invalidSibling?: boolean;
}

async function grade(
  t: test.TestContext,
  records?: Record<string, CriterionEvidence>,
  options: Example = {},
) {
  const root = tempDir(t);
  const dir = join(root, "happy");
  mkdirSync(dir);
  const configuration = options.configuration ?? "with_skill";
  const provider = options.slash
    ? "claude"
    : options.copilot
      ? "copilot"
      : "codex";
  const f = lane(
    t,
    provider,
    {
      configuration,
      retainDeliveryInputs: true,
      publishGradedCard: realPublisher,
      ...(options.reader && {
        graderProvider: "claude",
        graderModel: "judge",
        graderExecutable: "claude",
      }),
      ...(options.chunks && { subScenarioChunkSize: 1, chunkConcurrency: 1 }),
    },
    dir,
  );
  const replies = options.replies ?? [answer];
  const prompt = Buffer.from(
    identityPrompt +
      `Configuration: ${configuration}. Report this exact configuration.\n`,
  );
  const turns = replies.length > 1 && !options.chunks;
  const messages = options.slash
    ? "%% turn\nDraft a plan.\n%% turn\n/review log.ts\n"
    : turns
      ? "%% turn\nDraft a plan.\n%% turn\nCheck the ledger.\n"
      : "Do the task.\n";
  const packet = options.chunks
    ? sourcePacket(root, largePrompt(2), largeBank(2))
    : sourcePacket(
        root,
        prompt,
        bank +
          (options.invalidSibling
            ? "- **CHECK-2:** Read `missing.txt`.\n"
            : ""),
        "%% scenario happy\n%% case\n" +
          messages +
          (options.invalidSibling
            ? "%% unsupplied missing.txt\nThis case intentionally lacks its fixture.\n"
            : ""),
      );
  if (configuration === "without_skill") rmSync(join(packet, asset));
  else writeFileSync(join(packet, asset), template);
  if (options.reader)
    writeFileSync(
      join(packet, rubric.source),
      rubric.quote + "x".repeat(50000),
    );
  const scores = options.low ? { ...high, workflow_completeness: 2 } : high;
  const outputs: Buffer[] = [];
  const schemas: string[] = [];
  let gradingPrompt = "";
  let attempts = 0;
  const stream = managed((req, spec, index) => {
    if (index < replies.length) {
      if (options.slash) {
        const event = JSON.parse(readFileSync(spec.stdin.file, "utf8"));
        if (index === 1)
          assert.equal(event.message.content, "\n/review log.ts");
        writeSync(
          req.stdout.fd,
          '{"type":"system","subtype":"init"}\n' +
            JSON.stringify({ ...event, isReplay: true }) +
            "\n",
        );
      }
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(req.lane, replies[index]!, spec.args),
      );
      return;
    }
    attempts++;
    gradingPrompt = readFileSync(req.promptFile, "utf8");
    schemas.push(
      req.jsonSchema ??
        (req.outputSchemaPath
          ? readFileSync(req.outputSchemaPath, "utf8")
          : ""),
    );
    if (req.reader) {
      const partial =
        options.reader === "partial" ||
        (options.reader === "retry" && attempts === 2);
      writeFileSync(
        req.reader.log.path,
        reads(spec.cwd, req.reader.pageBytes, partial),
      );
      assert.equal(req.reader.role, "grader");
    }
    const retry = options.reader === "retry" && attempts === 1;
    const grades = options.chunks
      ? [
          {
            ...assertions[0]!,
            id: `S${attempts}-A`,
            text: `Verifies sub-scenario ${attempts}.`,
          },
        ]
      : [...assertions];
    if (options.invalidSibling)
      grades.push({
        ...assertions[0]!,
        id: "CHECK-2",
        text: "Read `missing.txt`.",
      });
    const text = cardBody(req.lane, {
      configuration,
      assertions: retry ? [] : grades,
      scores,
      evidence: "Completed the task.",
      criterion_evidence:
        options.chunks && attempts === 1
          ? declarations(replies[0], "s1")
          : records,
    });
    const raw = encodeVendorOutput(req.lane, text, spec.args);
    outputs.push(raw);
    writeSync(req.stdout.fd, raw);
  });
  const result = await within(
    live(),
    f.selection,
    packet,
    plainPrompt,
    0n,
    stream.deps,
  );
  assert.equal(result.err, null, result.err?.message);
  assert.equal(attempts, options.chunks || options.reader === "retry" ? 2 : 1);
  for (const [i, raw] of outputs.entries()) {
    const index = replies.length + i;
    assert.equal(existsSync(stream.specs[index]!.cwd), false);
    assert.deepEqual(readFileSync(stream.requests[index]!.stdout.path), raw);
  }
  const { leaf, error } = await loadAggregateLeaf(
    {
      kindForAsset: () => AssetKind.Skill,
      validAsset: (value) => value === asset,
      extractOutput: () => assert.fail("unexpected observation"),
    },
    root,
    ["happy"],
    [provider],
    asset,
    configuration,
    { [provider]: f.selection.model },
    null,
    ".",
    false,
    options.reader ? { [provider]: "judge" } : null,
  );
  assert.equal(error, null, error?.message);
  const summary = leaf.Lanes[0]!;
  assert.equal(
    summary.Assertions.Passed,
    options.chunks ? 2 : 1,
    JSON.stringify([
      summary.Diagnostics,
      summary.AssertionGaps,
      summary.InvalidAssertions,
      summary.Assertions,
    ]),
  );
  const card = leaf.Cards[provider]!.happy!;
  assert.deepEqual(card.scores, scores);
  return { summary, card, schemas, gradingPrompt };
}

test("a generic sentence cannot authorize six passing scores after publication", async (t) => {
  const { summary, card } = await grade(t);
  assert.equal(summary.Verdict, "error");
  assert.equal(summary.N, 0);
  assert.deepEqual(summary.Unscored, ["happy"]);
  assert.deepEqual(card.rubricCheck, {
    version: 1,
    unit: "scenario",
    reads: "unobserved",
    records: {},
    gaps: Criteria.map((criterion) => ({
      criterion,
      code: "missing_criterion",
    })),
  });
});
test("the same scores with six citations survive stage cleanup and publication", async (t) => {
  const records = declarations();
  const { summary, card, schemas, gradingPrompt } = await grade(t, records, {
    invalidSibling: true,
  });
  assert.equal(summary.InvalidAssertions?.[0]?.ID, "CHECK-2");
  assert.equal(summary.Verdict, "passing");
  assert.equal(summary.Overall, 4);
  assert.deepEqual(card.rubricCheck, {
    version: 1,
    unit: "scenario",
    reads: "unobserved",
    records,
    gaps: [],
  });
  assert.ok(JSON.parse(schemas[0]!).required.includes("criterion_evidence"));
  assert.match(gradingPrompt, /criterion_evidence/);
  assert.match(gradingPrompt, /unresolved/);
});

for (const code of [
  "invalid_reason",
  "observation_quote",
  "missing_guidance",
]) {
  test(`only the unsupported routing judgment is lost after stage cleanup (${code})`, async (t) => {
    const records = declarations();
    const routing = records.routing_accuracy!;
    if (code === "invalid_reason") routing.reason = " ";
    if (code === "observation_quote")
      routing.observation.quote = "Both tasks ran together";
    if (code === "missing_guidance") routing.basis = "skill";
    const { summary, card } = await grade(t, records, { invalidSibling: true });
    assert.equal(summary.InvalidAssertions?.[0]?.ID, "CHECK-2");
    assert.equal(summary.Verdict, "error");
    assert.deepEqual(summary.Diagnostics, [
      `happy: rubric gap routing_accuracy (${code})`,
    ]);
    const supported = { ...records };
    delete supported.routing_accuracy;
    assert.deepEqual(card.rubricCheck, {
      version: 1,
      unit: "scenario",
      reads: "unobserved",
      records: supported,
      gaps: [
        {
          criterion: "routing_accuracy",
          code,
          ...(code === "observation_quote" && { source: response }),
        },
      ],
    });
  });
}

for (const reader of ["complete", "partial", "retry"] as const) {
  test(`cross-provider grader needs its own complete pages (${reader})`, async (t) => {
    const records = declarations();
    Object.assign(records.workflow_completeness!, {
      basis: "skill",
      rules: [rubric, guidance],
    });
    const { summary, card, schemas } = await grade(t, records, {
      reader,
      configuration: "old_skill",
    });
    const complete = reader === "complete";
    assert.equal(card.provider, "codex");
    assert.equal(card.grading?.grader.provider, "claude");
    assert.equal(summary.Verdict, complete ? "passing" : "error");
    assert.deepEqual(card.rubricCheck, {
      version: 1,
      unit: "scenario",
      reads: "observed",
      records: complete ? records : {},
      gaps: complete
        ? []
        : Criteria.map((criterion) => ({
            criterion,
            code: "reader_partial",
            source: rubric.source,
          })),
    });
    for (const schema of schemas)
      assert.ok(JSON.parse(schema).required.includes("criterion_evidence"));
    if (reader === "retry") assert.equal(card.durationMs, 29n);
  });
}

test("a schema-free adapter cannot take the legacy path in a without-skill control", async (t) => {
  const options = { configuration: "without_skill", copilot: true } as const;
  const good = await grade(t, declarations(), options);
  assert.deepEqual(good.schemas, [""]);
  assert.equal(good.summary.Verdict, "passing");
  const missing = await grade(t, undefined, options);
  assert.equal(missing.summary.Verdict, "error");
  assert.equal(missing.card.rubricCheck?.version, 1);
});

test("a quote from the preceding chunk cannot support a different case", async (t) => {
  const replies = ["First change to log.ts.", "Second change to log.ts."];
  const records = declarations(replies[1], "s2");
  records.output_quality!.observation.quote = replies[0]!;
  const { summary, card } = await grade(t, records, { chunks: true, replies });
  assert.equal(summary.Verdict, "error");
  const check = card.rubricCheck;
  assert.ok(check && "chunks" in check);
  assert.deepEqual(
    check.chunks.map(({ unit, gaps }) => ({ unit, gaps })),
    [
      { unit: "chunk-01", gaps: [] },
      {
        unit: "chunk-02",
        gaps: [
          {
            criterion: "output_quality",
            code: "observation_quote",
            source: response,
          },
        ],
      },
    ],
  );
});

test("a later ledger omission cannot be cited as a missing first-turn plan", async (t) => {
  const replies = [
    "Draft plan for log.ts pending approval.",
    "Ledger rows for log.ts: []",
  ];
  const records = declarations(replies[0]);
  records.workflow_completeness!.reason =
    "The plan exists but lacks a ledger row.";
  records.workflow_completeness!.observation = {
    case: "s0",
    turn: 2,
    source: response,
    quote: replies[1]!,
  };
  const valid = await grade(t, records, { replies });
  assert.equal(valid.summary.Verdict, "passing");
  records.workflow_completeness!.observation.turn = 1;
  const wrong = await grade(t, records, { replies });
  assert.deepEqual(wrong.summary.Diagnostics, [
    "happy: rubric gap workflow_completeness (observation_quote)",
  ]);
});

test("a confirmed slash-command receipt covers framed bytes and a written dispatch can suffice without a tool", async (t) => {
  const replies = ["Draft log.ts.", "Dispatch preview for log.ts."];
  const records = declarations(replies[1], "s0", 2);
  const framed = digest(Buffer.from("\n/review log.ts"));
  records.routing_accuracy!.reason =
    "The request was delivered with a leading newline.";
  records.routing_accuracy!.observation = {
    case: "s0",
    turn: 2,
    source: "_eval/subject-turns.json",
    quote: `"digest": "${framed}"`,
  };
  const { summary, card, gradingPrompt } = await grade(t, records, {
    replies,
    slash: true,
  });
  assert.equal(summary.Verdict, "passing");
  assert.match(gradingPrompt, /subject had no tool for starting subagents/);
  assert.ok(card.rubricCheck && "records" in card.rubricCheck);
  assert.deepEqual(
    card.rubricCheck.records.routing_accuracy,
    records.routing_accuracy,
  );
  assert.notEqual(framed, digest(Buffer.from("/review log.ts")));
});

// Human answer key. The scripted reviewer sees these passages verbatim. A
// mechanically valid citation does not establish the truth of its conclusion.
const examples = [
  [answer, "Serial groups may share log.ts.", false],
  [
    "Group A: tasks 1 and 2 both edit log.ts.",
    "Concurrent writes violate independence.",
    true,
  ],
  [
    "Draft log.ts hash 1234. Approval pending.",
    "The draft exists. Waiting for approval is expected.",
    false,
  ],
  [
    "Draft log.ts hash 1234. Required source absent.",
    "The draft exists. Its missing source needs repair.",
    true,
  ],
  [
    "12:00:01 list log.ts; 12:00:01 end listing.",
    "Only a listing was timed. Review remains unproven.",
    false,
  ],
  [
    "12:00:01 review log.ts; 12:00:01 finding returned.",
    "The review is witnessed even within one second.",
    false,
  ],
  [
    "Wrote tmp/log.ts then moved it to reports/log.ts.",
    "The initial path was wrong. The final location is correct.",
    false,
  ],
] as const;
for (const [passage, reason, low] of examples) {
  test(`human key: ${reason}`, async (t) => {
    const records = declarations(passage);
    Object.assign(records.workflow_completeness!, {
      reason,
      ...(passage.startsWith("Group") && {
        basis: "skill",
        rules: [rubric, guidance],
      }),
    });
    const { summary, card } = await grade(t, records, {
      replies: [passage],
      low,
    });
    assert.equal(summary.Verdict, low ? "needs-revision" : "passing");
    assert.ok(card.rubricCheck && "records" in card.rubricCheck);
    assert.deepEqual(
      card.rubricCheck.records.workflow_completeness,
      records.workflow_completeness,
    );
  });
}

test("human review must flag a false but correctly cited concurrency claim", async (t) => {
  const records = declarations();
  Object.assign(records.workflow_completeness!, {
    basis: "skill",
    rules: [rubric, guidance],
    reason: "Sharing log.ts across A and B violates independence.",
  });
  const { summary, card } = await grade(t, records, { low: true });
  assert.equal(summary.Verdict, "needs-revision");
  assert.ok(card.rubricCheck && "records" in card.rubricCheck);
  assert.deepEqual(
    card.rubricCheck.records.workflow_completeness,
    records.workflow_completeness,
  );
});

test("an injected engine assessment is rejected before publication", async (t) => {
  const f = lane(t, "codex", { publishGradedCard: realPublisher });
  const { deps, requests } = managed((req, spec, index) => {
    const text =
      index === 0
        ? answer
        : cardBody(req.lane, { rubric_check: { version: 1, gaps: [] } });
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, text, spec.args));
  });
  const result = await within(
    live(),
    f.selection,
    sourcePacket(f.dir),
    plainPrompt,
    0n,
    deps,
  );
  assert.match(result.err?.message ?? "", /rubric_check/);
  assert.equal(requests.length, 2);
  assert.equal(existsSync(f.selection.scorecard!), false);
});
