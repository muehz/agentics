import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  crossSkillNote,
  renderConfigurationPrompt,
  renderPacketPrompt,
  renderPrompt,
  rewritePromptSubScenarios,
  type Category,
} from "./prompt.ts";
import { parsePromptRoles } from "../reader/coverage.ts";
import { promptIdentity } from "../results/schema.ts";
import { subScenarioIds } from "../runs/coverage.ts";
import { RUBRIC_FILE } from "./target.ts";
import { withPagingText } from "./testing/recorded-prompt.ts";

const category: Category = {
  key: "happy",
  desc: "a request the skill should handle cleanly, no ambiguity",
};
const target = "skills/docs/SKILL.md";
const bank = "evals/skills/docs.md";
const roster = "- docs: write docs\n- git: manage history";

test("renderPrompt uses the shared rubric and omits an empty sub-scenario block", () => {
  const prompt = renderPrompt("docs", target, bank, category, roster, []);
  assert.equal(
    prompt,
    renderPacketPrompt("docs", target, bank, RUBRIC_FILE, category, roster, []),
  );
  assert.ok(!prompt.includes("Sub-scenarios under this heading:"));
  assert.equal(prompt.split("Return exactly one JSON object").length, 2);
  assert.ok(
    prompt.startsWith(
      "You are a READ-ONLY evaluator for the Agentics `docs` skill.",
    ),
  );
  assert.ok(prompt.endsWith("new runs leave tokens absent.\n\n"));
});

test("renderPacketPrompt preserves sub-scenario order, duplicates and the complete assertion contract", () => {
  const prompt = renderPacketPrompt(
    "docs",
    target,
    bank,
    "rubric.md",
    category,
    roster,
    ["First", "Second", "First"],
  );
  assert.ok(
    prompt.includes(`
Sub-scenarios under this heading:
- s0: lead scenario (text before the first ###)
- s1: First
- s2: Second
- s3: First
Exercise every listed sub-scenario, not only the lead. Cover each in the rubric scores and narrative evidence.
If the named heading declares an Assertions: inventory, return exactly that inventory: preserve its assertion ids
verbatim, without adding prefixes or extra assertions. This takes precedence over the sub-scenario id convention.
Only when the heading has no Assertions: inventory, grade at least one assertion per listed sub-scenario and start
each assertion id with its sub-scenario id and a hyphen (for example s2-label-literal). Scores cover the whole heading.

Sibling skills`),
  );
});

test("negative: without_skill replaces all three guidance contracts and retains exact runner and configuration lines", () => {
  const prompt = renderConfigurationPrompt(
    "docs",
    target,
    bank,
    "rubric.md",
    "runner.md",
    "without_skill",
    category,
    roster,
    [],
  );
  assert.ok(
    prompt.includes(
      "Target guidance: absent. Solve the scenario without the target skill; do not search for or load it.\n",
    ),
  );
  assert.ok(!prompt.includes("Target: skills/"));
  assert.ok(
    prompt.includes(
      "The packet holds the pinned scenario bank and grading harness. Read the bank and rubric. Run\n",
    ),
  );
  assert.ok(
    prompt.includes("Exercise the\nunaided operator against the scenario"),
  );
  assert.ok(!prompt.includes("Exercise the\nskill against the scenario"));
  assert.ok(
    prompt.endsWith(
      "\nGrading runner: runner.md (grading harness only).\nConfiguration: without_skill. Report this exact configuration.\n",
    ),
  );
  for (const configuration of ["with_skill", "old_skill", "unknown"]) {
    assert.equal(
      renderConfigurationPrompt(
        "docs",
        target,
        bank,
        "rubric.md",
        "runner.md",
        configuration,
        category,
        roster,
        [],
      ),
      renderPacketPrompt(
        "docs",
        target,
        bank,
        "rubric.md",
        category,
        roster,
        [],
      ) +
        `\nGrading runner: runner.md (grading harness only).\nConfiguration: ${configuration}. Report this exact configuration.\n`,
    );
  }
});

const pagingBlock =
  "\n\nKeep the output of each command under 30,000 bytes. Some providers silently cut the middle out of a longer output. Read\n" +
  "any file over 30,000 bytes in line ranges, one range per command, and never print several files in one command. A file\n" +
  "you have read only in part has not been read in full.\n\n";

for (const [configuration, next] of [
  ["with_skill", "The packet holds the target, the files it\n"],
  ["old_skill", "The packet holds the target, the files it\n"],
  ["without_skill", "The packet holds the pinned scenario bank"],
] as const) {
  test(`${configuration} prompt carries the paging paragraph between the path example and the packet contents`, () => {
    const prompt = renderConfigurationPrompt(
      "docs",
      target,
      bank,
      "rubric.md",
      "runner.md",
      configuration,
      category,
      roster,
      [],
    );
    const anchored =
      "is skills/triage/references/pr-mode.md." + pagingBlock + next;
    assert.ok(prompt.includes(anchored));
    assert.equal(prompt.split(pagingBlock).length, 2);
  });
}

