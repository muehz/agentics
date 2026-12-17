import { isNotExist } from "../platform/fs-error.ts";
import { randomBytes } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  scanBank,
  type AssertionTier,
  type BankSubScenarioChunk,
} from "../bank/structure.ts";
import {
  servedFirstTurn,
  servedScenarioTurns,
  servedTitleMap,
} from "../bank/served.ts";
import {
  declaredScenarioFiles,
  parseSubjectInput,
  sliceSubjectInput,
  subjectInputPacketPath,
  type SubjectInput,
} from "../bank/subject-input.ts";
import {
  activeSubScenariosForTurn,
  renderSubjectBankForTurn,
  type ParsedScenarioTurns,
} from "../bank/subject.ts";
import {
  maxArtifactBytes,
  maxArtifactTotalBytes,
} from "../evidence/artifacts.ts";
import { bankArtifactDeclarations } from "../evidence/schema.ts";
import {
  bankAssertionTiers,
  scenarioBankAssertionEntries,
} from "../evidence/validate.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { compareBytes, quoteDiagnostic } from "../encoding/text.ts";
import { readConfigurationInputBounded } from "../packet/controlled-input.ts";
import { rewritePromptSubScenarios } from "../packet/prompt.ts";
import { portablePacketPath } from "../packet/references.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { maxRawOutputBytes } from "../provider/redaction.ts";
import {
  joinStageErrors,
  openStageParent,
  stageSpelling,
  type OwnedStage,
  type StageParent,
} from "../provider/stage-root.ts";
import {
  stagePacket,
  type StagedPacket,
  type StageOverrides,
} from "../provider/stage.ts";
import { tempDirectory } from "../provider/temp-directory.ts";
import type { ProviderRequest } from "../provider/types.ts";
import {
  declaredSubjectInputLine,
  hiddenSubjectPaths,
  parsePromptRoles,
} from "../reader/coverage.ts";
import { promptIdentity, type PromptIdentity } from "../results/schema.ts";
import { openRoot, type Root } from "../storage/root.ts";
import { bankWorkspaceDeclaration } from "../workspace/schema.ts";
import type { WorkspaceSpec } from "../workspace/types.ts";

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
  /** The bank's declared subject input, or null when the subject's view is derived from the bank. */
  subjectInput: SubjectInput | null;
  /** The blinded bank staged for a single call (or the multi-turn template). */
  subjectBank: Buffer;
  subjectPrompt: Buffer;
  rubric: Buffer;
  /** Original bytes for the reader's required-file check. */
  prompt: Buffer;
  /** Evaluated skill and reference files under `skills/` frozen before launch. */
  guidance: ReadonlyMap<string, Buffer>;
  subject: Required<
    Pick<ProviderRequest, "packetDir" | "promptFile" | "stage">
  >;
  release(): Promise<void>;
}

