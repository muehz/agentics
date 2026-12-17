import {
  subjectInputPacketPath,
  subjectInputPath,
} from "../bank/subject-input.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { hash } from "node:crypto";
import fs from "node:fs/promises";
import { fromNodeError, isNotExist } from "../platform/fs-error.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { fields, marshal } from "../encoding/json-write.ts";
import { compareBytes, quoteDiagnostic } from "../encoding/text.ts";
import { openRoot, type Root } from "../storage/root.ts";
import {
  cachedReadRoot,
  writePacketFiles,
  type LinkFile,
  type PublishedIndex,
} from "./batch-write.ts";
import { bankHasLeadText, bankSubScenarios } from "./bank.ts";
import { catalog } from "./catalog.ts";
import {
  missingFromTree,
  readConfigurationInput,
  readGuidanceInput,
} from "./controlled-input.ts";
import {
  configurationDigest,
  configurationRoot,
  configurationRoster,
  identifyConfiguration,
  mustConfigurationContext,
  type ConfigurationIdentity,
  type ConfigurationInput,
} from "./identity.ts";
import { crossSkillNote, renderConfigurationPrompt } from "./prompt.ts";
import { configurationGuidance, portablePacketPath } from "./references.ts";
import { PacketDirectoryError } from "./root.ts";
import { EVALS_SKILLS_DIR, EVALS_WORKSPACE_DIR } from "../repo/eval-paths.ts";
import { skillTarget, validateName, validConfiguration } from "./target.ts";
import { workspaceBankSource, type WorkspaceBank } from "./workspace-bank.ts";

export interface ConfigurationPacketOptions {
  repoRoot: string;
  snapshotRoot: string;
  skill: string;
  scenario: string;
  configuration: string;
  outputDir: string;
  depth: number;
  sharedInputs?: ReadonlyMap<string, Uint8Array>;
  workspaceBank?: WorkspaceBank;
  artifactPrompt(prompt: string, bank: Uint8Array, scenario: string): string;
}

export interface ConfigurationPacket {
  identity: ConfigurationIdentity;
  inputs: ConfigurationInput[];
  files: string[];
  sharedInputs: Map<string, Buffer>;
  smokeHashes?: { bank_sha256: string; prompt_sha256: string };
}

const wrap = (label: string, cause: unknown) =>
  new Error(
    `${label}: ${cause instanceof Error ? cause.message : String(cause)}`,
    { cause },
  );

/** Captures controlled inputs before rendering and publishing a packet, owning its source roots. */
async function readSubjectInput(
  repo: Root,
  bank: string,
): Promise<Buffer | null> {
  try {
    return await readConfigurationInput(repo, subjectInputPath(bank));
  } catch (cause) {
    if (isNotExist(cause)) return null;
    throw cause;
  }
}

