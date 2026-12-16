import {
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  type Stats,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encodeByteString } from "../../encoding/byte-string.ts";
import { marshal } from "../../encoding/json-write.ts";
import { Criteria } from "../../results/scorecard.ts";
import {
  cardVariants,
  defaultScenarios,
  insideRoot,
  temporaryRoot,
  writeCardVariant,
  writeInside,
  writeLaneCards,
  type CardLane,
  type CardVariantName,
} from "./cards.ts";

/** A provider and the model the run requested for it. */
export interface RecordProvider {
  name: string;
  requestedModel: string;
  graderProvider?: string;
  graderModel?: string;
  effort?: string;
  graderEffort?: string;
}

/** The comparison lane a paired run records. */
export interface RecordControl {
  configuration: string;
  digest: string | null;
}

type SourceValue = string | number | boolean | null;

/** The fields of `cycle.json` with defaults matching the retained fixtures. */
export interface CycleRecordInput {
  version?: number;
  kind?: string;
  name?: string;
  asset?: string;
  digest?: string | null;
  source?: Readonly<Record<string, SourceValue>>;
  /** `null` leaves the field out, for a current-only run. */
  control?: RecordControl | null;
  providers?: readonly RecordProvider[];
  scenarios?: readonly string[];
  startedAt?: string;
}

const digestOf = (digit: string) => digit.repeat(64);

type Node =
  | SourceValue
  | readonly Node[]
  | { readonly fields: readonly (readonly [string, Node])[] };

function pretty(node: Node, depth: number): string {
  if (node === null || typeof node !== "object") return marshal(node);
  const inner = "  ".repeat(depth + 1);
  const outer = "  ".repeat(depth);
  if (Array.isArray(node)) {
    const items = node as readonly Node[];
    if (items.length === 0) return "[]";
    return `[\n${items.map((item) => inner + pretty(item, depth + 1)).join(",\n")}\n${outer}]`;
  }
  const { fields } = node as {
    fields: readonly (readonly [string, Node])[];
  };
  if (fields.length === 0) return "{}";
  return `{\n${fields.map(([key, value]) => `${inner}${marshal(key)}: ${pretty(value, depth + 1)}`).join(",\n")}\n${outer}}`;
}

/** The encoder sorts map keys by byte order. */
function sortedFields(
  record: Readonly<Record<string, SourceValue>>,
): readonly (readonly [string, Node])[] {
  return Object.entries(record).sort(([a], [b]) =>
    Buffer.compare(encodeByteString(a), encodeByteString(b)),
  );
}

/** Renders `cycle.json` with declared field order, two-space indentation, and a trailing newline. */
export function cycleRecordText(input: CycleRecordInput = {}): string {
  const name = input.name ?? "x";
  const control = input.control === undefined ? null : input.control;
  const fields: (readonly [string, Node])[] = [
    ["version", input.version ?? 1],
    ["kind", input.kind ?? "skill"],
    ["name", name],
    ["asset", input.asset ?? `skills/${name}/SKILL.md`],
    ["digest", input.digest === undefined ? digestOf("a") : input.digest],
    [
      "source",
      {
        fields: sortedFields(
          input.source ?? { kind: "worktree", commit: null, dirty: null },
        ),
      },
    ],
  ];
  if (control !== null)
    fields.push([
      "control",
      {
        fields: [
          ["configuration", control.configuration],
          ["digest", control.digest],
        ],
      },
    ]);
  fields.push(
    [
      "providers",
      (
        input.providers ?? [
          { name: "claude", requestedModel: "claude-model" },
          { name: "codex", requestedModel: "codex-model" },
        ]
      ).map((provider) => {
        const providerFields: (readonly [string, Node])[] = [
          ["name", provider.name],
          ["requested_model", provider.requestedModel],
        ];
        if (provider.graderProvider)
          providerFields.push(["grader_provider", provider.graderProvider]);
        if (provider.graderModel !== undefined && provider.graderModel !== "")
          providerFields.push(["grader_model", provider.graderModel]);
        if (provider.effort !== undefined && provider.effort !== "")
          providerFields.push(["effort", provider.effort]);
        if (provider.graderEffort !== undefined && provider.graderEffort !== "")
          providerFields.push(["grader_effort", provider.graderEffort]);
        return { fields: providerFields };
      }),
    ],
    ["scenarios", [...(input.scenarios ?? defaultScenarios)]],
    ["started_at", input.startedAt ?? "2026-01-02T03:04:05Z"],
  );
  return `${pretty({ fields }, 0)}\n`;
}

