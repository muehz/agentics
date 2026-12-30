import { gradedCompanion } from "../bank/obligations.ts";
import { caseSessions, type CaseSession } from "../bank/sessions.ts";
import { parseScenarioTurns } from "../bank/subject.ts";
import {
  declaredScenarioTurns,
  parseSubjectInput,
  subjectInputPacketPath,
} from "../bank/subject-input.ts";
import { bankCases } from "../bank/unsupplied-reads.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { rejectDuplicateProperties } from "../encoding/json-read.ts";
import { digest, scenarioBankAssertions } from "../evidence/validate.ts";
import { claudeStdin } from "../provider/argv.ts";
import type { Scorecard } from "../results/scorecard.ts";
import {
  assessValidity,
  type AssertionEvidence,
  type AssertionProof,
  type CardValidity,
} from "../results/validity.ts";
import { firstMessage, sessionOpening } from "../run/subject-session.ts";
import type { DeliveryAttempt, RecordedTurn } from "./receipts.ts";
import {
  validateStoredCycleArtifactsRoot,
  withStoredRoot,
} from "./artifacts.ts";
import { isProviderLane } from "../provider/types.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { quoteDiagnostic, trimSpace } from "../encoding/text.ts";
import type { WindowsLstatInfo } from "../platform/windows-lstat.ts";
import { cachedReadRoot } from "../packet/batch-write.ts";
import { targetForAsset } from "../packet/target.ts";
import { configurationRoot as packetConfigurationRoot } from "../packet/identity.ts";
import { portablePath } from "../storage/paths.ts";
import { openRoot, type Root } from "../storage/root.ts";
import { configurationManifestVersion } from "./manifest.ts";
import type { ConfigurationRunManifest } from "./manifest.ts";
import {
  MaxEvidenceBytes,
  readInputBounded,
  readInputBoundedFromSubRoot,
  verifyDirectoryPrefix,
  type PacketInventory,
  type Reader,
} from "./reader.ts";
import { sameComparableIdentity } from "./retained-packet.ts";

/**
 * The consumer-owned hooks the assessment composes. Each reports failure by
 * throwing, and the packet owner supplies both packet hooks.
 */
export type AssessmentHooks = Pick<
  Reader,
  "validateName" | "inspectPacket" | "validatePacket"
>;

const nullPacket = new TextEncoder().encode("null");
const native = (rel: string) =>
  process.platform === "win32" ? rel.replaceAll("/", "\\") : rel;
const packetReadConcurrency = 16;

function validConfiguration(name: string): boolean {
  return (
    name === "with_skill" || name === "old_skill" || name === "without_skill"
  );
}

/**
 * Walks `rel` through the opened root in lexical pre-order, so a renamed
 * ancestor cannot redirect the inventory. A symlink anywhere is refused, and
 * every file the manifest does not list is refused except the prompt. A walk
 * error, including a missing directory, is thrown unchanged for the caller.
 */
async function walkPacket(
  run: Root,
  rel: string,
  listed: ReadonlySet<string>,
): Promise<void> {
  const check = (name: string) => {
    const local = name.startsWith(`${rel}/`)
      ? name.slice(rel.length + 1)
      : name;
    if (local !== "prompt.md" && !listed.has(local))
      throw new Error(`unlisted packet file ${local}`);
  };
  // Resolve the start with `stat` so a link there is followed.
  const start = await run.stat(native(rel));
  if (!start.isDirectory()) {
    check(rel);
    return;
  }
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await run.readDir(directory)) {
      const name = `${directory}/${entry.name}`;
      if (entry.isDirectory) {
        await visit(name);
        continue;
      }
      if ((await run.lstat(native(name))).isSymbolicLink())
        throw new Error("packet alias");
      check(name);
    }
  };
  await visit(rel);
}

/**
 * Walks an already-verified packet sub-root in lexical pre-order, reusing the
 * sub-root's cached directory listings and lstats from the input read pass so
 * valid packets pay zero second filesystem walk while still catching unlisted
 * files and symlinks in exact order.
 */
