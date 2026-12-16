import { spawnSync } from "node:child_process";
import { posix } from "node:path";
import { FilesystemError } from "../platform/fs-error.ts";
import { childEnvironment } from "../platform/child-environment.ts";
import { quoteDiagnostic, sortBytes } from "../encoding/text.ts";
import type { Tree, TreeInfo } from "../repo/tree.ts";

const commitID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

class GitError extends Error {
  readonly status: number | null;
  readonly stderr: string;
  constructor(
    args: string[],
    status: number | null,
    stderr: string,
    cause?: Error,
  ) {
    super(
      `git ${args.join(" ")}: ${cause?.message ?? `exit status ${status}`}${stderr ? `: ${stderr}` : ""}`,
    );
    this.status = status;
    this.stderr = stderr;
  }
}

function git(root: string, args: string[], input?: Buffer): Buffer {
  const result = spawnSync("git", ["-C", root, ...args], {
    env: childEnvironment(process.env),
    input,
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
    shell: false,
  });
  if (result.error || result.status !== 0)
    throw new GitError(
      args,
      result.status,
      result.stderr?.toString().trim() ?? "",
      result.error,
    );
  return result.stdout;
}

function quietFailure(error: unknown): boolean {
  return error instanceof GitError && error.status === 1 && error.stderr === "";
}

export function resolve(root: string, ref: string): string {
  if (!ref || ref.startsWith("-"))
    throw new Error(`invalid ref ${quoteDiagnostic(ref)}`);
  try {
    return git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])
      .toString()
      .trim();
  } catch (error) {
    if (quietFailure(error))
      throw new Error(
        `resolve ${quoteDiagnostic(ref)}: no commit by that name in ${root}`,
      );
    throw new Error(
      `resolve ${quoteDiagnostic(ref)}: ${(error as Error).message}`,
      {
        cause: error,
      },
    );
  }
}

export function mergeBase(root: string, a: string, b: string): string {
  if (!commitID.test(a) || !commitID.test(b))
    throw new Error(
      `merge-base needs resolved commit ids, got ${quoteDiagnostic(a)} and ${quoteDiagnostic(b)}`,
    );
  try {
    return git(root, ["merge-base", a, b]).toString().trim();
  } catch (error) {
    if (quietFailure(error))
      throw new Error(
        `no merge base between ${a} and ${b}; a shallow clone may lack the history`,
      );
    throw error;
  }
}

export interface FileEntry {
  path: string;
  data: string | Uint8Array;
  mode?: "100644" | "100755" | "120000" | "160000";
}

interface Node {
  kind: TreeInfo["kind"];
  children: Set<string>;
}

function validPath(name: string): boolean {
  return (
    name === "." ||
    (name !== "" &&
      !/[\uD800-\uDFFF]/u.test(name) &&
      name
        .split("/")
        .every((part) => part !== "" && part !== "." && part !== ".."))
  );
}

/**
 * A commit tree that also reports a symbolic link's stored target, which the
 * read operations refuse to follow.
 */
export interface LinkTree extends Tree {
  readLink(path: string): string;
}

export function treeFromFiles(entries: readonly FileEntry[]): LinkTree {
  const data = new Map<string, Buffer>();
  const files = entries.filter((entry) => entry.mode !== "160000");
  for (const entry of files) data.set(entry.path, Buffer.from(entry.data));
  return indexedTree(files, (path) => data.get(path)!);
}

const modeKinds = {
  "100644": "file",
  "100755": "file",
  "120000": "symlink",
  "160000": "dir",
  "040000": "dir",
} as const;

function indexedTree(
  entries: readonly { path: string; mode?: keyof typeof modeKinds }[],
  bytes: (path: string) => Buffer,
): LinkTree {
  const nodes = new Map<string, Node>([
    [".", { kind: "dir", children: new Set() }],
  ]);
  for (const entry of entries) {
    if (!validPath(entry.path) || entry.path === ".")
      throw new FilesystemError(
        "open",
        entry.path,
        "other",
        "invalid argument",
      );
    nodes.set(entry.path, {
      kind: modeKinds[entry.mode ?? "100644"],
      children: new Set(),
    });
    for (let child = entry.path; child !== "."; child = posix.dirname(child)) {
      const parentName = posix.dirname(child);
      let parent = nodes.get(parentName);
      const existed = parent !== undefined;
      if (!parent) {
        parent = { kind: "dir", children: new Set() };
        nodes.set(parentName, parent);
      }
      parent.children.add(posix.basename(child));
      if (existed) break;
    }
  }
  function lookup(op: string, name: string): Node {
    if (!validPath(name))
      throw new FilesystemError(op, name, "other", "invalid argument");
    const node = nodes.get(name);
    if (!node)
      throw new FilesystemError(op, name, "not-exist", "file does not exist");
    return node;
  }
  function open(name: string): Node {
    const node = lookup("open", name);
    if (node.kind === "symlink")
      throw new FilesystemError(
        "open",
        name,
        "other",
        "symlinks are not followed",
      );
    return node;
  }
  const info = (name: string, node: Node): TreeInfo => ({
    kind: node.kind,
    // Name and kind checks must not open a blob.
    get size() {
      return node.kind === "file" || node.kind === "symlink"
        ? bytes(name).length
        : 0;
    },
  });
  return {
    lstat: (name) => info(name, lookup("lstat", name)),
    stat: (name) => info(name, open(name)),
    readFile(name) {
      const node = open(name);
      if (node.kind === "dir")
        throw new FilesystemError(
          "read",
          posix.basename(name),
          "other",
          "is a directory",
        );
      if (node.kind !== "file")
        throw new FilesystemError("read", name, "other", "not a regular file");
      return Buffer.from(bytes(name));
    },
    readDir(name) {
      const node = lookup("readdir", name);
      if (node.kind !== "dir")
        throw new FilesystemError("readdir", name, "other", "not a directory");
      return sortBytes([...node.children]).map((child) => ({
        name: child,
        kind: nodes.get(name === "." ? child : `${name}/${child}`)!.kind,
      }));
    },
    readLink(name) {
      const node = lookup("readlink", name);
      if (node.kind !== "symlink")
        throw new FilesystemError(
          "readlink",
          name,
          "other",
          "invalid argument",
        );
      return bytes(name).toString();
    },
  };
}