/** The record a paired run defaults to: an `old_skill` control with its own digest. */
export const pairedControl: RecordControl = Object.freeze({
  configuration: "old_skill",
  digest: digestOf("b"),
});

/** Writes `cycle.json` below the run root and returns its path. */
export function writeCycleRecord(
  root: string,
  input: CycleRecordInput = {},
): string {
  return writeInside(root, "cycle.json", cycleRecordText(input));
}

/** The committed `configurations.json` and packets of a two-scenario, two-provider paired run. */
export const pairedBase = fileURLToPath(
  new URL("../fixtures/paired-old-skill/", import.meta.url),
);

/** Scenarios of the committed paired base, in manifest order. */
export const pairedScenarios: readonly string[] = Object.freeze([
  "happy",
  "edge",
]);

function copyTree(source: string, target: string): void {
  mkdirSync(target, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) copyTree(from, to);
    else if (entry.isFile()) copyFileSync(from, to, constants.COPYFILE_EXCL);
    else
      throw new Error(`paired base entry ${from} is not a file or directory`);
  }
}

/**
 * Copies the committed paired base into a destination that is absent or an
 * empty directory, byte for byte. Anything already there is refused: the copy
 * is made entry by entry because the overwrite rules of `fs.cpSync` for a
 * destination directory that already exists differ between Node releases.
 */
