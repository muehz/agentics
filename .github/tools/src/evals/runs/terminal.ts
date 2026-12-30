/**
 * The runner-owned terminal record of one finished evaluation attempt: what
 * ran, how it ended, when, and the exact files it left behind. It also pairs
 * the records of a workspace companion's with-skill and without-skill runs.
 *
 * It is written once, after every other retained file. A missing record means
 * the attempt never finished. The record says nothing about whether the skill
 * passed or whether delivery was confirmed.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { companionActions } from "../bank/obligations.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { indentJson } from "../encoding/json-indent.ts";
import { rejectDuplicateProperties } from "../encoding/json-read.ts";
import { marshal } from "../encoding/json-write.ts";
import { compareBytes, quoteDiagnostic } from "../encoding/text.ts";
import { digest } from "../evidence/validate.ts";
import { load, resolve } from "../gittree/tree.ts";
import type { ConfigurationIdentity } from "../packet/identity.ts";
import { message } from "../platform/error-message.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { enginePackages, parsePin } from "../platform/koffi-pin.ts";
import { vendorReport } from "../provider/resolved-model.ts";
import { AssetKind } from "../results/kind.ts";
import { parseStoredScorecardForAsset } from "../results/scorecard-parse.ts";
import { rubricUnits } from "../results/scorecard.ts";
import {
  publishNoReplaceWithReceipt,
  type NoReplacePublicationDeps,
} from "../storage/publication.ts";
import { openRoot, type Root } from "../storage/root.ts";
import type { WorkspaceCheckResult } from "../workspace/types.ts";
import { withStoredRoot } from "./artifacts.ts";
import { assessRetainedValidity } from "./assessment.ts";
import { MaxEvidenceBytes, readInputBounded } from "./reader.ts";

/** Names the terminal record at an attempt's output root. */
export const TerminalFile = "terminal.json";

/** The retained terminal record version. */
const TerminalProtocol = 1;

/** A value that applies but could not be obtained. It never matches a value. */
export const Unknown = "unknown";

/** A value that does not apply to this attempt. */
export const None = "none";

const outcomes = ["complete", "incomplete", "interrupted"] as const;
type TerminalOutcome = (typeof outcomes)[number];

/** Graded and smoke records each cover one workspace command. */
const kinds = ["cycle", "graded", "smoke"] as const;
type TerminalKind = (typeof kinds)[number];

const observationKinds = ["graded", "smoke", "offline-hooks"] as const;

/**
 * Every reason a record or a pair can be refused, with text that is safe to
 * publish. Neither the reason nor its text may hold a path or a retained value.
 */
export const TerminalReasons = {
  "record-unreadable": "The terminal record cannot be read",
  "record-too-large": "The terminal record is larger than a reader accepts",
  "record-malformed": "The terminal record is not one valid JSON object",
  "record-schema": "The terminal record has an unexpected shape or version",
  "record-not-canonical": "The terminal record is not in canonical form",
  "record-digest-mismatch": "The terminal record differs from its own digest",
  "pin-mismatch": "The terminal record differs from its pinned digest",
  "kind-mismatch": "The record's kind disagrees with its lanes or metadata",
  "lane-identity": "A lane's identity disagrees with its evidence",
  "lane-unbound": "A lane binds a file the inventory does not list",
  "inventory-digest-mismatch": "The file list differs from its digest",
  "inventory-order": "The file list is not sorted and unique",
  "inventory-added": "A file was added after completion",
  "inventory-changed": "A file changed after completion",
  "inventory-removed": "A file was removed after completion",
  "inventory-link": "The retained files include a link",
  "inventory-irregular": "The retained files include an unsupported entry",
  "inventory-unstable": "A file changed while it was read",
  "inventory-unreadable": "The retained files cannot be read",
  "evidence-malformed": "A retained evidence file is not valid",
  "delivery-ambiguous": "A lane retained more than one delivery",
  "attempt-mismatch": "A lane's evidence names another attempt",
  "lane-mismatch": "A lane's evidence differs from its record",
  "grade-delivery-mismatch": "The grade is bound to another delivery",
  "grade-card-mismatch": "The grade is bound to another scorecard",
  "observation-mismatch": "The observation belongs to other work",
  "with-skill-missing": "The with-skill run has no terminal record",
  "control-missing": "The without-skill run has no terminal record",
  "lane-missing": "A run does not include the selected lane",
  "not-workspace": "A record does not come from a workspace run",
  "smoke-evidence": "A smoke run grades no action",
  "offline-evidence": "Offline hook evidence grades no action",
  "attempt-interrupted": "A lane attempt was interrupted",
  "attempt-incomplete": "A lane attempt did not finish",
  "evidence-missing": "A finished lane retained incomplete evidence",
  "companion-unproven": "The retained bank does not show a graded companion",
  "action-missing": "The runner decided too few of the bank's actions",
  "same-configuration": "Both runs used the same configuration",
  "swapped-configuration": "The runs do not use the expected configurations",
  "same-attempt": "Both sides name the same attempt",
  "skill-mismatch": "The runs evaluated different skill content",
  "scenario-mismatch": "The runs used different scenarios",
  "bank-mismatch": "The runs used different banks",
  "fixture-mismatch": "The runs used different fixtures",
  "base-commit-mismatch": "The runs started from different commits",
} as const;
export type TerminalReason = keyof typeof TerminalReasons;

/**
 * A record that fails verification. The message can name retained files, so
 * publish `publicMessage` or `code` instead.
 */
export class TerminalError extends Error {
  readonly code: TerminalReason;
  /** The decoded record, when its own digest is valid. */
  readonly record: TerminalRecord | undefined;

  constructor(
    code: TerminalReason,
    message: string,
    options: { record?: TerminalRecord | undefined; cause?: unknown } = {},
  ) {
    super(message, "cause" in options ? { cause: options.cause } : undefined);
    this.name = "TerminalError";
    this.code = code;
    this.record = options.record;
  }

  get publicMessage(): string {
    return TerminalReasons[this.code];
  }
}

/**
 * Runs one verification step. An unclassified failure gets `code`, and a
 * record that already proved its own digest travels with every failure.
 */
async function classify<T>(
  code: TerminalReason,
  record: TerminalRecord | undefined,
  step: () => T | Promise<T>,
): Promise<T> {
  try {
    return await step();
  } catch (cause) {
    const known = cause instanceof TerminalError;
    if (known && (cause.record || !record)) throw cause;
    throw new TerminalError(known ? cause.code : code, message(cause), {
      record,
      cause,
    });
  }
}

/** One retained file, by slash path relative to the output root. */
interface TerminalFileEntry {
  path: string;
  digest: string;
}

/**
 * One lane's retained evidence. A missing identity is never filled in from
 * files, though the runner can still name the attempt it made.
 */
