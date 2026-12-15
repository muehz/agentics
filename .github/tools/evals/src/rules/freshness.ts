import path from "node:path";
import { computeRootDigest } from "../digest/digest.ts";
import {
  freshnessProblem,
  readRecord,
  recordPath,
} from "../record/evalrecord.ts";
import { EVALS_SKILLS_DIR } from "../repo/eval-paths.ts";
import {
  assetFiles,
  checkRepoPath,
  RepoLinkError,
  type Failure,
} from "./rules.ts";

export function freshnessRules(root: string): Failure[] {
  let record: ReturnType<typeof readRecord>;
  try {
    record = readRecord(root);
  } catch {
    return [];
  }
  const failures: Failure[] = [];
  for (const file of assetFiles(root)) {
    const name = path.posix.basename(path.posix.dirname(file));
    let requiredLink: RepoLinkError | undefined;
    const problem = freshnessProblem(record, name, () => {
      for (const rel of [
        `skills/${name}/SKILL.md`,
        `${EVALS_SKILLS_DIR}/${name}.md`,
      ]) {
        try {
          checkRepoPath(root, rel);
        } catch (error) {
          if (error instanceof RepoLinkError) {
            requiredLink = error;
            throw error;
          }
        }
      }
      return computeRootDigest(root, name);
    });
    if (requiredLink) throw requiredLink;
    if (problem !== "")
      failures.push({
        rule: "eval-digest",
        path: recordPath,
        message: `skills.${name}: ${problem}`,
      });
  }
  return failures;
}