async function walkSubPacket(
  sub: Root,
  listed: ReadonlySet<string>,
): Promise<void> {
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await sub.readDir(directory)) {
      const local =
        directory === "." ? entry.name : `${directory}/${entry.name}`;
      if (entry.isDirectory) {
        await visit(local);
        continue;
      }
      if ((await sub.lstat(native(local))).isSymbolicLink())
        throw new Error("packet alias");
      if (local !== "prompt.md" && !listed.has(local))
        throw new Error(`unlisted packet file ${local}`);
    }
  };
  await visit(".");
}

type InputReadOutcome =
  { ok: true; data: Buffer } | { ok: false; error: unknown };

/**
 * Reads `names` with bounded concurrency while stopping new launches once a
 * fatal (non-tolerated) error occurs and preserving deterministic index order
 * for both fatal errors and first-missing-input tolerance.
 */
async function readPacketInputsBounded(
  names: readonly string[],
  allowMissingInputs: boolean,
  readOne: (name: string) => Promise<Buffer>,
): Promise<InputReadOutcome[]> {
  const outcomes: InputReadOutcome[] = [];
  if (names.length === 0) return outcomes;
  const count = Math.min(packetReadConcurrency, names.length);
  let next = 0;
  let firstFatalIndex = names.length;
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (true) {
        const idx = next++;
        if (idx >= firstFatalIndex) return;
        try {
          outcomes[idx] = { ok: true, data: await readOne(names[idx]!) };
        } catch (error) {
          outcomes[idx] = { ok: false, error };
          if (!(allowMissingInputs && isNotExist(error))) {
            if (idx < firstFatalIndex) firstFatalIndex = idx;
            return;
          }
        }
      }
    }),
  );
  return outcomes;
}

/**
 * Checks selection, copied inventories, and packet identities against the
 * retained bytes under `runRoot`. With `allowMissingInputs`, a missing copied
 * input keeps the historical selection: the rest of the manifest is validated
 * and the first not-exist error is thrown last. `lstat` replaces the host
 * metadata query used to vet the ancestors of `runRoot`.
 */
export async function validateConfigurationManifest(
  hooks: AssessmentHooks,
  runRoot: string,
  m: ConfigurationRunManifest,
  allowMissingInputs: boolean,
  lstat?: (path: string) => WindowsLstatInfo,
): Promise<void> {
  configurationRoot(runRoot, lstat);
  validateManifestMetadata(hooks, m);
  const rawRun = await openRoot(runRoot);
  try {
    await validateManifestOnRoot(
      hooks,
      cachedReadRoot(rawRun),
      m,
      allowMissingInputs,
    );
  } finally {
    await rawRun.close();
  }
}

/**
 * Validates `m` against a caller-owned open `Root` (whose ancestor root safety
 * has already been checked), sharing its read cache without closing it.
 */
export async function validateConfigurationManifestWithRoot(
  hooks: AssessmentHooks,
  m: ConfigurationRunManifest,
  allowMissingInputs: boolean,
  openRun: Root,
): Promise<void> {
  validateManifestMetadata(hooks, m);
  await validateManifestOnRoot(
    hooks,
    cachedReadRoot(openRun),
    m,
    allowMissingInputs,
  );
}

