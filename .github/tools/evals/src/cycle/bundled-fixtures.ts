import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { nodeFsPath } from "../platform/fs-path.ts";
import { join as slashJoin } from "../packet/slash-path.ts";

/**
 * The fixtures the engine ships, at `fixtures/` in this repository. The engine
 * reads artifact sources from here and never from the checkout it evaluates,
 * so a release of the engine pins the bytes a scenario stages.
 */
export const bundledFixtureRoot: string = fileURLToPath(
  new URL("../../fixtures/", import.meta.url),
);

/**
 * The name a bank and an error give a fixture: `evals/fixtures/<skill>/<source>`.
 * It is an identity, not a location here. The files sit under `fixtures/` in
 * this repository, and the name keeps the path Agentics banks already use.
 */
export function bundledFixturePath(skill: string, source: string): string {
  return slashJoin("evals/fixtures", skill, source);
}

/** Reads one bundled fixture, or undefined when the engine ships none at that path. */
export function readBundledFixture(
  skill: string,
  source: string,
  root: string = bundledFixtureRoot,
): Uint8Array | undefined {
  try {
    return readFileSync(nodeFsPath(join(root, skill, source)));
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw cause;
  }
}

function join(root: string, skill: string, source: string): string {
  return `${root.replace(/[\\/]+$/, "")}/${skill}/${source}`;
}
