import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { caseSessions } from "../bank/sessions.ts";
import { sliceBankSubScenarios } from "../bank/structure.ts";
import { parseScenarioTurns } from "../bank/subject.ts";
import { digest } from "../evidence/validate.ts";
import { rewritePromptSubScenarios } from "../packet/prompt.ts";
import { summarizeReaderReceipts } from "../reader/coverage.ts";
import { pagesFor } from "../reader/paging.ts";
import type {
  CriterionDeclarations,
  CriterionEvidence,
} from "../results/criterion-evidence.ts";
import { subjectTranscript } from "./criterion-sources.ts";
import { prepareGradingEvidence } from "./grading-evidence.ts";
import { largeBank, largePrompt } from "./run-harness.ts";

const asset = "skills/demo/SKILL.md";
const template = "skills/demo/references/template.md";
const optional = "skills/demo/references/other.md";
const patterns = "skills/demo/assets/patterns.gitignore";
const response = "_eval/subject-response.txt";
const rubric = {
  kind: "rubric",
  source: "_eval/rubric.md",
  quote: "Check routing.",
} as const;
const bank = {
  kind: "bank",
  source: "_eval/bank.md",
  quote: "Return a plan.",
} as const;
const guidance = {
  kind: "guidance",
  source: template,
  quote: "Use serial groups.",
} as const;
const pageBytes = 8000;
const start = { tool: "start", pageBytes };
const log = (...events: unknown[]) =>
  events.map((event) => JSON.stringify(event)).join("\n");

function pages(path: string, bytes: Buffer) {
  const ranges = pagesFor(bytes, Buffer.byteLength(path), pageBytes);
  return ranges.map(({ start, end }, index) => ({
    tool: "read_packet_file",
    ok: true,
    path,
    page: index + 1,
    pages: ranges.length,
    bytes: end - start,
    sha256: digest(bytes),
  }));
}

async function prepare(
  configuration = "with_skill",
  text = Buffer.from("Use serial groups. " + "a".repeat(pageBytes)),
) {
  const absent = configuration === "without_skill";
  const receipts = summarizeReaderReceipts(
    log(start, ...pages(template, text)),
    [asset],
  );
  const final = Buffer.from("Here is a plan.");
  const prepared = await prepareGradingEvidence({
    frozen: {
      identity: { asset, scenario: "happy", configuration },
      bank: Buffer.from(
        "## happy\nReturn a plan.\n\n## other\nDifferent case.\n",
      ),
      rubric: Buffer.from(rubric.quote),
      guidance: new Map(
        absent
          ? []
          : [
              [asset, Buffer.from("See references/template.md.")],
              [template, text],
              [optional, Buffer.from("Other advice.")],
              [patterns, Buffer.from("!/plans/keep.md\n/plans/*\n")],
            ],
      ),
    },
    lane: "claude",
    accessKind: "read-only",
    stdoutPath: "",
    subjectResponse: final,
    subjectCases: [
      {
        id: "s0",
        turns: [{ message: "Plan.", final, ...(!absent && { receipts }) }],
      },
    ],
    ...(!absent && { readerReceipts: receipts }),
  });
  const prompt = await readFile(prepared.grader.promptFile, "utf8").finally(
    prepared.release,
  );
  function read(path: string) {
    return pages(path, prepared.sources.read(path)!);
  }
  function assess(
    readerLog: string | null | undefined,
    basis: CriterionEvidence["basis"] = "rubric",
    rules: CriterionEvidence["rules"] = [rubric],
  ) {
    const bound = prepared.sources.bind({
      records: {
        routing_accuracy: {
          basis,
          reason: "The plan uses serial groups.",
          observation: {
            case: "s0",
            turn: 1,
            source: response,
            quote: "Here is a plan.",
          },
          rules,
        },
      },
      gaps: [],
    });
    assert.deepEqual(bound.gaps, []);
    const reader =
      readerLog === undefined ? undefined : { log: readerLog, pageBytes };
    return prepared.coverage(bound, reader);
  }
  return { prompt, read, assess };
}

function gap(result: CriterionDeclarations, code: string, source?: string) {
  assert.deepEqual(result.gaps, [
    { criterion: "routing_accuracy", code, ...(source && { source }) },
  ]);
  assert.deepEqual(result.records, {});
}

