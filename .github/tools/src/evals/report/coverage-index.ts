/** Retained control discovery, private campaign checks and reviewed PR evidence. */
import { lstat } from "node:fs/promises";
import { join, posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { companionActions } from "../bank/obligations.ts";
import { rejectDuplicateProperties } from "../encoding/json-read.ts";
import { simpleFoldKey, trimSpace } from "../encoding/text.ts";
import { digest } from "../evidence/validate.ts";
import { DEFAULT_SCENARIOS } from "../packet/target.ts";
import { ErrNotExist } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import {
  requireSameEffortByProvider,
  requireSameGradingMethod,
} from "../results/comparison.ts";
import { parseStoredScorecard } from "../results/scorecard-parse.ts";
import { AssetKind, MaxNormalizedScorecardBytes } from "../results/kind.ts";
import {
  rubricUnits,
  type Scorecard,
  type ScorecardAssertion,
} from "../results/scorecard.ts";
import { validateSemanticReview } from "../results/semantic-review.ts";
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
import { comparableIdentityFields } from "../runs/retained-packet.ts";
import {
  None,
  pairWorkspace,
  readTerminal,
  TerminalError,
  TerminalFile,
  Unknown,
  verifyPinnedTerminal,
  type StoredTerminal,
  type TerminalRecord,
} from "../runs/terminal.ts";
import { portablePath } from "../storage/paths.ts";
import { openRoot, type Root, type RootedInfo } from "../storage/root.ts";
import {
  conflictingChangeCriteria,
  coversCriterion,
  cycleEvidence,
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
    return decodeJson(raw);
  } catch {
    // A private reference can outlive the file. Keep its gap without exposing diagnostics.
    return;
  }
}

