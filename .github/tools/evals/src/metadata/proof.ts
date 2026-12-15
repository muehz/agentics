import { readdirSync } from "node:fs";
import { join } from "node:path";
import { computeRootDigest } from "../digest/digest.ts";
import { compareBytes, quoteDiagnostic, sortBytes } from "../encoding/text.ts";
import { isDateOnly } from "../encoding/time.ts";
import { readRecord, recordPath } from "../record/evalrecord.ts";

export interface ProofIssue {
  number: number;
  title: string;
}

export interface ProofOptions {
  since: string;
  kinds: string[];
}

export interface ProofSummary {
  kind: string;
  total: number;
  stamped: number;
  digestMatch: number;
  issues: number;
}

export interface ProofResult {
  mismatches: string[];
  summaries: ProofSummary[];
}

export function summaryLine(summary: ProofSummary): string {
  const issues =
    summary.issues === 0
      ? "issues match"
      : summary.issues === 1
        ? "issues: 1 mismatch"
        : `issues: ${summary.issues} mismatches`;
  return `${summary.kind}s: stamped ${summary.stamped}/${summary.total}, digest match ${summary.digestMatch}/${summary.total}, ${issues}`;
}

function directoryNames(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    // filepath.Glob ignores directory I/O errors and matches entry names.
    return [];
  }
}

export function proofAssetFiles(root: string, kind: string): string[] {
  if (kind !== "skill")
    throw new Error(`unknown asset kind ${quoteDiagnostic(kind)}`);
  const skills = join(root, "skills");
  const names = sortBytes(
    directoryNames(skills).filter((name) =>
      directoryNames(join(skills, name)).includes("SKILL.md"),
    ),
  );
  if (names.length === 0)
    throw new Error(
      `no skills/*/SKILL.md found under ${root}; --repo must be an Agentics checkout`,
    );
  return names;
}

export function proveAssets(
  root: string,
  options: ProofOptions,
  openIssues: readonly ProofIssue[],
): ProofResult {
  const byTitle = new Map<string, ProofIssue[]>();
  for (const issue of openIssues) {
    const group = byTitle.get(issue.title);
    if (group) group.push(issue);
    else byTitle.set(issue.title, [issue]);
  }
  const mismatches: string[] = [];
  const summaries: ProofSummary[] = [];
  for (const kind of options.kinds) {
    const names = proofAssetFiles(root, kind);
    const record = readRecord(root);
    const summary: ProofSummary = {
      kind,
      total: names.length,
      stamped: 0,
      digestMatch: 0,
      issues: 0,
    };
    for (const name of names) {
      const fail = (message: string) =>
        mismatches.push(`${kind} ${name}: ${message}`);
      const entry = Object.hasOwn(record.skills, name)
        ? record.skills[name]
        : undefined;
      if (!entry) {
        fail(`no entry in ${recordPath}`);
        continue;
      }
      const { status, lastEvaluated: date, digest: stamp } = entry;
      let stamped = status === "passing" || status === "needs-revision";
      if (!stamped) {
        fail(
          `eval-status ${quoteDiagnostic(status)} is not passing or needs-revision`,
        );
      } else if (options.since !== "" && !isDateOnly(date)) {
        stamped = false;
        fail(
          `last-evaluated ${quoteDiagnostic(date)} is not a YYYY-MM-DD date`,
        );
      } else if (
        options.since !== "" &&
        compareBytes(date, options.since) < 0
      ) {
        stamped = false;
        fail(`last-evaluated ${date} is before --since ${options.since}`);
      }
      if (stamped) summary.stamped++;

      try {
        const current = computeRootDigest(root, name);
        if (stamp !== current) {
          fail(
            `eval-digest does not match current content (stamped ${quoteDiagnostic(stamp)}, current ${current})`,
          );
        } else {
          summary.digestMatch++;
        }
      } catch (error) {
        fail(
          `cannot compute the current digest: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      const title = `${kind}-reeval: ${name} stamped needs-revision`;
      const issues = byTitle.get(title) ?? [];
      if (status === "needs-revision" && issues.length === 0) {
        summary.issues++;
        fail(
          `needs-revision but no open issue titled ${quoteDiagnostic(title)}`,
        );
      } else if (status === "passing" && issues.length > 0) {
        for (const issue of issues) {
          summary.issues++;
          fail(
            `passing, but issue #${issue.number} ${quoteDiagnostic(issue.title)} is open`,
          );
        }
      }
    }
    summaries.push(summary);
  }
  return { mismatches, summaries };
}
