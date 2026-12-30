/**
 * The runner-owned terminal record of one finished evaluation attempt: what
 * ran, how it ended, when, and the exact files it left behind.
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
import { decodeByteString } from "../encoding/byte-string.ts";
import { indentJson } from "../encoding/json-indent.ts";
import { rejectDuplicateProperties } from "../encoding/json-read.ts";
import { marshal } from "../encoding/json-write.ts";
import { compareBytes, quoteDiagnostic } from "../encoding/text.ts";
import { digest } from "../evidence/validate.ts";
import { load, resolve } from "../gittree/tree.ts";
import type { ConfigurationIdentity } from "../packet/identity.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { vendorReport } from "../provider/resolved-model.ts";
import {
  publishNoReplaceWithReceipt,
  type NoReplacePublicationDeps,
} from "../storage/publication.ts";
import type { Root } from "../storage/root.ts";
import { withStoredRoot } from "./artifacts.ts";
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

/** One retained file, by slash path relative to the output root. */
interface TerminalFileEntry {
  path: string;
  digest: string;
}

/** One lane's retained evidence. A missing identity is never filled in. */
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
  platform: string;
  architecture: string;
  nodeVersion: string;
  cliVersions: { provider: string; versions: string[] | typeof Unknown }[];
  engine: EngineIdentity;
}

export interface TerminalRecord {
  protocol: typeof TerminalProtocol;
  kind: string;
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
  kind: string;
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
      const refuse = (reason: string) =>
        new Error(`terminal inventory: ${quoteDiagnostic(path)} ${reason}`);
      if (!readable(path)) throw refuse("has a name the record cannot hold");
      const info = await root.lstat(native(path));
      if (info.isSymbolicLink() || info.isIrregular())
        throw refuse("is a link");
      if (info.isDirectory()) return [path];
      if (!info.isFile()) throw refuse("is not a regular file");
      const wanted = kept(path);
      const { sha256, bytes, steady } = await hashFile(root, path, wanted);
      if (!steady) throw refuse("changed while it was read");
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
  };
}

function jsonObject(
  bytes: Buffer | null | undefined,
  path: string,
): Record<string, unknown> {
  const invalid = (reason: string) =>
    new Error(`terminal evidence ${path}: ${reason}`);
  if (!bytes) throw invalid("is too large");
  const duplicate = rejectDuplicateProperties(bytes);
  if (duplicate !== null) throw invalid(duplicate);
  const value: unknown = JSON.parse(decodeByteString(bytes));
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
  const { scenario, configuration, lane, directory } = request;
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
  if (deliveries.length === 0)
    return {
      ...lost,
      identity: "missing",
      run: null,
      attempt: null,
      delivery: null,
      scorecard,
      grade: null,
      gradingMethod,
      sessions: Unknown,
    };
  if (deliveries.length > 1)
    throw new Error(
      `terminal evidence ${directory}: more than one delivery for ${lane}`,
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
    throw new Error(`terminal evidence ${path}: names another lane`);
  const grade = refer(at(names.grade(attempt)));
  if (grade) {
    const binding = jsonObject(bytes.get(grade.path), grade.path);
    if (
      binding["run"] !== run ||
      binding["attempt"] !== attempt ||
      binding["lane"] !== lane
    )
      throw new Error(`terminal evidence ${grade.path}: names another lane`);
    if (binding["deliveryDigest"] !== digests.get(path))
      throw new Error(
        `terminal evidence ${grade.path}: delivery digest mismatch`,
      );
    if (binding["scorecardDigest"] !== scorecard?.digest)
      throw new Error(
        `terminal evidence ${grade.path}: scorecard digest mismatch`,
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
      (path) =>
        /\.(?:delivery|delivery-grade|scorecard)\.json$/.test(path) ||
        rawOutput(path, lanes) !== null,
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
    throw new Error(`terminal record is larger than ${MaxEvidenceBytes} bytes`);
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
 * detects a record rewritten together with its own digest.
 */
export async function readTerminal(
  root: Root | string,
  options: { expectedDigest?: string } = {},
): Promise<StoredTerminal | null> {
  return withStoredRoot(root, async (opened) => {
    let bytes: Buffer;
    try {
      bytes = await readInputBounded(opened, TerminalFile, MaxEvidenceBytes);
    } catch (cause) {
      if (isNotExist(cause)) return null;
      throw cause;
    }
    if (
      options.expectedDigest !== undefined &&
      digest(bytes) !== options.expectedDigest
    )
      throw new Error("terminal record differs from the expected digest");
    const stored = decode(bytes);
    checkInventory(stored.record.inventory.files, await inventory(opened));
    return stored;
  });
}

function checkInventory(
  recorded: readonly TerminalFileEntry[],
  present: readonly TerminalFileEntry[],
): void {
  const expected = new Map(recorded.map((file) => [file.path, file.digest]));
  const fail = (change: string, path: string) =>
    new Error(`terminal inventory: ${change} ${path}`);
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
  const duplicate = rejectDuplicateProperties(bytes);
  if (duplicate !== null) throw new Error(`terminal record: ${duplicate}`);
  const value: unknown = JSON.parse(decodeByteString(bytes));
  recordShape(value, "");
  const record = value as TerminalRecord;
  if (!encode(record).equals(bytes))
    throw new Error("terminal record: not in canonical form");
  if (recordDigest(record) !== record.recordDigest)
    throw new Error("terminal record digest mismatch");
  const { files } = record.inventory;
  if (inventoryDigest(files) !== record.inventory.digest)
    throw new Error("terminal inventory digest mismatch");
  for (let i = 1; i < files.length; i++)
    if (compareBytes(files[i - 1]!.path, files[i]!.path) >= 0)
      throw new Error("terminal inventory: paths are not sorted and unique");
  const digests = new Map(files.map((file) => [file.path, file.digest]));
  for (const lane of record.lanes) {
    const bound = lane.identity === "retained";
    if (
      bound !== (lane.run !== null) ||
      bound !== (lane.attempt !== null) ||
      bound !== (lane.delivery !== null) ||
      (!bound && lane.grade !== null)
    )
      throw new Error("terminal lane: identity disagrees with its evidence");
    for (const file of [lane.delivery, lane.scorecard, lane.grade])
      if (file && digests.get(file.path) !== file.digest)
        throw new Error(
          `terminal lane: ${file.path} names no inventoried file`,
        );
  }
  return { record, digest: digest(bytes) };
}

type Shape = (value: unknown, at: string) => void;

const refused = (at: string, want: string) =>
  new Error(`terminal record: ${at} must be ${want}`);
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
        throw new Error(`terminal record: unexpected field ${prefix}${key}`);
    for (const [key, shape] of Object.entries(fields)) {
      if (!Object.hasOwn(entries, key))
        throw new Error(`terminal record: missing field ${prefix}${key}`);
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
  kind: text,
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
    }),
  ),
  inventory: object({ digest: sha256, files: list(object(file)) }),
  recordDigest: sha256,
});

/** The commit and the exact runtime files of the engine that ran. */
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

/**
 * Digests the sorted path and SHA-256 list of every runtime engine file. The
 * selection never depends on the host, so equal sources give equal digests on
 * every platform.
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