interface GitEntry {
  path: string;
  mode: keyof typeof modeKinds;
  id: string;
}

function listEntries(
  root: string,
  commit: string,
  paths?: string[],
): GitEntry[] {
  if (!commitID.test(commit))
    throw new Error(
      `load needs a resolved commit id, got ${quoteDiagnostic(commit)}`,
    );
  // Export requests only blobs (possibly under a pathspec). Revision lookup
  // also needs empty trees and gitlinks for component and spelling checks.
  const includeKinds = paths === undefined;
  const listing = git(root, [
    "ls-tree",
    "-r",
    "-z",
    "--full-tree",
    ...(includeKinds ? ["-t"] : []),
    commit,
    "--",
    ...(paths ?? []),
  ]);
  const entries: GitEntry[] = [];
  for (const record of listing.toString().split("\0")) {
    if (record === "") continue;
    const tab = record.indexOf("\t");
    const fields = record.slice(0, tab).split(/\s+/);
    if (tab < 0 || fields.length !== 3)
      throw new Error(`ls-tree: unexpected record ${quoteDiagnostic(record)}`);
    const mode = fields[0];
    if (
      mode !== "100644" &&
      mode !== "100755" &&
      mode !== "120000" &&
      !(includeKinds && (mode === "160000" || mode === "040000"))
    )
      continue;
    entries.push({ path: record.slice(tab + 1), mode, id: fields[2]! });
  }
  return entries;
}

function readBlobs(
  root: string,
  ids: string[],
  cache: Map<string, Buffer>,
): void {
  if (ids.length) {
    const blobs = git(
      root,
      ["cat-file", "--batch"],
      Buffer.from(ids.join("\n") + "\n"),
    );
    let offset = 0;
    for (let i = 0; i < ids.length; i++) {
      const end = blobs.indexOf(10, offset);
      const header = blobs.subarray(offset, end).toString();
      const fields = header.split(" ");
      if (
        end < 0 ||
        fields.length !== 3 ||
        fields[0] !== ids[i] ||
        fields[1] !== "blob"
      )
        throw new Error(
          `cat-file: unexpected header ${quoteDiagnostic(header)} for ${ids[i]}`,
        );
      const size = Number(fields[2]);
      offset = end + 1;
      if (
        !Number.isSafeInteger(size) ||
        size < 0 ||
        blobs.length < offset + size + 1 ||
        blobs[offset + size] !== 10
      )
        throw new Error(`cat-file: truncated blob ${ids[i]}`);
      cache.set(ids[i]!, blobs.subarray(offset, offset + size));
      offset += size + 1;
    }
  }
}

export function load(
  root: string,
  commit: string,
  ...paths: string[]
): LinkTree {
  const entries = listEntries(root, commit, paths);
  const ids = new Map(entries.map((entry) => [entry.path, entry.id]));
  const cache = new Map<string, Buffer>();
  readBlobs(root, [...new Set(ids.values())], cache);
  return indexedTree(entries, (path) => cache.get(ids.get(path)!)!);
}

/** A selected object was unavailable, distinct from a path absent in the tree. */
export class GitBlobError extends Error {}

/** Index the revision once. Read only selected blobs and share bytes by object ID. */
export function revisionTree(
  root: string,
  commit: string,
  signal?: AbortSignal,
) {
  const entries = listEntries(root, commit);
  const ids = new Map(
    entries
      .filter((entry) => entry.mode !== "040000" && entry.mode !== "160000")
      .map((entry) => [entry.path, entry.id]),
  );
  const cache = new Map<string, Buffer>();
  function prefetch(paths: readonly string[]) {
    const pending = new Set<string>();
    for (const path of paths) {
      const id = ids.get(path);
      if (id && !cache.has(id)) pending.add(id);
    }
    if (pending.size === 0) return;
    try {
      if (signal?.aborted) throw new Error("context canceled");
      readBlobs(root, [...pending], cache);
    } catch (cause) {
      throw new GitBlobError((cause as Error).message, { cause });
    }
  }
  const tree = indexedTree(entries, (path) => {
    prefetch([path]);
    return cache.get(ids.get(path)!)!;
  });
  return { ...tree, prefetch };
}