/** Decodes strict JSON. Absent or malformed bytes give no value. */
function decodeJson(raw: Buffer | undefined): unknown {
  if (!raw || rejectDuplicateProperties(raw) !== null) return;
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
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
    // A workspace subject reads its bank, so no subject input was digested.
    (sha256(value.inputDigest) ||
      (value.bankKind === "workspace" && value.inputDigest === None)) &&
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
  pinned?: { card: Scorecard; expected: ValiditySource["expected"] },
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
    const expected = pinned?.expected;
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
            expected: await bindingPin(root, origins.get(lookup) ?? []),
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
 * It can also pin the terminal records that may earn credit, the companions a
 * skill needs, the retained proof of an expired run, the records set aside for
 * a rerun and the values reviewed for publication.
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

/** The only lane whose delivery receipts can earn coverage. */
const creditedLane = "claude";
const control = "without_skill";
const pairSlots = ["with_skill", control] as const;

/** A file in the campaign root and the SHA-256 of its exact bytes. */
interface PinnedFile {
  path: string;
  digest: string;
}

/** What an auditor retained of a run whose raw files are gone. */
interface ExpiredProof {
  terminal: PinnedFile;
  /** Maps a path from the record's own inventory to its retained copy. */
  files: { path: string; retained: string }[];
}

/** Clears one record that cannot be ordered, and names the rerun it needs. */
interface SetAside extends PinnedFile {
  /** The rerun's own attempt ID, never a lane's. */
  replacement: string;
  /** The side of a workspace unit that the rerun replaces. */
  configuration?: string;
}

const attemptIdentity = [
  "attempt",
  "completedAt",
  "outcome",
  "terminalDigest",
  "inventoryDigest",
] as const;
type AttemptIdentity = Record<(typeof attemptIdentity)[number], string>;

/** One well-formed unit entry of the pinned inventory. */
interface UnitEntry extends RecordData {
  target?: unknown;
  /** Every workspace heading the skill needs. Only a canonical unit has it. */
  companions?: string[];
  /** The SHA-256 of each terminal record that can earn credit. */
  terminals?: string[];
  expired?: ExpiredProof[];
  setAside?: SetAside[];
  /** Reviewed values that may be published. */
  publication?: {
    heading?: string;
    attempts?: AttemptIdentity[];
    assertions?: string[];
    /** Commit IDs. Anything else in here is ignored, so it stays withheld. */
    revisions?: unknown;
  };
}

type CampaignCode =
  | EquivalenceGap["code"]
  | "directory-link"
  | "directory-unreadable"
  | "terminal-misplaced";

type SelectionCode =
  | EquivalenceGap["code"]
  | "assertion-gap"
  | "assertion-invalid"
  | "attempt-conflict"
  | "card-unlisted"
  | "cards-incomparable"
  | "companions-conflict"
  | "companions-missing"
  | "controls-skipped"
  | "delivery-gap"
  | "delivery-unconfirmed"
  | "expired-mismatch"
  | "expired-unproven"
  | "packet-mismatch"
  | "protocol-different"
  | "replacement-ineligible"
  | "review-missing"
  | "rubric-gap"
  | "scenario-subset"
  | "target-models-differ"
  | "target-uncreditable"
  | "terminal-lost"
  | "terminal-unpinned";

/**
 * Gaps in what a unit's evidence is measured with or counted beside. They keep
 * the unit from credit and say nothing against its own cards.
 */
const outsideCodes = /^(?:companions-|target-models-differ$)/;

/** Gaps the auditor's own files leave open, which no rerun can close. */
const auditorCodes =
  /^(?:target-|unit-|companions-|expired-)|^(?:card-unlisted|evidence-unverified|terminal-lost|terminal-unpinned)$/;

interface SelectionGap {
  code: SelectionCode;
  /** Private until the pinned entry reviews it. */
  assertion?: string;
  /** The side the gap is on. One gap can be on both. */
  configuration?: string;
  /** Names of the compared fields that differ, never their values. */
  fields?: readonly string[];
}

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

/** Private. Every finished run of one unit, whatever its result. */
interface UnitEvidence extends TargetUnit {
  /** Why no run can match, whatever its own result says. */
  gaps: EquivalenceGap[];
  records: RunEvidence[];
}

type Lane = TerminalRecord["lanes"][number];

interface FinishedRun extends Omit<RunEvidence, "equivalence"> {
  /** The SHA-256 of the record's bytes, unless they could not be read. */
  digest?: string;
  /** Why the record cannot be used. Unset exactly when it was verified. */
  failure?: EquivalenceGap["code"];
  /** The run lies where only another run's inputs or output belong. */
  misplaced?: true;
  /** The retained proof that replaces the raw files, and the unit it is for. */
  expired?: { owner?: string; files: ReadonlyMap<string, string> };
}

interface AuditUnit {
  key: string;
  unit: TargetUnit;
  /** Present only for a single well-formed entry. */
  entry?: UnitEntry;
  target: TargetProtocol | EquivalenceGap["code"];
  /** A fixed skill's cycle, or a heading that its entry lists. */
  required: boolean;
}

type AttemptState =
  "damaged" | "ignored" | "not-selected" | "selected" | "set-aside" | "skipped";

/** Private. One finished run as evidence for one unit. */
interface Attempt extends Pick<FinishedRun, "directory" | "digest"> {
  record?: TerminalRecord;
  configuration?: string;
  state: AttemptState;
  reasons: SelectionCode[];
  /** The compared fields that show another protocol. */
  differences: readonly string[];
  /** What the comparison with the target rests on, if one was possible. */
  basis?: ComparisonBasis;
}

interface ComparisonBasis extends NonNullable<Equivalence["basis"]> {
  /** Whether the target's own or a listed equivalent environment matched. */
  environment: "same" | "equivalent" | "unproven";
}

interface Candidate extends Attempt {
  run: FinishedRun & { digest: string };
  record: TerminalRecord;
}

const isCandidate = (attempt: Attempt): attempt is Candidate =>
  "run" in attempt;

/** Fixed-width UTC times sort as text. */
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Private. What was selected for one unit, and why it may not count. */
interface UnitSelection extends TargetUnit {
  required: boolean;
  /** Empty exactly when the unit earns credit. */
  gaps: SelectionGap[];
  /** With-skill assertions that failed. They do not remove credit. */
  failed: string[];
  attempts: Attempt[];
}

const unitKey = ({ unit, skill, heading }: TargetUnit) =>
  JSON.stringify([unit, skill, heading]);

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

type Check = (value: unknown) => boolean;
const listOf =
  (item: Check): Check =>
  (value) =>
    Array.isArray(value) && value.every(item);
const uniqueList =
  (item: Check): Check =>
  (value) =>
    listOf(item)(value) &&
    new Set(value as unknown[]).size === (value as unknown[]).length;
/** Requires every field without a question mark and allows no other field. */
const fieldsOf =
  (fields: Record<string, Check>): Check =>
  (value) =>
    record(value) &&
    Object.keys(value).every((key) =>
      ["", "?"].some((end) => Object.hasOwn(fields, key + end)),
    ) &&
    Object.entries(fields).every(([name, check]) => {
      const key = name.replace("?", "");
      return Object.hasOwn(value, key) ? check(value[key]) : name !== key;
    });
const headingName: Check = (value) => reference(value) && value !== None;
const pinnedFile = { path: reference, digest: sha256 };
const setAside = { ...pinnedFile, replacement: reference };

const evidenceFields: Record<string, Check> = {
  skill: (value) => pinnedSkills.some((skill) => skill === value),
  "target?": () => true,
  "terminals?": listOf(sha256),
  "expired?": listOf(
    fieldsOf({
      terminal: fieldsOf(pinnedFile),
      files: listOf(fieldsOf({ path: reference, retained: reference })),
    }),
  ),
  "publication?": fieldsOf({
    "heading?": reference,
    "attempts?": listOf(
      fieldsOf(
        Object.fromEntries(attemptIdentity.map((key) => [key, reference])),
      ),
    ),
    "assertions?": listOf(reference),
    "revisions?": () => true,
  }),
};
const canonicalEntry = fieldsOf({
  ...evidenceFields,
  unit: (value) => value === "canonical",
  "companions?": uniqueList(headingName),
  "setAside?": listOf(fieldsOf(setAside)),
});
const workspaceEntry = fieldsOf({
  ...evidenceFields,
  unit: (value) => value === "workspace",
  heading: headingName,
  "setAside?": listOf(
    fieldsOf({
      ...setAside,
      configuration: (value) => pairSlots.some((slot) => slot === value),
    }),
  ),
});
const validUnit = (entry: RecordData): entry is UnitEntry =>
  canonicalEntry(entry) || workspaceEntry(entry);

/**
 * Lists every unit with its loaded target or the reason it has none. The fixed
 * skills and their companions always appear, so leaving out an entry cannot
 * hide a gap.
 */
async function targetUnits(
  root: Root,
  entries: RecordData[] | undefined,
  revision: string,
) {
  const units = new Map<string, { unit: TargetUnit; entries: RecordData[] }>();
  const required = new Set<string>();
  const enter = (unit: TargetUnit, found: RecordData[] = []) => {
    const key = unitKey(unit);
    const known = units.get(key);
    if (known) known.entries.push(...found);
    else units.set(key, { unit, entries: found });
    if (!found.length) required.add(key);
  };
  for (const skill of pinnedSkills)
    enter({ unit: "canonical", skill, heading: None });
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
  for (const { unit, entries: found } of units.values())
    if (found.length === 1 && validUnit(found[0]!))
      for (const heading of found[0].companions ?? [])
        enter({ unit: "workspace", skill: unit.skill, heading });
  const loaded = new Map<string, AuditUnit>();
  for (const [key, { unit, entries: found }] of units) {
    const [entry] = found;
    const usable = found.every(validUnit) && found.length < 2;
    loaded.set(key, {
      key,
      unit,
      required: required.has(key),
      ...(usable && entry && { entry }),
      target: !found.every(validUnit)
        ? "unit-malformed"
        : !usable
          ? "unit-duplicate"
          : entries
            ? await loadTarget(root, unit, entry?.target, revision)
            : "target-unpinned",
    });
  }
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

/** Whether a target asks for everything a credited unit has to show. */
function creditableTarget({ lane, heading, runs }: TargetProtocol): boolean {
  if (lane !== creditedLane) return false;
  if (heading !== None) return true;
  const { scenarios, control: other, ...run } = runs.cycle!;
  return (
    isDeepStrictEqual([...scenarios].sort(), [...DEFAULT_SCENARIOS].sort()) &&
    other !== None &&
    other.configuration === control &&
    run.scenarioSubset === false &&
    run.controlsSkipped === false
  );
}

/**
 * Finds every finished run without relying on the submitted list. On each path
 * the first directory with a terminal record is a run, and its own files are
 * left to that record. A run that never finished holds only its inputs and
 * partial output, so a record in it is reported and never selected.
 */
async function findTerminals(root: Root) {
  const found: { directory: string; misplaced?: true }[] = [];
  const problems: { code: CampaignCode; directory: string }[] = [];
  const native = (path: string) =>
    process.platform === "win32" ? path.replaceAll("/", "\\") : path;
  const visit = async (
    directory: string,
    unfinished: readonly string[],
    foreign: boolean,
  ) => {
    let names: string[];
    try {
      names = (await root.readDir(directory)).map(({ name }) => name).sort();
    } catch {
      problems.push({ code: "directory-unreadable", directory });
      return;
    }
    const top = directory === ".";
    if (names.includes(TerminalFile)) {
      if (!top) {
        found.push({ directory, ...(foreign && { misplaced: true }) });
        return;
      }
      problems.push({ code: "terminal-misplaced", directory });
    }
    const open =
      !top &&
      (names.includes("cycle.json") || names.includes("workspace-smoke.json"));
    const roots = open ? [...unfinished, `${directory}/`] : unfinished;
    for (const name of names) {
      const path = top ? name : `${directory}/${name}`;
      try {
        const info = await root.lstat(native(path));
        if (info.isSymbolicLink() || info.isIrregular()) {
          problems.push({ code: "directory-link", directory: path });
          continue;
        }
        if (!info.isDirectory()) continue;
      } catch {
        problems.push({ code: "directory-unreadable", directory: path });
        continue;
      }
      if (
        roots.some((base) =>
          /^(?:controls\/[^/]+\/)?packets$/.test(path.slice(base.length)),
        )
      )
        continue;
      await visit(path, roots, foreign || open || name === "packets");
    }
  };
  await visit(".", [], false);
  return { found, problems };
}

async function readRun(
  root: Root,
  directory: string,
  expired: ReadonlySet<string>,
): Promise<FinishedRun> {
  const run: FinishedRun = { directory };
  try {
    const opened = await openSubRoot(root, directory);
    try {
      if (!(await opened.lstat(TerminalFile)).isFile())
        throw new Error("not a regular file");
      const bytes = await readInputBounded(
        opened,
        TerminalFile,
        MaxEvidenceBytes,
      );
      run.digest = digest(bytes);
      // The proof for an expired run says which of its files still matter.
      const terminal = expired.has(run.digest)
        ? verifyPinnedTerminal(bytes, run.digest)
        : await readTerminal(opened, { expectedDigest: run.digest });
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
  if (expired.has(run.digest ?? "")) run.expired = { files: new Map() };
  return run;
}

/** Reads the finished runs in the tree and those only a pinned proof retains. */
async function finishedRuns(root: Root, units: ReadonlyMap<string, AuditUnit>) {
  const runs: FinishedRun[] = [];
  /** Entries whose proof holds no usable record. It cannot be ordered. */
  const unproven = new Set<string>();
  const proven = new Set<string>();
  const expired = new Set<string>();
  for (const { key, entry } of units.values())
    for (const { terminal: pin, files } of entry?.expired ?? []) {
      expired.add(pin.digest);
      try {
        const bytes = await readInputBounded(root, pin.path, MaxEvidenceBytes);
        runs.push({
          directory: posix.dirname(pin.path),
          digest: pin.digest,
          terminal: verifyPinnedTerminal(bytes, pin.digest),
          expired: {
            owner: key,
            files: new Map(files.map(({ path, retained }) => [path, retained])),
          },
        });
        proven.add(pin.digest);
      } catch {
        unproven.add(key);
      }
    }
  const { found, problems } = await findTerminals(root);
  for (const { directory, misplaced } of found) {
    const run = await readRun(root, directory, expired);
    if (misplaced) runs.push({ ...run, misplaced });
    else if (!proven.has(run.digest ?? "")) runs.push(run);
  }
  return { runs, problems, unproven };
}

/** The units that a record says it is evidence for. */
function recordUnits(terminal: TerminalRecord | undefined): string[] {
  if (!terminal) return [];
  const { kind, lanes, metadata } = terminal;
  const { name: skill } = metadata.skill;
  if (kind === "cycle")
    return [unitKey({ unit: "canonical", skill, heading: None })];
  return kind === "graded"
    ? lanes.map(({ scenario }) =>
        unitKey({ unit: "workspace", skill, heading: scenario }),
      )
    : [];
}

/**
 * Lists the units a run counts for or against. A record that proved its own
 * digest names them itself. For any other, only pinned case rows below its
 * directory can name the skill, because the rest of that directory is as
 * doubtful as the record.
 */
function owners(
  run: FinishedRun,
  units: ReadonlyMap<string, AuditUnit>,
  rows: readonly unknown[],
): AuditUnit[] {
  const named = [
    ...new Set(recordUnits(run.terminal?.record ?? run.unverified)),
  ].flatMap((key) => units.get(key) ?? []);
  if (run.terminal) return named;
  const required = named.filter((unit) => unit.required);
  if (required.length) return required;
  const skills = new Set<unknown>();
  for (const row of rows)
    if (
      record(row) &&
      record(row.case) &&
      reference(row.case.scorecard) &&
      row.case.scorecard.startsWith(`${run.directory}/`)
    )
      skills.add(row.case.skill);
  return skills.size === 1
    ? [...units.values()].filter(
        ({ unit, required }) => required && skills.has(unit.skill),
      )
    : [];
}

/** Reads one file that a record lists, wherever the campaign still keeps it. */
function evidenceReader(root: Root, { directory, expired }: FinishedRun) {
  return async (file: PinnedFile | null | undefined) => {
    if (!file) return;
    const path = expired
      ? expired.files.get(file.path)
      : `${directory}/${file.path}`;
    if (path === undefined) return;
    try {
      const bytes = await readInputBounded(root, path, MaxEvidenceBytes);
      if (digest(bytes) === file.digest) return bytes;
    } catch {
      // A file that cannot be read leaves the same gap as one that is gone.
    }
  };
}
type EvidenceReader = ReturnType<typeof evidenceReader>;

/** Reads what a comparison needs besides the record. Bad files stay absent. */
async function compareRun(
  root: Root,
  run: FinishedRun & { terminal: StoredTerminal },
  target: TargetProtocol,
): Promise<Equivalence> {
  const read = evidenceReader(root, run);
  const deliveries = new Map<string, unknown>();
  for (const { lane, delivery } of run.terminal.record.lanes)
    if (lane === target.lane && delivery)
      deliveries.set(delivery.path, decodeJson(await read(delivery)));
  const evidence = new Set<string>();
  for (const { equivalentEnvironments } of Object.values(target.runs))
    for (const { evidence: pin } of equivalentEnvironments)
      if (record(await retained(root, pin.path, pin.digest)))
        evidence.add(pin.digest);
  return compareProtocol(run.terminal.record, target, { deliveries, evidence });
}

// A provider name can hold any character, a line break included.
const environmentField =
  /^(?:platform|architecture|nodeVersion|cliVersions\..+)$/s;

function comparisonBasis({
  basis,
  gaps,
}: Equivalence): ComparisonBasis | undefined {
  if (!basis) return;
  return {
    ...basis,
    environment: gaps.some(({ field = "" }) => environmentField.test(field))
      ? "unproven"
      : basis.environments.evidence
        ? "equivalent"
        : "same",
  };
}

/**
 * Whether the targets of the required units name more than one subject and
 * grader. One requested alias can resolve to two models, so both names count.
 * Nothing shows which pair was meant, so none of them is preferred.
 */
function modelsDiffer(units: Iterable<AuditUnit>): boolean {
  const pairs = new Set<string>();
  for (const { required, target } of units)
    if (required && typeof target !== "string")
      for (const { provider } of Object.values(target.runs))
        pairs.add(
          JSON.stringify(
            [provider.subject, provider.grader].map((stage) => [
              stage.provider,
              stage.requestedModel,
              stage.requestedEffort,
              stage.resolvedModel,
            ]),
          ),
        );
  return pairs.size > 1;
}

/** Whether every item of `items` occurs in `all` at least as often. */
function containedIn(items: readonly unknown[], all: readonly unknown[]) {
  const rest = [...all];
  return items.every((item) => {
    const index = rest.findIndex((other) => isDeepStrictEqual(item, other));
    if (index < 0) return false;
    rest.splice(index, 1);
    return true;
  });
}

/**
 * Names the compared fields that show an attempt followed another protocol. A
 * model that a result leaves unnamed, a session that was never recorded, or an
 * environment whose evidence is lost proves no difference, so an attempt with
 * only such gaps keeps its place.
 */
function provenDifferences(
  finished: TerminalRecord,
  target: AuditUnit["target"],
  { gaps }: Equivalence,
): string[] {
  if (typeof target === "string") return [];
  const unverified = gaps.some(({ code }) => code === "evidence-unverified");
  const lanes = finished.lanes.filter(({ lane }) => lane === target.lane);
  const run =
    target.runs[
      target.heading === None ? "cycle" : (lanes[0]?.configuration ?? None)
    ];
  const unproven = (field: string, at: EquivalenceGap["at"]): boolean => {
    if (environmentField.test(field)) return unverified;
    const [, stage, value] =
      /^providers\.(subject|grader)\.(resolvedModels|unreportedResults)$/.exec(
        field,
      ) ?? [];
    if (value === "unreportedResults") return true;
    if (value === "resolvedModels") {
      const name = stage as "subject" | "grader";
      const { resolvedModel, internalModels } = run!.provider[name];
      return finished.metadata.providers
        .filter(({ lane }) => lane === target.lane)
        .every(
          ({ [name]: { resolvedModels, unreportedResults } }) =>
            unreportedResults > 0 &&
            resolvedModels !== Unknown &&
            resolvedModels.every((model) =>
              [resolvedModel, ...internalModels].includes(model),
            ),
        );
    }
    if (field !== "lanes.sessions") return false;
    const inCell = (cell: Pick<Lane, "configuration" | "scenario">) =>
      cell.configuration === at?.configuration && cell.scenario === at.scenario;
    const expected = run!.lanes.find(inCell)!.sessions;
    return lanes
      .filter(inCell)
      .every(
        ({ sessions }) =>
          sessions !== Unknown && containedIn(sessions, expected),
      );
  };
  return [
    ...new Set(
      gaps.flatMap(({ code, field = "", at }) =>
        code === "missing" ||
        code === "extra" ||
        code === "duplicate" ||
        (code === "conflict" && !unproven(field, at))
          ? // The rest of this name is the provider that the target lists.
            [field.replace(/^cliVersions\..+/s, "cliVersions")]
          : [],
      ),
    ),
  ].sort();
}

const creditedLanes = (record: TerminalRecord) =>
  record.lanes.filter(({ lane }) => lane === creditedLane);

/** Why an attempt is passed over, so an older complete one can still count. */
function skipReasons(
  { kind, outcome, metadata, lanes }: TerminalRecord,
  differences: readonly string[],
): SelectionCode[] {
  const ended =
    kind === "cycle"
      ? outcome
      : lanes.find(({ lane }) => lane === creditedLane)!.outcome;
  return [
    ...(ended === "interrupted" ? (["attempt-interrupted"] as const) : []),
    ...(ended === "incomplete" ? (["attempt-incomplete"] as const) : []),
    ...(metadata.scenarioSubset === true ? (["scenario-subset"] as const) : []),
    ...(metadata.controlsSkipped === true
      ? (["controls-skipped"] as const)
      : []),
    ...(differences.length ? (["protocol-different"] as const) : []),
  ];
}

/** The set-aside in `unit` that applies to `run`, if its record allows it. */
function matchingSetAside(
  { key, entry }: AuditUnit,
  run: FinishedRun,
  units: ReadonlyMap<string, AuditUnit>,
): SetAside | undefined {
  const known = run.terminal?.record ?? run.unverified;
  const named = recordUnits(known).filter((name) => units.get(name)?.required);
  if (named.length && !named.includes(key)) return;
  return entry?.setAside?.find(
    (aside) =>
      aside.path === `${run.directory}/${TerminalFile}` &&
      aside.digest === run.digest &&
      (!known ||
        known.kind !== "graded" ||
        creditedLanes(known).some(
          ({ configuration }) => configuration === aside.configuration,
        )),
  );
}

/** Judges one run as evidence for a unit without looking at its results. */
function classify(
  run: FinishedRun,
  unit: AuditUnit,
  units: ReadonlyMap<string, AuditUnit>,
  equivalence: Equivalence,
  listed: ReadonlySet<string>,
): Attempt | Candidate {
  const { directory, digest: hash, terminal, unverified, expired } = run;
  const differences = terminal
    ? provenDifferences(terminal.record, unit.target, equivalence)
    : [];
  const basis = comparisonBasis(equivalence);
  const attempt = (
    state: AttemptState,
    reasons: readonly SelectionCode[],
  ): Attempt => {
    const known = terminal?.record ?? unverified;
    const configuration =
      known?.kind === "graded"
        ? (creditedLanes(known)[0] ?? known.lanes[0])?.configuration
        : undefined;
    return {
      directory,
      ...(hash && { digest: hash }),
      ...(known && { record: known }),
      ...(configuration && { configuration }),
      state,
      reasons: [...new Set(reasons)].sort(),
      differences,
      ...(basis && { basis }),
    };
  };
  if (!expired && matchingSetAside(unit, run, units))
    return attempt("set-aside", []);
  if (!terminal || !hash)
    return attempt("damaged", [run.failure ?? "record-unreadable"]);
  const lanes = creditedLanes(terminal.record);
  if (!lanes.length) return attempt("ignored", []);
  const skipped = skipReasons(terminal.record, differences);
  // A proof pinned for another unit is a mistake to correct, not a reason that
  // this unit may pass the attempt over.
  if (skipped.length && (!expired || expired.owner === unit.key))
    return attempt("skipped", skipped);
  return {
    ...attempt("not-selected", [
      ...skipped,
      ...(typeof unit.target === "string"
        ? []
        : equivalence.gaps.map(({ code }) => code)),
      ...(expired && expired.owner !== unit.key
        ? (["expired-unproven"] as const)
        : []),
      ...(!expired &&
      lanes.some(
        ({ scorecard }) =>
          scorecard && !listed.has(`${directory}/${scorecard.path}`),
      )
        ? (["card-unlisted"] as const)
        : []),
    ]),
    run: { ...run, digest: hash },
    record: terminal.record,
  };
}

/**
 * Selects the latest attempt of one requirement. Two results that finished
 * together, or one attempt with two identities, cannot be ordered.
 */
function selectLatest(attempts: readonly Attempt[]) {
  const [chosen] = attempts.filter(isCandidate).sort(
    (a, b) =>
      compareText(b.record.completedAt, a.record.completedAt) ||
      // Copies of one record share every identity. Judge the best-kept copy.
      a.reasons.length - b.reasons.length,
  );
  if (!chosen) return "terminal-missing";
  const conflict = attempts.some(
    (attempt) =>
      attempt.record &&
      attempt.digest !== chosen.digest &&
      (isCandidate(attempt)
        ? attempt.record.attempt === chosen.record.attempt ||
          attempt.record.completedAt === chosen.record.completedAt
        : attempt.state === "skipped" &&
          attempt.record.attempt === chosen.record.attempt),
  );
  return conflict ? "attempt-conflict" : chosen;
}

/** Whether every rerun that a set-aside demands is there to be selected. */
function rerunsPresent(
  asides: readonly SetAside[],
  attempts: readonly Attempt[],
): boolean {
  return asides.every(({ path, digest: hash, replacement }) => {
    const replaced = attempts.find(
      (attempt) =>
        attempt.digest === hash &&
        `${attempt.directory}/${TerminalFile}` === path,
    )?.record;
    return attempts.some(
      (attempt) =>
        isCandidate(attempt) &&
        attempt.record.attempt === replacement &&
        // An attempt that finished earlier did not rerun this one.
        (!replaced || attempt.record.completedAt > replaced.completedAt),
    );
  });
}

/** What a selected attempt's own cards and receipts prove. */
interface Judgment {
  gaps: SelectionGap[];
  failed: string[];
}

const packetOf = ({ metadata }: TerminalRecord, lane: Lane) =>
  metadata.packets.find(
    ({ configuration, scenario }) =>
      configuration === lane.configuration && scenario === lane.scenario,
  );

/** Judges every credited card of a selected attempt from the bound files. */
async function judgeAttempt(
  root: Root,
  { run, record }: Candidate,
  cases: readonly CheckResult[],
): Promise<Judgment> {
  const read = evidenceReader(root, run);
  const gaps: SelectionGap[] = [];
  const failed: string[] = [];
  const cards = new Map<string, Scorecard[]>();
  const files = run.expired ? archivedRoot(record, read) : root;
  for (const lane of creditedLanes(record)) {
    const { configuration, delivery, grade, scorecard } = lane;
    const gap = (code: SelectionCode, assertion?: string) =>
      gaps.push({ code, configuration, ...(assertion && { assertion }) });
    const bytes = await read(scorecard);
    let card: Scorecard | undefined;
    try {
      card =
        bytes &&
        parseStoredScorecard(
          bytes,
          lane.lane,
          lane.scenario,
          record.metadata.skill.asset,
          AssetKind.Skill,
        );
    } catch {
      // The card's own text stays private, so only the code is kept.
    }
    if (!bytes || !card || !scorecard || !delivery || !grade) {
      gap("evidence-missing");
      continue;
    }
    cards.set(configuration, [...(cards.get(configuration) ?? []), card]);
    const { rubricCheck } = card;
    // The runner writes the check on every card. Without it, no score is proven.
    if (!rubricCheck || rubricUnits(rubricCheck).some((own) => own.gaps.length))
      gap("rubric-gap");
    let validity =
      (await retainedValidity(
        files,
        run.expired ? scorecard.path : `${run.directory}/${scorecard.path}`,
        bytes,
        card,
        true,
        "campaign",
        {
          card,
          expected: {
            run: lane.run!,
            attempt: lane.attempt!,
            inputDigest: packetOf(record, lane)?.subjectInputDigest ?? "",
            gradeDigest: grade.digest,
          },
        },
      ).catch(() => undefined)) ?? assessValidity(card, "Unreadable evidence");
    if (run.expired)
      validity = await archivedValidity(
        read,
        record,
        lane,
        card,
        validity,
        cases,
      );
    if (validity.gap !== undefined || !validity.assertions.length)
      gap("delivery-gap");
    for (const { id, disposition } of validity.assertions)
      if (disposition === "invalid") gap("assertion-invalid", id);
      else if (disposition === "gap") gap("assertion-gap", id);
      else if (disposition === "fail" && configuration === pairSlots[0])
        failed.push(id);
    if (
      record.kind === "graded" &&
      !(await runnerDecisions(read, record, lane, card))
    )
      gap("companion-unproven");
    if (
      card.observation !== null &&
      !(await acceptedReview(read, record, lane, bytes, card))
    )
      gap("review-missing");
  }
  for (const scored of cards.values())
    try {
      requireSameGradingMethod(scored);
      requireSameEffortByProvider(scored);
    } catch {
      gaps.push({ code: "cards-incomparable" });
    }
  return { gaps, failed };
}

const listedFile = ({ inventory }: TerminalRecord, path: string) =>
  inventory.files.find((file) => file.path === path);

/** Whether the record itself lists an accepted review of an observed card. */
async function acceptedReview(
  read: EvidenceReader,
  finished: TerminalRecord,
  lane: Lane,
  cardBytes: Buffer,
  card: Scorecard,
): Promise<boolean> {
  const stem = lane.scorecard!.path.slice(0, -scorecardSuffix.length);
  const [review, prompt, stdout] = await Promise.all(
    [".review.json", ".prompt.txt", ".stdout"].map((suffix) =>
      read(listedFile(finished, stem + suffix)),
    ),
  );
  if (!review || !prompt || !stdout) return false;
  try {
    return (
      validateSemanticReview(review, cardBytes, prompt, stdout, card)
        .decision === "accepted"
    );
  } catch {
    return false;
  }
}

/**
 * Whether the runner's own checks decided every action that the pinned bank
 * leaves to it, and the card kept those verdicts.
 */
async function runnerDecisions(
  read: EvidenceReader,
  finished: TerminalRecord,
  lane: Lane,
  card: Scorecard,
): Promise<boolean> {
  const { scenario } = lane;
  const delivery = decodeJson(await read(lane.delivery));
  const summary = decodeJson(await read(lane.observation));
  const checks = await read(
    listedFile(finished, `${scenario}/${lane.lane}.workspace.checks.json`),
  );
  const bank = await read(
    listedFile(finished, `packets/${scenario}/_eval/bank.md`),
  );
  if (!record(delivery) || !record(summary) || !checks || !bank) return false;
  const { observation } = summary;
  if (
    delivery.workspaceDigest !== lane.observation!.digest ||
    delivery.bankDigest !== digest(bank) ||
    !record(observation) ||
    observation.kind !== "graded" ||
    observation.run !== lane.run ||
    observation.attempt !== lane.attempt ||
    observation.lane !== lane.lane ||
    observation.bankDigest !== delivery.bankDigest ||
    !record(observation.files) ||
    observation.files["checks.json"] !== digest(checks)
  )
    return false;
  let actions: ReturnType<typeof companionActions>;
  try {
    actions = companionActions(bank, scenario, finished.metadata.skill.name);
  } catch {
    // The message quotes the bank, so it stays here.
    return false;
  }
  const decided = new Map<unknown, boolean>();
  const results = decodeJson(checks);
  for (const check of Array.isArray(results) ? results : [])
    if (record(check) && check.decides === true)
      decided.set(
        check.assertion_id,
        check.passed === true && (decided.get(check.assertion_id) ?? true),
      );
  return (
    actions !== null &&
    [...actions].every((id) => decided.has(id)) &&
    [...decided].every(
      ([id, passed]) =>
        card.assertions.find((item) => item.id === id)?.passed === passed,
    )
  );
}

/**
 * Shows what was retained of an expired run under the paths its record lists,
 * so that the checks for a live run can judge it. A listed file that was not
 * retained is an error and never an absence, because the live checks accept
 * the absence of some files.
 */
function archivedRoot(
  { inventory }: TerminalRecord,
  read: EvidenceReader,
): Root {
  const view = (base: string): Root => {
    const at = (name: string) => posix.join(base, name.replaceAll("\\", "/"));
    const find = (path: string) => {
      const file = inventory.files.find((entry) => entry.path === path);
      const start = path === "." ? "" : `${path}/`;
      const inside = inventory.files.flatMap((entry) =>
        entry.path.startsWith(start) ? [entry.path.slice(start.length)] : [],
      );
      if (!file && !inside.length) throw ErrNotExist;
      return { file, inside };
    };
    const info = async (name: string): Promise<RootedInfo> => {
      const { file } = find(at(name));
      return {
        isFile: () => file !== undefined,
        isDirectory: () => file === undefined,
        isSymbolicLink: () => false,
        isIrregular: () => false,
      };
    };
    const unsupported = async () => {
      throw new Error("not available for a retained file");
    };
    return {
      lstat: info,
      stat: info,
      async readDir(name, options) {
        const folders = new Map<string, boolean>();
        for (const path of find(at(name)).inside) {
          const [entry, ...rest] = path.split("/");
          folders.set(entry!, rest.length > 0);
        }
        return [...folders]
          .map(([entry, isDirectory]) => ({ name: entry, isDirectory }))
          .slice(0, options?.limit);
      },
      async open(name) {
        const bytes = await read(find(at(name)).file);
        if (!bytes) throw new Error("listed file was not retained");
        let position = 0;
        return {
          name,
          fd: -1,
          stat: unsupported,
          async read(buffer, offset, length) {
            const bytesRead = bytes.copy(
              buffer,
              offset,
              position,
              position + length,
            );
            position += bytesRead;
            return { bytesRead };
          },
          async close() {},
        };
      },
      readlink: unsupported,
      openRoot: async (name) => view(at(name)),
      async close() {},
    };
  };
  return view(".");
}

/**
 * Names the assertions on a card that some claim calls into question without
 * anyone being able to check it. A claim that cannot be parsed could be about
 * any of them.
 */
function doubtedAssertions(
  card: Scorecard,
  { feedback }: CardValidity,
): Set<string> {
  const ids = card.assertions.map(({ id }) => id);
  // Asked about a card without any proof, the claim parser answers with the
  // reason given for the assertion that the claim names.
  const named = (id: string) => `claim about ${id}`;
  const claims = assessValidity(
    card,
    new Map(ids.map((id) => [id, { gap: named(id) }])),
  ).feedback;
  return new Set(
    feedback.flatMap(({ status }, index) => {
      if (status !== "uncheckable") return [];
      const { reason } = claims[index]!;
      const about = ids.filter((id) => reason === named(id));
      return about.length || reason === "Unknown assertion ID" ? about : ids;
    }),
  );
}

/**
 * Narrows what the live checks found in an expired run. A grade also needs its
 * own pinned observation of the delivered message. The runner binds no message
 * to an assertion whose heading holds several conversations, so those rely on
 * the live checks, which confirm every one of them.
 */
async function archivedValidity(
  read: EvidenceReader,
  finished: TerminalRecord,
  lane: Lane,
  card: Scorecard,
  live: CardValidity,
  cases: readonly CheckResult[],
): Promise<CardValidity> {
  const { run, attempt, scenario, configuration } = lane;
  const directory = posix.dirname(lane.scorecard!.path);
  const delivery = decodeJson(
    await read(
      listedFile(
        finished,
        `${directory}/${lane.lane}.${attempt}.delivery.json`,
      ),
    ),
  );
  if (
    !record(delivery) ||
    !record(delivery.assertionsByCase) ||
    !Array.isArray(delivery.turns)
  )
    return assessValidity(card, "Incomplete expired proof");
  const turns = delivery.turns.filter(record);
  const byCase = Object.entries(delivery.assertionsByCase);
  const observed = (id: string, outcome: string) => {
    const caseId = byCase.find(
      ([, own]) => Array.isArray(own) && own.includes(id),
    )?.[0];
    // The live checks refuse every other assertion that no case lists.
    if (caseId === undefined) return true;
    const expected = {
      run,
      attempt,
      lane: lane.lane,
      scenario,
      configuration,
      caseId,
      assertionId: id,
      bankKind: finished.kind === "graded" ? "workspace" : "canonical",
      skill: finished.metadata.skill.name,
      inputDigest: packetOf(finished, lane)?.subjectInputDigest,
      scorecardDigest: lane.scorecard!.digest,
    };
    return cases.some(
      ({ case: item, outcome: seen }) =>
        item !== undefined &&
        seen === outcome &&
        Object.entries(expected).every(
          ([key, value]) => (item as unknown as RecordData)[key] === value,
        ) &&
        turns.some(
          (turn) =>
            turn.caseId === caseId &&
            turn.turn === item.turn &&
            turn.servedDigest === item.servedDigest,
        ),
    );
  };
  const doubted = doubtedAssertions(card, live);
  return {
    ...live,
    assertions: live.assertions.map(({ id, disposition }) => ({
      id,
      disposition:
        (disposition === "pass" || disposition === "fail") &&
        (doubted.has(id) || !observed(id, disposition))
          ? "gap"
          : disposition,
    })),
  };
}

/** Checks that both sides of a companion can be compared with each other. */
async function pairGaps(
  directory: string,
  current: Candidate,
  other: Candidate,
): Promise<SelectionGap[]> {
  if (!current.run.expired && !other.run.expired) {
    const pair = await pairWorkspace(
      join(directory, current.run.directory),
      join(directory, other.run.directory),
      creditedLane,
    );
    if (pair.status === "refused") return [{ code: pair.reason }];
    return [
      // The detail can quote private evidence, so it is left behind.
      ...pair.gaps.map(({ configuration, kind, assertion }) => ({
        code: kind,
        configuration,
        ...(assertion !== null && { assertion }),
      })),
      // The files could have changed since their record was classified.
      ...(pair.withSkill.terminalDigest !== current.run.digest ||
      pair.withoutSkill.terminalDigest !== other.run.digest
        ? [{ code: "pin-mismatch" as const }]
        : []),
    ];
  }
  const facts = ({ record }: Candidate) => {
    const lane = creditedLanes(record)[0]!;
    const { skill, fixtureDigest } = record.metadata;
    const identity = packetOf(record, lane)?.identity;
    return {
      attempts: [record.attempt, lane.attempt],
      values: [
        ["skill-mismatch", skill.asset],
        ["skill-mismatch", skill.digest],
        ["fixture-mismatch", fixtureDigest],
        ["base-commit-mismatch", lane.baseCommit],
        // Each command builds its packet alone and the control links no files,
        // so the shared files differ. Each side's target checks them.
        ...comparableIdentityFields
          .filter((role) => role !== "shared")
          .map(
            (role) =>
              [
                "packet-mismatch",
                typeof identity === "object" ? identity[role] : Unknown,
              ] as const,
          ),
      ] as [SelectionCode, string][],
    };
  };
  const [a, b] = [facts(current), facts(other)];
  return [
    ...(a.attempts.some((attempt, index) => attempt === b.attempts[index])
      ? [{ code: "same-attempt" as const }]
      : []),
    ...a.values.flatMap(([code, value], index) =>
      value === Unknown || value !== b.values[index]![1] ? [{ code }] : [],
    ),
  ];
}

/** The expired case rows whose retained observation proved a grade. */
function expiredCases(coverage: CriterionResult[], rows: readonly unknown[]) {
  const expired = new Set(
    rows.flatMap((row) =>
      record(row) && row.expired === true
        ? [JSON.stringify([row.criterion, row.ref])]
        : [],
    ),
  );
  return coverage.flatMap(({ criterion, evidence }) =>
    evidence.filter(
      ({ ref, disposition }) =>
        disposition === "verified" &&
        expired.has(JSON.stringify([criterion, ref])),
    ),
  );
}

interface CampaignEvidence {
  root: Root;
  /** The campaign root's host path, which the pair check opens itself. */
  directory: string;
  campaign: Campaign;
  /** Unset when no pinned inventory verified. */
  entries: RecordData[] | undefined;
  rows: readonly unknown[];
  /** Pinned expired case rows whose retained observation was verified. */
  cases: readonly CheckResult[];
}

/** Private. Every unit's selected evidence and what no unit can explain. */
interface CampaignSelection {
  /** The fixed skills with a finished cycle and every required companion. */
  verified: string[];
  units: UnitSelection[];
  /** Found runs that belong to no unit. */
  unassigned: Attempt[];
  gaps: { code: CampaignCode; directory: string }[];
}

/**
 * Compares every finished run with its unit's target and selects the latest
 * eligible one. A result is read only after it was selected, so a grade can
 * never decide which attempt counts.
 */
async function selectEvidence(
  source: CampaignEvidence,
): Promise<{ equivalence: UnitEvidence[]; selection: CampaignSelection }> {
  const { root, campaign, entries, rows } = source;
  const units = await targetUnits(root, entries, campaign.targetRevision);
  const { runs, problems: gaps, unproven } = await finishedRuns(root, units);
  const listed = new Set(campaign.runs);
  const owned = new Map<string, FinishedRun[]>();
  const cleared = new Map<string, Attempt[]>();
  const mismatched = new Set<string>();
  const unassigned: Attempt[] = [];
  for (const run of runs) {
    const names = run.misplaced ? [] : owners(run, units, rows);
    const { owner } = run.expired ?? {};
    if (owner !== undefined && !names.some(({ key }) => key === owner))
      mismatched.add(owner);
    for (const { key } of names)
      owned.set(key, [...(owned.get(key) ?? []), run]);
    if (names.length) continue;
    const { directory, digest: hash, terminal, unverified } = run;
    const attempt = {
      directory,
      ...(hash && { digest: hash }),
      record: terminal?.record ?? unverified,
      reasons: [],
      differences: [],
    };
    if (terminal && !run.misplaced) {
      unassigned.push({ ...attempt, state: "ignored" });
      continue;
    }
    const clearing = [...units.values()].find((unit) =>
      matchingSetAside(unit, run, units),
    );
    if (clearing) {
      const known = cleared.get(clearing.key) ?? [];
      known.push({ ...attempt, state: "set-aside" });
      cleared.set(clearing.key, known);
      continue;
    }
    gaps.push({
      code: run.misplaced
        ? "terminal-misplaced"
        : (run.failure ?? "record-unreadable"),
      directory,
    });
  }
  const refused = (code: EquivalenceGap["code"]): Equivalence => ({
    status: "gap",
    gaps: [{ code }],
    basis: null,
  });
  const mixed = modelsDiffer(units.values());
  const equivalence: UnitEvidence[] = [];
  const selected: UnitSelection[] = [];
  for (const unit of units.values()) {
    const { key, target } = unit;
    const records: RunEvidence[] = [];
    const attempts = [...(cleared.get(key) ?? [])];
    for (const run of owned.get(key) ?? []) {
      const { directory, terminal, unverified, failure } = run;
      const compared = !terminal
        ? refused(failure ?? "record-unreadable")
        : typeof target === "string"
          ? refused(target)
          : await compareRun(root, { ...run, terminal }, target);
      records.push({
        directory,
        ...(terminal && { terminal }),
        ...(unverified && { unverified }),
        equivalence: compared,
      });
      attempts.push(classify(run, unit, units, compared, listed));
    }
    const reasons: EquivalenceGap[] = [];
    if (typeof target === "string") reasons.push({ code: target });
    if (records.length === 0) reasons.push({ code: "terminal-missing" });
    equivalence.push({ ...unit.unit, gaps: reasons, records });
    if (target === "unit-malformed" && !unit.required)
      gaps.push({ code: target, directory: "." });
    const evidence = await selectUnit(source, unit, units, attempts, [
      ...(unproven.has(key) ? (["expired-unproven"] as const) : []),
      ...(mismatched.has(key) ? (["expired-mismatch"] as const) : []),
    ]);
    if (mixed && unit.required && typeof target !== "string")
      evidence.gaps.push({ code: "target-models-differ" });
    selected.push(evidence);
  }
  const open = new Set(
    selected.flatMap(({ skill, required, gaps: found }) =>
      required && found.length ? [skill] : [],
    ),
  );
  return {
    equivalence,
    selection: {
      verified: pinnedSkills.filter((skill) => !open.has(skill)),
      units: selected,
      unassigned,
      gaps,
    },
  };
}

/** Selects one unit's evidence and lists everything that keeps it from credit. */
async function selectUnit(
  { root, directory, rows, cases }: CampaignEvidence,
  { key, unit, entry, target, required }: AuditUnit,
  units: ReadonlyMap<string, AuditUnit>,
  attempts: Attempt[],
  unordered: readonly SelectionCode[],
): Promise<UnitSelection> {
  const gaps: SelectionGap[] = [];
  const add = (...codes: readonly SelectionCode[]) =>
    gaps.push(...codes.map((code) => ({ code })));
  if (typeof target === "string") add(target);
  else if (!creditableTarget(target)) add("target-uncreditable");
  if (
    unit.unit === "canonical" &&
    target !== "unit-malformed" &&
    target !== "unit-duplicate"
  )
    add(...companionGaps(unit.skill, entry?.companions, units, rows));

  // A record that is gone or cannot be ordered could be the latest one, so
  // nothing is selected beside it until the inventory sets it aside.
  const kept = new Set([
    ...attempts.map(({ digest: hash }) => hash),
    ...(entry?.expired ?? []).map(({ terminal }) => terminal.digest),
    ...(entry?.setAside ?? []).map(({ digest: hash }) => hash),
  ]);
  const blocking: SelectionCode[] = [
    ...unordered,
    ...(entry?.terminals?.every((hash) => kept.has(hash)) === false
      ? (["terminal-lost"] as const)
      : []),
    ...attempts.flatMap(({ state, reasons }) =>
      state === "damaged" ? reasons : [],
    ),
  ];
  const chosen: Candidate[] = [];
  const slots = unit.unit === "workspace" ? pairSlots : [undefined];
  for (const slot of slots) {
    const own = attempts.filter(
      ({ configuration }) =>
        slot === undefined ||
        configuration === slot ||
        !pairSlots.some((name) => name === configuration),
    );
    const asides = (entry?.setAside ?? []).filter(
      ({ configuration }) => configuration === slot,
    );
    if (!rerunsPresent(asides, own)) blocking.push("replacement-ineligible");
    const latest = selectLatest(own);
    if (typeof latest === "string") add(latest);
    else chosen.push(latest);
  }
  add(...blocking);
  const failed: string[] = [];
  if (blocking.length === 0) {
    for (const candidate of chosen) {
      candidate.state = "selected";
      gaps.push(
        ...candidate.reasons.map((code) => ({
          code,
          ...(code === "protocol-different" && {
            fields: candidate.differences,
          }),
        })),
      );
      if (
        candidate.run.expired?.owner !== key &&
        !entry?.terminals?.includes(candidate.run.digest)
      )
        add("terminal-unpinned");
      const judged = await judgeAttempt(root, candidate, cases);
      gaps.push(...judged.gaps);
      failed.push(...judged.failed);
    }
    const [current, other] = chosen;
    if (current && other)
      gaps.push(...(await pairGaps(directory, current, other)));
  }
  const listed = new Map(
    // The pair repeats what each side's own cards already showed.
    gaps.map((gap) => [
      JSON.stringify([gap.code, gap.configuration, gap.assertion, gap.fields]),
      gap,
    ]),
  );
  return {
    ...unit,
    required,
    gaps: [...listed.values()],
    failed,
    attempts,
  };
}

/** Checks the pinned statement of a skill's companions against the inventory. */
function companionGaps(
  skill: string,
  companions: readonly string[] | undefined,
  units: ReadonlyMap<string, AuditUnit>,
  rows: readonly unknown[],
): SelectionCode[] {
  const graded = [
    ...[...units.values()].flatMap(({ unit }) =>
      unit.unit === "workspace" && unit.skill === skill ? [unit.heading] : [],
    ),
    ...rows.flatMap((row) =>
      record(row) &&
      record(row.case) &&
      row.case.bankKind === "workspace" &&
      row.case.skill === skill
        ? [row.case.scenario]
        : [],
    ),
  ];
  return [
    ...(companions ? [] : (["companions-missing"] as const)),
    ...(graded.some((heading) => !companions?.some((name) => name === heading))
      ? (["companions-conflict"] as const)
      : []),
  ];
}

/** Names what the pinned entry reviewed and counts what it did not. */
function reviewedNames(names: readonly string[], reviewed: readonly string[]) {
  const shown = [...new Set(names)].filter(
    (name) => identifier(name) && reviewed.includes(name),
  );
  const withheld = names.filter((name) => !shown.includes(name)).length;
  return [...shown.sort(), ...(withheld ? [`${withheld} withheld`] : [])].join(
    ", ",
  );
}

/** Words a reason code with the fields that explain it. */
const worded = (code: SelectionCode, fields: readonly string[]) =>
  code === "protocol-different" ? `${code} (${fields.join(", ")})` : code;

const revisionColumns = [
  "targetRevision",
  "skillRevision",
  "engineRevision",
] as const;

const attemptColumns = [
  "skill",
  "unit",
  "heading",
  "configuration",
  ...attemptIdentity,
  "state",
  "environment",
  ...revisionColumns,
  "reasons",
] as const;

/** Shows each compared commit ID that the pinned entry reviewed. */
function comparedRevisions(
  basis: ComparisonBasis | undefined,
  reviewed: unknown,
): string[] {
  const { target, skill, engine } = basis?.revisions ?? {};
  return [target, skill?.commit, engine].map((revision) =>
    revision !== undefined &&
    /^[0-9a-f]{40}$/.test(revision) &&
    Array.isArray(reviewed) &&
    reviewed.includes(revision)
      ? revision
      : "withheld",
  );
}

/**
 * Words the selection for publication. Fixed skill names and reason codes are
 * public. Every other value needs a review in the pinned entry of its unit.
 */
function describeSelection(
  { units, unassigned, gaps }: CampaignSelection,
  entries: readonly RecordData[],
) {
  const reviews = new Map<string, UnitEntry["publication"]>();
  for (const entry of entries)
    if (validUnit(entry))
      reviews.set(
        unitKey({
          unit: String(entry.unit),
          skill: String(entry.skill),
          heading: String(entry.heading ?? None),
        }),
        entry.publication,
      );
  const headingOf = (unit: TargetUnit) =>
    unit.unit === "canonical"
      ? "-"
      : reviews.get(unitKey(unit))?.heading === unit.heading &&
          identifier(unit.heading)
        ? unit.heading
        : "withheld";

  const partOf = (unit: TargetUnit) =>
    unit.unit === "canonical"
      ? "whole cycle"
      : `workspace heading ${headingOf(unit)}`;
  // A failure waits until its own unit has no gap, in its control either. A gap
  // of another unit or of the pinned lists says nothing about it.
  const failing = units.filter(
    ({ failed, gaps: found }) =>
      failed.length && found.every(({ code }) => outsideCodes.test(code)),
  );
  const failures = failing
    .map((unit) => {
      const { skill, failed } = unit;
      const reviewed = reviews.get(unitKey(unit))?.assertions ?? [];
      const where =
        unit.unit === "canonical" ? `the ${partOf(unit)}` : partOf(unit);
      return `failed with-skill assertions in ${where} for ${skill}: ${failed.length} (${reviewedNames(failed, reviewed)})`;
    })
    .sort();
  const failedSkills = new Set(failing.map(({ skill }) => skill)).size;

  const reruns = units.flatMap((unit) => {
    if (!unit.required || !unit.gaps.length) return [];
    const found = new Map<
      SelectionCode,
      { named: string[]; differing: Set<string> }
    >();
    for (const { code, assertion, fields = [] } of unit.gaps) {
      const entry = found.get(code) ?? { named: [], differing: new Set() };
      if (assertion !== undefined) entry.named.push(assertion);
      for (const field of fields) entry.differing.add(field);
      found.set(code, entry);
    }
    const reviewed = reviews.get(unitKey(unit))?.assertions ?? [];
    const reasons = (auditor: boolean) =>
      [...found]
        .filter(([code]) => auditorCodes.test(code) === auditor)
        .map(([code, { named, differing }]) =>
          named.length
            ? `${code} (${reviewedNames(named, reviewed)})`
            : worded(code, [...differing].sort()),
        )
        .sort()
        .join(", ");
    const what =
      partOf(unit) + (unit.unit === "canonical" ? "" : " with its control");
    return [
      ["unresolved", reasons(true)],
      ["rerun", reasons(false)],
    ].flatMap(([action, listed]) =>
      listed ? [`${action} ${what} for ${unit.skill}: ${listed}`] : [],
    );
  });

  const incomplete = new Map<CampaignCode, number>();
  for (const { code } of gaps)
    incomplete.set(code, (incomplete.get(code) ?? 0) + 1);

  const runs = new Set<string>();
  const hidden = new Set<string>();
  const row = (
    unit: TargetUnit | undefined,
    { directory, digest: hash, record: known, ...attempt }: Attempt,
  ) => {
    const run = JSON.stringify([directory, hash]);
    runs.add(run);
    const identity = known &&
      hash && {
        attempt: known.attempt,
        completedAt: known.completedAt,
        outcome: known.outcome,
        terminalDigest: hash,
        inventoryDigest: known.inventory.digest,
      };
    const reviewed =
      identity &&
      identifier(identity.attempt) &&
      unit &&
      reviews
        .get(unitKey(unit))
        ?.attempts?.some((item) => isDeepStrictEqual({ ...item }, identity));
    if (!reviewed) hidden.add(run);
    const revisions =
      attempt.state === "selected"
        ? comparedRevisions(
            attempt.basis,
            unit && reviews.get(unitKey(unit))?.revisions,
          )
        : revisionColumns.map(() => "-");
    const cells: Record<(typeof attemptColumns)[number], string> = {
      skill: unit?.skill ?? "withheld",
      unit: unit?.unit ?? "withheld",
      heading: unit ? headingOf(unit) : "withheld",
      configuration:
        attempt.configuration === undefined
          ? "-"
          : (pairSlots.find((slot) => slot === attempt.configuration) ??
            "withheld"),
      ...(reviewed
        ? identity
        : (Object.fromEntries(
            attemptIdentity.map((key) => [key, "withheld"]),
          ) as AttemptIdentity)),
      state: attempt.state,
      environment:
        attempt.state === "selected"
          ? (attempt.basis?.environment ?? "unproven")
          : "-",
      ...(Object.fromEntries(
        revisionColumns.map((column, index) => [column, revisions[index]!]),
      ) as Record<(typeof revisionColumns)[number], string>),
      reasons:
        attempt.reasons
          .map((code) => worded(code, attempt.differences))
          .join(", ") || "-",
    };
    return `| ${attemptColumns.map((column) => cells[column]).join(" | ")} |`;
  };
  // The rows sort by their published cells, so no private path can show.
  const rows = [
    ...units.flatMap((unit) =>
      unit.attempts.map((attempt) =>
        row(
          pinnedSkills.includes(unit.skill) && unitKinds.has(unit.unit)
            ? unit
            : undefined,
          attempt,
        ),
      ),
    ),
    ...unassigned.map((attempt) => row(undefined, attempt)),
  ].sort();
  return {
    lines: [
      ...reruns,
      ...[...incomplete]
        .map(([code, count]) => `campaign incomplete: ${code} (${count})`)
        .sort(),
    ],
    failures,
    failedSkills,
    attempts: rows.length
      ? [
          "",
          "### Finished attempts",
          "",
          `${runs.size} finished attempt${runs.size === 1 ? "" : "s"}, ${hidden.size} withheld`,
          "",
          `| ${attemptColumns.join(" | ")} |`,
          `| ${attemptColumns.map(() => "---").join(" | ")} |`,
          ...rows,
        ]
      : [],
  };
}

/**
 * Returns null for an ordinary run. Without an independent inventory pin,
 * campaign criteria stay missing. Coverage retains private check details.
 * Criteria summarizes the fixed inventory using only publishable verdicts.
 * Equivalence holds the private comparison of each finished run, and selection
 * the private evidence that decides which skills count.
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
  selection: CampaignSelection;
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

    const {
      coverage,
      criteria: submitted,
      markdown,
      gaps,
    } = await coverageFor(
      root,
      campaign,
      inventory,
      listed,
      live,
      order,
      conflictingChangeCriteria(allRows ?? []),
    );
    const { equivalence, selection } = await selectEvidence({
      root,
      directory,
      campaign,
      entries: split?.entries,
      rows: allRows ?? [],
      cases: expiredCases(coverage, allRows ?? []),
    });
    // Only the selected evidence can settle this one. A submitted row can still
    // contradict it. If nobody reviewed that row, only the credit is withheld.
    const contradicted = coverage.some(
      (row) =>
        row.criterion === cycleEvidence && row.disposition === "contradicted",
    );
    const cycles: Disposition =
      !contradicted &&
      selection.verified.length === pinnedSkills.length &&
      selection.gaps.length === 0
        ? "verified"
        : "missing";
    const criteria = submitted.map((row) =>
      row.criterion === cycleEvidence && row.disposition !== "contradicted"
        ? { ...row, disposition: cycles }
        : row,
    );
    const missing = [
      "missing #155 separate change attribution",
      ...pinnedSkills
        .filter((skill) => !selection.verified.includes(skill))
        .map((skill) => `missing #193 cycle evidence for ${skill}`),
    ];
    const described = describeSelection(selection, split?.entries ?? []);
    const verified = criteria.filter(
      (row) => row.disposition === "verified",
    ).length;
    const { failedSkills } = described;
    const text = [
      // The failures share this line, so nobody can quote the count without them.
      `${selection.verified.length}/${pinnedSkills.length} skills verified${
        failedSkills
          ? `, ${failedSkills} skill${failedSkills === 1 ? "" : "s"} with failed assertions`
          : ""
      }`,
      `${unavailable} unavailable scorecard${unavailable === 1 ? "" : "s"}`,
      `${controls.length} retained control${controls.length === 1 ? "" : "s"}, ${passed} passed, ${failed} failed, ${invalid} invalid assertions`,
      ...described.failures,
      ...missing,
      ...described.lines,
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
      ...described.attempts,
      "",
    ].join("\n");
    return {
      code:
        missing.length ||
        selection.gaps.length ||
        unavailable ||
        gaps ||
        verified !== criteria.length
          ? 1
          : 0,
      text,
      coverage,
      assertionEvidence,
      criteria,
      equivalence,
      selection,
    };
  } finally {
    await root.close();
  }
}
