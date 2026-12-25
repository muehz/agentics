/** Checks the pinned banks for the skills shipped by this checkout. */
import { createHash } from "node:crypto";
import type { Failure } from "../../check.ts";
import { FenceState } from "../../markdown-fence.ts";
import { repoFileErrorOf } from "../../repo-file-error.ts";
import {
  auditFileError,
  checkedRepoPath,
  isFileErrorOfKind,
  readRepoFile,
  seams,
} from "./files.ts";
import type { SkillsTreeModel } from "./tree-model.ts";

const DIRECTORY = ".github/evals/skills";
const REQUIRED = new Set(["happy", "edge", "routing_boundary", "adversarial"]);

/** A content violation's identity in the skill's tolerated rows. */
interface BankViolation {
  rule: string;
  category: string;
  scenario: string;
  digest: string;
  detail: string;
}

/** Only content findings can be matched by a tolerated row. */
export type BankFinding = { failure: Failure; violation?: BankViolation };

/** Checks the README and one bank per skill, applying tolerance only to present banks. */
export function checkEvalBanks(
  root: string,
  apply: (skill: string, findings: BankFinding[]) => Failure[] = (
    _,
    findings,
  ) => findings.map((item) => item.failure),
  tree?: SkillsTreeModel,
): Failure[] {
  const checkPath = (rel: string) =>
    tree ? tree.checkedPath(rel) : checkedRepoPath(root, rel);
  const readDir = (dir: string) =>
    tree ? tree.readDir(dir) : seams.readDir(dir);
  const read = (rel: string) =>
    tree ? tree.read(rel) : readRepoFile(root, rel);
  const failures: Failure[] = [];
  const readme = `${DIRECTORY}/README.md`;
  try {
    checkPath(readme);
  } catch (error) {
    if (!isFileErrorOfKind(error, "missing"))
      throw auditFileError("checking", readme, error);
    failures.push({
      rule: "eval-bank-readme",
      path: readme,
      message: "scenario-bank directory README is missing",
    });
  }
  let skills: string[];
  try {
    skills = readDir(checkPath("skills"))
      .filter((entry) => entry.isDirectory && !entry.isSymlink)
      .map((entry) => entry.name)
      .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  } catch (error) {
    throw auditFileError("reading", "skills", repoFileErrorOf(error, "skills"));
  }
  if (!skills.length)
    throw new Error(
      "skills: no skill directories found — nothing to audit for eval banks",
    );
  for (const skill of skills) {
    const path = `${DIRECTORY}/${skill}.md`;
    let text: string;
    try {
      text = read(path);
    } catch (error) {
      if (!isFileErrorOfKind(error, "missing"))
        throw auditFileError("reading", path, error);
      failures.push({
        rule: "eval-bank-present",
        path,
        message: `missing pinned scenario bank for skill '${skill}'`,
      });
      continue;
    }
    failures.push(...apply(skill, auditBank(path, text, new Set(skills))));
  }
  return failures;
}

type Line = { raw: string; fenced: boolean; closed: boolean; prompt: boolean };
type Scenario = {
  title: string;
  lines: Line[];
  body: string;
  criterion: boolean;
  inventory: boolean;
  names: Set<string>;
};
type Report = (
  rule: string,
  message: string,
  violation?: BankViolation,
) => void;

// The pinned reader includes U+0085 in whitespace and preserves U+FEFF.
// Native String.prototype.trim() matches \p{White_Space} identically whenever neither U+0085 nor U+FEFF appears.
function trim(text: string): string {
  if (!text.includes("\u0085") && !text.includes("\uFEFF")) return text.trim();
  return text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
}

function makeTrimmer(wholeText: string): (line: string) => string {
  return wholeText.includes("\u0085") || wholeText.includes("\uFEFF")
    ? trim
    : (line) => line.trim();
}

