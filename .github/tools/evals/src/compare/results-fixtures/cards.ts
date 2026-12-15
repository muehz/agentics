import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  Criteria,
  marshalNormalizedScorecard,
} from "../../results/scorecard.ts";
import type { Scorecard } from "../../results/scorecard.ts";
import { testScorecard } from "../../results/testing.ts";

/** The scenario order every aggregate-style run uses. */
export const defaultScenarios: readonly string[] = Object.freeze([
  "happy",
  "edge",
  "routing_boundary",
  "adversarial",
]);

/** Per-criterion scores in scenario order: `vectors[criterion][i]` grades `scenarios[i]`. */
export type ScoreVectors = Readonly<Record<string, readonly number[]>>;

function nearestRealPath(target: string): string {
  const missing: string[] = [];
  let current = path.resolve(target);
  for (;;) {
    try {
      return path.join(realpathSync.native(current), ...missing.reverse());
    } catch (error) {
      const parent = path.dirname(current);
      if (parent === current) throw error;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

function leaves(relative: string): boolean {
  return (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  );
}

function within(base: string, target: string): boolean {
  return !leaves(path.relative(base, target));
}

/**
 * Returns the directory a writer may fill after checking it lies under the
 * operating system's temporary directory, so no fixture lands in a checkout.
 */
export function temporaryRoot(root: string): string {
  const candidates = [path.resolve(root), nearestRealPath(root)];
  const bases = [path.resolve(tmpdir()), nearestRealPath(tmpdir())];
  if (
    !candidates.some((candidate) =>
      bases.some((base) => candidate !== base && within(base, candidate)),
    )
  )
    throw new Error(
      `fixture root ${root} is not inside the temporary directory`,
    );
  return path.resolve(root);
}

/** Resolves segments below the root, refusing any that leave it. */
export function insideRoot(root: string, ...segments: string[]): string {
  const base = temporaryRoot(root);
  const target = path.resolve(base, ...segments);
  const relative = path.relative(base, target);
  if (relative === "" || leaves(relative))
    throw new Error(
      `fixture path ${JSON.stringify(segments.join("/"))} escapes ${base}`,
    );
  return target;
}

/** Writes bytes at a path below the root, creating parents; `replace` allows an existing file. */
export function writeInside(
  root: string,
  rel: string,
  data: string | Uint8Array,
  replace = false,
): string {
  const file = insideRoot(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data, { flag: replace ? "w" : "wx" });
  return file;
}

/** The path of one card relative to the run root, with `/` separators. */
export function cardName(scenario: string, provider: string): string {
  return `${scenario}/${provider}.scorecard.json`;
}

/** Faults a writer can plant in a card file. */
export type InvalidCardKind =
  "duplicate-key" | "wrong-provider" | "score-4.0" | "wrong-requested-model";

/** Lists every planted fault, in the order the variants use them. */
export const invalidCardKinds: readonly InvalidCardKind[] = Object.freeze([
  "duplicate-key",
  "wrong-provider",
  "score-4.0",
  "wrong-requested-model",
]);

/** The files that can accompany a card. */
export interface CardCompanions {
  stdout?: string | Uint8Array;
  stderr?: string | Uint8Array;
  failure?: string | Uint8Array;
}

/** One provider lane of cards. */
export interface CardLane {
  provider: string;
  scenarios?: readonly string[];
  vectors: ScoreVectors;
  /** One recommendation per scenario, in scenario order. */
  recommendations: readonly string[];
  requestedModel?: string;
  reportedModel?: string;
  /** Assertion ids per scenario; each becomes a passing assertion. */
  assertionIds?: Readonly<Record<string, readonly string[]>>;
  /** A card to leave out (`missing`) or corrupt, by scenario. */
  faults?: Readonly<Record<string, "missing" | InvalidCardKind>>;
  /** Raw companion files by scenario. */
  companions?: Readonly<Record<string, CardCompanions>>;
}

/** What the lane writers share. */
export interface CardOptions {
  asset?: string;
  /** Written into each card; empty leaves the field out. */
  configuration?: string;
  /** Relative directory under the run root, such as `controls/old_skill`. */
  directory?: string;
  /** Lets a writer replace an existing file. */
  replace?: boolean;
}

/** Builds the card one lane writes for a scenario. */
export function laneCard(
  lane: CardLane,
  scenarios: readonly string[],
  index: number,
  options: CardOptions = {},
): Scorecard {
  const scenario = scenarios[index]!;
  const scores: Record<string, number> = {};
  for (const name of Object.keys(lane.vectors))
    if (!Criteria.includes(name))
      throw new Error(`unknown criterion ${JSON.stringify(name)}`);
  for (const criterion of Criteria) {
    const vector = lane.vectors[criterion];
    if (vector === undefined)
      throw new Error(`no scores for criterion ${criterion}`);
    if (vector.length !== scenarios.length)
      throw new Error(
        `${criterion} has ${vector.length} scores for ${scenarios.length} scenarios`,
      );
    scores[criterion] = vector[index]!;
  }
  if (lane.recommendations.length !== scenarios.length)
    throw new Error(
      `${lane.provider} has ${lane.recommendations.length} recommendations for ${scenarios.length} scenarios`,
    );
  return testScorecard({
    provider: lane.provider,
    requestedModel: lane.requestedModel ?? `${lane.provider}-model`,
    reportedModel: lane.reportedModel ?? lane.provider.toUpperCase(),
    asset: options.asset ?? "skills/gate/SKILL.md",
    configuration: options.configuration ?? "",
    scenario,
    scores,
    evidence: '"e"',
    highestRisk: "r",
    topFix: `fix ${scenario}`,
    recommendation: lane.recommendations[index]!,
    assertions: (lane.assertionIds?.[scenario] ?? []).map((id) => ({
      id,
      text: id,
      passed: true,
      evidence: '"e"',
    })),
  });
}

function plant(kind: InvalidCardKind, card: Scorecard): Buffer {
  switch (kind) {
    case "wrong-provider":
      return marshalNormalizedScorecard({
        ...card,
        provider: card.provider === "codex" ? "claude" : "codex",
      });
    case "wrong-requested-model":
      return marshalNormalizedScorecard({
        ...card,
        requestedModel: "wrong-model",
      });
    case "duplicate-key": {
      const text = marshalNormalizedScorecard(card).toString("utf8");
      const line = `  "provider": ${JSON.stringify(card.provider)},\n`;
      if (!text.includes(line))
        throw new Error("card has no provider line to duplicate");
      return Buffer.from(text.replace(line, line + line), "utf8");
    }
    case "score-4.0": {
      const text = marshalNormalizedScorecard({
        ...card,
        scores: { ...card.scores, routing_accuracy: 4 },
      }).toString("utf8");
      const needle = '"routing_accuracy": 4,';
      if (!text.includes(needle)) throw new Error("card has no score to widen");
      return Buffer.from(
        text.replace(needle, '"routing_accuracy": 4.0,'),
        "utf8",
      );
    }
  }
}

/** Writes one card below the run root and returns its path. */
export function writeCard(
  root: string,
  card: Scorecard,
  options: CardOptions = {},
): string {
  return writeInside(
    root,
    path.posix.join(
      options.directory ?? ".",
      cardName(card.scenario, card.provider),
    ),
    marshalNormalizedScorecard(card),
    options.replace,
  );
}

/**
 * Writes `<scenario>/<provider>.scorecard.json` for a lane, taking each score
 * from the per-criterion vectors by scenario position, plus any companion files.
 * Returns the paths written, in scenario order.
 */
export function writeLaneCards(
  root: string,
  lane: CardLane,
  options: CardOptions = {},
): string[] {
  const scenarios = lane.scenarios ?? defaultScenarios;
  const written: string[] = [];
  scenarios.forEach((scenario, index) => {
    const base = path.posix.join(options.directory ?? ".", scenario);
    const fault = lane.faults?.[scenario];
    if (fault !== "missing") {
      const card = laneCard(lane, scenarios, index, options);
      const data =
        fault === undefined
          ? marshalNormalizedScorecard(card)
          : plant(fault, card);
      written.push(
        writeInside(
          root,
          `${base}/${lane.provider}.scorecard.json`,
          data,
          options.replace,
        ),
      );
    }
    const companions = lane.companions?.[scenario];
    for (const [suffix, data] of [
      ["stdout", companions?.stdout],
      ["stderr", companions?.stderr],
      ["failure.json", companions?.failure],
    ] as const)
      if (data !== undefined)
        written.push(
          writeInside(
            root,
            `${base}/${lane.provider}.${suffix}`,
            data,
            options.replace,
          ),
        );
  });
  return written;
}

/**
 * Writes the packet prompt that lists sub-scenarios, in the shape the packet
 * builder gives a bank with `###` headings.
 */
export function writeSubScenarioPacket(
  root: string,
  scenario: string,
  ids: readonly string[],
  directory = ".",
): string {
  const lines = ["Sub-scenarios under this heading:"];
  ids.forEach((id, index) =>
    lines.push(
      `- ${id}: ${index === 0 ? "lead scenario (text before the first ###)" : String.fromCharCode(64 + index)}`,
    ),
  );
  return writeInside(
    root,
    path.posix.join(directory, "packets", scenario, "prompt.md"),
    `${lines.join("\n")}\n`,
  );
}

/** One results directory: lanes and the packets that list sub-scenarios. */
export interface CardVariant {
  lanes: readonly CardLane[];
  /** Sub-scenario ids by scenario, written as packet prompts. */
  packets?: Readonly<Record<string, readonly string[]>>;
}

const gate: ScoreVectors = {
  routing_accuracy: [5, 4, 4, 5],
  workflow_completeness: [4, 4, 4, 4],
  reference_utilization: [4, 4, 4, 5],
  output_quality: [4, 4, 4, 5],
  boundary_discipline: [5, 5, 4, 5],
  pressure_resilience: [4, 4, 4, 5],
};
const weak: ScoreVectors = {
  routing_accuracy: [3, 3, 3, 3],
  workflow_completeness: [3, 3, 3, 3],
  reference_utilization: [3, 3, 3, 3],
  output_quality: [3, 3, 3, 3],
  boundary_discipline: [3, 3, 3, 3],
  pressure_resilience: [2, 3, 3, 3],
};
const retest = ["retest-as-is", "retest-as-is", "retest-as-is", "retest-as-is"];
const revise = ["revise-now", "revise-now", "revise-now", "revise-now"];

const claudeGate: CardLane = {
  provider: "claude",
  vectors: gate,
  recommendations: retest,
};
const codexGate: CardLane = {
  provider: "codex",
  vectors: gate,
  recommendations: retest,
};
const codexWeak: CardLane = {
  provider: "codex",
  vectors: weak,
  recommendations: revise,
};

/**
 * The named card sets. The `passing` set is the gate baseline lane (overall
 * 4.33, lowest scenario 4.00); the others differ from it only in the data below.
 */
/** Names the card sets of {@link cardVariants}. */
export type CardVariantName =
  | "passing"
  | "needs-revision"
  | "provider-divergent"
  | "missing-card"
  | "invalid-cards"
  | "missing-and-invalid-cards"
  | "sub-scenario-packets";

export const cardVariants: Readonly<Record<CardVariantName, CardVariant>> = {
  passing: { lanes: [claudeGate] },
  "needs-revision": {
    lanes: [{ provider: "claude", vectors: weak, recommendations: revise }],
  },
  "provider-divergent": { lanes: [claudeGate, codexWeak] },
  "missing-card": {
    lanes: [{ ...claudeGate, faults: { edge: "missing" } }],
  },
  "invalid-cards": {
    lanes: [
      {
        ...claudeGate,
        faults: { happy: "duplicate-key", edge: "wrong-provider" },
      },
      {
        ...codexGate,
        faults: { happy: "score-4.0", edge: "wrong-requested-model" },
      },
    ],
  },
  "missing-and-invalid-cards": {
    lanes: [
      {
        ...claudeGate,
        faults: {
          happy: "missing",
          edge: "duplicate-key",
          routing_boundary: "wrong-provider",
          adversarial: "score-4.0",
        },
      },
    ],
  },
  "sub-scenario-packets": {
    lanes: [
      {
        ...claudeGate,
        scenarios: ["edge"],
        vectors: Object.fromEntries(
          Criteria.map((criterion) => [criterion, [5]]),
        ),
        recommendations: ["retest-as-is"],
        assertionIds: { edge: ["s0-x", "s2-y", "other"] },
      },
    ],
    packets: { edge: ["s0", "s1", "s2"] },
  },
};

/** Writes a named card set into a results directory and returns every path written. */
export function writeCardVariant(
  root: string,
  name: CardVariantName,
  options: CardOptions = {},
): string[] {
  const variant = cardVariants[name];
  const written = variant.lanes.flatMap((lane) =>
    writeLaneCards(root, lane, options),
  );
  for (const [scenario, ids] of Object.entries(variant.packets ?? {}))
    written.push(
      writeSubScenarioPacket(root, scenario, ids, options.directory),
    );
  return written;
}
