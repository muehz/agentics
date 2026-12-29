import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { digest } from "../evidence/validate.ts";
import { summarizeReaderReceipts } from "../reader/coverage.ts";
import { pagesFor } from "../reader/paging.ts";
import type {
  CriterionDeclarations,
  CriterionEvidence,
} from "../results/criterion-evidence.ts";
import { prepareGradingEvidence } from "./grading-evidence.ts";

const asset = "skills/demo/SKILL.md";
const template = "skills/demo/references/template.md";
const optional = "skills/demo/references/other.md";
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

async function prepare(configuration = "with_skill") {
  const absent = configuration === "without_skill";
  const text = Buffer.from("Use serial groups. " + "a".repeat(pageBytes));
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

function gap(result: CriterionDeclarations, code: string) {
  assert.deepEqual(result.gaps, [{ criterion: "routing_accuracy", code }]);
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
  gap(assess(log(...required)), "reader_unread");
  gap(
    assess(
      log(
        ...required,
        { tool: "list_packet_files", ok: true, path: template },
        { ...first, ok: false },
      ),
    ),
    "reader_unread",
  );
  gap(assess(log(...required, first, first)), "reader_partial");
  gap(assess(null), "reader_unavailable");
  gap(assess(log(...required.slice(1), first, second)), "reader_unavailable");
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
    );
  }
  gap(assess(all, "bank", [rubric, bank]), "reader_unread");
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
  );
  gap(assess(log(...required, first, second) + "\n{"), "reader_contradiction");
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
    gap(assess(log(...required, ...events)), "reader_contradiction");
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
  );
  gap(
    assess(undefined, "skill", [
      rubric,
      { ...guidance, quote: "Use parallel groups." },
    ]),
    "rule_quote",
  );
  gap(
    assess(undefined, "bank", [rubric, { ...bank, quote: "Different case." }]),
    "rule_quote",
  );
  gap(
    assess(undefined, "rubric", [
      { ...rubric, source: bank.source, quote: bank.quote },
    ]),
    "rule_source",
  );
  const valid = assess(undefined, "skill", [rubric, guidance]);
  assert.deepEqual(valid.gaps, []);
  assert.deepEqual(valid.records.routing_accuracy?.rules, [rubric, guidance]);
  assert.equal(valid.reads, "unobserved");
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
