/** Check passing evaluations against the trusted engine's current digest format. */
import {
  computeDigest,
  computeRootDigest,
} from "../../../evals/digest/digest.ts";
import { dirTree, type Tree } from "../../../evals/repo/tree.ts";
import { errorMessage, type Failure } from "../../check.ts";
import { RepoFileError } from "../../repo-file-error.ts";
import { oneLine } from "../../text.ts";
import type { checkEvalRecord } from "./eval-record.ts";
import { auditFileError, checkedRepoPath } from "./files.ts";
import type { SkillsTreeModel } from "./tree-model.ts";

type Memo<T> = { value: T } | { error: unknown };

function memoize<T>(fn: (key: string) => T): (key: string) => T {
  const cache = new Map<string, Memo<T>>();
  return (key) => {
    let entry = cache.get(key);
    if (entry === undefined) {
      try {
        entry = { value: fn(key) };
      } catch (error) {
        entry = { error };
      }
      cache.set(key, entry);
    }
    if ("error" in entry) throw entry.error;
    return entry.value;
  };
}

/** Shares `lstat`, `stat`, `readDir` and `readFile` results across all passing skills in one audit pass. */
function cachedDigestTree(root: string): Tree {
  const base = dirTree(root);
  return {
    lstat: memoize((rel) => base.lstat(rel)),
    stat: memoize((rel) => base.stat(rel)),
    readFile: memoize((rel) => base.readFile(rel)),
    readDir: memoize((rel) => base.readDir(rel)),
  };
}

/** Check the required inputs before delegating the V3 own-skill guidance traversal and hashing. */
export function computeEvalDigest(
  root: string,
  name: string,
  options?: { digestTree?: Tree; skillsTree?: SkillsTreeModel },
): string {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))
    throw new Error("invalid skill name");
  const check = options?.skillsTree
    ? (rel: string) => options.skillsTree!.checkedPath(rel)
    : (rel: string) => checkedRepoPath(root, rel);
  check(`skills/${name}/SKILL.md`);
  check(`.github/evals/skills/${name}.md`);
  return options?.digestTree
    ? computeDigest(options.digestTree, name)
    : computeRootDigest(root, name);
}

/** Reports missing or stale passing claims. Digests for all other statuses are historical. */
export function checkEvalDigests(
  root: string,
  entries: ReturnType<typeof checkEvalRecord>["entries"],
  skillsTree?: SkillsTreeModel,
): Failure[] {
  const failures: Failure[] = [];
  let digestTree: Tree | undefined;
  for (const [name, { status, digest }] of entries) {
    if (status !== "passing") continue;
    let problem: string;
    if (!digest)
      problem =
        "passing requires eval-digest: <64 lowercase hex>; re-evaluate or set not-run";
    else {
      try {
        digestTree ??= cachedDigestTree(root);
        if (
          computeEvalDigest(root, name, { digestTree, skillsTree }) === digest
        )
          continue;
        problem =
          "passing evaluation does not match current content; re-evaluate or set not-run";
      } catch (error) {
        // A linked required bank stops the audit. Linked references invalidate only their skill's claim.
        if (
          error instanceof RepoFileError &&
          error.kind === "symlink" &&
          error.path.startsWith(".github/evals/")
        )
          throw auditFileError(
            "reading",
            `.github/evals/skills/${name}.md`,
            error,
          );
        problem = `cannot verify passing evaluation: ${oneLine(errorMessage(error))}`;
      }
    }
    failures.push({
      rule: "eval-digest",
      path: ".github/evals/skills.yaml",
      message: `skills.${name}: ${problem}`,
    });
  }
  return failures;
}
