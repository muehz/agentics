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
  for (const { line, config } of entries) {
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
    let tree;
    try {
      tree = load(
        config.repoRoot,
        resolve(config.repoRoot, config.ref),
        target.asset,
      );
    } catch (error) {
      throw new Error(`line ${line}: ${messageOf(error)}`, { cause: error });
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
