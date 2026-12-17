import {
  subjectInputPacketPath,
  subjectInputPath,
} from "../bank/subject-input.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import fs from "node:fs/promises";
import path from "node:path";
import { openRoot, type Root, type RootedFile } from "../storage/root.ts";
import { publishFile } from "../storage/publication.ts";
import { mkdirAll } from "../storage/directories.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { compareBytes, quoteDiagnostic } from "../encoding/text.ts";
import { catalog } from "./catalog.ts";
import {
  cachedReadRoot,
  writePacketFiles,
  type LinkFile,
  type PublishedIndex,
} from "./batch-write.ts";
import { bankHasHeading, bankHasLeadText, bankSubScenarios } from "./bank.ts";
import { references, sharedSkillReferencePrefix } from "./references.ts";
import { dir } from "./slash-path.ts";
import { renderPrompt, crossSkillNote } from "./prompt.ts";
import {
  RUBRIC_FILE,
  SKILL_RUNNER_FILE,
  skillTarget,
  validateName,
} from "./target.ts";
import {
  openPacketInput,
  openPacketFile,
  readLegacyPacketFile,
  resolveLegacyInput,
} from "./root.ts";

interface LegacyOptions {
  catalog?: typeof catalog;
  beforeCopy?: () => void | Promise<void>;
}

const GRADER_INPUT_DIR = "_eval";
const BANK_ALIAS = "bank.md";
const RUBRIC_ALIAS = "rubric.md";
const SUBJECT_INPUT_ALIAS = subjectInputPacketPath.slice(
  GRADER_INPUT_DIR.length + 1,
);

const outputPathKey = (rel: string) => rel.toUpperCase();

/** Reads the subject input a bank declares, or undefined when it declares none. */
async function readSubjectInput(
  root: Root,
  bank: string,
): Promise<Buffer | undefined> {
  const rel = subjectInputPath(bank);
  try {
    await resolveLegacyInput(root, rel);
  } catch (cause) {
    if (isNotExist(cause)) return undefined;
    throw cause;
  }
  return readLegacyPacketFile(root, rel);
}

async function closeIgnored(handle: { close(): Promise<void> }): Promise<void> {
  try {
    await handle.close();
  } catch {
    /* Close errors do not replace the read result. */
  }
}
function prefixed(rel: string, cause: unknown): Error {
  return new Error(
    `${rel}: ${cause instanceof Error ? cause.message : String(cause)}`,
    { cause },
  );
}

/** Collects lexical packet names breadth-first, borrowing the root and reading each discovered descriptor once. */
export async function collectFiles(
  root: Root,
  target: string,
  bank: string,
  depth: number,
): Promise<string[]> {
  const queue = [target, bank, RUBRIC_FILE, SKILL_RUNNER_FILE].map((rel) => ({
    rel,
    depth: 0,
  }));
  const ownedPrefix = `${dir(target)}/`;
  const seen = new Set<string>();
  const expanded = new Set<string>();
  const order: string[] = [];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const item = queue[cursor]!;
    if (/[*?]/.test(item.rel)) continue;
    const owned = item.rel === target || item.rel.startsWith(ownedPrefix);
    const sharedLeafPrefix =
      item.depth === depth && depth >= 2
        ? sharedSkillReferencePrefix(item.rel, owned)
        : null;
    const alreadyStaged = seen.has(item.rel);
    if (
      alreadyStaged &&
      (item.depth === 0 ||
        expanded.has(item.rel) ||
        !item.rel.endsWith(".md") ||
        (item.depth >= depth && sharedLeafPrefix === null))
    )
      continue;
    let resolved: string;
    try {
      resolved = await resolveLegacyInput(root, item.rel);
    } catch (cause) {
      if (isNotExist(cause)) continue;
      throw cause;
    }
    let file: RootedFile;
    try {
      file = await openPacketInput(root, resolved);
    } catch (cause) {
      if (isNotExist(cause)) continue;
      throw prefixed(item.rel, cause);
    }
    try {
      let info;
      try {
        info = await file.stat();
      } catch (cause) {
        throw prefixed(item.rel, cause);
      }
      if (info.isDirectory()) continue;
      if (!info.isFile()) throw new Error(`${item.rel}: not a regular file`);
      if (!alreadyStaged) {
        seen.add(item.rel);
        order.push(item.rel);
      }
      // Keep the bank and rubric from seeding discovery at depth 0, while still
      // expanding them when explicitly linked as guidance from the skill tree.
      const follow =
        item.rel === target ||
        (item.depth > 0
          ? item.rel.endsWith(".md")
          : item.rel !== bank &&
            item.rel !== RUBRIC_FILE &&
            item.rel.endsWith(".md"));
      // Allow one bounded extra hop when a shared skill entrypoint
      // (skills/<other>/SKILL.md) lands on the depth boundary (depth >= 2),
      // staging only the local reference leaves under skills/<other>/references/.
      if (!follow || (item.depth >= depth && sharedLeafPrefix === null))
        continue;
      expanded.add(item.rel);
      const chunks: Buffer[] = [];
      try {
        for (;;) {
          const buffer = Buffer.allocUnsafe(64 * 1024);
          const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
          if (bytesRead === 0) break;
          chunks.push(buffer.subarray(0, bytesRead));
        }
      } catch (cause) {
        throw prefixed(item.rel, cause);
      }
      for (const rel of references(
        item.rel,
        decodeByteString(Buffer.concat(chunks)),
      )) {
        if (sharedLeafPrefix !== null && !rel.startsWith(sharedLeafPrefix))
          continue;
        queue.push({ rel, depth: item.depth + 1 });
      }
    } finally {
      await closeIgnored(file);
    }
  }
  return order.sort(compareBytes);
}

