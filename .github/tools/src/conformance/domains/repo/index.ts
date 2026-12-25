import {
  errorMessage,
  type AuditResult,
  type Failure,
  type RunOptions,
} from "../../check.ts";
import { areaGoModules } from "./areas.ts";
import { runHygieneWalk } from "./hygiene.ts";
import { shellAllowlist } from "./shell-allowlist.ts";
import { trackedPaths, type Tracked, type WalkedFile } from "./walk.ts";

const error = (prefix: string, cause: unknown): AuditResult => ({
  failures: [],
  error: `repo: ${prefix}${errorMessage(cause)}`,
});

/** Audits repository text hygiene, the Go area boundaries and the shell allowlist. */
export async function run(
  repoRoot: string,
  options: RunOptions,
): Promise<AuditResult> {
  let tracked: Tracked;
  try {
    tracked = options.tracked
      ? options.tracked()
      : trackedPaths(repoRoot, options.env);
  } catch (cause) {
    return error("", cause);
  }
  const failures: Failure[] = [];
  let scanned = 0;
  let sawAnyAreaEntry = false;
  const moduleCandidates: WalkedFile[] = [];
  try {
    const walked = await runHygieneWalk(
      repoRoot,
      tracked,
      (file) => {
        sawAnyAreaEntry = true;
        if (file.name === "go.mod" || file.name === "go.work")
          moduleCandidates.push(file);
      },
      options.sharedFiles,
    );
    failures.push(...walked.failures);
    scanned = walked.scanned;
  } catch (cause) {
    return error("", cause);
  }
  try {
    // Reuse area candidates collected during the hygiene walk when the hygiene walk actually entered the root
    // (a root whose basename is in SKIP_DIRS with no tracked files is skipped by hygiene but still walked by area).
    failures.push(
      ...areaGoModules(
        repoRoot,
        tracked,
        sawAnyAreaEntry ? moduleCandidates : undefined,
      ),
    );
  } catch (cause) {
    return error("checking area Go modules: ", cause);
  }
  try {
    failures.push(...shellAllowlist(repoRoot, tracked));
  } catch (cause) {
    return error("checking the shell allowlist: ", cause);
  }
  if (scanned === 0)
    return {
      failures: [],
      error:
        "repo: the hygiene scan read 0 files — a guard that inspects nothing must never report success",
    };
  return { failures };
}