function validateManifestMetadata(
  hooks: AssessmentHooks,
  m: ConfigurationRunManifest,
): void {
  if (m.version !== configurationManifestVersion)
    throw new Error("unsupported configuration manifest version");
  if (m.kind !== "" && m.kind !== "skill")
    throw new Error(
      `unsupported configuration manifest kind ${quoteDiagnostic(m.kind)}`,
    );
  hooks.validateName(m.asset);
  const providerList = m.providers ?? [];
  const scenarioList = m.scenarios ?? [];
  const configurationList = m.configurations ?? [];
  if (
    providerList.length === 0 ||
    scenarioList.length === 0 ||
    configurationList.length === 0
  )
    throw new Error("empty manifest selection");
  const providers = new Set<string>();
  for (const p of providerList) {
    if (
      !isProviderLane(p.name) ||
      (p.graderProvider !== undefined && !isProviderLane(p.graderProvider)) ||
      providers.has(p.name) ||
      trimSpace(p.requestedModel) === "" ||
      (p.graderModel !== undefined && trimSpace(p.graderModel) === "") ||
      (p.effort !== undefined && trimSpace(p.effort) === "") ||
      (p.graderEffort !== undefined && trimSpace(p.graderEffort) === "")
    )
      throw new Error("invalid or duplicate provider selection");
    providers.add(p.name);
  }
  const scenarios = new Set<string>();
  for (const s of scenarioList) {
    if (!/^[a-z][a-z0-9_]*$/.test(s) || scenarios.has(s))
      throw new Error("invalid or duplicate scenario selection");
    scenarios.add(s);
  }
}

async function validateManifestOnRoot(
  hooks: AssessmentHooks,
  run: Root,
  m: ConfigurationRunManifest,
  allowMissingInputs: boolean,
): Promise<void> {
  const scenarios = new Set<string>(m.scenarios ?? []);
  const configurationList = m.configurations ?? [];
  const configs = new Set<string>();
  const common = new Map<string, PacketInventory>();
  let runHarness: [string, string, string] = ["", "", ""];
  let runShared = "";
  let controlCount = 0;
  let missingInput: unknown = null;
  for (const c of configurationList) {
    const expectedRoot = c.name === "with_skill" ? "." : `controls/${c.name}`;
    if (
      !validConfiguration(c.name) ||
      configs.has(c.name) ||
      c.root !== expectedRoot
    )
      throw new Error("invalid, duplicate, or unsafe configuration root");
    configs.add(c.name);
    if (c.name !== "with_skill") controlCount++;
    if (c.name === "old_skill" && trimSpace(c.snapshot) === "")
      throw new Error("old_skill snapshot provenance is required");
    if (c.name !== "old_skill" && c.snapshot !== "")
      throw new Error("unexpected snapshot provenance");
    if ((c.packets?.size ?? 0) !== scenarios.size)
      throw new Error("configuration scenario coverage differs");

    let selectedSkill = "";
    for (const [scenario, packetBytes] of c.packets ?? []) {
      const raw = packetBytes ?? nullPacket;
      const p = hooks.inspectPacket(raw);
      if (selectedSkill !== "" && selectedSkill !== p.skill)
        throw new Error("mixed skill identities within configuration");
      selectedSkill = p.skill;
      if (!scenarios.has(scenario)) throw new Error("unselected scenario");
      for (const name of p.paths ?? []) portablePath(name);
      const selection = {
        kind: m.kind,
        asset: m.asset,
        configuration: c.name,
        scenario,
      };
      hooks.validatePacket(selection, raw, new Map(), true);
      // Omit the `.` path component for the root lane.
      const rel =
        c.root === "."
          ? `packets/${scenario}`
          : `${c.root}/packets/${scenario}`;
      const data = new Map<string, Uint8Array>();
      const seen = new Set<string>();
      const orderedNames: string[] = [];
      let hasDuplicate = false;
      for (const name of p.paths ?? []) {
        if (seen.has(name)) {
          hasDuplicate = true;
          break;
        }
        seen.add(name);
        orderedNames.push(name);
      }

      let incomplete = false;
      const canSubRoot =
        run.openRoot !== undefined && (await verifyDirectoryPrefix(run, rel));
      let rawSub: Root | null = null;
      try {
        const sub = canSubRoot
          ? cachedReadRoot((rawSub = await run.openRoot!(native(rel))))
          : null;
        const outcomes = await readPacketInputsBounded(
          orderedNames,
          allowMissingInputs,
          (name) =>
            sub !== null
              ? readInputBoundedFromSubRoot(sub, name, rel, MaxEvidenceBytes)
              : readInputBounded(run, `${rel}/${name}`, MaxEvidenceBytes),
        );
        for (let i = 0; i < orderedNames.length; i++) {
          const outcome = outcomes[i]!;
          if (outcome.ok) {
            data.set(orderedNames[i]!, outcome.data);
          } else if (allowMissingInputs && isNotExist(outcome.error)) {
            incomplete = true;
            missingInput ??= outcome.error;
          } else {
            throw outcome.error;
          }
        }
        if (hasDuplicate) throw new Error("duplicate packet input");
        try {
          if (sub !== null) await walkSubPacket(sub, seen);
          else await walkPacket(run, rel, seen);
        } catch (error) {
          if (allowMissingInputs && isNotExist(error)) incomplete = true;
          else throw error;
        }
        if (!incomplete) {
          data.set(
            "prompt.md",
            sub !== null
              ? await readInputBoundedFromSubRoot(
                  sub,
                  "prompt.md",
                  rel,
                  MaxEvidenceBytes,
                )
              : await readInputBounded(
                  run,
                  `${rel}/prompt.md`,
                  MaxEvidenceBytes,
                ),
          );
        }
      } finally {
        if (rawSub !== null) await rawSub.close();
      }
      hooks.validatePacket(selection, raw, data, incomplete);
      if (incomplete) continue;
      const harness: [string, string, string] = [p.bank, p.rubric, p.harness];
      if (
        runHarness[0] !== "" &&
        runHarness.some((value, i) => value !== harness[i])
      )
        throw new Error("mixed run-wide harness identities");
      runHarness = harness;
      const prior = common.get(scenario);
      if (prior) {
        if (!sameComparableIdentity(prior, p))
          throw new Error(
            "incomparable configurations: shared, harness, scenario, or fixture bytes differ",
          );
      } else {
        common.set(scenario, p);
      }
      if (runShared !== "" && runShared !== p.shared)
        throw new Error("mixed run-wide shared identities");
      runShared = p.shared;
    }
  }
  if (!configs.has("with_skill"))
    throw new Error("with_skill configuration is required");
  if (controlCount === 0)
    throw new Error("at least one control configuration is required");
  if (missingInput !== null) throw missingInput;
}

