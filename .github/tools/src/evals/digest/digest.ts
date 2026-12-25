import { subjectInputPath } from "../bank/subject-input.ts";
import { isValidSkillName } from "../record/evalrecord.ts";
import { createHash } from "node:crypto";
import { quoteDiagnostic, simpleFoldKey, sortBytes } from "../encoding/text.ts";
import { configurationGuidance } from "../packet/references.ts";
import { skillTarget } from "../packet/target.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { EVALS_SKILLS_DIR } from "../repo/eval-paths.ts";
import { dirTree, type Tree, type TreeKind } from "../repo/tree.ts";

function createDigestLookup(tree: Tree, cacheLeaves: boolean) {
  const directories = new Map<string, Map<string, string | null>>();
  const verifiedKinds = new Map<string, TreeKind>();
  return (rel: string, required = false): TreeKind | undefined => {
    if (cacheLeaves) {
      const known = verifiedKinds.get(rel);
      if (known !== undefined) return known;
    }
    const parts = rel.split("/");
    const lastIdx = parts.length - 1;
    let prefix = "";
    let kind: TreeKind = "dir";
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (kind !== "dir") throw new Error(`${prefix}: not a directory`);
      const nextPrefix = prefix ? `${prefix}/${part}` : part;
      if (cacheLeaves || i < lastIdx) {
        const verified = verifiedKinds.get(nextPrefix);
        if (verified !== undefined) {
          prefix = nextPrefix;
          kind = verified;
          continue;
        }
      }
      let names = directories.get(prefix);
      if (!names) {
        names = new Map();
        for (const { name } of tree.readDir(prefix || ".")) {
          const key = simpleFoldKey(name);
          names.set(key, names.has(key) ? null : name);
        }
        directories.set(prefix, names);
      }
      const actual = names.get(simpleFoldKey(part));
      prefix = nextPrefix;
      if (actual === undefined) {
        if (!required) return undefined;
        // Preserve the tree's native missing-input error. Even a successful
        // lookup cannot authorize a spelling absent from the directory.
        tree.lstat(prefix);
      }
      if (actual !== part) throw new Error(`ambiguous case alias ${rel}`);
      kind = tree.lstat(prefix).kind;
      if (kind === "symlink")
        throw new Error(`${prefix}: symlinks are not supported`);
      if (kind === "other") throw new Error(`${prefix}: not a regular file`);
      if (cacheLeaves || (i < lastIdx && kind === "dir"))
        verifiedKinds.set(prefix, kind);
    }
    return kind;
  };
}

/** Mirror the packet reader's exact spelling policy, refusing even same-owner links. */
export function digestLookup(tree: Tree) {
  return createDigestLookup(tree, false);
}

function treeFiles(tree: Tree, path: string): string[] | undefined {
  // Only the initial component check may excuse absence. Classify the
  // root again before descent so a late link or disappearance fails.
  let prefix = "";
  for (const part of path.split("/")) {
    const parent = prefix || ".";
    prefix = prefix ? `${prefix}/${part}` : part;
    try {
      if (tree.lstat(prefix).kind === "symlink")
        throw new Error(`${prefix}: symlinks are not supported`);
    } catch (error) {
      if (!isNotExist(error)) throw error;
      // A case-sensitive tree can report a mis-cased root as missing.
      const key = simpleFoldKey(part);
      if (
        tree
          .readDir(parent)
          .some(({ name }) => name !== part && simpleFoldKey(name) === key)
      )
        throw new Error(`ambiguous case alias ${path}`);
      return undefined;
    }
  }
  const files: string[] = [];
  function visit(name: string, kind: TreeKind): void {
    if (kind === "symlink")
      throw new Error(`${name}: symlinks are not supported`);
    if (kind !== "dir") {
      files.push(name);
      return;
    }
    for (const entry of tree.readDir(name))
      if (entry.name.toLowerCase() !== ".git")
        visit(`${name}/${entry.name}`, entry.kind);
  }
  visit(path, tree.lstat(path).kind);
  return files;
}

const crlfBytes = Buffer.from([0x0d, 0x0a]);