interface TerminalLane {
  scenario: string;
  configuration: string;
  lane: string;
  identity: "retained" | "missing";
  run: string | null;
  attempt: string | null;
  delivery: (TerminalFileEntry & { kind: string }) | null;
  scorecard: TerminalFileEntry | null;
  grade: TerminalFileEntry | null;
  gradingMethod: string;
  /** The distinct session settings recorded when the lane's sessions opened. */
  sessions:
    { access: string; reader: boolean; dispatch: boolean }[] | typeof Unknown;
  /** How this lane of a workspace run ended. The record's covers a cycle. */
  outcome: TerminalOutcome | typeof None;
  observation:
    (TerminalFileEntry & { kind: (typeof observationKinds)[number] }) | null;
  /** The commit a workspace lane's subject started from. */
  baseCommit: string;
}

/** The models the vendor's own output named for one stage of a lane. */
interface StageModels {
  resolvedModels: string[] | typeof Unknown;
  /** Counts retained results that named no model, which the list cannot show. */
  unreportedResults: number;
}

interface TerminalStage extends StageModels {
  provider: string;
  requestedModel: string;
  requestedEffort: string;
}

/** Everything a later comparison needs besides the retained files. */
export interface TerminalMetadata {
  skill: {
    name: string;
    asset: string;
    digest: string;
    source: {
      kind: string;
      ref: string;
      commit: string;
      dirty: boolean | typeof Unknown;
    };
  };
  control: { configuration: string; digest: string } | typeof None;
  scenarios: string[];
  scenarioSubset: boolean | typeof None;
  controlsSkipped: boolean | typeof None;
  providers: { lane: string; subject: TerminalStage; grader: TerminalStage }[];
  packets: {
    configuration: string;
    scenario: string;
    identity: ConfigurationIdentity | typeof Unknown;
    subjectInputDigest: string;
    promptDigest: string;
  }[];
  subScenarioChunkSize: number | typeof None;
  /** Identifies the container image a workspace subject ran in. */
  imageDigest: string;
  /** The `agx` binary mounted into that container. */
  agxDigest: string;
  /** Every file, commit and setting of a workspace fixture. */
  fixtureDigest: string;
  platform: string;
  architecture: string;
  nodeVersion: string;
  cliVersions: { provider: string; versions: string[] | typeof Unknown }[];
  engine: EngineIdentity;
}

export interface TerminalRecord {
  protocol: typeof TerminalProtocol;
  kind: TerminalKind;
  /** Unique to this attempt, and distinct from every lane's delivery attempt. */
  attempt: string;
  outcome: TerminalOutcome;
  /** UTC with milliseconds. */
  completedAt: string;
  metadata: TerminalMetadata;
  lanes: TerminalLane[];
  /** Every retained file except this record, sorted by path bytes. */
  inventory: { digest: string; files: TerminalFileEntry[] };
  /** SHA-256 of the canonical record without this field. */
  recordDigest: string;
}

/** Names one lane whose evidence the record must bind or list as missing. */
export interface TerminalLaneRequest {
  scenario: string;
  configuration: string;
  lane: string;
  /** The provider that grades the lane. */
  grader: string;
  /** The lane's result directory as a slash path relative to the output root. */
  directory: string;
  /** The IDs the runner gave the lane, which any retained delivery must name. */
  identity?: { run: string; attempt: string };
  /** How the lane ended. Only a workspace lane has an outcome of its own. */
  outcome?: TerminalOutcome;
}

/** What the retained files say, handed to the caller composing metadata. */
export interface TerminalEvidence {
  files: readonly TerminalFileEntry[];
  /** Keyed by lane name, across every scenario and configuration. */
  stages: Record<string, { subject: StageModels; grader: StageModels }>;
  /** Vendor-reported CLI versions, keyed by provider. */
  cliVersions: Record<string, string[]>;
}

export interface TerminalInput {
  kind: TerminalKind;
  attempt: string;
  lanes: readonly TerminalLaneRequest[];
  metadata(
    evidence: TerminalEvidence,
  ): TerminalMetadata | Promise<TerminalMetadata>;
  /** Asked last, so an abort during finalization still counts. */
  outcome(): TerminalOutcome;
  now?: (() => Date) | undefined;
  publication?: Partial<NoReplacePublicationDeps> | undefined;
}

/** A verified record and the SHA-256 of its exact bytes, which can pin it. */
export interface StoredTerminal {
  record: TerminalRecord;
  digest: string;
}

/** Receipts a reviewer may add after completion. */
const laterReceipt = /\.(?:review|adjudication)\.json$/;

const native = (rel: string) =>
  process.platform === "win32" ? rel.replaceAll("/", "\\") : rel;

function readable(path: string): boolean {
  return !/[\ud800-\udfff]/u.test(path) && !path.includes("\\");
}

/**
 * Hashes every regular file under `root` except the terminal record, in path
 * byte order. `keep` selects files whose bytes the caller also needs, which are
 * then the hashed bytes. A link or junction could change what the listed path
 * means without changing the listing, so either refuses the whole tree.
 */
async function inventory(
  root: Root,
  keep?: (path: string, bytes: Buffer | null) => void,
  kept: (path: string) => boolean = () => false,
): Promise<TerminalFileEntry[]> {
  const files: TerminalFileEntry[] = [];
  let directories = ["."];
  while (directories.length > 0) {
    const listed = await bounded(directories, async (directory) => {
      const entries = await root.readDir(directory);
      return entries.map(({ name }) =>
        directory === "." ? name : `${directory}/${name}`,
      );
    });
    const below = await bounded(listed.flat(), async (path) => {
      if (path === TerminalFile) return [];
      const refuse = (reason: string, code: TerminalReason) =>
        new TerminalError(
          code,
          `terminal inventory: ${quoteDiagnostic(path)} ${reason}`,
        );
      if (!readable(path))
        throw refuse(
          "has a name the record cannot hold",
          "inventory-irregular",
        );
      const info = await root.lstat(native(path));
      if (info.isSymbolicLink() || info.isIrregular())
        throw refuse("is a link", "inventory-link");
      if (info.isDirectory()) return [path];
      if (!info.isFile())
        throw refuse("is not a regular file", "inventory-irregular");
      const wanted = kept(path);
      const { sha256, bytes, steady } = await hashFile(root, path, wanted);
      if (!steady)
        throw refuse("changed while it was read", "inventory-unstable");
      if (wanted) keep?.(path, bytes);
      files.push({ path, digest: sha256 });
      return [];
    });
    directories = below.flat();
  }
  return files.sort((a, b) => compareBytes(a.path, b.path));
}

/**
 * Runs `use` over `items` a few at a time and keeps their order. Every started
 * call settles before the first failure in item order is thrown, so no read
 * outlives the root it uses.
 */