/**
 * Refuses a symlink or non-directory at any ancestor of a retained root. A
 * missing ancestor is allowed so a root about to be created passes.
 */
export function configurationRoot(
  root: string,
  lstat?: (path: string) => WindowsLstatInfo,
): void {
  packetConfigurationRoot(root, lstat);
}

/** Packet inputs and private identity pinned independently of the grader. */
export interface ValidityEvidence {
  run: string;
  attempt: string;
  gradeDigest: string;
  bank: Uint8Array;
  prompt: Uint8Array;
  subjectInput: Uint8Array;
}

/** A configuration's retained packet location, relative to its opened run. */
export interface ValiditySource {
  root: Root | string;
  prefix: string;
  /** Verified by the card reader from this lane's retained artifact proofs. */
  artifactSources: ReadonlyMap<string, string>;
  /** An independently pinned campaign identity must describe this attempt. */
  expected?: {
    run: string;
    attempt: string;
    /** `noSubjectInput` for a graded workspace companion. */
    inputDigest: string;
    gradeDigest: string;
  };
}

/**
 * Pins a delivery that has no subject input because its bank holds the turns.
 * Only a proven companion passes, because every other packet needs a subject
 * input that matches the delivery.
 */
export const noSubjectInput = "none";

async function readBinding(root: Root, path: string) {
  const bytes = await readInputBounded(root, path, MaxEvidenceBytes);
  if (rejectDuplicateProperties(bytes))
    throw new Error("Malformed delivery binding");
  return { bytes, data: JSON.parse(bytes.toString("utf8")) };
}

/**
 * Loads the packet of a workspace companion, whose turns come from its
 * self-contained bank instead of a subject input file. Returns null unless the
 * runner's own graded observation of this exact attempt backs the delivery and
 * the pinned bank makes the heading a companion. A delivery that merely lost
 * its subject input, or a smoke run relabeled as graded, stays a gap.
 */
