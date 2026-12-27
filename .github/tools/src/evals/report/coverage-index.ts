/** Retained control discovery and private campaign gap reporting. */
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { rejectDuplicateProperties } from "../encoding/json-read.ts";
import { terminalLiteral } from "../encoding/text.ts";
import { digest } from "../evidence/validate.ts";
import { message } from "../platform/error-message.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { MaxNormalizedScorecardBytes } from "../results/kind.ts";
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
  case?: RecordData;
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
  limit = MaxEvidenceBytes,
): Promise<unknown> {
  try {
    const raw = await readInputBounded(root, path, limit);
    if (expectedDigest && digest(raw) !== expectedDigest) return;
    if (rejectDuplicateProperties(raw) !== null) return;
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    // A private reference can outlive the file. Keep its gap without exposing diagnostics.
    return;
  }
}

interface Obligation extends RecordData {
  criterion: string;
  ref: string;
  sourceRevision: string;
  check: string;
  outcome: string;
  classification: string;
  case?: RecordData;
}

function obligation(value: unknown): value is Obligation {
  return (
    record(value) &&
    reference(value.criterion) &&
    reference(value.ref) &&
    reference(value.sourceRevision) &&
    reference(value.check) &&
    reference(value.outcome) &&
    reference(value.classification) &&
    (value.case === undefined || record(value.case))
  );
}

function sha256(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function positiveInteger(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

// Equality cannot distinguish two incomplete records missing the same field.
function completeCase(value: RecordData): boolean {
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
    reference(value.prerequisite)
  );
}

function observedCheck({
  observation,
  kind,
  check,
}: Obligation): string | undefined {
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

async function observedGrade(
  root: Root,
  campaign: Campaign,
  actual: Obligation,
  identity: RecordData,
  expired: boolean,
): Promise<string | undefined> {
  if (
    !completeCase(identity) ||
    !record(actual.receipt) ||
    actual.receipt.status !== "confirmed" ||
    actual.receipt.digest !== identity.servedDigest ||
    !record(actual.prerequisite) ||
    actual.prerequisite.id !== identity.prerequisite ||
    actual.prerequisite.met !== true ||
    !reference(identity.scorecard) ||
    !sha256(identity.scorecardDigest)
  )
    return;
  if (expired) {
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
  if (campaign.runs.filter((path) => path === identity.scorecard).length !== 1)
    return;
  const card = await retained(
    root,
    identity.scorecard,
    identity.scorecardDigest,
    MaxNormalizedScorecardBytes,
  );
  if (
    !record(card) ||
    card.asset !== `skills/${identity.skill}/SKILL.md` ||
    card.scenario !== identity.scenario ||
    card.configuration !== identity.configuration ||
    card.provider !== identity.lane ||
    !Array.isArray(card.assertions)
  )
    return;
  const grades = card.assertions.filter(
    (item) => item?.id === identity.assertionId,
  );
  const grade = grades[0];
  if (
    grades.length !== 1 ||
    !isControlAssertion(grade) ||
    grade.invalid !== undefined
  )
    return;
  return grade.passed ? "pass" : "fail";
}

async function checkEvidence(
  root: Root,
  campaign: Campaign,
  expected: Obligation,
): Promise<CheckResult> {
  const { criterion, ref, sourceRevision, check } = expected;
  const missing: CheckResult = {
    ref,
    sourceRevision,
    check,
    disposition: "missing",
  };
  if (!/^[0-9a-f]{40}$/.test(sourceRevision)) return missing;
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
      !obligation(actual) ||
      actual.ref !== ref ||
      actual.criterion !== criterion ||
      actual.sourceRevision !== sourceRevision ||
      actual.check !== check ||
      actual.kind !== expected.kind ||
      !isDeepStrictEqual(actual.case, expected.case)
    )
      continue;
    const outcome = expected.case
      ? await observedGrade(root, campaign, actual, expected.case, expired)
      : observedCheck(actual);
    if (outcome === undefined) continue;
    const classification = actual.classification;
    const observed = {
      ref,
      sourceRevision,
      check,
      outcome,
      classification,
      ...(expected.case && {
        case: expected.case,
        receipt: "confirmed" as const,
        prerequisiteMet: true as const,
      }),
    };
    // A failed assertion can be exactly the result the check must establish.
    if (
      actual.outcome !== outcome ||
      outcome !== expected.outcome ||
      classification !== expected.classification
    )
      return { ...observed, disposition: "contradicted" };
    if (
      links.length === 1 &&
      campaign.criteria.filter((id) => id === criterion).length === 1
    )
      return { ...observed, disposition: "verified" };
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

// The evidence reference and scorecard location are not part of a case's
// identity. Copying a record to another path must not create a second check.
function caseKey(identity: RecordData): string {
  return JSON.stringify([
    identity.bankKind,
    identity.bankPath,
    identity.bankVersion,
    identity.inputDigest,
    identity.skill,
    identity.scenario,
    identity.caseId,
    identity.turn,
    identity.assertionId,
    identity.configuration,
    identity.lane,
    identity.run,
    identity.attempt,
  ]);
}

// A retained assertion can support several criteria, but it cannot come
// from two different attempts, banks or source revisions.
function gradeKey(identity: RecordData): string {
  return JSON.stringify([identity.scorecard, identity.assertionId]);
}

// The frozen inventory is separate from the submitted references. Never let
// omitted evidence remove a required check from the denominator.
async function coverageFor(
  root: Root,
  campaign: Campaign,
): Promise<CriterionResult[]> {
  const expected = await retained(root, "inventory.json");
  const groups = new Map<string, unknown[]>();
  const sources = new Map<string, string | null>();
  for (const row of Array.isArray(expected) ? expected : []) {
    if (!record(row) || !reference(row.criterion)) continue;
    const checks = groups.get(row.criterion) ?? [];
    checks.push(row);
    groups.set(row.criterion, checks);
    if (obligation(row) && row.case) {
      const grade = gradeKey(row.case);
      const source = JSON.stringify([
        row.sourceRevision,
        caseKey(row.case),
        row.case.scorecardDigest,
      ]);
      sources.set(
        grade,
        sources.has(grade) && sources.get(grade) !== source ? null : source,
      );
    }
  }
  for (const id of campaign.criteria) if (!groups.has(id)) groups.set(id, []);
  const results: CriterionResult[] = [];
  for (const [criterion, rows] of groups) {
    const refs = new Map<string, CheckResult>();
    const joins = new Map<string, CheckResult>();
    const evidence: CheckResult[] = [];
    for (const row of rows) {
      if (!obligation(row)) continue;
      const result = await checkEvidence(root, campaign, row);
      const key = JSON.stringify([
        row.kind,
        row.check,
        row.case && caseKey(row.case),
      ]);
      if (
        row.case &&
        sources.get(gradeKey(row.case)) === null &&
        result.disposition === "verified"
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

/** Returns null for an ordinary run. Only text and code cross the CLI boundary. */
export async function auditCampaign(
  directory: string,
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
    const coverage = await coverageFor(root, campaign);
    return { code: missing.length || unavailable ? 1 : 0, text, coverage };
  } finally {
    await root.close();
  }
}
