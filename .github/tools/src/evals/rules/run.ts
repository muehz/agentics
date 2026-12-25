import { lstatSync, readdirSync, readFileSync, type Stats } from "node:fs";
import path from "node:path";
import {
  createRootDigestCache,
  type RootDigestCache,
} from "../digest/digest.ts";
import { quoteDiagnostic, sortBytes } from "../encoding/text.ts";
import {
  DIRECTORY_OPEN_OP,
  FilesystemError,
  fromNodeError,
  isNotExist,
} from "../platform/fs-error.ts";
import {
  freshnessProblem,
  parseRecord,
  recordPath,
  type EvalRecord,
} from "../record/evalrecord.ts";
import { EVALS_SKILLS_DIR } from "../repo/eval-paths.ts";
import { bankRulesWithContext, checkRepoPathCached } from "./banks.ts";
import { oneLine, RepoLinkError, type Failure } from "./rules.ts";

export type { Failure } from "./rules.ts";
export { checkBank } from "./banks.ts";

type SkillDirsResult =
  { ok: true; names: string[] } | { ok: false; error: unknown };

function lstat(full: string): Stats {
  try {
    return lstatSync(full);
  } catch (error) {
    throw fromNodeError("lstat", full, error as NodeJS.ErrnoException);
  }
}

function scanSkillDirs(repoRoot: string): SkillDirsResult {
  const root = path.join(repoRoot, "skills");
  let info: Stats;
  try {
    info = lstat(root);
  } catch (error) {
    return {
      ok: false,
      error: new Error(`skills: reading skills: ${(error as Error).message}`, {
        cause: error,
      }),
    };
  }
  if (info.isSymbolicLink()) return { ok: true, names: [] };
  let dirents;
  try {
    dirents = readdirSync(root, { withFileTypes: true });
  } catch (error) {
    const normalized =
      (error as NodeJS.ErrnoException).code === "ENOTDIR"
        ? new FilesystemError(
            process.platform === "win32" ? "open" : DIRECTORY_OPEN_OP,
            root,
            process.platform === "win32" ? "not-exist" : "other",
            process.platform === "win32"
              ? "The system cannot find the path specified."
              : "not a directory",
          )
        : fromNodeError("open", root, error as NodeJS.ErrnoException);
    return {
      ok: false,
      error: new Error(`skills: reading skills: ${normalized.message}`, {
        cause: normalized,
      }),
    };
  }
  return {
    ok: true,
    names: sortBytes(
      dirents.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
    ),
  };
}

function scanSkillAssets(
  repoRoot: string,
  dirNames: readonly string[],
): string[] {
  const root = path.join(repoRoot, "skills");
  const assets: string[] = [];
  for (const name of dirNames) {
    const parent = path.join(root, name);
    let childNames: string[];
    try {
      childNames = readdirSync(parent);
    } catch {
      continue;
    }
    if (!childNames.includes("SKILL.md")) continue;
    const rel = path.join("skills", name, "SKILL.md");
    if (!lstat(path.join(repoRoot, rel)).isSymbolicLink())
      assets.push(rel.split(path.sep).join("/"));
  }
  return sortBytes(assets);
}

/** Runs the rule groups in order, retaining completed groups' failures on error. */
export function runRules(repoRoot: string): {
  failures: Failure[];
  error: unknown;
} {
  const failures: Failure[] = [];
  let record: EvalRecord | null = null;
  let skillDirs: SkillDirsResult | null = null;
  let skillAssets: string[] | null = null;
  const getSkillDirs = (): SkillDirsResult => {
    if (skillDirs === null) skillDirs = scanSkillDirs(repoRoot);
    return skillDirs;
  };
  const getSkillAssets = (): string[] => {
    if (skillAssets === null) {
      const dirs = getSkillDirs();
      skillAssets = dirs.ok ? scanSkillAssets(repoRoot, dirs.names) : [];
    }
    return skillAssets;
  };
  const verifiedDirs = new Set<string>();
  const cache: { digest: RootDigestCache | null } = { digest: null };

  // Group 1: record rules (read & parse skills.yaml once).
  try {
    const full = path.join(repoRoot, recordPath);
    let bytes: Buffer | null = null;
    try {
      bytes = readFileSync(full);
    } catch (error) {
      const cause =
        (error as NodeJS.ErrnoException).code === "EISDIR"
          ? new FilesystemError(
              "read",
              full,
              "other",
              process.platform === "win32"
                ? "Incorrect function."
                : "is a directory",
            )
          : fromNodeError("open", full, error as NodeJS.ErrnoException);
      if (isNotExist(cause)) {
        failures.push({
          rule: "eval-record-valid",
          path: recordPath,
          message: "missing; every skill's eval result is recorded here",
        });
      } else {
        throw new Error(`skills: reading ${recordPath}: ${cause.message}`, {
          cause,
        });
      }
    }
    if (bytes !== null) {
      try {
        record = parseRecord(bytes);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const prefix = `${recordPath}: `;
        failures.push({
          rule: "eval-record-valid",
          path: recordPath,
          message: oneLine(
            message.startsWith(prefix) ? message.slice(prefix.length) : message,
          ),
        });
      }
      if (record !== null) {
        const present = new Set<string>();
        for (const rel of getSkillAssets()) {
          const name = path.posix.basename(path.posix.dirname(rel));
          present.add(name);
          if (!Object.hasOwn(record.skills, name))
            failures.push({
              rule: "eval-record-entry",
              path: recordPath,
              message: `no entry for skill ${quoteDiagnostic(name)} (${rel}); a new skill starts at last-evaluated: never and eval-status: not-run`,
            });
        }
        for (const name of sortBytes(Object.keys(record.skills)))
          if (!present.has(name))
            failures.push({
              rule: "eval-record-entry",
              path: recordPath,
              message: `entry ${quoteDiagnostic(name)} names no skill: skills/${name}/SKILL.md does not exist`,
            });
      }
    }
  } catch (error) {
    return { failures, error };
  }

  // Group 2: freshness rules (reuse parsed record, asset scan, and shared digest cache).
  if (record !== null) {
    try {
      const activeRecord = record;
      for (const file of getSkillAssets()) {
        const name = path.posix.basename(path.posix.dirname(file));
        let requiredLink: RepoLinkError | undefined;
        const problem = freshnessProblem(activeRecord, name, () => {
          for (const rel of [
            `skills/${name}/SKILL.md`,
            `${EVALS_SKILLS_DIR}/${name}.md`,
          ]) {
            try {
              checkRepoPathCached(repoRoot, rel, verifiedDirs);
            } catch (error) {
              if (error instanceof RepoLinkError) {
                requiredLink = error;
                throw error;
              }
            }
          }
          cache.digest ??= createRootDigestCache(repoRoot);
          return cache.digest.computeDigest(name);
        });
        if (requiredLink) throw requiredLink;
        if (problem !== "")
          failures.push({
            rule: "eval-digest",
            path: recordPath,
            message: `skills.${name}: ${problem}`,
          });
      }
    } catch (error) {
      return { failures, error };
    }
  }

  // Group 3: bank rules (reuse skills scan, verified directory prefixes, and cached bank bytes).
  try {
    const dirs = getSkillDirs();
    if (!dirs.ok) throw dirs.error;
    failures.push(
      ...bankRulesWithContext(repoRoot, {
        skills: dirs.names,
        verifiedDirs,
        ...(cache.digest !== null && { cachedFile: cache.digest.cachedFile }),
      }),
    );
  } catch (error) {
    return { failures, error };
  }

  return { failures, error: null };
}
