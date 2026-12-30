/** Synthetic checks for the pinned skill bank format. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { writeFile } from "../../testing/files.ts";
import { removeTree } from "../../testing/host.ts";
import { checkEvalBanks, type BankFinding } from "./eval-bank.ts";
import { FAMILY } from "./eval-check.ts";
import { seams, withSeams } from "./files.ts";

const bank = ".github/evals/skills/echo.md";
const readme = ".github/evals/skills/README.md";
const request = "```text\nEcho a word.\n```";
const another = "~~~prompt\nEcho a number.\n~~~";
const expected = "Expected: repeats the input.";
const inventory = "Assertions:\n- **A:** [must] Repeats the input.";
const lead = request + "\n" + expected;
const others = ["edge", "routing_boundary", "adversarial"]
  .map(
    (name) =>
      `## ${name}\n~~~text\nEcho ${name}.\n~~~\nCorrect behavior: repeats it.`,
  )
  .join("\n");
const valid = withHappy(lead);

function withHappy(body: string): string {
  return "## happy\n" + body + "\n" + others;
}

function checkout(t: TestContext, text?: string): string {
  const root = mkdtempSync(path.join(tmpdir(), "skill-banks-"));
  t.after(() => removeTree(root));
  mkdirSync(path.join(root, "skills", "echo"), { recursive: true });
  if (text !== undefined) {
    writeFile(root, readme, "# Example banks");
    writeFile(root, bank, text);
  }
  return root;
}

test("a valid bank has no findings and the reader opens only the bank for the shipped skill", (t) => {
  const root = checkout(t, valid);
  writeFile(root, ".github/evals/skills/unshipped.md", "invalid");
  writeFile(root, ".github/evals/archive/echo.md", "invalid");
  const opened: string[] = [];
  const visited: string[] = [];
  const { readFile, readDir } = seams;
  const result = withSeams(
    {
      readFile(file) {
        opened.push(path.relative(root, file));
        return readFile(file);
      },
      readDir(dir) {
        visited.push(path.relative(root, dir));
        return readDir(dir);
      },
    },
    () =>
      checkEvalBanks(root, (name, findings) => {
        assert.equal(name, "echo");
        assert.deepEqual(findings, []);
        return [];
      }),
  );
  assert.deepEqual(result, []);
  assert.deepEqual(visited, ["skills"]);
  assert.deepEqual(opened, [path.normalize(bank)]);
});

test("missing README precedes missing banks, and only present banks reach tolerance matching", (t) => {
  const root = checkout(t);
  mkdirSync(path.join(root, "skills", "alpha"));
  mkdirSync(path.join(root, "skills", "zulu"));
  writeFile(root, ".github/evals/skills/alpha.md", valid);
  const checked: string[] = [];
  const failures = checkEvalBanks(root, (name, items) => {
    checked.push(name);
    return items.map((f) => f.failure);
  });
  assert.deepEqual(checked, ["alpha"]);
  assert.deepEqual(failures, [
    {
      rule: "eval-bank-readme",
      path: readme,
      message: "scenario-bank directory README is missing",
    },
    ...["echo", "zulu"].map((name) => ({
      rule: "eval-bank-present",
      path: ".github/evals/skills/" + name + ".md",
      message: "missing pinned scenario bank for skill '" + name + "'",
    })),
  ]);
});

test("no skill directories stops the audit", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "empty-roster-"));
  t.after(() => removeTree(root));
  mkdirSync(path.join(root, "skills"));
  assert.throws(
    () => checkEvalBanks(root),
    /no skill directories found .*nothing to audit for eval banks/,
  );
});

test("bank read errors are audit errors", (t) => {
  const root = checkout(t, valid);
  withSeams(
    {
      readFile() {
        throw Object.assign(new Error(), { code: "EACCES" });
      },
    },
    () => {
      assert.throws(
        () => checkEvalBanks(root),
        /skills: reading \.github\/evals\/skills\/echo.md: .*EACCES/,
      );
    },
  );
});

test("a linked bank parent stops the audit before opening a bank", (t) => {
  const root = checkout(t, valid);
  const { lstat } = seams;
  withSeams(
    {
      lstat(file) {
        if (file === path.join(root, ".github", "evals", "skills"))
          return { isDirectory: () => true, isSymbolicLink: () => true };
        return lstat(file);
      },
    },
    () =>
      assert.throws(
        () => checkEvalBanks(root),
        /\.github\/evals\/skills: passes through a link/,
      ),
  );
});

const malformed: [string, string, string][] = [
  ["required heading", others, "heading"],
  ["unexpected category", "## misc\n" + valid, "category"],
  [
    "duplicate heading",
    valid + "\n## happy\n" + another + "\n" + expected,
    "heading-duplicate",
  ],
  ["empty section", withHappy(" \t\u0085\r"), "category-empty"],
  [
    "unclosed request",
    others + "\n## happy\n~~~~\nEcho.\n~~~",
    "category-request",
  ],
  [
    "request absent from a named scenario",
    withHappy(lead + "\n### Next\n" + expected),
    "scenario-request",
  ],
  [
    "no criteria outside the fence",
    withHappy("~~~\nExpected: echo\n~~~"),
    "scenario-criterion",
  ],
  [
    "qualifier over 40 code points",
    withHappy(request + "\nPass" + "🦊".repeat(41) + ":"),
    "scenario-criterion",
  ],
  [
    "duplicate across categories",
    valid.replace("Echo edge.", "Echo routing_boundary."),
    "scenario-duplicate",
  ],
  ["unknown inline skill", withHappy(lead + " ``/missing arg``"), "skill-name"],
  [
    "unknown /agentics skill",
    withHappy(lead + " `/agentics:lost`"),
    "skill-name",
  ],
  [
    "unknown $agentics skill",
    withHappy(lead + " `$agentics:lost`"),
    "skill-name",
  ],
  [
    "partial assertion inventory",
    withHappy(lead + "\n### Next\n" + another + "\n" + inventory),
    "inventory-partial",
  ],
  [
    "empty tier",
    withHappy(lead + "\nAssertions:\n- **A:** [must]"),
    "assertion-tier",
  ],
  [
    "tier case",
    withHappy(lead + "\nAssertions:\n- **A:** [SHOULD] reply"),
    "assertion-tier",
  ],
  [
    "unknown severity",
    withHappy(lead + "\nAssertions:\n- **A:** [severity: top] reply"),
    "assertion-tier",
  ],
  [
    "missing tier separator",
    withHappy(lead + "\nAssertions:\n- **A:** [must]reply"),
    "assertion-tier",
  ],
  [
    "unclosed tier",
    withHappy(lead + "\nAssertions:\n- **A:** [should reply"),
    "assertion-tier",
  ],
  [
    "independent criteria",
    withHappy(lead + "\n" + another),
    "bare-multi-prompt",
  ],
  [
    "divider between turns",
    withHappy(lead + "\n---\nTurn 2:\n" + another),
    "bare-multi-prompt",
  ],
  [
    "shared inventory",
    withHappy(request + "\n" + another + "\n" + inventory),
    "bare-multi-prompt",
  ],
  [
    "prompt inventory before named scenarios",
    withHappy(
      request + "\n" + inventory + "\n### More\n" + another + "\n" + inventory,
    ),
    "bare-multi-prompt",
  ],
  [
    "fixture marked as a user prompt",
    withHappy(lead + "\nFixture for user:\n" + another),
    "bare-multi-prompt",
  ],
  [
    "artifact items are not assertions",
    withHappy(request + "\nAssertions:\nArtifacts:\n- **A:** [high] log"),
    "scenario-criterion",
  ],
  [
    "workspace items are not assertions",
    withHappy(request + "\nAssertions:\nWorkspace:\n- **A:** [high] log"),
    "scenario-criterion",
  ],
];
for (const [name, text, rule] of malformed) {
  test("rejects " + name, (t) => {
    const root = checkout(t, text);
    const failures = checkEvalBanks(root);
    assert.deepEqual(
      failures.map((f) => [f.rule, f.path]),
      [["eval-bank-" + rule, bank]],
    );
  });
}

for (const [name, body] of [
  ["sequential turns", lead + "\nFollow-up:\n" + another],
  [
    "turn qualifier",
    request + "\nExpected (turn 1): yes\n" + another + "\n" + inventory,
  ],
  ["labels for plain fixtures", lead + "\n**Sample output:**\n\n" + another],
  ["code data", lead + "\n~~~json\n{}\n~~~"],
  [
    "fenced markup",
    "~~~\n## misc\n### Example\n`/other`\nAssertions:\n- **B:** [high] bad\n~~~\n" +
      expected,
  ],
  [
    "shared setup and a named scenario",
    "Setup with `/example`\n### Next\n" + lead,
  ],
  [
    "qualified criterion",
    request + "\n+  **Correct behaviour" + "🦊".repeat(40) + ":** yes",
  ],
  [
    "assertion tiers and links",
    request +
      "\n" +
      inventory +
      "\n- **B:** [should] reply\n- **C:** [must](link)\n- **D:** [P0][ref]",
  ],
  [
    "skill names and paths",
    lead + " `/echo` `/skip` `/tmp/path` `/agentics:echo` `$agentics:echo`",
  ],
  ["retired prefixes", lead + " `/atlas:lost` `$atlas:lost`"],
  ["fixture placeholders are audited separately", lead + " <PR_BRANCH>"],
] as const) {
  test("accepts " + name, (t) => {
    const root = checkout(t, "Not skills: /skip, /flag\n" + withHappy(body));
    assert.deepEqual(checkEvalBanks(root), []);
  });
}

test("required headings retain CR and report in required order before source order", (t) => {
  const root = checkout(
    t,
    valid.replace("## happy", "## happy\r").replace("## edge", "## edge\r"),
  );
  assert.deepEqual(
    checkEvalBanks(root).map((f) => f.message),
    [
      "missing required heading '## happy'",
      "missing required heading '## edge'",
      "noncanonical top-level category heading '## happy\r'",
      "noncanonical top-level category heading '## edge\r'",
    ],
  );
});

test("only scenario findings carry tolerance keys, with normalized bodies and unique slash names", (t) => {
  const root = checkout(
    t,
    withHappy(
      lead +
        "\n###   \nAssertions:\n- **C:** [p1] act\n`/lost`  \t`$agentics:lost`\n`/agentics:gone`",
    ),
  );
  const captured: BankFinding[] = [];
  checkEvalBanks(root, (_, items) => {
    captured.push(...items);
    return [];
  });
  assert.equal(captured[0]?.failure.rule, "eval-bank-assertion-tier");
  assert.equal(captured[0]?.violation, undefined);
  assert.deepEqual(
    captured.slice(1).map((item) => item.violation),
    [
      ["scenario-request", "-"],
      ["scenario-criterion", "-"],
      ["skill-name", "/lost"],
      ["skill-name", "/gone"],
    ].map(([rule, detail]) => ({
      rule: "eval-bank-" + rule,
      category: "happy",
      scenario: "(untitled)",
      digest: "cc0bddebaa5ea4bd",
      detail,
    })),
  );
});

test("an empty scenario hashes zero bytes and is never called a duplicate", (t) => {
  const root = checkout(t, withHappy(lead + "\n### First\n### Last"));
  const captured: BankFinding[] = [];
  checkEvalBanks(root, (_, items) => {
    captured.push(...items);
    return [];
  });
  assert.deepEqual(
    captured.map((f) => f.violation?.digest),
    Array(4).fill("e3b0c44298fc1c14"),
  );
});

const companion = ".github/evals/skills/echo.tolerated.tsv";
const header = "rule\tcategory\tscenario\tdigest\tdetail";
const row = "eval-bank-skill-name\thappy\t(lead)\tf82b7f2ac36c5f1c\t/lost";
const unknown = {
  rule: "eval-bank-skill-name",
  path: bank,
  message:
    "category 'happy' sub-scenario '(lead)' names '/lost', which is not a skill",
};

function offlineCheckout(t: TestContext): string {
  const root = checkout(t, withHappy(lead + " `/lost`"));
  writeFile(root, "skills/echo/SKILL.md", "# Echo");
  writeFile(
    root,
    ".github/evals/skills.yaml",
    "model-ladders-reviewed: 2026-10-07\nsettings:\n  copilot-model: example\n  copilot-version: 1.2.3\nskills:\n  echo:\n    last-evaluated: never\n    eval-status: not-run\n",
  );
  return root;
}

function offline(root: string) {
  return FAMILY.run(root, { families: [], evalsCheck: () => [] });
}

test("offline bank checks report an unknown skill until its exact exception is present", async (t) => {
  const root = offlineCheckout(t);
  assert.deepEqual(await offline(root), [unknown]);
  writeFile(root, companion, header + "\r\n" + row + "\r\n");
  assert.deepEqual(await offline(root), []);
});

function stale(line: number) {
  return {
    rule: "eval-bank-tolerated-stale",
    path: companion,
    message: `tolerated entry ${line} matches no violation; delete it`,
  };
}

test("only an exact five-field match consumes a row, once and in file order", async (t) => {
  const root = offlineCheckout(t);
  for (const [field, replacement] of [
    ["skill-name", "scenario-request"],
    ["happy", "edge"],
    ["(lead)", "(lead) "],
    ["f82b", "f82a"],
    ["/lost", "/gone"],
  ] as const) {
    writeFile(root, companion, header + "\n" + row.replace(field, replacement));
    assert.deepEqual(await offline(root), [unknown, stale(2)], field);
  }
  writeFile(root, companion, [header, row, row].join("\n"));
  assert.deepEqual(await offline(root), [stale(3)]);
  writeFile(root, bank, valid);
  assert.deepEqual(await offline(root), [stale(2), stale(3)]);
});

test("a malformed companion reports every format error and applies no rows or stale checks", async (t) => {
  const root = offlineCheckout(t);
  const format = (message: string) => ({
    rule: "eval-bank-tolerated-format",
    path: companion,
    message,
  });
  const badHeader = format(
    "tolerated line 1 is not the header; expected rule, category, scenario, digest, detail separated by tabs",
  );
  writeFile(root, companion, header.toUpperCase() + "\n" + row);
  assert.deepEqual(await offline(root), [unknown, badHeader]);
  const lines = [
    header,
    row,
    row.replace("/lost", "/gone"),
    row + "\textra",
    row.replace("skill-name", "heading"),
    "",
    "",
  ];
  writeFile(root, companion, lines.join("\r\n"));
  assert.deepEqual(await offline(root), [
    unknown,
    format("tolerated line 4 has 6 fields; expected 5"),
    format("tolerated line 5 names unknown rule 'eval-bank-heading'"),
    format("tolerated line 6 has 1 fields; expected 5"),
  ]);
});

test("one row excuses only one occurrence of a repeated scenario violation", async (t) => {
  const root = offlineCheckout(t);
  const repeated = "\n### Next\n`/lost`";
  writeFile(
    root,
    bank,
    withHappy("### Start\n" + request + "\n" + inventory + repeated.repeat(2)),
  );
  const keys = [
    "scenario-request",
    "scenario-criterion",
    "skill-name",
    "inventory-partial",
  ];
  const entries = keys
    .concat("scenario-duplicate")
    .map(
      (rule) =>
        `eval-bank-${rule}\thappy\tNext\tbdc1b9cebd1de539\t${rule === "skill-name" ? "/lost" : "-"}`,
    );
  writeFile(root, companion, [header, ...entries].join("\n"));
  assert.deepEqual(
    (await offline(root)).map((f) => f.rule),
    keys.map((key) => "eval-bank-" + key),
  );
});

test("an unreadable companion stops the audit", async (t) => {
  const root = offlineCheckout(t);
  mkdirSync(path.join(root, companion));
  await assert.rejects(
    async () => offline(root),
    /skills: reading \.github\/evals\/skills\/echo\.tolerated\.tsv: .*is not a regular file/,
  );
});

test("checkEvalBanks surfaces non-missing README errors and sorts non-symlink skill directories in UTF-8 order", (t) => {
  const root = checkout(t, valid);
  const { lstat } = seams;
  withSeams(
    {
      lstat(file) {
        if (file === path.join(root, ".github", "evals", "skills", "README.md"))
          throw Object.assign(new Error("denied"), { code: "EACCES" });
        return lstat(file);
      },
    },
    () =>
      assert.throws(
        () => checkEvalBanks(root),
        /skills: checking \.github\/evals\/skills\/README\.md: .*EACCES/,
      ),
  );

  writeFile(root, ".github/evals/skills/alpha.md", valid);
  writeFile(root, ".github/evals/skills/zulu.md", valid);
  const visitedOrder: string[] = [];
  withSeams(
    {
      readDir() {
        return [
          { name: "zulu", isDirectory: true, isSymlink: false },
          { name: "linked", isDirectory: true, isSymlink: true },
          { name: "alpha", isDirectory: true, isSymlink: false },
        ];
      },
    },
    () => {
      checkEvalBanks(root, (skill) => {
        visitedOrder.push(skill);
        return [];
      });
    },
  );
  assert.deepEqual(visitedOrder, ["alpha", "zulu"]);
});

test("malformed banks produce exact diagnostic messages and handle NEL/BOM whitespace, fixtures, and Not skills boundaries", (t) => {
  const checkMessages = (text: string, expectedMessages: RegExp[]) => {
    const root = checkout(t, text);
    const failures = checkEvalBanks(root);
    assert.equal(
      failures.length,
      expectedMessages.length,
      failures.map((f) => `${f.rule}: ${f.message}`).join("\n"),
    );
    for (const [i, re] of expectedMessages.entries()) {
      assert.match(failures[i]!.message, re);
    }
  };

  checkMessages(valid + "\n## happy\n" + another + "\n" + expected, [
    /^duplicate canonical heading '## happy'$/,
  ]);
  checkMessages(withHappy(" \t\u0085\r"), [
    /^category 'happy' has an empty body$/,
  ]);
  checkMessages(others + "\n## happy\n~~~~\nEcho.\n~~~", [
    /^category 'happy' has no fenced user request$/,
  ]);
  checkMessages(withHappy(lead + "\n### Next\n" + expected), [
    /^category 'happy' sub-scenario 'Next' has no fenced user request$/,
  ]);
  checkMessages(withHappy("~~~\nExpected: echo\n~~~"), [
    /^category 'happy' sub-scenario '\(lead\)' states no expected behaviour$/,
  ]);
  checkMessages(valid.replace("Echo edge.", "Echo routing_boundary."), [
    /^category 'routing_boundary' sub-scenario '\(lead\)' repeats 'edge' sub-scenario '\(lead\)'$/,
  ]);
  checkMessages(withHappy(lead + "\n### Next\n" + another + "\n" + inventory), [
    /^category 'happy' sub-scenario '\(lead\)' has no assertion, but the category declares an inventory$/,
  ]);
  checkMessages(withHappy(lead + "\nAssertions:\n- **A:** [must]"), [
    /^category 'happy' sub-scenario '\(lead\)' assertion 'A' has tier tag '\[must\]' with no assertion text$/,
  ]);
  checkMessages(withHappy(lead + "\nAssertions:\n- **A:** [must]x y"), [
    /^category 'happy' sub-scenario '\(lead\)' assertion 'A' has malformed assertion tier tag "\[must\]": must be followed by whitespace and assertion text$/,
  ]);
  checkMessages(withHappy(lead + "\nAssertions:\n- **A:** [high]"), [
    /^category 'happy' sub-scenario '\(lead\)' assertion 'A' has malformed assertion tier tag "\[high\]": expected \[must\] or \[should\]$/,
  ]);
  checkMessages(withHappy(lead + "\n" + another), [
    /^category 'happy' has multiple bare prompts separated by expected-behavior criteria/,
  ]);

  // U+FEFF (without U+0085) is NOT trimmed as whitespace, and normalizes to "_" on fence openers.
  checkMessages(withHappy("\uFEFF"), [
    /^category 'happy' has no fenced user request$/,
  ]);
  const bomFence = withHappy(
    lead + "\n\uFEFF~~~text\nnot a fence\n~~~\n~~~text\nEcho.\n~~~",
  );
  checkMessages(bomFence, [
    /^category 'happy' has multiple bare prompts separated by expected-behavior criteria/,
  ]);
  // U+0085 (without U+FEFF) is trimmed as whitespace on both ends and normalized to tab on fences.
  assert.deepEqual(
    checkEvalBanks(
      checkout(
        t,
        withHappy(
          "\u0085\u0085```text\nEcho.\n```\u0085\u0085\n\u0085Expected: ok\u0085",
        ),
      ),
    ),
    [],
  );

  // Fixture labels (positive vs negative), bare fence with no info string, and label reset after fences.
  for (const label of [
    "**Fixture:**",
    "__Fixture:__",
    "Trace:",
    "Transcript:",
    "Excerpt:",
    "Extractor   digests:",
    "Reviewer   outputs:",
    "Build   log:",
    "Log   output:",
    "File   contents:",
    "Contents   of   foo:",
    "Sample   log:",
    "Example   config:",
    "Fixture for followXup:",
  ]) {
    const okRoot = checkout(
      t,
      withHappy(lead + "\n" + label + "\n```\ndata\n```"),
    );
    assert.deepEqual(checkEvalBanks(okRoot), [], label);
  }
  for (const nonFixture of [
    "Not a fixture: extra",
    "Fixture:x",
    "Some fixture:",
    "Some sample log:",
    "Fixture for followup:",
  ]) {
    const badRoot = checkout(
      t,
      withHappy(lead + "\n" + nonFixture + "\n```\nSecond prompt\n```"),
    );
    assert.equal(
      checkEvalBanks(badRoot)[0]?.rule,
      "eval-bank-bare-multi-prompt",
      nonFixture,
    );
  }
  // A code fence resets the prior fixture label so a subsequent bare prompt fence counts as a prompt.
  assert.equal(
    checkEvalBanks(
      checkout(
        t,
        withHappy(
          lead + "\nSample output:\n```json\n{}\n```\n```\nSecond\n```",
        ),
      ),
    )[0]?.rule,
    "eval-bank-bare-multi-prompt",
  );
  // Tilde fence with a non-prompt info string is not treated as a prompt fence.
  assert.deepEqual(
    checkEvalBanks(checkout(t, withHappy(lead + "\n~~~a~b\nnot prompt\n~~~"))),
    [],
  );

  // `Not skills:` only applies outside fences before the first required heading and requires exact `/name` tokens.
  const notSkillsBad = [
    "```text",
    "Not skills: /fenced",
    "```",
    "Not skills: /ok-one, x/bad, /bad/extra",
    withHappy(
      lead + "\nNot skills: /after\n`/ok-one` `/fenced` `/after` `/bad`",
    ),
  ].join("\n");
  const notSkillsFindings = checkEvalBanks(checkout(t, notSkillsBad));
  assert.deepEqual(notSkillsFindings.map((f) => f.message).sort(), [
    "category 'happy' sub-scenario '(lead)' names '/after', which is not a skill",
    "category 'happy' sub-scenario '(lead)' names '/bad', which is not a skill",
    "category 'happy' sub-scenario '(lead)' names '/fenced', which is not a skill",
  ]);
});

test("eval-bank checks qualifier spacing, unmatched backticks, tier tag edges, assertion parsing, and multi-prompt dividers/turns", (t) => {
  // Qualifier multi-space after bullet passes; non-start-of-line Expected fails.
  assert.deepEqual(
    checkEvalBanks(checkout(t, withHappy(request + "\n-   Expected: yes"))),
    [],
  );
  assert.equal(
    checkEvalBanks(checkout(t, withHappy(request + "\nNote Expected: yes")))[0]
      ?.rule,
    "eval-bank-scenario-criterion",
  );

  // Unmatched single backtick does not falsely capture a skill name.
  assert.deepEqual(
    checkEvalBanks(checkout(t, withHappy(lead + "\n`/lost unmatched"))),
    [],
  );

  // Tier tag edge cases: accepted non-severity/bracket forms vs rejected forms.
  const acceptedAssertions = [
    request,
    "Assertions:",
    "- **A:** [must] ok",
    "- **B:** [high]x y",
    "- **C:** [not-a-tier] reply",
    "- **D:** [high-extra] reply",
    "- **E:** [extra-high] reply",
    "- **F:** [tierX: 1] reply",
    "- **G:** [not-must unclosed",
    "- **H:** x [must unclosed",
    "- **I:** [xmust unclosed",
    "- **J:** note ending with #",
    "- **no-colon",
    "- ****: [high] ignored-empty-id",
    "- **K:**   ",
    "- **L:** [should] still listed after # suffix",
  ].join("\n");
  assert.deepEqual(
    checkEvalBanks(checkout(t, withHappy(acceptedAssertions))),
    [],
  );

  // Rejected tier tags: `[tier   : 1]`, `[high] ref[` (ends with `[`, not starts with `[`), and `# Heading` ending listing.
  for (const bad of ["- **A:** [tier   : 1] reply", "- **A:** [high] ref["]) {
    const res = checkEvalBanks(
      checkout(t, withHappy(lead + "\nAssertions:\n" + bad)),
    );
    assert.equal(res[0]?.rule, "eval-bank-assertion-tier", bad);
  }
  assert.equal(
    checkEvalBanks(
      checkout(
        t,
        withHappy(request + "\nAssertions:\n# Stop\n- **A:** [high] ignored"),
      ),
    )[0]?.rule,
    "eval-bank-scenario-criterion",
  );

  // Bare multi-prompt handling with sub-headings, turns, dividers, and between-reset at last prompt.
  // 0 prompts in lead + sub-heading -> allowed; 1 prompt without inventory + sub-heading -> allowed;
  // 2 prompts without inventory + sub-heading -> rejected.
  assert.deepEqual(
    checkEvalBanks(checkout(t, withHappy("Intro\n### Sub\n" + lead))),
    [],
  );
  assert.deepEqual(
    checkEvalBanks(
      checkout(t, withHappy(lead + "\n### Sub\n" + another + "\n" + expected)),
    ),
    [],
  );
  assert.equal(
    checkEvalBanks(
      checkout(t, withHappy(request + "\n" + another + "\n### Sub\n" + lead)),
    )[0]?.rule,
    "eval-bank-bare-multi-prompt",
  );

  // Recognized multi-turn cues allow 2 prompts; non-cues do not.
  for (const turnCue of [
    "Turn   12:",
    "Followup:",
    "Continuation:",
    "T2: next",
    "U12 user asks",
    "**Turn 2:**",
  ]) {
    assert.deepEqual(
      checkEvalBanks(
        checkout(
          t,
          withHappy(
            request + "\n" + turnCue + "\n" + another + "\n" + expected,
          ),
        ),
      ),
      [],
      turnCue,
    );
  }
  for (const notTurn of [
    "Turn x:",
    "Note Turn 2:",
    "abcd1: text",
    "Note Follow-up:",
  ]) {
    assert.equal(
      checkEvalBanks(
        checkout(t, withHappy(lead + "\n" + notTurn + "\n" + another)),
      )[0]?.rule,
      "eval-bank-bare-multi-prompt",
      notTurn,
    );
  }

  // Dividers/sub-scenario headings between two prompts fail even with a turn cue; non-dividers do not trigger divider error.
  for (const divider of [
    "***",
    "___",
    "**Scenario 1:**",
    "__Case A__",
    "Prompt   12:",
    "Case B.",
    "Scenario C1",
  ]) {
    const res = checkEvalBanks(
      checkout(
        t,
        withHappy(
          request + "\n" + divider + "\nTurn 2:\n" + another + "\n" + expected,
        ),
      ),
    );
    assert.equal(res[0]?.rule, "eval-bank-bare-multi-prompt", divider);
  }
  for (const nonDivider of [
    "--",
    "text ---",
    "**NotScenario:**",
    "Prompt x:",
    "Case AB:",
  ]) {
    assert.deepEqual(
      checkEvalBanks(
        checkout(
          t,
          withHappy(
            request +
              "\n" +
              nonDivider +
              "\nTurn 2:\n" +
              another +
              "\n" +
              expected,
          ),
        ),
      ),
      [],
      nonDivider,
    );
  }
  // A Scenario heading AFTER the last prompt must not trigger divider error when Turn 2 is present.
  assert.deepEqual(
    checkEvalBanks(
      checkout(
        t,
        withHappy(
          request + "\nTurn 2:\n" + another + "\nScenario 1:\n" + expected,
        ),
      ),
    ),
    [],
  );

  // Bare `###` without trailing space starts an `(untitled)` sub-scenario.
  const bareSub: BankFinding[] = [];
  checkEvalBanks(
    checkout(t, withHappy(lead + "\n###\n  " + expected + "  ")),
    (_, items) => {
      bareSub.push(...items);
      return [];
    },
  );
  assert.equal(bareSub[0]?.violation?.scenario, "(untitled)");
  assert.equal(bareSub[0]?.violation?.rule, "eval-bank-scenario-request");
  assert.equal(bareSub[0]?.violation?.digest.length, 16);
});
