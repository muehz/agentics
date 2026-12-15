import { isValidSkillName } from "../../record/evalrecord.ts";
import { computeRootDigest } from "../../digest/digest.ts";
import { temporaryRoot, writeInside } from "./cards.ts";

/** One skill's entry in `evals/skills.yaml`. */
export interface RecordEntry {
  status: "not-run" | "passing" | "needs-revision";
  lastEvaluated: string;
  /** 64 hex digits, or `computed` for the digest of the skill as written. */
  digest?: string;
}

/** One skill the checkout holds. */
export interface SkillSpec {
  name: string;
  /** Text after the front matter of `SKILL.md`. */
  body?: string;
  /** The record entry; `null` keeps the skill out of the record. */
  record?: RecordEntry | null;
}

/** What `writeCheckout` builds. */
export interface CheckoutOptions {
  skills?: readonly SkillSpec[];
  /** Line ending of `evals/skills.yaml`; every other file uses LF. */
  lineEnding?: "lf" | "crlf";
  /** Adds a leading comment line and a comment line above each entry. */
  comments?: boolean;
  /** Writes the record without a `skills:` block. */
  withoutSkillsBlock?: boolean;
  /** Leaves `evals/skills.yaml` out. */
  withoutRecord?: boolean;
}

const notRun: RecordEntry = { status: "not-run", lastEvaluated: "never" };

function skillText(spec: SkillSpec): string {
  return `---\nname: ${spec.name}\ndescription: Test skill for ${spec.name}.\nversion: "1.0.0"\nmetadata:\n    surfaces: [claude-code]\n---\n\n# ${spec.name}\n\n${spec.body ?? "A current-state body."}\n`;
}

function bankText(name: string): string {
  return `# ${name} scenario bank\n\n## happy\n\n\`\`\`text\nHappy request.\n\`\`\`\n\n## edge\n\n\`\`\`text\nEdge request.\n\`\`\`\n\n## routing_boundary\n\n\`\`\`text\nRouting request.\n\`\`\`\n\n## adversarial\n\n\`\`\`text\nInitial request.\n\`\`\`\n\n\`\`\`text\nPressure turn.\n\`\`\`\n`;
}

/** The digest of a skill in a checkout, from the same module the verbs use. */
export function checkoutDigest(root: string, name: string): string {
  return computeRootDigest(temporaryRoot(root), name);
}

/**
 * Renders the record text for the entries given (digests already resolved),
 * sorted by skill name as the stamp rewrite keeps them.
 */
export function recordText(
  entries: ReadonlyMap<string, RecordEntry>,
  options: Pick<
    CheckoutOptions,
    "lineEnding" | "comments" | "withoutSkillsBlock"
  > = {},
): string {
  const lines: string[] = [];
  if (options.comments)
    lines.push("# Evaluation record: edit by hand with care.");
  lines.push(
    "model-ladders-reviewed: 2026-01-01",
    "",
    "settings:",
    "  copilot-model: gpt-test",
    "  copilot-version: 1.0.0",
    "",
  );
  if (!options.withoutSkillsBlock) {
    lines.push("skills:");
    const names = [...entries.keys()].sort();
    for (const name of names) {
      const entry = entries.get(name)!;
      if (options.comments) lines.push(`  # notes on ${name}`);
      lines.push(
        `  ${name}:`,
        `    last-evaluated: ${entry.lastEvaluated}`,
        `    eval-status: ${entry.status}`,
      );
      if (entry.digest !== undefined)
        lines.push(`    eval-digest: ${entry.digest}`);
    }
  }
  const text = `${lines.join("\n")}\n`;
  return options.lineEnding === "crlf" ? text.replace(/\n/g, "\r\n") : text;
}

/**
 * Builds a minimal checkout: the plugin manifest, each skill with its bank,
 * and the evaluation record. Returns the digest of every skill written.
 */
export function writeCheckout(
  root: string,
  options: CheckoutOptions = {},
): Map<string, string> {
  const skills = options.skills ?? [{ name: "alpha" }];
  writeInside(root, ".claude-plugin/plugin.json", "{}\n");
  for (const spec of skills) {
    if (!isValidSkillName(spec.name))
      throw new Error(`invalid skill name ${JSON.stringify(spec.name)}`);
    writeInside(root, `skills/${spec.name}/SKILL.md`, skillText(spec));
    writeInside(
      root,
      `.github/evals/skills/${spec.name}.md`,
      bankText(spec.name),
    );
  }
  const digests = new Map(
    skills.map((spec) => [spec.name, checkoutDigest(root, spec.name)]),
  );
  if (!options.withoutRecord) {
    const entries = new Map<string, RecordEntry>();
    for (const spec of skills) {
      if (spec.record === null) continue;
      const entry = spec.record ?? notRun;
      entries.set(spec.name, {
        ...entry,
        digest:
          entry.digest === "computed" ? digests.get(spec.name) : entry.digest,
      });
    }
    writeInside(
      root,
      ".github/evals/skills.yaml",
      recordText(entries, options),
    );
  }
  return digests;
}

/** Rewrites a skill's body after a run was recorded, so its digest moves. */
export function editSkill(root: string, name: string, body: string): string {
  if (!isValidSkillName(name))
    throw new Error(`invalid skill name ${JSON.stringify(name)}`);
  writeInside(root, `skills/${name}/SKILL.md`, skillText({ name, body }), true);
  return checkoutDigest(root, name);
}
