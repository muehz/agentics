/**
 * Compares one finished evaluation record with the protocol an auditor pinned
 * for its unit. A result can stand in for a fresh run only when every compared
 * value is known and equal. The comparison ignores how the run ended and what
 * it scored, and it reads no files.
 */
import { isDeepStrictEqual } from "node:util";
import { skillTarget } from "../packet/target.ts";
import { comparableIdentityFields } from "../runs/retained-packet.ts";
import {
  None,
  Unknown,
  type TerminalReason,
  type TerminalRecord,
} from "../runs/terminal.ts";

type Metadata = TerminalRecord["metadata"];
type Packet = Metadata["packets"][number];
type Lane = TerminalRecord["lanes"][number];
type Stage = Metadata["providers"][number]["subject"];
type Known<T> = Exclude<T, typeof Unknown>;
type Cell = Pick<Lane, "configuration" | "scenario">;

/** A file in the campaign root and the SHA-256 of its exact bytes. */
interface FileReference {
  path: string;
  digest: string;
}

/** One unit of evidence. A canonical unit has the heading `none`. */
export interface TargetUnit {
  unit: string;
  skill: string;
  heading: string;
}

interface Environment extends Pick<
  Metadata,
  "platform" | "architecture" | "nodeVersion"
> {
  /** Exactly the CLIs of the lane and of its grader. */
  cliVersions: { provider: string; versions: string[] }[];
}

/** An environment as recorded, whose CLI versions can be unknown. */
type RecordedEnvironment = Pick<Metadata, keyof Environment>;

interface TargetStage extends Pick<
  Stage,
  "provider" | "requestedModel" | "requestedEffort"
> {
  /** The model that must have answered. */
  resolvedModel: string;
  /** Other models the vendor may use for its own work. */
  internalModels: string[];
}

interface TargetGrader extends TargetStage {
  /** How many results may name no model. The subject is never allowed any. */
  maxUnreportedResults: number;
}

interface TargetPacket extends Omit<Packet, "identity"> {
  identity: Known<Packet["identity"]>;
}

interface TargetLane extends Cell, Pick<Lane, "gradingMethod" | "baseCommit"> {
  sessions: Known<Lane["sessions"]>;
  /** Every artifact source each case was given, or an empty list. */
  artifactSources: FileReference[];
}

/** Every other metadata field, so a new one has to be compared as well. */
type Content = Omit<
  Metadata,
  "skill" | "engine" | "providers" | "packets" | keyof Environment
>;

interface TargetRun extends Content, Pick<TerminalRecord, "protocol" | "kind"> {
  skillDigest: string;
  engineDigest: string;
  provider: { subject: TargetStage; grader: TargetGrader };
  packets: TargetPacket[];
  lanes: TargetLane[];
  environment: Environment;
  /** Each cites the JSON record that shows equal capabilities and isolation. */
  equivalentEnvironments: (Environment & { evidence: FileReference })[];
}

/**
 * The protocol one unit's results must have followed. The auditor writes it
 * from the target revision before collecting any run, never from a submitted
 * run.
 */
export interface TargetProtocol extends TargetUnit {
  version: 1;
  revision: string;
  lane: string;
  /** Keyed by configuration for a workspace unit, else the one key `cycle`. */
  runs: Record<string, TargetRun>;
}

export interface EquivalenceGap {
  code:
    | "unknown"
    | "conflict"
    | "missing"
    | "extra"
    | "duplicate"
    /** Added to a conflict that a different platform may explain. */
    | "platform-dependent"
    | "evidence-unverified"
    /** The delivery does not show a session of its own for every case. */
    | "cutover-unproven"
    | "target-missing"
    | "target-unpinned"
    | "target-malformed"
    | "unit-malformed"
    | "unit-duplicate"
    | "terminal-missing"
    | TerminalReason;
  /** The compared field. Reasons that concern no single field omit it. */
  field?: string;
  at?: Cell;
}

