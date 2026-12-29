import { open } from "node:fs/promises";
import path from "node:path";
import { maxArtifactBytes, preflightArtifacts } from "../evidence/artifacts.ts";
import type { ArtifactDeclaration, Case } from "../evidence/bindings.ts";
import { bankArtifactDeclarations } from "../evidence/schema.ts";
import { digest } from "../evidence/validate.ts";
import { message } from "../platform/error-message.ts";
import {
  fromNodeError,
  FilesystemError,
  isNotExist,
} from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { compareBytes } from "../encoding/text.ts";
import {
  createRootedArtifactCapture,
  type ArtifactStage,
} from "../observation/artifacts.ts";
import { readConfigurationInputBounded } from "../packet/controlled-input.ts";
import { dir as slashDir, join as slashJoin } from "../packet/slash-path.ts";
import { portablePacketPath } from "../packet/references.ts";
import type { PacketTarget } from "../packet/target.ts";
import type { ParentEnv } from "../provider/environment.ts";
import { maxRawOutputBytes } from "../provider/redaction.ts";
import { ArtifactInventoryError } from "../provider/types.ts";
import { artifactClaimError } from "../results/artifacts.ts";
import type { Scorecard } from "../results/scorecard.ts";
import {
  cycleArtifactEvidenceName,
  marshalCycleArtifactEvidence,
  type CycleArtifactEvidence,
  type CycleArtifactProof,
} from "../runs/artifacts.ts";
import { FailureKind } from "../runs/failure.ts";
import { mkdirAll } from "../storage/directories.ts";
import { publishMetadata } from "../storage/publication.ts";
import { openRoot, type Root } from "../storage/root.ts";
import {
  bundledFixturePath,
  bundledFixtureRoot,
  readBundledFixture,
} from "./bundled-fixtures.ts";
import {
  defaultScenarios,
  type ArtifactLane,
  type ArtifactScenario,
  type DigestSnapshot,
  type Provider,
} from "./config.ts";

/**
 * Opens a workspace or repository as a confined root. Callers inject it only
 * to serve a tree from memory; the default is the host root.
 */
export type RootOpener = (directory: string) => Promise<Root>;

const emptyInputs: ReadonlyMap<string, Uint8Array> = new Map();

// Join present error messages with a newline.
function joinErrors(...values: unknown[]): unknown {
  const errors = values.filter((value) => value != null);
  if (errors.length <= 1) return errors[0];
  return new AggregateError(errors, errors.map(message).join("\n"));
}

function wrap(prefix: string, cause: unknown): Error {
  return new Error(`${prefix}: ${message(cause)}`, { cause });
}

async function closeAfter<T>(root: Root, use: () => Promise<T>): Promise<T> {
  let failure: unknown;
  let result: T | undefined;
  try {
    result = await use();
  } catch (error) {
    failure = error;
  }
  let closeFailure: unknown;
  try {
    await root.close();
  } catch (error) {
    closeFailure = error;
  }
  const joined = joinErrors(failure, closeFailure);
  if (joined !== undefined) throw joined;
  return result as T;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.compare(a, b) === 0;
}

const sameDeclaration = (a: ArtifactDeclaration, b: ArtifactDeclaration) =>
  BigInt(a.turn) === BigInt(b.turn) &&
  a.source === b.source &&
  a.path === b.path &&
  a.assertion_id === b.assertion_id;

/** Hashes every staged packet file except declared fixture inputs and outputs. */
export async function artifactPacketSnapshot(
  dir: string,
  inputs: ReadonlyMap<string, Uint8Array> | null,
  openDir: RootOpener = openRoot,
): Promise<Map<string, string>> {
  const root = await openDir(dir);
  const files = new Map<string, string>();
  const declared = inputs ?? emptyInputs;
  // Walk in lexical order and skip the top-level outputs entry. If that
  // entry is a file, stop walking the workspace root at that point.
  const walk = async (parent: string): Promise<void> => {
    const entries = [...(await root.readDir(parent))].sort((a, b) =>
      compareBytes(a.name, b.name),
    );
    for (const entry of entries) {
      const name = parent === "." ? entry.name : `${parent}/${entry.name}`;
      if (name === "outputs") {
        if (entry.isDirectory) continue;
        return;
      }
      if (entry.isDirectory) {
        await walk(name);
        continue;
      }
      if (declared.has(name)) continue;
      const data = await readConfigurationInputBounded(
        root,
        name,
        maxRawOutputBytes,
      );
      files.set(name, digest(data));
    }
  };
  try {
    await walk(".");
  } finally {
    await root.close();
  }
  return files;
}

