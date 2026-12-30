import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { repoRoot } from "../../check.ts";
import { writeFile } from "../../testing/files.ts";
import { applyBaseline } from "./baseline.ts";
import { parseFrontmatter } from "./frontmatter.ts";
import {
  METADATA_RULE,
  readDeclarations,
  type SkillDeclaration,
} from "./skill-meta.ts";
import { collectStandardFindings } from "./standards.ts";
import {
  ARGUMENT_HINT_RULE,
  DESCRIPTION_LENGTH_RULE,
  NAME_FORMAT_RULE,
  REFERENCES_INDEX_RULE,
  ROUTING_SECTION_RULE,
  structureFindings,
  SUMMARY_BLOCK_RULE,
} from "./structure.ts";
import { boldLeads, proseLines, skillDocs, type SkillDoc } from "./xref-md.ts";

const SKILL = "skills/a/SKILL.md";

const RULES = new Set([
  SUMMARY_BLOCK_RULE,
  REFERENCES_INDEX_RULE,
  ROUTING_SECTION_RULE,
  NAME_FORMAT_RULE,
  DESCRIPTION_LENGTH_RULE,
  ARGUMENT_HINT_RULE,
]);

const HEAD =
  "---\nname: a\n---\n# A\n\nIntro.\n\n## Don't use when\n\n- Never.\n\n## Steps\n\nDo it.\n";
const TAIL = "\n## References\n\n- [r](references/r.md)\n";
const PASSING = HEAD + TAIL;

function doc(rel: string, text: string): SkillDoc {
  return { rel, skill: rel.split("/")[1] ?? "", text, scanned: true };
}

function findings(text: string, rel = SKILL) {
  return structureFindings(new Map([[rel, doc(rel, text)]]), new Map());
}

function only(text: string, rule: string) {
  return findings(text).filter((f) => f.rule === rule);
}

test("the rule ids are the published names", () => {
  assert.equal(SUMMARY_BLOCK_RULE, "skill-summary-block");
  assert.equal(REFERENCES_INDEX_RULE, "skill-references-index");
  assert.equal(ROUTING_SECTION_RULE, "skill-routing-section");
  assert.equal(NAME_FORMAT_RULE, "skill-name-format");
  assert.equal(DESCRIPTION_LENGTH_RULE, "skill-description-length");
  assert.equal(ARGUMENT_HINT_RULE, "skill-argument-hint");
});

test("the passing shape gives no finding", () => {
  assert.deepEqual(findings(PASSING), []);
});

test("a Capability summary heading gives one summary-block finding keyed by its text", () => {
  const got = findings(HEAD + "\n## Capability summary\n\nText.\n" + TAIL);
  assert.equal(got.length, 1);
  assert.equal(got[0]?.rule, SUMMARY_BLOCK_RULE);
  assert.equal(got[0]?.path, SKILL);
  assert.equal(got[0]?.key, "Capability summary");
});

test("the summary heading is found at any level and in any case", () => {
  const got = only(
    HEAD + "\n### capability summary\n\nText.\n" + TAIL,
    SUMMARY_BLOCK_RULE,
  );
  assert.equal(got.length, 1);
  assert.equal(got[0]?.key, "capability summary");
});

test("a repeated summary heading carries its occurrence number, so a baselined first copy hides no later one", () => {
  const got = only(
    HEAD +
      "\n## Capability summary\n\nA.\n\n## Capability summary\n\nB.\n\n### capability summary\n" +
      TAIL,
    SUMMARY_BLOCK_RULE,
  );
  assert.deepEqual(
    got.map((f) => f.key),
    ["Capability summary", "Capability summary (2)", "capability summary"],
  );
  const accepted = [
    { rule: SUMMARY_BLOCK_RULE, path: SKILL, key: "Capability summary" },
  ];
  assert.deepEqual(
    applyBaseline(got, new Map([["a.json", accepted]])).map((f) => f.message),
    [got[1]?.message, got[2]?.message],
  );
});

test("a summary heading inside a code fence is not reported", () => {
  const text = HEAD + "\n```\n## Capability summary\n```\n" + TAIL;
  assert.deepEqual(findings(text), []);
});