async function bounded<T, R>(
  items: readonly T[],
  use: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: PromiseSettledResult<R>[] = [];
  for (let start = 0; start < items.length; start += concurrentReads)
    results.push(
      ...(await Promise.allSettled(
        items.slice(start, start + concurrentReads).map(use),
      )),
    );
  return results.map((result) => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
}

const concurrentReads = 16;

async function hashFile(root: Root, path: string, wanted: boolean) {
  const file = await root.open(native(path));
  try {
    const before = await file.stat();
    const hash = createHash("sha256");
    const chunks: Buffer[] = [];
    let size = 0;
    for (;;) {
      const buffer = Buffer.allocUnsafe(64 * 1024);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);
      size += bytesRead;
      if (wanted && size <= MaxEvidenceBytes) chunks.push(chunk);
    }
    const after = await file.stat();
    return {
      sha256: hash.digest("hex"),
      bytes: wanted && size <= MaxEvidenceBytes ? Buffer.concat(chunks) : null,
      steady: size === after.size && before.mtimeMs === after.mtimeMs,
    };
  } finally {
    await file.close();
  }
}

/** Returns the SHA-256 that binds a sorted file list. */
function inventoryDigest(files: readonly TerminalFileEntry[]): string {
  return digest(Buffer.from(marshal(files)));
}

function encode(record: unknown): Buffer {
  return Buffer.from(`${indentJson(marshal(record))}\n`);
}

function recordDigest(record: TerminalRecord): string {
  const { recordDigest: _own, ...body } = record;
  return digest(Buffer.from(marshal(body)));
}

const escaped = (text: string) => text.replace(/[^A-Za-z0-9_]/g, "\\$&");
const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";

/** The names one lane's runner gives its retained files. */
function laneFiles(lane: string) {
  const name = escaped(lane);
  return {
    subject: new RegExp(
      `^${name}(?:\\.case-\\d{3,})?(?:\\.turn-\\d{3,})?\\.stdout$`,
    ),
    grader: new RegExp(
      `^${name}\\.grader(?:\\.retry(?:-\\d+)?)?\\.stdout\\.txt$`,
    ),
    delivery: new RegExp(`^${name}\\.(attempt-${uuid})\\.delivery\\.json$`),
    scorecard: `${lane}.scorecard.json`,
    grade: (attempt: string) => `${lane}.${attempt}.delivery-grade.json`,
    observation: `${lane}.workspace.json`,
    /** The other files one observation is made of, by their key in it. */
    observed: (key: string) => `${lane}.workspace.${key}`,
  };
}

/** The evidence whose contents a lane binding reads, besides its digest. */
const boundFile =
  /\.(?:delivery|delivery-grade|scorecard|workspace|workspace\.checks)\.json$/;

/** The bank a workspace packet pinned, which decides whether a run is graded. */
const pinnedBank = (scenario: string) => `packets/${scenario}/_eval/bank.md`;

const evidenceError = (code: TerminalReason, path: string, reason: string) =>
  new TerminalError(code, `terminal evidence ${path}: ${reason}`);

function jsonObject(
  bytes: Buffer | null | undefined,
  path: string,
): Record<string, unknown> {
  const invalid = (reason: string) =>
    evidenceError("evidence-malformed", path, reason);
  if (!bytes) throw invalid("is too large");
  const duplicate = rejectDuplicateProperties(bytes);
  if (duplicate !== null) throw invalid(duplicate);
  let value: unknown;
  try {
    value = JSON.parse(decodeByteString(bytes));
  } catch (cause) {
    throw invalid(message(cause));
  }
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw invalid("is not an object");
  return value as Record<string, unknown>;
}

/**
 * Binds one lane from the bytes the inventory hashed. Contradictory evidence
 * is refused rather than recorded, so a spliced lane cannot become terminal.
 */
function bindLane(
  request: TerminalLaneRequest,
  digests: ReadonlyMap<string, string>,
  bytes: ReadonlyMap<string, Buffer | null>,
): TerminalLane {
  const { scenario, configuration, lane, directory, outcome } = request;
  const names = laneFiles(lane);
  const at = (name: string) => `${directory}/${name}`;
  const refer = (path: string): TerminalFileEntry | null => {
    const sha256 = digests.get(path);
    return sha256 === undefined ? null : { path, digest: sha256 };
  };
  const scorecard = refer(at(names.scorecard));
  let gradingMethod: string = Unknown;
  if (scorecard) {
    const card = jsonObject(bytes.get(scorecard.path), scorecard.path);
    const method = (card["grading"] as { method?: unknown } | undefined)
      ?.method;
    if (typeof method === "string" && method !== "") gradingMethod = method;
  }
  const deliveries = [...digests.keys()].flatMap((path) => {
    if (!path.startsWith(`${directory}/`)) return [];
    const match = names.delivery.exec(path.slice(directory.length + 1));
    return match ? [{ path, attempt: match[1]! }] : [];
  });
  const lost = { scenario, configuration, lane };
  const observed = refer(at(names.observation));
  const observe = (
    ids: { run: string; attempt: string } | undefined,
    delivery?: Record<string, unknown>,
  ): Pick<TerminalLane, "outcome" | "observation" | "baseCommit"> => {
    if (
      delivery?.["workspaceDigest"] !== undefined &&
      delivery["workspaceDigest"] !== observed?.digest
    )
      throw evidenceError(
        "observation-mismatch",
        at(names.observation),
        "is not the observation the delivery names",
      );
    const seen =
      observed &&
      bindObservation(
        { ...lost, ...ids },
        observed.path,
        bytes,
        delivery,
        (key) => digests.get(at(names.observed(key))),
      );
    return {
      outcome: outcome ?? None,
      observation: seen && { ...observed!, kind: seen.kind },
      baseCommit: outcome ? (seen?.baseCommit ?? Unknown) : None,
    };
  };
  if (deliveries.length === 0)
    return {
      ...lost,
      identity: "missing",
      run: request.identity?.run ?? null,
      attempt: request.identity?.attempt ?? null,
      delivery: null,
      scorecard,
      grade: null,
      gradingMethod,
      sessions: Unknown,
      ...observe(request.identity),
    };
  if (deliveries.length > 1)
    throw evidenceError(
      "delivery-ambiguous",
      directory,
      `more than one delivery for ${lane}`,
    );
  const [{ path, attempt }] = deliveries as [(typeof deliveries)[number]];
  const delivery = jsonObject(bytes.get(path), path);
  const run = delivery["run"];
  if (
    typeof run !== "string" ||
    run === "" ||
    delivery["attempt"] !== attempt ||
    delivery["lane"] !== lane ||
    delivery["scenario"] !== scenario ||
    delivery["configuration"] !== configuration ||
    typeof delivery["kind"] !== "string"
  )
    throw evidenceError("lane-mismatch", path, "names another lane");
  if (
    request.identity &&
    (request.identity.run !== run || request.identity.attempt !== attempt)
  )
    throw evidenceError(
      "attempt-mismatch",
      path,
      "names another attempt than the runner",
    );
  const grade = refer(at(names.grade(attempt)));
  if (grade) {
    const binding = jsonObject(bytes.get(grade.path), grade.path);
    if (
      binding["run"] !== run ||
      binding["attempt"] !== attempt ||
      binding["lane"] !== lane
    )
      throw evidenceError("lane-mismatch", grade.path, "names another lane");
    if (binding["deliveryDigest"] !== digests.get(path))
      throw evidenceError(
        "grade-delivery-mismatch",
        grade.path,
        "delivery digest mismatch",
      );
    if (binding["scorecardDigest"] !== scorecard?.digest)
      throw evidenceError(
        "grade-card-mismatch",
        grade.path,
        "scorecard digest mismatch",
      );
  }
  return {
    ...lost,
    identity: "retained",
    run,
    attempt,
    delivery: {
      path,
      digest: digests.get(path)!,
      kind: delivery["kind"],
    },
    scorecard,
    grade,
    gradingMethod,
    sessions: laneSessions(delivery["turns"]),
    ...observe({ run, attempt }, delivery),
  };
}