/** Rejects changes to staged guidance while allowing declared fixture inputs and outputs. */
export async function verifyArtifactPacket(
  dir: string,
  inputs: ReadonlyMap<string, Uint8Array> | null,
  before: ReadonlyMap<string, string>,
  openDir: RootOpener = openRoot,
): Promise<void> {
  let after: Map<string, string>;
  try {
    after = await artifactPacketSnapshot(dir, inputs, openDir);
  } catch (cause) {
    throw wrap("artifact staged packet changed", cause);
  }
  const equal =
    before.size === after.size &&
    [...before].every(
      ([name, value]) => after.has(name) && after.get(name) === value,
    );
  if (!equal)
    throw new Error(
      "artifact staged packet changed: non-output file inventory or bytes differ",
    );
}

function inventoryInspectionFailure(
  name: string,
  cause: unknown,
): ArtifactInventoryError {
  let inspectionDetail = "artifact inventory inspection failed";
  try {
    const detail = message(cause);
    if (typeof detail === "string") inspectionDetail = detail;
  } catch {
    // A thrown value's formatter can itself fail. The refusal still carries the cause.
  }
  return new ArtifactInventoryError(name, { inspectionDetail, cause });
}

function initiallyAbsentOutput(cause: unknown): boolean {
  try {
    return isNotExist(cause);
  } catch {
    // A thrown value may have an unreadable cause. Treat it as an inspection failure.
    return false;
  }
}

async function outputMatchesRole(
  root: Root,
  name: string,
  directory: boolean,
  allowAbsent = false,
): Promise<boolean | undefined> {
  let observed = false;
  try {
    const info = await root.lstat(name);
    observed = true;
    return (
      !info.isSymbolicLink() &&
      !info.isIrregular() &&
      (directory ? info.isDirectory() : info.isFile())
    );
  } catch (cause) {
    if (!observed && allowAbsent && initiallyAbsentOutput(cause))
      return undefined;
    throw inventoryInspectionFailure(name, cause);
  }
}

/** Checks the staged outputs inventory against validated declaration paths without reading file contents. */
export async function verifyArtifactOutputs(
  dir: string,
  declaredPaths: readonly string[],
  openDir: RootOpener = openRoot,
): Promise<void> {
  const outputRoot = "outputs";
  const rootChildren = new Set<string>();
  const directories = new Map([[outputRoot, rootChildren]]);
  for (const declared of declaredPaths) {
    let parent = outputRoot;
    for (const child of declared.split("/").slice(1)) {
      let children = directories.get(parent);
      if (!children) {
        children = new Set();
        directories.set(parent, children);
      }
      children.add(child);
      parent = `${parent}/${child}`;
    }
  }

  let root: Root;
  try {
    root = await openDir(dir);
  } catch (cause) {
    throw inventoryInspectionFailure(outputRoot, cause);
  }

  const walk = async (parent: string, children: Set<string>): Promise<void> => {
    let entries;
    try {
      entries = [
        ...(await root.readDir(parent, { limit: children.size + 1 })),
      ].sort((a, b) => compareBytes(a.name, b.name));
    } catch (cause) {
      throw inventoryInspectionFailure(parent, cause);
    }
    for (const entry of entries) {
      const child = `${parent}/${entry.name}`;
      if (!children.has(entry.name)) throw new ArtifactInventoryError(child);
      const childNames = directories.get(child);
      if (!(await outputMatchesRole(root, child, childNames !== undefined)))
        throw new ArtifactInventoryError(child);
      if (childNames !== undefined) await walk(child, childNames);
    }
  };

  let failure: ArtifactInventoryError | undefined;
  try {
    const present = await outputMatchesRole(root, outputRoot, true, true);
    if (present === false) throw new ArtifactInventoryError(outputRoot);
    if (present) await walk(outputRoot, rootChildren);
  } catch (cause) {
    failure =
      cause instanceof ArtifactInventoryError
        ? cause
        : inventoryInspectionFailure(outputRoot, cause);
  }

  try {
    await root.close();
  } catch (cause) {
    if (!failure) throw inventoryInspectionFailure(outputRoot, cause);
    throw new ArtifactInventoryError(failure.path, {
      inspectionDetail: failure.inspectionDetail,
      cause:
        failure.inspectionDetail === undefined
          ? cause
          : new AggregateError([failure.cause, cause]),
    });
  }
  if (failure) throw failure;
}

