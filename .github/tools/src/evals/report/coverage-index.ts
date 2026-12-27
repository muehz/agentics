/** Retained control discovery and private campaign gap reporting. */
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { rejectDuplicateProperties } from "../encoding/json-read.ts";
import { terminalLiteral } from "../encoding/text.ts";
import { digest } from "../evidence/validate.ts";
import { message } from "../platform/error-message.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { parseStoredScorecard } from "../results/scorecard-parse.ts";
import { AssetKind, MaxNormalizedScorecardBytes } from "../results/kind.ts";
import type { ScorecardAssertion } from "../results/scorecard.ts";
import { MaxEvidenceBytes, readInputBounded } from "../runs/reader.ts";
import { portablePath } from "../storage/paths.ts";
import { openRoot, type Root } from "../storage/root.ts";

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
  evidence?: { criterion: string; ref: string; path: string }[];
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
    evidence,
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
    (evidence === undefined ||
      (Array.isArray(evidence) &&
        evidence.every(
          (link) =>
            reference(link?.criterion) &&
            reference(link?.ref) &&
            reference(link?.path),
        ))) &&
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
    if (rejectDuplicateProperties(raw) !== null) throw new CampaignInputError();
    const data: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(raw),
    );
    if (isCampaign(data)) {
      for (const path of data.runs) portablePath(path);
      for (const link of data.evidence ?? []) portablePath(link.path);
      return data;
    }
  } catch {
    // Parser and path diagnostics can include private input.
  }
  throw new CampaignInputError();
}

type Disposition = "contradicted" | "missing" | "verified";
interface CheckResult {
  ref: string;
  sourceRevision: string;
  check: string;
  case?: CaseIdentity;
  receipt?: "confirmed";
  prerequisiteMet?: true;
  outcome?: string;
  classification?: string;
  disposition: Disposition;
}
interface CriterionResult {
  criterion: string;
  disposition: Disposition;
  evidence: CheckResult[];
}