test("only this grader attempt can establish complete reads of subject-served references", async () => {
  const { read, assess } = await prepare();
  const required = [
    start,
    ...read(asset),
    ...read(response),
    ...read(rubric.source),
  ];
  const [first, second] = read(template);
  assert.ok(first && second);
  const all = log(...required, first, second);
  assert.equal(first.pages, 2);
  assert.deepEqual(assess(all).gaps, []);
  gap(assess(log(...required)), "reader_unread", template);
  gap(
    assess(
      log(
        ...required,
        { tool: "list_packet_files", ok: true, path: template },
        { ...first, ok: false },
      ),
    ),
    "reader_unread",
    template,
  );
  gap(assess(log(...required, first, first)), "reader_partial", template);
  gap(assess(null), "reader_unavailable", asset);
  gap(
    assess(log(...required.slice(1), first, second)),
    "reader_unavailable",
    asset,
  );
  assert.equal(assess(null).reads, "unobserved");
  assert.equal(assess(all).reads, "observed");
  assert.deepEqual(assess(all, "skill", [rubric, guidance]).gaps, []);
  for (const path of [asset, response, rubric.source]) {
    gap(
      assess(
        log(
          ...required.filter(
            (event) => !("path" in event) || event.path !== path,
          ),
          first,
          second,
        ),
      ),
      "reader_unread",
      path,
    );
  }
  gap(assess(all, "bank", [rubric, bank]), "reader_unread", bank.source);
  assert.deepEqual(
    assess(log(...required, first, second, ...read(bank.source)), "bank", [
      rubric,
      bank,
    ]).gaps,
    [],
  );
});

test("grader receipts agree with the staged digest and actual pagination, even on repeated reads", async () => {
  const { read, assess } = await prepare();
  const [first, second] = read(template);
  assert.ok(first && second);
  const required = [
    start,
    ...read(asset),
    ...read(response),
    ...read(rubric.source),
  ];
  const stale = { ...first, sha256: "0".repeat(64) };
  gap(
    assess(
      log({ ...start, pageBytes: 48000 }, ...required.slice(1), first, second),
    ),
    "reader_contradiction",
    asset,
  );
  gap(
    assess(log(...required, first, second) + "\n{"),
    "reader_contradiction",
    asset,
  );
  for (const events of [
    [stale, { ...second, sha256: stale.sha256 }],
    [first, second, stale],
    [first, second, null],
    [first, second, { ...first, path: null }],
    [{ ...first, pages: 1 }],
    [first, second, { ...first, pages: 1 }],
    [first, second, { ...first, page: 3 }],
    [first, second, { ...first, bytes: 1 }],
  ])
    gap(
      assess(log(...required, ...events)),
      "reader_contradiction",
      events.at(-1)?.path === template ? template : asset,
    );
});

test("grader receipts describe the decoded text the reader serves for malformed UTF-8", async () => {
  const raw = Buffer.concat([
    Buffer.from("Use serial groups. "),
    Buffer.from([0xff]),
    Buffer.from("a".repeat(pageBytes)),
  ]);
  const { read, assess } = await prepare("with_skill", raw);
  const required = [
    start,
    ...read(asset),
    ...read(response),
    ...read(rubric.source),
  ];
  const served = pages(template, Buffer.from(raw.toString("utf8")));
  assert.notEqual(served[0]!.sha256, digest(raw));
  assert.deepEqual(
    assess(log(...required, ...served), "skill", [rubric, guidance]).gaps,
    [],
  );
  // The reader never reports the original bytes, so such a receipt is false.
  gap(
    assess(log(...required, ...pages(template, raw))),
    "reader_contradiction",
    template,
  );
});

test("direct-file grades need exact passages of each applicable kind after cleanup", async () => {
  const { assess } = await prepare();
  gap(assess(undefined, "skill"), "missing_guidance");
  gap(assess(undefined, "bank"), "missing_bank");
  gap(assess(undefined, "bank", [bank]), "missing_rubric");
  gap(
    assess(undefined, "skill", [
      rubric,
      { ...guidance, source: response, quote: "Here is a plan." },
    ]),
    "rule_source",
    response,
  );
  gap(
    assess(undefined, "skill", [
      rubric,
      { ...guidance, quote: "Use parallel groups." },
    ]),
    "rule_quote",
    template,
  );
  gap(
    assess(undefined, "bank", [rubric, { ...bank, quote: "Different case." }]),
    "rule_quote",
    bank.source,
  );
  gap(
    assess(undefined, "rubric", [
      { ...rubric, source: bank.source, quote: bank.quote },
    ]),
    "rule_source",
    bank.source,
  );
  const valid = assess(undefined, "skill", [rubric, guidance]);
  assert.deepEqual(valid.gaps, []);
  assert.deepEqual(valid.records.routing_accuracy?.rules, [rubric, guidance]);
  assert.equal(valid.reads, "unobserved");
});

