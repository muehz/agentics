import { constants as fsConstants, lstatSync, statSync } from "node:fs";
import { open as openAsync, type FileHandle } from "node:fs/promises";
import path from "node:path";
import type { SharedFile } from "../../check.ts";
import { walkCheckout, type Tracked } from "../../checkout-walk.ts";
import { repoFileErrorOf } from "../../repo-file-error.ts";
import {
  assetFiles,
  checkedRepoPath,
  globSkillLeaf,
  noSkillTextError,
  readRepoFile,
  seams,
  skillDirectories,
  SKIPPED_DIRS,
  visitSkillText,
  type FileInfo,
  type SelectedLeaf,
  type TreeEntry,
  type VisitResult,
} from "./files.ts";
import {
  proseLines,
  skillDocs,
  type ProseLine,
  type SkillDoc,
} from "./xref-md.ts";

type Result<T> = { value: T } | { error: unknown };

/** A failed observation belongs to the same run as a successful one. Callers still decide how to report it. */
function cached<T>(read: (key: string) => T): (key: string) => T {
  const results = new Map<string, Result<T>>();
  return (key) => {
    let result = results.get(key);
    if (!result) {
      try {
        result = { value: read(key) };
      } catch (error) {
        result = { error };
      }
      results.set(key, result);
    }
    if ("error" in result) throw result.error;
    return result.value;
  };
}

/** Longest-first literal alternatives used by the command, mode and step grammars. */
export function skillNamePattern(declarationKeys: Iterable<string>): string {
  return [...declarationKeys]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
}

function hideComments(text: string): string {
  if (!text.includes("<!--")) return text;
  return text.replace(/<!--[\s\S]*?(?:-->|$)/g, (comment) =>
    comment.replace(/[^\r\n]/g, " "),
  );
}

/** Captured at module load so shared-file and Windows preload paths stay inactive whenever `withSeams` overrides fs ops. */
const REAL_LSTAT = seams.lstat;
const REAL_READ_FILE = seams.readFile;
const REAL_READ_DIR = seams.readDir;

/** Bounded concurrency for Windows async preloads; amortizes NTFS open/read latency without starving libuv. */
const WIN32_PRELOAD_CONCURRENCY = 32;

/** Open read-only without following symlinks on platforms that expose `O_NOFOLLOW`. */
const PRELOAD_OPEN_FLAGS = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);

type Visitor = (rel: string, text: string) => void;
type Selection = { rows: Map<string, string>; fault?: { error: unknown } };

