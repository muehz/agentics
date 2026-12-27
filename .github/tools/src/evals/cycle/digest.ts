import {
  subjectInputPacketPath,
  subjectInputPath,
} from "../bank/subject-input.ts";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { captureDigest, digestLookup } from "../digest/digest.ts";
import { message } from "../platform/error-message.ts";
import { fromNodeError, isNotExist } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { encodeByteString } from "../encoding/byte-string.ts";
import { indentJson } from "../encoding/json-indent.ts";
import { fields, int64, marshal, sortedMap } from "../encoding/json-write.ts";
import { quoteDiagnostic, simpleFoldKey, sortBytes } from "../encoding/text.ts";
import { dirTree, type Tree } from "../repo/tree.ts";
import type { ConfigurationProvider } from "../runs/manifest.ts";
import { CycleRecordVersion, type CycleRecord } from "../runs/schema.ts";
import { publishMetadata } from "../storage/publication.ts";
import { preflightSubjectFiles } from "./preflight.ts";
import {
  checkArtifactCacheAgreement,
  type FixtureReader,
} from "./artifacts.ts";
import {
  cycleScenarios,
  defaultScenarios,
  distinctGraderEffort,
  distinctGraderModel,
  packetDir,
  RecordFile,
  subject as subjectOf,
  type ArtifactScenario,
  type Config,
  type ConfigurationRecord,
  type DigestSnapshot,
  type PacketDigest,
  type Source,
} from "./config.ts";

/**
 * Serves `prefix` from `skill` and every other path from `rest`. The prefix is
 * a skill's directory with its trailing slash, so an old_skill digest pairs
 * the snapshot's owned content with the evaluated tree's bank, which both
 * lanes share. The bare directory name also goes to `skill`.
 */
export function overlayFs(prefix: string, skill: Tree, rest: Tree): Tree {
  const directory = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  const parent = posix.dirname(directory);
  // The optional references walk can probe owned paths before listing
  // their parent. Validate that parent in the snapshot before routing reads.
  if (digestLookup(skill)(parent, true) !== "dir")
    throw new Error(`${parent}: not a directory`);
  const key = simpleFoldKey(posix.basename(directory));
  const pick = (path: string): Tree =>
    path === directory || path.startsWith(prefix) ? skill : rest;
  return {
    lstat: (path) => pick(path).lstat(path),
    stat: (path) => pick(path).stat(path),
    readFile: (path) => pick(path).readFile(path),
    readDir(path) {
      if (path !== parent) return pick(path).readDir(path);
      // Exact spelling and aliases for the owned entry come from the snapshot.
      return [
        ...rest.readDir(path).filter(({ name }) => simpleFoldKey(name) !== key),
        ...skill
          .readDir(path)
          .filter(({ name }) => simpleFoldKey(name) === key),
      ];
    },
  };
}

/** Digests an asset and records the bytes hashed, so packet agreement needs no source reread. */
export function digestAsset(
  tree: Tree,
  kind: string,
  name: string,
): PacketDigest {
  if (kind !== "skill")
    throw new Error(`unknown asset kind ${quoteDiagnostic(kind)}`);
  return captureDigest(tree, name);
}

function readPacketFile(path: string): Buffer {
  try {
    return readFileSync(nodeFsPath(path));
  } catch (cause) {
    const error = cause as NodeJS.ErrnoException;
    throw fromNodeError(
      error.syscall === "read" ? "read" : "open",
      path,
      error,
    );
  }
}

function isRootPrompt(rel: string): boolean {
  return /^prompt\.md$/i.test(rel);
}

/**
 * Checks guidance membership and every staged digest input's raw bytes.
 * The target and the bank must be present; the bank sits at its
 * repository path in skill packets and at `_eval/bank.md` in configuration
 * packets. `sourceKind` is the cycle source's record kind: a worktree can
 * change under a running cycle, which --ref prevents, but a --ref export is
 * private, so a mismatch there is a defect and rerunning with --ref cannot
 * help.
 */