type RecordData = Record<string, unknown>;
function record(value: unknown): value is RecordData {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function retained(
  root: Root,
  path: string,
  expectedDigest?: string,
): Promise<unknown> {
  try {
    const raw = await readInputBounded(root, path, MaxEvidenceBytes);
    if (expectedDigest && digest(raw) !== expectedDigest) return;
    if (rejectDuplicateProperties(raw) !== null) return;
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    // A private reference can outlive the file. Keep its gap without exposing diagnostics.
    return;
  }
}

interface EvidenceIdentity extends RecordData {
  criterion: string;
  ref: string;
  sourceRevision: string;
  check: string;
  case?: RecordData;
}

interface Obligation extends EvidenceIdentity {
  outcome: string;
  classification: string;
}

function hasIdentity(value: unknown): value is EvidenceIdentity {
  return (
    record(value) &&
    reference(value.criterion) &&
    reference(value.ref) &&
    reference(value.sourceRevision) &&
    reference(value.check) &&
    (value.case === undefined || record(value.case))
  );
}

function obligation(value: unknown): value is Obligation {
  return (
    hasIdentity(value) &&
    reference(value.outcome) &&
    reference(value.classification)
  );
}

function sha256(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function positiveInteger(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

interface CaseIdentity extends RecordData {
  lane: string;
  scenario: string;
  assertionId: string;
  scorecard: string;
  scorecardDigest: string;
}

// Equality cannot distinguish two incomplete records missing the same field.
function completeCase(value: RecordData): value is CaseIdentity {
  return (
    (value.bankKind === "canonical" || value.bankKind === "workspace") &&
    reference(value.bankPath) &&
    positiveInteger(value.bankVersion) &&
    sha256(value.inputDigest) &&
    reference(value.skill) &&
    pinnedSkills.includes(value.skill) &&
    reference(value.scenario) &&
    reference(value.caseId) &&
    positiveInteger(value.turn) &&
    reference(value.assertionId) &&
    reference(value.configuration) &&
    reference(value.lane) &&
    reference(value.run) &&
    reference(value.attempt) &&
    sha256(value.servedDigest) &&
    reference(value.prerequisite) &&
    reference(value.scorecard) &&
    sha256(value.scorecardDigest)
  );
}

function observedCheck({
  observation,
  kind,
  check,
}: EvidenceIdentity): string | undefined {
  if (!record(observation)) return;
  switch (kind) {
    case "test":
      if (
        observation.test !== check ||
        !Number.isSafeInteger(observation.exitCode)
      )
        return;
      return observation.exitCode === 0 ? "pass" : "fail";
    case "decision":
      if (observation.decision === check && reference(observation.value))
        return observation.value;
      return;
    case "measurement":
      if (
        observation.measurement === check &&
        Number.isFinite(observation.value)
      )
        return String(observation.value);
      return;
  }
}

type CardGrades = Map<string, "pass" | "fail" | undefined>;

function cardGrades(
  raw: Uint8Array,
  identity: CaseIdentity,
): CardGrades | undefined {
  try {
    const card = parseStoredScorecard(
      raw,
      identity.lane,
      identity.scenario,
      `skills/${identity.skill}/SKILL.md`,
      AssetKind.Skill,
    );
    if (card.configuration !== identity.configuration) return;
    const grades: CardGrades = new Map();
    for (const grade of card.assertions) {
      // Keep duplicate IDs ambiguous even if their verdicts agree.
      if (grades.has(grade.id) || grade.invalid !== undefined)
        grades.set(grade.id, undefined);
      else grades.set(grade.id, grade.passed ? "pass" : "fail");
    }
    return grades;
  } catch {
    // Malformed retained grades cannot establish a result.
    return;
  }
}

// The control report and archive checks share the bounded reads. Only a
// frozen archive identity can select a card for comparison, never its name.
async function campaignCards(root: Root, runs: string[], inventory: unknown[]) {
  const archived = new Map<string, CaseIdentity>();
  for (const row of inventory) {
    if (
      obligation(row) &&
      row.expired === true &&
      sha256(row.retainedDigest) &&
      row.case &&
      completeCase(row.case)
    )
      archived.set(row.case.scorecardDigest, row.case);
  }
  const pending = new Map<string, number>();
  if (archived.size)
    for (const path of runs) pending.set(path, (pending.get(path) ?? 0) + 1);
  // An absent digest leaves the archive to stand on its own. Null marks
  // multiple references to the same validated bytes, including aliases.
  const listed = new Map<string, CardGrades | null>();
  async function read(path: string) {
    const count = pending.get(path);
    pending.delete(path);
    const raw = await readInputBounded(root, path, MaxNormalizedScorecardBytes);
    if (count) {
      const key = digest(raw);
      const item = archived.get(key);
      if (item) {
        const grades = cardGrades(raw, item);
        if (grades)
          listed.set(key, count > 1 || listed.has(key) ? null : grades);
      }
    }
    return raw.toString("utf8");
  }
  let unavailable = 0;
  const controls = await readControlCards(runs, read, () => {
    unavailable++;
  });
  // A retained aggregate suppresses chunks only in the control totals.
  for (const path of pending.keys()) await read(path).catch(() => undefined);
  return { controls, unavailable, listed };
}

async function observedGrade(
  root: Root,
  references: number,
  actual: EvidenceIdentity,
  expected: Obligation,
  identity: CaseIdentity,
): Promise<string | undefined> {
  if (
    !record(actual.receipt) ||
    actual.receipt.status !== "confirmed" ||
    actual.receipt.digest !== identity.servedDigest ||
    !record(actual.prerequisite) ||
    actual.prerequisite.id !== identity.prerequisite ||
    actual.prerequisite.met !== true
  )
    return;
  if (expected.expired === true) {
    const grade = actual.grade;
    if (
      !record(grade) ||
      grade.id !== identity.assertionId ||
      typeof grade.passed !== "boolean" ||
      grade.invalid !== undefined
    )
      return;
    return grade.passed ? "pass" : "fail";
  }
  if (references !== 1) return;
  // The run's independently captured binding ties the grade bytes to the
  // bank and attempt that actually received this turn.
  const pin = expected.origin;
  if (!record(pin) || !reference(pin.path) || !sha256(pin.digest)) return;
  const origin = await retained(root, pin.path, pin.digest);
  if (
    !record(origin) ||
    origin.sourceRevision !== expected.sourceRevision ||
    !isDeepStrictEqual(origin.case, identity) ||
    !isDeepStrictEqual(origin.receipt, actual.receipt) ||
    !isDeepStrictEqual(origin.prerequisite, actual.prerequisite)
  )
    return;
  const raw = await readInputBounded(
    root,
    identity.scorecard,
    MaxNormalizedScorecardBytes,
  ).catch(() => undefined);
  if (!raw || digest(raw) !== identity.scorecardDigest) return;
  return cardGrades(raw, identity)?.get(identity.assertionId);
}

async function checkEvidence(
  root: Root,
  campaign: Campaign,
  expected: Obligation,
): Promise<CheckResult> {
  const { criterion, ref, sourceRevision, check } = expected;
  let missing: CheckResult = {
    ref,
    sourceRevision,
    check,
    disposition: "missing",
  };
  if (!/^[0-9a-f]{40}$/.test(sourceRevision)) return missing;
  const item = expected.case;
  if (item && !completeCase(item)) return missing;
  const references = item
    ? campaign.runs.filter((path) => path === item.scorecard).length
    : 0;
  // Only the independent inventory can designate an expired run and pin the
  // retained observation. The digest does not replace any of the checks below.
  const expired = expected.expired === true;
  const pin = sha256(expected.retainedDigest)
    ? expected.retainedDigest
    : undefined;
  if (expired && !pin) return missing;
  const links =
    campaign.evidence?.filter(
      (link) => link.criterion === criterion && link.ref === ref,
    ) ?? [];
  for (const link of links) {
    const actual = await retained(root, link.path, pin);
    if (
      !hasIdentity(actual) ||
      actual.ref !== ref ||
      actual.criterion !== criterion ||
      actual.sourceRevision !== sourceRevision ||
      actual.check !== check ||
      actual.kind !== expected.kind ||
      !isDeepStrictEqual(actual.case, item)
    )
      continue;
    const outcome = item
      ? await observedGrade(root, references, actual, expected, item)
      : observedCheck(actual);
    if (outcome === undefined) continue;
    const classification = reference(actual.classification)
      ? actual.classification
      : undefined;
    const observed = {
      ref,
      sourceRevision,
      check,
      outcome,
      classification,
      ...(item && {
        case: item,
        receipt: "confirmed" as const,
        prerequisiteMet: true as const,
      }),
    };
    // A failed assertion can be exactly the result the check must establish.
    if (
      outcome !== expected.outcome ||
      (reference(actual.outcome) && actual.outcome !== outcome) ||
      (classification !== undefined &&
        classification !== expected.classification)
    )
      return { ...observed, disposition: "contradicted" };
    if (
      reference(actual.outcome) &&
      classification !== undefined &&
      references <= 1 &&
      links.length === 1 &&
      campaign.criteria.filter((id) => id === criterion).length === 1
    )
      return { ...observed, disposition: "verified" };
    // An incomplete verdict cannot hide a grade from the other criteria.
    if (item) missing = { ...observed, disposition: "missing" };
  }
  return missing;
}

function disposition(
  evidence: CheckResult[],
  incomplete: boolean,
): Disposition {
  if (evidence.some((check) => check.disposition === "contradicted"))
    return "contradicted";
  if (
    incomplete ||
    !evidence.length ||
    evidence.some((check) => check.disposition === "missing")
  )
    return "missing";
  return "verified";
}

// A single card can contain several assertions and turns. Its bank, lane,
// run and attempt must agree even when a copy is filed under a new name.
function cardSource(item: RecordData) {
  return [
    item.bankKind,
    item.bankPath,
    item.bankVersion,
    item.inputDigest,
    item.skill,
    item.scenario,
    item.configuration,
    item.lane,
    item.run,
    item.attempt,
  ];
}

function turnKey(item: RecordData) {
  return [...cardSource(item), item.caseId, item.turn];
}

function caseKey(item: RecordData) {
  return [...turnKey(item), item.assertionId];
}

// Each key identifies a fact that must have one value across all criteria.
// The reverse assertion lookup prevents assigning a grade to a different turn.
function bindings(row: Obligation, item: RecordData, outcome?: string) {
  const source = [row.sourceRevision, ...cardSource(item)];
  const facts: [unknown[], unknown][] = [
    [["path", item.scorecard], item.scorecardDigest],
    [["card", item.scorecardDigest], source],
    [
      ["turn", ...turnKey(item)],
      [row.sourceRevision, item.servedDigest],
    ],
    [["grade", item.scorecardDigest, item.assertionId], caseKey(item)],
    [
      ["case", ...caseKey(item)],
      [item.scorecardDigest, item.prerequisite],
    ],
  ];
  // Compare only observed grades. A submitted verdict alone cannot
  // disqualify an independently verified grade.
  if (outcome !== undefined)
    facts.push([["outcome", item.scorecardDigest, item.assertionId], outcome]);
  return facts.map(
    ([key, value]) => [JSON.stringify(key), JSON.stringify(value)] as const,
  );
}

/**
 * The auditor supplies this pair from an independently frozen inventory.
 * The digest covers the exact inventory.json array, including each live
 * grade's origin path and digest or an expired check's retainedDigest.
 * Capture each origin from run records before collecting submissions. It
 * records sourceRevision, full case identity (including the card digest),
 * receipt and prerequisite. Never derive the pin from submitted files.
 * Individual checks may refer to historical source revisions.
 */
export interface FrozenInventory {
  readonly targetRevision: string;
  readonly digest: string;
}

async function coverageFor(
  root: Root,
  campaign: Campaign,
  inventory: unknown[],
  listed: ReadonlyMap<string, CardGrades | null>,
): Promise<CriterionResult[]> {
  // Resolve all observations before deciding any criterion. A later archive
  // can invalidate an earlier match, in either inventory order.
  const groups = new Map<
    string,
    ({ row: Obligation; result: CheckResult; keys: string[] } | null)[]
  >();
  const sources = new Map<string, string | null>();
  for (const row of inventory) {
    if (!record(row) || !reference(row.criterion)) continue;
    const checks = groups.get(row.criterion) ?? [];
    groups.set(row.criterion, checks);
    if (!obligation(row)) {
      checks.push(null);
      continue;
    }
    const result = await checkEvidence(root, campaign, row);
    const keys: string[] = [];
    checks.push({ row, result, keys });
    if (row.case) {
      for (const [key, value] of bindings(row, row.case, result.outcome)) {
        keys.push(key);
        sources.set(
          key,
          sources.has(key) && sources.get(key) !== value ? null : value,
        );
      }
    }
  }
  for (const id of campaign.criteria) if (!groups.has(id)) groups.set(id, []);
  const results: CriterionResult[] = [];
  for (const [criterion, rows] of groups) {
    const refs = new Map<string, CheckResult>();
    const joins = new Map<string, CheckResult>();
    const evidence: CheckResult[] = [];
    for (const check of rows) {
      if (!check) continue;
      const { row, result } = check;
      const key = JSON.stringify([
        row.kind,
        row.check,
        row.case && caseKey(row.case),
      ]);
      // Compare by digest after all observations, including cards selected
      // through a different assertion or retained at a different path.
      const item = result.case;
      const grades =
        item && row.expired === true
          ? listed.get(item.scorecardDigest)
          : undefined;
      if (
        result.disposition === "verified" &&
        (check.keys.some((key) => sources.get(key) === null) ||
          grades === null ||
          (item && grades && grades.get(item.assertionId) !== result.outcome))
      )
        result.disposition = "missing";
      for (const prior of [refs.get(row.ref), joins.get(key)]) {
        if (!prior) continue;
        if (prior.disposition === "verified") prior.disposition = "missing";
        if (result.disposition === "verified") result.disposition = "missing";
      }
      refs.set(row.ref, result);
      joins.set(key, result);
      evidence.push(result);
    }
    results.push({
      criterion,
      evidence,
      disposition: disposition(evidence, rows.length !== evidence.length),
    });
  }
  return results;
}

/**
 * Returns null for an ordinary run. Without an independent inventory pin,
 * campaign criteria stay missing. Only text and code cross the CLI boundary.
 */
export async function auditCampaign(
  directory: string,
  frozen?: FrozenInventory,
): Promise<{ code: 0 | 1; text: string; coverage: CriterionResult[] } | null> {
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
    const expected =
      frozen?.targetRevision === campaign.targetRevision &&
      sha256(frozen.digest)
        ? await retained(root, "inventory.json", frozen.digest)
        : undefined;
    const inventory: unknown[] = Array.isArray(expected) ? expected : [];
    const { controls, unavailable, listed } = await campaignCards(
      root,
      campaign.runs,
      inventory,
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
    const coverage = await coverageFor(root, campaign, inventory, listed);
    return { code: missing.length || unavailable ? 1 : 0, text, coverage };
  } finally {
    await root.close();
  }
}