export async function buildConfiguration(
  options: ConfigurationPacketOptions,
  overrides: { catalog?: typeof catalog } = {},
): Promise<ConfigurationPacket> {
  const o = options;
  const { workspaceBank } = o;
  if (!o.artifactPrompt)
    throw new Error("packet artifact prompt renderer is required");
  configurationRoot(o.repoRoot);
  configurationRoot(o.outputDir);
  if (
    workspaceBank &&
    ((o.configuration !== "with_skill" &&
      o.configuration !== "without_skill") ||
      workspaceBank.skill !== o.skill ||
      workspaceBank.scenario !== o.scenario ||
      workspaceBank.source !== workspaceBankSource(o.skill))
  )
    throw new Error(
      "workspace bank requires a matching with_skill or without_skill selection and source",
    );
  if (o.configuration === "old_skill") configurationRoot(o.snapshotRoot);
  validateName(o.skill);
  const subject = skillTarget(o.skill);
  if (!validConfiguration(o.configuration) || o.depth < 1)
    throw new Error("invalid configuration or depth");
  let entries: string[] = [];
  try {
    entries = await fs.readdir(nodeFsPath(o.outputDir));
  } catch (cause) {
    const error = fromNodeError(
      "readdir",
      o.outputDir,
      cause as NodeJS.ErrnoException,
    );
    if (!isNotExist(error)) throw error;
  }
  if (entries.length > 0) throw new Error("packet output already has content");
  const repo = await openRoot(o.repoRoot);
  let snapshot: Root | undefined;
  try {
    if (o.configuration === "old_skill") {
      if (o.snapshotRoot === "")
        throw new Error("old_skill requires a repository-shaped snapshot");
      snapshot = await openRoot(o.snapshotRoot);
    }
    const source = snapshot ?? repo;
    const captured = await (overrides.catalog ?? catalog)(repo, subject.kind);
    const catalogBytes = Buffer.from(
      marshal(
        fields([
          ["Roster", captured.roster],
          [
            "Categories",
            captured.categories.map((category) =>
              fields([
                ["Key", category.key],
                ["Desc", category.desc],
              ]),
            ),
          ],
        ]),
      ),
    );
    const digest = configurationDigest(new Map([["catalog", catalogBytes]]));
    const roster = configurationRoster(captured.roster, subject.name);
    const categories = workspaceBank
      ? [{ key: o.scenario, desc: "Workspace smoke scenario" }]
      : captured.categories.filter((category) => category.key === o.scenario);
    if (categories.length !== 1)
      throw new Error(
        `unknown or duplicate scenario ${quoteDiagnostic(o.scenario)}`,
      );
    const category = categories[0]!;
    const target = subject.asset;
    const data = new Map<string, Buffer>();
    const inputs: ConfigurationInput[] = [];
    function add(rel: string, role: ConfigurationInput["role"], bytes: Buffer) {
      if (data.has(rel)) throw new Error(`duplicate packet input ${rel}`);
      data.set(rel, bytes);
      inputs.push({ path: rel, role });
    }
    const bankSource = workspaceBank?.source ?? subject.bank;
    for (const [file, dest, role] of [
      [bankSource, "_eval/bank.md", "bank"],
      [subject.rubric, "_eval/rubric.md", "rubric"],
      [subject.runner, "_eval/runner.md", "harness"],
    ] as const) {
      const bytes =
        role === "bank" && workspaceBank
          ? workspaceBank.bytes
          : await readConfigurationInput(repo, file);
      if (
        role === "bank" &&
        !decodeByteString(bytes)
          .split("\n")
          .some(
            (line) =>
              (line.endsWith("\r") ? line.slice(0, -1) : line) ===
              "## " + o.scenario,
          )
      )
        throw new Error("bank missing scenario heading");
      add(dest, role, bytes);
    }
    if (!workspaceBank) {
      const declared = await readSubjectInput(repo, subject.bank);
      if (declared) add(subjectInputPacketPath, "bank", declared);
    }
    // Smoke packets expose bank content only through the pinned, blinded reader path.
    const isDirectBank = (rel: string, dir: string) =>
      rel.startsWith(`${dir}/`) &&
      rel.endsWith(".md") &&
      !rel.slice(dir.length + 1).includes("/");
    const isBankReference = (rel: string) =>
      workspaceBank !== undefined &&
      (isDirectBank(rel, EVALS_SKILLS_DIR) ||
        isDirectBank(rel, EVALS_WORKSPACE_DIR));
    const sameOwner = (from: string, to: string) =>
      subject.owns(from) === subject.owns(to) &&
      !to.startsWith("_eval/") &&
      !isBankReference(to);
    for (const item of configurationGuidance(
      subject,
      o.depth,
      o.configuration,
    )) {
      if (isBankReference(item.rel)) continue;
      const { owned } = item;
      let bytes: Buffer;
      try {
        bytes = await readGuidanceInput(
          owned ? source : repo,
          item.rel,
          sameOwner,
        );
      } catch (cause) {
        if (cause instanceof PacketDirectoryError && item.rel !== target)
          continue;
        if (isNotExist(cause) && item.rel !== target) {
          if (
            !owned ||
            o.configuration !== "old_skill" ||
            (await missingFromTree(repo, item.rel, sameOwner))
          )
            continue;
          throw wrap(
            `${item.rel}: present in the current tree but missing from the old_skill snapshot`,
            cause,
          );
        }
        throw cause;
      }
      add(item.rel, owned ? "skill" : "shared", bytes);
      item.expand(bytes);
    }
    for (const [rel, bytes] of o.sharedInputs ?? []) {
      portablePacketPath(rel);
      if (isBankReference(rel)) continue;
      if (subject.owns(rel) || rel.startsWith("_eval/") || rel === "prompt.md")
        throw new Error(`common shared input has mixed ownership: ${rel}`);
      const prior = data.get(rel);
      if (prior !== undefined) {
        if (!prior.equals(bytes))
          throw new Error(`common shared input changed: ${rel}`);
        continue;
      }
      const current = await readGuidanceInput(repo, rel, sameOwner);
      if (!current.equals(bytes))
        throw new Error(`common shared input changed: ${rel}`);
      add(rel, "shared", current);
    }
    add(
      "_eval/context.json",
      "fixture",
      mustConfigurationContext(roster, category, digest),
    );
    inputs.sort((a, b) => compareBytes(a.path, b.path));
    const identity = identifyConfiguration(data, inputs, o.scenario);
    const sharedInputs = new Map<string, Buffer>();
    for (const input of inputs)
      if (input.role === "shared")
        sharedInputs.set(input.path, Buffer.from(data.get(input.path)!));
    const files = inputs.map((input) => input.path);
    const bank = data.get("_eval/bank.md")!;
    let prompt = renderConfigurationPrompt(
      subject.name,
      target,
      "_eval/bank.md",
      "_eval/rubric.md",
      "_eval/runner.md",
      o.configuration,
      category,
      roster,
      bankSubScenarios(bank, category.key),
      bankHasLeadText(bank, category.key),
    );
    try {
      prompt = o.artifactPrompt(prompt, bank, o.scenario);
    } catch (cause) {
      throw wrap(bankSource, cause);
    }
    prompt += crossSkillNote(files);
    const promptBytes = Buffer.from(encodeByteString(prompt));
    data.set("prompt.md", promptBytes);
    const packet: ConfigurationPacket = {
      identity,
      inputs,
      files: ["prompt.md", ...files],
      sharedInputs,
    };
    if (workspaceBank) {
      packet.smokeHashes = {
        bank_sha256: hash("sha256", bank, "hex"),
        prompt_sha256: hash("sha256", promptBytes, "hex"),
      };
    }
    await writePacketFiles(o.outputDir, data, { concurrency: 1 });
    return packet;
  } finally {
    for (const root of [snapshot, repo]) {
      try {
        await root?.close();
      } catch {
        /* Close errors do not replace the read result. */
      }
    }
  }
}

