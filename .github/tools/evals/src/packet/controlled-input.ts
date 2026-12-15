import {
  ErrNotExist,
  FilesystemError,
  isNotExist,
} from "../platform/fs-error.ts";
import { simpleFoldKey } from "../encoding/text.ts";
import { portablePath } from "../storage/paths.ts";
import { readBounded } from "../storage/read.ts";
import type { Root } from "../storage/root.ts";
import { dir, isInsideRepo, join } from "./slash-path.ts";
import { MAX_GUIDANCE_LINKS } from "./target.ts";
import {
  isAbsoluteOrVolumeAliasTarget,
  openPacketFile,
  readPacketFile,
} from "./root.ts";

type SameOwner = ((from: string, to: string) => boolean) | null;
const native = (rel: string) =>
  process.platform === "win32" ? rel.replaceAll("/", "\\") : rel;
const slash = (rel: string) =>
  process.platform === "win32" ? rel.replaceAll("\\", "/") : rel;
const prefixed = (label: string, cause: unknown) =>
  new Error(
    `${label}: ${cause instanceof Error ? cause.message : String(cause)}`,
    { cause },
  );

// Enumeration accepts slash paths. Use the native spelling for the path
// suffix in diagnostics while preserving the root and failure details.
async function readParent(root: Root, parent: string) {
  try {
    return await root.readDir(parent);
  } catch (cause) {
    if (
      process.platform !== "win32" ||
      !(cause instanceof FilesystemError) ||
      native(parent) === parent
    )
      throw cause;
    const offset = cause.path.length - parent.length;
    if (
      cause.path === parent ||
      (offset > 0 &&
        cause.path.endsWith(parent) &&
        /[\\/]/.test(cause.path[offset - 1]!))
    ) {
      throw new FilesystemError(
        cause.op,
        cause.path.slice(0, offset) + native(parent),
        cause.kind,
        cause.detail,
        { cause },
      );
    }
    throw cause;
  }
}

async function nextConfigurationLink(
  root: Root,
  rel: string,
  current: string,
  follow: boolean,
): Promise<string> {
  const parts = current.split("/");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const entries = await readParent(
      root,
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
    if (!exact) throw prefixed(rel, ErrNotExist);
    const prefix = parts.slice(0, i + 1).join("/");
    const info = await root.lstat(native(prefix));
    if (info.isIrregular())
      throw new Error(
        `controlled input alias ${rel}: irregular entry ${prefix}`,
      );
    if (!info.isSymbolicLink()) continue;
    if (!follow) throw new Error(`controlled input alias ${rel}`);
    const target = await root.readlink(native(prefix));
    if (isAbsoluteOrVolumeAliasTarget(target) || slash(target).startsWith("/"))
      throw new Error(`controlled input alias ${rel}: absolute symlink target`);
    const next = join(dir(prefix), slash(target), parts.slice(i + 1).join("/"));
    if (!isInsideRepo(next))
      throw new Error(
        `controlled input alias ${rel}: symlink target leaves the repository`,
      );
    return next;
  }
  return "";
}

/** Applies controlled case, irregular-entry and per-transition owner policies over a borrowed Root. */
export async function walkConfigurationInput(
  root: Root,
  rel: string,
  sameOwner: SameOwner,
): Promise<string> {
  let current = rel;
  for (let links = 0; ; links++) {
    if (links > MAX_GUIDANCE_LINKS)
      throw new Error(`controlled input alias ${rel}: symlink loop`);
    try {
      portablePath(current);
    } catch (cause) {
      if (current !== rel)
        throw prefixed(`controlled input alias ${rel}`, cause);
      throw cause;
    }
    const next = await nextConfigurationLink(
      root,
      rel,
      current,
      sameOwner !== null,
    );
    if (next === "") return current;
    if (!sameOwner!(current, next))
      throw new Error(
        `controlled input alias ${rel}: symlink crosses an ownership boundary`,
      );
    current = next;
  }
}

/** Reads the resolved regular descriptor without taking ownership of the root. */
export async function readGuidanceInput(
  root: Root,
  rel: string,
  sameOwner: SameOwner,
): Promise<Buffer> {
  return readPacketFile(
    root,
    await walkConfigurationInput(root, rel, sameOwner),
  );
}

/** Reads a controlled input with no aliases and no byte limit. */
export async function readConfigurationInput(
  root: Root,
  rel: string,
): Promise<Buffer> {
  return readConfigurationInputBounded(root, rel, 0);
}

/** Enforces the optional byte limit while retaining packet's ignored-close policy. */
export async function readConfigurationInputBounded(
  root: Root,
  rel: string,
  maxBytes: number,
): Promise<Buffer> {
  await walkConfigurationInput(root, rel, null);
  if (maxBytes === 0) return readPacketFile(root, rel);
  const file = await openPacketFile(root, rel);
  try {
    return await readBounded(file, maxBytes);
  } catch (cause) {
    throw prefixed(rel, cause);
  } finally {
    try {
      await file.close();
    } catch {
      /* Close errors do not replace the read result. */
    }
  }
}

/** Reports only classified absence; directories and all other failures are present for this policy. */
export async function missingFromTree(
  root: Root,
  rel: string,
  sameOwner: SameOwner,
): Promise<boolean> {
  try {
    await readGuidanceInput(root, rel, sameOwner);
    return false;
  } catch (cause) {
    return isNotExist(cause);
  }
}
