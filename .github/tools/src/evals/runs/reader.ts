import { ErrNotExist } from "../platform/fs-error.ts";
import { quoteDiagnostic, simpleFoldKey } from "../encoding/text.ts";
import type { AssetKind } from "../results/kind.ts";
import { portablePath } from "../storage/paths.ts";
import {
  readFileBounded,
  readOpenedFileBounded,
  type OpenedFile,
} from "../storage/read.ts";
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
 * Memoizes simple-case-folded lookup tables per immutable directory listing
 * array reference (e.g. returned by `cachedReadRoot`), turning repeated O(E)
 * directory scans in `readInputBounded` into O(1) lookups.
 */
const foldedDirIndexCache = new WeakMap<
  readonly { name: string; isDirectory: boolean }[],
  Map<string, string | null>
>();

function foldedDirIndex(
  entries: readonly { name: string; isDirectory: boolean }[],
): Map<string, string | null> {
  let index = foldedDirIndexCache.get(entries);
  if (index === undefined) {
    index = new Map<string, string | null>();
    for (const entry of entries) {
      const key = simpleFoldKey(entry.name);
      const existing = index.get(key);
      if (existing === undefined) index.set(key, entry.name);
      else if (existing !== entry.name) index.set(key, null);
    }
    foldedDirIndexCache.set(entries, index);
  }
  return index;
}

function assertExactEntry(
  entries: readonly { name: string; isDirectory: boolean }[],
  part: string,
  displayRel: string,
): void {
  const actual = foldedDirIndex(entries).get(simpleFoldKey(part));
  if (actual === undefined)
    throw new Error(`${displayRel}: ${ErrNotExist.message}`, {
      cause: ErrNotExist,
    });
  if (actual !== part) throw new Error(`ambiguous case alias ${displayRel}`);
}

async function readInputBoundedWithDisplay(
  root: Root,
  localRel: string,
  displayRel: string,
  displayPrefix: string,
  limit: number,
): Promise<Buffer> {
  portablePath(localRel);
  const parts = localRel.split("/");
  let localPrefix = "";
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    // Root enumeration takes slash names, so the parent is never converted.
    const entries = await root.readDir(i === 0 ? "." : localPrefix);
    assertExactEntry(entries, part, displayRel);
    localPrefix = i === 0 ? part : `${localPrefix}/${part}`;
    const info = await root.lstat(native(localPrefix));
    const fullPrefix =
      displayPrefix === "" ? localPrefix : `${displayPrefix}/${localPrefix}`;
    // Report a Windows junction as an irregular entry first.
    if (info.isIrregular())
      throw new Error(
        `controlled input alias ${displayRel}: irregular entry ${fullPrefix}`,
      );
    if (info.isSymbolicLink())
      throw new Error(`controlled input alias ${displayRel}`);
    if (i === parts.length - 1 && !info.isFile())
      throw new Error(`packet input ${displayRel} is not a regular file`);
  }
  if (localRel === displayRel) return readFileBounded(root, localRel, limit);
  let handle: OpenedFile;
  try {
    handle = await root.open(localRel);
  } catch (cause) {
    throw new Error(
      `open ${displayRel}: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
  return readOpenedFileBounded(handle, displayRel, limit);
}

/**
 * Verifies every component of `dirRel` inside `root` is a case-exact,
 * non-symlink, non-irregular directory. Returns false (without throwing) when
 * any component is absent, aliased, linked, irregular, or not a directory so
 * callers can fall back to full-path reads that preserve exact diagnostics.
 */
export async function verifyDirectoryPrefix(
  root: Root,
  dirRel: string,
): Promise<boolean> {
  try {
    portablePath(dirRel);
    const parts = dirRel.split("/");
    let prefix = "";
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      const entries = await root.readDir(i === 0 ? "." : prefix);
      if (foldedDirIndex(entries).get(simpleFoldKey(part)) !== part)
        return false;
      prefix = i === 0 ? part : `${prefix}/${part}`;
      const info = await root.lstat(native(prefix));
      if (info.isIrregular() || info.isSymbolicLink() || !info.isDirectory())
        return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads `localRel` through an already-verified sub-root opened at `prefixRel`,
 * reporting all diagnostics against `${prefixRel}/${localRel}`.
 */
export function readInputBoundedFromSubRoot(
  subRoot: Root,
  localRel: string,
  prefixRel: string,
  limit: number,
): Promise<Buffer> {
  return readInputBoundedWithDisplay(
    subRoot,
    localRel,
    `${prefixRel}/${localRel}`,
    prefixRel,
    limit,
  );
}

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
export function readInputBounded(
  root: Root,
  rel: string,
  limit: number,
): Promise<Buffer> {
  return readInputBoundedWithDisplay(root, rel, rel, "", limit);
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
