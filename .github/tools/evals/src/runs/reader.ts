import { ErrNotExist } from "../platform/fs-error.ts";
import { quoteDiagnostic, simpleFoldKey } from "../encoding/text.ts";
import type { AssetKind } from "../results/kind.ts";
import { portablePath } from "../storage/paths.ts";
import { readFileBounded } from "../storage/read.ts";
import type { Root } from "../storage/root.ts";

/** Bounds retained raw inputs and capture records, in bytes. */
export const MaxEvidenceBytes = 16 << 20;

/** Identifies one selected retained packet for the consumer validator. */
export interface PacketSelection {
  kind: string;
  asset: string;
  configuration: string;
  scenario: string;
}

/** Packet-owned identities and the listed input paths. */
export interface PacketInventory {
  skill: string;
  bank: string;
  rubric: string;
  harness: string;
  shared: string;
  scenario: string;
  fixture: string;
  paths: string[] | null;
}

/**
 * Composes passive run validation with consumer-owned asset and output
 * semantics. Each hook reports failure by throwing.
 */
export interface Reader {
  /** Returns the kind and name an asset path identifies. */
  assetIdentity(asset: string): { kind: string; name: string };
  validateName(name: string): void;
  /** Receives the exact retained bytes of one packet value. */
  inspectPacket(raw: Uint8Array): PacketInventory;
  validatePacket(
    selection: PacketSelection,
    raw: Uint8Array,
    data: ReadonlyMap<string, Uint8Array>,
    incomplete: boolean,
  ): void;
  validAsset(asset: string): boolean;
  kindForAsset(asset: string): AssetKind;
  /** Returns a provider's final answer and its recovered-error warnings. */
  extractOutput(
    provider: string,
    raw: Uint8Array,
  ): { final: Uint8Array; warnings: string[] };
}

const native = (rel: string) =>
  process.platform === "win32" ? rel.replaceAll("/", "\\") : rel;

/**
 * Reads a retained input after refusing symlink and irregular components, case
 * aliases, and a final entry that is not a regular file. A missing component
 * is reported against `rel` and satisfies `isNotExist`. Errors from the root
 * itself pass through unwrapped.
 *
 * Every check and the final open go through the same opened root, so a
 * component swapped after its check still cannot lead the read outside the
 * root. Changes between checks and the final open are still possible inside
 * the root.
 */
export async function readInputBounded(
  root: Root,
  rel: string,
  limit: number,
): Promise<Buffer> {
  portablePath(rel);
  const parts = rel.split("/");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    // Root enumeration takes slash names, so the parent is never converted.
    const entries = await root.readDir(
      i === 0 ? "." : parts.slice(0, i).join("/"),
    );
    let exact = false;
    for (const entry of entries) {
      if (entry.name === part) exact = true;
      if (
        entry.name !== part &&
        simpleFoldKey(entry.name) === simpleFoldKey(part)
      )
        throw new Error(`ambiguous case alias ${rel}`);
    }
    if (!exact)
      throw new Error(`${rel}: ${ErrNotExist.message}`, { cause: ErrNotExist });
    const prefix = parts.slice(0, i + 1).join("/");
    const info = await root.lstat(native(prefix));
    // Report a Windows junction as an irregular entry first.
    if (info.isIrregular())
      throw new Error(
        `controlled input alias ${rel}: irregular entry ${prefix}`,
      );
    if (info.isSymbolicLink()) throw new Error(`controlled input alias ${rel}`);
    if (i === parts.length - 1 && !info.isFile())
      throw new Error(`packet input ${rel} is not a regular file`);
  }
  return readFileBounded(root, rel, limit);
}

/**
 * Refuses an empty selection, unsafe or repeated names, and names outside
 * `allowed`. Only a null `allowed` skips that check; an empty list refuses
 * every name.
 */
export function validateAggregateSelection(
  selected: readonly string[] | null,
  allowed: readonly string[] | null,
): void {
  if (!selected || selected.length === 0)
    throw new Error("empty aggregate selection");
  const seen = new Set<string>();
  for (const name of selected) {
    let portable = true;
    try {
      portablePath(name);
    } catch {
      portable = false;
    }
    if (!portable || name.includes("/") || seen.has(name))
      throw new Error(
        `unsafe or duplicate aggregate selection ${quoteDiagnostic(name)}`,
      );
    seen.add(name);
    if (allowed !== null && !allowed.includes(name))
      throw new Error(`unknown aggregate selection ${quoteDiagnostic(name)}`);
  }
}
