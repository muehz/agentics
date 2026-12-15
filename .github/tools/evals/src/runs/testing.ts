import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { memoryRoot } from "../storage/testing.ts";
import type { RunLoaderEnvironment } from "./configuration-reader.ts";

/** Slash paths to file bytes: a committed run read into memory. */
export type CommittedTree = Record<string, Buffer>;

/** The directory holding the recorded runs. */
export const committedRuns = fileURLToPath(
  new URL("../compare/fixtures/", import.meta.url),
);

/** Reads a committed run into memory, keyed by slash path. */
export function committedTree(fixture: string): CommittedTree {
  const base = join(committedRuns, fixture);
  const tree: CommittedTree = {};
  for (const entry of readdirSync(base, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    tree[relative(base, file).split(sep).join("/")] = readFileSync(file);
  }
  return tree;
}

/**
 * Serves `tree` and stands in for the host assessment by handing every
 * captured packet to the wired packet hooks, which are what the assessment
 * would call. Only the host-root queries are replaced, so a run loads without
 * the per-operation cost of a real root.
 */
export function served(tree: CommittedTree): RunLoaderEnvironment {
  return {
    checkRoot: () => {},
    openRoot: async () => memoryRoot(tree),
    async validateManifest(hooks, _results, m, allowMissingInputs) {
      hooks.validateName(m.asset);
      for (const c of m.configurations ?? []) {
        for (const [scenario, raw] of c.packets ?? []) {
          const directory = [
            ...(c.root === "." ? [] : [c.root]),
            "packets",
            scenario,
          ].join("/");
          const data = new Map<string, Uint8Array>();
          for (const path of [
            ...(hooks.inspectPacket(raw!).paths ?? []),
            "prompt.md",
          ])
            data.set(path, tree[`${directory}/${path}`]!);
          hooks.validatePacket(
            { kind: m.kind, asset: m.asset, configuration: c.name, scenario },
            raw!,
            data,
            allowMissingInputs,
          );
        }
      }
    },
  };
}