export function checkPacketAgreement(
  packetDir: string,
  configuration: string,
  scenario: string,
  sourceKind: string,
  snap: PacketDigest,
  target: string,
  bank: string,
  sources: readonly string[] = [],
): void {
  const mismatch = (rel: string): Error =>
    new Error(
      `packet ${configuration}/${scenario} does not match the digested content at ${rel}; ` +
        (sourceKind === "ref"
          ? "the --ref export cannot change, so this is a packet-builder or host defect; report it"
          : "rerun with --ref"),
    );
  // A lookup may resolve Prompt.md to the generated prompt.md. Only two
  // distinct directory entries can preserve a separate source.
  let entries: Set<string> | undefined;
  const hasSeparatePrompt = (rel: string): boolean => {
    if (rel === "prompt.md") return false;
    entries ??= new Set(readdirSync(nodeFsPath(packetDir)));
    return entries.has("prompt.md") && entries.has(rel);
  };
  const selected = sources.filter(isRootPrompt);
  const paths = new Set([...snap.files.keys(), ...snap.guidance, ...selected]);
  // Sorted, so the reported path is stable when several inputs differ.
  for (const rel of sortBytes([...paths])) {
    const want = snap.files.get(rel);
    const guidance = snap.guidance.has(rel);
    if (isRootPrompt(rel)) {
      if (!hasSeparatePrompt(rel)) {
        if (want || selected.includes(rel)) throw mismatch(rel);
        continue;
      }
      // A legacy harness can select a distinct file outside V3 guidance.
      if (!want && !guidance) continue;
    }
    if (!want) {
      // Missing guidance and directory links may be parents of staged files.
      const info = lstatSync(nodeFsPath(join(packetDir, rel)), {
        throwIfNoEntry: false,
      });
      if (info && !info.isDirectory()) throw mismatch(rel);
      continue;
    }
    const candidates =
      rel === bank
        ? [rel, "_eval/bank.md"]
        : rel === subjectInputPath(bank)
          ? [rel, subjectInputPacketPath]
          : [rel];
    let found = false;
    // Every copy the packet holds must agree: a correct bank at one place
    // does not excuse a changed one at the other.
    for (const candidate of candidates) {
      const path = join(packetDir, candidate);
      if (guidance) {
        const info = lstatSync(nodeFsPath(path), { throwIfNoEntry: false });
        if (!info) continue;
        if (!info.isFile()) throw mismatch(rel);
      }
      let got: Buffer;
      try {
        got = readPacketFile(path);
      } catch (error) {
        if (isNotExist(error)) continue;
        throw error;
      }
      found = true;
      if (Buffer.compare(got, want) !== 0) throw mismatch(rel);
    }
    if (
      !found &&
      (rel === target ||
        rel === bank ||
        rel === subjectInputPath(bank) ||
        guidance)
    )
      throw mismatch(rel);
  }
  // The loop visits only captured paths, so a declaration deleted after the
  // packet was built would otherwise be served under a digest without it.
  const declared = subjectInputPath(bank);
  if (
    !snap.files.has(declared) &&
    lstatSync(nodeFsPath(join(packetDir, subjectInputPacketPath)), {
      throwIfNoEntry: false,
    })
  )
    throw mismatch(declared);
}

/**
 * Fails a digest whose recording missed the target or the bank; an agreement
 * check against such a recording would pass vacuously.
 */
export function requireRecorded(
  snap: DigestSnapshot,
  target: string,
  bank: string,
): void {
  for (const rel of [target, bank])
    if (!snap.files.has(rel))
      throw new Error(`digest recorded no bytes for ${rel}`);
}

function wrap(prefix: string, cause: unknown): Error {
  return new Error(`${prefix}: ${message(cause)}`, { cause });
}

/**
 * Builds the record and proves every current and old_skill packet holds the
 * digested bytes. `config.repoRoot` is the source the packets were built
 * from. An old_skill control digests the snapshot's owned content (a skill's
 * directory) with the evaluated bank. A without_skill control has no digest
 * and its packets, which hold no skill, are not compared.
 */