export async function companionInputs(
  root: Root,
  delivery: Record<string, unknown>,
  source: Pick<ValiditySource, "root" | "prefix">,
  card: Pick<Scorecard, "provider" | "scenario" | "asset">,
) {
  if (
    delivery.inputDigest !== undefined ||
    typeof delivery.workspaceDigest !== "string"
  )
    return null;
  const { bytes, data } = await readBinding(
    root,
    card.provider + ".workspace.json",
  );
  const observed = data.observation;
  if (
    digest(bytes) !== delivery.workspaceDigest ||
    observed?.kind !== "graded" ||
    observed.run !== delivery.run ||
    observed.attempt !== delivery.attempt ||
    observed.lane !== delivery.lane ||
    observed.bankDigest !== delivery.bankDigest
  )
    return null;
  const inputs = await packetInputs(source, card.scenario, false);
  return gradedCompanion(
    Buffer.from(inputs.bank),
    card.scenario,
    targetForAsset(card.asset).name,
  )
    ? inputs
    : null;
}

async function packetInputs(
  source: Pick<ValiditySource, "root" | "prefix">,
  scenario: string,
  declared = true,
): Promise<PacketInputs> {
  const prefix = source.prefix === "." ? "" : source.prefix + "/";
  return withStoredRoot(source.root, async (root) => {
    const read = (file: string) =>
      readInputBounded(
        root,
        prefix + "packets/" + scenario + "/" + file,
        MaxEvidenceBytes,
      );
    return {
      bank: await read("_eval/bank.md"),
      subjectInput: declared ? await read(subjectInputPacketPath) : null,
      prompt: await read("prompt.md"),
    };
  });
}

/** A null subject input means the bank itself holds the turns. */
type PacketInputs = Pick<ValidityEvidence, "bank" | "prompt"> & {
  subjectInput: Uint8Array | null;
};

async function attemptPacketInputs(root: Root, stem: string) {
  const read = (suffix: string) =>
    readInputBounded(root, stem + suffix, MaxEvidenceBytes);
  return {
    bank: await read(".delivery-bank.md"),
    subjectInput: await read(".delivery-subject-input.md"),
    prompt: await read(".delivery-prompt.md"),
  };
}

const attemptName = /^attempt-[a-f0-9-]{36}$/;

/** Recognizes the identity format used by the delivery recorder. */
export function isDeliveryAttempt(name: string): boolean {
  return attemptName.test(name);
}

/**
 * Before cards carried a version, either remaining delivery record or a
 * declared subject packet still identifies a run that requires verification.
 * An unreadable directory must never opt a run out of the check.
 */
export async function requiresDelivery(
  root: Root,
  lane: string,
  source: Pick<ValiditySource, "root" | "prefix">,
  scenario: string,
): Promise<boolean> {
  try {
    if (
      (await root.readDir(".")).some(
        ({ name }) =>
          name.startsWith(lane + ".attempt-") &&
          (name.endsWith(".delivery.json") ||
            name.endsWith(".delivery-grade.json") ||
            name.endsWith(".delivery-bank.md") ||
            name.endsWith(".delivery-subject-input.md") ||
            name.endsWith(".delivery-prompt.md")),
      )
    )
      return true;
    portablePath(scenario);
    if (scenario.includes("/")) return true;
    const prefix = source.prefix === "." ? "" : source.prefix + "/";
    const packet =
      prefix + "packets/" + scenario + "/" + subjectInputPacketPath;
    await withStoredRoot(source.root, async (run) => {
      await run.lstat(native(packet));
    });
    return true;
  } catch (cause) {
    return !isNotExist(cause);
  }
}

