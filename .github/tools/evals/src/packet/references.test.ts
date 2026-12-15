import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  documentationTemplate,
  markdownLinkTargets,
  portablePacketPath,
  references,
  resolveReferences,
  scanGuidance,
  sharedSkillReferencePrefix,
  unfenced,
} from "./references.ts";

test("raw Markdown destinations are fresh, unfiltered and independent of extraction state", () => {
  const text =
    "[x](references/<NAME>.md) [x](https://x#fragment) [x](#top) [x](a\\b.md) [x](/abs.md) [x](non\u00a0breaking.md)";
  const expected = [
    "references/<NAME>.md",
    "https://x",
    "#top",
    "a\\b.md",
    "/abs.md",
    "non\u00a0breaking.md",
  ];
  const first = markdownLinkTargets(text);
  assert.deepEqual(first, expected);
  first.length = 0;
  references("skills/docs/SKILL.md", text);
  assert.deepEqual(markdownLinkTargets(text), expected);
  assert.equal(
    documentationTemplate("skills/docs", "references/{UPPER_UNDERSCORE}.md"),
    true,
  );
  assert.equal(
    documentationTemplate("skills/docs", "references/<Mixed>.md"),
    false,
  );
  assert.equal(documentationTemplate("skills/docs", "a/../<name>.md"), false);
});

const rel = "skills/docs/SKILL.md";
const cases = [
  {
    name: "resolves links, anchors and backticks in two passes with duplicates",
    text: "`references/early.md` [a](references/x.md#frag) [a](references/x.md) `skills/git/SKILL.md` [b](leaf.bin)",
    expected: [
      "skills/docs/references/x.md",
      "skills/docs/references/x.md",
      "skills/docs/leaf.bin",
      "skills/docs/references/early.md",
      "skills/git/SKILL.md",
    ],
  },
  {
    name: "negative: ASCII whitespace blocks extraction but NBSP does not",
    text: "[x](a b.md) [x](a\tb.md) [x](a\nb.md) [x](a\fb.md) [x](a\rb.md) [x](a\u00a0b.md) `references/a\u00a0b.md` `references/a b.md`",
    expected: ["skills/docs/a\u00a0b.md", "skills/docs/references/a\u00a0b.md"],
  },
  {
    name: "negative: external, absolute, fragment and backslash links are excluded",
    text: "[x](http://x) [x](https://x) [x](/abs.md) [x](#top) [x](..\\x.md) `references/a\\b.md`",
    expected: [],
  },
  {
    name: "negative: only a third parent escapes from the skill directory",
    text: "[a](../x.md) [b](../../x.md) [c](../../../x.md) `skills/../../escape.md` `references/../../../escape.md` `references/../../../../outside.md`",
    expected: ["skills/x.md", "x.md", "escape.md"],
  },
  {
    name: "negative: recognized portable template slots are omitted",
    text: "[a](<lower-name>.md) [b](<UPPER_UNDERSCORE>.md) [c]({lower-name}.md) [d](docs-{UPPER-NAME}.md) [e]({UPPER_UNDERSCORE}.md) `references/<name>.md` `skills/{SKILL_NAME}/SKILL.md` [f](../<name>.md)",
    expected: [],
  },
  {
    name: "unsafe or unrecognized templates follow ordinary extraction",
    text: "[a](<Mixed>.md) [b](<lower_name>.md) [c](a/../<name>.md) [d](../../_eval/<name>.md) [e](CON/<name>.md) [f](a:<name>.md) [g](references/*.md) `evals/?.md` `.claude/a.md`",
    expected: [
      "skills/docs/<Mixed>.md",
      "skills/docs/<lower_name>.md",
      "skills/docs/<name>.md",
      "_eval/<name>.md",
      "skills/docs/CON/<name>.md",
      "skills/docs/a:<name>.md",
      "skills/docs/references/*.md",
      "evals/?.md",
      ".claude/a.md",
    ],
  },
  {
    name: "negative: fenced references are blanked in plain, quote and list containers",
    text: "[a](visible.md)\r\n```\r\r\n[x](hidden.md)\n```\n> > ~~~\n> > `references/quote.md`\n> > ~~~\n- ```\n  [x](list.md)\n  ```\n[b](after.md)\n",
    expected: ["skills/docs/visible.md", "skills/docs/after.md"],
  },
];