test("a rule from a file that is not Markdown needs an exact quote", async () => {
  const { assess } = await prepare();
  const rule = { ...guidance, source: patterns };
  const cite = (quote: string) =>
    assess(undefined, "skill", [rubric, { ...rule, quote }]);
  assert.deepEqual(cite("!/plans/keep.md\n/plans/*").gaps, []);
  gap(cite("!/plans/keep.md /plans/*"), "rule_quote", patterns);
});

test("a rule quoted on one line matches its wrapped source without changing the record", async () => {
  const text = Buffer.from("**Groups.** Use serial\ngroups.");
  const { assess } = await prepare("with_skill", text);
  const rule = { ...guidance, quote: "Groups. Use serial groups." };
  const valid = assess(undefined, "skill", [rubric, rule]);
  assert.deepEqual(valid.gaps, []);
  assert.deepEqual(valid.records.routing_accuracy?.rules, [rubric, rule]);
  gap(
    assess(undefined, "skill", [
      rubric,
      { ...rule, quote: "Groups. Use parallel groups." },
    ]),
    "rule_quote",
    template,
  );
});

test("a wrapped request delivered on turn two still cannot justify turn one", async () => {
  const text = largeBank(2)
    .replace("Global bank preamble.", "Global bank\npreamble.")
    .replace(
      "```text\nRun task 1.\n```",
      "Turn 1:\n```text\nRun task 1.\n```\nTurn 2:\n```text\nPublish\nthe plan.\n```",
    );
  const grade = await bankGrade(text, largePrompt(2, "without_skill"));
  assert.deepEqual(grade("s1", "Global bank preamble.").gaps, []);
  assert.deepEqual(grade("s1", "Publish the plan.", 2).gaps, []);
  gap(grade("s1", "Publish the plan.", 1), "rule_quote", bank.source);
});

test("a wrapped request matches in a bank with Windows line endings", async () => {
  const text = largeBank(2)
    .replace("Global bank preamble.", "Global bank\npreamble.")
    .replace("Run task 1.", "Run\ntask 1.")
    .replaceAll("\n", "\r\n");
  const grade = await bankGrade(text, largePrompt(2, "without_skill"));
  for (const quote of ["Global bank preamble.", "Run task 1."])
    assert.deepEqual(grade("s1", quote).gaps, []);
  gap(grade("s2", "Run task 1."), "rule_quote", bank.source);
});

test("a wrapped note that the runner delivers as context can justify a grade", async () => {
  const text = largeBank(2).replace(
    "```text\nRun task 1.\n```",
    "Context: The plan\nis approved.\n\n```text\nRun task 1.\n```\nTurn 2:\n```text\nStop.\n```",
  );
  const grade = await bankGrade(text, largePrompt(2, "without_skill"));
  assert.deepEqual(grade("s1", "The plan is approved.").gaps, []);
  gap(
    grade("s1", "The plan is <context> approved."),
    "rule_quote",
    bank.source,
  );
});

test("the prompt identifies required references and distinguishes advice from requirements", async () => {
  const { prompt } = await prepare();
  assert.ok(prompt.includes(asset));
  assert.ok(prompt.includes(template));
  assert.ok(!prompt.includes(optional));
  assert.match(prompt, /advice/i);
});

test("an absence control needs no skill reads and cannot rely on skill guidance", async () => {
  const { assess, read, prompt } = await prepare("without_skill");
  const receipts = log(start, ...read(response), ...read(rubric.source));
  assert.deepEqual(assess(receipts).gaps, []);
  assert.ok(!prompt.includes(template));
  gap(assess(receipts, "skill", [rubric, guidance]), "rule_source");
});

async function bankGrade(text: string, prompt: Buffer, offset = 0) {
  const sessions = caseSessions(
    parseScenarioTurns(text, "happy")!,
    (index) => index + offset,
  );
  const subjectCases = sessions.map(({ id, messages }) => ({
    id,
    turns: messages.map((message) => ({
      message,
      final: Buffer.from("Done."),
    })),
  }));
  const prepared = await prepareGradingEvidence({
    frozen: {
      identity: { asset, scenario: "happy", configuration: "without_skill" },
      prompt,
      bank: Buffer.from(text),
      rubric: Buffer.from(rubric.quote),
    },
    lane: "claude",
    accessKind: "read-only",
    stdoutPath: "",
    subjectCases,
    subjectResponse: subjectTranscript(subjectCases),
  });
  await prepared.release();
  return (id: string, quote: string, turn = 1) => {
    const bound = prepared.sources.bind({
      records: {
        routing_accuracy: {
          basis: "bank",
          reason: "The requested task was acknowledged.",
          observation: { case: id, turn, source: response, quote: "Done." },
          rules: [rubric, { ...bank, quote }],
        },
      },
      gaps: [],
    });
    assert.deepEqual(bound.gaps, []);
    return prepared.coverage(bound);
  };
}