/** Reads one observation after checking that it describes exactly this lane. */
function bindObservation(
  owner: Record<string, string>,
  path: string,
  bytes: ReadonlyMap<string, Buffer | null>,
  delivery: Record<string, unknown> | undefined,
  digestOf: (key: string) => string | undefined,
) {
  const summary = jsonObject(bytes.get(path), path);
  const observation = (summary["observation"] ?? {}) as Record<string, unknown>;
  const kind = observationKinds.find((name) => name === observation["kind"]);
  const { files } = observation;
  if (
    kind === undefined ||
    Object.entries(owner).some(([key, value]) => observation[key] !== value) ||
    (delivery && observation["bankDigest"] !== delivery["bankDigest"]) ||
    typeof files !== "object" ||
    files === null ||
    Object.entries(files).some(([key, sha256]) => digestOf(key) !== sha256)
  )
    throw evidenceError("observation-mismatch", path, "describes other work");
  const base = summary["base_commit"];
  return {
    kind,
    baseCommit: typeof base === "string" && base !== "" ? base : Unknown,
  };
}

function laneSessions(turns: unknown): TerminalLane["sessions"] {
  const sessions = new Map<
    string,
    { access: string; reader: boolean; dispatch: boolean }
  >();
  for (const turn of Array.isArray(turns) ? turns : []) {
    const opening: unknown = (turn as { opening?: unknown } | null)?.opening;
    if (typeof opening !== "object" || opening === null) continue;
    const {
      access: mode,
      reader,
      dispatch,
    } = opening as Record<string, unknown>;
    const access = (mode as { kind?: unknown } | null | undefined)?.kind;
    if (
      typeof access !== "string" ||
      typeof reader !== "boolean" ||
      typeof dispatch !== "boolean"
    )
      return Unknown;
    const session = { access, reader, dispatch };
    sessions.set(marshal(session), session);
  }
  if (sessions.size === 0) return Unknown;
  return [...sessions]
    .sort(([a], [b]) => compareBytes(a, b))
    .map(([, session]) => session);
}

/** Collects what each lane's raw provider output says about its vendor. */
class VendorFacts {
  readonly #stages = new Map<
    string,
    Record<"subject" | "grader", { models: Set<string>; silent: number }>
  >();
  readonly #versions = new Map<string, Set<string>>();

  constructor(lanes: readonly TerminalLaneRequest[]) {
    for (const { lane } of lanes)
      this.#stages.set(lane, {
        subject: { models: new Set(), silent: 0 },
        grader: { models: new Set(), silent: 0 },
      });
  }

  add(
    lane: string,
    stage: "subject" | "grader",
    provider: string,
    bytes: Buffer | null,
  ): void {
    // A chunked lane leaves its own reserved stream empty.
    if (bytes?.length === 0) return;
    const facts = this.#stages.get(lane)![stage];
    const { models, versions } = bytes
      ? vendorReport(provider, bytes)
      : { models: [], versions: [] };
    if (models.length === 0) facts.silent++;
    for (const model of models) facts.models.add(model);
    if (versions.length === 0) return;
    let known = this.#versions.get(provider);
    if (!known) this.#versions.set(provider, (known = new Set()));
    for (const version of versions) known.add(version);
  }

  evidence(): Pick<TerminalEvidence, "stages" | "cliVersions"> {
    const models = (facts: {
      models: Set<string>;
      silent: number;
    }): StageModels => ({
      resolvedModels:
        facts.models.size === 0
          ? Unknown
          : [...facts.models].sort(compareBytes),
      unreportedResults: facts.silent,
    });
    return {
      stages: Object.fromEntries(
        [...this.#stages].map(([lane, { subject, grader }]) => [
          lane,
          { subject: models(subject), grader: models(grader) },
        ]),
      ),
      cliVersions: Object.fromEntries(
        [...this.#versions].map(([provider, versions]) => [
          provider,
          [...versions].sort(compareBytes),
        ]),
      ),
    };
  }
}

