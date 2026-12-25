import fs from "node:fs/promises";
import path from "node:path";
import { nodeFsPath } from "../platform/fs-path.ts";
import { mkdirAll } from "../storage/directories.ts";
import { publishFile } from "../storage/publication.ts";
import type { ReadDirOptions, Root, RootedInfo } from "../storage/root.ts";

/** Maximum concurrent file writes/hardlinks during packet staging. */
const writeConcurrency = 16;

/** Hardlink function seam for tests; defaults to Node's fs.link on native paths. */
export type LinkFile = (source: string, destination: string) => Promise<void>;

const defaultLinkFile: LinkFile = (source, destination) =>
  fs.link(nodeFsPath(source), nodeFsPath(destination));

const cachedRoots = new WeakSet<Root>();

/**
 * Memoizes read-only metadata queries on an open `Root` for the duration of a
 * single packet snapshot or validation pass, avoiding repeated directory
 * listings and lstats on shared ancestors (`skills/`, `packets/`, etc.).
 * Idempotent: passing an already-cached root returns it unchanged.
 */
export function cachedReadRoot(root: Root): Root {
  if (cachedRoots.has(root)) return root;
  const dirs = new Map<string, ReturnType<Root["readDir"]>>();
  const lstats = new Map<string, Promise<RootedInfo>>();
  const stats = new Map<string, Promise<RootedInfo>>();
  const links = new Map<string, Promise<string>>();
  const wrapped: Root = {
    open: (rel, flags) => root.open(rel, flags),
    lstat(rel) {
      let pending = lstats.get(rel);
      if (pending === undefined) {
        pending = root.lstat(rel);
        lstats.set(rel, pending);
      }
      return pending;
    },
    stat(rel) {
      let pending = stats.get(rel);
      if (pending === undefined) {
        pending = root.stat(rel);
        stats.set(rel, pending);
      }
      return pending;
    },
    readlink(rel) {
      let pending = links.get(rel);
      if (pending === undefined) {
        pending = root.readlink(rel);
        links.set(rel, pending);
      }
      return pending;
    },
    readDir(rel: string, options?: ReadDirOptions) {
      if (options !== undefined) return root.readDir(rel, options);
      let pending = dirs.get(rel);
      if (pending === undefined) {
        pending = root.readDir(rel);
        dirs.set(rel, pending);
      }
      return pending;
    },
    ...(root.openRoot !== undefined && {
      openRoot: (rel: string) => root.openRoot!(rel),
    }),
    close: () => root.close(),
  };
  cachedRoots.add(wrapped);
  return wrapped;
}

/**
 * Runs `worker` across `items` with at most `limit` in-flight promises.
 * On the first error, stops starting new items and waits for all in-flight
 * workers to settle before rethrowing so no filesystem write outlives a refusal.
 */
async function mapBounded<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const count = Math.max(1, Math.min(limit, items.length));
  let next = 0;
  let failed = false;
  let firstError: unknown;
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (!failed && next < items.length) {
        const item = items[next++]!;
        try {
          await worker(item);
        } catch (error) {
          if (!failed) {
            failed = true;
            firstError = error;
          }
          return;
        }
      }
    }),
  );
  if (failed) throw firstError;
}

/** Published packet file eligible to serve as a hardlink source for identical copies. */
interface PublishedSource {
  readonly path: string;
  readonly bytes: Buffer;
}

/** Lookup table of already-published packet files keyed by packet-relative slash path. */
export type PublishedIndex = Map<string, PublishedSource[]>;

function findMatchingSource(
  index: PublishedIndex,
  rel: string,
  bytes: Buffer,
): string | undefined {
  const candidates = index.get(rel);
  if (candidates === undefined) return undefined;
  for (const candidate of candidates) {
    if (candidate.bytes.equals(bytes)) return candidate.path;
  }
  return undefined;
}

function recordPublishedSource(
  index: PublishedIndex,
  rel: string,
  destination: string,
  bytes: Buffer,
): void {
  let list = index.get(rel);
  if (list === undefined) {
    list = [];
    index.set(rel, list);
  }
  if (!list.some((entry) => entry.bytes.equals(bytes))) {
    list.push({ path: destination, bytes });
  }
}

/**
 * Publishes one packet's files into `outputDir`, creating directories first and
 * writing files with bounded concurrency. Files whose bytes match an entry in
 * `sources` are hardlinked from the already-published packet file inside the
 * cycle output directory (falling back to `publishFile` if hardlinking fails).
 * Never links into the repository checkout itself.
 */
export async function writePacketFiles(
  outputDir: string,
  data: ReadonlyMap<string, Buffer>,
  options: {
    sources?: PublishedIndex;
    recordInto?: PublishedIndex;
    linkFile?: LinkFile;
    concurrency?: number;
  } = {},
): Promise<void> {
  const link = options.linkFile ?? defaultLinkFile;
  const concurrency = options.concurrency ?? writeConcurrency;
  await mkdirAll(outputDir, 0o755);

  const dirs = new Set<string>();
  const entries: Array<{ rel: string; destination: string; bytes: Buffer }> =
    [];
  for (const [rel, bytes] of data) {
    const destination = path.join(outputDir, rel);
    const parent = path.dirname(destination);
    if (parent !== outputDir) dirs.add(parent);
    entries.push({ rel, destination, bytes });
  }
  for (const dir of [...dirs].sort()) {
    await mkdirAll(dir, 0o755);
  }

  await mapBounded(entries, concurrency, async (entry) => {
    const existing =
      options.sources !== undefined
        ? findMatchingSource(options.sources, entry.rel, entry.bytes)
        : undefined;
    if (existing !== undefined) {
      try {
        await link(existing, entry.destination);
        return;
      } catch {
        // Fall back to atomic publication on filesystems or hosts that refuse hardlinks.
      }
    }
    await publishFile(
      path.dirname(entry.destination),
      path.basename(entry.destination),
      entry.bytes,
      0o600,
    );
    if (options.recordInto !== undefined) {
      recordPublishedSource(
        options.recordInto,
        entry.rel,
        entry.destination,
        entry.bytes,
      );
    }
  });
}
