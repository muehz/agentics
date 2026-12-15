import type { Failure } from "../../check.ts";
import {
  assetFiles,
  auditFileError,
  isFileErrorOfKind,
  readRepoFile,
} from "./files.ts";
import { skillName } from "./frontmatter.ts";
import type { Family, ResolvedSkillsContext } from "./index.ts";
import { SkillsTreeModel } from "./tree-model.ts";

const RULE = "flow-emission-declared";

/** The skills whose SKILL.md must declare flow-state emission, in report order. */
const FLOW_ROSTER: readonly string[] = [
  "intent",
  "spec",
  "decompose",
  "execute",
  "gate",
  "triage",
];

const FLOW_HELPER_CALL = "agx flow";
const FLOW_STATE_REF_TARGET = "execute/references/flow-state.md";
const INVENTORY = "skills/execute/references/flow-evidence.md";
const WRITER_EVENTS = {
  spec: [
    "review spec.md",
    "waive direction-review",
    "waive spec-step <step>",
    "note policy",
  ],
  decompose: ["note coverage"],
  triage: ["commit triage", "escape"],
};

// A ban on binding leaves the event claim intact. Keep scope limits such as "(for fixed findings)".
const BIND_DISCLAIMER =
  /\((?:never|not|no|without)\s+(?:`bind`|bind(?:ing)?)(?:\s+rows?)?\)/gi;

/** Only the named writer's Rows cell declares its events. Examples and other tables cannot supply them. */
function inventoryFailures(tree: SkillsTreeModel): Failure[] {
  let text: string;
  try {
    text = tree.read(INVENTORY);
  } catch (error) {
    if (isFileErrorOfKind(error, "missing")) return [];
    throw auditFileError("reading", INVENTORY, error);
  }
  const lines = tree
    .contractProse(text)
    .split("\n")
    .map((line) => line.trim());
  const heading = lines.indexOf("## Rows each skill writes");
  const rows: string[][] = [];
  if (heading >= 0) {
    for (const line of lines.slice(heading + 1)) {
      if (!line.startsWith("|")) {
        if (rows.length || /^#{1,6}(?:\s|$)/.test(line)) break;
        continue;
      }
      rows.push(line.split("|").map((cell) => cell.trim()));
    }
  }
  const failures: Failure[] = [];
  function report(message: string) {
    failures.push({ rule: RULE, path: INVENTORY, message });
  }
  for (const [writer, events] of Object.entries(WRITER_EVENTS)) {
    const matches = rows.filter((row) => row[1] === `\`${writer}\``);
    if (matches.length !== 1) {
      report(
        `${matches.length ? "duplicate" : "missing"} ${writer} row under Rows each skill writes`,
      );
      continue;
    }
    const cell = matches[0]?.[2] ?? "";
    for (const event of events) {
      const token = `\`${event}\``;
      if (!cell.includes(token))
        report(`${writer} row does not declare ${token}`);
    }
    // "Only for an authorized push" and "escape only for ..." restrict scope, not the event list.
    if (
      writer === "triage" &&
      cell.includes("`commit triage`") &&
      /(?<!\b(?:not|never)(?:\s+(?:write|record|log))?\s+)(?:\bonly\s+`escape`|`escape`\s+only)(?:\s+rows?)?\s*(?:[,.;:]|$|(?:is|are)\s+written\b)/i.test(
        cell.replace(BIND_DISCLAIMER, ""),
      )
    ) {
      report("triage row limits writes to `escape` despite `commit triage`");
    }
  }
  return failures;
}

/**
 * Every markdown link destination `](dest)` in `text`, in order. The scan is plain: it knows nothing of fences or
 * nesting, and a `](` with no `)` after it ends the scan. Callers match a destination by substring.
 */
function linkDestinations(text: string): string[] {
  const out: string[] = [];
  let rest = text;
  for (;;) {
    const start = rest.indexOf("](");
    if (start < 0) return out;
    rest = rest.slice(start + 2);
    const end = rest.indexOf(")");
    if (end < 0) return out;
    out.push(rest.slice(0, end));
    rest = rest.slice(end + 1);
  }
}

/**
 * Each roster skill's SKILL.md names the flow helper by its call form and links the record contract. A skill is found
 * by the `name:` value its file declares, the later sorted file winning a duplicate, and reported at
 * `skills/<name>/SKILL.md` whatever file held it. A roster skill that is absent is not a finding.
 */
function flowEmissionRules(
  root: string,
  { tree = new SkillsTreeModel(root) }: ResolvedSkillsContext,
): Failure[] {
  const byName = new Map<string, string>();
  for (const rel of assetFiles(root)) {
    if (!rel.endsWith("/SKILL.md")) continue;
    let text: string;
    try {
      text = readRepoFile(root, rel);
    } catch (error) {
      throw auditFileError("reading", rel, error);
    }
    const name = skillName(text);
    if (name === undefined) continue;
    byName.set(name, text);
  }
  const failures: Failure[] = [];
  for (const name of FLOW_ROSTER) {
    const text = byName.get(name);
    if (text === undefined) continue;
    const path = `skills/${name}/SKILL.md`;
    if (!text.includes(FLOW_HELPER_CALL))
      failures.push({
        rule: RULE,
        path,
        message: `${name} does not name the flow helper call ${JSON.stringify(FLOW_HELPER_CALL)}`,
      });
    if (
      !linkDestinations(text).some((dest) =>
        dest.includes(FLOW_STATE_REF_TARGET),
      )
    )
      failures.push({
        rule: RULE,
        path,
        message: `${name} does not link the record contract ${JSON.stringify(FLOW_STATE_REF_TARGET)}`,
      });
  }
  return failures.concat(inventoryFailures(tree));
}

/** The `flow-emission` family checks helper calls, contract links and the shared writer inventory. */
export const FAMILY: Family = {
  name: "flow-emission",
  rules: [RULE],
  run: flowEmissionRules,
};