export async function verifyPackets(
  config: Config,
  configurations: readonly ConfigurationRecord[],
  source: Source,
  artifacts: ReadonlyMap<string, ArtifactScenario>,
  readFixture?: FixtureReader,
): Promise<CycleRecord> {
  const subject = subjectOf(config);
  const providers: ConfigurationProvider[] = config.providers.map(
    (provider) => {
      const grader = distinctGraderModel(provider.model, provider.graderModel);
      const graderEffort = distinctGraderEffort(
        provider.effort,
        provider.graderEffort,
      );
      return {
        name: provider.name,
        requestedModel: provider.model,
        ...(provider.graderProvider && {
          graderProvider: provider.graderProvider,
        }),
        ...(grader !== undefined && { graderModel: grader }),
        ...(provider.effort !== undefined && { effort: provider.effort }),
        ...(graderEffort !== undefined && { graderEffort }),
      };
    },
  );
  const scenarios = cycleScenarios(config);
  const scenarioSubset = defaultScenarios.some(
    (scenario) => !scenarios.includes(scenario),
  );
  const record: CycleRecord = {
    version: CycleRecordVersion,
    kind: subject.kind,
    name: subject.name,
    asset: subject.asset,
    digest: null,
    source: source.record,
    control: null,
    ...(config.skipControls && { controlsSkipped: true }),
    ...(scenarioSubset && { scenarioSubset: true }),
    // An empty provider selection is encoded as null.
    providers: providers.length === 0 ? null : providers,
    scenarios: [...scenarios],
    startedAt: "",
  };
  const kind = source.record["kind"];
  const sourceKind = typeof kind === "string" ? kind : "";
  const owned = `skills/${subject.name}/`;
  const tree = dirTree(config.repoRoot);

  let current: PacketDigest;
  try {
    current = digestAsset(tree, subject.kind, subject.name);
  } catch (cause) {
    throw wrap(`digest ${subject.asset}`, cause);
  }
  record.digest = current.digest;
  requireRecorded(current, subject.asset, subject.bank);
  checkArtifactCacheAgreement(
    current,
    subject,
    "with_skill",
    artifacts,
    readFixture,
    scenarios,
  );

  for (const configuration of configurations) {
    let snap = current;
    if (configuration.name === "without_skill") {
      record.control = { configuration: configuration.name, digest: null };
      continue;
    }
    if (configuration.name === "old_skill") {
      let control: PacketDigest;
      try {
        control = digestAsset(
          overlayFs(owned, dirTree(configuration.snapshot), tree),
          subject.kind,
          subject.name,
        );
      } catch (cause) {
        throw wrap(`digest old_skill ${subject.asset}`, cause);
      }
      record.control = {
        configuration: configuration.name,
        digest: control.digest,
      };
      requireRecorded(control, subject.asset, subject.bank);
      checkArtifactCacheAgreement(
        control,
        subject,
        configuration.name,
        artifacts,
        readFixture,
        scenarios,
      );
      snap = control;
    }
    for (const scenario of scenarios)
      checkPacketAgreement(
        packetDir(join(config.outputDir, configuration.root), scenario),
        configuration.name,
        scenario,
        sourceKind,
        snap,
        subject.asset,
        subject.bank,
        configuration.legacyInputs?.get(scenario) ??
          configuration.packets
            ?.get(scenario)
            ?.inputs.map((input) => input.path),
      );
  }
  await preflightSubjectFiles(config, configurations, current, artifacts);
  return record;
}

/**
 * Renders the record with the declared field order of the retained schema.
 * `control`, `controls_skipped`, and `scenario_subset` are left out when absent;
 * the nullable lists and `source` are written as null, which readers distinguish
 * from empty.
 */
function encodeRecord(record: CycleRecord): Uint8Array {
  const entries: (readonly [string, unknown])[] = [
    ["version", int64(record.version)],
    ["kind", record.kind],
    ["name", record.name],
    ["asset", record.asset],
    ["digest", record.digest],
    ["source", record.source === null ? null : sortedMap(record.source)],
  ];
  if (record.control !== null)
    entries.push([
      "control",
      fields([
        ["configuration", record.control.configuration],
        ["digest", record.control.digest],
      ]),
    ]);
  if (record.controlsSkipped === true) entries.push(["controls_skipped", true]);
  if (record.scenarioSubset === true) entries.push(["scenario_subset", true]);
  entries.push(
    [
      "providers",
      record.providers === null
        ? null
        : record.providers.map((provider) => {
            const providerFields: (readonly [string, unknown])[] = [
              ["name", provider.name],
              ["requested_model", provider.requestedModel],
            ];
            if (provider.graderProvider)
              providerFields.push(["grader_provider", provider.graderProvider]);
            if (
              provider.graderModel !== undefined &&
              provider.graderModel !== ""
            )
              providerFields.push(["grader_model", provider.graderModel]);
            if (provider.effort !== undefined && provider.effort !== "")
              providerFields.push(["effort", provider.effort]);
            if (
              provider.graderEffort !== undefined &&
              provider.graderEffort !== ""
            )
              providerFields.push(["grader_effort", provider.graderEffort]);
            return fields(providerFields);
          }),
    ],
    ["scenarios", record.scenarios],
    ["started_at", record.startedAt],
  );
  return encodeByteString(`${indentJson(marshal(fields(entries)))}\n`);
}

/**
 * Stamps `started_at` as the record is written, after the agreement check and
 * before the first provider, and returns the record as written. The stamp is
 * the UTC second, truncated. The caller's record is left unchanged.
 */
export async function publishRecord(
  output: string,
  record: CycleRecord,
): Promise<CycleRecord> {
  const written: CycleRecord = {
    ...record,
    startedAt: `${new Date().toISOString().slice(0, 19)}Z`,
  };
  await publishMetadata(output, RecordFile, encodeRecord(written));
  return written;
}
