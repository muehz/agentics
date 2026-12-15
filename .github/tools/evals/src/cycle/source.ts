import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { join, sep, win32 } from "node:path";
import { computeDigest } from "../digest/digest.ts";
import { message } from "../platform/error-message.ts";
import { childEnvironment } from "../platform/child-environment.ts";
import { quoteDiagnostic, toLower, trimSpace } from "../encoding/text.ts";
import {
  GitBlobError,
  load,
  resolve,
  revisionTree,
  type LinkTree,
} from "../gittree/tree.ts";
import { portablePacketPath } from "../packet/references.ts";
import type { PacketTarget } from "../packet/target.ts";
import { ExecutableLookupError, lookPath } from "../process/resolve.ts";
import { tempDirectory } from "../provider/temp-directory.ts";
import { walkDir } from "../repo/tree.ts";
import {
  createWindowsPathValidator,
  WindowsPathCapabilityError,
} from "../repo/windows-path.ts";
import type { CycleSourceValue } from "../runs/schema.ts";
import type { Config, Source, SymlinkCreator } from "./config.ts";
import { PreflightError } from "./preflight.ts";

/**
 * A host that cannot create a committed symlink. The export cannot match the
 * commit there, and no rerun on this host can fix it, so the cycle exits as
 * for an argument error. `cause` is the host error.
 */
export class SymlinkError extends Error {
  /** The slash-separated path of the committed link. */
  readonly path: string;

  constructor(path: string, cause: unknown) {
    super(`--ref cannot recreate symlink ${path}: ${message(cause)}`, {
      cause,
    });
    this.name = "SymlinkError";
    this.path = path;
  }
}

/** Selects the checkout or the exact exported ref before preflight. */
export async function sourceFor(
  signal: AbortSignal,
  config: Config,
  symlink?: SymlinkCreator,
): Promise<Source> {
  if (config.ref !== "")
    return refSourceWith(
      signal,
      config.repoRoot,
      config.ref,
      symlink ?? createSymlink,
    );
  return worktreeSource(config.repoRoot);
}

/**
 * Exports commit-ish `ref` from the repository at `repoRoot` into a new
 * temporary directory. Every blob keeps its exact bytes (no autocrlf or export
 * attributes), and a symlink is recreated with its stored target, so each
 * packet builder applies the same symlink rules it applies to the checkout.
 * An entry name that is not a portable path fails the export; submodules
 * carry no content. The directory is symlink-resolved because configuration
 * packets refuse a root under a symlinked ancestor, such as macOS /var.
 */
export function refSource(
  signal: AbortSignal,
  repoRoot: string,
  ref: string,
): Promise<Source> {
  return refSourceWith(signal, repoRoot, ref, createSymlink);
}

/** refSource with the symlink creation a test replaces. */
export async function refSourceWith(
  signal: AbortSignal,
  repoRoot: string,
  ref: string,
  symlink: SymlinkCreator,
): Promise<Source> {
  try {
    // The process environment, because that is where the git calls below
    // look for the executable.
    lookPath("git", {
      env: process.env,
      platform: process.platform,
      cwd: process.cwd(),
    });
  } catch (error) {
    // A lookup the host cannot perform is not evidence that git is absent.
    if (!(error instanceof ExecutableLookupError)) throw error;
    throw new PreflightError("--ref needs git on PATH: " + error.message);
  }
  let prefix: string;
  try {
    prefix = gitOutput(signal, repoRoot, "rev-parse", "--show-prefix");
  } catch (error) {
    throw new PreflightError(
      "--ref needs a git checkout: " + repoRoot + ": " + message(error),
    );
  }
  if (prefix !== "")
    throw new PreflightError(
      "--ref needs --repo at the repository's top level: " + repoRoot,
    );
  let commit: string;
  try {
    commit = resolve(repoRoot, ref);
  } catch {
    throw new PreflightError(
      `unknown ref ${quoteDiagnostic(ref)}: not a commit in ${repoRoot}`,
    );
  }
  const failed = (error: unknown) =>
    new PreflightError("export " + commit + ": " + message(error));
  let tree: LinkTree;
  try {
    tree = load(repoRoot, commit);
  } catch (error) {
    throw failed(error);
  }
  checkExportable(tree, commit);
  // Asked for on every export: the temporary directory follows the
  // environment, which can change between two exports in one process.
  const parent = await tempDirectory();
  let directory: string;
  try {
    directory = await mkdtemp(
      parent + (/[\\/]$/.test(parent) ? "" : sep) + "agentics-evals-ref-",
    );
  } catch (error) {
    throw failed(error);
  }
  // rm unlinks a recreated link rather than descending into its target.
  const remove = () => rm(directory, { recursive: true, force: true });
  try {
    try {
      // The native call: the JavaScript resolver keeps Windows short names.
      directory = await realpath(directory);
    } catch (error) {
      throw failed(error);
    }
    await writeExport(tree, directory, symlink, failed);
  } catch (error) {
    await remove().catch(() => {});
    throw error;
  }
  return { root: directory, record: { kind: "ref", ref, commit }, remove };
}

