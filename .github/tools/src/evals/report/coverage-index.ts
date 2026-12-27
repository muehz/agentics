/** Retained control discovery and private campaign gap reporting. */
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { terminalLiteral } from "../encoding/text.ts";
import { message } from "../platform/error-message.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { MaxNormalizedScorecardBytes } from "../results/kind.ts";
import type { ScorecardAssertion } from "../results/scorecard.ts";
import { MaxEvidenceBytes, readInputBounded } from "../runs/reader.ts";
import { portablePath } from "../storage/paths.ts";
import { openRoot } from "../storage/root.ts";

interface ControlAssertion extends Pick<
  ScorecardAssertion,
  "id" | "text" | "passed"
> {
  /** The retained JSON value: a citation string or a citation object. */
  evidence: string | object;
  invalid?: unknown;
}

interface ControlCard {
  configuration: "without_skill";
  provider: string;
  scenario: string;
  /** The scorecard writer omits an empty list. */
  assertions?: ControlAssertion[];
}

function isControlAssertion(value: unknown): value is ControlAssertion {
  if (typeof value !== "object" || value === null) return false;
  const { id, text, passed, evidence } = value as Record<string, unknown>;
  return (
    typeof id === "string" &&
    typeof text === "string" &&
    typeof passed === "boolean" &&
    (typeof evidence === "string" ||
      (typeof evidence === "object" &&
        evidence !== null &&
        !Array.isArray(evidence)))
  );
}

function isControlCard(value: unknown): value is ControlCard {
  if (typeof value !== "object" || value === null) return false;
  const card = value as Record<string, unknown>;
  return (
    card["configuration"] === "without_skill" &&
    typeof card["provider"] === "string" &&
    typeof card["scenario"] === "string" &&
    (card["assertions"] === undefined ||
      (Array.isArray(card["assertions"]) &&
        card["assertions"].every(isControlAssertion)))
  );
}

const scorecardSuffix = ".scorecard.json";
const chunkDirectory = /(^|\/)chunks\/chunk-\d+\/([^/]+)$/;

/**
 * Prefers aggregate grades over chunks. Ordinary audits stop on read errors.
 * A campaign counts unavailable cards and continues to enumerate gaps.
 */
export async function readControlCards(
  entries: string[],
  read: (path: string) => Promise<string>,
  unavailable?: () => void,
): Promise<ControlCard[]> {
  const paths = new Set(
    entries.filter((path) => path.endsWith(scorecardSuffix)),
  );
  // Ordinary audits use the directory listing. In a campaign, try aggregates
  // first because a reference alone cannot establish that grades are available.
  const aggregates = unavailable ? new Set<string>() : paths;
  const ordered = [...paths];
  if (unavailable)
    ordered.sort(
      (a, b) => Number(chunkDirectory.test(a)) - Number(chunkDirectory.test(b)),
    );
  else ordered.sort();
  const cards: ControlCard[] = [];
  for (const path of ordered) {
    if (
      chunkDirectory.test(path) &&
      aggregates.has(path.replace(chunkDirectory, "$1$2"))
    )
      continue;
    let raw: string | undefined;
    let value: unknown;
    try {
      raw = await read(path);
      value = JSON.parse(raw);
    } catch (cause) {
      if (unavailable) {
        unavailable();
        continue;
      }
      if (raw === undefined) throw cause;
      throw new Error(`${terminalLiteral(path)}: ${message(cause)}`, { cause });
    }
    if (isControlCard(value)) {
      cards.push(value);
      if (unavailable && !chunkDirectory.test(path)) aggregates.add(path);
    }
  }
  return cards;
}

// Freeze the denominator at the original skills.yaml revision 378ac9be.
// Neither a later registry edit nor omitted campaign rows can shrink it.
const pinnedSkills = [
  "challenge",
  "decompose",
  "deepen",
  "diagnose",
  "docs",
  "execute",
  "explain",
  "forge",
  "gate",
  "gh",
  "git",
  "handoff",
  "hillclimb",
  "intent",
  "ops",
  "principles",
  "prototype",
  "recall",
  "review",
  "routing",
  "scaffold",
  "spec",
  "tdd",
  "threat-model",
  "triage",
  "zealot",
];