function normalizeCRLF(data: Buffer): Buffer {
  const firstCr = data.indexOf(0x0d);
  if (firstCr === -1) return data;
  let next = data.indexOf(crlfBytes, firstCr);
  if (next === -1) return data;
  const result = Buffer.allocUnsafe(data.length);
  let out = 0;
  let pos = 0;
  while (next !== -1) {
    if (next > pos) {
      data.copy(result, out, pos, next);
      out += next - pos;
    }
    // Skip the CR; the following LF starts the next slice.
    pos = next + 1;
    next = data.indexOf(crlfBytes, pos);
  }
  if (pos < data.length) {
    data.copy(result, out, pos, data.length);
    out += data.length - pos;
  }
  return result.subarray(0, out);
}

/**
 * The fixed repository-relative inputs a skill's digest covers. Artifact fixtures
 * are not among them: the engine ships its own, so a skill's digest depends
 * only on the evaluated checkout.
 */
export interface DigestMembership {
  files: [asset: string, bank: string];
  directories: [references: string];
}

/** Names a skill's required digest files and walked directories; does not validate `name`. */
export function digestMembership(name: string): DigestMembership {
  return {
    files: [`skills/${name}/SKILL.md`, `${EVALS_SKILLS_DIR}/${name}.md`],
    directories: [`skills/${name}/references`],
  };
}

interface DigestTree extends Tree {
  /** Batch known inputs on trees with high per-read costs, such as Git. */
  prefetch?(paths: readonly string[]): void;
}

/** A guidance path without captured bytes was absent or a directory. */
export function captureDigest(
  tree: DigestTree,
  name: string,
  sharedLookup?: ReturnType<typeof digestLookup>,
) {
  if (!isValidSkillName(name))
    throw new Error(`invalid skill name ${quoteDiagnostic(name)}`);
  const membership = digestMembership(name);
  const fixed: string[] = [...membership.files];
  const lookup = sharedLookup ?? digestLookup(tree);
  for (const directory of membership.directories) {
    const entries = treeFiles(tree, directory);
    if (entries === undefined) continue;
    lookup(directory, true);
    fixed.push(...entries);
  }
  // Only banks that declare their subject input have this file.
  const declared = subjectInputPath(membership.files[1]);
  if (lookup(declared) === "file") {
    lookup(declared, true);
    fixed.push(declared);
  }
  const files = new Map<string, Buffer>();
  const paths = sortBytes(fixed);
  for (const path of paths) {
    if (lookup(path, true) !== "file")
      throw new Error(`${path}: not a regular file`);
  }
  tree.prefetch?.(paths);
  for (const path of paths) files.set(path, tree.readFile(path));
  const subject = skillTarget(name);
  const guidance = new Set<string>();
  for (const item of configurationGuidance(subject, 2, "with_skill")) {
    const { rel, owned } = item;
    if (!owned) continue;
    guidance.add(rel);
    const kind = lookup(rel);
    if (kind !== "file") {
      if (files.has(rel)) throw new Error(`${rel}: not a regular file`);
      continue;
    }
    const bytes = files.get(rel) ?? tree.readFile(rel);
    files.set(rel, bytes);
    item.expand(bytes);
  }
  const hash = createHash("sha256").update("eval-digest-v3\n", "ascii");
  for (const path of sortBytes([...files.keys()])) {
    const content = normalizeCRLF(files.get(path)!);
    hash.update(`${Buffer.byteLength(path)}:${path}${content.length}:`);
    hash.update(content);
  }
  return { digest: hash.digest("hex"), files, guidance };
}

export function computeDigest(tree: Tree, name: string): string {
  return captureDigest(tree, name).digest;
}

export function computeRootDigest(root: string, name: string): string {
  return computeDigest(dirTree(root), name);
}

/**
 * Reusable single-pass digest context over one checkout root. Caches `dirTree`
 * metadata, directory listings, file bytes, and verified directory prefixes
 * across multiple skills within one audit invocation.
 */
export interface RootDigestCache {
  computeDigest(name: string): string;
  /** Returns already-read raw bytes for a repository-relative path, if cached. */
  cachedFile(rel: string): Buffer | undefined;
}

