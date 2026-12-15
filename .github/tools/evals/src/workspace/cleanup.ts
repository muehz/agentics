import { constants, fchmod } from "node:fs";
import { lstat, rm } from "node:fs/promises";
import { promisify } from "node:util";
import { isNotExist } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { openRoot, type Root } from "../storage/root.ts";

const fchmodAsync = promisify(fchmod);
const maxCleanupDepth = 128;

function isMissing(cause: unknown): boolean {
  const code = (cause as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR" || isNotExist(cause);
}

function isSkippableRaceOrTypeError(cause: unknown): boolean {
  if (isMissing(cause)) return true;
  const code = (cause as NodeJS.ErrnoException | undefined)?.code;
  if (
    code === "ELOOP" ||
    code === "EISDIR" ||
    code === "EPERM" ||
    code === "EACCES" ||
    code === "EINVAL"
  ) {
    return true;
  }
  const msg = cause instanceof Error ? cause.message : "";
  return (
    msg.includes("path changed during rooted open") ||
    msg.includes("path escapes from parent") ||
    msg.includes("not a directory")
  );
}

async function fchmodRootedEntry(
  dirRoot: Root,
  name: string,
  expectedKind: "file" | "directory",
  mode: number,
): Promise<void> {
  const flags =
    constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0);
  let handle;
  try {
    handle = await dirRoot.open(name, flags);
  } catch (cause) {
    if (isSkippableRaceOrTypeError(cause)) return;
    throw cause;
  }
  try {
    const st = await handle.stat();
    const matches =
      expectedKind === "directory" ? st.isDirectory() : st.isFile();
    if (!matches) return;
    await fchmodAsync(handle.fd, mode);
  } catch (cause) {
    if (isSkippableRaceOrTypeError(cause)) return;
    throw cause;
  } finally {
    await handle.close().catch(() => {});
  }
}

/**
 * Recursively clears read-only attributes inside an opened `Root` using only
 * rooted, no-follow handles and descriptor-based `fchmod(fd, mode)`.
 *
 * Unlike path-based `lstat` -> `chmod(path)`, every permission change operates
 * strictly on an already-opened, identity-verified file descriptor obtained
 * with `O_NOFOLLOW` and rooted parent verification, and subdirectory traversal
 * opens a separate child `Root` (`openRoot`) so a concurrent symlink swap by a
 * detached subject process can never alter permissions or traverse outside the
 * disposable workspace tree.
 */
export async function makeRootTreeWritable(
  dirRoot: Root,
  depth = 0,
): Promise<void> {
  if (depth > maxCleanupDepth) return;
  if (process.platform !== "win32") {
    await fchmodRootedEntry(dirRoot, ".", "directory", 0o700);
  }
  let entries;
  try {
    entries = await dirRoot.readDir(".");
  } catch (cause) {
    if (isSkippableRaceOrTypeError(cause)) return;
    throw cause;
  }
  for (const entry of entries) {
    let info;
    try {
      info = await dirRoot.lstat(entry.name);
    } catch (cause) {
      if (isSkippableRaceOrTypeError(cause)) continue;
      throw cause;
    }
    if (info.isSymbolicLink() || info.isIrregular()) continue;
    if (info.isDirectory()) {
      if (process.platform !== "win32") {
        await fchmodRootedEntry(dirRoot, entry.name, "directory", 0o700);
      }
      if (!dirRoot.openRoot) continue;
      let childRoot: Root;
      try {
        childRoot = await dirRoot.openRoot(entry.name);
      } catch (cause) {
        if (isSkippableRaceOrTypeError(cause)) continue;
        throw cause;
      }
      try {
        await makeRootTreeWritable(childRoot, depth + 1);
      } finally {
        await childRoot.close().catch(() => {});
      }
      continue;
    }
    if (info.isFile()) {
      await fchmodRootedEntry(dirRoot, entry.name, "file", 0o600);
    }
  }
}

/**
 * Clears read-only attributes within `targetDir` using rooted no-follow handles
 * and `fchmod`. Never follows a symlink at `targetDir` or any descendant.
 */
export async function makeWorkspaceTreeWritable(
  targetDir: string,
): Promise<void> {
  let info;
  try {
    info = await lstat(nodeFsPath(targetDir));
  } catch (cause) {
    if (isMissing(cause)) return;
    throw cause;
  }
  if (info.isSymbolicLink() || !info.isDirectory()) return;
  let root: Root;
  try {
    root = await openRoot(targetDir);
  } catch (cause) {
    if (isSkippableRaceOrTypeError(cause)) return;
    throw cause;
  }
  try {
    await makeRootTreeWritable(root, 0);
  } finally {
    await root.close().catch(() => {});
  }
}

/**
 * Removes a disposable workspace or capture directory cleanly on both POSIX
 * and Windows. When an initial `rm` fails (for example due to read-only `.git`
 * pack/object files on Windows or `chmod a-w` directories on POSIX), clears
 * read-only attributes via rooted no-follow handles + `fchmod` and retries
 * removal.
 */
export async function removeWorkspaceTree(targetDir: string): Promise<void> {
  const fsTarget = nodeFsPath(targetDir);
  try {
    await rm(fsTarget, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 50,
    });
    return;
  } catch (cause) {
    if (isMissing(cause)) return;
  }
  await makeWorkspaceTreeWritable(targetDir);
  await rm(fsTarget, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}
