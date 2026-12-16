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