export function createRootDigestCache(root: string): RootDigestCache {
  const raw = dirTree(root);
  const lstats = new Map<
    string,
    | { ok: true; value: ReturnType<Tree["lstat"]> }
    | { ok: false; error: unknown }
  >();
  const stats = new Map<
    string,
    | { ok: true; value: ReturnType<Tree["stat"]> }
    | { ok: false; error: unknown }
  >();
  const dirs = new Map<
    string,
    | { ok: true; value: ReturnType<Tree["readDir"]> }
    | { ok: false; error: unknown }
  >();
  const files = new Map<string, Buffer>();
  const cachedTree: Tree = {
    lstat(rel) {
      let entry = lstats.get(rel);
      if (entry === undefined) {
        try {
          entry = { ok: true, value: raw.lstat(rel) };
        } catch (error) {
          entry = { ok: false, error };
        }
        lstats.set(rel, entry);
      }
      if (!entry.ok) throw entry.error;
      return entry.value;
    },
    stat(rel) {
      let entry = stats.get(rel);
      if (entry === undefined) {
        try {
          entry = { ok: true, value: raw.stat(rel) };
        } catch (error) {
          entry = { ok: false, error };
        }
        stats.set(rel, entry);
      }
      if (!entry.ok) throw entry.error;
      return entry.value;
    },
    readDir(rel) {
      let entry = dirs.get(rel);
      if (entry === undefined) {
        try {
          entry = { ok: true, value: raw.readDir(rel) };
        } catch (error) {
          entry = { ok: false, error };
        }
        dirs.set(rel, entry);
      }
      if (!entry.ok) throw entry.error;
      return entry.value;
    },
    readFile(rel) {
      let bytes = files.get(rel);
      if (bytes === undefined) {
        bytes = raw.readFile(rel);
        files.set(rel, bytes);
      }
      return bytes;
    },
  };
  const sharedLookup = createDigestLookup(cachedTree, true);
  return {
    computeDigest: (name) =>
      captureDigest(cachedTree, name, sharedLookup).digest,
    cachedFile: (rel) => files.get(rel),
  };
}

/**
 * Best-effort repository-relative paths a cycle digests or stages as packet
 * guidance on `root` (or on an `old_skill` overlay of `snapshotRoot` over
 * `root`), used before opening a `--progress` file so the stream cannot create
 * or overwrite an owned digest input or non-owned shared guidance file.
 */
export function digestProtectedPaths(
  root: string,
  name: string,
  snapshotRoot?: string,
): { repo: string[]; snapshot: string[] } {
  const membership = digestMembership(name);
  const repo = new Set<string>(snapshotRoot ? [] : membership.directories);
  const snapshot = new Set<string>(snapshotRoot ? membership.directories : []);
  if (!isValidSkillName(name))
    return { repo: [...repo], snapshot: [...snapshot] };
  const subject = skillTarget(name);
  const repoTree = dirTree(root);
  const snapTree = snapshotRoot ? dirTree(snapshotRoot) : undefined;
  const pick = (rel: string): Tree =>
    snapTree && subject.owns(rel) ? snapTree : repoTree;
  try {
    if (pick(subject.asset).lstat(subject.asset).kind !== "file")
      return { repo: [...repo], snapshot: [...snapshot] };
  } catch {
    return { repo: [...repo], snapshot: [...snapshot] };
  }
  const refsPrefix = `skills/${name}/references/`;
  repo.add(subject.bank);
  repo.add(subjectInputPath(subject.bank));
  try {
    for (const item of configurationGuidance(subject, 2, "with_skill")) {
      const target = snapTree && item.owned ? snapshot : repo;
      if (!item.rel.startsWith(refsPrefix)) target.add(item.rel);
      try {
        const source = pick(item.rel);
        if (source.lstat(item.rel).kind === "file")
          item.expand(source.readFile(item.rel));
      } catch {
        // Missing, unreadable, or unsafe guidance is reported by preflight.
      }
    }
  } catch {
    // Reserved or non-portable guidance paths are reported by preflight.
  }
  return { repo: [...repo], snapshot: [...snapshot] };
}