for (const row of cases) {
  test(row.name, () =>
    assert.deepEqual(references(rel, row.text), row.expected),
  );
}

const containerCases = [
  {
    name: "list item fence followed by an indented tilde fence holding a link",
    text: "- ```\n  [x](list.md)\n  ```\n  ~~~\n  [x](tilde.md)\n  ~~~\n[b](after.md)\n",
  },
  {
    name: "blockquote fence followed by a quoted link",
    text: "> ```\n> [x](quoted-fence.md)\n> ```\n> [x](quoted-after.md)\n",
  },
  {
    name: "blockquote fence followed by an unquoted line",
    text: "> ```\n> [x](quoted-fence.md)\n[x](unquoted.md)\n",
  },
  {
    name: "tab-indented fence",
    text: "\t```\n[x](tab.md)\n\t```\n[b](after.md)\n",
  },
  {
    name: "lines ending in double carriage returns",
    text: "[a](a.md)\r\r\n```\r\r\n[x](hidden.md)\r\r\n```\r\r\n[b](b.md)\r\r\n",
  },
];

const twoPassCounterexample =
  "-   item\n```\n```\n    ```\n    [x](a.md) `skills/x/y.md`\n    ```\n";

test("unfencing twice equals unfencing once except for the known counterexample", () => {
  for (const row of [
    ...cases,
    ...containerCases,
    { name: "counterexample", text: twoPassCounterexample, differs: true },
  ]) {
    const once = unfenced(row.text);
    const differs = "differs" in row && row.differs;
    assert.equal(unfenced(once) !== once, differs, row.name);
    assert.equal(
      JSON.stringify(references(rel, once)) !==
        JSON.stringify(references(rel, row.text)),
      differs,
      row.name,
    );
  }
  assert.equal(
    unfenced(twoPassCounterexample),
    "-   item\n\n\n    ```\n    [x](a.md) `skills/x/y.md`\n    ```\n",
  );
  assert.equal(
    unfenced(unfenced(twoPassCounterexample)),
    "-   item\n\n\n\n\n\n",
  );
  assert.deepEqual(references(rel, twoPassCounterexample), [
    "skills/docs/a.md",
    "skills/x/y.md",
  ]);
});

test("scanGuidance unfences as many passes as asked, one by default", () => {
  for (const row of [
    ...cases,
    ...containerCases,
    { name: "counterexample", text: twoPassCounterexample },
  ]) {
    const once = unfenced(row.text);
    assert.deepEqual(
      scanGuidance(row.text, 1),
      scanGuidance(row.text),
      row.name,
    );
    assert.deepEqual(
      scanGuidance(row.text).links,
      markdownLinkTargets(once),
      row.name,
    );
    assert.deepEqual(
      scanGuidance(row.text, 2).links,
      markdownLinkTargets(unfenced(once)),
      row.name,
    );
  }
  assert.deepEqual(scanGuidance(twoPassCounterexample, 2), {
    links: [],
    backtickPaths: [],
    backtickCandidates: [],
  });
  assert.deepEqual(scanGuidance(twoPassCounterexample).links, ["a.md"]);
});

test("resolving a scan equals references for every case", () => {
  for (const row of [...cases, ...containerCases]) {
    const resolved = resolveReferences(rel, scanGuidance(row.text));
    assert.deepEqual(resolved, references(rel, row.text), row.name);
    if ("expected" in row) assert.deepEqual(resolved, row.expected, row.name);
  }
});