const marker = "campaign.json";

/** The marker exists but does not declare a usable version-one campaign. */
export class CampaignInputError extends Error {
  constructor() {
    super("malformed campaign.json");
  }
}

interface Campaign {
  version: 1;
  targetRevision: string;
  skills: string[];
  criteria: string[];
  mappings: { original: string; current: string }[];
  runs: string[];
  corrections: { original: string; replacement: string }[];
}

function reference(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function isCampaign(value: unknown): value is Campaign {
  if (!value || typeof value !== "object") return false;
  const {
    version,
    targetRevision,
    skills,
    criteria,
    mappings,
    runs,
    corrections,
  } = value as Partial<Campaign>;
  return (
    version === 1 &&
    typeof targetRevision === "string" &&
    /^[0-9a-f]{40}$/.test(targetRevision) &&
    Array.isArray(skills) &&
    skills.length === pinnedSkills.length &&
    pinnedSkills.every((skill) => skills.includes(skill)) &&
    Array.isArray(criteria) &&
    criteria.every(reference) &&
    Array.isArray(mappings) &&
    mappings.every(
      (link) => reference(link?.original) && reference(link?.current),
    ) &&
    Array.isArray(runs) &&
    runs.every((path) => reference(path) && path.endsWith(scorecardSuffix)) &&
    Array.isArray(corrections) &&
    corrections.every(
      (link) => reference(link?.original) && reference(link?.replacement),
    )
  );
}

function parseCampaign(raw: Buffer): Campaign {
  try {
    const data: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(raw),
    );
    if (isCampaign(data)) {
      for (const path of data.runs) portablePath(path);
      return data;
    }
  } catch {
    // Parser and path diagnostics can include private input.
  }
  throw new CampaignInputError();
}

/** Returns null for an ordinary run. Controls alone cannot verify a cycle or attribute a change. */
export async function auditCampaign(
  directory: string,
): Promise<{ code: 0 | 1; text: string } | null> {
  try {
    if (!(await lstat(nodeFsPath(join(directory, marker)))).isFile())
      throw new CampaignInputError();
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw cause;
  }
  const root = await openRoot(directory);
  try {
    const raw = await readInputBounded(root, marker, MaxEvidenceBytes).catch(
      (cause: unknown) => {
        // The bounded reader wraps an untyped limit error. Other read failures
        // signal inaccessible evidence and must retain their normal exit code.
        if (
          cause instanceof Error &&
          cause.cause instanceof Error &&
          cause.cause.message === `input exceeds ${MaxEvidenceBytes}-byte limit`
        )
          throw new CampaignInputError();
        throw cause;
      },
    );
    const campaign = parseCampaign(raw);
    let unavailable = 0;
    const controls = await readControlCards(
      campaign.runs,
      async (path) =>
        (
          await readInputBounded(root, path, MaxNormalizedScorecardBytes)
        ).toString("utf8"),
      () => {
        unavailable++;
      },
    );
    let passed = 0,
      failed = 0,
      invalid = 0;
    for (const control of controls)
      for (const assertion of control.assertions ?? []) {
        if (assertion.invalid !== undefined) invalid++;
        else if (assertion.passed) passed++;
        else failed++;
      }

    const missing = [
      "missing #155 separate change attribution",
      ...pinnedSkills.map(
        (skill) => `missing #193 cycle evidence for ${skill}`,
      ),
    ];
    const text = [
      `0/${pinnedSkills.length} skills verified`,
      `${unavailable} unavailable scorecard${unavailable === 1 ? "" : "s"}`,
      `${controls.length} retained control${controls.length === 1 ? "" : "s"}, ${passed} passed, ${failed} failed, ${invalid} invalid assertions`,
      ...missing,
      "",
    ].join("\n");
    return { code: missing.length || unavailable ? 1 : 0, text };
  } finally {
    await root.close();
  }
}