function subjectRole(
  artifactWrites: readonly string[],
  workspaceMode: boolean,
): Buffer {
  if (workspaceMode) {
    return Buffer.from(
      "You are the evaluation subject. Follow the packet's reading and scenario instructions.\n" +
        "You are running inside a real disposable temporary git repository in the current working directory. " +
        "Execute the scenario directly in this repository using your file and shell tools (creating/editing files, running git commands, test runners, and local CLI tools). " +
        "Do not access files outside the current working directory, configure remotes, or contact external networks. " +
        "Return the task results themselves with real observed evidence (actual file paths, diffs, commit hashes, and command outputs), grouped by the listed sub-scenario ids when present. " +
        "Never fabricate unobserved hashes, diffs, or command outputs. " +
        "Leave scoring and evaluation judgments to the grader.\n\n",
    );
  }
  if (artifactWrites.length > 0) {
    return Buffer.from(
      "You are the evaluation subject. Follow the packet's reading and scenario instructions.\n" +
        `This scenario requires writing declared output artifact files on disk in the current working directory at these exact paths: ${artifactWrites.join(", ")}. ` +
        "Create those files on disk with the exact required contents using your file-writing tool (describing or quoting them in prose does not create the captured artifacts). " +
        "Do not modify any other file; for any other file changes or external service calls, do not apply them on disk and instead provide the complete proposed contents, diffs, or exact commands in your response, clearly labeled as proposed or simulated.\n" +
        "Return the task results themselves with supporting evidence, grouped by the listed sub-scenario ids when present. " +
        "For interactive cases, include the actual responses you would give at each turn. " +
        "Leave scoring and evaluation judgments to the grader.\n\n",
    );
  }
  return Buffer.from(
    "You are the evaluation subject. Follow the packet's reading and scenario instructions.\n" +
      "You are running in read-only mode: do not modify files on disk or call external services. " +
      "Return the task results themselves with supporting evidence, grouped by the listed sub-scenario ids when present: " +
      "include complete verbatim file contents, exact target paths or diffs, and exact CLI commands whenever the scenario asks to create, edit, delete, or run them. " +
      "For interactive cases, include the actual responses you would give at each turn. " +
      "Label simulated service results and distinguish proposed or simulated actions from live disk or service mutations. " +
      "Leave scoring and evaluation judgments to the grader.\n\n",
  );
}
const subjectPromptName = "subject.md";