test("negative: every interpolated field preserves dollar tokens and placeholder spellings literally", () => {
  const literal = `a$&b$\`c$'d%[2]s\${target}`;
  const prompt = renderConfigurationPrompt(
    literal,
    literal,
    literal,
    literal,
    literal,
    literal,
    { key: literal, desc: literal },
    literal,
    [literal],
  );
  for (const expected of [
    `Agentics \`${literal}\` skill`,
    `Target: ${literal} - read it in full first`,
    `Pinned scenario bank: ${literal}\n`,
    `Scenario heading: ${literal}\n`,
    `Rubric: ${literal}\n`,
    `- s1: ${literal}\n`,
    `roster):\n${literal}\n`,
    `asset must be exactly "${literal}"`,
    `Grading runner: ${literal} (grading harness only).\n`,
    `Configuration: ${literal}. Report this exact configuration.\n`,
  ])
    assert.ok(prompt.includes(expected), expected);
  const control = renderConfigurationPrompt(
    literal,
    literal,
    bank,
    literal,
    literal,
    "without_skill",
    category,
    literal,
    [],
  );
  assert.ok(control.includes("Target guidance: absent."));
  assert.ok(!control.includes(`Target: ${literal}`));
});

test("crossSkillNote lists only orphan guidance, preserves duplicates and sorts UTF-8 bytes", () => {
  const note = crossSkillNote([
    "skills/git/references/😀.md",
    "skills/docs/SKILL.md",
    "skills/docs/references/y.md",
    "skills/git/references/\ue000.md",
    "skills/git/references/x.md",
    "skills/git/references/x.md",
    "evals/skills/git.md",
    "skills/git",
  ]);
  assert.equal(
    note,
    "\nThese files come from a skill whose SKILL.md is not in the packet. The packet holds only these files, not\nthe rest of that skill. A missing SKILL.md beside them is expected, not a defect:\n- `skills/git/references/x.md`\n- `skills/git/references/x.md`\n- `skills/git/references/\ue000.md`\n- `skills/git/references/😀.md`\n",
  );
  assert.equal(
    crossSkillNote(["skills/docs/SKILL.md", "skills/docs/references/y.md"]),
    "",
  );
  assert.equal(crossSkillNote([]), "");
});

test("negative: orphan ownership uses literal slash components without cleaning or backslash conversion", () => {
  assert.equal(
    crossSkillNote([
      "skills/docs/SKILL.md",
      "skills/docs/../git/x.md",
      "./skills/git/x.md",
      "skills\\git\\x.md",
      "skills//x.md",
      "skills/git/",
      "skills/git/../docs/SKILL.md",
    ]),
    "\nThese files come from a skill whose SKILL.md is not in the packet. The packet holds only these files, not\nthe rest of that skill. A missing SKILL.md beside them is expected, not a defect:\n- `skills//x.md`\n- `skills/git/`\n- `skills/git/../docs/SKILL.md`\n",
  );
});

test("category uppercase uses Go simple mappings rather than JavaScript expansions", () => {
  const prompt = renderPrompt(
    "docs",
    target,
    bank,
    { key: "straße ﬃ ᾀ ı é 𐐨 \u{1c8a}", desc: "unicode" },
    roster,
    [],
  );
  assert.ok(
    prompt.includes("Scenario category: STRAßE ﬃ ᾈ I É 𐐀 \u{1c89} - unicode\n"),
  );
});

