import type { KeyedFailure } from "./baseline.ts";
import {
  frontmatterBlock,
  isSeq,
  lookup,
  parseFrontmatter,
  printable,
  render,
  stringText,
} from "./frontmatter.ts";
import {
  METADATA_RULE,
  SHIPPED_SURFACES,
  type SkillDeclaration,
} from "./skill-meta.ts";
import { proseLines, type SkillDoc } from "./xref-md.ts";

/** The rule name for a `Capability summary` heading, at any level and in any case, in a `SKILL.md`. */
export const SUMMARY_BLOCK_RULE = "skill-summary-block";

/** The rule name for a `SKILL.md` without exactly one `## References` heading as its last level-two heading. */
export const REFERENCES_INDEX_RULE = "skill-references-index";

/** The rule for a missing `## Don't use when` heading or a malformed Forge routing example. */
export const ROUTING_SECTION_RULE = "skill-routing-section";

/**
 * The rule name for a frontmatter `name` that is not lowercase kebab-case, exceeds 64 characters or differs from the
 * skill's directory name.
 */
export const NAME_FORMAT_RULE = "skill-name-format";

/** The rule name for a frontmatter `description` that is not a string of at most 1,024 characters. */
export const DESCRIPTION_LENGTH_RULE = "skill-description-length";

/**
 * The rule name for a declared mode, mode alias or flag that the frontmatter `argument-hint` does not name as a whole
 * word.
 */
export const ARGUMENT_HINT_RULE = "skill-argument-hint";

// The limits that skill hosts enforce when they load a skill's frontmatter.
const MAX_NAME = 64;
const MAX_DESCRIPTION = 1024;

const NAME_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// Hyphens stay inside a token so a flag keeps its leading `--` and an alias does not match part of a hyphenated word.
const HINT_SEPARATOR = /[^a-z0-9-]+/;

const SKILL_FILE = /^skills\/[^/]+\/SKILL\.md$/;

// The same ATX shape that `headings()` in xref-md.ts reads, with the hash run captured because these rules need the level.
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;

const SUMMARY = "capability summary";
const REFERENCES = "References";
const ROUTING = "Don't use when";
const GUIDE = "skills/forge/references/forging/forging-skills.md";

function cells(row: string): string[] {
  return row
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());
}

const KIND = /^(?:cannot|better elsewhere|safety stop)$/i;

// Read positions before testing the kind. Both the request and the reason
// may say e.g. "cannot" without classifying the route.
function routingItem(item: string): boolean {
  const text = item.replace(/[`*]/g, "").trim().replace(/\s+/g, " ");
  if (/^(?:order|input(?: signal)?)\s*:/i.test(text)) {
    const parts = text
      .split(
        /\b(order|input(?: signal)?|owner|use this instead|kind|why|reason)\s*:\s*/i,
      )
      .slice(1);
    if (/^order$/i.test(parts[0] ?? "")) parts.splice(0, 2);
    const [input, signal, owner, target, kind, value, why, reason] = parts;
    return (
      parts.length === 8 &&
      /^input(?: signal)?$/i.test(input ?? "") &&
      /\w/.test(signal ?? "") &&
      /^(?:owner|use this instead)$/i.test(owner ?? "") &&
      /\w/.test(target ?? "") &&
      /^kind$/i.test(kind ?? "") &&
      KIND.test((value ?? "").replace(/[\s.;,|→—-]+$/, "")) &&
      /^(?:why|reason)$/i.test(why ?? "") &&
      /\w/.test(reason ?? "")
    );
  }
  // A parenthesized kind can introduce the explanation after the owner.
  const fields = text
    .replace(/\(([^()]+)\)\s*(?:because\s+|[.,:—-]\s*)/i, "|$1|")
    .split(/\||→|->|—|;|\s+-\s+/)
    .map((field) => field.trim());
  if (fields.length === 3 && /\s+to\s+/i.test(fields[0] ?? "")) {
    const route = fields.shift() ?? "";
    fields.unshift(...route.split(/\s+to\s+/i));
  }
  if (fields.length === 5 && /^\d+$/.test(fields[0] ?? "")) fields.shift();
  return (
    fields.length === 4 &&
    fields.every((field) => /\w/.test(field)) &&
    KIND.test(fields[2] ?? "")
  );
}

function routingProblem(example: string): string | undefined {
  const afterHeading = example.split(/^## Don't use when[ \t]*$/m)[1] ?? "";
  // A peer or higher heading ends the routes, even inside the same example fence.
  const body = afterHeading.split(/^ {0,3}#{1,2}(?:[ \t]|$)/m, 1)[0] ?? "";
  const rows = body
    .split("\n")
    .filter((line) => /^ *\|/.test(line))
    .map(cells);
  const header = rows[0];
  if (header) {
    const offset = header[0] === "Order" ? 1 : 0;
    if (
      header.slice(offset).join("|") !==
      "Input signal|Use this instead|Kind|Why"
    )
      return "has missing or misplaced columns";
    if (rows.length < 3) return "has no redirects";
    for (const row of rows.slice(2)) {
      if (row.length !== header.length || !row.every(Boolean))
        return "has an incomplete row";
      const kind = row[offset + 2]?.replace(/[`*]/g, "") ?? "";
      if (!KIND.test(kind)) return `has an unknown kind "${printable(kind)}"`;
    }
    return undefined;
  }
  const items = body.split(/^ *\d+[.)]\s+/m).slice(1);
  if (!items.length) return "has no routing table or ordered list";
  if (!items.every(routingItem)) return "has an incomplete ordered list item";
  return undefined;
}