/**
 * Refuses a tree before anything is written. Git accepts `\` inside a tree
 * entry name and Windows reads it as a separator, so `..\..\x` would land
 * outside the export there. Names follow the packet builders' portable-path
 * rule, which is identical on every host, so one commit exports the same
 * everywhere; the Windows name classifier stays as a second, host-side check.
 */
function checkExportable(tree: LinkTree, commit: string): void {
  // Only Windows has names the portable rule accepts and the host refuses;
  // elsewhere the rule already covers empty, rooted and escaping paths.
  const local =
    process.platform === "win32" ? createWindowsPathValidator() : () => true;
  const seen = new Map<string, string>();
  const refuse = (detail: string) =>
    new PreflightError("--ref supports portable paths only: " + detail);
  try {
    walkDir(tree, ".", (p) => {
      if (p === ".") return;
      if (!portable(p) || !local(p)) throw refuse(p);
      // A case-insensitive host aliases these, so the later write would
      // replace the earlier one there and nowhere else.
      const key = toLower(p);
      const earlier = seen.get(key);
      if (earlier !== undefined)
        throw refuse(p + " and " + earlier + " differ only in case");
      seen.set(key, p);
    });
  } catch (error) {
    // A classifier the host cannot run says nothing about the name.
    if (
      error instanceof PreflightError ||
      error instanceof WindowsPathCapabilityError
    )
      throw error;
    throw new PreflightError("export " + commit + ": " + message(error));
  }
}

