import {
  lstatSync,
  readFileSync,
  readdirSync,
  statSync,
  type Dirent,
  type Stats,
} from "node:fs";
import { join } from "node:path";
import { fromNodeError, FilesystemError } from "../platform/fs-error.ts";
import {
  createWindowsPathValidator,
  WindowsPathCapabilityError,
} from "./windows-path.ts";

export type TreeKind = "file" | "dir" | "symlink" | "other";
export interface TreeInfo {
  kind: TreeKind;
  size: number;
}
export interface TreeEntry {
  name: string;
  kind: TreeKind;
}
export interface Tree {
  lstat(path: string): TreeInfo;
  stat(path: string): TreeInfo;
  readFile(path: string): Buffer;
  readDir(path: string): TreeEntry[];
}

const validWindowsPath = createWindowsPathValidator();

function validPath(path: string): boolean {
  return (
    path === "." ||
    (path !== "" &&
      !path.includes("\0") &&
      path
        .split("/")
        .every((part) => part !== "" && part !== "." && part !== "..") &&
      (process.platform !== "win32" || validWindowsPath(path)))
  );
}

function kind(value: Stats | Dirent): TreeKind {
  if (value.isFile()) return "file";
  if (value.isDirectory()) return "dir";
  if (value.isSymbolicLink()) return "symlink";
  return "other";
}

function byteOrder(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

export function dirTree(root: string): Tree {
  function perform<T>(
    op: string,
    path: string,
    action: (fullPath: string) => T,
  ): T {
    if (!validPath(path))
      throw new FilesystemError(op, path, "other", "invalid argument");
    try {
      return action(join(root, path));
    } catch (err) {
      throw fromNodeError(
        op,
        path,
        err as NodeJS.ErrnoException,
        process.platform,
        join(root, path),
      );
    }
  }
  return {
    lstat: (path) =>
      perform("lstat", path, (full) => {
        const info = lstatSync(full);
        return { kind: kind(info), size: info.size };
      }),
    stat: (path) =>
      perform("stat", path, (full) => {
        const info = statSync(full);
        return { kind: kind(info), size: info.size };
      }),
    readFile: (path) => perform("open", path, (full) => readFileSync(full)),
    readDir: (path) =>
      perform("readdir", path, (full) =>
        readdirSync(full, { withFileTypes: true })
          .map((entry) => ({ name: entry.name, kind: kind(entry) }))
          .sort((a, b) => byteOrder(a.name, b.name)),
      ),
  };
}

export function walkDir(
  tree: Tree,
  dir: string,
  visit: (path: string, info: TreeInfo) => void,
): void {
  const info = tree.lstat(dir);
  visit(dir, info);
  if (info.kind !== "dir") return;
  for (const entry of tree.readDir(dir))
    walkDir(tree, dir === "." ? entry.name : `${dir}/${entry.name}`, visit);
}

export function glob(tree: Tree, pattern: string): string[] {
  if (!pattern.includes("*")) {
    try {
      tree.stat(pattern);
      return [pattern];
    } catch (error) {
      if (error instanceof WindowsPathCapabilityError) throw error;
      return [];
    }
  }
  const segments = pattern.split("/");
  let candidates = [""];
  for (const segment of segments) {
    const next: string[] = [];
    for (const prefix of candidates) {
      if (segment === "*") {
        try {
          for (const entry of tree.readDir(prefix || "."))
            next.push(prefix ? `${prefix}/${entry.name}` : entry.name);
        } catch (error) {
          if (error instanceof WindowsPathCapabilityError) throw error;
          /* Like fs.Glob, unreadable directories contribute no matches. */
        }
      } else {
        const path = prefix ? `${prefix}/${segment}` : segment;
        try {
          tree.lstat(path);
          next.push(path);
        } catch (error) {
          if (error instanceof WindowsPathCapabilityError) throw error;
          /* Missing entries are not matches. */
        }
      }
    }
    candidates = next;
  }
  return candidates.sort(byteOrder);
}