export interface Equivalence {
  status: "match" | "gap";
  gaps: EquivalenceGap[];
  /** What was compared, or null when nothing could be. */
  basis: {
    revisions: {
      target: string;
      skill: Metadata["skill"]["source"];
      engine: string;
    };
    environments: {
      target: Environment;
      record: RecordedEnvironment;
      /** Present when only a listed equivalence admits the environment. */
      evidence?: FileReference;
    };
  } | null;
}

type Guard<T> = (value: unknown) => value is T;

const text: Guard<string> = (value): value is string =>
  typeof value === "string" && value !== "";
const flag: Guard<boolean> = (value) => typeof value === "boolean";
const count: Guard<number> = (value): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const literal =
  <const T>(...allowed: readonly T[]): Guard<T> =>
  (value): value is T =>
    allowed.includes(value as T);
const either =
  <A, B>(a: Guard<A>, b: Guard<B>): Guard<A | B> =>
  (value): value is A | B =>
    a(value) || b(value);
const list =
  <T>(item: Guard<T>): Guard<T[]> =>
  (value): value is T[] =>
    Array.isArray(value) && value.every(item);
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const dictionary =
  <T>(item: Guard<T>): Guard<Record<string, T>> =>
  (value): value is Record<string, T> =>
    isObject(value) && Object.values(value).every(item);
type Fields<T> = { [K in keyof T]-?: Guard<T[K]> };
const object =
  <T extends object>(fields: Fields<T>): Guard<T> =>
  (value): value is T =>
    isObject(value) &&
    Object.keys(value).every((key) => Object.hasOwn(fields, key)) &&
    Object.entries<Guard<unknown>>(fields).every(([key, guard]) =>
      guard(value[key]),
    );

const isSources = list(object<FileReference>({ path: text, digest: text }));
const evidenceReference = object<FileReference>({
  path: text,
  digest: (value): value is string =>
    typeof value === "string" && /^[0-9a-f]{64}$/.test(value),
});

const environmentFields: Fields<Environment> = {
  platform: text,
  architecture: text,
  nodeVersion: text,
  cliVersions: list(object({ provider: text, versions: list(text) })),
};

const stageFields: Fields<TargetStage> = {
  provider: text,
  requestedModel: text,
  requestedEffort: text,
  resolvedModel: text,
  internalModels: list(text),
};

/** The fields both validated here and compared by name below. */
const contentFields: Fields<Content> = {
  control: either(object({ configuration: text, digest: text }), literal(None)),
  scenarios: list(text),
  scenarioSubset: either(flag, literal(None)),
  controlsSkipped: either(flag, literal(None)),
  subScenarioChunkSize: either(count, literal(None)),
  imageDigest: text,
  agxDigest: text,
  fixtureDigest: text,
};

const isTarget = object<TargetProtocol>({
  version: literal(1),
  revision: text,
  unit: text,
  skill: text,
  heading: text,
  lane: text,
  runs: dictionary(
    object<TargetRun>({
      ...contentFields,
      protocol: literal(1),
      kind: literal("cycle", "graded"),
      skillDigest: text,
      engineDigest: text,
      provider: object({
        subject: object(stageFields),
        grader: object<TargetGrader>({
          ...stageFields,
          maxUnreportedResults: count,
        }),
      }),
      packets: list(
        object<TargetPacket>({
          configuration: text,
          scenario: text,
          identity: object({
            skill: text,
            shared: text,
            harness: text,
            bank: text,
            rubric: text,
            scenario: text,
            fixture: text,
          }),
          subjectInputDigest: text,
          promptDigest: text,
        }),
      ),
      lanes: list(
        object<TargetLane>({
          configuration: text,
          scenario: text,
          gradingMethod: text,
          sessions: list(
            object({ access: text, reader: flag, dispatch: flag }),
          ),
          baseCommit: text,
          artifactSources: isSources,
        }),
      ),
      environment: object(environmentFields),
      equivalentEnvironments: list(
        object<Environment & { evidence: FileReference }>({
          ...environmentFields,
          evidence: evidenceReference,
        }),
      ),
    }),
  ),
});

function holdsUnknown(value: unknown): boolean {
  return (
    value === Unknown ||
    (typeof value === "object" &&
      value !== null &&
      Object.values(value).some(holdsUnknown))
  );
}

