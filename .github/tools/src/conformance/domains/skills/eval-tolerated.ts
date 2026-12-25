/** Applies each skill's optional exception file to its own bank. */
import type { Failure } from "../../check.ts";
import type { BankFinding } from "./eval-bank.ts";
import { auditFileError, isFileErrorOfKind, readRepoFile } from "./files.ts";
import type { SkillsTreeModel } from "./tree-model.ts";

const columns = ["rule", "category", "scenario", "digest", "detail"] as const;
const rules = new Set([
  "eval-bank-scenario-request",
  "eval-bank-scenario-criterion",
  "eval-bank-scenario-duplicate",
  "eval-bank-skill-name",
  "eval-bank-inventory-partial",
]);

/** Returns bank findings left after matching the companion TSV. */
export function applyTolerated(
  root: string,
  skill: string,
  findings: BankFinding[],
  tree?: SkillsTreeModel,
): Failure[] {
  const path = `.github/evals/skills/${skill}.tolerated.tsv`;
  let text: string;
  try {
    text = tree ? tree.read(path) : readRepoFile(root, path);
  } catch (error) {
    if (!isFileErrorOfKind(error, "missing"))
      throw auditFileError("reading", path, error);
    return findings.map(({ failure }) => failure);
  }
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const failures: Failure[] = [];
  const format = (message: string) =>
    failures.push({ rule: "eval-bank-tolerated-format", path, message });
  if (lines[0]?.replace(/\r$/, "") !== columns.join("\t"))
    format(
      `tolerated line 1 is not the header; expected ${columns.join(", ")} separated by tabs`,
    );
  const rows = lines.slice(1).map((value, index) => {
    const line = index + 2;
    const text = value.replace(/\r$/, "");
    const fields = text.split("\t");
    if (fields.length !== columns.length)
      format(
        `tolerated line ${line} has ${fields.length} fields; expected ${columns.length}`,
      );
    else if (!rules.has(fields[0]!))
      format(`tolerated line ${line} names unknown rule '${fields[0]}'`);
    return { text, line, used: false };
  });
  // Even a valid row cannot excuse a finding in a malformed file.
  if (failures.length)
    return findings.map(({ failure }) => failure).concat(failures);
  for (const { failure, violation } of findings) {
    const key =
      violation && columns.map((field) => violation[field]).join("\t");
    const row = rows.find(
      (candidate) => !candidate.used && candidate.text === key,
    );
    if (row) row.used = true;
    else failures.push(failure);
  }
  for (const row of rows) {
    if (!row.used)
      failures.push({
        rule: "eval-bank-tolerated-stale",
        path,
        message: `tolerated entry ${row.line} matches no violation; delete it`,
      });
  }
  return failures;
}