/** Builds a legacy packet with fresh copy-time reads, preserving already-published files after later failures. */
export async function buildLegacy(
  repoDir: string,
  skill: string,
  scenario: string,
  outDir: string,
  depth: number,
  artifactPrompt: (
    prompt: string,
    bank: Uint8Array,
    scenario: string,
  ) => string,
  options: LegacyOptions = {},
): Promise<string[]> {
  if (!artifactPrompt)
    throw new Error("packet artifact prompt renderer is required");
  validateName(skill);
  let entries: string[] = [];
  try {
    entries = await fs.readdir(nodeFsPath(outDir));
  } catch {
    /* Only an observed entry proves that the output directory is occupied. */
  }
  if (entries.length > 0)
    throw new Error(
      `${outDir} already has content; choose an empty or new directory`,
    );
  const root = await openRoot(repoDir);
  try {
    const target = skillTarget(skill);
    const required = [target.asset, target.bank, RUBRIC_FILE];
    let marker: string | undefined;
    try {
      marker = await resolveLegacyInput(root, ".claude-plugin/plugin.json");
    } catch (cause) {
      if (!isNotExist(cause)) throw cause;
    }
    if (marker !== undefined) {
      try {
        await closeIgnored(await openPacketFile(root, marker));
        required.push(SKILL_RUNNER_FILE);
      } catch (cause) {
        if (!isNotExist(cause)) throw cause;
      }
    }
    for (const rel of required)
      await closeIgnored(
        await openPacketFile(root, await resolveLegacyInput(root, rel)),
      );
    const { roster, categories } = await (options.catalog ?? catalog)(
      root,
      "skill",
    );
    const category = categories.findLast((cat) => cat.key === scenario);
    if (!category)
      throw new Error(
        `scenario ${quoteDiagnostic(scenario)} is not one of ${categories.map((cat) => cat.key).join(", ")}`,
      );
    if (!(await bankHasHeading(root, target.bank, scenario)))
      throw new Error(`${target.bank} has no \`## ${scenario}\` heading`);
    const copied = await collectFiles(root, target.asset, target.bank, depth);
    const graderDirKey = outputPathKey(GRADER_INPUT_DIR);
    const graderFileKeys = [BANK_ALIAS, RUBRIC_ALIAS, SUBJECT_INPUT_ALIAS].map(
      outputPathKey,
    );
    const collision = copied.find((rel) => {
      const [dir, child] = outputPathKey(rel).split("/", 2);
      return (
        dir === graderDirKey &&
        (child === undefined || graderFileKeys.includes(child))
      );
    });
    if (collision)
      throw new Error(
        `${collision}: conflicts with reserved grader input path`,
      );
    await options.beforeCopy?.();
    await mkdirAll(outDir, 0o755);
    let copiedBank: Buffer | undefined;
    let copiedRubric: Buffer | undefined;
    for (const rel of copied) {
      const bytes = await readLegacyPacketFile(root, rel);
      const destination = path.join(outDir, rel);
      await mkdirAll(path.dirname(destination), 0o755);
      await publishFile(
        path.dirname(destination),
        path.basename(destination),
        bytes,
        0o600,
      );
      if (rel === target.bank) copiedBank = bytes;
      if (rel === RUBRIC_FILE) copiedRubric = bytes;
    }
    const bank = await readLegacyPacketFile(root, target.bank);
    const guidance = copied.filter(
      (rel) =>
        rel !== target.bank && rel !== RUBRIC_FILE && rel !== SKILL_RUNNER_FILE,
    );
    let prompt: string;
    try {
      prompt = artifactPrompt(
        renderPrompt(
          skill,
          target.asset,
          target.bank,
          category,
          roster,
          bankSubScenarios(bank, category.key),
          bankHasLeadText(bank, category.key),
        ),
        bank,
        category.key,
      );
    } catch (cause) {
      throw prefixed(target.bank, cause);
    }
    prompt += crossSkillNote(guidance);
    if (!copiedBank || !copiedRubric)
      throw new Error(
        `${!copiedBank ? target.bank : RUBRIC_FILE}: required grader input was not copied`,
      );
    await publishFile(outDir, "prompt.md", encodeByteString(prompt), 0o600);
    const graderDir = path.join(outDir, GRADER_INPUT_DIR);
    await mkdirAll(graderDir, 0o755);
    await publishFile(graderDir, BANK_ALIAS, copiedBank, 0o600);
    await publishFile(graderDir, RUBRIC_ALIAS, copiedRubric, 0o600);
    const aliases = [BANK_ALIAS, RUBRIC_ALIAS].map(
      (file) => `${GRADER_INPUT_DIR}/${file}`,
    );
    const subjectInput = await readSubjectInput(root, target.bank);
    if (subjectInput) {
      await publishFile(graderDir, SUBJECT_INPUT_ALIAS, subjectInput, 0o600);
      aliases.push(subjectInputPacketPath);
    }
    return ["prompt.md", ...copied.concat(aliases).sort(compareBytes)];
  } finally {
    await closeIgnored(root);
  }
}