/**
 * Compares lists without regard to order, because none of the compared lists
 * has one. Every item must occur equally often in both.
 */
function same(a: unknown, b: unknown): boolean {
  if (!Array.isArray(a) || !Array.isArray(b)) return isDeepStrictEqual(a, b);
  const occurrences = (items: unknown[], item: unknown) =>
    items.filter((other) => isDeepStrictEqual(item, other)).length;
  return (
    a.length === b.length &&
    a.every((item) => occurrences(a, item) === occurrences(b, item))
  );
}

const sameCell = (a: Cell, b: Cell) =>
  a.configuration === b.configuration && a.scenario === b.scenario;

/**
 * Accepts a decoded target only when it belongs to `unit` and `revision` and
 * states one known value for every compared field of every expected cell.
 */
export function parseTarget(
  value: unknown,
  unit: TargetUnit,
  revision: string,
): TargetProtocol | null {
  if (!isTarget(value) || holdsUnknown(value)) return null;
  const canonical = unit.unit === "canonical";
  const names = canonical ? ["cycle"] : ["with_skill", "without_skill"];
  return value.revision === revision &&
    value.unit === unit.unit &&
    value.skill === unit.skill &&
    value.heading === unit.heading &&
    same(Object.keys(value.runs), names) &&
    names.every((name) => {
      const run = value.runs[name]!;
      return canonical
        ? run.kind === "cycle" &&
            complete(run, [
              "with_skill",
              ...(run.control === None ? [] : [run.control.configuration]),
            ])
        : run.kind === "graded" &&
            same(run.scenarios, [unit.heading]) &&
            complete(run, [name]);
    })
    ? value
    : null;
}

/** Whether a target run covers each of its cells and CLIs exactly once. */
function complete(run: TargetRun, configurations: string[]): boolean {
  const cells = configurations.flatMap((configuration) =>
    run.scenarios.map((scenario) => ({ configuration, scenario })),
  );
  // Checked both ways, so a repeated cell cannot make room for an extra entry.
  const oneEach = (items: readonly Cell[], others: readonly Cell[]) =>
    items.every(
      (item) => others.filter((other) => sameCell(item, other)).length === 1,
    );
  const covers = (entries: readonly Cell[]) =>
    oneEach(cells, entries) && oneEach(entries, cells);
  const providers = usedProviders(run);
  return (
    cells.length > 0 &&
    covers(run.packets) &&
    covers(run.lanes) &&
    run.lanes.every((lane) => lane.sessions.length > 0) &&
    [run.environment, ...run.equivalentEnvironments].every(
      ({ cliVersions }) =>
        same(
          cliVersions.map((entry) => entry.provider),
          providers,
        ) && cliVersions.every((entry) => entry.versions.length > 0),
    )
  );
}

const usedProviders = ({ provider }: TargetRun) => [
  ...new Set([provider.subject.provider, provider.grader.provider]),
];

/** Facts the caller read from files, each checked against its digest. */
interface VerifiedFacts {
  /** Decoded delivery files by their path in the record. */
  deliveries: ReadonlyMap<string, unknown>;
  /** Digests of the capability evidence that was read and matched. */
  evidence: ReadonlySet<string>;
}

/** Content that can depend on the platform it was built on. */
const platformBound = new Set([
  "imageDigest",
  "agxDigest",
  "fixtureDigest",
  "lanes.baseCommit",
]);

/**
 * Compares the target's lane and that lane's grader. Other lanes of the record
 * never matter. Commits may differ while all content is equal, and an
 * environment may differ only as the target lists it.
 */