test("renderer matches complete prompt bytes, literal orphan cases and uppercase across every Unicode scalar", () => {
  const literal = `a$&b$\`c$'d%[2]s\${target}`;
  const common = {
    Mode: "packet",
    Skill: "docs",
    Target: target,
    Bank: bank,
    Rubric: "rubric.md",
    Runner: "runner.md",
    Configuration: "with_skill",
    Key: category.key,
    Desc: category.desc,
    Roster: roster,
    Subs: [] as string[],
  };
  const prompts = [
    common,
    { ...common, Mode: "legacy" },
    { ...common, Subs: ["First", "Second", "First", "(untitled)"] },
    ...["with_skill", "old_skill", "without_skill", "unknown"].map(
      (Configuration) => ({
        ...common,
        Mode: "configuration",
        Configuration,
      }),
    ),
    {
      ...common,
      Mode: "configuration",
      Skill: literal,
      Target: literal,
      Bank: literal,
      Rubric: literal,
      Runner: literal,
      Configuration: literal,
      Key: literal,
      Desc: literal,
      Roster: literal,
      Subs: [literal],
    },
    { ...common, Key: "straße ﬃ ᾀ ı é 𐐨 \u{1c8a}" },
    {
      ...common,
      Skill: "",
      Target: "",
      Bank: "",
      Rubric: "",
      Runner: "",
      Configuration: "without_skill",
      Key: "",
      Desc: "",
      Roster: "",
      Subs: [""],
    },
  ];
  const paths = [
    [],
    [
      "skills/git/references/x.md",
      "skills/docs/SKILL.md",
      "skills/docs/references/y.md",
    ],
    [
      "skills/git/x.md",
      "skills/git/x.md",
      "skills/git/😀.md",
      "skills/git/\ue000.md",
    ],
    [
      "skills/docs/SKILL.md",
      "skills/docs/../git/x.md",
      "skills//x.md",
      "skills/git/",
      "skills/git/../docs/SKILL.md",
      "skills\\git\\x.md",
      "./skills/git/x.md",
    ],
    ["skills/git/SKILL.md", "skills/git/x.md"],
  ];
  const expected = JSON.parse(
    readFileSync(
      new URL(
        "./fixtures/recorded-cases/rendered-prompts.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as {
    Version: string;
    Prompts: string[];
    Notes: string[];
    Upper: string;
  };
  assert.equal(expected.Version, "go1.27.4");
  assert.equal(expected.Prompts.length, prompts.length);
  for (const [i, c] of prompts.entries()) {
    const cat = { key: c.Key, desc: c.Desc };
    const text =
      c.Mode === "legacy"
        ? renderPrompt(c.Skill, c.Target, c.Bank, cat, c.Roster, c.Subs)
        : c.Mode === "configuration"
          ? renderConfigurationPrompt(
              c.Skill,
              c.Target,
              c.Bank,
              c.Rubric,
              c.Runner,
              c.Configuration,
              cat,
              c.Roster,
              c.Subs,
            )
          : renderPacketPrompt(
              c.Skill,
              c.Target,
              c.Bank,
              c.Rubric,
              cat,
              c.Roster,
              c.Subs,
            );
    assert.equal(
      text,
      withPagingText(expected.Prompts[i]!),
      `prompt case ${i}`,
    );
  }
  assert.deepEqual(paths.map(crossSkillNote), expected.Notes);
  const scalars: string[] = [];
  for (let n = 0; n <= 0x10ffff; n++)
    if (n < 0xd800 || n > 0xdfff) scalars.push(String.fromCodePoint(n));
  const key = scalars.join("");
  const text = renderPrompt(
    "docs",
    target,
    bank,
    { key, desc: "exhaustive uppercase" },
    "",
    [],
  );
  const prefix = "Scenario category: ";
  const start = text.indexOf(prefix) + prefix.length;
  const end = text.indexOf(" - exhaustive uppercase\nRubric: ", start);
  assert.equal(text.slice(start, end), expected.Upper);
});

test("rewritePromptSubScenarios preserves original 1-based s<k> indices and identity lines", () => {
  const fullPrompt = renderConfigurationPrompt(
    "docs",
    target,
    "_eval/bank.md",
    "_eval/rubric.md",
    "_eval/runner.md",
    "without_skill",
    category,
    roster,
    ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"],
    true,
  );
  const chunk1 = rewritePromptSubScenarios(
    fullPrompt,
    [
      { index: 1, title: "One" },
      { index: 2, title: "Two" },
      { index: 3, title: "Three" },
      { index: 4, title: "Four" },
    ],
    true,
    { chunkIndex: 1, chunkCount: 2 },
  );
  const chunk2 = rewritePromptSubScenarios(
    fullPrompt,
    [
      { index: 5, title: "Five" },
      { index: 6, title: "Six" },
      { index: 7, title: "Seven" },
      { index: 8, title: "Eight" },
    ],
    false,
    { chunkIndex: 2, chunkCount: 2 },
  );

  assert.deepEqual(subScenarioIds(chunk1), ["s0", "s1", "s2", "s3", "s4"]);
  assert.deepEqual(subScenarioIds(chunk2), ["s5", "s6", "s7", "s8"]);
  assert.ok(
    chunk1.includes("Exercise every listed sub-scenario, not only the lead."),
  );
  assert.ok(chunk2.includes("Exercise every listed sub-scenario. Cover each"));
  assert.ok(!chunk2.includes("not only the lead"));
  assert.ok(
    chunk2.includes("Chunk 2 of 2: focus only on the listed sub-scenarios"),
  );
  for (const rewritten of [chunk1, chunk2]) {
    assert.deepEqual(promptIdentity(rewritten), {
      asset: target,
      scenario: "happy",
      configuration: "without_skill",
      ok: true,
    });
    assert.equal(parsePromptRoles(rewritten).bank, "_eval/bank.md");
    assert.equal(parsePromptRoles(rewritten).rubric, "_eval/rubric.md");
    assert.equal(parsePromptRoles(rewritten).absent, true);
  }
});

test("rewritePromptSubScenarios appends sub-scenario list when prompt has none and preserves CRLF", () => {
  const minimal =
    'The asset must be exactly "skills/docs/SKILL.md".\r\nScenario heading: happy\r\n';
  const rewritten = rewritePromptSubScenarios(
    minimal,
    [
      { index: 5, title: "Fifth" },
      { index: 6, title: "Sixth" },
    ],
    false,
    { chunkIndex: 2, chunkCount: 2 },
  );
  assert.deepEqual(subScenarioIds(rewritten), ["s5", "s6"]);
  assert.ok(rewritten.includes("- s5: Fifth\r\n- s6: Sixth\r\n"));
});