/**
 * Loads and preflights each declared skill fixture. The bank comes from the
 * packet source tree; the fixture bytes come from the engine's own bundled
 * fixtures, never from the evaluated checkout. The plan is keyed by scenario;
 * a scenario without declarations has no entry.
 */
export async function artifactPlan(
  repoRoot: string,
  subject: PacketTarget,
  scenarios: readonly string[],
  openDir: RootOpener = openRoot,
  fixtureRoot: string = bundledFixtureRoot,
): Promise<Map<string, ArtifactScenario>> {
  const plan = new Map<string, ArtifactScenario>();
  if (subject.kind !== "skill") return plan;
  const repo = await openDir(repoRoot);
  let fixtures: Root | undefined;
  try {
    const bank = await readConfigurationInputBounded(
      repo,
      subject.bank,
      maxRawOutputBytes,
    );
    for (const scenario of scenarios) {
      let declarations: ArtifactDeclaration[] | null;
      try {
        declarations = bankArtifactDeclarations(bank, scenario);
      } catch (cause) {
        throw wrap(subject.bank, cause);
      }
      if (!declarations || declarations.length === 0) continue;
      const inputs = new Map<string, Uint8Array>();
      for (const d of declarations) {
        if (inputs.has(d.source)) continue;
        const rel = bundledFixturePath(subject.name, d.source);
        try {
          fixtures ??= await openDir(fixtureRoot);
          inputs.set(
            d.source,
            await readConfigurationInputBounded(
              fixtures,
              slashJoin(subject.name, d.source),
              maxArtifactBytes,
            ),
          );
        } catch (cause) {
          throw wrap(
            `${subject.bank}: scenario ${scenario}: artifact source ${rel}`,
            cause,
          );
        }
      }
      try {
        preflightArtifacts(artifactCase(declarations), inputs);
      } catch (cause) {
        throw wrap(`${subject.bank}: scenario ${scenario}`, cause);
      }
      plan.set(scenario, { declarations, inputs });
    }
  } finally {
    await repo.close();
    await fixtures?.close();
  }
  return plan;
}

// Preflight reads only the artifact declarations.
function artifactCase(declarations: ArtifactDeclaration[]): Case {
  return {
    version: 0,
    asset: "",
    scenario: "",
    bank_sha256: "",
    files: null,
    turns: null,
    assertions: null,
    artifacts: declarations,
  };
}

const native = (name: string) =>
  process.platform === "win32" ? name.replaceAll("/", "\\") : name;

const escapeText = "path escapes from parent";

/**
 * Resolves `parent` through the workspace root before creating directories
 * by path. A link that leaves the workspace produces a rooted-path error
 * before any directory is created.
 */
async function stageParent(
  root: Root,
  dir: string,
  parent: string,
): Promise<void> {
  try {
    if ((await root.stat(parent)).isDirectory()) return;
  } catch (cause) {
    if (cause instanceof FilesystemError && cause.detail === escapeText) {
      // Report a final link if it escapes and name the parent if an earlier
      // component escapes.
      let finalLink = false;
      try {
        finalLink = (await root.lstat(parent)).isSymbolicLink();
      } catch {
        // An earlier component escapes, so the parent cannot be reached.
      }
      throw new FilesystemError(
        "mkdirat",
        parent,
        "other",
        finalLink ? cause.message : escapeText,
        { cause },
      );
    }
  }
  await mkdirAll(path.join(dir, parent), 0o700);
  const info = await root.stat(parent);
  if (!info.isDirectory()) throw new Error(`${parent}: not a directory`);
}