/** The texts, selections and Markdown projections observed by one skills audit. Construction performs no I/O. */
export class SkillsTreeModel {
  readonly #root: string;
  readonly #sharedFiles?: ReadonlyMap<string, SharedFile>;
  readonly #verifiedDirs = new Set<string>();
  readonly #fileSizes = new Map<string, number>();
  readonly #usingRealSeams = (): boolean =>
    seams.lstat === REAL_LSTAT &&
    seams.readFile === REAL_READ_FILE &&
    seams.readDir === REAL_READ_DIR;
  readonly #isVerifiedFile = (full: string): boolean =>
    this.#usingRealSeams() && (this.#sharedFiles?.has(full) ?? false);
  readonly #inspect = (file: string): FileInfo => {
    const info = seams.lstat(file);
    if (
      "size" in info &&
      typeof info.size === "number" &&
      "isFile" in info &&
      typeof info.isFile === "function" &&
      (info as { isFile(): boolean; size: number }).isFile()
    ) {
      this.#fileSizes.set(file, info.size);
    }
    return info;
  };
  readonly #physicalResults = new Map<string, Result<string>>();
  readonly #physical = (file: string): string => {
    let result = this.#physicalResults.get(file);
    if (!result) {
      if (seams.readFile === REAL_READ_FILE) {
        const shared = this.#sharedFiles?.get(file);
        if (shared !== undefined) {
          this.#fileSizes.set(file, shared.bytes);
          result = { value: shared.text };
          this.#physicalResults.set(file, result);
          return shared.text;
        }
      }
      try {
        result = { value: seams.readFile(file) };
      } catch (error) {
        result = { error };
      }
      this.#physicalResults.set(file, result);
    }
    if ("error" in result) throw result.error;
    return result.value;
  };
  readonly #readFileSuccessOnly = (file: string): string => {
    const hit = this.#physicalResults.get(file);
    if (hit && "value" in hit) return hit.value;
    if (seams.readFile === REAL_READ_FILE) {
      const shared = this.#sharedFiles?.get(file);
      if (shared !== undefined) {
        this.#fileSizes.set(file, shared.bytes);
        this.#physicalResults.set(file, { value: shared.text });
        return shared.text;
      }
    }
    const value = seams.readFile(file);
    this.#physicalResults.set(file, { value });
    return value;
  };
  readonly #readDir = cached((dir) => seams.readDir(dir));
  readonly #readSkillDir = cached((dir) => seams.readSkillDirectory(dir));
  readonly #statExists = cached((file) => {
    try {
      statSync(file);
      return true;
    } catch {
      return false;
    }
  });
  readonly read: (rel: string) => string;
  readonly lines: (text: string) => ProseLine[];
  #selection?: Selection;
  #docs?: Map<string, SkillDoc>;
  readonly #skillDirs: (key: string) => string[];
  readonly #declarationFiles: (key: string) => string[];

  constructor(
    root: string,
    parseLines = proseLines,
    sharedFiles?: ReadonlyMap<string, SharedFile>,
  ) {
    this.#root = root;
    this.#sharedFiles = sharedFiles;
    const fsOptions = {
      lstat: this.#inspect,
      verifiedDirs: this.#verifiedDirs,
      isVerifiedFile: this.#isVerifiedFile,
      readFile: this.#physical,
      readDir: this.#readDir,
      readSkillDirectory: this.#readSkillDir,
    };
    // Explicit paths validate every component even if an enumerated leaf already supplied the bytes.
    this.read = cached((rel) => readRepoFile(root, rel, fsOptions));
    this.lines = cached(parseLines);
    this.#skillDirs = cached(() => skillDirectories(root, fsOptions));
    this.#declarationFiles = cached(() => assetFiles(root, fsOptions));
  }

  /**
   * Concurrently preloads regular file contents into this run's physical-read cache on Windows, where NTFS open/read
   * latency dominates synchronous reads. No-op on POSIX or when test seams override the filesystem. Each path is opened
   * once and verified with `handle.stat().isFile()` on the opened descriptor before reading, eliminating path-based
   * TOCTOU races; symlink checks and file-size metadata still come from `lstat` on Windows because `O_NOFOLLOW` is
   * unavailable there. Non-files, missing files, and unreadable entries are left uncached so the synchronous rule path
   * raises the exact original error in walk order.
   */
  async preloadFiles(rels: readonly string[]): Promise<void> {
    if (process.platform !== "win32" || !this.#usingRealSeams()) return;
    const pending: string[] = [];
    const seen = new Set<string>();
    for (const rel of rels) {
      const full = path.join(this.#root, ...rel.split("/"));
      if (
        seen.has(full) ||
        this.#physicalResults.has(full) ||
        this.#sharedFiles?.has(full)
      )
        continue;
      seen.add(full);
      pending.push(full);
    }
    if (pending.length === 0) return;
    let next = 0;
    const workers = Math.min(WIN32_PRELOAD_CONCURRENCY, pending.length);
    const worker = async (): Promise<void> => {
      for (;;) {
        const i = next;
        if (i >= pending.length) return;
        next += 1;
        const full = pending[i]!;
        let handle: FileHandle | undefined;
        try {
          handle = await openAsync(full, PRELOAD_OPEN_FLAGS);
          const info = await handle.stat();
          if (!info.isFile()) continue;
          const text = await handle.readFile("utf8");
          this.#physicalResults.set(full, { value: text });
        } catch {
          // Leave failures uncached so the synchronous audit reports them in original order.
        } finally {
          await handle?.close().catch(() => {});
        }
      }
    };
    await Promise.all(Array.from({ length: workers }, () => worker()));
  }

  lstat(full: string): FileInfo {
    return this.#inspect(full);
  }

  readDir(full: string): TreeEntry[] {
    return this.#readDir(full);
  }

  readPhysical(full: string): string {
    return this.#physical(full);
  }

  /**
   * Reads `rel` with a fresh leaf `lstat` check (reusing verified ancestor directories) and cached file bytes on
   * success. Read failures are not cached so callers that handle a transient missing read before a later walk keep
   * original semantics.
   */
  readVerified(rel: string): string {
    return readRepoFile(this.#root, rel, {
      lstat: this.#inspect,
      verifiedDirs: this.#verifiedDirs,
      readFile: this.#readFileSuccessOnly,
    });
  }

  checkedPath(rel: string): string {
    return checkedRepoPath(this.#root, rel, {
      lstat: this.#inspect,
      verifiedDirs: this.#verifiedDirs,
    });
  }

  statExists(full: string): boolean {
    return this.#statExists(full);
  }

  skillDirectories(): readonly string[] {
    return this.#skillDirs("");
  }

  declarationFiles(): readonly string[] {
    return this.#declarationFiles("");
  }

  globSkillLeaf(parent: string, leaf: string): SelectedLeaf {
    return globSkillLeaf(this.#root, parent, leaf, {
      lstat: this.#inspect,
      verifiedDirs: this.#verifiedDirs,
      readSkillDirectory: this.#readSkillDir,
    });
  }

  walkDir(
    dir: string,
    visit: (rel: string, entry: TreeEntry) => VisitResult,
    base: string = dir.replaceAll("\\", "/"),
  ): void {
    walkCheckout(dir, {
      mode: "skills-dir",
      base,
      visit,
      source: { lstat: this.#inspect, readDir: this.#readDir },
    });
  }

  walkTree(
    visit: (rel: string, entry: TreeEntry) => VisitResult,
    tracked?: () => Tracked,
  ): void {
    walkCheckout(this.#root, {
      mode: "skills-tree",
      skipDirs: SKIPPED_DIRS,
      tracked,
      visit,
      source: { lstat: this.#inspect, readDir: this.#readDir },
    });
  }

  /** Byte size of a regular file, reusing observed `fs.Stats` or shared `repo` sizes from earlier checks. */
  fileSize(rel: string): number | undefined {
    const full = path.join(this.#root, ...rel.split("/"));
    const hit = this.#fileSizes.get(full);
    if (hit !== undefined) return hit;
    if (this.#usingRealSeams()) {
      const shared = this.#sharedFiles?.get(full);
      if (shared !== undefined) {
        this.#fileSizes.set(full, shared.bytes);
        return shared.bytes;
      }
    }
    try {
      const stat = lstatSync(full);
      if (!stat.isFile()) return undefined;
      this.#fileSizes.set(full, stat.size);
      return stat.size;
    } catch (error) {
      if (repoFileErrorOf(error, rel).kind === "missing") return undefined;
      throw new Error(`skills: lstat ${rel}: ${(error as Error).message}`, {
        cause: error,
      });
    }
  }

  /** Replays the visited prefix before a walk fault. A visitor that aborts owns its exception and stops I/O. */
  walkText(audit: string, visit: Visitor): void {
    let selected = this.#selection;
    if (selected) {
      for (const [rel, text] of selected.rows) visit(rel, text);
    } else {
      const rows = new Map<string, string>();
      selected = { rows };
      let visiting = false;
      try {
        visitSkillText(
          this.#root,
          (rel, text) => {
            rows.set(rel, text);
            visiting = true;
            visit(rel, text);
            visiting = false;
          },
          {
            lstat: this.#inspect,
            verifiedDirs: this.#verifiedDirs,
            readDir: this.#readDir,
            readFile: this.#physical,
          },
        );
      } catch (error) {
        if (visiting) throw error;
        selected.fault = { error };
      }
      this.#selection = selected;
    }
    if (selected.fault) throw selected.fault.error;
    if (!selected.rows.size) throw noSkillTextError(audit);
  }

  docs(): ReadonlyMap<string, SkillDoc> {
    return (this.#docs ??= skillDocs(this.#root, this));
  }

  /** Shared policy copies cannot join paragraphs across a removed fence. Quoted lines leave a blank. */
  contractProse(text: string): string {
    const out: string[] = [];
    let previous = 0;
    for (const line of this.lines(hideComments(text))) {
      if (line.number > previous + 1) out.push("");
      out.push(/^\s*>/.test(line.text) ? "" : line.text);
      previous = line.number;
    }
    return out.join("\n");
  }

  /** Question templates inspect visible fenced text too. Their prose joins the remaining lines across a fence. */
  questionProse(text: string): { visible: string; prose: string } {
    const hidden = hideComments(text);
    const visible = hidden.includes(">")
      ? hidden.replace(/^[ \t]*>[^\r\n]*/gm, "")
      : hidden;
    const prose = this.lines(visible)
      .map((line) => (/^\s*>/.test(line.text) ? "" : line.text))
      .join("\n");
    return { visible, prose };
  }
}