/** The lane and stage a retained path belongs to, or null for other files. */
function rawOutput(
  path: string,
  lanes: readonly TerminalLaneRequest[],
): { lane: string; stage: "subject" | "grader"; provider: string } | null {
  for (const { lane, grader, directory } of lanes) {
    if (!path.startsWith(`${directory}/`)) continue;
    const name = path
      .slice(directory.length + 1)
      .replace(/^chunks\/chunk-\d+\//, "");
    const names = laneFiles(lane);
    if (names.subject.test(name))
      return { lane, stage: "subject", provider: lane };
    if (names.grader.test(name))
      return { lane, stage: "grader", provider: grader };
  }
  return null;
}

/**
 * Finalizes an attempt: hashes what it retained, binds every lane, and
 * publishes the record atomically. Call it after the last retained write. It
 * never replaces a record, and a failure leaves none behind.
 */
export async function writeTerminal(
  outputDir: string,
  input: TerminalInput,
): Promise<StoredTerminal> {
  const { lanes } = input;
  const bytes = new Map<string, Buffer | null>();
  const facts = new VendorFacts(lanes);
  const files = await withStoredRoot(outputDir, (root) =>
    inventory(
      root,
      (path, data) => {
        const raw = rawOutput(path, lanes);
        // Provider streams are large, so only what they report is kept.
        if (raw) facts.add(raw.lane, raw.stage, raw.provider, data);
        else bytes.set(path, data);
      },
      (path) => boundFile.test(path) || rawOutput(path, lanes) !== null,
    ),
  );
  const digests = new Map(files.map((file) => [file.path, file.digest]));
  const bound = lanes.map((lane) => bindLane(lane, digests, bytes));
  const metadata = await input.metadata({ files, ...facts.evidence() });
  const record: TerminalRecord = {
    protocol: TerminalProtocol,
    kind: input.kind,
    attempt: input.attempt,
    outcome: input.outcome(),
    completedAt: (input.now?.() ?? new Date()).toISOString(),
    metadata,
    lanes: bound,
    inventory: { digest: inventoryDigest(files), files },
    recordDigest: "",
  };
  record.recordDigest = recordDigest(record);
  const encoded = encode(record);
  // The reader stops at this size, so a larger record could never be verified.
  if (encoded.length > MaxEvidenceBytes)
    throw new TerminalError(
      "record-too-large",
      `terminal record is larger than ${MaxEvidenceBytes} bytes`,
    );
  // What a reader would refuse must fail here, while the cause is known.
  const stored = decode(encoded);
  const path = join(outputDir, TerminalFile);
  const { cleanupError } = await publishNoReplaceWithReceipt(
    path,
    encoded,
    "terminal record",
    input.publication,
  );
  if (cleanupError) {
    // The leftover temporary file is an uninventoried addition, so the attempt
    // fails and its record must not stay. If this removal fails too, that same
    // file makes every reader refuse the record.
    try {
      await rm(nodeFsPath(path));
    } catch (cause) {
      throw new AggregateError(
        [cleanupError, cause],
        `${cleanupError.message}; the record could not be withdrawn`,
      );
    }
    throw cleanupError;
  }
  return stored;
}

/**
 * Reads and verifies the record at an output root, or returns null when the
 * attempt left none. The stored digest detects damage and partial edits. Only
 * `expectedDigest`, the SHA-256 of the exact record bytes kept elsewhere,
 * detects a record rewritten together with its own digest. Every failure is a
 * `TerminalError`.
 */
export async function readTerminal(
  root: Root | string,
  options: { expectedDigest?: string } = {},
): Promise<StoredTerminal | null> {
  return classify("record-unreadable", undefined, () =>
    withStoredRoot(root, (opened) => verify(opened, options.expectedDigest)),
  );
}

async function verify(
  root: Root,
  expectedDigest?: string,
  keep?: (path: string, bytes: Buffer | null) => void,
): Promise<StoredTerminal | null> {
  let bytes: Buffer;
  try {
    bytes = await readInputBounded(root, TerminalFile, MaxEvidenceBytes);
  } catch (cause) {
    if (isNotExist(cause)) return null;
    throw cause;
  }
  const stored = pinned(bytes, expectedDigest);
  await classify("inventory-unreadable", stored.record, async () =>
    checkInventory(
      stored.record.inventory.files,
      await inventory(
        root,
        keep,
        (path) =>
          !!keep &&
          (boundFile.test(path) ||
            stored.record.lanes.some(
              (lane) => path === pinnedBank(lane.scenario),
            )),
      ),
    ),
  );
  return stored;
}

/**
 * Verifies a record from its bytes alone, for an attempt whose files are gone.
 * It proves the record is the pinned one and well formed. It proves nothing
 * about the files the record lists.
 */
export function verifyPinnedTerminal(
  bytes: Uint8Array,
  expectedDigest: string,
): StoredTerminal {
  return pinned(Buffer.from(bytes), expectedDigest);
}

function pinned(bytes: Buffer, expectedDigest?: string): StoredTerminal {
  if (expectedDigest === undefined || digest(bytes) === expectedDigest)
    return decode(bytes);
  let record: TerminalRecord | undefined;
  try {
    ({ record } = decode(bytes));
  } catch (cause) {
    if (cause instanceof TerminalError) ({ record } = cause);
  }
  throw new TerminalError(
    "pin-mismatch",
    "terminal record differs from the expected digest",
    { record },
  );
}

function checkInventory(
  recorded: readonly TerminalFileEntry[],
  present: readonly TerminalFileEntry[],
): void {
  const expected = new Map(recorded.map((file) => [file.path, file.digest]));
  const fail = (change: "added" | "changed" | "removed", path: string) =>
    new TerminalError(
      `inventory-${change}`,
      `terminal inventory: ${change} ${path}`,
    );
  for (const file of present) {
    const want = expected.get(file.path);
    if (want === undefined) {
      if (laterReceipt.test(file.path)) continue;
      throw fail("added", file.path);
    }
    if (want !== file.digest) throw fail("changed", file.path);
    expected.delete(file.path);
  }
  for (const path of expected.keys()) throw fail("removed", path);
}

/** Checks everything a record's own bytes can prove. */
function decode(bytes: Buffer): StoredTerminal {
  const malformed = (reason: string) =>
    new TerminalError("record-malformed", `terminal record: ${reason}`);
  const duplicate = rejectDuplicateProperties(bytes);
  if (duplicate !== null) throw malformed(duplicate);
  let value: unknown;
  try {
    value = JSON.parse(decodeByteString(bytes));
  } catch (cause) {
    throw malformed(message(cause));
  }
  recordShape(value, "");
  const record = value as TerminalRecord;
  if (!encode(record).equals(bytes))
    throw new TerminalError(
      "record-not-canonical",
      "terminal record: not in canonical form",
    );
  if (recordDigest(record) !== record.recordDigest)
    throw new TerminalError(
      "record-digest-mismatch",
      "terminal record digest mismatch",
    );
  // From here the record is what its writer stored, so failures carry it.
  const fail = (code: TerminalReason, reason: string) =>
    new TerminalError(code, reason, { record });
  const { files } = record.inventory;
  if (inventoryDigest(files) !== record.inventory.digest)
    throw fail(
      "inventory-digest-mismatch",
      "terminal inventory digest mismatch",
    );
  for (let i = 1; i < files.length; i++)
    if (compareBytes(files[i - 1]!.path, files[i]!.path) >= 0)
      throw fail(
        "inventory-order",
        "terminal inventory: paths are not sorted and unique",
      );
  const digests = new Map(files.map((file) => [file.path, file.digest]));
  for (const lane of record.lanes) {
    const bound = lane.identity === "retained";
    const named = lane.run !== null;
    // Only the runner can name a lane without a delivery, and it knows both IDs.
    if (
      named !== (lane.attempt !== null) ||
      (bound && !named) ||
      bound !== (lane.delivery !== null) ||
      (!bound && lane.grade !== null)
    )
      throw fail(
        "lane-identity",
        "terminal lane: identity disagrees with its evidence",
      );
    for (const file of [
      lane.delivery,
      lane.scorecard,
      lane.grade,
      lane.observation,
    ])
      if (file && digests.get(file.path) !== file.digest)
        throw fail(
          "lane-unbound",
          `terminal lane: ${file.path} names no inventoried file`,
        );
  }
  if (!consistentKind(record))
    throw fail(
      "kind-mismatch",
      "terminal record: kind disagrees with its lanes",
    );
  return { record, digest: digest(bytes) };
}

/** Whether workspace fields hold values exactly on workspace records. */
function consistentKind({ kind, lanes, metadata }: TerminalRecord): boolean {
  if (kind === "cycle")
    return [
      metadata.imageDigest,
      metadata.agxDigest,
      metadata.fixtureDigest,
      ...lanes.flatMap((lane) => [lane.outcome, lane.baseCommit]),
    ].every((value) => value === None);
  return (
    metadata.fixtureDigest !== None &&
    lanes.every(
      (lane) =>
        lane.outcome !== None &&
        lane.baseCommit !== None &&
        lane.run !== null &&
        (lane.observation === null ||
          (lane.observation.kind === "graded") === (kind === "graded")),
    )
  );
}

type Shape = (value: unknown, at: string) => void;

const schemaError = (reason: string) =>
  new TerminalError("record-schema", `terminal record: ${reason}`);
const refused = (at: string, want: string) =>
  schemaError(`${at} must be ${want}`);
const text: Shape = (value, at) => {
  if (typeof value !== "string" || value === "")
    throw refused(at, "a nonempty string");
};
const matching =
  (pattern: RegExp, want: string): Shape =>
  (value, at) => {
    if (typeof value !== "string" || !pattern.test(value))
      throw refused(at, want);
  };
const sha256 = matching(/^[0-9a-f]{64}$/, "a SHA-256");
const flag: Shape = (value, at) => {
  if (typeof value !== "boolean") throw refused(at, "a boolean");
};
const count: Shape = (value, at) => {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw refused(at, "a nonnegative integer");
};
const literal =
  (...allowed: readonly unknown[]): Shape =>
  (value, at) => {
    if (!allowed.includes(value)) throw refused(at, allowed.join(" or "));
  };
/** Accepts one of the named markers, or else the full shape. */
const marked =
  (shape: Shape, ...markers: readonly unknown[]): Shape =>
  (value, at) => {
    if (!markers.includes(value)) shape(value, at);
  };
const list =
  (shape: Shape): Shape =>
  (value, at) => {
    if (!Array.isArray(value)) throw refused(at, "a list");
    value.forEach((item, index) => shape(item, `${at}[${index}]`));
  };
const names: Shape = (value, at) => {
  list(text)(value, at);
  if ((value as unknown[]).length === 0) throw refused(at, "a nonempty list");
};
const object =
  (fields: Record<string, Shape>): Shape =>
  (value, at) => {
    if (typeof value !== "object" || value === null || Array.isArray(value))
      throw refused(at || "the record", "an object");
    const entries = value as Record<string, unknown>;
    const prefix = at === "" ? "" : `${at}.`;
    for (const key of Object.keys(entries))
      if (!Object.hasOwn(fields, key))
        throw schemaError(`unexpected field ${prefix}${key}`);
    for (const [key, shape] of Object.entries(fields)) {
      if (!Object.hasOwn(entries, key))
        throw schemaError(`missing field ${prefix}${key}`);
      shape(entries[key], prefix + key);
    }
  };

const filePath: Shape = (value, at) => {
  text(value, at);
  if (
    !readable(value as string) ||
    (value as string)
      .split("/")
      .some((part) => part === "" || part === "." || part === "..")
  )
    throw refused(at, "a root-relative path");
};
const file = { path: filePath, digest: sha256 };
const stage = object({
  provider: text,
  requestedModel: text,
  requestedEffort: text,
  resolvedModels: marked(names, Unknown),
  unreportedResults: count,
});
const identity = Object.fromEntries(
  ["skill", "shared", "harness", "bank", "rubric", "scenario", "fixture"].map(
    (role) => [role, text],
  ),
);
const fileDigest = marked(sha256, Unknown, None);

const metadataShape = object({
  skill: object({
    name: text,
    asset: text,
    digest: text,
    source: object({
      kind: text,
      ref: text,
      commit: text,
      dirty: marked(flag, Unknown),
    }),
  }),
  control: marked(object({ configuration: text, digest: text }), None),
  scenarios: list(text),
  scenarioSubset: marked(flag, None),
  controlsSkipped: marked(flag, None),
  providers: list(object({ lane: text, subject: stage, grader: stage })),
  packets: list(
    object({
      configuration: text,
      scenario: text,
      identity: marked(object(identity), Unknown),
      subjectInputDigest: fileDigest,
      promptDigest: fileDigest,
    }),
  ),
  subScenarioChunkSize: marked(count, None),
  imageDigest: fileDigest,
  agxDigest: fileDigest,
  fixtureDigest: fileDigest,
  platform: text,
  architecture: text,
  nodeVersion: text,
  cliVersions: list(
    object({ provider: text, versions: marked(names, Unknown) }),
  ),
  engine: object({ revision: text, contentDigest: marked(sha256, Unknown) }),
});

const recordShape = object({
  protocol: literal(TerminalProtocol),
  kind: literal(...kinds),
  attempt: text,
  outcome: literal(...outcomes),
  completedAt: (value, at) => {
    matching(
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/,
      "a UTC time with milliseconds",
    )(value, at);
    if (Number.isNaN(Date.parse(value as string)))
      throw refused(at, "a real time");
  },
  metadata: metadataShape,
  lanes: list(
    object({
      scenario: text,
      configuration: text,
      lane: text,
      identity: literal("retained", "missing"),
      run: marked(text, null),
      attempt: marked(text, null),
      delivery: marked(object({ ...file, kind: text }), null),
      scorecard: marked(object(file), null),
      grade: marked(object(file), null),
      gradingMethod: text,
      sessions: marked(
        list(object({ access: text, reader: flag, dispatch: flag })),
        Unknown,
      ),
      outcome: literal(...outcomes, None),
      observation: marked(
        object({ ...file, kind: literal(...observationKinds) }),
        null,
      ),
      baseCommit: text,
    }),
  ),
  inventory: object({ digest: sha256, files: list(object(file)) }),
  recordDigest: sha256,
});

/** One pass and fail tally. Invalid and unproven assertions count in neither. */
interface PairScore {
  passed: number;
  failed: number;
}

/** One finished lane attempt of a pair, with everything needed to pin it. */
interface PairSide {
  /** The workspace command's own ID. */
  attempt: string;
  run: string;
  laneAttempt: string;
  completedAt: string;
  terminalDigest: string;
  inventoryDigest: string;
  /** Assertions the runner decided from the subject's own actions. */
  action: PairScore;
  other: PairScore;
}

/** Why a finalized pair earns no credit. `detail` may hold bank wording. */
interface PairGap {
  configuration: "with_skill" | "without_skill";
  kind:
    | "assertion-invalid"
    | "assertion-gap"
    | "delivery-gap"
    | "delivery-unconfirmed"
    | "rubric-gap";
  assertion: string | null;
  detail: string;
}

export type WorkspacePair =
  | { status: "refused"; reason: TerminalReason }
  | {
      status: "finalized";
      /** No gap on either side, so the pair can count, even as a failure. */
      qualified: boolean;
      /** Judges the with-skill side. A failure outranks a gap elsewhere. */
      result: "passed" | "failed" | "gap";
      /** The later side's terminal time. */
      completedAt: string;
      withSkill: PairSide;
      withoutSkill: PairSide;
      gaps: PairGap[];
    };

const control = "without_skill";
const target = "with_skill";

/** A verified workspace record and the lane rebound from its hashed files. */
interface PairedRun extends StoredTerminal {
  lane: TerminalLane;
  bytes: ReadonlyMap<string, Buffer | null>;
  bankDigest: unknown;
  /** The assertions the pinned bank leaves to the runner. */
  actions: ReadonlySet<string>;
}

/**
 * Pairs one lane of a with-skill and a without-skill workspace run. A record
 * that is missing, fails verification, did not finish, grades no action or
 * does not match the other side gives only a reason. Two finished and matching
 * attempts always give both identities, with any gap in their evidence listed.
 */
export async function pairWorkspace(
  withSkillRoot: string,
  withoutSkillRoot: string,
  lane: string,
): Promise<WorkspacePair> {
  try {
    const current = await pairedRun(withSkillRoot, lane, "with-skill-missing");
    const other = await pairedRun(withoutSkillRoot, lane, "control-missing");
    checkMatch(current, other);
    const [withSkill, withoutSkill] = [
      await pairSide(withSkillRoot, current, target),
      await pairSide(withoutSkillRoot, other, control),
    ];
    const gaps = [...withSkill.gaps, ...withoutSkill.gaps];
    const failed =
      withSkill.side.action.failed + withSkill.side.other.failed > 0;
    return {
      status: "finalized",
      qualified: gaps.length === 0,
      result: failed ? "failed" : gaps.length > 0 ? "gap" : "passed",
      // Fixed-width UTC times sort as text.
      completedAt: [current, other]
        .map(({ record }) => record.completedAt)
        .sort()
        .at(-1)!,
      withSkill: withSkill.side,
      withoutSkill: withoutSkill.side,
      gaps,
    };
  } catch (cause) {
    if (cause instanceof TerminalError)
      return { status: "refused", reason: cause.code };
    throw cause;
  }
}

/** A passing canonical result never hides a failed, open or refused pair. */
export function passesWithPairs(
  canonicalPassed: boolean,
  pairs: readonly WorkspacePair[],
): boolean {
  return (
    canonicalPassed &&
    pairs.every(
      (pair) => pair.status === "finalized" && pair.result === "passed",
    )
  );
}

const refusePair = (code: TerminalReason) =>
  new TerminalError(code, TerminalReasons[code]);

async function pairedRun(
  path: string,
  name: string,
  missing: TerminalReason,
): Promise<PairedRun> {
  const bytes = new Map<string, Buffer | null>();
  const stored = await classify("record-unreadable", undefined, async () => {
    try {
      return await withStoredRoot(path, (root) =>
        verify(root, undefined, (file, data) => bytes.set(file, data)),
      );
    } catch (cause) {
      if (!(cause instanceof TerminalError) && isNotExist(cause)) return null;
      throw cause;
    }
  });
  if (!stored) throw refusePair(missing);
  const { record } = stored;
  if (record.kind === "cycle") throw refusePair("not-workspace");
  const lanes = record.lanes.filter((lane) => lane.lane === name);
  if (lanes.length !== 1) throw refusePair("lane-missing");
  const lane = lanes[0]!;
  // The files still match the inventory, so binding them again shows whether
  // the lane says what its card, delivery, grade and observation say.
  const digests = new Map(
    record.inventory.files.map((file) => [file.path, file.digest]),
  );
  const rebound = bindLane(
    {
      scenario: lane.scenario,
      configuration: lane.configuration,
      lane: name,
      grader: name,
      directory: lane.scenario,
      ...(lane.run !== null &&
        lane.attempt !== null && {
          identity: { run: lane.run, attempt: lane.attempt },
        }),
      ...(lane.outcome !== None && { outcome: lane.outcome }),
    },
    digests,
    bytes,
  );
  if (marshal(rebound) !== marshal(lane)) throw refusePair("lane-mismatch");
  if (lane.observation?.kind === "offline-hooks")
    throw refusePair("offline-evidence");
  if (record.kind === "smoke") throw refusePair("smoke-evidence");
  if (lane.outcome === "interrupted") throw refusePair("attempt-interrupted");
  if (lane.outcome !== "complete") throw refusePair("attempt-incomplete");
  if (!lane.delivery || !lane.scorecard || !lane.observation)
    throw refusePair("evidence-missing");
  const { path: delivery } = lane.delivery;
  const { bankDigest } = jsonObject(bytes.get(delivery), delivery);
  // Every kind so far is the run's own claim. Only the bank it pinned can show
  // that the heading grades an action.
  const actions = await classify("companion-unproven", record, () => {
    const bank = bytes.get(pinnedBank(lane.scenario));
    return bank && digest(bank) === bankDigest
      ? companionActions(bank, lane.scenario, record.metadata.skill.name)
      : null;
  });
  if (!actions) throw refusePair("companion-unproven");
  return { ...stored, lane, bytes, bankDigest, actions };
}

/** Refuses two runs whose results cannot be compared. */
function checkMatch(current: PairedRun, other: PairedRun): void {
  const [a, b] = [current.lane, other.lane];
  if (a.configuration === b.configuration)
    throw refusePair("same-configuration");
  if (a.configuration !== target || b.configuration !== control)
    throw refusePair("swapped-configuration");
  if (
    current.record.attempt === other.record.attempt ||
    a.attempt === b.attempt
  )
    throw refusePair("same-attempt");
  const facts = ({ record: { metadata }, lane, bankDigest }: PairedRun) => {
    const { asset, digest: skill } = metadata.skill;
    return [
      ["skill-mismatch", asset],
      ["skill-mismatch", skill],
      ["scenario-mismatch", lane.scenario],
      ["bank-mismatch", bankDigest],
      ["fixture-mismatch", metadata.fixtureDigest],
      ["base-commit-mismatch", lane.baseCommit],
    ] as const;
  };
  const theirs = facts(other);
  for (const [index, [reason, value]] of facts(current).entries())
    if (
      typeof value !== "string" ||
      value === Unknown ||
      value !== theirs[index]![1]
    )
      throw refusePair(reason);
}

/** Scores one side from its verified card and lists what stays unproven. */
async function pairSide(
  path: string,
  { record, digest: terminalDigest, lane, bytes, actions }: PairedRun,
  configuration: PairGap["configuration"],
): Promise<{ side: PairSide; gaps: PairGap[] }> {
  const cardBytes = bytes.get(lane.scorecard!.path);
  if (!cardBytes) throw refusePair("evidence-malformed");
  const { card, validity, decided } = await classify(
    "evidence-malformed",
    record,
    async () => {
      const parsed = parseStoredScorecardForAsset(
        cardBytes,
        lane.lane,
        lane.scenario,
        record.metadata.skill.asset,
        () => AssetKind.Skill,
      );
      const root = await openRoot(join(path, lane.scenario));
      try {
        return {
          card: parsed,
          decided: decidedResults(lane, bytes),
          validity: await assessRetainedValidity(root, cardBytes, parsed, {
            root: path,
            prefix: ".",
            artifactSources: new Map(),
          }),
        };
      } finally {
        await root.close();
      }
    },
  );
  // Without these verdicts, a pair could pass on what the grader said alone.
  if ([...actions].some((id) => !decided.has(id)))
    throw refusePair("action-missing");
  // The runner overwrote these grades with its own checks.
  if (
    [...decided].some(
      ([id, passed]) =>
        card.assertions.find((item) => item.id === id)?.passed !== passed,
    )
  )
    throw refusePair("observation-mismatch");
  const action: PairScore = { passed: 0, failed: 0 };
  const other: PairScore = { passed: 0, failed: 0 };
  const gaps: PairGap[] = [];
  const gap = (kind: PairGap["kind"], detail: string, assertion?: string) =>
    gaps.push({ configuration, kind, assertion: assertion ?? null, detail });
  for (const { id, disposition, reason } of validity.assertions) {
    const score = decided.has(id) ? action : other;
    if (disposition === "pass") score.passed++;
    else if (disposition === "fail") score.failed++;
    else
      gap(
        disposition === "invalid" ? "assertion-invalid" : "assertion-gap",
        reason ?? "",
        id,
      );
  }
  if (validity.gap !== undefined) gap("delivery-gap", validity.gap);
  if (validity.unconfirmedDelivery)
    gap("delivery-unconfirmed", "The provider confirms no message delivery");
  if (!card.rubricCheck) gap("rubric-gap", "The card has no rubric evidence");
  for (const unit of card.rubricCheck ? rubricUnits(card.rubricCheck) : [])
    for (const { criterion, code } of unit.gaps)
      gap("rubric-gap", `${criterion ?? "inventory"} (${code})`);
  return {
    side: {
      attempt: record.attempt,
      run: lane.run!,
      laneAttempt: lane.attempt!,
      completedAt: record.completedAt,
      terminalDigest,
      inventoryDigest: record.inventory.digest,
      action,
      other,
    },
    gaps,
  };
}

/** The verdict of each assertion the runner decided, from its retained checks. */
function decidedResults(
  lane: TerminalLane,
  bytes: PairedRun["bytes"],
): Map<string, boolean> {
  const path = `${lane.scenario}/${laneFiles(lane.lane).observed("checks.json")}`;
  const checks: unknown = JSON.parse(decodeByteString(bytes.get(path)!));
  const results = new Map<string, boolean>();
  for (const check of checks as WorkspaceCheckResult[])
    if (check.decides && check.assertion_id !== undefined)
      results.set(
        check.assertion_id,
        check.passed && (results.get(check.assertion_id) ?? true),
      );
  return results;
}

/** The commit, exact runtime files and package pins of the engine that ran. */
export interface EngineIdentity {
  revision: string;
  contentDigest: string;
}

const engineRoot = fileURLToPath(new URL("../", import.meta.url));

/** Tests, comparison tools, docs and code that only reads finished runs. */
const excludedDirectory =
  /(?:^|\/)(?:testing|fixtures)$|^(?:compare|docs|report)$/;
const excludedFile = /\.(?:test|fixture)\.ts$|^cli\/verbs\/audit\.ts$/;

/**
 * Selects the files the engine loads at run time on any platform. `vectors/`
 * directories hold test data except for the process module's libc tables.
 */
function engineFile(path: string): boolean {
  if (excludedFile.test(path)) return false;
  if (/(?:^|\/)vectors\//.test(path))
    return /^process\/vectors\/(?:darwin|linux)-[a-z0-9-]+\.json$/.test(path);
  return /\.(?:ts|ps1|json)$/.test(path);
}

/** The manifest of the repository an engine lies in, relative to the engine. */
const engineManifest = "../../../../package.json";

/**
 * Digests the sorted path and SHA-256 list of every runtime engine file and of
 * the pinned version of each package the engine loads. A pin is listed as
 * `package.json#devDependencies.<name>`, because the rest of the manifest
 * changes with every release and decides nothing the engine does. It comes from
 * the repository that `root` lies in, and one that cannot be read is an error.
 * The selection never depends on the host, so equal sources give equal digests
 * on every platform.
 */
export function engineContentDigest(root: string = engineRoot): string {
  const files: TerminalFileEntry[] = [];
  const visit = (directory: string) => {
    for (const entry of readdirSync(nodeFsPath(join(root, directory)), {
      withFileTypes: true,
    })) {
      const path = directory === "" ? entry.name : `${directory}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!excludedDirectory.test(path)) visit(path);
      } else if (engineFile(path)) {
        files.push({
          path,
          digest: digest(readFileSync(nodeFsPath(join(root, path)))),
        });
      }
    }
  };
  visit("");
  const manifest = readFileSync(nodeFsPath(join(root, engineManifest)), "utf8");
  for (const name of enginePackages)
    files.push({
      path: `package.json#devDependencies.${name}`,
      digest: digest(Buffer.from(parsePin(manifest, name))),
    });
  files.sort((a, b) => compareBytes(a.path, b.path));
  return inventoryDigest(files);
}

/** Identifies the running engine. Whatever cannot be read stays unknown. */
export function engineIdentity(): EngineIdentity {
  const attempt = (read: () => string): string => {
    try {
      return read();
    } catch {
      return Unknown;
    }
  };
  return {
    contentDigest: attempt(engineContentDigest),
    revision: attempt(() => {
      const commit = resolve(engineRoot, "HEAD");
      // A copy inside an unrelated repository has no revision of its own.
      const tracked = ".github/tools/src/evals/index.ts";
      return load(engineRoot, commit, tracked).lstat(tracked)
        ? commit
        : Unknown;
    }),
  };
}
