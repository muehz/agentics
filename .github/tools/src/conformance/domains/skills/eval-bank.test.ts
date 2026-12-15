/** Synthetic checks for the pinned skill bank format. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { writeFile } from "../../testing/files.ts";
import { removeTree } from "../../testing/host.ts";
import { checkEvalBanks, type BankFinding } from "./eval-bank.ts";
import { seams, withSeams } from "./files.ts";

const bank = "evals/skills/echo.md";
const readme = "evals/skills/README.md";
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
  writeFile(root, "evals/skills/unshipped.md", "invalid");
  writeFile(root, "evals/archive/echo.md", "invalid");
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
  writeFile(root, "evals/skills/alpha.md", valid);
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
      path: "evals/skills/" + name + ".md",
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
        /skills: reading evals\/skills\/echo.md: .*EACCES/,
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
        if (file === path.join(root, "evals", "skills"))
          return { isDirectory: () => true, isSymbolicLink: () => true };
        return lstat(file);
      },
    },
    () =>
      assert.throws(
        () => checkEvalBanks(root),
        /evals\/skills: passes through a link/,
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
    lead + " `/echo` `/skip` `/tmp/path` `/atlas:echo` `$atlas:echo`",
  ],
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
        "\n###   \nAssertions:\n- **C:** [p1] act\n`/lost`  \t`$atlas:lost`\n`/atlas:gone`",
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
      digest: "01e496289469fd13",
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
