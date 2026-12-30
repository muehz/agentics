/** Retained control discovery, private campaign checks and reviewed PR evidence. */
import { lstat } from "node:fs/promises";
import { join, posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { rejectDuplicateProperties } from "../encoding/json-read.ts";
import { simpleFoldKey, trimSpace } from "../encoding/text.ts";
import { digest } from "../evidence/validate.ts";
import { DEFAULT_SCENARIOS, skillTarget } from "../packet/target.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { parseStoredScorecard } from "../results/scorecard-parse.ts";
import { AssetKind, MaxNormalizedScorecardBytes } from "../results/kind.ts";
import type { Scorecard, ScorecardAssertion } from "../results/scorecard.ts";
import { assessValidity, type CardValidity } from "../results/validity.ts";
import { openSubRoot } from "../runs/aggregate.ts";
import { validateStoredCycleArtifactsRoot } from "../runs/artifacts.ts";
import {
  assessRetainedValidity,
  isDeliveryAttempt,
  requiresDelivery,
  type ValiditySource,
} from "../runs/assessment.ts";
import { MaxEvidenceBytes, readInputBounded } from "../runs/reader.ts";
import {
  None,
  readTerminal,
  TerminalError,
  TerminalFile,
  Unknown,
  type StoredTerminal,
  type TerminalRecord,
} from "../runs/terminal.ts";
import { portablePath } from "../storage/paths.ts";
import { openRoot, type Root } from "../storage/root.ts";
import {
  conflictingChangeCriteria,
  coversCriterion,
  decisionCommentBindings,
  hasCriterionProof,
  requiredCriteria,
} from "./criteria.ts";
import {
  compareProtocol,
  parseTarget,
  type Equivalence,
  type EquivalenceGap,
  type TargetProtocol,
  type TargetUnit,
} from "./equivalence.ts";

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

interface ControlResult {
  card: ControlCard;
  assessment?: AssertionSummary;
  grades?: CardGrades;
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
  root: Root,
  entries: string[],
  campaign?: {
    read: (path: string) => Promise<Buffer>;
    unavailable: () => void;
    assessments: ReadonlyMap<string, AssertionSummary>;
  },
): Promise<ControlResult[]> {
  const paths = new Set(
    entries.filter((path) => path.endsWith(scorecardSuffix)),
  );
  // Ordinary audits use the directory listing. In a campaign, try aggregates
  // first because a reference alone cannot establish that grades are available.
  const aggregates = campaign ? new Set<string>() : paths;
  const ordered = [...paths];
  if (campaign)
    ordered.sort(
      (a, b) => Number(chunkDirectory.test(a)) - Number(chunkDirectory.test(b)),
    );
  else ordered.sort();
  const cards: ControlResult[] = [];
  for (const path of ordered) {
    if (
      chunkDirectory.test(path) &&
      aggregates.has(path.replace(chunkDirectory, "$1$2"))
    )
      continue;
    let raw: Buffer | undefined;
    let value: unknown;
    try {
      raw = campaign
        ? await campaign.read(path)
        : await readInputBounded(root, path, MaxNormalizedScorecardBytes);
      value = JSON.parse(raw.toString("utf8"));
    } catch (cause) {
      if (campaign) {
        campaign.unavailable();
        continue;
      }
      if (raw === undefined) throw cause;
      throw new Error("invalid retained scorecard JSON", { cause });
    }
    if (!isControlCard(value)) {
      if (
        !campaign &&
        record(value) &&
        value.configuration === "without_skill" &&
        requiresControlProof(value, path)
      )
        throw new Error("invalid retained control");
      continue;
    }
    // Keep independent results outside the parsed object. Neither a grader
    // nor a retained card can supply its own verified dispositions.
    if (campaign) {
      cards.push({ card: value, assessment: campaign.assessments.get(path) });
      if (!chunkDirectory.test(path)) aggregates.add(path);
      continue;
    }
    const validity = await retainedValidity(
      root,
      path,
      raw,
      value,
      requiresControlProof(value, path),
      "ordinary",
    ).catch((cause: unknown) => {
      // Parser errors can quote arbitrary private grader text.
      throw new Error("invalid retained control", { cause });
    });
    // A delivery binding identifies one provider's published card. A copy
    // under another name cannot establish a second control observation.
    if (validity && posix.basename(path) !== value.provider + scorecardSuffix)
      continue;
    cards.push({
      card: value,
      ...(validity && assessedGrades(validity, path)),
    });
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
  /** Private change identity used to compare related decisions. */
  pullRequest?: number;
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
  run: string;
  attempt: string;
  inputDigest: string;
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

function invalidReason(value: unknown) {
  return (
    value !== undefined &&
    (typeof value !== "string" || trimSpace(value) !== "")
  );
}

function parserKey(item: CaseIdentity) {
  return JSON.stringify([
    item.lane,
    item.scenario,
    item.skill,
    item.configuration,
  ]);
}

function liveKey(path: string, hash: string, parser: string) {
  return JSON.stringify([path, hash, parser]);
}

/** Private only. The public verification table has its own reviewed fields. */
interface AssertionSummary {
  scorecard: string;
  passed: number;
  failed: number;
  invalid: { id: string; reason: string }[];
  gaps: { id?: string; reason: string }[];
}

async function readOrigin(root: Root, row: Obligation) {
  const pin = row.origin;
  if (!record(pin) || !reference(pin.path) || !sha256(pin.digest)) return;
  const origin = await retained(root, pin.path, pin.digest);
  if (
    record(origin) &&
    origin.sourceRevision === row.sourceRevision &&
    isDeepStrictEqual(origin.case, row.case)
  )
    return origin;
}

// A single binding covers the entire card. Never choose between conflicting
// origins by assertion order, or let a relocated card supply another run's pin.
async function bindingPin(root: Root, rows: Obligation[]) {
  let expected: ValiditySource["expected"];
  for (const row of rows) {
    if (!row.case || !completeCase(row.case)) continue;
    const origin = await readOrigin(root, row);
    if (!origin || !sha256(origin.gradeDigest)) continue;
    const { run, attempt, inputDigest } = row.case;
    const pin = { run, attempt, inputDigest, gradeDigest: origin.gradeDigest };
    if (expected && !isDeepStrictEqual(expected, pin)) return;
    expected = pin;
  }
  return expected;
}

// Historical summaries predate full scorecards. Graded chunks always need
// their owning aggregate, even when the delivery files are unavailable.
function requiresControlProof(value: object, path: string): boolean {
  const fields = new Set(Object.keys(value).map(simpleFoldKey));
  return (
    fields.has("DELIVERY_VERSION") ||
    (chunkDirectory.test(path) && fields.has("GRADING"))
  );
}

async function retainedValidity(
  root: Root,
  path: string,
  raw: Buffer,
  identity: Pick<Scorecard, "provider" | "scenario">,
  requiresProof: boolean,
  sourceKind: "ordinary" | "campaign",
  pinned?: { card: Scorecard; rows: Obligation[] },
) {
  const chunk = chunkDirectory.test(path);
  // Delivery records always live beside the aggregate, never in a chunk.
  const directory = posix.dirname(path.replace(chunkDirectory, "$1$2"));
  const source = { root, prefix: posix.dirname(directory) };
  const scenario =
    directory === "." ? root : await openSubRoot(root, directory);
  try {
    if (
      !requiresProof &&
      !(await requiresDelivery(
        scenario,
        identity.provider,
        source,
        identity.scenario,
      ))
    )
      return;
    // Historical control summaries can be narrower than a stored card. Only
    // the canonical parser can admit a grade into the delivery-aware index.
    const card =
      pinned?.card ??
      parseStoredScorecard(
        raw,
        identity.provider,
        identity.scenario,
        "",
        AssetKind.Skill,
      );
    // Chunks have no independent grade binding. If the aggregate is
    // unavailable, retain their IDs as gaps without counting raw judgments.
    if (chunk)
      return assessValidity(
        card,
        "Missing aggregate delivery binding for chunk",
      );
    const expected = pinned && (await bindingPin(root, pinned.rows));
    if (sourceKind === "campaign" && !expected)
      return assessValidity(
        card,
        "Missing or conflicting independent delivery grade binding",
      );
    try {
      const artifactSources = await validateStoredCycleArtifactsRoot(
        scenario,
        card,
      );
      const validity = await assessRetainedValidity(scenario, raw, card, {
        ...source,
        artifactSources,
        expected,
      });
      // Campaign coverage and control audits still require confirmed delivery
      // receipts; never credit or classify a non-Claude staging-verified grade here.
      if (
        validity.unconfirmedDelivery ||
        (card.provider !== "claude" &&
          validity.assertions.some((a) => a.disposition !== "gap"))
      )
        return assessValidity(
          card,
          "No confirmed delivery receipt for this lane",
        );
      return validity;
    } catch {
      return assessValidity(
        card,
        "Missing or malformed retained artifact evidence",
      );
    }
  } finally {
    if (scenario !== root) await scenario.close();
  }
}

function historicalGrades(card: Scorecard): CardGrades {
  const grades: CardGrades = new Map();
  for (const grade of card.assertions) {
    // Keep duplicate IDs ambiguous even if their verdicts agree.
    if (grades.has(grade.id) || invalidReason(grade.invalid))
      grades.set(grade.id, undefined);
    else grades.set(grade.id, grade.passed ? "pass" : "fail");
  }
  return grades;
}

function assessedGrades(validity: CardValidity, path: string) {
  const grades: CardGrades = new Map();
  const summary: AssertionSummary = {
    scorecard: path,
    passed: 0,
    failed: 0,
    invalid: [],
    gaps: validity.gap ? [{ reason: validity.gap }] : [],
  };
  for (const { id, disposition, reason } of validity.assertions) {
    if (disposition === "pass" || disposition === "fail") {
      grades.set(id, disposition);
      if (disposition === "pass") summary.passed++;
      else summary.failed++;
    } else {
      grades.set(id, undefined);
      (disposition === "gap" ? summary.gaps : summary.invalid).push({
        id,
        reason: reason ?? "",
      });
    }
  }
  return { assessment: summary, grades };
}

// Share one bounded read per listed path. Live checks must match the path,
// digest and parser inputs. Archives can also match relocated bytes.
async function campaignCards(root: Root, runs: string[], inventory: unknown[]) {
  const candidates = new Map<string, Map<string, CaseIdentity>>();
  const origins = new Map<string, Obligation[]>();
  const deliveryPaths = new Set<string>();
  const archived = new Set<string>();
  const live = new Map<string, CardGrades>();
  for (const row of inventory) {
    if (
      obligation(row) &&
      (row.expired !== true || sha256(row.retainedDigest)) &&
      row.case &&
      completeCase(row.case)
    ) {
      // Assertions and turns on one card share the same parser inputs.
      const hash = row.case.scorecardDigest;
      if (isDeliveryAttempt(row.case.attempt))
        deliveryPaths.add(row.case.scorecard);
      if (row.expired === true) archived.add(hash);
      else {
        const key = liveKey(row.case.scorecard, hash, parserKey(row.case));
        const rows = origins.get(key) ?? [];
        rows.push(row);
        origins.set(key, rows);
      }
      const parsers = candidates.get(hash) ?? new Map<string, CaseIdentity>();
      parsers.set(parserKey(row.case), row.case);
      candidates.set(hash, parsers);
    }
  }
  const pending = new Map<string, number>();
  if (candidates.size)
    for (const path of runs) pending.set(path, (pending.get(path) ?? 0) + 1);
  // An absent digest leaves the archive to stand on its own. Null marks
  // multiple references to the same validated bytes, including aliases.
  const listed = new Map<string, CardGrades | null>();
  const summaries = new Map<string, AssertionSummary>();
  function index(validity: CardValidity, path: string) {
    const { assessment, grades } = assessedGrades(validity, path);
    summaries.set(path, assessment);
    return grades;
  }
  async function read(path: string) {
    const count = pending.get(path) ?? 0;
    pending.delete(path);
    const raw = await readInputBounded(root, path, MaxNormalizedScorecardBytes);
    const key = digest(raw);
    const text = raw.toString("utf8");
    const needsPin = deliveryPaths.has(path);
    const chunk = chunkDirectory.test(path);
    if (count) {
      // A later archive can name the same bytes under a different
      // configuration. One canonical parse checks every assertion on them.
      for (const [parser, item] of candidates.get(key) ?? []) {
        let card: Scorecard;
        try {
          card = parseStoredScorecard(
            raw,
            item.lane,
            item.scenario,
            `skills/${item.skill}/SKILL.md`,
            AssetKind.Skill,
          );
        } catch {
          continue;
        }
        if (card.configuration !== item.configuration) continue;
        const lookup = liveKey(path, key, parser);
        const validity = await retainedValidity(
          root,
          path,
          raw,
          card,
          needsPin || !!card.deliveryVersion || chunk,
          "campaign",
          {
            card,
            rows: origins.get(lookup) ?? [],
          },
        );
        const grades = validity
          ? index(validity, path)
          : historicalGrades(card);
        live.set(lookup, grades);
        if (archived.has(key))
          listed.set(key, count > 1 || listed.has(key) ? null : grades);
        return raw;
      }
    }
    // Cards with no proof row still contribute private diagnostics and
    // control totals, but must not establish a live or archived outcome.
    const value: unknown = JSON.parse(text);
    if (
      record(value) &&
      typeof value.provider === "string" &&
      typeof value.scenario === "string"
    ) {
      const validity = await retainedValidity(
        root,
        path,
        raw,
        {
          provider: value.provider,
          scenario: value.scenario,
        },
        needsPin || requiresControlProof(value, path),
        "campaign",
      );
      if (validity) index(validity, path);
    }
    return raw;
  }
  let unavailable = 0;
  const controls = await readControlCards(root, runs, {
    read,
    unavailable: () => {
      unavailable++;
    },
    assessments: summaries,
  });
  // Suppressed chunks can still contradict an archive. Checking them must
  // not add a second set of diagnostics for the aggregate's assertions.
  const assertionEvidence = [...summaries.values()];
  for (const path of pending.keys()) await read(path).catch(() => undefined);
  return {
    controls,
    unavailable,
    listed,
    live,
    assertionEvidence,
  };
}

async function observedGrade(
  root: Root,
  live: ReadonlyMap<string, CardGrades>,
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
      invalidReason(grade.invalid)
    )
      return;
    return grade.passed ? "pass" : "fail";
  }
  if (references !== 1) return;
  // The run's independently captured binding ties the grade bytes to the
  // bank and attempt that actually received this turn.
  const origin = await readOrigin(root, expected);
  if (
    !origin ||
    (isDeliveryAttempt(identity.attempt) && !sha256(origin.gradeDigest)) ||
    !isDeepStrictEqual(origin.receipt, actual.receipt) ||
    !isDeepStrictEqual(origin.prerequisite, actual.prerequisite)
  )
    return;
  return live
    .get(
      liveKey(
        identity.scorecard,
        identity.scorecardDigest,
        parserKey(identity),
      ),
    )
    ?.get(identity.assertionId);
}

function evidenceKind(row: EvidenceIdentity) {
  return row.case && row.kind === undefined ? "case" : row.kind;
}

function matchesEvidence(
  actual: unknown,
  expected: Obligation,
): actual is EvidenceIdentity {
  return (
    hasIdentity(actual) &&
    actual.ref === expected.ref &&
    actual.criterion === expected.criterion &&
    actual.sourceRevision === expected.sourceRevision &&
    actual.check === expected.check &&
    evidenceKind(actual) === evidenceKind(expected) &&
    actual.supersedes === expected.supersedes &&
    isDeepStrictEqual(actual.case, expected.case)
  );
}

async function checkEvidence(
  root: Root,
  campaign: Campaign,
  live: ReadonlyMap<string, CardGrades>,
  expected: Obligation,
  node?: Conclusion,
  history: readonly Obligation[] = node?.history ?? [],
): Promise<CheckResult> {
  const { criterion, ref, sourceRevision, check } = expected;
  const result: CheckResult = {
    ref,
    sourceRevision,
    check,
    disposition: "missing",
  };
  if (!/^[0-9a-f]{40}$/.test(sourceRevision)) return result;
  const item = expected.case;
  if (item && !completeCase(item)) return result;
  const references = item
    ? campaign.runs.filter((path) => path === item.scorecard).length
    : 0;
  // Only the independent inventory can designate an expired run and pin the
  // retained observation. The digest does not replace any of the checks below.
  const expired = expected.expired === true;
  const pin = sha256(expected.retainedDigest)
    ? expected.retainedDigest
    : undefined;
  if (expired && !pin) return result;
  const links =
    campaign.evidence?.filter(
      (link) => link.criterion === criterion && link.ref === ref,
    ) ?? [];
  const unique =
    links.length === 1 &&
    references <= 1 &&
    campaign.criteria.filter((id) => id === criterion).length === 1;
  const outcomes = new Set<string>();
  for (const link of links) {
    const actual = await retained(root, link.path, pin);
    if (!matchesEvidence(actual, expected)) continue;
    // Bind the recheck to independently pinned bytes. A submitted list of
    // replacement refs alone is not evidence that a check was repeated.
    if (node && (node.history.length || actual.rechecks !== undefined)) {
      const refs = actual.rechecks === undefined ? [] : actual.rechecks;
      if (
        !pin ||
        !Array.isArray(refs) ||
        !refs.every(reference) ||
        new Set(refs).size !== refs.length
      )
        node.blocked = true;
      else node.rechecks = new Set(refs);
    }
    if (
      !hasCriterionProof(
        actual,
        pin !== undefined,
        expected.resolution,
        history,
      )
    )
      continue;
    const outcome = item
      ? await observedGrade(root, live, references, actual, expected, item)
      : observedCheck(actual);
    if (outcome === undefined) continue;
    const classification = reference(actual.classification)
      ? actual.classification
      : undefined;
    outcomes.add(outcome);
    // Only a unique, complete verdict can supply a public classification.
    // Still inspect every link for contrary evidence, even after a mismatch.
    if (unique && reference(actual.outcome) && classification !== undefined) {
      if (
        actual.kind === "decision" &&
        record(actual.observation) &&
        record(actual.observation.support) &&
        typeof actual.observation.support.pullRequest === "number"
      )
        result.pullRequest = actual.observation.support.pullRequest;
      result.classification = classification;
      result.disposition = "verified";
    }
    // A failed assertion can be exactly the result the check must establish.
    if (
      outcome !== expected.outcome ||
      (reference(actual.outcome) && actual.outcome !== outcome) ||
      (classification !== undefined &&
        classification !== expected.classification)
    )
      result.disposition = "contradicted";
  }
  // Preserve an independently observed grade for cross-criterion checks
  // even when the verdict is incomplete. Never choose among conflicting values.
  if (outcomes.size === 1) {
    result.outcome = outcomes.values().next().value;
    if (item) {
      result.case = item;
      result.receipt = "confirmed";
      result.prerequisiteMet = true;
    }
  }
  return result;
}

function disposition(
  evidence: Pick<CheckResult, "disposition">[],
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
 * Individual checks may refer to historical source revisions. Linked rows
 * use campaign-wide refs. In the frozen inventory, dependsOn lists direct
 * refs and supersedes identifies the immediately preceding row. Repeat
 * supersedes in the retained replacement and submit the pair in corrections.
 * Pin replacement and recheck bytes with retainedDigest. A retained recheck
 * lists the current refs of all corrected ancestors in rechecks.
 * An entry with unit instead of criterion names a skill, a workspace heading
 * when there is one, and the path and digest of that unit's target protocol.
 */
export interface FrozenInventory {
  readonly targetRevision: string;
  readonly digest: string;
}

// Pin the pair as a unit. An explicit API pin never borrows a missing
// component from the environment or from the directory being audited.
function operatorPin(): FrozenInventory | undefined {
  const targetRevision = process.env.AGENTICS_EVAL_TARGET_REVISION;
  const digest = process.env.AGENTICS_EVAL_INVENTORY_SHA256;
  if (targetRevision && digest) return { targetRevision, digest };
}

const columns = [
  "criterion",
  "skill",
  "caseId",
  "attempt",
  "ref",
  "sourceRevision",
  "kind",
  "check",
  "bankKind",
  "bankVersion",
  "inputDigest",
  "scenario",
  "turn",
  "assertionId",
  "configuration",
  "lane",
  "run",
  "scorecardDigest",
  "servedDigest",
  "receipt",
  "prerequisite",
  "prerequisiteMet",
  "outcome",
  "classification",
  "disposition",
  "reason",
] as const;

interface PublicRow {
  criterion: string;
  disposition: Disposition;
  reason: "-" | "mismatch" | "unreviewed" | "unproven" | "inventory-missing";
  fields?: RecordData;
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_.-]*$/.test(value);
}

// Construct the candidate from the checked observation. Never enumerate
// submitted fields, even when a record claims to have been reviewed.
function candidate(result: CheckResult, kind: unknown) {
  const {
    ref,
    sourceRevision,
    check,
    outcome,
    classification,
    case: item,
  } = result;
  if (
    !identifier(ref) ||
    !identifier(check) ||
    !identifier(classification) ||
    !/^[0-9a-f]{40}$/.test(sourceRevision)
  )
    return;
  const common = { ref, sourceRevision, check, outcome, classification };
  if (!item) {
    if (
      kind === "measurement" &&
      Number.isFinite(Number(outcome)) &&
      String(Number(outcome)) === outcome
    )
      return { ...common, kind };
    if (kind === "decision" && identifier(outcome)) return { ...common, kind };
    if (kind === "test" && (outcome === "pass" || outcome === "fail"))
      return { ...common, kind };
    return;
  }
  const {
    bankKind,
    bankVersion,
    inputDigest,
    skill,
    scenario,
    caseId,
    turn,
    assertionId,
    configuration,
    lane,
    run,
    attempt,
    servedDigest,
    prerequisite,
    scorecardDigest,
  } = item;
  // The public bank identity determines the repository path uniquely.
  const directory = bankKind === "canonical" ? "skills" : "workspace";
  if (
    item.bankPath !== `.github/evals/${directory}/${skill}.md` ||
    ![
      scenario,
      caseId,
      assertionId,
      configuration,
      lane,
      run,
      attempt,
      prerequisite,
    ].every(identifier) ||
    (outcome !== "pass" && outcome !== "fail")
  )
    return;
  // completeCase checked the bank, pinned skill, counts and digests before
  // observedGrade could confirm delivery and prerequisites.
  return {
    ...common,
    kind: "case",
    bankKind,
    bankVersion,
    inputDigest,
    skill,
    scenario,
    caseId,
    turn,
    assertionId,
    configuration,
    lane,
    run,
    attempt,
    servedDigest,
    prerequisite,
    scorecardDigest,
  };
}

function reviewedCriterion({
  criterion,
  publication,
}: RecordData): string | undefined {
  if (
    typeof criterion === "string" &&
    record(publication) &&
    publication.criterion === criterion &&
    /^#[1-9][0-9]*\/[A-Za-z][A-Za-z0-9_.-]*$/.test(criterion)
  )
    return criterion;
}

function project(row: Obligation, result: CheckResult): PublicRow {
  const criterion = reviewedCriterion(row);
  if (!criterion)
    return {
      criterion: "withheld",
      disposition: "missing",
      reason: "unreviewed",
    };
  if (result.disposition === "missing" || result.classification === undefined)
    return { criterion, disposition: "missing", reason: "unproven" };
  const observed = candidate(result, row.kind);
  // The independently pinned review must match every key and value, including
  // the actual result of a contrary check. Syntax alone grants no permission.
  if (
    !observed ||
    !isDeepStrictEqual(row.publication, { criterion, ...observed })
  )
    return { criterion, disposition: "missing", reason: "unreviewed" };
  return {
    criterion,
    disposition: result.disposition,
    reason: result.disposition === "verified" ? "-" : "mismatch",
    fields: {
      ...observed,
      ...(result.case && { receipt: "confirmed", prerequisiteMet: "met" }),
    },
  };
}

function verification(rows: PublicRow[]) {
  const verified = rows.filter((row) => row.disposition === "verified");
  // Several criteria may verify the same grade. Count that assertion once
  // while keeping a separate evidence row for each check.
  const failures = new Set<string>();
  for (const { fields } of verified)
    if (
      fields?.kind === "case" &&
      fields.outcome === "fail" &&
      fields.classification === "skill-failure"
    )
      failures.add(
        JSON.stringify([fields.scorecardDigest, fields.assertionId]),
      );
  const gaps = rows.length - verified.length;
  const count = (n: number, label: string) =>
    `${n} ${label}${n === 1 ? "" : "s"}`;
  const line = (cells: readonly unknown[]) => `| ${cells.join(" | ")} |`;
  // The first four columns are the sort keys. Remaining cells break ties
  // without depending on locale, private identities or input order.
  const lines = rows
    .map(({ criterion, disposition, reason, fields }) => {
      const cells: RecordData = { ...fields, criterion, disposition, reason };
      return line(columns.map((key) => cells[key] ?? "-"));
    })
    .sort();
  return {
    gaps,
    markdown: [
      "### Campaign evidence",
      "",
      [
        count(verified.length, "verified check"),
        count(failures.size, "genuine skill failure"),
        count(gaps, "evidence gap"),
      ].join(", "),
      "",
      line(columns),
      line(columns.map(() => "---")),
      ...lines,
    ].join("\n"),
  };
}

interface Conclusion {
  ref: string;
  history: Obligation[];
  historyKeys: string[];
  parents: Set<Conclusion>;
  children: Set<Conclusion>;
  rechecks?: Set<string>;
  originalRole?: string;
  historicalContradiction: boolean;
  blocked: boolean;
  result?: CheckResult;
}

// Only linked refs must be unique across criteria. Legacy criteria can
// independently cite the same local ref.
function correctionGraph(campaign: Campaign, inventory: unknown[] | undefined) {
  const rows = new Map<string, Obligation | null>();
  const links = new Map<string, string | null>();
  const dependencies = new Map<string, string[]>();
  const successor = new Map<string, string>();
  const submitted = new Set<string>();
  const involved = new Set<string>();
  function connect(original: string, replacement: string) {
    if (successor.has(original)) throw new CampaignInputError();
    successor.set(original, replacement);
    involved.add(original);
    involved.add(replacement);
  }
  for (const { original, replacement } of campaign.corrections) {
    connect(original, replacement);
    submitted.add(original);
  }
  for (const { ref, criterion } of campaign.evidence ?? [])
    links.set(ref, links.has(ref) ? null : criterion);
  for (const row of inventory ?? []) {
    if (!record(row) || !reference(row.ref)) continue;
    const { ref, supersedes, dependsOn } = row;
    rows.set(ref, rows.has(ref) || !obligation(row) ? null : row);
    // A submitted marker cannot erase independently recorded history.
    if (supersedes !== undefined) {
      if (!reference(supersedes)) throw new CampaignInputError();
      if (successor.get(supersedes) !== ref) connect(supersedes, ref);
    }
    if (dependsOn === undefined) continue;
    if (
      !Array.isArray(dependsOn) ||
      !dependsOn.every(reference) ||
      new Set(dependsOn).size !== dependsOn.length
    )
      throw new CampaignInputError();
    if (dependsOn.length) involved.add(ref);
    for (const parent of dependsOn) involved.add(parent);
    dependencies.set(ref, dependsOn);
  }
  for (const ref of involved) {
    const row = rows.get(ref);
    const link = links.get(ref);
    if (
      row === null ||
      link === null ||
      (row && link && row.criterion !== link)
    )
      throw new CampaignInputError();
  }

  // Collapse each history into one obligation before checking duplicates.
  // All historical refs resolve to its tip, including dependencies recorded
  // before a later correction. A cycle has no starting point.
  const replacements = new Set(successor.values());
  if (replacements.size !== successor.size) throw new CampaignInputError();
  const aliases = new Map<string, Conclusion>();
  const superseded = new Set<string>();
  for (const start of involved) {
    if (replacements.has(start)) continue;
    const node: Conclusion = {
      ref: start,
      history: [],
      historyKeys: [],
      parents: new Set(),
      children: new Set(),
      historicalContradiction: false,
      blocked: false,
    };
    aliases.set(start, node);
    for (let next = successor.get(node.ref); next; next = successor.get(next)) {
      aliases.set(next, node);
      const prior = rows.get(node.ref);
      const replacement = rows.get(next);
      if (!inventory) continue;
      if (!prior) throw new CampaignInputError();
      if (!replacement) {
        node.blocked = true;
        if (successor.has(next)) throw new CampaignInputError();
        break;
      }
      if (
        replacement.supersedes !== prior.ref ||
        replacement.criterion !== prior.criterion ||
        replacement.check !== prior.check ||
        evidenceKind(replacement) !== evidenceKind(prior) ||
        !!replacement.case !== !!prior.case
      )
        throw new CampaignInputError();
      if (!submitted.has(prior.ref)) node.blocked = true;
      superseded.add(prior.ref);
      node.history.push(prior);
      node.ref = next;
    }
  }
  if (aliases.size !== involved.size) throw new CampaignInputError();
  const active = (inventory ?? []).filter(
    (row) => !obligation(row) || !superseded.has(row.ref),
  );
  return { order: dependencyOrder(aliases, dependencies), active };
}

function dependencyOrder(
  aliases: Map<string, Conclusion>,
  dependencies: Map<string, string[]>,
) {
  // Inherit dependencies across corrections. Resolve parents first, even
  // when the inventory or correction pairs arrive in reverse order.
  for (const [ref, node] of aliases) {
    for (const dep of dependencies.get(ref) ?? []) {
      const parent = aliases.get(dep)!;
      node.parents.add(parent);
      parent.children.add(node);
    }
  }
  const order = new Map<string, Conclusion>();
  const remaining = new Map<Conclusion, number>();
  for (const node of aliases.values()) {
    remaining.set(node, node.parents.size);
    if (!node.parents.size) order.set(node.ref, node);
  }
  for (const node of order.values()) {
    for (const child of node.children) {
      const left = remaining.get(child)! - 1;
      remaining.set(child, left);
      if (!left) order.set(child.ref, child);
    }
  }
  if (order.size !== remaining.size) throw new CampaignInputError();
  return order;
}

// Verified parents have already proven their exact recheck sets. Reuse
// those sets instead of materializing every transitive path in advance.
function dependenciesMet(node: Conclusion) {
  const required = new Set<string>();
  for (const parent of node.parents) {
    if (parent.result?.disposition !== "verified") return false;
    if (parent.history.length) required.add(parent.ref);
    for (const ref of parent.rechecks ?? []) required.add(ref);
  }
  return (
    required.size === (node.rechecks?.size ?? 0) &&
    [...required].every((ref) => node.rechecks?.has(ref))
  );
}

// A listed card checks even a historical archive, including a card selected
// through a different assertion or retained at a different path.
function archiveConflict(
  row: Obligation,
  result: CheckResult,
  listed: ReadonlyMap<string, CardGrades | null>,
) {
  const item = result.case;
  if (!item || row.expired !== true) return false;
  const grades = listed.get(item.scorecardDigest);
  return (
    grades === null ||
    (grades !== undefined && grades.get(item.assertionId) !== result.outcome)
  );
}

async function coverageFor(
  root: Root,
  campaign: Campaign,
  inventory: unknown[],
  listed: ReadonlyMap<string, CardGrades | null>,
  live: ReadonlyMap<string, CardGrades>,
  order: Map<string, Conclusion>,
  roleConflicts: ReadonlySet<string>,
) {
  // Resolve all observations before deciding any criterion. A later archive
  // can invalidate an earlier match, in either inventory order.
  const groups = new Map<
    string,
    ({ row: Obligation; result: CheckResult; keys: string[] } | null)[]
  >();
  const sources = new Map<string, string | null>();
  function register(row: Obligation, result: CheckResult, keys: string[]) {
    const facts = row.case
      ? bindings(row, row.case, result.outcome)
      : row.kind === "decision"
        ? decisionCommentBindings(row.criterion, row.resolution)
        : [];
    for (const [key, value] of facts) {
      keys.push(key);
      sources.set(
        key,
        sources.has(key) && sources.get(key) !== value ? null : value,
      );
    }
  }
  const publicRows: PublicRow[] = [];
  const absent: PublicRow = {
    criterion: "withheld",
    disposition: "missing",
    reason: inventory.length ? "unproven" : "inventory-missing",
  };
  for (const row of inventory) {
    if (!record(row) || !reference(row.criterion)) {
      publicRows.push(absent);
      continue;
    }
    const checks = groups.get(row.criterion) ?? [];
    groups.set(row.criterion, checks);
    if (!obligation(row)) {
      publicRows.push({
        ...absent,
        criterion: reviewedCriterion(row) ?? "withheld",
      });
      checks.push(null);
      continue;
    }
    const node = order.get(row.ref);
    const result = await checkEvidence(root, campaign, live, row, node);
    if (node) {
      node.result = result;
      // History needs the original observation and a complete verdict, even
      // when a later check is intended to resolve a contrary observation.
      const earlier: Obligation[] = [];
      for (const prior of node.history) {
        const historical = await checkEvidence(
          root,
          campaign,
          live,
          prior,
          undefined,
          earlier,
        );
        if (!earlier.length) node.originalRole = historical.outcome;
        earlier.push(prior);
        // The frozen identity still binds the card when its proof is
        // unavailable. Only an observed grade binds the outcome.
        register(prior, historical, node.historyKeys);
        if (historical.disposition === "contradicted")
          node.historicalContradiction = true;
        if (
          historical.classification === undefined ||
          archiveConflict(prior, historical, listed) ||
          (prior.supersedes !== undefined && !sha256(prior.retainedDigest))
        )
          node.blocked = true;
      }
    }
    const keys: string[] = [];
    checks.push({ row, result, keys });
    register(row, result, keys);
  }
  for (const id of campaign.criteria) if (!groups.has(id)) groups.set(id, []);
  const results: CriterionResult[] = [];
  for (const [criterion, rows] of groups) {
    const refs = new Map<string, CheckResult>();
    const joins = new Map<string, CheckResult>();
    if (!rows.length) publicRows.push(absent);
    const complete = coversCriterion(
      criterion,
      rows.map((check) => {
        if (!check) return;
        const node = order.get(check.row.ref);
        return {
          originalRole: node?.history.length
            ? node.originalRole
            : check.result.outcome,
          outcome: check.result.outcome,
          pullRequest: check.result.pullRequest,
        };
      }),
    );
    for (const check of rows) {
      if (!check) continue;
      const { row, result } = check;
      const key = JSON.stringify([
        row.case ? "case" : row.kind,
        row.check,
        row.case && caseKey(row.case),
      ]);
      if (
        result.disposition === "verified" &&
        (!complete ||
          roleConflicts.has(criterion) ||
          check.keys.some((key) => sources.get(key) === null) ||
          archiveConflict(row, result, listed))
      )
        result.disposition = "missing";
      for (const prior of [refs.get(row.ref), joins.get(key)]) {
        if (!prior) continue;
        if (prior.disposition === "verified") prior.disposition = "missing";
        if (result.disposition === "verified") result.disposition = "missing";
      }
      refs.set(row.ref, result);
      joins.set(key, result);
    }
  }
  // Join conflicts and contrary observations must be settled before a
  // dependent can rely on any parent. Never downgrade a contradiction.
  for (const node of order.values()) {
    const result = node.result;
    node.blocked ||=
      node.historyKeys.some((key) => sources.get(key) === null) ||
      !dependenciesMet(node);
    if (result?.disposition === "verified" && node.blocked)
      result.disposition = "missing";
    // Only a verified replacement resolves prior contrary evidence. Report
    // the conflict privately without attributing an old grade to this check.
    if (result?.disposition === "missing" && node.historicalContradiction) {
      node.blocked = true;
      result.disposition = "contradicted";
    }
  }
  const reviewed = new Map<string, Disposition>();
  for (const [criterion, rows] of groups) {
    const evidence: CheckResult[] = [];
    const projected: PublicRow[] = [];
    for (const check of rows) {
      if (!check) continue;
      // Keep the private disposition, but never publish or count an old
      // verdict while a correction, recheck or PR role is unresolved.
      const { ref, sourceRevision, check: name, disposition } = check.result;
      const result =
        order.get(ref)?.blocked || roleConflicts.has(criterion)
          ? { ref, sourceRevision, check: name, disposition }
          : check.result;
      evidence.push(result);
      projected.push(project(check.row, result));
    }
    publicRows.push(...projected);
    reviewed.set(
      criterion,
      disposition(projected, rows.length !== projected.length),
    );
    results.push({
      criterion,
      evidence,
      disposition: disposition(evidence, rows.length !== evidence.length),
    });
  }
  if (!publicRows.length) publicRows.push(absent);
  // Evidence counts describe submitted checks. The public obligation count
  // must include even criteria absent from both submitted and frozen rows.
  const criteria = requiredCriteria.map((criterion) => ({
    criterion,
    disposition: reviewed.get(criterion) ?? ("missing" as const),
  }));
  return { coverage: results, criteria, ...verification(publicRows) };
}

/** The record kind that can hold each kind of unit. */
const unitKinds = new Map<unknown, TerminalRecord["kind"]>([
  ["canonical", "cycle"],
  ["workspace", "graded"],
]);

/** Private. How one finished run compares with its unit's target. */
interface RunEvidence {
  /** The run's directory, relative to the campaign root. */
  directory: string;
  /** Present only when every retained file still matches the record. */
  terminal?: StoredTerminal;
  /** What a record that failed verification claims, if its digest is valid. */
  unverified?: TerminalRecord;
  equivalence: Equivalence;
}

/** Private. Every listed run of one unit. Nothing is selected or credited. */
interface UnitEvidence extends TargetUnit {
  /** Why no run can match, whatever its own result says. */
  gaps: EquivalenceGap[];
  records: RunEvidence[];
}

interface ListedCard {
  path: string;
  digest?: string;
  asset?: unknown;
  scenario?: unknown;
}

interface FinishedRun extends Pick<
  RunEvidence,
  "directory" | "terminal" | "unverified"
> {
  cards: ListedCard[];
  /** Why the record cannot be used. Unset exactly when it was verified. */
  failure?: EquivalenceGap["code"];
}

/**
 * Splits a frozen inventory. A unit entry that also names a criterion is
 * malformed and stays a criterion row, so it cannot hide that criterion.
 */
function splitInventory(rows: unknown[]) {
  const entries = rows.filter(
    (row): row is RecordData => record(row) && Object.hasOwn(row, "unit"),
  );
  const separate = new Set<unknown>(
    entries.filter((entry) => !Object.hasOwn(entry, "criterion")),
  );
  return { entries, criteria: rows.filter((row) => !separate.has(row)) };
}

const unitFields = ["unit", "skill", "heading", "target"];

function validUnit(entry: RecordData): boolean {
  return (
    Object.keys(entry).every((key) => unitFields.includes(key)) &&
    unitKinds.has(entry.unit) &&
    pinnedSkills.some((skill) => skill === entry.skill) &&
    (entry.unit === "workspace"
      ? reference(entry.heading) && entry.heading !== None
      : entry.heading === undefined)
  );
}

/**
 * Lists every unit with its loaded target or the reason it has none. The fixed
 * skills always appear, so leaving out an entry cannot hide a gap.
 */
async function targetUnits(
  root: Root,
  entries: RecordData[] | undefined,
  revision: string,
) {
  const units = new Map<string, { unit: TargetUnit; entries: RecordData[] }>();
  const enter = (unit: TargetUnit, found: RecordData[]) => {
    const key = JSON.stringify([unit.unit, unit.skill, unit.heading]);
    const known = units.get(key);
    if (known) known.entries.push(...found);
    else units.set(key, { unit, entries: found });
  };
  for (const skill of pinnedSkills)
    enter({ unit: "canonical", skill, heading: None }, []);
  const known = (value: unknown) => (reference(value) ? value : Unknown);
  for (const entry of entries ?? [])
    enter(
      {
        unit: known(entry.unit),
        skill: known(entry.skill),
        heading: entry.unit === "canonical" ? None : known(entry.heading),
      },
      [entry],
    );
  const loaded: {
    unit: TargetUnit;
    target: TargetProtocol | EquivalenceGap["code"];
  }[] = [];
  for (const { unit, entries: found } of units.values())
    loaded.push({
      unit,
      target: !found.every(validUnit)
        ? "unit-malformed"
        : found.length > 1
          ? "unit-duplicate"
          : entries
            ? await loadTarget(root, unit, found[0]?.target, revision)
            : "target-unpinned",
    });
  return loaded;
}

async function loadTarget(
  root: Root,
  unit: TargetUnit,
  pin: unknown,
  revision: string,
): Promise<TargetProtocol | EquivalenceGap["code"]> {
  if (!record(pin) || !reference(pin.path)) return "target-missing";
  let bytes: Buffer;
  try {
    bytes = await readInputBounded(root, pin.path, MaxEvidenceBytes);
  } catch {
    return "target-missing";
  }
  if (digest(bytes) !== pin.digest) return "target-unpinned";
  return (
    parseTarget(await retained(root, pin.path, pin.digest), unit, revision) ??
    "target-malformed"
  );
}

/** Whether a path exists. One that cannot be checked counts as present. */
async function present(root: Root, path: string): Promise<boolean> {
  try {
    await root.lstat(
      process.platform === "win32" ? path.replaceAll("/", "\\") : path,
    );
    return true;
  } catch (cause) {
    return !isNotExist(cause);
  }
}

/**
 * Finds the run a listed scorecard belongs to: the outermost directory with a
 * terminal record. A directory with packets but no record is a run that never
 * finished, and any record below it is one of that run's own files.
 */
async function runDirectory(
  root: Root,
  scorecard: string,
): Promise<string | undefined> {
  const parts = scorecard.split("/");
  for (let depth = 1; depth < parts.length; depth++) {
    const directory = parts.slice(0, depth).join("/");
    if (await present(root, `${directory}/${TerminalFile}`)) return directory;
    if (await present(root, `${directory}/packets`)) return;
  }
}

async function finishedRuns(
  root: Root,
  scorecards: string[],
): Promise<FinishedRun[]> {
  const runs = new Map<string, FinishedRun>();
  for (const path of new Set(scorecards)) {
    const directory = await runDirectory(root, path);
    if (directory === undefined) continue;
    let run = runs.get(directory);
    if (!run) {
      run = await readRun(root, directory);
      runs.set(directory, run);
    }
    run.cards.push(await listedCard(root, path));
  }
  return [...runs.values()];
}

async function readRun(root: Root, directory: string): Promise<FinishedRun> {
  const run: FinishedRun = { directory, cards: [] };
  try {
    const opened = await openSubRoot(root, directory);
    try {
      const terminal = await readTerminal(opened);
      if (terminal) run.terminal = terminal;
      else run.failure = "terminal-missing";
    } finally {
      await opened.close();
    }
  } catch (cause) {
    // The message can name private files, so only the code is kept.
    const known = cause instanceof TerminalError ? cause : undefined;
    run.failure = known?.code ?? "record-unreadable";
    delete run.terminal;
    if (known?.record) run.unverified = known.record;
  }
  return run;
}

async function listedCard(root: Root, path: string): Promise<ListedCard> {
  const card: ListedCard = { path };
  try {
    const bytes = await readInputBounded(
      root,
      path,
      MaxNormalizedScorecardBytes,
    );
    card.digest = digest(bytes);
    const value: unknown = JSON.parse(bytes.toString("utf8"));
    if (record(value)) {
      card.asset = value.asset;
      card.scenario = value.scenario;
    }
  } catch {
    // An unavailable card is already counted where the campaign reads it.
  }
  return card;
}

/**
 * Whether a run is evidence for a unit. A record too damaged to say what it
 * holds counts against every unit its listed cards could belong to.
 */
function belongsTo(run: FinishedRun, unit: TargetUnit): boolean {
  const terminal = run.terminal?.record ?? run.unverified;
  const workspace = unit.unit === "workspace";
  if (!terminal)
    return run.cards.some(
      ({ asset, scenario }) =>
        asset === skillTarget(unit.skill).asset &&
        (workspace
          ? scenario === unit.heading
          : DEFAULT_SCENARIOS.some((name) => name === scenario)),
    );
  const { kind, lanes, metadata } = terminal;
  return (
    metadata.skill.name === unit.skill &&
    kind === unitKinds.get(unit.unit) &&
    (!workspace || metadata.scenarios.includes(unit.heading)) &&
    run.cards.some((card) =>
      lanes.some(
        ({ scorecard }) =>
          scorecard !== null &&
          `${run.directory}/${scorecard.path}` === card.path &&
          // A failed record already says that a file changed.
          (run.failure !== undefined || scorecard.digest === card.digest),
      ),
    )
  );
}

/** Reads what a comparison needs besides the record. Bad files stay absent. */
async function compareRun(
  root: Root,
  { directory, terminal }: FinishedRun & { terminal: StoredTerminal },
  target: TargetProtocol,
): Promise<Equivalence> {
  const deliveries = new Map<string, unknown>();
  for (const { lane, delivery } of terminal.record.lanes)
    if (lane === target.lane && delivery)
      deliveries.set(
        delivery.path,
        await retained(root, `${directory}/${delivery.path}`, delivery.digest),
      );
  const evidence = new Set<string>();
  for (const { equivalentEnvironments } of Object.values(target.runs))
    for (const { evidence: pin } of equivalentEnvironments)
      if (record(await retained(root, pin.path, pin.digest)))
        evidence.add(pin.digest);
  return compareProtocol(terminal.record, target, { deliveries, evidence });
}

async function unitEvidence(
  root: Root,
  campaign: Campaign,
  entries: RecordData[] | undefined,
): Promise<UnitEvidence[]> {
  const runs = await finishedRuns(root, campaign.runs);
  const evidence: UnitEvidence[] = [];
  const refused = (code: EquivalenceGap["code"]): Equivalence => ({
    status: "gap",
    gaps: [{ code }],
    basis: null,
  });
  for (const { unit, target } of await targetUnits(
    root,
    entries,
    campaign.targetRevision,
  )) {
    const records: RunEvidence[] = [];
    for (const run of runs) {
      if (!belongsTo(run, unit)) continue;
      const { directory, terminal, unverified, failure } = run;
      records.push({
        directory,
        ...(terminal && { terminal }),
        ...(unverified && { unverified }),
        equivalence: !terminal
          ? refused(failure ?? "record-unreadable")
          : typeof target === "string"
            ? refused(target)
            : await compareRun(root, { ...run, terminal }, target),
      });
    }
    const gaps: EquivalenceGap[] = [];
    if (typeof target === "string") gaps.push({ code: target });
    if (records.length === 0) gaps.push({ code: "terminal-missing" });
    evidence.push({ ...unit, gaps, records });
  }
  return evidence;
}

/**
 * Returns null for an ordinary run. Without an independent inventory pin,
 * campaign criteria stay missing. Coverage retains private check details.
 * Criteria summarizes the fixed inventory using only publishable verdicts.
 * Equivalence holds private comparisons that affect no other result.
 * Only text and code cross the CLI boundary.
 */
export async function auditCampaign(
  directory: string,
  frozen: FrozenInventory | undefined = operatorPin(),
): Promise<{
  code: 0 | 1;
  text: string;
  coverage: CriterionResult[];
  assertionEvidence: AssertionSummary[];
  criteria: Pick<CriterionResult, "criterion" | "disposition">[];
  equivalence: UnitEvidence[];
} | null> {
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
    const split = Array.isArray(expected)
      ? splitInventory(expected)
      : undefined;
    const allRows = split?.criteria;
    const { active: inventory, order } = correctionGraph(campaign, allRows);
    const { controls, unavailable, listed, live, assertionEvidence } =
      await campaignCards(root, campaign.runs, allRows ?? []);
    let passed = 0,
      failed = 0,
      invalid = 0;
    for (const { card, assessment } of controls) {
      if (assessment) {
        passed += assessment.passed;
        failed += assessment.failed;
        invalid += assessment.invalid.length;
        continue;
      }
      for (const assertion of card.assertions ?? []) {
        if (invalidReason(assertion.invalid)) invalid++;
        else if (assertion.passed) passed++;
        else failed++;
      }
    }

    const missing = [
      "missing #155 separate change attribution",
      ...pinnedSkills.map(
        (skill) => `missing #193 cycle evidence for ${skill}`,
      ),
    ];
    const { coverage, criteria, markdown, gaps } = await coverageFor(
      root,
      campaign,
      inventory,
      listed,
      live,
      order,
      conflictingChangeCriteria(allRows ?? []),
    );
    const verified = criteria.filter(
      (row) => row.disposition === "verified",
    ).length;
    const text = [
      `0/${pinnedSkills.length} skills verified`,
      `${unavailable} unavailable scorecard${unavailable === 1 ? "" : "s"}`,
      `${controls.length} retained control${controls.length === 1 ? "" : "s"}, ${passed} passed, ${failed} failed, ${invalid} invalid assertions`,
      ...missing,
      "",
      "### Issue criteria",
      "",
      `${verified}/${criteria.length} criteria verified`,
      "",
      "| criterion | disposition |",
      "| --- | --- |",
      ...criteria.map(
        ({ criterion, disposition }) => `| ${criterion} | ${disposition} |`,
      ),
      "",
      markdown,
      "",
    ].join("\n");
    return {
      code:
        missing.length || unavailable || gaps || verified !== criteria.length
          ? 1
          : 0,
      text,
      coverage,
      assertionEvidence,
      criteria,
      equivalence: await unitEvidence(root, campaign, split?.entries),
    };
  } finally {
    await root.close();
  }
}
