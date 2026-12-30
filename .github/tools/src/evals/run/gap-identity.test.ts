/** Identify failed packet checks without publishing source paths or grader prose. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { marshal } from "../encoding/json-write.ts";
import { digest } from "../evidence/validate.ts";
import { aggregateLane, laneWire } from "../results/aggregate.ts";
import { aggregateChunkScorecards } from "../results/chunk-aggregate.ts";
import type { CriterionEvidence } from "../results/criterion-evidence.ts";
import { AssetKind } from "../results/kind.ts";
import {
  decodeRubricCheck,
  parseStoredScorecard,
} from "../results/scorecard-parse.ts";
import {
  Criteria,
  indentedScorecard,
  marshalNormalizedScorecard,
  type Scorecard,
} from "../results/scorecard.ts";
import { testScorecard } from "../results/testing.ts";
import { freezeCriterionSources } from "./criterion-sources.ts";
import { graderCoverage } from "./grader-coverage.ts";

const target = "skills/demo/SKILL.md";
const template = "skills/demo/references/private-template.md";
const response = "_eval/subject-response.txt";
const rubric = {
  kind: "rubric",
  source: "_eval/rubric.md",
  quote: "Check the result.",
} as const;
const observation = { case: "s0", turn: 1, source: response, quote: "Done." };
const entry: CriterionEvidence = {
  basis: "rubric",
  reason: "Private explanation.",
  observation,
  rules: [rubric],
};
const final = Buffer.from(observation.quote);
const sources = freezeCriterionSources(
  new Map([
    [`work/${target}`, Buffer.from("Read the template.")],
    [`work/${template}`, Buffer.from("Use serial groups.")],
    [`work/${response}`, final],
    [`work/${rubric.source}`, Buffer.from(rubric.quote)],
  ]),
  [{ id: "s0", turns: [{ message: "Start.", final }] }],
  [{ turns: [{}] }],
  [],
);
const coverage = graderCoverage(
  sources,
  [target, template],
  new Set([target, template]),
  () => true,
);
const criterion = "routing_accuracy";

test("the first unread implicit source distinguishes an unread target from an unread template", () => {
  const pageBytes = 8000;
  const bound = sources.bind({ records: { [criterion]: entry }, gaps: [] });
  const start = JSON.stringify({ tool: "start", pageBytes });
  const read = JSON.stringify({
    tool: "read_packet_file",
    ok: true,
    path: target,
    page: 1,
    pages: 1,
    sha256: digest(sources.read(target)!),
  });
  const gaps = (log: string) => coverage(bound, { log, pageBytes }).gaps;
  assert.deepEqual(
    [gaps(start), gaps(start + "\n" + read)],
    [target, template].map((source) => [
      { criterion, code: "reader_unread", source },
    ]),
  );
});

test("only the actual failed observation or rule can identify a staged source", () => {
  const gaps = (changes: Partial<CriterionEvidence>) =>
    coverage(
      sources.bind({
        records: { [criterion]: { ...entry, ...changes } },
        gaps: [],
      }),
    ).gaps;
  const quote = "Private invented passage.";
  const guidance = { kind: "guidance", source: template, quote } as const;
  assert.deepEqual(
    [
      gaps({ observation: { ...observation, quote } }),
      gaps({ basis: "skill", rules: [rubric, guidance, { ...rubric, quote }] }),
    ],
    [
      [{ criterion, code: "observation_quote", source: response }],
      [{ criterion, code: "rule_quote", source: template }],
    ],
  );
  const source = "skills/demo/references/not-staged.md";
  assert.deepEqual(gaps({ observation: { ...observation, source } }), [
    { criterion, code: "observation_source" },
  ]);
  assert.deepEqual(
    gaps({ basis: "skill", rules: [rubric, { ...guidance, source }] }),
    [{ criterion, code: "rule_source" }],
  );
});

function retain(card: Scorecard) {
  const bytes = marshalNormalizedScorecard(card);
  const parsed = parseStoredScorecard(
    bytes,
    card.provider,
    card.scenario,
    card.asset,
    AssetKind.Skill,
  );
  assert.deepEqual(marshalNormalizedScorecard(parsed), bytes);
  return parsed;
}

function check(unit: string, source?: string) {
  return {
    version: 1 as const,
    unit,
    reads: "observed" as const,
    records: {},
    gaps: Criteria.map((criterion) => ({
      criterion,
      code: "reader_unread",
      ...(source && { source }),
    })),
  };
}

test("private chunk and merged gaps round-trip with paths while public diagnostics stay bounded", () => {
  const chunks = [template, target].map((source, i) => ({
    chunkIndex: i + 1,
    chunkCount: 2,
    subScenarioIndices: [i + 1],
    card: retain(
      testScorecard({
        configuration: "with_skill",
        rubricCheck: check(`chunk-0${i + 1}`, source),
      }),
    ),
  }));
  const merged = retain(
    aggregateChunkScorecards({ chunks, fullInventory: null }),
  );
  const summary = merged.rubricCheck;
  assert.ok(summary && "chunks" in summary);
  assert.deepEqual(
    summary.chunks.map((chunk) => chunk.gaps),
    [template, target].map((source) => check("scenario", source).gaps),
  );
  const lane = aggregateLane(merged.provider, [merged], AssetKind.Skill);
  assert.deepEqual(lane.Diagnostics, [
    "happy: rubric gap routing_accuracy (reader_unread)",
  ]);
  assert.doesNotMatch(
    marshal(laneWire(lane)) + indentedScorecard(merged),
    /skills\/demo/,
  );
});

test("retained checks allow legacy gaps and reject malformed or non-relative source identities", () => {
  const legacy = check("scenario");
  assert.deepEqual(
    retain(testScorecard({ configuration: "with_skill", rubricCheck: legacy }))
      .rubricCheck,
    legacy,
  );
  const decode = (source: unknown) =>
    decodeRubricCheck(
      Buffer.from(
        JSON.stringify({
          ...legacy,
          gaps: [{ ...legacy.gaps[0], source }, ...legacy.gaps.slice(1)],
        }),
      ),
    );
  assert.deepEqual(decode(template), {
    ...legacy,
    gaps: [{ ...legacy.gaps[0], source: template }, ...legacy.gaps.slice(1)],
  });
  for (const source of [
    null,
    1,
    "",
    "  ",
    "../escape",
    "C:/outside",
    "/outside",
    "./alias",
    "a\\b",
    "a\nb",
    "a".repeat(65536),
  ])
    assert.throws(() => decode(source), /^Error: invalid rubric_check$/);
});
