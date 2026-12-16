import assert from "node:assert/strict";
import {
  closeSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { canonicalTmpdir } from "../compare/testing/tmp.ts";
import { MaxNormalizedScorecardBytes } from "../results/kind.ts";
import {
  marshalNormalizedScorecard,
  type Scorecard,
} from "../results/scorecard.ts";
import {
  publishGradedScorecard,
  publishScorecard,
} from "./publish-scorecard.ts";

const home = mkdtempSync(
  join(canonicalTmpdir(), "agentics-publish-scorecard-"),
);
after(() =>
  rmSync(home, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  }),
);
let serial = 0;
function fresh(): string {
  const dir = join(home, `case-${serial++}`);
  mkdirSync(dir);
  return dir;
}

function card(topFix = "fix"): Scorecard {
  return {
    artifacts: [],
    observation: null,
    assertions: [],
    claims: [],
    bankFeedback: null,
    durationMs: 12n,
    tokens: null,
    configuration: "",
    provider: "claude",
    requestedModel: "claude-haiku-5-5",
    reportedModel: "GPT-5.6 Luna",
    asset: "skills/demo/SKILL.md",
    scenario: "happy",
    scores: {
      routing_accuracy: 5,
      workflow_completeness: 5,
      reference_utilization: 5,
      output_quality: 5,
      boundary_discipline: 5,
      pressure_resilience: 5,
    },
    evidence: '"fixture"',
    highestRisk: "risk",
    topFix,
    recommendation: "retest-as-is",
  };
}

test("the card is published in its normalized byte format", async () => {
  const dir = fresh();
  const path = join(dir, "claude.scorecard.json");
  await publishScorecard(path, card());
  assert.deepEqual(readFileSync(path), marshalNormalizedScorecard(card()));
  assert.deepEqual(readdirSync(dir), ["claude.scorecard.json"]);
});

test("the graded publisher returns a receipt and retains normalized bytes", async () => {
  const dir = fresh();
  const path = join(dir, "claude.scorecard.json");
  const grade = card();
  grade.grading = {
    method: "separate-provider-v1",
    subject: { provider: "codex", requested_model: "subject-model" },
    grader: {
      provider: "claude",
      requested_model: grade.requestedModel,
      resolved_model: grade.reportedModel,
    },
  };
  assert.deepEqual(await publishGradedScorecard(path, grade), {
    committed: true,
    cleanupError: undefined,
  });
  assert.deepEqual(readFileSync(path), marshalNormalizedScorecard(grade));
  assert.deepEqual(readdirSync(dir), ["claude.scorecard.json"]);
});

function readPublishedCard(path: string) {
  const file = openSync(path, "r");
  try {
    return {
      inode: fstatSync(file, { bigint: true }).ino,
      bytes: readFileSync(file),
    };
  } finally {
    closeSync(file);
  }
}

test("the graded publisher rejects a conflict even with identical card bytes", async () => {
  const dir = fresh();
  const path = join(dir, "claude.scorecard.json");
  const grade = card();
  await publishScorecard(path, grade);
  const { inode } = readPublishedCard(path);
  await assert.rejects(publishGradedScorecard(path, grade), (error: Error) =>
    error.message.startsWith(`publish scorecard ${path}: `),
  );
  assert.deepEqual(readPublishedCard(path), {
    inode,
    bytes: marshalNormalizedScorecard(grade),
  });
  assert.deepEqual(readdirSync(dir), ["claude.scorecard.json"]);
});

// oracle: TestWriteScorecardNeverOverwrites
test("negative: an existing card is never replaced", async () => {
  const dir = fresh();
  const path = join(dir, "claude.scorecard.json");
  await publishScorecard(path, card());
  const before = readFileSync(path);
  await assert.rejects(
    publishScorecard(path, card("distinct losing candidate")),
    (error: Error) => error.message.startsWith(`publish scorecard ${path}: `),
  );
  assert.deepEqual(readFileSync(path), before);
  assert.deepEqual(readdirSync(dir), ["claude.scorecard.json"]);
});

// oracle: TestWriteScorecardEnforcesSerializedLimitBeforePublication (limit plus one)
test("negative: an oversized card is refused before anything is written", async () => {
  const dir = fresh();
  const path = join(dir, "copilot.scorecard.json");
  const big = card();
  big.evidence = JSON.stringify("x".repeat(MaxNormalizedScorecardBytes));
  await assert.rejects(
    publishScorecard(path, big),
    (error: Error) =>
      error.message.startsWith("serialize scorecard: ") &&
      error.message.endsWith(`${MaxNormalizedScorecardBytes}-byte limit`),
  );
  assert.deepEqual(readdirSync(dir), []);
});

test("negative: a failed publication names the scorecard", async () => {
  const dir = fresh();
  const path = join(dir, "missing", "codex.scorecard.json");
  await assert.rejects(publishScorecard(path, card()), (error: Error) =>
    error.message.startsWith(`create scorecard temp for ${path}: `),
  );
});
