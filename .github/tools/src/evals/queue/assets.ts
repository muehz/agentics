import { lstatSync } from "node:fs";
import { join } from "node:path";
import { subject, type Config } from "../cycle/config.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { load, resolve } from "../gittree/tree.ts";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Checks that every entry's cycle asset exists as a regular file, in the
 * checkout or, for an entry with a ref, at that commit, so a typo fails before
 * any attempt starts. Throws on the first failure with the entry's file line.
 */
export function preflightQueueAssets(
  entries: readonly { line: number; config: Config }[],
): void {
  const resolvedRefs = new Map<string, string>();
  const assetTrees = new Map<string, ReturnType<typeof load>>();
  for (let i = 0; i < entries.length; i++) {
    const { line, config } = entries[i]!;
    const target = subject(config);
    if (config.ref === "") {
      let regular: boolean;
      try {
        regular = lstatSync(
          nodeFsPath(join(config.repoRoot, ...target.asset.split("/"))),
        ).isFile();
      } catch {
        regular = false;
      }
      if (!regular)
        throw new Error(
          `line ${line}: ${target.kind} ${target.name} not found`,
        );
      continue;
    }
    const refKey = `${config.repoRoot}\0${config.ref}`;
    let commit = resolvedRefs.get(refKey);
    if (commit === undefined) {
      try {
        commit = resolve(config.repoRoot, config.ref);
      } catch (error) {
        throw new Error(`line ${line}: ${messageOf(error)}`, { cause: error });
      }
      resolvedRefs.set(refKey, commit);
    }
    const assetKey = `${config.repoRoot}\0${commit}\0${target.asset}`;
    let tree = assetTrees.get(assetKey);
    if (tree === undefined) {
      // Batch all distinct asset paths sharing the same (repoRoot, ref) into one
      // git ls-tree/cat-file call while preserving first-failing-line order.
      const batch = new Set<string>([target.asset]);
      for (let j = i + 1; j < entries.length; j++) {
        const peer = entries[j]!.config;
        if (peer.repoRoot !== config.repoRoot || peer.ref !== config.ref)
          continue;
        const peerAsset = subject(peer).asset;
        if (!assetTrees.has(`${config.repoRoot}\0${commit}\0${peerAsset}`)) {
          batch.add(peerAsset);
        }
      }
      try {
        tree = load(config.repoRoot, commit, ...batch);
      } catch (error) {
        throw new Error(`line ${line}: ${messageOf(error)}`, { cause: error });
      }
      for (const asset of batch) {
        assetTrees.set(`${config.repoRoot}\0${commit}\0${asset}`, tree);
      }
    }
    let regular: boolean;
    try {
      regular = tree.lstat(target.asset).kind === "file";
    } catch {
      regular = false;
    }
    if (!regular)
      throw new Error(
        `line ${line}: ${target.kind} ${target.name} not found at ${config.ref}`,
      );
  }
}
