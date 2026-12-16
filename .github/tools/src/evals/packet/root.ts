import { constants } from "node:fs";
import path from "node:path";
import type { Root, RootedFile } from "../storage/root.ts";
import { dir, join, isInsideRepo } from "./slash-path.ts";

/** Identifies directories refused as packet file inputs. */
export class PacketDirectoryError extends Error {
  constructor(rel: string) {
    super(`${rel}: not a regular file`);
    this.name = "PacketDirectoryError";
  }
}
const native = (rel: string) =>
  process.platform === "win32" ? rel.replaceAll("/", "\\") : rel;

// The Windows volume parser works on bytes, allows non-letter drive prefixes,
// and treats a lone leading separator as root-relative rather than absolute.
function hasWindowsVolume(target: string): boolean {
  const name = Buffer.from(target).toString("latin1").replaceAll("\\", "/");
  if (name.length >= 2 && name[1] === ":") return true;
  if (!name.startsWith("/")) return false;
  const hasPrefix = (value: string, prefix: string) =>
    value.slice(0, prefix.length).replace(/[a-z]/g, (c) => c.toUpperCase()) ===
      prefix.toUpperCase() &&
    (value.length === prefix.length || value[prefix.length] === "/");
  const uncLength = (start: number) => {
    let separators = 0;
    for (let i = start; i < name.length; i++)
      if (name[i] === "/" && ++separators === 2) return i;
    return name.length;
  };
  let length: number;
  if (["//.", "//?", "/??"].some((prefix) => hasPrefix(name, prefix))) {
    if (name.length === 3) return true;
    if (hasPrefix(name.slice(4), "UNC")) length = uncLength(8);
    else {
      const separator = name.indexOf("/", 4);
      length = separator === -1 ? name.length : separator;
    }
  } else if (name.startsWith("//")) length = uncLength(2);
  else return false;
  return !name.slice(0, length).split("/").includes("..");
}

/** Reports absolute alias targets and Windows volume-qualified targets. */
export function isAbsoluteOrVolumeAliasTarget(target: string): boolean {
  return process.platform === "win32"
    ? hasWindowsVolume(target)
    : path.isAbsolute(target);
}
const prefixed = (rel: string, cause: unknown) =>
  new Error(
    `${rel}: ${cause instanceof Error ? cause.message : String(cause)}`,
    { cause },
  );
async function closeIgnored(file: RootedFile): Promise<void> {
  try {
    await file.close();
  } catch {
    /* Close errors do not replace the read result. */
  }
}

/** Opens a caller-owned Root input without blocking on an unwritten FIFO. */
export async function openPacketInput(
  root: Root,
  rel: string,
): Promise<RootedFile> {
  return root.open(
    native(rel),
    constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
  );
}
/** Validates the descriptor subsequently used for reading; the root remains owned by the caller. */
export async function openPacketFile(
  root: Root,
  rel: string,
): Promise<RootedFile> {
  let file: RootedFile;
  try {
    file = await openPacketInput(root, rel);
  } catch (cause) {
    throw prefixed(rel, cause);
  }
  let info;
  try {
    info = await file.stat();
  } catch (cause) {
    await closeIgnored(file);
    throw prefixed(rel, cause);
  }
  if (!info.isFile()) {
    await closeIgnored(file);
    if (info.isDirectory()) throw new PacketDirectoryError(rel);
    throw new Error(`${rel}: not a regular file`);
  }
  return file;
}
/** Reads the validated handle, returning no partial bytes after a read error. */
export async function readPacketFile(root: Root, rel: string): Promise<Buffer> {
  const file = await openPacketFile(root, rel);
  try {
    const chunks: Buffer[] = [];
    for (;;) {
      const buffer = Buffer.allocUnsafe(64 * 1024);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) return Buffer.concat(chunks);
      chunks.push(buffer.subarray(0, bytesRead));
    }
  } catch (cause) {
    throw prefixed(rel, cause);
  } finally {
    await closeIgnored(file);
  }
}

/** Resolves legacy aliases one hop per iteration. */
export async function resolveLegacyInput(
  root: Root,
  rel: string,
): Promise<string> {
  let current = rel;
  for (let hop = 0; hop < 40; hop++) {
    const parts = current.split("/");
    let changed = false;
    for (let i = 0; i < parts.length; i++) {
      const prefix = parts.slice(0, i + 1).join("/");
      let info;
      try {
        info = await root.lstat(native(prefix));
      } catch (cause) {
        throw prefixed(rel, cause);
      }
      if (!info.isSymbolicLink()) continue;
      const target = await root.readlink(native(prefix));
      if (isAbsoluteOrVolumeAliasTarget(target))
        throw new Error(`${rel}: path escapes from parent`);
      current = join(
        dir(prefix),
        process.platform === "win32" ? target.replaceAll("\\", "/") : target,
        parts.slice(i + 1).join("/"),
      );
      if (!isInsideRepo(current))
        throw new Error(`${rel}: path escapes from parent`);
      changed = true;
      break;
    }
    if (!changed) return current;
  }
  throw new Error(`packet input alias ${rel}: too many symlinks`);
}
/** Resolves legacy policy before reading through the checked Root. */
export async function readLegacyPacketFile(
  root: Root,
  rel: string,
): Promise<Buffer> {
  return readPacketFile(root, await resolveLegacyInput(root, rel));
}