function exampleSurfaces(example: string): string[] {
  const { block, closed } = frontmatterBlock(example);
  if (!closed) return [];
  try {
    const surfaces = lookup(parseFrontmatter(block), "metadata", "surfaces");
    return isSeq(surfaces)
      ? surfaces.items.map((item) => stringText(item) ?? render(item))
      : [];
  } catch {
    return [];
  }
}

function guideFindings(text: string): KeyedFailure[] {
  const out: KeyedFailure[] = [];
  // Only Forge teaches the complete set. Individual skills can declare a subset.
  function checkSurfaces(source: string, names: string[]) {
    const missing = new Set<string>(SHIPPED_SURFACES);
    const issues: string[] = [];
    for (const name of names) {
      if (missing.delete(name)) continue;
      const reason = SHIPPED_SURFACES.some((surface) => surface === name)
        ? "repeated"
        : "unknown";
      issues.push(`${reason} ${printable(name)}`);
    }
    for (const name of missing) issues.push(`missing ${name}`);
    if (issues.length)
      out.push({
        rule: METADATA_RULE,
        path: GUIDE,
        key: `metadata.surfaces ${source}`,
        message: `metadata.surfaces ${source} must list each shipped surface once: ${issues.join(", ")}`,
      });
  }

  // These examples are fenced, so the ordinary prose projection omits them.
  const sections = text
    .replaceAll("\r\n", "\n")
    .replace(/^[ \t]*>.*$/gm, "")
    .split(/^### /m);
  const front =
    sections.find((section) => section.startsWith("Required frontmatter\n")) ??
    "";
  const yaml = /^(`{3,}|~{3,})ya?ml\n([\s\S]*?)^\1$/m.exec(front)?.[2] ?? "";
  checkSurfaces("example", exampleSurfaces(yaml));
  const row = /^\|\s*`metadata\.surfaces`\s*\|.*$/m.exec(front)?.[0] ?? "";
  const values = (cells(row)[2] ?? "")
    .replace(/^One or more of\s+/i, "")
    .replace(/,\s*each once\.?$/i, "")
    .replaceAll("`", "");
  checkSurfaces("table", values ? values.split(/\s*,\s*/) : []);

  const routing =
    sections.find((section) =>
      /^(?:\d+\. )?`## Don't use when`\n/.test(section),
    ) ?? "";
  const example =
    /^(`{3,}|~{3,})(?:markdown|md)\n([\s\S]*?)^\1$/m.exec(routing)?.[2] ?? "";
  const problem = routingProblem(example);
  if (problem)
    out.push({
      rule: ROUTING_SECTION_RULE,
      path: GUIDE,
      key: "routing example",
      message: `The routing example ${problem}. Expected Input signal, Use this instead, Kind and Why in order, optionally preceded by Order, or an equivalent ordered list.`,
    });
  return out;
}

interface Heading {
  level: number;
  text: string;
}

function headingsWithLevel(text: string, lines: typeof proseLines): Heading[] {
  const out: Heading[] = [];
  for (const { text: line } of lines(text)) {
    const match = HEADING.exec(line);
    if (match) out.push({ level: match[1]?.length ?? 0, text: match[2] ?? "" });
  }
  return out;
}

function bodyFindings(
  rel: string,
  text: string,
  lines: typeof proseLines,
): KeyedFailure[] {
  const out: KeyedFailure[] = [];
  const heads = headingsWithLevel(text, lines);
  // A baseline entry accepts every finding with its key, so a repeat of the same heading text gets its occurrence
  // number in the key; otherwise one accepted heading would hide each later copy.
  const seen = new Map<string, number>();
  for (const h of heads) {
    if (h.text.toLowerCase() !== SUMMARY) continue;
    const n = (seen.get(h.text) ?? 0) + 1;
    seen.set(h.text, n);
    out.push({
      rule: SUMMARY_BLOCK_RULE,
      path: rel,
      key: n === 1 ? h.text : `${h.text} (${n})`,
      message: `heading "${h.text}" at level ${h.level}; expected no Capability summary heading at any level`,
    });
  }
  const second = heads.filter((h) => h.level === 2);
  const indexes = second.filter((h) => h.text === REFERENCES).length;
  const last = second.at(-1)?.text;
  if (indexes !== 1 || last !== REFERENCES) {
    out.push({
      rule: REFERENCES_INDEX_RULE,
      path: rel,
      key: "references",
      message: `found ${indexes} "## ${REFERENCES}" heading(s) and the last level-two heading is ${last === undefined ? "missing" : `"## ${last}"`}; expected exactly one "## ${REFERENCES}" as the last level-two heading`,
    });
  }
  if (!second.some((h) => h.text === ROUTING)) {
    out.push({
      rule: ROUTING_SECTION_RULE,
      path: rel,
      key: "routing",
      message: `found no "## ${ROUTING}" heading; expected one that names the requests this skill does not handle`,
    });
  }
  return out;
}

function frontmatterFindings(declaration: SkillDeclaration): KeyedFailure[] {
  const { frontmatter, rel, skill } = declaration;
  // The frontmatter rules already report a block that is missing, unclosed or not a mapping.
  if (frontmatter === undefined) return [];
  const out: KeyedFailure[] = [];

  const name = lookup(frontmatter, "name");
  if (name !== undefined) {
    const value = stringText(name);
    const problems: string[] = [];
    if (value === undefined) {
      problems.push("is not a string");
    } else {
      const length = [...value].length;
      if (!NAME_SHAPE.test(value)) problems.push("is not lowercase kebab-case");
      if (length > MAX_NAME)
        problems.push(`has ${length} characters; the limit is ${MAX_NAME}`);
      if (value !== skill)
        problems.push(`differs from the directory name "${skill}"`);
    }
    if (problems.length > 0) {
      const shown =
        value === undefined ? render(name) : `"${printable(value)}"`;
      out.push({
        rule: NAME_FORMAT_RULE,
        path: rel,
        key: "name",
        message: `name ${shown} ${problems.join(", ")}; expected lowercase letters and digits in hyphen-separated groups, at most ${MAX_NAME} characters, equal to the directory name "${skill}"`,
      });
    }
  }

  const description = lookup(frontmatter, "description");
  if (description !== undefined) {
    const value = stringText(description);
    const length = value === undefined ? 0 : [...value].length;
    if (value === undefined || length > MAX_DESCRIPTION) {
      out.push({
        rule: DESCRIPTION_LENGTH_RULE,
        path: rel,
        key: "description",
        message:
          value === undefined
            ? `description is not a string; expected a string of at most ${MAX_DESCRIPTION} characters`
            : `description has ${length} characters; the limit is ${MAX_DESCRIPTION}`,
      });
    }
  }

  const words = [
    ...(declaration.modes ?? []),
    ...declaration.aliases.keys(),
    ...declaration.flags,
  ];
  if (words.length === 0) return out;
  const hint = stringText(lookup(frontmatter, "argument-hint"));
  const tokens = new Set((hint ?? "").split(HINT_SEPARATOR));
  for (const word of words) {
    if (tokens.has(word)) continue;
    out.push({
      rule: ARGUMENT_HINT_RULE,
      path: rel,
      key: word,
      message:
        hint === undefined
          ? `${word} is declared but the skill has no string argument-hint; expected an argument-hint that names ${word} as a whole word`
          : `${word} is declared but argument-hint "${printable(hint)}" does not name it as a whole word; expected ${word} between characters other than lowercase letters, digits and hyphens`,
    });
  }
  return out;
}

/**
 * The structure findings for the skills: first the body rules for every `skills/<name>/SKILL.md` in the documents, in
 * document order, including the authoring examples in Forge's guide, then frontmatter rules in map order.
 * Headings in fenced code do not count toward the SKILL.md rules.
 * The frontmatter rules use the declarations as `readDeclarations` returns them and report nothing for a skill
 * whose frontmatter it could not read.
 */
export function structureFindings(
  docs: ReadonlyMap<string, SkillDoc>,
  declarations: ReadonlyMap<string, SkillDeclaration>,
  lines = proseLines,
): KeyedFailure[] {
  const out: KeyedFailure[] = [];
  for (const [rel, doc] of docs) {
    if (rel === GUIDE) out.push(...guideFindings(doc.text));
    if (!SKILL_FILE.test(rel)) continue;
    out.push(...bodyFindings(rel, doc.text, lines));
  }
  for (const declaration of declarations.values())
    out.push(...frontmatterFindings(declaration));
  return out;
}