/**
 * Adds an artifact scenario's declared sources to a lane's private
 * workspace. Exclusive creation refuses a source that would replace a packet
 * file, so a fixture can never shadow evaluated guidance, and outputs/ must
 * be absent so every captured byte is the lane's own.
 *
 * The shipped Root is read-only, so each file is created by path after its
 * parent resolves through the open root as a directory. That check and the
 * create are not one rooted operation; staging runs before the provider
 * starts, on a private workspace nothing else writes.
 */
export async function stageArtifactInputs(
  dir: string,
  files: ReadonlyMap<string, Uint8Array> | null,
): Promise<void> {
  if (!files || files.size === 0) return;
  const root = await openRoot(dir);
  await closeAfter(root, async () => {
    let present = false;
    try {
      await root.lstat("outputs");
      present = true;
    } catch (cause) {
      if (!isNotExist(cause)) throw cause;
    }
    if (present)
      throw new Error(
        "artifact workspace already holds outputs/; declared outputs must be absent at launch",
      );
    for (const name of [...files.keys()].sort(compareBytes)) {
      portablePacketPath(name);
      const local = native(name);
      const parent = slashDir(name);
      if (parent !== ".") {
        try {
          await stageParent(root, dir, native(parent));
        } catch (cause) {
          throw wrap(`artifact source ${name}`, cause);
        }
      }
      const target = path.join(dir, local);
      let file;
      try {
        file = await open(nodeFsPath(target), "wx", 0o600);
      } catch (cause) {
        throw wrap(
          `artifact source ${name}`,
          fromNodeError("openat", local, cause as NodeJS.ErrnoException),
        );
      }
      let writeFailure: unknown;
      try {
        await file.writeFile(files.get(name)!);
      } catch (error) {
        writeFailure = error;
      }
      let closeFailure: unknown;
      try {
        await file.close();
      } catch (error) {
        closeFailure = error;
      }
      const joined = joinErrors(writeFailure, closeFailure);
      if (joined !== undefined) throw wrap(`artifact source ${name}`, joined);
    }
  });
}

/**
 * A session stages an artifact only once, omitting a matching guidance path.
 * Check the actual packet because its shared skills are outside the digest.
 */
export async function checkArtifactGuidance(
  packet: string,
  inputs: ReadonlyMap<string, Uint8Array>,
): Promise<void> {
  const sources = [...inputs].filter(([name]) => name.startsWith("skills/"));
  if (sources.length === 0) return;
  const root = await openRoot(packet);
  await closeAfter(root, async () => {
    for (const [name, bytes] of sources) {
      let guidance: Buffer;
      try {
        guidance = await readConfigurationInputBounded(
          root,
          name,
          maxArtifactBytes,
        );
      } catch (cause) {
        if (isNotExist(cause)) continue;
        throw cause;
      }
      if (!sameBytes(guidance, bytes))
        throw new Error(
          `artifact source ${name} conflicts with packet guidance`,
        );
    }
  });
}

/** Reads one bundled fixture by skill and source; undefined when the engine ships none. */
export type FixtureReader = (
  skill: string,
  source: string,
) => Uint8Array | undefined;

/**
 * Verifies the cached declarations against the bank bytes captured in the run
 * digest, and the cached fixtures against the engine's bundled fixtures as
 * they are now. The digest does not cover fixtures, so the staged bytes are
 * proved equal to the bundled bytes here instead.
 */
export function checkArtifactCacheAgreement(
  snapshot: DigestSnapshot,
  subject: PacketTarget,
  configuration: string,
  artifacts: ReadonlyMap<string, ArtifactScenario>,
  readFixture: FixtureReader = (skill, source) =>
    readBundledFixture(skill, source),
  scenarios: readonly string[] = defaultScenarios,
): void {
  if (subject.kind !== "skill") return;
  const bank = snapshot.files.get(subject.bank) ?? new Uint8Array();
  for (const scenario of scenarios) {
    let declarations: ArtifactDeclaration[];
    try {
      declarations = bankArtifactDeclarations(bank, scenario) ?? [];
    } catch (cause) {
      throw wrap(subject.bank, cause);
    }
    const cached = artifacts.get(scenario);
    const cachedDeclarations = cached?.declarations ?? [];
    if (
      cachedDeclarations.length !== declarations.length ||
      !cachedDeclarations.every((d, i) => sameDeclaration(d, declarations[i]!))
    )
      throw new Error(
        `artifact cache ${configuration}/${scenario} declarations do not match the digested bank at ${subject.bank}`,
      );
    for (const declaration of declarations) {
      const rel = bundledFixturePath(subject.name, declaration.source);
      const recorded = readFixture(subject.name, declaration.source);
      const input = cached?.inputs?.get(declaration.source);
      if (
        recorded === undefined ||
        input === undefined ||
        !sameBytes(input, recorded)
      )
        throw new Error(
          `artifact cache ${configuration}/${scenario} does not match the bundled fixture at ${rel}`,
        );
    }
  }
}