export function compareProtocol(
  record: TerminalRecord,
  target: TargetProtocol,
  facts: VerifiedFacts,
): Equivalence {
  const { metadata } = record;
  const lanes = record.lanes.filter(({ lane }) => lane === target.lane);
  const name = target.heading === None ? "cycle" : lanes[0]?.configuration;
  const gaps: EquivalenceGap[] = [];
  const gap = (code: EquivalenceGap["code"], field: string, at?: Cell) => {
    const found: EquivalenceGap = {
      code,
      field,
      ...(at && {
        at: { configuration: at.configuration, scenario: at.scenario },
      }),
    };
    if (!gaps.some((known) => isDeepStrictEqual(known, found)))
      gaps.push(found);
  };
  if (name === undefined || !Object.hasOwn(target.runs, name)) {
    if (name === undefined) gap("missing", "lanes");
    else gap("conflict", "lanes.configuration");
    return { status: "gap", gaps, basis: null };
  }
  const run = target.runs[name]!;
  const moved = (["platform", "architecture"] as const).some(
    (key) =>
      metadata[key] !== Unknown && metadata[key] !== run.environment[key],
  );
  const check = (
    field: string,
    actual: unknown,
    expected: unknown,
    at?: Cell,
  ) => {
    if (actual === undefined || holdsUnknown(actual))
      return gap("unknown", field, at);
    if (same(actual, expected)) return;
    gap("conflict", field, at);
    if (moved && platformBound.has(field)) gap("platform-dependent", field, at);
  };
  /** Compares cells that must cover the expected ones exactly once. */
  const cover = <A extends Cell, E extends Cell>(
    field: string,
    actual: readonly A[],
    expected: readonly E[],
    compare: (actual: A, expected: E) => void,
  ) => {
    for (const cell of expected) {
      const found = actual.filter((entry) => sameCell(entry, cell));
      if (found.length !== 1)
        gap(found.length === 0 ? "missing" : "duplicate", field, cell);
      for (const entry of found) compare(entry, cell);
    }
    for (const entry of actual)
      if (!expected.some((cell) => sameCell(entry, cell)))
        gap("extra", field, entry);
  };

  check("protocol", record.protocol, run.protocol);
  check("kind", record.kind, run.kind);
  check("skill.name", metadata.skill.name, target.skill);
  check("skill.asset", metadata.skill.asset, skillTarget(target.skill).asset);
  check("skill.digest", metadata.skill.digest, run.skillDigest);
  for (const [key, value] of Object.entries(metadata.skill.source))
    if (value === Unknown) gap("unknown", `skill.source.${key}`);
  check(
    "engine.contentDigest",
    metadata.engine.contentDigest,
    run.engineDigest,
  );
  if (metadata.engine.revision === Unknown) gap("unknown", "engine.revision");
  for (const key of Object.keys(contentFields) as (keyof Content)[])
    check(key, metadata[key], run[key]);

  const providers = metadata.providers.filter(
    ({ lane }) => lane === target.lane,
  );
  if (providers.length !== 1)
    gap(providers.length === 0 ? "missing" : "duplicate", "providers");
  for (const { subject, grader } of providers) {
    const stages = [
      ["subject", subject, run.provider.subject, 0],
      [
        "grader",
        grader,
        run.provider.grader,
        run.provider.grader.maxUnreportedResults,
      ],
    ] as const;
    for (const [stage, actual, expected, silent] of stages) {
      for (const key of [
        "provider",
        "requestedModel",
        "requestedEffort",
      ] as const)
        check(`providers.${stage}.${key}`, actual[key], expected[key]);
      const { resolvedModel, internalModels } = expected;
      const models =
        actual.resolvedModels.length > 0 ? actual.resolvedModels : Unknown;
      check(`providers.${stage}.resolvedModels`, models, [
        ...new Set([
          resolvedModel,
          ...internalModels.filter((model) => models.includes(model)),
        ]),
      ]);
      check(
        `providers.${stage}.unreportedResults`,
        actual.unreportedResults,
        Math.min(actual.unreportedResults, silent),
      );
    }
  }

  cover("packets", metadata.packets, run.packets, (actual, expected) => {
    if (actual.identity === Unknown)
      gap("unknown", "packets.identity", expected);
    else
      for (const role of ["skill", ...comparableIdentityFields] as const)
        check(
          `packets.identity.${role}`,
          actual.identity[role],
          expected.identity[role],
          expected,
        );
    for (const key of ["subjectInputDigest", "promptDigest"] as const)
      check(`packets.${key}`, actual[key], expected[key], expected);
  });

  cover("lanes", lanes, run.lanes, (actual, expected) => {
    for (const key of ["gradingMethod", "sessions", "baseCommit"] as const)
      check(`lanes.${key}`, actual[key], expected[key], expected);
    const openings = caseOpenings(actual, facts.deliveries);
    if (!openings) return gap("cutover-unproven", "lanes.delivery", expected);
    for (const opening of openings)
      check(
        "lanes.artifactSources",
        stagedSources(opening),
        expected.artifactSources,
        expected,
      );
  });

  const environment = {
    platform: metadata.platform,
    architecture: metadata.architecture,
    nodeVersion: metadata.nodeVersion,
    cliVersions: usedProviders(run).map((provider) => {
      const found = metadata.cliVersions.filter(
        (entry) => entry.provider === provider,
      );
      const versions = found.length === 1 ? found[0]!.versions : Unknown;
      return { provider, versions: versions.length > 0 ? versions : Unknown };
    }),
  };
  const equivalents = sameEnvironment(environment, run.environment)
    ? []
    : run.equivalentEnvironments.filter((listed) =>
        sameEnvironment(environment, listed),
      );
  const admitted = equivalents.find(({ evidence }) =>
    facts.evidence.has(evidence.digest),
  );
  if (!admitted) {
    const expected = environmentValues(run.environment);
    for (const [field, value] of environmentValues(environment))
      check(field, value, expected.get(field));
    if (equivalents.length > 0) gap("evidence-unverified", "environment");
  }

  return {
    status: gaps.length === 0 ? "match" : "gap",
    gaps,
    basis: {
      revisions: {
        target: target.revision,
        skill: metadata.skill.source,
        engine: metadata.engine.revision,
      },
      environments: {
        target: run.environment,
        record: environment,
        ...(admitted && { evidence: admitted.evidence }),
      },
    },
  };
}

