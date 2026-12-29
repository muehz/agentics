import { isNotExist } from "../platform/fs-error.ts";
import { scanBank, type AssertionTier } from "../bank/structure.ts";
import type { BankSubScenarioChunk } from "../bank/structure.ts";
import {
  parseSubjectInput,
  sliceSubjectInput,
  subjectInputPacketPath,
  type SubjectInput,
} from "../bank/subject-input.ts";
import {
  maxArtifactBytes,
  maxArtifactTotalBytes,
} from "../evidence/artifacts.ts";
import { bankArtifactDeclarations } from "../evidence/schema.ts";
import {
  digest,
  bankAssertionTiers,
  scenarioBankAssertionEntries,
} from "../evidence/validate.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { compareBytes, quoteDiagnostic } from "../encoding/text.ts";
import { readConfigurationInputBounded } from "../packet/controlled-input.ts";
import { rewritePromptSubScenarios } from "../packet/prompt.ts";
import { maxRawOutputBytes } from "../provider/redaction.ts";
import { joinStageErrors } from "../provider/stage-root.ts";
import {
  stagePacket,
  type StagedPacket,
  type StageOverrides,
} from "../provider/stage.ts";
import { promptIdentity, type PromptIdentity } from "../results/schema.ts";
import { openRoot, type Root } from "../storage/root.ts";
import { bankWorkspaceDeclaration } from "../workspace/schema.ts";
import type { WorkspaceSpec } from "../workspace/types.ts";

/**
 * One lane's or chunk's evaluation inputs, read from the packet before any
 * provider starts. Nothing here is staged for the subject: a conversation gets
 * its own directory holding only `guidance`, and its messages come from
 * `bank` or `subjectInput`.
 */
export interface FrozenGradingInput {
  identity: Omit<PromptIdentity, "ok">;
  inventory: ReadonlyMap<string, string>;
  /** Engine-owned assertion tiers when the scenario declares any explicit tier tag, else null. */
  assertionTiers: ReadonlyMap<string, AssertionTier> | null;
  /** True when the bank declared an `Assertions:` inventory for this scenario. */
  hasDeclaredInventory: boolean;
  /** Parsed `Workspace:` declaration when the scenario opts into disposable temp-repo execution. */
  workspace: WorkspaceSpec | null;
  bank: Buffer;
  /** The bank's declared subject input, or null when the subject's messages are derived from the bank. */
  subjectInput: SubjectInput | null;
  /** Exact declared input bytes before case slicing or parsing. Absent for workspace smoke. */
  subjectInputBytes?: Buffer;
  /** Exact declared input file before case slicing or parsing. Absent for workspace smoke. */
  inputDigest?: string;
  rubric: Buffer;
  prompt: Buffer;
  /** Evaluated skill and reference files under `skills/`, for the subject and the grader. */
  guidance: ReadonlyMap<string, Buffer>;
}

async function readGuidanceTree(
  root: Root,
  prefix: string,
  out: Map<string, Buffer>,
  budget: { total: number },
): Promise<void> {
  let entries: readonly { name: string; isDirectory: boolean }[];
  try {
    const info = await root.lstat(prefix);
    if (!info.isDirectory() || info.isSymbolicLink()) return;
    entries = await root.readDir(prefix);
  } catch {
    return;
  }
  const sorted = [...entries].sort((a, b) => compareBytes(a.name, b.name));
  for (const entry of sorted) {
    const rel = `${prefix}/${entry.name}`;
    let info;
    try {
      info = await root.lstat(rel);
    } catch {
      continue;
    }
    if (info.isSymbolicLink() || info.isIrregular()) continue;
    if (info.isDirectory()) {
      await readGuidanceTree(root, rel, out, budget);
      continue;
    }
    if (!info.isFile()) continue;
    const data = await readConfigurationInputBounded(
      root,
      rel,
      maxArtifactBytes,
    );
    budget.total += data.length;
    if (budget.total > maxArtifactTotalBytes)
      throw new Error(
        `evaluated guidance under skills/ exceeds ${maxArtifactTotalBytes}-byte total limit`,
      );
    out.set(rel, data);
  }
}

/** Reads the guidance available to the subject from a packet root. */
export async function readPacketGuidance(
  root: Root,
): Promise<Map<string, Buffer>> {
  const guidance = new Map<string, Buffer>();
  await readGuidanceTree(root, "skills", guidance, { total: 0 });
  return guidance;
}