interface ConfigurationBatchTarget {
  configuration: string;
  snapshotRoot: string;
  outputDirFor(scenario: string): string;
}

export interface ConfigurationBatchOptions {
  repoRoot: string;
  skill: string;
  scenarios: readonly string[];
  configurations: readonly ConfigurationBatchTarget[];
  depth: number;
  artifactPrompt(prompt: string, bank: Uint8Array, scenario: string): string;
}

export interface ConfigurationBatchOverrides {
  catalog?: typeof catalog;
  linkFile?: LinkFile;
}

/**
 * Snapshots repository and snapshot inputs once into memory across all
 * requested configurations and scenarios, then writes the packet directories
 * in parallel while hardlinking identical read-only files from already-published
 * packet outputs (never from the checkout).
 */
export async function buildConfigurationBatch(
  options: ConfigurationBatchOptions,
  overrides: ConfigurationBatchOverrides = {},
): Promise<Map<string, Map<string, ConfigurationPacket>>> {
  const o = options;
  if (!o.artifactPrompt)
    throw new Error("packet artifact prompt renderer is required");
  if (o.depth < 1) throw new Error("invalid configuration or depth");
  configurationRoot(o.repoRoot);
  validateName(o.skill);
  const subject = skillTarget(o.skill);
  for (const c of o.configurations) {
    if (!validConfiguration(c.configuration))
      throw new Error("invalid configuration or depth");
    if (c.configuration === "old_skill") configurationRoot(c.snapshotRoot);
    for (const scenario of o.scenarios) {
      const outDir = c.outputDirFor(scenario);
      configurationRoot(outDir);
      let entries: string[] = [];
      try {
        entries = await fs.readdir(nodeFsPath(outDir));
      } catch (cause) {
        const error = fromNodeError(
          "readdir",
          outDir,
          cause as NodeJS.ErrnoException,
        );
        if (!isNotExist(error)) throw error;
      }
      if (entries.length > 0)
        throw new Error("packet output already has content");
    }
  }

  const rawRepo = await openRoot(o.repoRoot);
  const repo = cachedReadRoot(rawRepo);
  const rawSnapshots: Root[] = [];
  const snapshotRoots = new Map<string, Root>();
  try {
    for (const c of o.configurations) {
      if (c.configuration !== "old_skill") continue;
      if (c.snapshotRoot === "")
        throw new Error("old_skill requires a repository-shaped snapshot");
      if (!snapshotRoots.has(c.snapshotRoot)) {
        const opened = await openRoot(c.snapshotRoot);
        rawSnapshots.push(opened);
        snapshotRoots.set(c.snapshotRoot, cachedReadRoot(opened));
      }
    }

    const captured = await (overrides.catalog ?? catalog)(repo, subject.kind);
    const catalogBytes = Buffer.from(
      marshal(
        fields([
          ["Roster", captured.roster],
          [
            "Categories",
            captured.categories.map((category) =>
              fields([
                ["Key", category.key],
                ["Desc", category.desc],
              ]),
            ),
          ],
        ]),
      ),
    );
    const digest = configurationDigest(new Map([["catalog", catalogBytes]]));
    const roster = configurationRoster(captured.roster, subject.name);

    const scenarioCategories = new Map<
      string,
      (typeof captured.categories)[number]
    >();
    for (const scenario of o.scenarios) {
      const categories = captured.categories.filter(
        (category) => category.key === scenario,
      );
      if (categories.length !== 1)
        throw new Error(
          `unknown or duplicate scenario ${quoteDiagnostic(scenario)}`,
        );
      scenarioCategories.set(scenario, categories[0]!);
    }

    const bankBytes = await readConfigurationInput(repo, subject.bank);
    const rubricBytes = await readConfigurationInput(repo, subject.rubric);
    const runnerBytes = await readConfigurationInput(repo, subject.runner);
    const subjectInputBytes = await readSubjectInput(repo, subject.bank);
    const bankLines = decodeByteString(bankBytes)
      .split("\n")
      .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
    for (const scenario of o.scenarios) {
      if (!bankLines.some((line) => line === "## " + scenario))
        throw new Error("bank missing scenario heading");
    }

    const target = subject.asset;
    const sameOwner = (from: string, to: string) =>
      subject.owns(from) === subject.owns(to) && !to.startsWith("_eval/");

    // Cache repo-side guidance reads once across configurations so concurrent
    // working-tree edits cannot cause mixed shared identities within a cycle.
    const repoGuidanceCache = new Map<
      string,
      { ok: true; bytes: Buffer } | { ok: false; cause: unknown }
    >();
    const readRepoGuidanceOnce = async (rel: string): Promise<Buffer> => {
      const cached = repoGuidanceCache.get(rel);
      if (cached !== undefined) {
        if (cached.ok) return cached.bytes;
        throw cached.cause;
      }
      try {
        const bytes = await readGuidanceInput(repo, rel, sameOwner);
        repoGuidanceCache.set(rel, { ok: true, bytes });
        return bytes;
      } catch (cause) {
        repoGuidanceCache.set(rel, { ok: false, cause });
        throw cause;
      }
    };

    interface ConfigSnapshot {
      config: ConfigurationBatchTarget;
      baseData: Map<string, Buffer>;
      baseInputs: ConfigurationInput[];
      sharedInputs: Map<string, Buffer>;
    }

    const snapshots: ConfigSnapshot[] = [];
    let primaryShared: Map<string, Buffer> | undefined;

    for (const [configIndex, c] of o.configurations.entries()) {
      const source =
        c.configuration === "old_skill"
          ? snapshotRoots.get(c.snapshotRoot)!
          : repo;
      const baseData = new Map<string, Buffer>();
      const baseInputs: ConfigurationInput[] = [];
      const add = (
        rel: string,
        role: ConfigurationInput["role"],
        bytes: Buffer,
      ) => {
        if (baseData.has(rel)) throw new Error(`duplicate packet input ${rel}`);
        baseData.set(rel, bytes);
        baseInputs.push({ path: rel, role });
      };
      add("_eval/bank.md", "bank", bankBytes);
      if (subjectInputBytes)
        add(subjectInputPacketPath, "bank", subjectInputBytes);
      add("_eval/rubric.md", "rubric", rubricBytes);
      add("_eval/runner.md", "harness", runnerBytes);

      for (const item of configurationGuidance(
        subject,
        o.depth,
        c.configuration,
      )) {
        const { owned } = item;
        let bytes: Buffer;
        try {
          bytes =
            owned && c.configuration === "old_skill"
              ? await readGuidanceInput(source, item.rel, sameOwner)
              : await readRepoGuidanceOnce(item.rel);
        } catch (cause) {
          if (cause instanceof PacketDirectoryError && item.rel !== target)
            continue;
          if (isNotExist(cause) && item.rel !== target) {
            if (
              !owned ||
              c.configuration !== "old_skill" ||
              (await missingFromTree(repo, item.rel, sameOwner))
            )
              continue;
            throw wrap(
              `${item.rel}: present in the current tree but missing from the old_skill snapshot`,
              cause,
            );
          }
          throw cause;
        }
        add(item.rel, owned ? "skill" : "shared", bytes);
        item.expand(bytes);
      }

      if (configIndex > 0 && primaryShared !== undefined) {
        for (const [rel, bytes] of primaryShared) {
          portablePacketPath(rel);
          if (
            subject.owns(rel) ||
            rel.startsWith("_eval/") ||
            rel === "prompt.md"
          )
            throw new Error(`common shared input has mixed ownership: ${rel}`);
          const prior = baseData.get(rel);
          if (prior !== undefined) {
            if (!prior.equals(bytes))
              throw new Error(`common shared input changed: ${rel}`);
            continue;
          }
          const current = await readRepoGuidanceOnce(rel);
          if (!current.equals(bytes))
            throw new Error(`common shared input changed: ${rel}`);
          add(rel, "shared", current);
        }
      }

      const sharedInputs = new Map<string, Buffer>();
      for (const input of baseInputs) {
        if (input.role === "shared") {
          sharedInputs.set(input.path, Buffer.from(baseData.get(input.path)!));
        }
      }
      if (configIndex === 0) primaryShared = sharedInputs;
      snapshots.push({ config: c, baseData, baseInputs, sharedInputs });
    }

    interface PreparedPacket {
      configuration: string;
      scenario: string;
      outputDir: string;
      data: Map<string, Buffer>;
      packet: ConfigurationPacket;
    }

    const byConfig = new Map<string, PreparedPacket[]>();
    for (const snap of snapshots) {
      const list: PreparedPacket[] = [];
      for (const scenario of o.scenarios) {
        const category = scenarioCategories.get(scenario)!;
        const data = new Map(snap.baseData);
        const inputs: ConfigurationInput[] = [
          ...snap.baseInputs,
          { path: "_eval/context.json", role: "fixture" },
        ];
        data.set(
          "_eval/context.json",
          mustConfigurationContext(roster, category, digest),
        );
        inputs.sort((a, b) => compareBytes(a.path, b.path));
        const identity = identifyConfiguration(data, inputs, scenario);
        const files = inputs.map((input) => input.path);
        let prompt = renderConfigurationPrompt(
          subject.name,
          target,
          "_eval/bank.md",
          "_eval/rubric.md",
          "_eval/runner.md",
          snap.config.configuration,
          category,
          roster,
          bankSubScenarios(bankBytes, category.key),
          bankHasLeadText(bankBytes, category.key),
        );
        try {
          prompt = o.artifactPrompt(prompt, bankBytes, scenario);
        } catch (cause) {
          throw wrap(subject.bank, cause);
        }
        prompt += crossSkillNote(files);
        data.set("prompt.md", Buffer.from(encodeByteString(prompt)));
        list.push({
          configuration: snap.config.configuration,
          scenario,
          outputDir: snap.config.outputDirFor(scenario),
          data,
          packet: {
            identity,
            inputs,
            files: ["prompt.md", ...files],
            sharedInputs: snap.sharedInputs,
          },
        });
      }
      byConfig.set(snap.config.configuration, list);
    }

    // Write the first scenario of each configuration in sequence to seed the
    // published hardlink index, then write all remaining scenario packets in
    // parallel, hardlinking identical read-only files from the seeded packets.
    const published: PublishedIndex = new Map();
    const rest: PreparedPacket[] = [];
    for (const snap of snapshots) {
      const list = byConfig.get(snap.config.configuration) ?? [];
      if (list.length === 0) continue;
      const [first, ...others] = list;
      await writePacketFiles(first!.outputDir, first!.data, {
        sources: published,
        recordInto: published,
        ...(overrides.linkFile !== undefined && {
          linkFile: overrides.linkFile,
        }),
      });
      rest.push(...others);
    }
    const settled = await Promise.allSettled(
      rest.map((item) =>
        writePacketFiles(item.outputDir, item.data, {
          sources: published,
          ...(overrides.linkFile !== undefined && {
            linkFile: overrides.linkFile,
          }),
        }),
      ),
    );
    for (const entry of settled)
      if (entry.status === "rejected") throw entry.reason;

    const results = new Map<string, Map<string, ConfigurationPacket>>();
    for (const [name, list] of byConfig) {
      const packets = new Map<string, ConfigurationPacket>();
      for (const item of list) packets.set(item.scenario, item.packet);
      results.set(name, packets);
    }
    return results;
  } finally {
    for (const root of [...rawSnapshots, rawRepo]) {
      try {
        await root.close();
      } catch {
        /* Close errors do not replace the read result. */
      }
    }
  }
}