/**
 * Builds an artifact lane's postExecution hook. It runs in the private
 * workspace after a successful exit and before cleanup: it keeps the
 * declarations and source bytes, proves the staged sources unchanged, and
 * captures each declared output beside the card with observe's bounds and
 * redaction. The credentials to redact are sampled once from `parentEnv`.
 */
export function artifactCapture(
  resultsDir: string,
  provider: string,
  artifacts: ArtifactScenario,
  stage: ArtifactStage,
  parentEnv: ParentEnv = process.env,
  openDir: RootOpener = openRoot,
): (dir: string) => Promise<void> {
  const inputs = artifacts.inputs ?? emptyInputs;
  const runCapture = createRootedArtifactCapture({
    provider,
    env: parentEnv,
    files: inputs,
    output: resultsDir,
    stageName: provider,
    stage,
    readInput: readConfigurationInputBounded,
    openDir,
  });
  return async (dir) => {
    const captured: CycleArtifactEvidence = {
      declarations: artifacts.declarations,
      inputs: artifacts.inputs,
      proofs: null,
    };
    const proofs: CycleArtifactProof[] = [];
    stage.captureProof = (declaration, record, rawDigest) => {
      proofs.push({
        declaration,
        source_sha256: digest(
          inputs.get(declaration.source) ?? new Uint8Array(),
        ),
        raw_output_sha256: rawDigest,
        file: record.file,
        present: record.present === true,
        bytes: record.bytes,
        sha256: record.sha256,
      });
      captured.proofs = proofs;
    };
    try {
      await runCapture(dir);
    } finally {
      stage.captureProof = undefined;
    }
    await publishMetadata(
      resultsDir,
      cycleArtifactEvidenceName(provider),
      Buffer.from(marshalCycleArtifactEvidence(captured)),
    );
  };
}

/** Per-invocation workspace hooks produced by an artifact lane lifecycle. */
interface ArtifactLaneHooks {
  readonly artifactWrites: string[];
  readonly preExecution: (dir: string) => Promise<void>;
  readonly postExecution?: (dir: string) => Promise<void>;
  readonly verify: (dir: string) => Promise<void>;
}

/**
 * Owns an artifact-bearing lane's state from fixture staging and workspace
 * fingerprinting through output allowlist checks, capture, packet verification,
 * grading capture snapshots, and scorecard claim binding. Generic provider
 * process timing remains with the provider and run modules.
 */
export interface ArtifactLaneLifecycle {
  readonly inputs: ReadonlyMap<string, Uint8Array> | null;
  readonly stage: ArtifactStage | null;
  readonly capture: ((dir: string) => Promise<void>) | null;
  readonly artifactWrites: readonly string[];
  /**
   * Builds one provider invocation's hooks. Setting `captureOutputs: false`
   * keeps immutable fixture inputs staged (for non-capture turns in a
   * multi-turn scenario) while disabling output allowlist checks, capture, and
   * packet-mutation verification for that invocation.
   */
  prepareExecution(options?: {
    captureOutputs?: boolean;
    /** False for a process that resumes a workspace already holding the inputs. */
    stageInputs?: boolean;
  }): ArtifactLaneHooks;
  /** Returns a frozen copy of the captured records for grading, or undefined when no stage exists. */
  snapshotCapture(
    declarations?: readonly ArtifactDeclaration[],
  ): ArtifactStage | undefined;
  /** Binds captured records onto `card` and throws `GraderFailure` on contradicted claims. */
  bindCard(card: Scorecard, captured?: ArtifactStage): void;
}

