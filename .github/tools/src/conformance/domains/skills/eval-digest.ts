/** Check passing evaluations against the trusted engine's current digest format. */
import { computeRootDigest } from "../../../evals/digest/digest.ts";
import { errorMessage, type Failure } from "../../check.ts";
import { RepoFileError } from "../../repo-file-error.ts";
import { oneLine } from "../../text.ts";
import type { checkEvalRecord } from "./eval-record.ts";
import { auditFileError, checkedRepoPath } from "./files.ts";

/** Check the required inputs before delegating the V3 own-skill guidance traversal and hashing. */
export function computeEvalDigest(root: string, name: string): string {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))
    throw new Error("invalid skill name");
  checkedRepoPath(root, `skills/${name}/SKILL.md`);
  checkedRepoPath(root, `.github/evals/skills/${name}.md`);
  return computeRootDigest(root, name);
}

/** Reports missing or stale passing claims. Digests for all other statuses are historical. */
export function checkEvalDigests(
  root: string,
  entries: ReturnType<typeof checkEvalRecord>["entries"],
): Failure[] {
  const failures: Failure[] = [];
  for (const [name, { status, digest }] of entries) {
    if (status !== "passing") continue;
    let problem: string;
    if (!digest)
      problem =
        "passing requires eval-digest: <64 lowercase hex>; re-evaluate or set not-run";
    else {
      try {
        if (computeEvalDigest(root, name) === digest) continue;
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
