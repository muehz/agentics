import { isProviderLane } from "../provider/types.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { quoteDiagnostic, trimSpace } from "../encoding/text.ts";
import type { WindowsLstatInfo } from "../platform/windows-lstat.ts";
import { configurationRoot as packetConfigurationRoot } from "../packet/identity.ts";
import { portablePath } from "../storage/paths.ts";
import { openRoot, type Root } from "../storage/root.ts";
import { configurationManifestVersion } from "./manifest.ts";
import type { ConfigurationRunManifest } from "./manifest.ts";
import {
  MaxEvidenceBytes,
  readInputBounded,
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
  const run = await openRoot(runRoot);
  try {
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
        let incomplete = false;
        for (const name of p.paths ?? []) {
          portablePath(name);
          if (seen.has(name)) throw new Error("duplicate packet input");
          seen.add(name);
          try {
            data.set(
              name,
              await readInputBounded(run, `${rel}/${name}`, MaxEvidenceBytes),
            );
          } catch (error) {
            if (allowMissingInputs && isNotExist(error)) {
              incomplete = true;
              missingInput ??= error;
              continue;
            }
            throw error;
          }
        }
        try {
          await walkPacket(run, rel, seen);
        } catch (error) {
          if (allowMissingInputs && isNotExist(error)) incomplete = true;
          else throw error;
        }
        if (!incomplete)
          data.set(
            "prompt.md",
            await readInputBounded(run, `${rel}/prompt.md`, MaxEvidenceBytes),
          );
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
  } finally {
    await run.close();
  }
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
