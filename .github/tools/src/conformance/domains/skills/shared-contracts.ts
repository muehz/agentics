import path from "node:path";
import { errorMessage, type Failure } from "../../check.ts";
import type { Family } from "./index.ts";
import { extractRelativeLinks } from "./references.ts";
import { SkillsTreeModel } from "./tree-model.ts";

const RULE = "shared-contracts";
const CONTRACT_DIR = "skills/routing/references/contracts";

interface Contract {
  filename: string;
  path?: string;
  consumers: readonly string[];
  copies: readonly RegExp[];
}

// These patterns capture clauses from migrated definitions. A local step list, an applicability note, or a reference
// to the policy by name can stand on its own without repeating a shared definition.
const CONTRACTS: readonly Contract[] = [
  {
    filename: "workflow-steps.md",
    consumers: [
      "skills/decompose/SKILL.md",
      "skills/execute/SKILL.md",
      "skills/execute/references/arena-mode.md",
      "skills/forge/references/quality/advanced-patterns.md",
      "skills/forge/references/quality/skill-hardening-checklist.md",
      "skills/gate/SKILL.md",
      "skills/intent/SKILL.md",
      "skills/intent/references/brief.md",
      "skills/routing/SKILL.md",
    ],
    copies: [
      /add (?:its|the mode's) steps to the (?:session's )?todo list,? after any items already/,
      /add this run's steps to the todo list/,
      /a phase that runs later adds its own steps instead of replacing them/,
      /once step 0 knows what this run does, add to the todo list/,
      /before phase 1, add the four phases and the cleanup checklist to the todo list/,
      /once the entry row is known, add step 0, phases 1 to 3, and the verification checklist to the todo list/,
      /open the todo list with one entry per phase before you launch anything/,
      /copy them into the todo list verbatim, before task-specific items/,
      /add each named step and checklist item verbatim, before that workflow's task-specific items/,
    ],
  },
  {
    filename: "native-plan-tracking.md",
    path: "skills/routing/references/native-plan-tracking.md",
    consumers: ["skills/decompose/SKILL.md", "skills/execute/SKILL.md"],
    copies: [],
  },
  {
    filename: "principles-check.md",
    consumers: [
      "skills/challenge/SKILL.md",
      "skills/decompose/SKILL.md",
      "skills/deepen/SKILL.md",
      "skills/diagnose/SKILL.md",
      "skills/execute/SKILL.md",
      "skills/gate/SKILL.md",
      "skills/hillclimb/SKILL.md",
      "skills/intent/SKILL.md",
      "skills/principles/SKILL.md",
      "skills/spec/references/draft.md",
      "skills/tdd/SKILL.md",
    ],
    copies: [
      /shortlist the principles whose applies when [^.]+\. read each shortlisted leaf/,
      /scan the principles index for principles whose applies when [^.]+read each one you shortlist/,
      /scan principles for decisions (?:this work|this solution) could change.{0,30}read each shortlisted leaf/,
      /shortlist a principle only when its applies when cell matches the work and a real decision in this task could go differently/,
      /run this check when the current phase can inspect a real artifact.{0,125}does not count as evidence/,
    ],
  },
  {
    filename: "empirical-questions.md",
    consumers: [
      "skills/challenge/references/discern.md",
      "skills/decompose/SKILL.md",
      "skills/intent/SKILL.md",
      "skills/prototype/SKILL.md",
      "skills/prototype/references/probe.md",
      "skills/routing/SKILL.md",
      "skills/spec/SKILL.md",
      "skills/spec/references/draft.md",
    ],
    copies: [
      /a question whose answer a run can observe.{0,140}is settled by (?:an experiment|prototype)/,
      /a fact that a run can observe.{0,140}is not a judgment call, and no one should be asked/,
      /before asking the user or taking a question to challenge, separate facts an observation can settle from product or preference choices/,
    ],
  },
];

const CONTRACT_CONSUMERS: ReadonlyArray<ReadonlySet<string>> = CONTRACTS.map(
  ({ consumers }) => new Set(consumers),
);
const ALL_CONSUMERS: ReadonlySet<string> = new Set(
  CONTRACTS.flatMap(({ consumers }) => consumers),
);

