import fs from "node:fs/promises";
import path from "node:path";
import {
  fromNodeError,
  FilesystemError,
  isNotExist,
} from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { indentJson } from "../encoding/json-indent.ts";
import { fields, marshal } from "../encoding/json-write.ts";
import {
  windowsLstat,
  type WindowsLstatInfo,
} from "../platform/windows-lstat.ts";
import {
  artifactPrompt,
  buildConfigurationBatch,
  buildLegacyBatch,
  type ConfigurationPacket,
} from "../packet/index.ts";
import {
  configurationRoot,
  validateConfigurationManifest,
} from "../runs/assessment.ts";
import {
  configurationManifestVersion,
  encodeConfigurationManifest,
  type ConfigurationRecord as WireConfigurationRecord,
  type ConfigurationRunManifest,
} from "../runs/manifest.ts";
import { publishMetadata } from "../storage/publication.ts";
import {
  cyclePaired,
  cycleScenarios,
  distinctGraderEffort,
  distinctGraderModel,
  ManifestFile,
  packetDir,
  RecordFile,
  subject,
  type Config,
  type ConfigurationRecord,
  type Dependencies,
  type Manifest,
} from "./config.ts";

const fromSlash = (p: string) =>
  process.platform === "win32" ? p.replaceAll("/", "\\") : p;

const wrap = (message: string, cause: unknown) =>
  new Error(
    `${message}: ${cause instanceof Error ? cause.message : String(cause)}`,
    { cause },
  );

// Use the same native query as configurationRoot to distinguish Windows
// junctions from symbolic links.
async function lstatPath(name: string): Promise<WindowsLstatInfo> {
  if (process.platform === "win32") return windowsLstat(name);
  try {
    return await fs.lstat(nodeFsPath(name));
  } catch (error) {
    throw fromNodeError("lstat", name, error as NodeJS.ErrnoException);
  }
}

/** Refuses symlinked packet roots before removing temporary inputs. */
export async function cleanupPackets(output: string): Promise<void> {
  const root = path.resolve(output);
  configurationRoot(root);
  const packets = path.join(root, "packets");
  let info: WindowsLstatInfo;
  try {
    info = await lstatPath(packets);
  } catch (error) {
    if (isNotExist(error)) return;
    throw error;
  }
  if (info.isSymbolicLink())
    throw new Error(
      `refusing to clean symlinked cycle packet root: ${packets}`,
    );
  try {
    await fs.rm(nodeFsPath(packets), { recursive: true, force: true });
  } catch (error) {
    throw error instanceof FilesystemError
      ? error
      : fromNodeError("unlinkat", packets, error as NodeJS.ErrnoException);
  }
}

// Remove one file or empty directory.
async function removeIgnored(name: string): Promise<void> {
  const target = nodeFsPath(name);
  try {
    await fs.unlink(target);
  } catch {
    try {
      await fs.rmdir(target);
    } catch {
      // A failed removal leaves the entry for the operator.
    }
  }
}

/**
 * Removes partial packets, the manifest, and the empty control directories a
 * failed build created, leaving unrelated entries alone, so a retry into the
 * same output is accepted. Returns null when every cleanup succeeded.
 */
export async function abandonPackets(
  config: Config,
  configurations: readonly ConfigurationRecord[],
): Promise<Error[] | null> {
  let diagnostics: Error[] | null = null;
  for (const c of configurations) {
    try {
      await cleanupPackets(path.join(config.outputDir, fromSlash(c.root)));
    } catch (error) {
      (diagnostics ??= []).push(wrap("clean partial packets", error));
    }
  }
  await removeIgnored(path.join(config.outputDir, ManifestFile));
  await removeIgnored(path.join(config.outputDir, RecordFile));
  for (const c of configurations.slice(1))
    await removeIgnored(path.join(config.outputDir, fromSlash(c.root)));
  if (configurations.length > 1)
    await removeIgnored(path.join(config.outputDir, "controls"));
  return diagnostics;
}

/**
 * Encodes a configuration packet as its retained payload. The captured files
 * and the shared inputs stay in memory and never reach the manifest.
 */
export function encodeConfigurationPacket(p: ConfigurationPacket): Uint8Array {
  const id = p.identity;
  const identity = fields([
    ["skill", id.skill],
    ["shared", id.shared],
    ["harness", id.harness],
    ["bank", id.bank],
    ["rubric", id.rubric],
    ["scenario", id.scenario],
    ["fixture", id.fixture],
  ]);
  const inputs =
    p.inputs === null
      ? null
      : p.inputs.map((input) =>
          fields([
            ["path", input.path],
            ["role", input.role],
          ]),
        );
  return encodeByteString(
    marshal(
      fields([
        ["identity", identity],
        ["inputs", inputs],
      ]),
    ),
  );
}