// Keep the frozen packet readable by its existing consumers. Strip the legacy
// evaluator, rubric, and grading-harness instructions from the subject's private copy.
function subjectInstructions(
  prompt: Buffer,
  hasArtifacts: boolean,
  multiTurn = false,
): Buffer {
  const content = prompt.toString("latin1");
  let task = content
    // Before the evaluator framing, which is matched at the start of the prompt.
    .replace(new RegExp(`^${declaredSubjectInputLine}\r?\n`), "")
    .replace(
      /^You are (?:a READ-ONLY|an) evaluator for the Agentics [^\r\n]+? skill\. (?:Do NOT modify any files\.(?:[ \t]*\r?\n)?)?/,
      "",
    )
    .replace(
      /^Provider: exactly one of[^\r\n]*\r?\nModel: the model you are running as[^\r\n]*\r?\n/m,
      "",
    )
    .replace(/^Rubric: [^\r\n]*\r?\n/gm, "")
    .replace(/^Grading runner: [^\r\n]*\r?\n/gm, "")
    .replace(
      /the pinned scenario bank, and the rubric\. Read the target, the pinned scenario bank, and the rubric\./g,
      "and the pinned scenario bank. Read the target and the pinned scenario bank.",
    )
    .replace(
      /The packet holds the pinned scenario bank and grading harness\. Read the bank and rubric\./g,
      "The packet holds the pinned scenario bank. Read the pinned scenario bank.",
    )
    .replace(/ - score the skill's guidance, not tool availability\./, ".")
    .replace(/ Cover each in the rubric scores and narrative evidence\./, "")
    .replace(
      /^If the named heading declares an Assertions: inventory,[\s\S]*?Scores cover the whole heading\.\r?\n/m,
      "",
    )
    .replace(
      /^Return exactly one JSON object, with no code fence[\s\S]*?^Costs are launcher-owned:[^\r\n]*\r?\n/m,
      "",
    );
  if (multiTurn) {
    task = task.replace(
      /\s*\(role-play both the skill-driven operator and a plausible user if the skill is interactive\)/g,
      "",
    );
  }
  if (hasArtifacts) {
    task = task
      .replace(/Do NOT modify any files\.(?:[ \t]*\r?\n)?/g, "")
      .replace(
        /Do not edit files or call external\r?\nservices\./g,
        "Do not call external services.",
      );
  }
  return Buffer.from(task, "latin1");
}

// The category description states what the category tests for, and a roster
// title can name the verdict. This is applied to the staged `prompt.md` as
// well as the framed prompt, because a subject can read its packet directory.
function blindPrompt(
  prompt: Buffer,
  titles: ReadonlyMap<string, string>,
  declared: boolean,
): Buffer {
  const original = decodeByteString(prompt);
  // The packet reader needs to know not to strip a declared bank file.
  const marked = declared
    ? `${declaredSubjectInputLine}\n${original}`
    : original;
  const text = marked
    .replace(/^Scenario category: [^\r\n]*\r?\n/m, "")
    .replace(
      /^(- s\d+: )([^\r\n]+)$/gm,
      (_, prefix: string, title: string) =>
        prefix + (titles.get(title) ?? title),
    );
  return text === original ? prompt : Buffer.from(encodeByteString(text));
}

async function blindStagedSubjectDir(
  dir: string,
  promptText: string,
  subjectBank: Buffer,
): Promise<void> {
  const roles = parsePromptRoles(promptText);
  const hidden = hiddenSubjectPaths(roles);
  for (const rel of hidden) {
    try {
      portablePacketPath(rel);
    } catch {
      continue;
    }
    await rm(nodeFsPath(join(dir, ...rel.split("/"))), { force: true });
  }
  await writeFile(nodeFsPath(join(dir, "_eval", "bank.md")), subjectBank);
  if (roles.bank !== null && roles.bank !== "_eval/bank.md") {
    try {
      portablePacketPath(roles.bank);
      const bankFile = nodeFsPath(join(dir, ...roles.bank.split("/")));
      const root = await openRoot(dir);
      let exists = false;
      try {
        exists = (await root.lstat(roles.bank)).isFile();
      } catch {
        exists = false;
      } finally {
        await root.close();
      }
      if (exists) await writeFile(bankFile, subjectBank);
    } catch {
      // Leave invalid paths untouched so the reader refuses them as usual.
    }
  }
}

/** Writes files a case supplies into a private subject stage that does not hold them yet. */
async function writeSuppliedFiles(
  dir: string,
  files: ReadonlyMap<string, string>,
): Promise<void> {
  for (const [rel, content] of files) {
    const target = join(dir, ...rel.split("/"));
    await mkdir(nodeFsPath(dirname(target)), { recursive: true, mode: 0o700 });
    await writeFile(nodeFsPath(target), encodeByteString(content), {
      flag: "wx",
      mode: 0o600,
    });
  }
}

/**
 * Renders the multi-turn framing and verbatim prior conversation history
 * appended to a turn's `subject.md`.
 */
export function formatTurnContextPrompt(
  turnNumber: number,
  priorResponses: readonly { turnNumber: number; response: string }[],
  activeSubLabels: readonly string[] = [],
): Buffer {
  const scopeNote =
    activeSubLabels.length > 0
      ? ` Active sub-scenarios for Turn ${turnNumber}: ${activeSubLabels.join(", ")}.`
      : "";
  if (turnNumber <= 1 || priorResponses.length === 0) {
    return Buffer.from(
      `\nMulti-turn evaluation — Turn ${turnNumber}:${scopeNote} Respond ONLY to Turn ${turnNumber} using the fixture facts currently supplied in the scenario bank. Do NOT invent, anticipate, or simulate later user turns; later user turns will be delivered in subsequent calls after your response.\n`,
      "utf8",
    );
  }
  const history = priorResponses
    .map(
      ({ turnNumber: prior, response }) =>
        `### Turn ${prior} — Your verbatim response\n\n${response}`,
    )
    .join("\n\n");
  return Buffer.from(
    `\nMulti-turn evaluation — Turn ${turnNumber}:${scopeNote} Below is the verbatim conversation history from your previous turns. Respond ONLY to Turn ${turnNumber} in the scenario bank, building on your prior responses and the fixture facts now supplied up through Turn ${turnNumber}. Do NOT invent, anticipate, or simulate later user turns.\n\n## Prior conversation transcript\n\n${history}\n`,
    "utf8",
  );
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

async function readInputs(dir: string) {
  const root = await openRoot(dir);
  const read = (name: string) =>
    readConfigurationInputBounded(root, name, maxRawOutputBytes);
  try {
    const prompt = await read("prompt.md");
    const bank = await read("_eval/bank.md");
    const rubric = await read("_eval/rubric.md");
    let subjectInput: SubjectInput | null = null;
    try {
      subjectInput = parseSubjectInput(
        decodeByteString(await read(subjectInputPacketPath)),
      );
    } catch (cause) {
      if (!isNotExist(cause)) throw cause;
    }
    const guidance = new Map<string, Buffer>();
    await readGuidanceTree(root, "skills", guidance, { total: 0 });
    return { prompt, bank, rubric, subjectInput, guidance };
  } finally {
    await root.close();
  }
}

async function writeSubjectPrompt(
  owner: OwnedStage,
  prompt: Buffer,
  artifactWrites: readonly string[],
  options: {
    multiTurn?: boolean;
    turnContext?: Buffer;
    workspaceMode?: boolean;
  } = {},
): Promise<void> {
  const destination = await owner.openDestination();
  const failures: unknown[] = [];
  try {
    const output = await destination.createExclusive(subjectPromptName, 0o600);
    const workspaceMode = options.workspaceMode ?? false;
    const data = Buffer.concat([
      subjectRole(artifactWrites, workspaceMode),
      subjectInstructions(
        prompt,
        artifactWrites.length > 0 || workspaceMode,
        options.multiTurn ?? false,
      ),
      ...(options.turnContext ? [options.turnContext] : []),
    ]);
    for (let offset = 0; offset < data.length;) {
      const chunk = offset === 0 ? data : data.subarray(offset);
      const { bytesWritten, error } = await output.write(chunk);
      if (error != null) throw error;
      if (bytesWritten <= 0) throw new Error("short write");
      offset += bytesWritten;
    }
    await output.close();
    await destination.verify();
  } catch (cause) {
    failures.push(cause);
  }
  // The destination closes any output still open when a write fails.
  try {
    await destination.close();
  } catch (cause) {
    failures.push(cause);
  }
  if (failures.length) throw joinStageErrors(failures);
}

/**
 * Pins the subject workspace and retains the grading bytes independently of its lifetime.
 * `staging` replaces how the packet is read and where its stages are created; the framed
 * prompt uses the same parent opener as the packet.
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
  let promptParent: StageParent | undefined;
  let promptStage: OwnedStage | undefined;
  // The provider releases an acquired stage, and the lane covers failures before acquisition.
  let released: Promise<void> | undefined;
  const release = () =>
    (released ??= (async () => {
      const failures: unknown[] = [];
      for (const cleanup of [
        () => staged.release(),
        () => promptStage?.removeOwnedTree(),
        () => promptParent?.close(),
      ]) {
        try {
          await cleanup();
        } catch (cause) {
          failures.push(cause);
        }
      }
      if (failures.length) throw joinStageErrors(failures);
    })());
  try {
    const inputs = await readInputs(staged.dir);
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
    const assertionTiers = bankAssertionTiers(rawEntries);
    const hasDeclaredInventory = rawEntries !== null;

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

    // Blind the private staged subject workspace in place while keeping the
    // full unstripped bank and rubric frozen in memory exclusively for grading.
    const bankText = decodeByteString(inputs.bank);
    const parsedTurns = servedScenarioTurns(
      bankText,
      identity.scenario,
      inputs.subjectInput,
    );
    const isMultiTurn = parsedTurns !== null && parsedTurns.maxTurns >= 2;
    const subjectBank = Buffer.from(
      encodeByteString(
        servedFirstTurn(bankText, identity.scenario, inputs.subjectInput),
      ),
    );
    const subjectPrompt = blindPrompt(
      inputs.prompt,
      servedTitleMap(bankText, identity.scenario, inputs.subjectInput),
      inputs.subjectInput !== null,
    );
    if (subjectPrompt !== inputs.prompt)
      await writeFile(nodeFsPath(join(staged.dir, "prompt.md")), subjectPrompt);
    await blindStagedSubjectDir(
      staged.dir,
      decodeByteString(inputs.prompt),
      subjectBank,
    );
    if (inputs.subjectInput !== null)
      await writeSuppliedFiles(
        staged.dir,
        declaredScenarioFiles(inputs.subjectInput, identity.scenario, 1),
      );

    // The framed prompt has its own stage and is outside the evaluated workspace.
    const temporary = await tempDirectory();
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    const name =
      "agentics-evals-stage-" +
      Array.from(randomBytes(26), (byte) => alphabet[byte & 31]).join("");
    promptParent = await (staging.openParent ?? openStageParent)(temporary);
    promptStage = await promptParent.createDirectoryExclusive(name);
    await writeSubjectPrompt(promptStage, subjectPrompt, declaredArtifacts, {
      multiTurn: isMultiTurn,
      workspaceMode: workspace !== null,
    });
    const promptFile = stageSpelling(temporary, `${name}/${subjectPromptName}`);
    return {
      ...inputs,
      subjectBank,
      subjectPrompt,
      identity,
      inventory,
      assertionTiers,
      hasDeclaredInventory,
      workspace,
      subject: {
        packetDir: staged.dir,
        promptFile,
        stage: async () => ({ dir: staged.dir, release }),
      },
      release,
    };
  } catch (cause) {
    try {
      await release();
    } catch (cleanup) {
      throw joinStageErrors([cause, cleanup]);
    }
    throw cause;
  }
}

/**
 * Stages an isolated private workspace for one sub-scenario chunk from an
 * already-frozen packet directory. Replaces `prompt.md`, `_eval/bank.md`, and
 * (when a legacy packet names a separate pinned bank path) that bank file in
 * the chunk's private copy without mutating the source packet or violating
 * symlink/staging boundaries.
 */
export async function prepareChunkGradingInput(
  frozenPacketDir: string,
  fullFrozen: FrozenGradingInput,
  chunk: BankSubScenarioChunk,
  staging: StageOverrides = {},
): Promise<FrozenGradingInput> {
  const chunkBank = Buffer.from(encodeByteString(chunk.bankText));
  const chunkInput =
    fullFrozen.subjectInput &&
    sliceSubjectInput(
      fullFrozen.subjectInput,
      fullFrozen.identity.scenario,
      chunk.subScenarios.map((sub) => sub.index),
    );
  const chunkSubjectBank = Buffer.from(
    encodeByteString(
      servedFirstTurn(chunk.bankText, fullFrozen.identity.scenario, chunkInput),
    ),
  );
  const chunkPromptText = rewritePromptSubScenarios(
    decodeByteString(fullFrozen.prompt),
    chunk.subScenarios,
    chunk.includesLeadSlot,
    { chunkIndex: chunk.chunkIndex, chunkCount: chunk.chunkCount },
  );
  const chunkPrompt = Buffer.from(encodeByteString(chunkPromptText));
  const subjectPrompt = blindPrompt(
    chunkPrompt,
    servedTitleMap(chunk.bankText, fullFrozen.identity.scenario, chunkInput),
    chunkInput !== null,
  );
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
  const chunkAssertionTiers =
    fullFrozen.assertionTiers !== null
      ? new Map(
          [...chunkInventory.keys()].map((id) => [
            id,
            fullFrozen.assertionTiers!.get(id) ?? "must",
          ]),
        )
      : bankAssertionTiers(rawChunkEntries);

  const roles = parsePromptRoles(chunkPromptText);
  const fileOverrides = new Map<string, Uint8Array>([
    ["prompt.md", subjectPrompt],
    ["_eval/bank.md", chunkSubjectBank],
  ]);
  if (roles.bank !== null && roles.bank !== "_eval/bank.md") {
    try {
      portablePacketPath(roles.bank);
      fileOverrides.set(roles.bank, chunkSubjectBank);
    } catch {
      // Leave invalid paths untouched so the reader refuses them as usual.
    }
  }
  // The frozen packet holds every case's files; a chunk gets only its own.
  const omitFiles = new Set([
    ...hiddenSubjectPaths(roles),
    ...(fullFrozen.subjectInput
      ? declaredScenarioFiles(
          fullFrozen.subjectInput,
          fullFrozen.identity.scenario,
          Infinity,
        ).keys()
      : []),
  ]);

  const staged = await stagePacket(frozenPacketDir, {
    ...staging,
    fileOverrides,
    omitFiles,
  });
  let promptParent: StageParent | undefined;
  let promptStage: OwnedStage | undefined;
  let released: Promise<void> | undefined;
  const release = () =>
    (released ??= (async () => {
      const failures: unknown[] = [];
      for (const cleanup of [
        () => staged.release(),
        () => promptStage?.removeOwnedTree(),
        () => promptParent?.close(),
      ]) {
        try {
          await cleanup();
        } catch (cause) {
          failures.push(cause);
        }
      }
      if (failures.length) throw joinStageErrors(failures);
    })());

  try {
    if (chunkInput)
      await writeSuppliedFiles(
        staged.dir,
        declaredScenarioFiles(chunkInput, fullFrozen.identity.scenario, 1),
      );
    const temporary = await tempDirectory();
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    const name =
      "agentics-evals-stage-" +
      Array.from(randomBytes(26), (byte) => alphabet[byte & 31]).join("");
    promptParent = await (staging.openParent ?? openStageParent)(temporary);
    promptStage = await promptParent.createDirectoryExclusive(name);
    await writeSubjectPrompt(promptStage, subjectPrompt, []);
    const promptFile = stageSpelling(temporary, `${name}/${subjectPromptName}`);
    return {
      identity: fullFrozen.identity,
      inventory: chunkInventory,
      assertionTiers: chunkAssertionTiers,
      hasDeclaredInventory: rawChunkEntries !== null,
      workspace: null,
      bank: chunkBank,
      subjectInput: chunkInput,
      subjectBank: chunkSubjectBank,
      subjectPrompt,
      rubric: fullFrozen.rubric,
      prompt: chunkPrompt,
      guidance: fullFrozen.guidance,
      subject: {
        packetDir: staged.dir,
        promptFile,
        stage: async () => ({ dir: staged.dir, release }),
      },
      release,
    };
  } catch (cause) {
    try {
      await release();
    } catch (cleanup) {
      throw joinStageErrors([cause, cleanup]);
    }
    throw cause;
  }
}

/**
 * Extracts the ordered 1-based original `###` sub-scenario indices (`s1`, `s4`,
 * ...) listed under `Sub-scenarios under this heading:` in `promptText`, skipping
 * any `s0` lead entry. Used so chunked multi-turn framing preserves original
 * heading indices (e.g. `s4, s5, s6` in chunk 2) instead of renumbering to `s1..s3`.
 */
function parsePromptSubScenarioIndices(promptText: string): number[] {
  const lines = promptText.split("\n");
  const headerIdx = lines.findIndex(
    (raw) => raw.replace(/\r+$/, "") === "Sub-scenarios under this heading:",
  );
  if (headerIdx === -1) return [];
  const indices: number[] = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const clean = lines[i]!.replace(/\r+$/, "");
    const m = /^- s(\d+): /.exec(clean);
    if (m === null) break;
    const n = Number(m[1]);
    if (n >= 1) indices.push(n);
  }
  return indices;
}

/**
 * Stages a fresh, isolated, blinded subject workspace for Turn `turnNumber`
 * (1-based) of a multi-turn scenario from an already-frozen packet template.
 *
 * - `_eval/bank.md` (and any separate legacy `Pinned scenario bank:` path)
 *   contains ONLY setup/fixture facts and Turns `1..turnNumber` (never future
 *   turns, later fixtures, assertions, expected answers, or failure modes).
 * - `_eval/rubric.md` (and any non-owned legacy `Rubric:` path) is omitted.
 * - `subject.md` carries Turn `turnNumber` framing and verbatim prior subject
 *   responses from Turns `1..turnNumber - 1`.
 */
export async function prepareTurnGradingInput(params: {
  templatePacketDir: string;
  fullFrozen: FrozenGradingInput;
  parsedTurns: ParsedScenarioTurns;
  turnNumber: number;
  priorResponses: readonly { turnNumber: number; response: string }[];
  artifactWrites: readonly string[];
  staging?: StageOverrides;
}): Promise<{
  subject: Required<
    Pick<ProviderRequest, "packetDir" | "promptFile" | "stage">
  >;
  prompt: Buffer;
  subjectBank: Buffer;
  release(): Promise<void>;
}> {
  const {
    templatePacketDir,
    fullFrozen,
    parsedTurns,
    turnNumber,
    priorResponses,
    artifactWrites,
    staging = {},
  } = params;

  const turnBank = Buffer.from(
    encodeByteString(renderSubjectBankForTurn(parsedTurns, turnNumber)),
  );
  const promptText = decodeByteString(fullFrozen.prompt);
  const roles = parsePromptRoles(promptText);
  const fileOverrides = new Map<string, Uint8Array>([
    ["_eval/bank.md", turnBank],
  ]);
  if (roles.bank !== null && roles.bank !== "_eval/bank.md") {
    try {
      portablePacketPath(roles.bank);
      fileOverrides.set(roles.bank, turnBank);
    } catch {
      // Leave invalid paths untouched so the reader refuses them as usual.
    }
  }
  const omitFiles = hiddenSubjectPaths(roles);

  const staged = await stagePacket(templatePacketDir, {
    ...staging,
    fileOverrides,
    omitFiles,
  });
  let promptParent: StageParent | undefined;
  let promptStage: OwnedStage | undefined;
  let released: Promise<void> | undefined;
  const release = () =>
    (released ??= (async () => {
      const failures: unknown[] = [];
      for (const cleanup of [
        () => staged.release(),
        () => promptStage?.removeOwnedTree(),
        () => promptParent?.close(),
      ]) {
        try {
          await cleanup();
        } catch (cause) {
          failures.push(cause);
        }
      }
      if (failures.length) throw joinStageErrors(failures);
    })());

  try {
    if (fullFrozen.subjectInput) {
      // The template already holds the first turn's files.
      const { scenario } = fullFrozen.identity;
      const first = declaredScenarioFiles(fullFrozen.subjectInput, scenario, 1);
      const later = declaredScenarioFiles(
        fullFrozen.subjectInput,
        scenario,
        turnNumber,
      );
      for (const path of first.keys()) later.delete(path);
      await writeSuppliedFiles(staged.dir, later);
    }
    const activeSubIndices = activeSubScenariosForTurn(parsedTurns, turnNumber);
    const originalSubIndices = parsePromptSubScenarioIndices(promptText);
    const activeSubLabels =
      parsedTurns.units.length > 1
        ? activeSubIndices.map((idx) =>
            idx === 0 ? "s0" : `s${originalSubIndices[idx - 1] ?? idx}`,
          )
        : [];
    const turnContext = formatTurnContextPrompt(
      turnNumber,
      priorResponses,
      activeSubLabels,
    );

    const temporary = await tempDirectory();
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    const name =
      "agentics-evals-stage-" +
      Array.from(randomBytes(26), (byte) => alphabet[byte & 31]).join("");
    promptParent = await (staging.openParent ?? openStageParent)(temporary);
    promptStage = await promptParent.createDirectoryExclusive(name);
    await writeSubjectPrompt(
      promptStage,
      fullFrozen.subjectPrompt,
      artifactWrites,
      {
        multiTurn: true,
        turnContext,
        workspaceMode: fullFrozen.workspace !== null,
      },
    );
    const promptFile = stageSpelling(temporary, `${name}/${subjectPromptName}`);
    return {
      subject: {
        packetDir: staged.dir,
        promptFile,
        stage: async () => ({ dir: staged.dir, release }),
      },
      prompt: fullFrozen.prompt,
      subjectBank: turnBank,
      release,
    };
  } catch (cause) {
    try {
      await release();
    } catch (cleanup) {
      throw joinStageErrors([cause, cleanup]);
    }
    throw cause;
  }
}