const INLINE_LINK = /\[([^\]\n]+)\]\([^)\n]+\)/g;
const CODE_SPAN = /(\x60+)([^\x60]+)\1/g;
const KEPT_CODE_SPAN = /^(?:\/?principles|prototype|applies when)$/i;
const EMPHASIS_OR_QUOTES = /[*_"“”]/g;
const WHITESPACE = /\s+/g;

/**
 * Single-word prefilter applied after Markdown link unwrapping, code-span rewriting, and emphasis/quote stripping.
 * Every pattern in `CONTRACTS[].copies` requires one of these substrings, and none of the remaining normalization
 * steps (curly-apostrophe folding, whitespace collapse, trimming, lowercasing) can create one.
 */
const CANDIDATE_WORD_PRE =
  /todo|replacing|task-specific|evidence|observ|shortlist/i;

/**
 * Exact post-normalization anchor prefilter covering every pattern in `CONTRACTS[].copies`.
 * A normalized paragraph without any of these phrases (and without both `shortlist` and `principle`) cannot match
 * any local policy copy.
 */
const NORMALIZED_POLICY_PRE =
  /todo list|instead of replacing|task-specific|does not count as evidence|run can observe|observation can settle/;

function mayContainNormalizedPolicyCopy(normalized: string): boolean {
  return (
    NORMALIZED_POLICY_PRE.test(normalized) ||
    (normalized.includes("shortlist") && normalized.includes("principle"))
  );
}

function checkCanonicalFile(tree: SkillsTreeModel, rel: string): void {
  try {
    const text = tree.read(rel);
    if (!text.trim() || text.includes("\0"))
      throw new Error("expected nonempty Markdown text");
  } catch (cause) {
    throw new Error(
      "skills: shared-contracts: reading " + rel + ": " + errorMessage(cause),
      { cause },
    );
  }
}

function candidatePolicyParagraphs(prose: string): string[] {
  const out: string[] = [];
  for (const paragraph of prose.split(/\n[ \t]*\n/)) {
    let text = paragraph;
    if (text.includes("](")) text = text.replace(INLINE_LINK, "$1");
    if (text.includes("`"))
      text = text.replace(CODE_SPAN, (_span, _ticks, content: string) =>
        KEPT_CODE_SPAN.test(content.trim()) ? content : " ",
      );
    text = text.replace(EMPHASIS_OR_QUOTES, "");
    if (!CANDIDATE_WORD_PRE.test(text)) continue;
    if (text.includes("’")) text = text.replaceAll("’", "'");
    const normalized = text.replace(WHITESPACE, " ").trim().toLowerCase();
    if (mayContainNormalizedPolicyCopy(normalized)) out.push(normalized);
  }
  return out;
}

/** Returns the targets of navigable inline citations in active skill prose. */
export function policyLinks(prose: string): string[] {
  // Skip code spans before looking for inline links. The historic link audit only needs to recognize the target
  // suffix, but a required citation must have a label and must be navigable rather than an image.
  const tokens =
    /(\x60+)(?!\x60)[^\r\n]*?(?<!\x60)\1(?!\x60)|(?<![!\\])\[[^[\]\r\n]+(?<!\\)\]\(([^ \t\r\n)]+)(?:[ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^\r\n)]*\)))?\)/g;
  const citations = Array.from(prose.matchAll(tokens), (match) =>
    match[2] === undefined ? "" : "](" + match[2] + ")",
  ).join("\n");
  return extractRelativeLinks(citations);
}

function canonicalPath(contract: Contract): string {
  return contract.path ?? CONTRACT_DIR + "/" + contract.filename;
}

function audit(root: string, tree = new SkillsTreeModel(root)): Failure[] {
  for (const contract of CONTRACTS)
    checkCanonicalFile(tree, canonicalPath(contract));

  const failures: Failure[] = [];
  for (const { rel, text, scanned } of tree.docs().values()) {
    if (!scanned) continue;
    const isConsumer = ALL_CONSUMERS.has(rel);
    const prose = tree.contractProse(text);
    const paragraphs = candidatePolicyParagraphs(prose);
    const links = isConsumer
      ? new Set(
          policyLinks(prose).map((target) =>
            path.posix.join(path.posix.dirname(rel), target),
          ),
        )
      : undefined;
    for (let i = 0; i < CONTRACTS.length; i += 1) {
      const contract = CONTRACTS[i]!;
      const canonical = canonicalPath(contract);
      if (
        links !== undefined &&
        CONTRACT_CONSUMERS[i]!.has(rel) &&
        !links.has(canonical)
      )
        failures.push({
          rule: RULE,
          path: rel,
          message: "must link to " + canonical,
        });
      if (
        paragraphs.length > 0 &&
        rel !== canonical &&
        paragraphs.some((paragraph) =>
          contract.copies.some((copy) => copy.test(paragraph)),
        )
      )
        failures.push({
          rule: RULE,
          path: rel,
          message: "replace the local policy copy with a link to " + canonical,
        });
    }
  }
  return failures;
}

export const FAMILY: Family = {
  name: RULE,
  rules: [RULE],
  run: (root, context) => audit(root, context?.tree),
};