test("scanGuidance unfences once and keeps both backtick forms apart", () => {
  const text =
    "```\n[x](fenced.md) `skills/fenced.md`\n```\n[a](https://x) [b](#top) [c](a\\b.md) `skills/git/SKILL.md` `evals/a:b` [d](local.md)\n";
  const expected = {
    links: ["https://x", "#top", "a\\b.md", "local.md"],
    backtickPaths: ["skills/git/SKILL.md"],
    backtickCandidates: ["skills/git/SKILL.md", "evals/a:b"],
  };
  const first = scanGuidance(text);
  assert.deepEqual(first, expected);
  assert.deepEqual(first.links, markdownLinkTargets(unfenced(text)));
  assert.deepEqual(scanGuidance(text), first);
});

test("unfenced preserves all nonfenced bytes and the newline count", () => {
  const text = "before\r\n```\r\r\n[x](hidden.md)\n```\nafter\r\n";
  const result = unfenced(text);
  assert.equal(result, "before\r\n\n\n\nafter\r\n");
  assert.equal(result.split("\n").length, text.split("\n").length);
  assert.equal(unfenced(""), "");
});

test("portablePacketPath retains storage portable path diagnostics", () => {
  assert.doesNotThrow(() => portablePacketPath("a/b.md"));
  for (const name of ["CON.md", "a/../b.md", "references/*.md"])
    assert.throws(() => portablePacketPath(name), {
      message: `unsafe portable path ${JSON.stringify(name)}`,
    });
});

test("reference and fence cases match complete extracted paths and unfenced text", () => {
  const rows = JSON.parse(
    readFileSync(
      new URL(
        "./fixtures/recorded-cases/markdown-references.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as { References: string[] | null; Unfenced: string }[];
  assert.equal(rows.length, cases.length);
  for (const [index, row] of rows.entries()) {
    assert.deepEqual(
      references(rel, cases[index]!.text),
      row.References ?? [],
      cases[index]!.name,
    );
    assert.equal(
      unfenced(cases[index]!.text),
      row.Unfenced,
      cases[index]!.name,
    );
  }
});

test("sharedSkillReferencePrefix matches only non-owned skills/<name>/SKILL.md entrypoints", () => {
  assert.equal(
    sharedSkillReferencePrefix("skills/principles/SKILL.md", false),
    "skills/principles/references/",
  );
  // Negative cases: target-owned, non-SKILL.md, nested, or non-skills paths return null.
  assert.equal(
    sharedSkillReferencePrefix("skills/principles/SKILL.md", true),
    null,
  );
  assert.equal(
    sharedSkillReferencePrefix("skills/principles/references/leaf.md", false),
    null,
  );
  assert.equal(
    sharedSkillReferencePrefix("skills/routing/contracts/SKILL.md", false),
    null,
  );
  assert.equal(sharedSkillReferencePrefix("docs/SKILL.md", false), null);
  assert.equal(sharedSkillReferencePrefix("skills//SKILL.md", false), null);
});

test("markdownLinkTargets matches the legacy regex over edge cases and runs linearly on unclosed hashes", () => {
  const legacy = /\]\(([^)\t\n\f\r ]+?)(?:#[^)]*)?\)/g;
  const alphabet = ["]", "(", ")", "#", " ", "a"];
  const samples: string[] = [
    "](a)",
    "](a#b)",
    "](a#b c)",
    "](#)",
    "](#top)",
    "](#a#b)",
    "](#a b)",
    "](a )",
    "]( )",
    "]()",
    "](](x)",
    "](a](b#c )",
    "](a#b c](d)",
    "](a\u00a0b.md#sec)",
  ];
  // Exhaustively compare all 6-char combinations prefixed with "](".
  const walk = (prefix: string, depth: number): void => {
    if (depth === 0) {
      samples.push("](" + prefix);
      return;
    }
    for (const ch of alphabet) walk(prefix + ch, depth - 1);
  };
  walk("", 4);
  for (const sample of samples) {
    assert.deepEqual(
      markdownLinkTargets(sample),
      Array.from(sample.matchAll(legacy), (m) => m[1]!),
      JSON.stringify(sample),
    );
  }
  const pathological = "](" + "#".repeat(100_000);
  const start = performance.now();
  assert.deepEqual(markdownLinkTargets(pathological), []);
  assert.ok(performance.now() - start < 500);
});