/** Creates an `ArtifactLaneLifecycle` from inputs, capture stage, and optional post-execution hook. */
export function createArtifactLaneLifecycle(options: {
  inputs?: ReadonlyMap<string, Uint8Array> | null;
  stage?: ArtifactStage | null;
  capture?: ((dir: string) => Promise<void>) | null;
  openDir?: RootOpener;
}): ArtifactLaneLifecycle {
  const inputs = options.inputs ?? null;
  const stage = options.stage ?? null;
  const capture = options.capture ?? null;
  const openDir = options.openDir ?? openRoot;
  const declaredWrites = (stage?.declarations ?? []).map((d) => d.path);

  const snapshotCapture = (
    declarations?: readonly ArtifactDeclaration[],
  ): ArtifactStage | undefined =>
    stage === null
      ? undefined
      : {
          ...stage,
          declarations: declarations ?? stage.declarations,
          records: stage.records.map((record) => ({ ...record })),
        };

  return {
    inputs,
    stage,
    capture,
    artifactWrites: declaredWrites,
    prepareExecution(execOptions = {}): ArtifactLaneHooks {
      const captureOutputs = execOptions.captureOutputs !== false;
      const activeStage = captureOutputs ? stage : null;
      const artifactWrites = activeStage ? [...declaredWrites] : [];
      let snapshot: ReadonlyMap<string, string> = new Map();
      const hooks: ArtifactLaneHooks = {
        artifactWrites,
        preExecution: async (dir) => {
          if (execOptions.stageInputs !== false)
            try {
              await stageArtifactInputs(dir, inputs);
            } catch (cause) {
              throw wrap("stage provider packet", cause);
            }
          if (!activeStage) return;
          try {
            snapshot = await artifactPacketSnapshot(dir, inputs, openDir);
          } catch (cause) {
            throw wrap("snapshot artifact packet", cause);
          }
        },
        verify: async (dir) => {
          if (activeStage)
            await verifyArtifactPacket(dir, inputs, snapshot, openDir);
        },
      };
      if (activeStage) {
        return {
          ...hooks,
          postExecution: async (dir) => {
            await verifyArtifactOutputs(dir, artifactWrites, openDir);
            await capture?.(dir);
          },
        };
      }
      if (captureOutputs && capture) {
        return {
          ...hooks,
          postExecution: capture,
        };
      }
      return hooks;
    },
    snapshotCapture,
    bindCard(card, captured) {
      const target = captured ?? snapshotCapture();
      if (target) bindArtifacts(card, target);
    },
  };
}

/** Marks a claim contradicted by captured artifact evidence. */
export class GraderFailure extends Error {
  readonly kind: FailureKind;

  constructor(kind: FailureKind, cause: Error) {
    super(cause.message, { cause });
    this.name = "GraderFailure";
    this.kind = kind;
  }
}

/**
 * Stores a lane's capture records on its card. A passed claim the records
 * contradict is a grader failure: the evidence does not match the claim,
 * which a re-grade can cure.
 */
export function bindArtifacts(card: Scorecard, stage: ArtifactStage): void {
  card.artifacts = [...stage.records];
  const failure = artifactClaimError(card, stage.declarations, stage.records);
  if (failure) throw new GraderFailure(FailureKind.Grader, failure);
}

/**
 * Builds one capture lane per provider, keyed by provider name, for a
 * scenario that declares outputs. Each lane owns its stage, lifecycle, and
 * byte counter; all share the scenario's declarations and inputs. Captures
 * redact the credentials of `env`, the environment the lanes themselves run on.
 */
export function artifactLanes(
  output: string,
  providers: readonly Provider[],
  scenario: ArtifactScenario | undefined,
  env: ParentEnv,
  openDir: RootOpener = openRoot,
): Map<string, ArtifactLane> {
  const result = new Map<string, ArtifactLane>();
  if (!scenario?.declarations || scenario.declarations.length === 0)
    return result;
  for (const p of providers) {
    const stage: ArtifactStage = {
      declarations: scenario.declarations,
      records: [],
      totalBytes: { value: 0 },
    };
    const capture = artifactCapture(
      output,
      p.name,
      scenario,
      stage,
      env,
      openDir,
    );
    const lifecycle = createArtifactLaneLifecycle({
      inputs: scenario.inputs,
      stage,
      capture,
      openDir,
    });
    result.set(p.name, {
      inputs: scenario.inputs,
      stage,
      capture,
      lifecycle,
    });
  }
  return result;
}
