import path from "node:path";
import type { Failure } from "../../check.ts";
import { auditFileError } from "./files.ts";
import { skillName } from "./frontmatter.ts";
import type { Family, ResolvedSkillsContext } from "./index.ts";
import { policyLinks } from "./shared-contracts.ts";
import { SkillsTreeModel } from "./tree-model.ts";

const RULE = "flow-emission-declared";

/** The skills whose SKILL.md must declare a flow command and its contract, in report order. */
const FLOW_ROSTER: readonly string[] = [
  "intent",
  "spec",
  "decompose",
  "execute",
  "gate",
];

const FLOW_CALL = /\bagx flow(?:\s+(?:enter|approve|done|close))?\b/;
const RETIRED_CALL = /\bagx flow\s+(?:log|audit|where|bind|status|path)\b/;
const FLOW_CONTRACT = "skills/execute/references/flow.md";

/**
 * Each roster skill's SKILL.md names the flow helper by its call form and links the flow contract. A skill is found
 * by the `name:` value its file declares, the later sorted file winning a duplicate, and reported at
 * `skills/<name>/SKILL.md` whatever file held it. A roster skill that is absent is not a finding.
 */
function flowEmissionRules(
  root: string,
  { tree = new SkillsTreeModel(root) }: ResolvedSkillsContext,
): Failure[] {
  const byName = new Map<string, { rel: string; text: string }>();
  for (const rel of tree.declarationFiles()) {
    if (!rel.endsWith("/SKILL.md")) continue;
    let text: string;
    try {
      text = tree.read(rel);
    } catch (error) {
      throw auditFileError("reading", rel, error);
    }
    const name = skillName(text);
    if (name === undefined) continue;
    byName.set(name, { rel, text });
  }
  const failures: Failure[] = [];
  for (const name of FLOW_ROSTER) {
    const file = byName.get(name);
    if (!file) continue;
    const { rel, text } = file;
    const report = (message: string) =>
      failures.push({
        rule: RULE,
        path: "skills/" + name + "/SKILL.md",
        message,
      });
    if (!FLOW_CALL.test(text))
      report(name + ' does not name the flow helper call "agx flow"');
    const retired = RETIRED_CALL.exec(text);
    if (retired) report(name + " names retired command " + retired[0]);
    if (
      !policyLinks(text).some(
        (dest) =>
          path.posix.join(path.posix.dirname(rel), dest) === FLOW_CONTRACT,
      )
    )
      report(
        name + ' does not link the flow contract "execute/references/flow.md"',
      );
  }
  return failures;
}

/** The `flow-emission` family checks flow commands and contract links. */
export const FAMILY: Family = {
  name: "flow-emission",
  rules: [RULE],
  run: flowEmissionRules,
};