async function readInputs(dir: string) {
  const root = await openRoot(dir);
  const read = (name: string) =>
    readConfigurationInputBounded(root, name, maxRawOutputBytes);
  try {
    const prompt = await read("prompt.md");
    const bank = await read("_eval/bank.md");
    const rubric = await read("_eval/rubric.md");
    let subjectInput: SubjectInput | null = null;
    let subjectInputBytes: Buffer | undefined;
    let inputDigest: string | undefined;
    try {
      const declared = await read(subjectInputPacketPath);
      subjectInputBytes = declared;
      inputDigest = digest(declared);
      subjectInput = parseSubjectInput(decodeByteString(declared));
    } catch (cause) {
      if (!isNotExist(cause)) throw cause;
    }
    const guidance = await readPacketGuidance(root);
    return {
      prompt,
      bank,
      rubric,
      subjectInput,
      subjectInputBytes,
      inputDigest,
      guidance,
    };
  } finally {
    await root.close();
  }
}

/**
 * Reads a packet into memory through a private stage, which is released before
 * this returns. `staging` replaces how the packet is read and where the stage
 * is created.
 */
export async function prepareGradingInput(
  packetDir: string,
  stage: (
    packetDir: string,
    overrides?: StageOverrides,
  ) => Promise<StagedPacket> = stagePacket,
  staging: StageOverrides = {},
  artifactWrites?: readonly string[],
): Promise<FrozenGradingInput> {
  const staged = await stage(packetDir, staging);
  let inputs: Awaited<ReturnType<typeof readInputs>>;
  try {
    inputs = await readInputs(staged.dir);
  } catch (cause) {
    try {
      await staged.release();
    } catch (cleanup) {
      throw joinStageErrors([cause, cleanup]);
    }
    throw cause;
  }
  await staged.release();

  const { ok, ...identity } = promptIdentity(inputs.prompt);
  if (!ok) throw new Error("prompt.md: missing asset or scenario identity");
  const lines = scanBank(decodeByteString(inputs.bank), {
    carriageReturns: "all-trailing",
  });
  if (
    !lines.some(
      (line) => line.kind === "section" && line.name === identity.scenario,
    )
  )
    throw new Error(
      `_eval/bank.md: missing scenario ${quoteDiagnostic(identity.scenario)}`,
    );
  const rawEntries = scenarioBankAssertionEntries(
    inputs.bank,
    identity.scenario,
    true,
  );
  const inventory = new Map<string, string>();
  if (rawEntries !== null) {
    for (const [id, entry] of rawEntries) inventory.set(id, entry.text);
  }

  const declaredArtifacts =
    artifactWrites ??
    bankArtifactDeclarations(inputs.bank, identity.scenario)?.map(
      (d) => d.path,
    ) ??
    [];
  const workspace = bankWorkspaceDeclaration(inputs.bank, identity.scenario);
  if (declaredArtifacts.length > 0 && workspace !== null) {
    throw new Error(
      `_eval/bank.md: scenario ${quoteDiagnostic(identity.scenario)} declares both Artifacts: and Workspace:; choose one execution mode`,
    );
  }

  return {
    ...inputs,
    identity,
    inventory,
    assertionTiers: bankAssertionTiers(rawEntries),
    hasDeclaredInventory: rawEntries !== null,
    workspace,
  };
}

/** Narrows a lane's inputs to one chunk of the scenario's `###` cases. */
export function prepareChunkGradingInput(
  fullFrozen: FrozenGradingInput,
  chunk: BankSubScenarioChunk,
): FrozenGradingInput {
  const chunkBank = Buffer.from(encodeByteString(chunk.bankText));
  const rawChunkEntries = scenarioBankAssertionEntries(
    chunkBank,
    fullFrozen.identity.scenario,
    true,
  );
  const chunkInventory = new Map<string, string>();
  if (rawChunkEntries !== null) {
    for (const [id, entry] of rawChunkEntries)
      chunkInventory.set(id, entry.text);
  }
  return {
    identity: fullFrozen.identity,
    inventory: chunkInventory,
    assertionTiers:
      fullFrozen.assertionTiers !== null
        ? new Map(
            [...chunkInventory.keys()].map((id) => [
              id,
              fullFrozen.assertionTiers!.get(id) ?? "must",
            ]),
          )
        : bankAssertionTiers(rawChunkEntries),
    hasDeclaredInventory: rawChunkEntries !== null,
    workspace: null,
    bank: chunkBank,
    ...(fullFrozen.subjectInputBytes !== undefined && {
      subjectInputBytes: fullFrozen.subjectInputBytes,
    }),
    inputDigest: fullFrozen.inputDigest,
    subjectInput:
      fullFrozen.subjectInput &&
      sliceSubjectInput(
        fullFrozen.subjectInput,
        fullFrozen.identity.scenario,
        chunk.subScenarios.map((sub) => sub.index),
      ),
    rubric: fullFrozen.rubric,
    prompt: Buffer.from(
      encodeByteString(
        rewritePromptSubScenarios(
          decodeByteString(fullFrozen.prompt),
          chunk.subScenarios,
          chunk.includesLeadSlot,
          { chunkIndex: chunk.chunkIndex, chunkCount: chunk.chunkCount },
        ),
      ),
    ),
    guidance: fullFrozen.guidance,
  };
}