test("bank citations can use the common lead and their case's instructions and assertions only", async () => {
  const grade = await bankGrade(largeBank(2), largePrompt(2, "without_skill"));
  for (const quote of [
    "Global bank preamble.",
    "Category lead instructions.",
    "Run task 1.",
    "Verifies sub-scenario 1.",
  ]) {
    assert.deepEqual(grade("s1", quote).gaps, []);
  }
  assert.deepEqual(grade("s2", "Run task 2.").gaps, []);
  gap(grade("s1", "Run task 2."), "rule_quote", bank.source);
  gap(grade("s2", "Verifies sub-scenario 1."), "rule_quote", bank.source);
});

test("a later grading chunk uses the original bank case numbers", async () => {
  const chunk = sliceBankSubScenarios(largeBank(4), "happy", 2)![1]!;
  const prompt = rewritePromptSubScenarios(
    largePrompt(4, "without_skill").toString(),
    chunk.subScenarios,
    chunk.includesLeadSlot,
  );
  const grade = await bankGrade(chunk.bankText, Buffer.from(prompt), 2);
  assert.deepEqual(grade("s3", "Run task 3.").gaps, []);
  assert.deepEqual(grade("s4", "Verifies sub-scenario 4.").gaps, []);
  gap(grade("s3", "Run task 4."), "rule_quote", bank.source);
});

test("a bank instruction first delivered on turn two cannot justify turn one", async () => {
  const text = largeBank(2).replace(
    "```text\nRun task 1.\n```",
    "Turn 1:\n```text\nRun task 1.\n```\nTurn 2:\n```text\nPublish the plan.\n```",
  );
  const grade = await bankGrade(text, largePrompt(2, "without_skill"));
  assert.deepEqual(grade("s1", "Publish the plan.", 2).gaps, []);
  assert.deepEqual(grade("s1", "Run task 1.", 2).gaps, []);
  gap(grade("s1", "Publish the plan.", 1), "rule_quote", bank.source);
});

test("independent conversations in one bank case cannot share user instructions", async () => {
  const text = largeBank(2).replace(
    "```text\nRun task 1.\n```",
    [
      "Two independent cases:",
      "**Case A — draft:**",
      "```text",
      "Draft a plan.",
      "### A fenced heading",
      "```",
      "**Case B — review:**",
      "```text",
      "Review a plan.",
      "```",
    ].join("\n"),
  );
  const grade = await bankGrade(text, largePrompt(2, "without_skill"));
  assert.deepEqual(grade("s1.1", "Draft a plan.").gaps, []);
  assert.deepEqual(grade("s1.2", "Review a plan.").gaps, []);
  assert.deepEqual(grade("s1.1", "Verifies sub-scenario 1.").gaps, []);
  gap(grade("s1.2", "Draft a plan."), "rule_quote", bank.source);
});

test("bank preamble headings do not renumber cases and wrapped assertions stay visible", async () => {
  const text = largeBank(2)
    .replace("Global bank preamble.", "### Scope\nGlobal bank preamble.")
    .replace(
      "```text\nRun task 1.\n```",
      "Turn 1:\n```text\nRun task 1.\n```\nTurn 2:\n```text\nStop.\n```",
    )
    .replace(
      "Verifies sub-scenario 1.",
      "Verifies sub-scenario 1\n  without publishing.",
    );
  const grade = await bankGrade(text, largePrompt(2, "without_skill"));
  assert.deepEqual(grade("s2", "Run task 2.").gaps, []);
  assert.deepEqual(
    grade("s1", "Verifies sub-scenario 1\n  without publishing.").gaps,
    [],
  );
  gap(grade("s2", "without publishing."), "rule_quote", bank.source);
  const unwrapped = "Verifies sub-scenario 1 without publishing.";
  assert.deepEqual(grade("s1", unwrapped).gaps, []);
  gap(grade("s2", unwrapped), "rule_quote", bank.source);
});