const environmentValues = (environment: RecordedEnvironment) =>
  new Map<string, unknown>([
    ["platform", environment.platform],
    ["architecture", environment.architecture],
    ["nodeVersion", environment.nodeVersion],
    ...environment.cliVersions.map(
      ({ provider, versions }) =>
        [`cliVersions.${provider}`, versions] as const,
    ),
  ]);

/** Whether both name the same values. Both list the same providers. */
function sameEnvironment(a: RecordedEnvironment, b: Environment): boolean {
  const expected = environmentValues(b);
  return [...environmentValues(a)].every(([field, value]) =>
    same(value, expected.get(field)),
  );
}

/**
 * Returns the opening of every case, or null unless the lane's own subject
 * delivery shows a separate conversation for each. Runs from before cases were
 * separated cannot show that, and no timestamp can stand in for it.
 */
function caseOpenings(
  lane: Lane,
  deliveries: VerifiedFacts["deliveries"],
): unknown[] | null {
  const delivery = lane.delivery && deliveries.get(lane.delivery.path);
  if (
    !isObject(delivery) ||
    delivery["kind"] !== "subject" ||
    (["run", "attempt", "lane", "scenario", "configuration"] as const).some(
      (key) => delivery[key] !== lane[key],
    )
  )
    return null;
  const { turns } = delivery;
  if (!Array.isArray(turns) || turns.length === 0) return null;
  const openings: unknown[] = [];
  const last = new Map<string, number>();
  for (const turn of turns as unknown[]) {
    if (!isObject(turn) || !text(turn["caseId"])) return null;
    const { caseId, turn: number, opening } = turn;
    const next = (last.get(caseId as string) ?? 0) + 1;
    if (number !== next) return null;
    last.set(caseId as string, next);
    if (next === 1) openings.push(opening);
    else if (opening !== undefined) return null;
  }
  return openings;
}

/** The sources one case was given. The runner omits an empty list. */
function stagedSources(opening: unknown): FileReference[] | undefined {
  if (!isObject(opening)) return;
  const { artifactSources = [] } = opening;
  return isSources(artifactSources) ? artifactSources : undefined;
}