// Only a completed publication binds a grade. Never pick an attempt by
// listing order, mtime or the assertion ID mentioned in grader feedback.
async function retainedAttempt(root: Root, lane: string) {
  const names = (await root.readDir("."))
    .map((entry) => entry.name)
    .filter(
      (name) =>
        name.startsWith(lane + ".attempt-") &&
        name.endsWith(".delivery-grade.json"),
    );
  if (names.length !== 1)
    throw new Error("Missing or ambiguous delivery grade binding");
  return names[0]!.slice(lane.length + 1, -".delivery-grade.json".length);
}

type LoggedTurn = Omit<RecordedTurn, keyof DeliveryAttempt>;

function verifyConversation(
  lane: string,
  session: CaseSession,
  turns: LoggedTurn[],
  prompt: string,
  unsupplied: ReadonlyMap<string, string> | undefined,
  artifactSources: ReadonlyMap<string, string>,
): Omit<AssertionProof, "key" | "source"> | { gap: string } {
  const opening = turns[0]?.opening;
  if (
    !opening ||
    typeof opening.reader !== "boolean" ||
    typeof opening.dispatch !== "boolean" ||
    !["read-only", "workspace", "container", "artifacts"].includes(
      opening.access?.kind,
    ) ||
    turns.length !== session.messages.length
  )
    return { gap: "Incomplete delivery or opening evidence" };
  const preface = sessionOpening(
    prompt,
    opening.access,
    opening.reader,
    opening.dispatch,
  );
  const messages: string[] = [];
  const fixtures = new Map<string, number | null>();
  const staged = opening.artifactSources ?? [];
  if (!Array.isArray(staged) || staged.length !== artifactSources.size)
    return { gap: "Incomplete artifact fixture proof" };
  for (const source of staged) {
    if (
      fixtures.has(source.path) ||
      !artifactSources.has(source.path) ||
      source.digest !== artifactSources.get(source.path)
    )
      return { gap: "Artifact fixture digest mismatch" };
    fixtures.set(source.path, 1);
  }
  for (const [i, text] of session.messages.entries()) {
    const turn = turns[i]!;
    const raw = Buffer.from(i === 0 ? firstMessage(preface, text) : text);
    const served = lane === "claude" ? claudeStdin(raw) : raw;
    const receiptValid =
      lane === "claude"
        ? !!turn.messageId &&
          /^[a-f0-9-]{36}$/.test(turn.messageId) &&
          turn.receipt?.status === "confirmed" &&
          turn.receipt.digest === turn.servedDigest
        : turn.messageId === undefined &&
          turn.receipt?.status === "unconfirmed" &&
          Object.keys(turn.receipt).length === 1;
    if (
      turn.turn !== i + 1 ||
      !receiptValid ||
      turn.servedDigest !== digest(served)
    )
      return {
        gap: "Missing or mismatched delivery receipt or served text digest",
      };
    messages.push(Buffer.from(served).toString("utf8"));
    const files = session.files?.[i] ?? new Map<string, string>();
    let additions = files.size;
    for (const [path, content] of files) {
      if (!artifactSources.has(path)) continue;
      if (artifactSources.get(path) !== digest(encodeByteString(content)))
        return { gap: "Artifact source conflicts with declared fixture bytes" };
      additions--;
    }
    if (!Array.isArray(turn.fixtures) || turn.fixtures.length !== additions)
      return { gap: "Incomplete fixture proof" };
    for (const { path, digest: expected } of turn.fixtures) {
      const bytes = files.get(path);
      if (
        bytes === undefined ||
        fixtures.has(path) ||
        digest(encodeByteString(bytes)) !== expected
      )
        return { gap: "Fixture input digest mismatch" };
      fixtures.set(path, i + 1);
    }
  }
  // A read-only session starts with just skills/ and the verified additions.
  // Other modes can supply files through a separate workspace or artifact stage.
  if (opening.access.kind === "read-only" && !opening.dispatch && unsupplied)
    for (const path of unsupplied.keys())
      if (!/^skills\//i.test(path) && !fixtures.has(path))
        fixtures.set(path, null);
  return { messages, fixtures, chunk: opening.chunk };
}

function boundAssertions(
  card: Scorecard,
  inputs: PacketInputs,
  turns: LoggedTurn[],
  assertionsByCase: Record<string, string[]>,
  artifactSources: ReadonlyMap<string, string>,
) {
  const bank = decodeByteString(inputs.bank);
  const declared =
    inputs.subjectInput === null
      ? null
      : parseSubjectInput(decodeByteString(inputs.subjectInput));
  const parsed = declared
    ? declaredScenarioTurns(bank, card.scenario, declared)
    : parseScenarioTurns(bank, card.scenario);
  if (!parsed) throw new Error("Missing bank scenario");
  const sessions = caseSessions(parsed);
  const byCase = new Map<string, LoggedTurn[]>();
  const seen = new Set<string>();
  for (const turn of turns) {
    if (turn.messageId) {
      if (seen.has(turn.messageId))
        throw new Error("Repeated delivery message ID");
      seen.add(turn.messageId);
    }
    const items = byCase.get(turn.caseId) ?? [];
    items.push(turn);
    byCase.set(turn.caseId, items);
  }
  const prompt = Buffer.from(inputs.prompt).toString("utf8");
  const omissions = new Map<string, ReadonlyMap<string, string> | undefined>();
  let position = 0;
  for (const unit of declared?.get(card.scenario)!.cases ?? [])
    omissions.set(
      "s" + (unit.heading === null ? 0 : ++position),
      unit.unsupplied,
    );
  const conversations = new Map(
    sessions.map((session) => [
      session.id,
      verifyConversation(
        card.provider,
        session,
        byCase.get(session.id) ?? [],
        prompt,
        omissions.get(session.id),
        artifactSources,
      ),
    ]),
  );
  if ([...byCase.keys()].some((id) => !conversations.has(id)))
    throw new Error("Unexpected delivery case");
  const keys = scenarioBankAssertions(inputs.bank, card.scenario, true);
  const owners = new Map<string, string | null>();
  for (const [name, ids] of Object.entries(assertionsByCase)) {
    if (!Array.isArray(ids))
      throw new Error("Malformed delivery assertion inventory");
    for (const id of ids) owners.set(id, owners.has(id) ? null : name);
  }
  const evidence = new Map<string, AssertionEvidence>();
  const groups = bankCases(bank, card.scenario);
  // Every declared conversation needs proof, even when its bank section
  // has no assertion on which to report a failed replay. Independent
  // conversations share their heading's assertion inventory.
  const gaps: string[] = [];
  for (const [id, proof] of conversations) {
    if (!("gap" in proof)) continue;
    const heading = Number(id.slice(1).split(".")[0]);
    if (!groups[heading]?.assertions.length) gaps.push(`${id}: ${proof.gap}`);
  }
  for (const [i, group] of groups.entries()) {
    const caseId = "s" + i;
    const conversation = conversations.get(caseId);
    const independent =
      !conversation &&
      [...conversations].filter(([name]) => name.startsWith(caseId + "."));
    for (const { id, source } of group.assertions) {
      const key = keys?.get(id);
      if (independent) {
        evidence.set(
          id,
          independent.length &&
            independent.every(([, proof]) => !("gap" in proof))
            ? { ambiguous: true }
            : { gap: "Missing case delivery proof" },
        );
      } else if (!conversation || !key || owners.get(id) !== caseId) {
        evidence.set(id, { gap: "Assertion case binding mismatch" });
      } else {
        evidence.set(
          id,
          "gap" in conversation
            ? conversation
            : { key, source, ...conversation },
        );
      }
    }
  }
  return { evidence, gaps };
}

/** Verify the private grade chain before interpreting any advisory string. */
export async function assessRetainedValidity(
  root: Root,
  cardBytes: Uint8Array,
  card: Scorecard,
  source: ValiditySource | ValidityEvidence,
): Promise<CardValidity> {
  const gap = (reason: string) => assessValidity(card, reason);
  try {
    const lane = card.provider;
    if (!isProviderLane(lane)) return gap("Unsupported delivery lane");
    const pinned = "attempt" in source;
    const attempt = pinned ? source.attempt : await retainedAttempt(root, lane);
    if (!isDeliveryAttempt(attempt)) return gap("Invalid delivery attempt");
    const stem = lane + "." + attempt;
    const { bytes, data: grade } = await readBinding(
      root,
      stem + ".delivery-grade.json",
    );
    // The pre-version publisher omitted flagged IDs and discarded their
    // judgments. Verify its actual inventory without losing other grades.
    const bound = card.deliveryVersion
      ? card.assertions
      : card.assertions.filter((a) => a.invalid === undefined);
    const present = new Set(card.assertions.map((a) => a.id));
    const expected = pinned ? source : source.expected;
    if (
      (expected &&
        (digest(bytes) !== expected.gradeDigest ||
          grade.run !== expected.run ||
          attempt !== expected.attempt)) ||
      !/^run-[a-f0-9-]{36}$/.test(grade.run) ||
      grade.lane !== lane ||
      grade.attempt !== attempt ||
      grade.scorecardDigest !== digest(cardBytes) ||
      !Array.isArray(grade.assertionIds) ||
      present.size !== card.assertions.length ||
      grade.assertionIds.length !== bound.length ||
      !bound.every(({ id }, i) => grade.assertionIds[i] === id)
    )
      return gap("Grade binding, attempt or scorecard digest mismatch");
    const { bytes: raw, data: record } = await readBinding(
      root,
      stem + ".delivery.json",
    );
    if (
      digest(raw) !== grade.deliveryDigest ||
      (!pinned &&
        source.expected &&
        (record.inputDigest ?? noSubjectInput) !==
          source.expected.inputDigest) ||
      record.kind !== "subject" ||
      (record.retainedInputs !== undefined && record.retainedInputs !== true) ||
      record.lane !== lane ||
      record.attempt !== attempt ||
      record.run !== grade.run ||
      record.asset !== card.asset ||
      record.scenario !== card.scenario ||
      record.configuration !== card.configuration ||
      !Array.isArray(record.turns)
    )
      return gap("Delivery binding or attempt mismatch");
    const inputs = pinned
      ? source
      : record.retainedInputs === true
        ? await attemptPacketInputs(root, stem)
        : ((await companionInputs(root, record, source, card)) ??
          (await packetInputs(source, card.scenario)));
    if (
      digest(inputs.bank) !== record.bankDigest ||
      (inputs.subjectInput !== null &&
        digest(inputs.subjectInput) !== record.inputDigest) ||
      digest(inputs.prompt) !== record.promptDigest
    )
      return gap("Bank, subject input or prompt digest mismatch");
    const artifactSources = pinned
      ? await validateStoredCycleArtifactsRoot(root, card)
      : source.artifactSources;
    const { evidence, gaps } = boundAssertions(
      card,
      inputs,
      record.turns,
      record.assertionsByCase,
      artifactSources,
    );
    const validity = assessValidity(card, evidence);
    if (gaps.length) validity.gap = gaps.join("; ");
    const graded = new Set(grade.assertionIds);
    for (const assertion of validity.assertions)
      if (
        !graded.has(assertion.id) &&
        (assertion.disposition === "pass" || assertion.disposition === "fail")
      ) {
        assertion.disposition = "gap";
        assertion.reason = "Historical flagged judgment unavailable";
      }
    // A shortened card can agree with its own grade binding. The separately
    // retained bank defines the denominator, including omitted assertions.
    for (const id of evidence.keys())
      if (!present.has(id))
        validity.assertions.push({
          id,
          disposition: "gap",
          reason: "Required bank assertion missing from scorecard",
        });
    const hasGap =
      validity.gap !== undefined ||
      validity.assertions.some((a) => a.disposition === "gap");
    if (lane !== "claude" && !hasGap) validity.unconfirmedDelivery = true;
    return validity;
  } catch {
    return gap(
      "Missing or malformed retained delivery or packet input evidence",
    );
  }
}
