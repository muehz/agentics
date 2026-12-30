import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { nodeFsPath } from "../platform/fs-path.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { compareBytes, quoteDiagnostic } from "../encoding/text.ts";
import { DEFAULT_SCENARIOS } from "../packet/target.ts";
import {
  EffortMismatch,
  findEffortMismatches,
  GradingMethodMismatch,
  normalizeEffort,
  type GradingMethod,
  type LaneEffort,
} from "../results/comparison.ts";
import {
  BASELINE_PROVIDER,
  InvalidRubricEvidence,
  readGradedScores,
  type BaselineCard,
  type BaselineScore,
} from "./card.ts";

/** A criterion at or above this score in the baseline must not fall below it. */
const BASELINE_BAR = 4;

/** A lane line of a verdict file: `<provider>/<model>: <outcome>`. */
export const BASELINE_LANE_PATTERN = /^[^ ]+\/[^ ]+: /;

/** The verdict file of one skill under a results root. */
export function verdictPath(root: string, skill: string): string {
  return join(root, `${skill}.verdict.txt`);
}

/** The stored provider card of one skill and scenario under a results root. */
export function cardPath(
  root: string,
  skill: string,
  scenario: string,
): string {
  return join(root, skill, scenario, `${BASELINE_PROVIDER}.scorecard.json`);
}

/**
 * Returns the lane lines of one verdict file. An unreadable file has no lanes.
 * Lines split on "\n" only, so a trailing "\r" stays part of the lane, and the
 * decoder preserves malformed UTF-8 bytes so findings print the stored bytes.
 */
export function baselineLanes(path: string): string[] {
  let data: Buffer;
  try {
    data = readFileSync(nodeFsPath(path));
  } catch {
    return [];
  }
  return decodeByteString(data)
    .split("\n")
    .filter((line) => BASELINE_LANE_PATTERN.test(line));
}

/** True when there is at least one lane and every lane ends `: passing`. */
export function lanesPassing(lanes: readonly string[]): boolean {
  return lanes.length > 0 && lanes.every((lane) => lane.endsWith(": passing"));
}

/** True for a non-empty file that is not a directory; links are followed. */
export function filePresent(path: string): boolean {
  try {
    const stats = statSync(nodeFsPath(path));
    return !stats.isDirectory() && stats.size > 0;
  } catch {
    return false;
  }
}

/**
 * Reports each criterion present in both cards whose score was at or above the
 * bar and fell below it, in bytewise criterion order. Score texts print as
 * stored.
 */
export function regressions(
  skill: string,
  scenario: string,
  before: ReadonlyMap<string, BaselineScore>,
  after: ReadonlyMap<string, BaselineScore>,
): string[] {
  const findings: string[] = [];
  for (const name of [...before.keys()].sort(compareBytes)) {
    const old = before.get(name)!;
    const next = after.get(name);
    if (next === undefined) continue;
    if (old.value >= BASELINE_BAR && next.value < BASELINE_BAR)
      findings.push(
        `regression: ${skill} ${BASELINE_PROVIDER} ${scenario} ${name} ${old.text} -> ${next.text}`,
      );
  }
  return findings;
}

function failureText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

interface ScenarioCards {
  scenario: string;
  before?: BaselineCard;
  after?: BaselineCard;
  finding?: string;
}

function readScenarioCards(
  skill: string,
  scenario: string,
  reauthored: boolean,
  base: string,
  now: string,
): ScenarioCards {
  const currentPath = cardPath(now, skill, scenario);
  if (!filePresent(currentPath))
    return { scenario, finding: `missing card: ${skill}/${scenario}` };

  const cards: ScenarioCards = { scenario };
  const baselinePath = cardPath(base, skill, scenario);
  if (!filePresent(baselinePath)) {
    cards.finding = `missing baseline card: ${skill}/${scenario}`;
  } else if (!reauthored) {
    try {
      cards.before = readGradedScores(baselinePath);
    } catch (cause) {
      if (cause instanceof InvalidRubricEvidence)
        throw new RubricEvidenceMismatch(
          `${cause.message} for ${skill}/${scenario}`,
        );
      cards.finding = `unreadable baseline card: ${skill}/${scenario}: ${failureText(cause)}`;
    }
  }
  // Every readable current card counts even when a historical pair is absent.
  try {
    cards.after = readGradedScores(currentPath);
  } catch (cause) {
    if (cause instanceof InvalidRubricEvidence)
      throw new RubricEvidenceMismatch(
        `${cause.message} for ${skill}/${scenario}`,
      );
    cards.finding ??= `unreadable card: ${skill}/${scenario}: ${failureText(cause)}`;
  }
  return cards;
}

export class GraderProviderMismatch extends Error {}

/** A campaign cannot compare unsupported grades or different rubric contracts. */
export class RubricEvidenceMismatch extends Error {}

/** Refuses comparing baseline and current cards graded by different models. */
export class GraderModelMismatch extends Error {
  readonly before: string;
  readonly after: string;

  constructor(before: string, after: string, context?: string) {
    super(
      context !== undefined
        ? `incompatible grader models for ${context}: ${quoteDiagnostic(before)} and ${quoteDiagnostic(after)}`
        : `incompatible grader models: ${quoteDiagnostic(before)} and ${quoteDiagnostic(after)}`,
    );
    this.name = "GraderModelMismatch";
    this.before = before;
    this.after = after;
  }
}