function portable(p: string): boolean {
  try {
    portablePacketPath(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Writes `tree` under `directory`. Symlinks are created last: every name is
 * already portable and no link exists while directories and files are
 * written, so no write can resolve outside the export, and Windows makes a
 * directory link only when the target already exists as a directory. Link
 * targets are not checked here; each packet builder that reads one applies
 * its own rules.
 */
async function writeExport(
  tree: LinkTree,
  directory: string,
  symlink: SymlinkCreator,
  failed: (error: unknown) => PreflightError,
): Promise<void> {
  const links: string[] = [];
  try {
    walkDir(tree, ".", (p, info) => {
      const name = join(directory, native(p));
      if (info.kind === "dir")
        mkdirSync(name, { recursive: true, mode: 0o755 });
      else if (info.kind === "symlink") links.push(p);
      // Every file gets one mode; a blob's executable bit is not carried over.
      else writeFileSync(name, tree.readFile(p), { mode: 0o644 });
    });
  } catch (error) {
    throw failed(error);
  }
  for (const p of links) {
    let target: string;
    try {
      target = tree.readLink(p);
    } catch (error) {
      throw failed(error);
    }
    try {
      await symlink(directory, target, native(p));
    } catch (error) {
      throw new SymlinkError(p, error);
    }
  }
}

function native(slashPath: string): string {
  return sep === "/" ? slashPath : slashPath.split("/").join(sep);
}

/**
 * Creates the link `name` under `directory` holding `target`. Windows links
 * come in a file and a directory flavour. Pass the flavour explicitly to
 * classify absolute and escaping targets without inspecting their referents.
 */
async function createSymlink(
  directory: string,
  target: string,
  name: string,
): Promise<void> {
  if (process.platform !== "win32")
    return symlink(target, join(directory, name));
  return symlink(
    target,
    join(directory, name),
    windowsLinkType(directory, target, name),
  );
}

/**
 * Creates a directory link only when the target is relative to the link's
 * own directory and resolves, without
 * leaving the export, to an existing directory.
 */
function windowsLinkType(
  directory: string,
  target: string,
  name: string,
): "dir" | "file" {
  const old = target.replaceAll("/", "\\");
  if (old === "" || rooted(old)) return "file";
  const parent = win32.dirname(name);
  return insideDirectory(directory, parent === "." ? old : parent + "\\" + old)
    ? "dir"
    : "file";
}

// Maximum links followed by a single rooted path resolution.
const maxSymlinks = 8;

/**
 * Reports whether `path`, taken from `directory`, names a directory without
 * leaving it. Windows paths collapse `..` lexically before opening any
 * component, so a name that `..` cancels
 * need not exist, and each link met on the way is replaced by its target and
 * the path collapsed again. A rooted link target counts as leaving.
 */
function insideDirectory(directory: string, path: string): boolean {
  let parts = collapse(components(path));
  let followed = 0;
  let index = 0;
  while (parts !== undefined && index < parts.length) {
    try {
      const full = join(directory, ...parts.slice(0, index + 1));
      const info = lstatSync(full);
      if (info.isSymbolicLink()) {
        const link = readlinkSync(full);
        if (++followed > maxSymlinks || rooted(link)) return false;
        parts = collapse([
          ...parts.slice(0, index),
          ...components(link),
          ...parts.slice(index + 1),
        ]);
        index = 0;
        continue;
      }
      if (!info.isDirectory()) return false;
    } catch {
      return false;
    }
    index++;
  }
  return parts !== undefined;
}

/** Reports whether a Windows link target starts at a root or names a volume. */
function rooted(target: string): boolean {
  return target.startsWith("\\") || /^[A-Za-z]:/.test(target);
}

function components(path: string): string[] {
  return path.split(/[\\/]/).filter((part) => part !== "" && part !== ".");
}

/**
 * Removes each `..` with the component before it. undefined is a path that
 * climbs above its start or contains `?`.
 */
function collapse(parts: readonly string[]): string[] | undefined {
  const kept: string[] = [];
  for (const part of parts) {
    if (part.includes("?")) return undefined;
    if (part !== "..") kept.push(part);
    else if (kept.pop() === undefined) return undefined;
  }
  return kept;
}

/**
 * The checkout at `root`. Its commit and dirty stay null until
 * worktreeProvenance replaces the record after the agreement check.
 */
export function worktreeSource(root: string): Source {
  return {
    root,
    record: { kind: "worktree", commit: null, dirty: null },
    remove: async () => {},
  };
}

/**
 * Records the checkout's HEAD and whether `digest`, the digest the packets
 * were verified to hold, differs from the digest of the same inputs at that
 * commit. It runs after verification, so a commit made while packets were
 * built cannot leave an older commit beside the evaluated bytes. Outside a
 * repository, or before the first commit, commit and dirty are null; when
 * HEAD's inputs cannot be read, dirty is null. An input absent at HEAD fails
 * the digest there, which reads as dirty.
 */
export function worktreeProvenance(
  signal: AbortSignal,
  root: string,
  subject: PacketTarget,
  digest: string,
): { [key: string]: CycleSourceValue } {
  const record: { [key: string]: CycleSourceValue } = {
    kind: "worktree",
    commit: null,
    dirty: null,
  };
  // A git call cannot be interrupted once started, so an abort is honoured
  // before each one, with the result that call's failure would have given.
  if (signal.aborted) return record;
  let commit: string;
  try {
    commit = resolve(root, "HEAD");
  } catch {
    return record;
  }
  record.commit = commit;
  if (signal.aborted) return record;
  let tree: LinkTree;
  try {
    tree = revisionTree(root, commit, signal);
  } catch {
    return record;
  }
  record.dirty = headDiffers(tree, subject, digest);
  return record;
}

function headDiffers(
  tree: LinkTree,
  subject: PacketTarget,
  digest: string,
): boolean | null {
  // Only a skill has a digest; any other kind counts as one that failed.
  if (subject.kind !== "skill") return true;
  try {
    return computeDigest(tree, subject.name) !== digest;
  } catch (error) {
    if (error instanceof GitBlobError) return null;
    return true;
  }
}

function gitOutput(
  signal: AbortSignal,
  root: string,
  ...args: string[]
): string {
  // The call is synchronous, so an abort can only be honoured before it.
  if (signal.aborted) throw new Error("context canceled");
  const result = spawnSync("git", ["-C", root, ...args], {
    env: childEnvironment(process.env),
    windowsHide: true,
    shell: false,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    // Git's own stderr names causes such as safe.directory, which the bare
    // exit status does not.
    const stderr = trimSpace(result.stderr.toString());
    throw new Error(stderr !== "" ? stderr : `exit status ${result.status}`);
  }
  return trimSpace(result.stdout.toString());
}
