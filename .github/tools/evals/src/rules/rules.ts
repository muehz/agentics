import { lstatSync, readdirSync, readFileSync, type Stats } from "node:fs";
import path from "node:path";
import {
  DIRECTORY_OPEN_OP,
  fromNodeError,
  FilesystemError,
} from "../platform/fs-error.ts";
import { quoteDiagnostic, oneLine, sortBytes } from "../encoding/text.ts";
import { isLocal } from "../repo/is-local.ts";

export interface Failure {
  rule: string;
  path: string;
  message: string;
}

export { oneLine };

export class RepoLinkError extends Error {
  readonly path: string;

  constructor(componentPath: string) {
    super(`${componentPath}: symlinks are not supported`);
    this.name = "RepoLinkError";
    this.path = componentPath;
  }
}

function lstat(full: string): Stats {
  try {
    return lstatSync(full);
  } catch (error) {
    throw fromNodeError("lstat", full, error as NodeJS.ErrnoException);
  }
}

function directoryNames(full: string): string[] {
  try {
    return readdirSync(full);
  } catch {
    // An unreadable directory contributes no matches.
    return [];
  }
}

export function assetFiles(repoRoot: string): string[] {
  const root = path.join(repoRoot, "skills");
  let info: Stats;
  try {
    info = lstat(root);
  } catch {
    return [];
  }
  if (info.isSymbolicLink()) return [];
  const result: string[] = [];
  for (const name of sortBytes(directoryNames(root))) {
    const parent = path.join(root, name);
    try {
      info = lstat(parent);
    } catch {
      continue;
    }
    if (info.isSymbolicLink() || !info.isDirectory()) continue;
    if (!directoryNames(parent).includes("SKILL.md")) continue;
    const rel = path.join("skills", name, "SKILL.md");
    info = lstat(path.join(repoRoot, rel));
    if (!info.isSymbolicLink()) result.push(rel.split(path.sep).join("/"));
  }
  return sortBytes(result);
}

export function checkRepoPath(repoRoot: string, rel: string): void {
  if (!isLocal(rel))
    throw new Error(`non-local repository path ${quoteDiagnostic(rel)}`);
  let full = repoRoot;
  let componentPath = "";
  for (const component of path.normalize(rel).split(path.sep)) {
    full = path.join(full, component);
    componentPath = path.join(componentPath, component);
    if (lstat(full).isSymbolicLink())
      throw new RepoLinkError(componentPath.split(path.sep).join("/"));
  }
}

export function readRepoFile(repoRoot: string, rel: string): string {
  checkRepoPath(repoRoot, rel);
  const full = path.join(repoRoot, rel);
  try {
    return readFileSync(full, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EISDIR")
      throw new FilesystemError(
        "read",
        full,
        "other",
        process.platform === "win32" ? "Incorrect function." : "is a directory",
      );
    throw fromNodeError("open", full, error as NodeJS.ErrnoException);
  }
}

export function immediateDirs(repoRoot: string, rel: string): string[] {
  const full = path.join(repoRoot, rel);
  try {
    if (lstat(full).isSymbolicLink()) return [];
    try {
      return sortBytes(
        readdirSync(full, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name),
      );
    } catch (error) {
      // Normalize the non-directory error to the platform's directory diagnostic.
      if ((error as NodeJS.ErrnoException).code === "ENOTDIR")
        throw new FilesystemError(
          process.platform === "win32" ? "open" : DIRECTORY_OPEN_OP,
          full,
          process.platform === "win32" ? "not-exist" : "other",
          process.platform === "win32"
            ? "The system cannot find the path specified."
            : "not a directory",
        );
      throw fromNodeError("open", full, error as NodeJS.ErrnoException);
    }
  } catch (error) {
    // Keep the raw path error as the cause so callers can inspect a missing directory.
    throw new Error(`skills: reading ${rel}: ${(error as Error).message}`, {
      cause: error,
    });
  }
}