function isFixture(label: string): boolean {
  if (
    !/:\s*(?:__|\*\*)?$/.test(label) ||
    /\b(user|request|prompt|scenario|case|turn|follow[ -]?up)\b/i.test(label)
  )
    return false;
  const plain = label.replace(/^(__|\*\*)/, "");
  return (
    /^(fixture|trace|transcript|excerpt|extractor\s+digests?|reviewer\s+outputs?|build\s+log|log\s+output|file\s+contents?|contents?\s+of)\b/i.test(
      plain,
    ) ||
    /^(sample|example)\s+(log|output|file|data|event|payload|input|response|config)\b/i.test(
      plain,
    )
  );
}

// Any complete fence counts as a request for presence. Only prompt-like
// fences participate in the check for independent prompts without headings.
function scan(text: string, trimLine: (line: string) => string): Line[] {
  const fence = new FenceState();
  const hasSpecial = text.includes("\u0085") || text.includes("\uFEFF");
  let label = "";
  let prompt = false;
  return text.split("\n").map((raw) => {
    const open = fence.open();
    const normalized =
      hasSpecial && (raw.includes("\u0085") || raw.includes("\uFEFF"))
        ? raw.replaceAll("\u0085", "\t").replaceAll("\uFEFF", "_")
        : raw;
    const fenced = fence.step(normalized);
    if (!open && fenced) {
      const info = trimLine(trimLine(raw).replace(/^(`+|~+)/, "")).split(
        /\s/,
      )[0]!;
      prompt =
        /^(text|txt|plain|plaintext|prompt)?$/i.test(info) && !isFixture(label);
    }
    if (fenced) {
      label = "";
    } else {
      const trimmed = trimLine(raw);
      if (trimmed) label = trimmed;
    }
    return { raw, fenced, closed: open && !fence.open(), prompt };
  });
}

function auditBank(
  path: string,
  text: string,
  names: Set<string>,
): BankFinding[] {
  const trimLine = makeTrimmer(text);
  const findings: BankFinding[] = [];
  const report: Report = (rule, message, violation) => {
    const failure = { rule, path, message };
    findings.push(violation ? { failure, violation } : { failure });
  };
  const sections: { name: string; lines: Line[] }[] = [];
  const present = new Set<string>();
  for (const line of scan(text, trimLine)) {
    if (!line.fenced && line.raw.startsWith("## ")) {
      const name = line.raw.slice(3);
      sections.push({ name, lines: [] });
      if (REQUIRED.has(name)) present.add(name);
    } else {
      if (!present.size && !line.fenced && line.raw.startsWith("Not skills:")) {
        for (const token of line.raw.slice("Not skills:".length).split(",")) {
          const name = /^\/([a-z][a-z0-9-]*)$/.exec(trimLine(token))?.[1];
          if (name) names.add(name);
        }
      }
      sections.at(-1)?.lines.push(line);
    }
  }
  for (const name of REQUIRED)
    if (!present.has(name))
      report("eval-bank-heading", `missing required heading '## ${name}'`);
  for (const { name } of sections)
    if (!REQUIRED.has(name))
      report(
        "eval-bank-category",
        `noncanonical top-level category heading '## ${name}'`,
      );

  const seen = new Set<string>();
  const previous = new Map<string, string>();
  for (const { name, lines } of sections) {
    if (!REQUIRED.has(name)) continue;
    if (seen.has(name))
      report(
        "eval-bank-heading-duplicate",
        `duplicate canonical heading '## ${name}'`,
      );
    seen.add(name);
    if (!lines.some((line) => trimLine(line.raw)))
      report(
        "eval-bank-category-empty",
        `category '${name}' has an empty body`,
      );
    else if (!lines.some((line) => line.closed))
      report(
        "eval-bank-category-request",
        `category '${name}' has no fenced user request`,
      );
    else auditCategory(name, lines, names, previous, report, trimLine);
  }
  return findings;
}

function qualifier(text: string): string | undefined {
  return /^(?:[-*+] \p{White_Space}*)?(?:\*\*)?(?:Correct behaviou?r|Expected|Pass|Fail|Failure|Failures)([^:]{0,40}):/u.exec(
    text,
  )?.[1];
}

// A closing delimiter must have exactly the width of its opener. Index
// backtick runs once so unmatched delimiters don't rescan the whole line.
function collectNames(raw: string, names: Set<string>): void {
  if (!raw.includes("`")) return;
  const runs = [...raw.matchAll(/`+/g)];
  const next = new Map<number, number>();
  const end: number[] = [];
  for (let i = runs.length - 1; i >= 0; i--) {
    const width = runs[i]![0].length;
    end[i] = next.get(width) ?? -1;
    next.set(width, i);
  }
  for (let i = 0; i < runs.length; i++) {
    const close = end[i]!;
    if (close < 0) continue;
    const run = runs[i]!;
    const span = raw.slice(run.index + run[0].length, runs[close]!.index);
    const name =
      /^(?:\/(?:agentics:)?|\$agentics:)([a-z][a-z0-9-]*)(?: |$)/.exec(
        span,
      )?.[1];
    if (name) names.add(name);
    i = close;
  }
}

const SEVERITY =
  /^(must|should|may|shall|must-not|should-not|required|optional|recommended|critical|high|medium|low|blocker|major|minor|nice-to-have|p[0-3])$|^(tier|severity)\s*:/i;

function tierError(text: string): string | undefined {
  if (!text.startsWith("[")) return;
  const end = text.indexOf("]");
  if (end < 0) {
    if (/^\[\s*(must|should)\b/i.test(text))
      return 'malformed assertion tier tag: unclosed "[" (expected [must] or [should])';
    return;
  }
  const rest = text.slice(end + 1);
  if (rest.startsWith("[") || rest.startsWith("(")) return;
  const tag = text.slice(1, end);
  const prefix = `malformed assertion tier tag "[${tag}]": `;
  if (tag === "must" || tag === "should") {
    if (rest && !/^\s/.test(rest))
      return prefix + "must be followed by whitespace and assertion text";
    if (!trim(rest)) return `tier tag '[${tag}]' with no assertion text`;
  } else if ((!rest || /^\s/.test(rest)) && SEVERITY.test(trim(tag)))
    return prefix + "expected [must] or [should]";
}

function readScenario(
  title: string,
  lines: Line[],
  tierErrors: string[],
  trimLine: (line: string) => string,
): Scenario {
  const names = new Set<string>();
  let criterion = false,
    inventory = false,
    listing = false;
  for (const { raw, fenced } of lines) {
    if (fenced) continue;
    const text = trimLine(raw);
    collectNames(raw, names);
    if (qualifier(text) !== undefined) criterion = true;
    if (raw.startsWith("#") || text === "Workspace:" || text === "Artifacts:")
      listing = false;
    if (text === "Assertions:") listing = true;
    if (!listing || !text.startsWith("- **")) continue;
    const sep = text.indexOf(":**", 4);
    if (sep < 0) continue;
    const id = trimLine(text.slice(4, sep));
    const content = trimLine(text.slice(sep + 3));
    if (!id || !content) continue;
    const issue = tierError(content);
    if (issue)
      tierErrors.push(`sub-scenario '${title}' assertion '${id}' has ${issue}`);
    else inventory = true;
  }
  return {
    title,
    lines,
    body: lines.map((line) => line.raw).join("\n"),
    criterion,
    inventory,
    names,
  };
}

function barePromptProblem(
  lead: Scenario,
  hasSubs: boolean,
  trimLine: (line: string) => string,
): string | undefined {
  const prompts = lead.lines.filter((line) => line.closed && line.prompt);
  if (!prompts.length) return;
  if (hasSubs) {
    if (prompts.length > 1 || lead.inventory)
      return "mixes bare prompts before '###' sub-headings with an Assertions: inventory; move each prompt under its own '###' sub-heading";
    return;
  }
  if (prompts.length < 2) return;

  let between = false,
    turn = false,
    criterion = false;
  for (const line of lead.lines) {
    if (line === prompts[0]) between = true;
    if (line === prompts.at(-1)) between = false;
    if (line.fenced) continue;
    const text = trimLine(line.raw);
    const label = qualifier(text);
    if (
      /\bturn\b/i.test(label ?? "") ||
      /^(?:__|\*\*)?(turn\s+\d+|follow[ -]?up\b|continuation\b|[a-z]{1,3}\d+\s*(user\b|[,:(–—-]))/i.test(
        text,
      )
    )
      turn = true;
    if (!between) continue;
    if (label !== undefined) criterion = true;
    if (
      /^[-_*]{3,}/.test(text) ||
      /^(?:__|\*\*)([Ss]cenario|[Pp]rompt|[Cc]ase)\b.*(?:__|\*\*):?$/.test(
        text,
      ) ||
      /^(Scenario|Prompt|Case)\s+(\d+|[A-Z]\b|[A-Z]\d+)(\s*[:.–—-]|$)/.test(
        text,
      )
    )
      return "has multiple bare prompts without '###' sub-headings; use '###' sub-headings for each sub-scenario";
  }
  if (turn) return;
  if (criterion)
    return "has multiple bare prompts separated by expected-behavior criteria without '###' sub-headings; give each sub-scenario a '###' heading";
  if (lead.inventory)
    return "has multiple bare prompts with a shared Assertions: inventory and no '###' sub-headings; give each sub-scenario a '###' heading with its own Assertions: list";
}

function auditCategory(
  category: string,
  lines: Line[],
  accepted: Set<string>,
  previous: Map<string, string>,
  report: Report,
  trimLine: (line: string) => string,
): void {
  const tierErrors: string[] = [];
  const groups = [{ title: "(lead)", lines: [] as Line[] }];
  for (const line of lines) {
    if (!line.fenced && /^###(?: |$)/.test(line.raw))
      groups.push({
        title: trimLine(line.raw.slice(3)) || "(untitled)",
        lines: [],
      });
    else groups.at(-1)!.lines.push(line);
  }
  const scenarios = groups.map((group) =>
    readScenario(group.title, group.lines, tierErrors, trimLine),
  );
  const lead = scenarios[0]!;
  const prefix = `category '${category}' `;
  const problem = barePromptProblem(lead, scenarios.length > 1, trimLine);
  if (problem) report("eval-bank-bare-multi-prompt", prefix + problem);
  for (const issue of tierErrors)
    report("eval-bank-assertion-tier", prefix + issue);

  // Setup before the first named scenario still needs tier validation.
  if (!lead.lines.some((line) => line.closed)) scenarios.shift();
  const needsInventory = scenarios.some((item) => item.inventory);
  for (const { title, body, criterion, inventory, names, lines } of scenarios) {
    const subject = `'${category}' sub-scenario '${title}'`;
    let digest: string | undefined;
    const violation = (rule: string, reason: string, detail = "-") => {
      // Tolerances ignore line wrapping but preserve all non-ASCII whitespace.
      digest ??= createHash("sha256")
        .update(body.replace(/[ \r\n\t]+/g, " ").replace(/^ | $/g, ""))
        .digest("hex")
        .slice(0, 16);
      report(rule, `category ${subject} ${reason}`, {
        rule,
        category,
        scenario: title,
        digest,
        detail,
      });
    };
    if (!lines.some((line) => line.closed))
      violation("eval-bank-scenario-request", "has no fenced user request");
    if (!criterion && !inventory)
      violation("eval-bank-scenario-criterion", "states no expected behaviour");
    const key = trimLine(body);
    const earlier = previous.get(key);
    if (earlier)
      violation("eval-bank-scenario-duplicate", "repeats " + earlier);
    else if (key) previous.set(key, subject);
    for (const name of names)
      if (!accepted.has(name))
        violation(
          "eval-bank-skill-name",
          `names '/${name}', which is not a skill`,
          `/${name}`,
        );
    if (needsInventory && !inventory)
      violation(
        "eval-bank-inventory-partial",
        "has no assertion, but the category declares an inventory",
      );
  }
}