/** Checks the campaign's selected cards before evaluating any verdict or score. */
export function compareSkills(
  rebanked: ReadonlySet<string>,
  skills: readonly string[],
  base: string,
  now: string,
  preflightMethod?: GradingMethod,
): { findings: string[]; passed: boolean } {
  const selections = skills.map((skill) => {
    const reauthored = rebanked.has(skill);
    const cards = DEFAULT_SCENARIOS.map((scenario) =>
      readScenarioCards(skill, scenario, reauthored, base, now),
    );
    return { skill, reauthored, cards };
  });

  let currentMethod: GradingMethod | undefined;
  let currentJudge: string | undefined;
  let currentEffort: LaneEffort | undefined;
  for (const { skill, cards } of selections) {
    const contracts = {
      before: new Set<BaselineCard["rubricVersion"]>(),
      after: new Set<BaselineCard["rubricVersion"]>(),
    };
    for (const { scenario, before, after } of cards) {
      if (before) contracts.before.add(before.rubricVersion);
      if (after) contracts.after.add(after.rubricVersion);
      if (before?.rubricGap || after?.rubricGap)
        throw new RubricEvidenceMismatch(
          `incomplete rubric evidence for ${skill}/${scenario}`,
        );
      if (after === undefined) continue;
      if (currentMethod !== undefined && currentMethod !== after.method)
        throw new GradingMethodMismatch(currentMethod, after.method);
      currentMethod = after.method;
      if (currentJudge !== undefined && currentJudge !== after.graderProvider)
        throw new GraderProviderMismatch(
          "incompatible grader providers within current run",
        );
      currentJudge = after.graderProvider;
      const afterEffort: LaneEffort = {
        subject: normalizeEffort(after.subjectEffort),
        grader: normalizeEffort(after.graderEffort),
      };
      if (currentEffort !== undefined) {
        const currentMismatches = findEffortMismatches(
          BASELINE_PROVIDER,
          currentEffort,
          afterEffort,
        );
        if (currentMismatches.length > 0)
          throw new EffortMismatch(currentMismatches, `${skill}/${scenario}`);
      }
      currentEffort = afterEffort;
      if (before === undefined) continue;
      if (before.rubricVersion !== after.rubricVersion)
        throw new RubricEvidenceMismatch(
          `incompatible rubric evidence contracts for ${skill}/${scenario}`,
        );
      // Every historical card used here was admitted with this method.
      if (preflightMethod !== undefined && preflightMethod !== before.method) {
        const mismatch = new GradingMethodMismatch(
          preflightMethod,
          before.method,
        );
        mismatch.message = `baseline grading method changed after preflight for ${skill}/${scenario}: ${mismatch.message}`;
        throw mismatch;
      }
      if (before.method !== after.method)
        throw new GradingMethodMismatch(before.method, after.method);
      if (before.graderProvider !== after.graderProvider)
        throw new GraderProviderMismatch(
          "incompatible grader providers for " +
            skill +
            "/" +
            scenario +
            ": " +
            quoteDiagnostic(before.graderProvider ?? "") +
            " and " +
            quoteDiagnostic(after.graderProvider ?? ""),
        );
      if (
        before.graderModel !== undefined &&
        after.graderModel !== undefined &&
        before.graderModel !== after.graderModel
      )
        throw new GraderModelMismatch(
          before.graderModel,
          after.graderModel,
          `${skill}/${scenario}`,
        );
      const beforeEffort: LaneEffort = {
        subject: normalizeEffort(before.subjectEffort),
        grader: normalizeEffort(before.graderEffort),
      };
      const effortMismatches = findEffortMismatches(
        BASELINE_PROVIDER,
        beforeEffort,
        afterEffort,
      );
      if (effortMismatches.length > 0)
        throw new EffortMismatch(effortMismatches, `${skill}/${scenario}`);
    }
    // Matching pairs can still carry the same mix on both sides.
    if (contracts.before.size > 1 || contracts.after.size > 1)
      throw new RubricEvidenceMismatch(
        `mixed rubric evidence contracts for ${skill}`,
      );
  }

  const findings = selections.flatMap(({ skill, reauthored, cards }) =>
    compareSkill(skill, reauthored, base, now, cards),
  );
  return { findings, passed: findings.length === 0 };
}

function compareSkill(
  skill: string,
  reauthored: boolean,
  base: string,
  now: string,
  cards: readonly ScenarioCards[],
): string[] {
  const findings: string[] = [];
  const current = baselineLanes(verdictPath(now, skill));
  if (reauthored) {
    // A re-authored bank makes the baseline numbers mean something else, so the
    // lanes meet an absolute bar instead: no lane at all is a failure too.
    if (!lanesPassing(current))
      findings.push(`absolute bar not met: ${skill}`, ...current);
  } else {
    const baseline = baselineLanes(verdictPath(base, skill));
    if (
      baseline.length !== current.length ||
      baseline.some((lane, index) => lane !== current[index])
    ) {
      findings.push(
        `lane verdict changed: ${skill}`,
        ...baseline.map((lane) => `  baseline: ${lane}`),
        ...current.map((lane) => `  current:  ${lane}`),
      );
    }
  }
  for (const { scenario, before, after, finding } of cards) {
    if (finding !== undefined) findings.push(finding);
    if (before !== undefined && after !== undefined)
      findings.push(
        ...regressions(skill, scenario, before.scores, after.scores),
      );
  }
  return findings;
}