export function copyPairedBase(destination: string): void {
  const target = temporaryRoot(destination);
  let existing: Stats | undefined;
  try {
    existing = lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (existing !== undefined) {
    if (!existing.isDirectory() || readdirSync(target).length > 0)
      throw new Error(
        `${target} already exists and is not an empty directory; the paired base is not copied over existing files`,
      );
  }
  copyTree(pairedBase, target);
}

/** The grades of one paired run. */
export interface PairedGrades {
  current: number;
  control: number;
  /** Lowers the current score of one criterion for one provider, in every scenario. */
  lowered?: readonly { provider: string; criterion: string; grade: number }[];
  /** Leaves one card out. */
  withoutCards?: readonly {
    configuration: "with_skill" | "old_skill";
    provider: string;
    scenario: string;
  }[];
}

/** Named score sets for paired runs; the cards of every set differ only in these scores. */
export const pairedVariants = {
  clean: { current: 5, control: 5 },
  "drop-claude-routing": {
    current: 5,
    control: 5,
    lowered: [{ provider: "claude", criterion: "routing_accuracy", grade: 4 }],
  },
  "drop-claude-output": {
    current: 5,
    control: 5,
    lowered: [{ provider: "claude", criterion: "output_quality", grade: 4 }],
  },
  "bar-codex-reference": {
    current: 5,
    control: 5,
    lowered: [
      { provider: "codex", criterion: "reference_utilization", grade: 3 },
    ],
  },
  "missing-current-card": {
    current: 5,
    control: 5,
    withoutCards: [
      { configuration: "with_skill", provider: "claude", scenario: "edge" },
    ],
  },
} as const satisfies Record<string, PairedGrades>;

export type PairedVariantName = keyof typeof pairedVariants;

const pairedProviders: readonly RecordProvider[] = Object.freeze([
  { name: "claude", requestedModel: "claude-model" },
  { name: "codex", requestedModel: "codex-model" },
]);

function pairedLane(
  grades: PairedGrades,
  configuration: "with_skill" | "old_skill",
  provider: RecordProvider,
): CardLane {
  const base = configuration === "with_skill" ? grades.current : grades.control;
  const vectors: Record<string, number[]> = {};
  for (const criterion of Criteria) {
    const lowered =
      configuration === "with_skill"
        ? grades.lowered?.find(
            (item) =>
              item.provider === provider.name && item.criterion === criterion,
          )
        : undefined;
    vectors[criterion] = pairedScenarios.map(() => lowered?.grade ?? base);
  }
  const faults: Record<string, "missing"> = {};
  for (const item of grades.withoutCards ?? [])
    if (item.configuration === configuration && item.provider === provider.name)
      faults[item.scenario] = "missing";
  return {
    provider: provider.name,
    scenarios: pairedScenarios,
    vectors,
    recommendations: pairedScenarios.map(() => "retest-as-is"),
    requestedModel: provider.requestedModel,
    reportedModel: "alias",
    faults,
  };
}

/**
 * Writes a paired run: the committed base, the cards of both configurations for
 * the scores given, and `cycle.json`. The cards differ between variants only in
 * their scores.
 */
export function writePairedRun(
  destination: string,
  variant: PairedVariantName | PairedGrades,
  record: CycleRecordInput = {},
): void {
  const grades: PairedGrades =
    typeof variant === "string" ? pairedVariants[variant] : variant;
  copyPairedBase(destination);
  for (const configuration of ["with_skill", "old_skill"] as const)
    for (const provider of pairedProviders)
      writeLaneCards(destination, pairedLane(grades, configuration, provider), {
        asset: "skills/x/SKILL.md",
        configuration,
        directory: configuration === "with_skill" ? "." : "controls/old_skill",
      });
  writeCycleRecord(destination, {
    control: pairedControl,
    providers: pairedProviders,
    scenarios: pairedScenarios,
    ...record,
  });
}

interface DecideRun {
  variant: PairedVariantName;
  record?: CycleRecordInput;
}

interface DecideFixture {
  runs: readonly DecideRun[];
  /** Names the first run again as the confirming run. */
  confirmIsRun?: boolean;
}

const first = "2026-01-02T03:04:05Z";
const second = "2026-01-03T03:04:05Z";

/**
 * Named run sets for `decide`. The second run, when present, started later so
 * the stamp source line has a clear latest run.
 */
export const decideFixtures = {
  "keep-single": { runs: [{ variant: "clean" }] },
  "run-again-unconfirmed": { runs: [{ variant: "drop-claude-routing" }] },
  "revert-confirmed": {
    runs: [
      { variant: "drop-claude-routing" },
      { variant: "drop-claude-routing" },
    ],
  },
  "keep-two-runs-differ": {
    runs: [
      { variant: "drop-claude-routing" },
      { variant: "drop-claude-output" },
    ],
  },
  "incomplete-run": { runs: [{ variant: "missing-current-card" }] },
  "refuse-no-control": {
    runs: [{ variant: "clean", record: { control: null } }],
  },
  "refuse-without-skill-control": {
    runs: [
      {
        variant: "clean",
        record: { control: { configuration: "without_skill", digest: null } },
      },
    ],
  },
  "refuse-missing-digest": {
    runs: [{ variant: "clean", record: { digest: null } }],
  },
  "refuse-missing-control-digest": {
    runs: [
      {
        variant: "clean",
        record: { control: { configuration: "old_skill", digest: null } },
      },
    ],
  },
  "refuse-same-run": { runs: [{ variant: "clean" }], confirmIsRun: true },
  "refuse-different-digest": {
    runs: [
      { variant: "clean" },
      { variant: "clean", record: { digest: digestOf("d") } },
    ],
  },
  "refuse-different-scenarios": {
    runs: [
      { variant: "clean" },
      { variant: "clean", record: { scenarios: ["happy"] } },
    ],
  },
  "refuse-different-lanes": {
    runs: [
      { variant: "clean" },
      {
        variant: "clean",
        record: {
          providers: [{ name: "claude", requestedModel: "claude-model" }],
        },
      },
    ],
  },
} as const satisfies Record<string, DecideFixture>;

export type DecideFixtureName = keyof typeof decideFixtures;

/** Where a decide fixture put its runs. */
export interface DecideFixturePaths {
  results: string;
  confirm?: string;
}

/** Writes `run` and, for a second run, `confirm` below the root; returns both paths. */
export function writeDecideFixture(
  root: string,
  name: DecideFixtureName,
): DecideFixturePaths {
  const fixture: DecideFixture = decideFixtures[name];
  const paths: DecideFixturePaths = { results: insideRoot(root, "run") };
  fixture.runs.forEach((run, index) => {
    const dir = index === 0 ? paths.results : insideRoot(root, "confirm");
    writePairedRun(dir, run.variant, {
      startedAt: index === 0 ? first : second,
      ...run.record,
    });
    if (index > 0) paths.confirm = dir;
  });
  if (fixture.confirmIsRun) paths.confirm = paths.results;
  return paths;
}

/** What `writeCurrentRun` records about the run. */
export interface CurrentRunOptions {
  variant: CardVariantName;
  record?: CycleRecordInput;
}

/**
 * Writes a current-only run: the named card set with the `with_skill`
 * configuration, and a `cycle.json` that names its providers and scenarios.
 */
export function writeCurrentRun(
  root: string,
  options: CurrentRunOptions,
): void {
  temporaryRoot(root);
  const name = options.record?.name ?? "x";
  const variant = cardVariants[options.variant];
  writeCardVariant(root, options.variant, {
    asset: options.record?.asset ?? `skills/${name}/SKILL.md`,
    configuration: "with_skill",
  });
  const scenarios = variant.lanes[0]?.scenarios ?? defaultScenarios;
  writeCycleRecord(root, {
    providers: variant.lanes.map((lane) => ({
      name: lane.provider,
      requestedModel: lane.requestedModel ?? `${lane.provider}-model`,
    })),
    scenarios,
    ...options.record,
  });
}