test("a body with no References heading gives one references-index finding", () => {
  const got = findings(HEAD);
  assert.equal(got.length, 1);
  assert.equal(got[0]?.rule, REFERENCES_INDEX_RULE);
  assert.equal(got[0]?.path, SKILL);
  assert.equal(got[0]?.key, "references");
});

test("two References headings give one finding", () => {
  const got = only(HEAD + TAIL + TAIL, REFERENCES_INDEX_RULE);
  assert.equal(got.length, 1);
  assert.equal(got[0]?.key, "references");
});

test("a level-two heading after References gives one finding", () => {
  const got = only(PASSING + "\n## After\n\nMore.\n", REFERENCES_INDEX_RULE);
  assert.equal(got.length, 1);
  assert.equal(got[0]?.key, "references");
});

test("a deeper heading after References still passes", () => {
  assert.deepEqual(findings(PASSING + "\n### Sub\n\nMore.\n"), []);
});

test("a References heading inside a code fence does not count as the index", () => {
  const fenced = only(
    HEAD + "\n```\n## References\n```\n",
    REFERENCES_INDEX_RULE,
  );
  assert.equal(fenced.length, 1);
  assert.deepEqual(
    only(PASSING + "\n```\n## References\n```\n", REFERENCES_INDEX_RULE),
    [],
  );
});

test("a body with no Don't use when heading gives one routing-section finding", () => {
  const body = PASSING.replace("## Don't use when\n", "");
  const got = findings(body);
  assert.equal(got.length, 1);
  assert.equal(got[0]?.rule, ROUTING_SECTION_RULE);
  assert.equal(got[0]?.path, SKILL);
  assert.equal(got[0]?.key, "routing");
});

test("a Don't use when heading inside a code fence does not satisfy the routing rule", () => {
  const body = PASSING.replace(
    "## Don't use when\n",
    "```\n## Don't use when\n```\n",
  );
  assert.equal(only(body, ROUTING_SECTION_RULE).length, 1);
});

test("ordinary references do not have to follow the SKILL.md structure", () => {
  assert.deepEqual(findings("# R\n", "skills/a/references/r.md"), []);
});