export interface LegacyBatchOptions {
  catalog?: typeof catalog;
  linkFile?: LinkFile;
}

/**
 * Snapshots legacy packet inputs once into memory and stages all requested
 * scenario packets in parallel, hardlinking identical read-only files from the
 * first published scenario packet.
 */
export async function buildLegacyBatch(
  repoDir: string,
  skill: string,
  scenarios: readonly string[],
  outDirFor: (scenario: string) => string,
  depth: number,
  artifactPrompt: (
    prompt: string,
    bank: Uint8Array,
    scenario: string,
  ) => string,
  options: LegacyBatchOptions = {},
): Promise<Map<string, string[]>> {
  if (!artifactPrompt)
    throw new Error("packet artifact prompt renderer is required");
  validateName(skill);
  for (const scenario of scenarios) {
    const outDir = outDirFor(scenario);
    let entries: string[] = [];
    try {
      entries = await fs.readdir(nodeFsPath(outDir));
    } catch {
      /* Only an observed entry proves that the output directory is occupied. */
    }
    if (entries.length > 0)
      throw new Error(
        `${outDir} already has content; choose an empty or new directory`,
      );
  }
  const rawRoot = await openRoot(repoDir);
  const root = cachedReadRoot(rawRoot);
  try {
    const target = skillTarget(skill);
    const required = [target.asset, target.bank, RUBRIC_FILE];
    let marker: string | undefined;
    try {
      marker = await resolveLegacyInput(root, ".claude-plugin/plugin.json");
    } catch (cause) {
      if (!isNotExist(cause)) throw cause;
    }
    if (marker !== undefined) {
      try {
        await closeIgnored(await openPacketFile(root, marker));
        required.push(SKILL_RUNNER_FILE);
      } catch (cause) {
        if (!isNotExist(cause)) throw cause;
      }
    }
    for (const rel of required)
      await closeIgnored(
        await openPacketFile(root, await resolveLegacyInput(root, rel)),
      );
    const { roster, categories } = await (options.catalog ?? catalog)(
      root,
      "skill",
    );
    const scenarioCategories = new Map<string, (typeof categories)[number]>();
    for (const scenario of scenarios) {
      const category = categories.findLast((cat) => cat.key === scenario);
      if (!category)
        throw new Error(
          `scenario ${quoteDiagnostic(scenario)} is not one of ${categories.map((cat) => cat.key).join(", ")}`,
        );
      if (!(await bankHasHeading(root, target.bank, scenario)))
        throw new Error(`${target.bank} has no \`## ${scenario}\` heading`);
      scenarioCategories.set(scenario, category);
    }
    const copied = await collectFiles(root, target.asset, target.bank, depth);
    const graderDirKey = outputPathKey(GRADER_INPUT_DIR);
    const graderFileKeys = [BANK_ALIAS, RUBRIC_ALIAS, SUBJECT_INPUT_ALIAS].map(
      outputPathKey,
    );
    const collision = copied.find((rel) => {
      const [dir, child] = outputPathKey(rel).split("/", 2);
      return (
        dir === graderDirKey &&
        (child === undefined || graderFileKeys.includes(child))
      );
    });
    if (collision)
      throw new Error(
        `${collision}: conflicts with reserved grader input path`,
      );

    const baseData = new Map<string, Buffer>();
    for (const rel of copied) {
      baseData.set(rel, await readLegacyPacketFile(root, rel));
    }
    const copiedBank = baseData.get(target.bank);
    const copiedRubric = baseData.get(RUBRIC_FILE);
    if (!copiedBank || !copiedRubric)
      throw new Error(
        `${!copiedBank ? target.bank : RUBRIC_FILE}: required grader input was not copied`,
      );
    baseData.set(`${GRADER_INPUT_DIR}/${BANK_ALIAS}`, copiedBank);
    baseData.set(`${GRADER_INPUT_DIR}/${RUBRIC_ALIAS}`, copiedRubric);
    const subjectInput = await readSubjectInput(root, target.bank);
    if (subjectInput) baseData.set(subjectInputPacketPath, subjectInput);

    const guidance = copied.filter(
      (rel) =>
        rel !== target.bank && rel !== RUBRIC_FILE && rel !== SKILL_RUNNER_FILE,
    );
    const aliases = [BANK_ALIAS, RUBRIC_ALIAS].map(
      (file) => `${GRADER_INPUT_DIR}/${file}`,
    );
    if (subjectInput) aliases.push(subjectInputPacketPath);
    const fileList = [
      "prompt.md",
      ...copied.concat(aliases).sort(compareBytes),
    ];

    const prepared = scenarios.map((scenario) => {
      const category = scenarioCategories.get(scenario)!;
      let prompt: string;
      try {
        prompt = artifactPrompt(
          renderPrompt(
            skill,
            target.asset,
            target.bank,
            category,
            roster,
            bankSubScenarios(copiedBank, category.key),
            bankHasLeadText(copiedBank, category.key),
          ),
          copiedBank,
          category.key,
        );
      } catch (cause) {
        throw prefixed(target.bank, cause);
      }
      prompt += crossSkillNote(guidance);
      const data = new Map(baseData);
      data.set("prompt.md", Buffer.from(encodeByteString(prompt)));
      return { scenario, outDir: outDirFor(scenario), data };
    });

    if (prepared.length > 0) {
      const published: PublishedIndex = new Map();
      const [first, ...rest] = prepared;
      await writePacketFiles(first!.outDir, first!.data, {
        recordInto: published,
        ...(options.linkFile !== undefined && { linkFile: options.linkFile }),
      });
      const settled = await Promise.allSettled(
        rest.map((item) =>
          writePacketFiles(item.outDir, item.data, {
            sources: published,
            ...(options.linkFile !== undefined && {
              linkFile: options.linkFile,
            }),
          }),
        ),
      );
      for (const entry of settled)
        if (entry.status === "rejected") throw entry.reason;
    }

    const result = new Map<string, string[]>();
    for (const scenario of scenarios) result.set(scenario, [...fileList]);
    return result;
  } finally {
    await closeIgnored(rawRoot);
  }
}