/** Projects packet-owned payloads onto the retained schema. */
function wireRecord(c: ConfigurationRecord): WireConfigurationRecord {
  let packets: Map<string, Uint8Array | null> | null = null;
  if (c.packets !== null) {
    packets = new Map();
    for (const [name, p] of c.packets)
      packets.set(name, encodeConfigurationPacket(p));
  }
  return { name: c.name, root: c.root, snapshot: c.snapshot, packets };
}

/** Composes retained fields with packet-owned raw payloads. */
export function manifestWire(m: Manifest): ConfigurationRunManifest {
  return {
    version: m.version,
    kind: m.kind,
    asset: m.asset,
    providers: m.providers,
    scenarios: m.scenarios,
    configurations:
      m.configurations === null ? null : m.configurations.map(wireRecord),
  };
}

/**
 * Captures every configuration before publishing the validated manifest. A
 * paired run fills each record's packets in place, because later steps read
 * them from the caller's records.
 */
export async function preparePackets(
  config: Config,
  configurations: ConfigurationRecord[],
  deps: Dependencies,
): Promise<void> {
  const scenarios = cycleScenarios(config);
  if (!cyclePaired(config)) {
    const inputs = new Map<string, string[]>();
    configurations[0]!.legacyInputs = inputs;
    if (deps.packetBuilder !== undefined) {
      for (const scenario of scenarios) {
        try {
          const files = await deps.packetBuilder(
            config.repoRoot,
            config.skill,
            scenario,
            packetDir(config.outputDir, scenario),
            2,
          );
          inputs.set(scenario, files.slice(1));
        } catch (error) {
          throw wrap(`build ${scenario} packet`, error);
        }
      }
      return;
    }
    try {
      const batch = await buildLegacyBatch(
        config.repoRoot,
        config.skill,
        scenarios,
        (scenario) => packetDir(config.outputDir, scenario),
        2,
        artifactPrompt,
      );
      for (const [scenario, files] of batch)
        inputs.set(scenario, files.slice(1));
    } catch (error) {
      throw wrap("build packets", error);
    }
    return;
  }
  for (const c of configurations) c.packets = new Map();
  if (deps.configurationPacketBuilder !== undefined) {
    for (const scenario of scenarios) {
      let shared: ReadonlyMap<string, Uint8Array> | undefined;
      for (const [i, c] of configurations.entries()) {
        let built: ConfigurationPacket;
        try {
          // Only the default builder receives the prompt renderer that applies
          // the artifact rewrite.
          built = await deps.configurationPacketBuilder({
            repoRoot: config.repoRoot,
            snapshotRoot: c.snapshot,
            skill: config.skill,
            scenario,
            configuration: c.name,
            outputDir: packetDir(
              path.join(config.outputDir, fromSlash(c.root)),
              scenario,
            ),
            depth: 2,
            sharedInputs: shared,
          });
        } catch (error) {
          throw wrap(`build ${c.name}/${scenario}`, error);
        }
        c.packets!.set(scenario, built);
        if (i === 0) shared = built.sharedInputs;
      }
    }
  } else {
    let builtByConfig: Map<string, Map<string, ConfigurationPacket>>;
    try {
      builtByConfig = await buildConfigurationBatch({
        repoRoot: config.repoRoot,
        skill: config.skill,
        scenarios,
        configurations: configurations.map((c) => ({
          configuration: c.name,
          snapshotRoot: c.snapshot,
          outputDirFor: (scenario) =>
            packetDir(path.join(config.outputDir, fromSlash(c.root)), scenario),
        })),
        depth: 2,
        artifactPrompt,
      });
    } catch (error) {
      throw wrap("build configuration packets", error);
    }
    for (const c of configurations) {
      const packets = builtByConfig.get(c.name);
      if (packets !== undefined) {
        for (const [scenario, built] of packets)
          c.packets!.set(scenario, built);
      }
    }
  }
  const manifest: Manifest = {
    version: configurationManifestVersion,
    kind: "",
    asset: subject(config).name,
    providers: null,
    scenarios: [...scenarios],
    configurations,
  };
  for (const p of config.providers) {
    const grader = distinctGraderModel(p.model, p.graderModel);
    const graderEffort = distinctGraderEffort(p.effort, p.graderEffort);
    (manifest.providers ??= []).push({
      name: p.name,
      requestedModel: p.model,
      ...(p.graderProvider && { graderProvider: p.graderProvider }),
      ...(grader !== undefined && { graderModel: grader }),
      ...(p.effort !== undefined && { effort: p.effort }),
      ...(graderEffort !== undefined && { graderEffort }),
    });
  }
  const wire = manifestWire(manifest);
  const validate =
    deps.validateManifest ??
    ((output: string, m: ConfigurationRunManifest) =>
      validateConfigurationManifest(deps.reader, output, m, false));
  await validate(config.outputDir, wire);
  const compact = decodeByteString(encodeConfigurationManifest(wire));
  await publishMetadata(
    config.outputDir,
    ManifestFile,
    encodeByteString(indentJson(compact) + "\n"),
  );
}