test("the Decompose plan template records the dispatch surface and each task's target", () => {
  const root = repoRoot(path.dirname(fileURLToPath(import.meta.url)));
  const template = readFileSync(
    path.join(root, "skills/decompose/references/plan-template.md"),
    "utf8",
  );
  const [header, ...sections] = proseLines(template)
    .map((line) => line.text)
    .join("\n")
    .split(/^## /m);
  assert.ok(
    boldLeads(header ?? "").includes("Dispatch surface:"),
    "missing Dispatch surface",
  );

  const index = sections.find((s) => s.startsWith("Task index\n"));
  const columns = index
    ?.match(/^\|.*\|$/m)?.[0]
    .split("|")
    .map((cell) => cell.trim());
  for (const column of ["Target model", "Effort"]) {
    assert.ok(columns?.includes(column), `Task index lacks ${column}`);
  }

  const tasks = sections
    .find((s) => s.startsWith("Tasks\n"))
    ?.split(/^### Task \d+:/m)
    .slice(1);
  assert.ok(tasks?.length, "expected at least one task in the template");
  for (const [i, task] of tasks.entries()) {
    const fields = boldLeads(task.split("**Files:**")[0] ?? "");
    for (const field of ["Target model", "Effort", "Fallbacks"]) {
      assert.ok(fields.includes(`${field}:`), `Task ${i + 1} lacks ${field}`);
    }
  }
});

const GUIDE = "skills/forge/references/forging/forging-skills.md";
const guide = readFileSync(
  path.join(repoRoot(path.dirname(fileURLToPath(import.meta.url))), GUIDE),
  "utf8",
).replaceAll("\r\n", "\n");

// Exercise the standards family with a disposable copy of the actual guide.
function guideFindings(text: string) {
  const root = mkdtempSync(path.join(tmpdir(), "agentics-forge-"));
  try {
    writeFile(root, GUIDE, text);
    return collectStandardFindings(root).filter(
      (f) =>
        f.path === GUIDE &&
        (f.rule === ROUTING_SECTION_RULE || f.rule === METADATA_RULE),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const routes = /^\| Input signal .*\n(?:\|.*\n)+/m;
const list = [
  "1. Input: P1 outage. Owner: local-responder. Kind: safety stop. Why: Users are affected.",
  "2. Inspect the diff → `team-check` → cannot →",
  "   Only a local review is needed.",
  "",
].join("\n");

test("Forge accepts leading Order and equivalent ordered lists with local owners", () => {
  const ordered = guide.replace(routes, (table) =>
    table
      .trimEnd()
      .split("\n")
      .map(
        (row, i) => `| ${i === 0 ? "Order" : i === 1 ? "---" : i - 1} ${row}\n`,
      )
      .join(""),
  );
  assert.notEqual(ordered, guide);
  for (const copy of [guide, ordered, guide.replace(routes, list)]) {
    assert.deepEqual(guideFindings(copy), []);
  }
});

test("Forge ignores a later section's unrelated table after valid routes", () => {
  const copy = guide.replace(
    routes,
    "$&\n## Steps\n\n| Step | Result |\n| --- | --- |\n| Check | Ready |\n",
  );
  assert.notEqual(copy, guide);
  assert.deepEqual(guideFindings(copy), []);
});

test("Forge ignores historical examples and custom names outside the declarations", () => {
  const historical = guide
    .replace(/^/gm, "> ")
    .replace("| Kind ", "| Old ")
    .replaceAll("antigravity", "retired");
  assert.deepEqual(
    guideFindings(
      historical + "\n" + guide + "\nUse the custom label `preview`.",
    ),
    [],
  );
});

test("Forge reads the list kind from its field even when the input or reason mentions another kind", () => {
  const examples = [
    "Input: Users cannot sign in. Owner: ops. Kind: safety stop. Why: Active outage.",
    "Order: 2. Input signal: Check a PR. Use this instead: review. Kind: cannot. Reason: Better elsewhere is optional.",
    "Users cannot sign in → ops → safety stop → Active outage.",
    "Users cannot sign in → ops (safety stop) because customers are affected.",
    "Review the diff → `/review` (cannot) — The request needs a local assessment.",
    "Route the outage to ops (safety stop) because customers are affected.",
    "2 → Review a change → team-review → cannot → The review is local.",
    "Review a change | team-review | cannot | The input mentions a safety stop.",
  ];
  for (const item of examples) {
    assert.deepEqual(
      guideFindings(guide.replace(routes, `1. ${item}\n`)),
      [],
      item,
    );
  }
});

for (const item of [
  "Input: Review. Owner: review. Kind: . Why: This skill cannot review diffs.",
  "Input signal: Review. Use this instead: . Kind: cannot. Why: Review is local.",
  "Review → review → → This skill cannot review diffs.",
  "Review | review | unknown | This skill cannot review diffs.",
  "Review → review → cannot →",
  "→ review → cannot → Review is local.",
]) {
  test(`Forge rejects missing or invalid list fields in ${item}`, () => {
    const got = guideFindings(guide.replace(routes, `1. ${item}\n`));
    assert.equal(got.length, 1);
    assert.equal(got[0]?.rule, ROUTING_SECTION_RULE);
    assert.match(got[0]?.message ?? "", /incomplete ordered list item/);
  });
}

for (const [name, copy, reason] of [
  [
    "routes only in a later section",
    guide.replace(routes, "## Examples\n\n$&"),
    "no routing table or ordered list",
  ],
  [
    "an incomplete list before a later section's routing table",
    guide.replace(
      routes,
      "1. Review → review → cannot →\n\n  # Examples\n\n$&",
    ),
    "incomplete ordered list item",
  ],
  [
    "missing Kind column",
    guide.replace(/\| Kind +\|/, "|"),
    "missing or misplaced columns",
  ],
  [
    "misplaced Kind column",
    guide.replace(/\| Kind +\| Why +\|/, "| Why | Kind |"),
    "missing or misplaced columns",
  ],
  [
    "missing kind in a row",
    guide.replace("| safety stop ", "| "),
    "incomplete row",
  ],
  [
    "unknown kind in a row",
    guide.replace("| safety stop ", "| sometimes "),
    'unknown kind "sometimes"',
  ],
  [
    "missing owner in a list item",
    guide.replace(routes, list.replace("`team-check` → ", "")),
    "incomplete ordered list item",
  ],
  [
    "missing kind in a list item",
    guide.replace(routes, list.replace("cannot →", "")),
    "incomplete ordered list item",
  ],
] as const) {
  test(`Forge rejects a routing example with ${name}`, () => {
    assert.notEqual(copy, guide);
    const got = guideFindings(copy);
    assert.equal(got.length, 1);
    assert.equal(got[0]?.rule, ROUTING_SECTION_RULE);
    assert.ok(got[0]?.message.includes(reason));
    assert.match(
      got[0]?.message ?? "",
      /routing example.*Input signal.*Use this instead.*Kind.*Why/,
    );
  });
}

for (const [source, before, after, reason] of [
  ["example", ", antigravity]", "]", "missing antigravity"],
  ["example", "antigravity]", "antigravity, preview]", "unknown preview"],
  ["example", "antigravity]", "antigravity, codex]", "repeated codex"],
  ["table", ", `antigravity`", "", "missing antigravity"],
  ["table", "`antigravity`", "`antigravity`, `preview`", "unknown preview"],
  ["table", "`antigravity`", "`antigravity`, local-only", "unknown local-only"],
] as const) {
  test(`Forge metadata.surfaces ${source} rejects ${reason}`, () => {
    const copy = guide.replace(before, after);
    assert.notEqual(copy, guide);
    const got = guideFindings(copy);
    assert.equal(got.length, 1);
    assert.equal(got[0]?.rule, METADATA_RULE);
    assert.ok(got[0]?.message.includes(`metadata.surfaces ${source}`));
    assert.ok(got[0]?.message.includes(reason));
  });
}

interface Declared {
  modes?: string[];
  aliases?: Record<string, string>;
  flags?: string[];
}

/** A declaration for the skill directory `dir`, as the metadata reader would return it for the frontmatter `yaml`. */
function declaration(
  dir: string,
  yaml: string | undefined,
  words: Declared = {},
): SkillDeclaration {
  return {
    skill: dir,
    rel: `skills/${dir}/SKILL.md`,
    frontmatter: yaml === undefined ? undefined : parseFrontmatter(yaml),
    surfaces: [],
    modes: words.modes === undefined ? undefined : new Set(words.modes),
    aliases: new Map(Object.entries(words.aliases ?? {})),
    flags: new Set(words.flags ?? []),
  };
}

/** The findings of one rule for a single declared skill whose body passes, so only the frontmatter rules can report. */
function declared(
  rule: string,
  dir: string,
  yaml: string | undefined,
  words: Declared = {},
) {
  const rel = `skills/${dir}/SKILL.md`;
  return structureFindings(
    new Map([[rel, doc(rel, PASSING)]]),
    new Map([[dir, declaration(dir, yaml, words)]]),
  ).filter((f) => f.rule === rule);
}

const DESCRIPTION = "description: A test skill.\n";

function nameFindings(dir: string, nameLine: string) {
  return declared(NAME_FORMAT_RULE, dir, nameLine + DESCRIPTION);
}

test("a lowercase kebab-case name equal to the directory name gives no name finding", () => {
  assert.deepEqual(nameFindings("my-skill2", "name: my-skill2\n"), []);
});

test("an uppercase letter, an underscore or a leading hyphen each give one name finding keyed name", () => {
  for (const name of ["My-skill", "my_skill", "-my-skill"]) {
    const got = nameFindings(name, `name: "${name}"\n`);
    assert.equal(got.length, 1, name);
    assert.equal(got[0]?.key, "name");
    assert.equal(got[0]?.path, `skills/${name}/SKILL.md`);
    assert.ok(got[0]?.message.includes(name), name);
  }
});

test("a name of 64 characters passes and 65 characters gives one name finding", () => {
  const ok = "a".repeat(64);
  assert.deepEqual(nameFindings(ok, `name: ${ok}\n`), []);
  const long = "a".repeat(65);
  const got = nameFindings(long, `name: ${long}\n`);
  assert.equal(got.length, 1);
  assert.equal(got[0]?.key, "name");
  assert.match(got[0]?.message ?? "", /\b65\b/);
  assert.match(got[0]?.message ?? "", /\b64\b/);
});

test("a valid name that differs from the directory name gives one name finding", () => {
  const got = nameFindings("dir", "name: other\n");
  assert.equal(got.length, 1);
  assert.equal(got[0]?.key, "name");
  assert.match(got[0]?.message ?? "", /"other"/);
  assert.match(got[0]?.message ?? "", /"dir"/);
});

test("a name that is a number or a list gives one name finding", () => {
  assert.equal(nameFindings("a", "name: 42\n").length, 1);
  assert.equal(nameFindings("a", "name: [a]\n").length, 1);
});

test("a description of 1024 characters passes and 1025 gives one description finding", () => {
  const at = (n: number) =>
    declared(
      DESCRIPTION_LENGTH_RULE,
      "a",
      `name: a\ndescription: ${"d".repeat(n)}\n`,
    );
  assert.deepEqual(at(1024), []);
  const got = at(1025);
  assert.equal(got.length, 1);
  assert.equal(got[0]?.key, "description");
  assert.equal(got[0]?.path, SKILL);
  assert.match(got[0]?.message ?? "", /\b1025\b/);
  assert.match(got[0]?.message ?? "", /\b1024\b/);
});

test("a description that is a list gives one description finding", () => {
  const got = declared(
    DESCRIPTION_LENGTH_RULE,
    "a",
    "name: a\ndescription: [one, two]\n",
  );
  assert.equal(got.length, 1);
  assert.equal(got[0]?.key, "description");
});

function hintFindings(hint: string | undefined, words: Declared) {
  const line =
    hint === undefined ? "" : `argument-hint: ${JSON.stringify(hint)}\n`;
  return declared(
    ARGUMENT_HINT_RULE,
    "a",
    "name: a\n" + DESCRIPTION + line,
    words,
  );
}

test("every declared mode, alias and flag that is a token of the hint gives no hint finding", () => {
  const words = {
    modes: ["branch", "release"],
    aliases: { pr: "branch" },
    flags: ["--no-docs", "--no-review"],
  };
  assert.deepEqual(
    hintFindings(
      "branch [name] | release; pr/x→branch [--no-docs|--no-review]",
      words,
    ),
    [],
  );
});

test("a flag in brackets is a token of the hint", () => {
  assert.deepEqual(
    hintFindings("[topic] [--composed]", { flags: ["--composed"] }),
    [],
  );
});

test("a declared word that is only part of a hyphenated hint token gives one hint finding keyed by the word", () => {
  const got = hintFindings("[audit | feedback-loops author]", {
    modes: ["audit", "loops"],
    aliases: { feedback: "audit" },
  });
  assert.deepEqual(got.map((f) => f.key).sort(), ["feedback", "loops"]);
  assert.equal(got[0]?.path, SKILL);
  assert.ok(got.every((f) => f.message.includes("feedback-loops author")));
});

test("a flag without its dashes in the hint is not a match", () => {
  const got = hintFindings("[composed]", { flags: ["--composed"] });
  assert.deepEqual(
    got.map((f) => f.key),
    ["--composed"],
  );
});

test("declared words and no argument-hint give one hint finding per word", () => {
  const got = hintFindings(undefined, {
    modes: ["comments"],
    flags: ["--all"],
  });
  assert.deepEqual(got.map((f) => f.key).sort(), ["--all", "comments"]);
});

test("no declared word gives no hint finding, with or without a hint", () => {
  assert.deepEqual(hintFindings(undefined, {}), []);
  assert.deepEqual(hintFindings("[anything]", {}), []);
  assert.deepEqual(hintFindings(undefined, { modes: [] }), []);
});

test("unreadable frontmatter gives no frontmatter structure finding", () => {
  const got = structureFindings(
    new Map([[SKILL, doc(SKILL, PASSING)]]),
    new Map([
      ["a", declaration("a", undefined, { modes: ["x"], flags: ["--y"] })],
    ]),
  );
  assert.deepEqual(got, []);
});

test("an absent name or description key gives no finding for that rule", () => {
  assert.deepEqual(declared(NAME_FORMAT_RULE, "a", DESCRIPTION), []);
  assert.deepEqual(declared(DESCRIPTION_LENGTH_RULE, "a", "name: a\n"), []);
});

const FRONTMATTER_RULES = new Set([
  NAME_FORMAT_RULE,
  DESCRIPTION_LENGTH_RULE,
  ARGUMENT_HINT_RULE,
]);

/**
 * Writes one `skills/<dir>/SKILL.md` per entry to a temporary repo and returns the frontmatter findings read back
 * through `skillDocs` and `readDeclarations`.
 */
function onDisk(skills: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), "agentics-structure-"));
  try {
    for (const [dir, text] of Object.entries(skills))
      writeFile(root, `skills/${dir}/SKILL.md`, text);
    return structureFindings(
      skillDocs(root),
      readDeclarations(root).declarations,
    ).filter((f) => FRONTMATTER_RULES.has(f.rule));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("skills read from disk give the frontmatter findings and unreadable frontmatter gives none", () => {
  const meta =
    "metadata:\n  surfaces: [claude-code]\n  modes: [audit]\n  mode-aliases:\n    feedback: audit\n  flags: [--composed]\n";
  const got = onDisk({
    good: `---\nname: good\ndescription: ok\nargument-hint: "[audit | feedback] [--composed]"\n${meta}---\n# Good\n`,
    bad: `---\nname: Bad\ndescription: ${"d".repeat(1025)}\nargument-hint: "[feedback-loops]"\n${meta}---\n# Bad\n`,
    missing: "# Missing\n",
    unclosed: `---\nname: Unclosed\n${meta}# Unclosed\n`,
    scalar: "---\njust text\n---\n# Scalar\n",
  });
  assert.deepEqual(got.map((f) => `${f.rule} ${f.path} ${f.key}`).sort(), [
    `${ARGUMENT_HINT_RULE} skills/bad/SKILL.md --composed`,
    `${ARGUMENT_HINT_RULE} skills/bad/SKILL.md audit`,
    `${ARGUMENT_HINT_RULE} skills/bad/SKILL.md feedback`,
    `${DESCRIPTION_LENGTH_RULE} skills/bad/SKILL.md description`,
    `${NAME_FORMAT_RULE} skills/bad/SKILL.md name`,
  ]);
});

test("every finding in the real checkout names one of the rules and a SKILL.md", () => {
  const root = repoRoot(path.dirname(fileURLToPath(import.meta.url)));
  const { declarations } = readDeclarations(root);
  for (const finding of structureFindings(skillDocs(root), declarations)) {
    assert.ok(RULES.has(finding.rule));
    assert.match(finding.path, /^skills\/[^/]+\/SKILL\.md$/);
  }
});

test("an escape character in a name or an argument-hint is printed as an escape", () => {
  const name = nameFindings("a", 'name: "a\\eb"\n');
  assert.equal(name.length, 1);
  assert.ok(
    name[0]?.message.startsWith(
      'name "a\\u001bb" is not lowercase kebab-case, differs from the directory name "a"',
    ),
  );
  const hint = hintFindings("x\u001b[31m audit-all", { modes: ["audit"] });
  assert.equal(hint.length, 1);
  assert.ok(
    hint[0]?.message.includes(
      'argument-hint "x\\u001b[31m audit-all" does not name it',
    ),
  );
});

test("structureFindings enforces SKILL_FILE anchors, ATX heading shapes, and exact body/frontmatter messages", () => {
  // Non-SKILL.md paths matching only a substring of `skills/<name>/SKILL.md` are ignored.
  assert.deepEqual(findings("# Bad", "extra/skills/a/SKILL.md"), []);
  assert.deepEqual(findings("# Bad", "skills/a/SKILL.md.bak"), []);

  // ATX heading with multiple spaces after ## and closing ### with spaces is recognized;
  // missing space before closing # or non-space prefix is not recognized.
  assert.deepEqual(
    findings(
      "---\nname: a\n---\n# A\n\n##   Don't use when   ###  \n\n##   References   ## \n",
    ),
    [],
  );
  assert.equal(
    only(
      "---\nname: a\n---\n# A\n\n## Don't use when#\n\n## References\n",
      ROUTING_SECTION_RULE,
    ).length,
    1,
  );
  assert.equal(
    only(
      "---\nname: a\n---\n# A\n\nx ## Don't use when\n\n## References\n",
      ROUTING_SECTION_RULE,
    ).length,
    1,
  );

  // Exact diagnostic messages for summary, references (both missing last heading and named last heading),
  // routing, non-string description, and missing argument-hint.
  const sumGot = only(
    HEAD + "\n## Capability summary\n" + TAIL,
    SUMMARY_BLOCK_RULE,
  );
  assert.equal(
    sumGot[0]?.message,
    'heading "Capability summary" at level 2; expected no Capability summary heading at any level',
  );

  const noH2 = only("---\nname: a\n---\n# Only H1\n", REFERENCES_INDEX_RULE);
  assert.equal(
    noH2[0]?.message,
    'found 0 "## References" heading(s) and the last level-two heading is missing; expected exactly one "## References" as the last level-two heading',
  );
  const wrongLast = only(HEAD, REFERENCES_INDEX_RULE);
  assert.equal(
    wrongLast[0]?.message,
    'found 0 "## References" heading(s) and the last level-two heading is "## Steps"; expected exactly one "## References" as the last level-two heading',
  );
  const noRoute = only(
    PASSING.replace("## Don't use when\n", ""),
    ROUTING_SECTION_RULE,
  );
  assert.equal(
    noRoute[0]?.message,
    'found no "## Don\'t use when" heading; expected one that names the requests this skill does not handle',
  );

  const nonStringDesc = declared(
    DESCRIPTION_LENGTH_RULE,
    "a",
    "name: a\ndescription: [one]\n",
  );
  assert.equal(
    nonStringDesc[0]?.message,
    "description is not a string; expected a string of at most 1024 characters",
  );

  const missingHint = hintFindings(undefined, { modes: ["comments"] });
  assert.equal(
    missingHint[0]?.message,
    "comments is declared but the skill has no string argument-hint; expected an argument-hint that names comments as a whole word",
  );
});

test("Forge guide parser handles list/table edge formats, CRLF, tilde fences, non-string surfaces, and heading boundaries", () => {
  const validItems = [
    "12.   Input   :   foo   bar.   Owner   :   ops.   Kind   :   cannot.   Why   :   needs X.",
    "1. Order : 1. Input signal:   check. Owner: ops. Kind: better elsewhere. Reason: split.",
    "1. A → B (cannot)   because   it needs X",
    "1. A → B (cannot).   It needs X",
    "1. A   -   B   -   cannot   -   Reason",
    "1. A   to   B | cannot | Reason",
    "1. A to B | C | cannot | Reason",
    "1. 12 → A → B → cannot → Reason",
    "1. 1 → A → B → cannot → Reason",
    "1. 1 → A → cannot → Reason",
  ];
  for (const item of validItems) {
    assert.deepEqual(
      guideFindings(guide.replace(routes, `${item}\n`)),
      [],
      item,
    );
  }

  const invalidItems = [
    "1. Input: foo. Owner: ops. Kind: x cannot. Why: r.",
    "1. Input: foo. Owner: ops. Kind: cannot x. Why: r.",
    "1. foo Order: 1. Input: a. Owner: b. Kind: cannot. Why: c.",
    "1. Order: 1. Input: a. Owner: b. Kind: cannot. Why: c. Reason: d.",
    "1. Input: !@#. Owner: b. Kind: cannot. Why: c.",
    "1. Input: a. Owner: b. Kind: cannot. Why: !@#",
    "1. Order: 1. Owner: b. Input: a. Kind: cannot. Why: c.",
    "1. x1 → A → B → cannot → Reason",
    "1. 1x → A → B → cannot → Reason",
  ];
  for (const item of invalidItems) {
    const got = guideFindings(guide.replace(routes, `${item}\n`));
    assert.equal(got.length, 1, item);
    assert.equal(got[0]?.rule, ROUTING_SECTION_RULE, item);
    assert.equal(got[0]?.key, "routing example", item);
  }

  // Table with header+separator only has no redirects; 1-row table passes; short row fails.
  const headerOnly =
    "| Input signal | Use this instead | Kind | Why |\n| --- | --- | --- | --- |\n";
  assert.match(
    guideFindings(guide.replace(routes, headerOnly))[0]?.message ?? "",
    /has no redirects/,
  );
  assert.deepEqual(
    guideFindings(
      guide.replace(routes, headerOnly + "| A | B | cannot | C |\n"),
    ),
    [],
  );
  assert.match(
    guideFindings(guide.replace(routes, headerOnly + "| A | B | cannot |\n"))[0]
      ?.message ?? "",
    /has an incomplete row/,
  );

  // Bare `##` terminates the routing example section; non-start `foo ## Bar` does not.
  assert.deepEqual(
    guideFindings(guide.replace(routes, "$&\n##\n| Bad | Table |\n")),
    [],
  );
  assert.deepEqual(
    guideFindings(guide.replace(routes, "1. A → B → cannot → foo ## Bar\n")),
    [],
  );

  // Synthetic guide tests: CRLF, indented blockquotes, non-blockquote `>`, tilde yml/md fences,
  // multi-digit routing section heading, and unnumbered routing heading.
  const syntheticGuide = [
    "# Guide",
    "   > ### Required frontmatter",
    "   > bad quote",
    "Note: a > b stays.",
    "### Required frontmatter",
    "~~~yml",
    "---",
    "metadata:",
    "  surfaces: [claude-code, codex, copilot-cli, vscode, antigravity]",
    "---",
    "~~~",
    "|  `metadata.surfaces`  | desc | One or more of   `claude-code`,   `codex`,   `copilot-cli`,   `vscode`,   `antigravity`,   each once. |",
    "### 12. `## Don't use when`",
    "~~~md",
    "## Don't use when",
    "| Input signal | Use this instead | Kind | Why |",
    "| --- | --- | --- | --- |",
    "| A | B | cannot | C |",
    "~~~",
  ].join("\r\n");
  assert.deepEqual(guideFindings(syntheticGuide), []);
  assert.deepEqual(
    guideFindings(syntheticGuide.replace("### 12. ", "### ")),
    [],
  );

  // Unclosed YAML frontmatter, non-string surface value, and missing fences produce exact keyed findings.
  const brokenGuide = [
    "### Required frontmatter",
    "~~~yml",
    "---",
    "metadata:",
    "  surfaces: [claude-code, 123]",
    "~~~",
    "### `## Don't use when`",
    "No fence here.",
  ].join("\n");
  const broken = guideFindings(brokenGuide);
  assert.deepEqual(
    broken.map((f) => f.key),
    ["metadata.surfaces example", "metadata.surfaces table", "routing example"],
  );

  const numericSurface = syntheticGuide.replace("antigravity]", "123]");
  const numGot = guideFindings(numericSurface);
  assert.equal(numGot.length, 1);
  assert.equal(numGot[0]?.key, "metadata.surfaces example");
  assert.match(numGot[0]?.message ?? "", /unknown 123/);

  // Non-anchored or trailing text on `## Don't use when` inside routing fence is rejected.
  assert.equal(
    guideFindings(
      syntheticGuide.replace("## Don't use when", "prefix ## Don't use when"),
    ).length,
    1,
  );
  assert.equal(
    guideFindings(
      syntheticGuide.replace("## Don't use when", "## Don't use when extra"),
    ).length,
    1,
  );
});
