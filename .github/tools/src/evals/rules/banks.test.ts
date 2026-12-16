import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { requireAgenticsCheckout } from "../testing/agentics.ts";
import { bankRules, bankViolations, checkBank } from "./banks.ts";
import type { Failure } from "./rules.ts";

const headings = ["happy", "edge", "routing_boundary", "adversarial"];
// Each category states its own request and outcome, so the valid fixture is
// neither missing a criterion nor repeating another category.
const bank = headings
  .map(
    (name) =>
      `## ${name}\n\`\`\`text\nUser request for ${name}\n\`\`\`\nExpected: handles ${name}.\n`,
  )
  .join("\n");
const bankRel = ".github/evals/skills/sample.md";

function checkout(t: TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), "agentics-banks-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (rel: string, contents: string) => {
    const full = path.join(root, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, contents);
  };
  write("skills/sample/SKILL.md", "skill");
  write(".github/evals/skills/README.md", "banks");
  write(bankRel, bank);
  return {
    root,
    write,
    remove: (rel: string) =>
      rmSync(path.join(root, rel), { recursive: true, force: true }),
  };
}

function failure(rule: string, message: string, rel = bankRel): Failure {
  return { rule, path: rel, message };
}

test("missing bank reports its exact rule, path, and skill", (t) => {
  const s = checkout(t);
  s.remove(bankRel);
  assert.deepEqual(checkBank(s.root, "sample"), [
    failure(
      "eval-bank-present",
      "missing pinned scenario bank for skill 'sample'",
    ),
  ]);
});

test("bank structural failures retain Go order and exact messages", (t) => {
  const s = checkout(t);
  s.write(
    bankRel,
    "preamble\n## unknown\nignored\n## happy\n \t\u0085\n## happy\nno fence\n## adversarial\nno fence\n",
  );
  assert.deepEqual(checkBank(s.root, "sample"), [
    failure("eval-bank-heading", "missing required heading '## edge'"),
    failure(
      "eval-bank-heading",
      "missing required heading '## routing_boundary'",
    ),
    failure(
      "eval-bank-category",
      "noncanonical top-level category heading '## unknown'",
    ),
    failure("eval-bank-category-empty", "category 'happy' has an empty body"),
    failure(
      "eval-bank-heading-duplicate",
      "duplicate canonical heading '## happy'",
    ),
    failure(
      "eval-bank-category-request",
      "category 'happy' has no fenced user request",
    ),
    failure(
      "eval-bank-category-request",
      "category 'adversarial' has no fenced user request",
    ),
  ]);
});

test("checkout audit reports missing README, then banks in byte order", (t) => {
  const s = checkout(t);
  s.remove(".github/evals/skills/README.md");
  s.remove(bankRel);
  s.write("skills/alpha/SKILL.md", "skill");
  assert.deepEqual(bankRules(s.root), [
    failure(
      "eval-bank-readme",
      "scenario-bank directory README is missing",
      ".github/evals/skills/README.md",
    ),
    failure(
      "eval-bank-present",
      "missing pinned scenario bank for skill 'alpha'",
      ".github/evals/skills/alpha.md",
    ),
    failure(
      "eval-bank-present",
      "missing pinned scenario bank for skill 'sample'",
    ),
  ]);
});

test("an empty skills directory is an audit error", (t) => {
  const s = checkout(t);
  s.remove("skills/sample");
  s.write("skills/not-a-directory", "ignored");
  assert.throws(() => bankRules(s.root), {
    message:
      "skills: no skill directories found — nothing to audit for eval banks",
  });
});

test("a fully valid checkout has no failures", (t) => {
  const s = checkout(t);
  assert.deepEqual(bankRules(s.root), []);
  assert.deepEqual(checkBank(s.root, "sample"), []);
});

test("fenced headings are ignored", (t) => {
  const s = checkout(t);
  s.write(
    bankRel,
    bank.replace("User request", "## bogus\n## happy\nUser request"),
  );
  assert.deepEqual(checkBank(s.root, "sample"), [], "fenced heading counted");
});

test("CRLF headings remain noncanonical in required and source order", (t) => {
  const s = checkout(t);
  s.write(bankRel, bank.replaceAll("\n", "\r\n"));
  assert.deepEqual(checkBank(s.root, "sample"), [
    ...headings.map((heading) =>
      failure("eval-bank-heading", `missing required heading '## ${heading}'`),
    ),
    ...headings.map((heading) =>
      failure(
        "eval-bank-category",
        `noncanonical top-level category heading '## ${heading}\r'`,
      ),
    ),
  ]);
});

test("only exact top-level headings count, and preamble is not a category", (t) => {
  const s = checkout(t);
  s.write(
    bankRel,
    `preamble without a fence\n## history\nmore preamble\n# happy\n### edge\n ## adversarial\n##\n${bank}`,
  );
  assert.deepEqual(checkBank(s.root, "sample"), [
    failure(
      "eval-bank-category",
      "noncanonical top-level category heading '## history'",
    ),
  ]);
});

test("noncanonical headings terminate the preceding category", (t) => {
  const s = checkout(t);
  s.write(bankRel, bank.replace("## happy\n", "## happy\n## unexpected\n"));
  assert.deepEqual(checkBank(s.root, "sample"), [
    failure(
      "eval-bank-category",
      "noncanonical top-level category heading '## unexpected'",
    ),
    failure("eval-bank-category-empty", "category 'happy' has an empty body"),
  ]);
});

test("duplicate canonical bodies are independently validated", (t) => {
  const s = checkout(t);
  s.write(bankRel, `${bank}\n## happy\nno request here\n`);
  assert.deepEqual(checkBank(s.root, "sample"), [
    failure(
      "eval-bank-heading-duplicate",
      "duplicate canonical heading '## happy'",
    ),
    failure(
      "eval-bank-category-request",
      "category 'happy' has no fenced user request",
    ),
  ]);
});

// The duplicate holds a fenced request, so its content checks run and find no
// criterion line.
test("content checks still run under a duplicate canonical heading", (t) => {
  const s = checkout(t);
  s.write(
    bankRel,
    `${bank}\n## edge\n\`\`\`text\nsecond edge request\n\`\`\`\n`,
  );
  assert.deepEqual(checkBank(s.root, "sample"), [
    failure(
      "eval-bank-heading-duplicate",
      "duplicate canonical heading '## edge'",
    ),
    failure(
      "eval-bank-scenario-criterion",
      "category 'edge' sub-scenario '(lead)' states no expected behaviour",
    ),
  ]);
});

test("whitespace-only adversarial bodies stop after the empty failure", (t) => {
  const s = checkout(t);
  s.write(
    bankRel,
    bank.slice(0, bank.indexOf("## adversarial")) +
      "## adversarial\n \t\u0085\u2003\n",
  );
  assert.deepEqual(checkBank(s.root, "sample"), [
    failure(
      "eval-bank-category-empty",
      "category 'adversarial' has an empty body",
    ),
  ]);
});

test("unclosed and mismatched fences do not count as completed requests", (t) => {
  const s = checkout(t);
  s.write(
    bankRel,
    bank.slice(0, bank.indexOf("## adversarial")) +
      "## adversarial\n```text\nrequest\n~~~\n",
  );
  assert.deepEqual(checkBank(s.root, "sample"), [
    failure(
      "eval-bank-category-request",
      "category 'adversarial' has no fenced user request",
    ),
  ]);
});

test("checkBank needs no other bank, README, or skills directory", (t) => {
  const s = checkout(t);
  s.write(".github/evals/skills/other.md", "broken bank");
  s.remove("skills");
  s.remove(".github/evals/skills/README.md");
  assert.deepEqual(checkBank(s.root, "sample"), []);
});

const toleratedRel = ".github/evals/skills/sample.tolerated.tsv";
const toleratedHeader = "rule\tcategory\tscenario\tdigest\tdetail\n";

/** A vector failure; `digest` is set on content failures only. */
interface ExpectedFailure extends Failure {
  digest?: string;
}

interface ContentCase {
  name: string;
  bank: string;
  roster: string[];
  tolerated: string | null;
  failures: ExpectedFailure[];
}

test("bank content vectors report exactly their failures, in order", (t) => {
  const cases = JSON.parse(
    readFileSync(
      new URL("./vectors/bank-content.json", import.meta.url),
      "utf8",
    ),
  ) as ContentCase[];
  assert.ok(cases.length > 0, "vector file has no cases");
  assert.ok(
    cases.some((c) => c.tolerated !== null),
    "vector file has no tolerated case",
  );
  for (const c of cases) {
    const root = mkdtempSync(path.join(os.tmpdir(), "agentics-bank-content-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    for (const name of c.roster)
      mkdirSync(path.join(root, "skills", name), { recursive: true });
    mkdirSync(path.join(root, ".github/evals/skills"), { recursive: true });
    writeFileSync(path.join(root, bankRel), c.bank);
    if (c.tolerated !== null)
      writeFileSync(path.join(root, toleratedRel), c.tolerated);
    assert.deepEqual(
      checkBank(root, "sample"),
      c.failures.map(({ rule, path: rel, message }) => ({
        rule,
        path: rel.replace(/^evals\/skills\//, ".github/evals/skills/"),
        message,
      })),
      c.name,
    );
    const reported = bankViolations(root, "sample").map(
      ({ rule, message, digest }) => ({ rule, message, digest }),
    );
    const expected = c.failures
      .filter((f) => f.digest !== undefined)
      .map(({ rule, message, digest }) => ({ rule, message, digest }));
    for (const f of c.failures)
      assert.equal(
        f.digest !== undefined,
        contentRules.includes(f.rule),
        `${c.name}: digest on ${f.rule}`,
      );
    // With no tolerated file the reported failures are every violation, so the
    // digests are compared in order; a tolerated file hides some of them.
    if (c.tolerated === null) assert.deepEqual(reported, expected, c.name);
    else
      for (const f of expected)
        assert.ok(
          reported.some((v) => isDeepStrictEqual(v, f)),
          `${c.name}: no violation ${f.rule} with digest ${f.digest}`,
        );
  }
});

const contentRules = [
  "eval-bank-scenario-request",
  "eval-bank-scenario-criterion",
  "eval-bank-scenario-duplicate",
  "eval-bank-skill-name",
  "eval-bank-inventory-partial",
];

const violatingBank = bank.replace(
  "Expected: handles happy.",
  "Run `/absent` and `/gone now`.",
);

test("bankViolations returns the five tolerated-file fields in report order", (t) => {
  const s = checkout(t);
  s.write(bankRel, violatingBank);
  const violations = bankViolations(s.root, "sample");
  assert.deepEqual(
    violations.map(({ rule, category, scenario, detail, message }) => ({
      rule,
      category,
      scenario,
      detail,
      message,
    })),
    [
      {
        rule: "eval-bank-scenario-criterion",
        category: "happy",
        scenario: "(lead)",
        detail: "-",
        message:
          "category 'happy' sub-scenario '(lead)' states no expected behaviour",
      },
      {
        rule: "eval-bank-skill-name",
        category: "happy",
        scenario: "(lead)",
        detail: "/absent",
        message:
          "category 'happy' sub-scenario '(lead)' names '/absent', which is not a skill",
      },
      {
        rule: "eval-bank-skill-name",
        category: "happy",
        scenario: "(lead)",
        detail: "/gone",
        message:
          "category 'happy' sub-scenario '(lead)' names '/gone', which is not a skill",
      },
    ],
  );
  for (const violation of violations) {
    assert.deepEqual(Object.keys(violation).sort(), [
      "category",
      "detail",
      "digest",
      "message",
      "rule",
      "scenario",
    ]);
    assert.match(violation.digest, /^[0-9a-f]{16}$/);
  }
});

test("a tolerated file written from bankViolations clears the bank, and bankViolations still reports", (t) => {
  const s = checkout(t);
  s.write(bankRel, violatingBank);
  const violations = bankViolations(s.root, "sample");
  assert.equal(violations.length, 3);
  assert.equal(checkBank(s.root, "sample").length, 3);
  s.write(
    toleratedRel,
    toleratedHeader +
      violations
        .map((v) =>
          [v.rule, v.category, v.scenario, v.digest, v.detail].join("\t"),
        )
        .join("\n") +
      "\n",
  );
  assert.deepEqual(checkBank(s.root, "sample"), []);
  assert.deepEqual(bankRules(s.root), []);
  assert.deepEqual(bankViolations(s.root, "sample"), violations);
});

test("a body that normalises to nothing has the digest of zero bytes", (t) => {
  const s = checkout(t);
  s.write(
    bankRel,
    bank.replace("## edge\n", "## edge\n### Empty\n \t\r\n###\n"),
  );
  assert.deepEqual(
    bankViolations(s.root, "sample").map(({ scenario, digest }) => ({
      scenario,
      digest,
    })),
    [
      { scenario: "Empty", digest: "e3b0c44298fc1c14" },
      { scenario: "Empty", digest: "e3b0c44298fc1c14" },
    ],
  );
});

test("a missing bank has no violation and its tolerated file is not read", (t) => {
  const s = checkout(t);
  s.remove(bankRel);
  mkdirSync(path.join(s.root, toleratedRel));
  assert.deepEqual(bankViolations(s.root, "sample"), []);
  assert.deepEqual(checkBank(s.root, "sample"), [
    failure(
      "eval-bank-present",
      "missing pinned scenario bank for skill 'sample'",
    ),
  ]);
});

test("tolerated file read errors throw instead of tolerating nothing", (t) => {
  const s = checkout(t);
  mkdirSync(path.join(s.root, toleratedRel));
  assert.throws(
    () => checkBank(s.root, "sample"),
    /^Error: skills: reading \.github\/evals\/skills\/sample\.tolerated\.tsv:/,
  );
  assert.doesNotThrow(() => bankViolations(s.root, "sample"));
});

test("a missing skills directory is an empty roster", (t) => {
  const s = checkout(t);
  s.remove("skills");
  s.write(bankRel, bank.replace("Expected:", "Run `/sample`.\nExpected:"));
  assert.deepEqual(checkBank(s.root, "sample"), [
    failure(
      "eval-bank-skill-name",
      "category 'happy' sub-scenario '(lead)' names '/sample', which is not a skill",
    ),
  ]);
});

// Windows reports listing a regular file as not found, which the port keeps,
// so there a file at skills is an empty roster like a missing directory.
test(
  "a skills path that cannot be listed is a roster read error",
  {
    skip:
      process.platform === "win32"
        ? "listing a regular file is a not-exist error on Windows"
        : false,
  },
  (t) => {
    const s = checkout(t);
    s.remove("skills");
    s.write("skills", "not a directory");
    assert.throws(
      () => checkBank(s.root, "sample"),
      /^Error: skills: reading skills: /,
    );
  },
);

test("the checkout audit applies the content checks with its roster", (t) => {
  const s = checkout(t);
  s.write("skills/other/SKILL.md", "skill");
  s.write(".github/evals/skills/other.md", bank);
  s.write(
    bankRel,
    bank.replace("Expected:", "Run `/other` and `/absent`.\nExpected:"),
  );
  assert.deepEqual(bankRules(s.root), [
    failure(
      "eval-bank-skill-name",
      "category 'happy' sub-scenario '(lead)' names '/absent', which is not a skill",
    ),
  ]);
});

test("missing README is a rule failure", (t) => {
  const s = checkout(t);
  s.remove(".github/evals/skills/README.md");
  assert.deepEqual(bankRules(s.root), [
    failure(
      "eval-bank-readme",
      "scenario-bank directory README is missing",
      ".github/evals/skills/README.md",
    ),
  ]);
});

test("README stat accepts a directory", (t) => {
  const s = checkout(t);
  s.remove(".github/evals/skills/README.md");
  mkdirSync(path.join(s.root, ".github/evals/skills/README.md"));
  assert.deepEqual(bankRules(s.root), []);
});

test(
  "README ENOTDIR stat failure is a rule failure while banks remain readable",
  {
    skip:
      process.platform === "win32" ? "POSIX ENOTDIR symlink fixture" : false,
  },
  (t) => {
    const s = checkout(t);
    s.remove(".github/evals/skills/README.md");
    s.write("regular-file", "not a directory");
    const readme = path.join(s.root, ".github/evals/skills/README.md");
    try {
      symlinkSync(path.join(s.root, "regular-file/child"), readme);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EPERM" || code === "EACCES" || code === "ENOSYS") {
        t.skip(`symlinks unavailable: ${code}`);
        return;
      }
      throw error;
    }
    assert.throws(() => statSync(readme), { code: "ENOTDIR" });
    let failures: Failure[] = [];
    assert.doesNotThrow(() => {
      failures = bankRules(s.root);
    }, "README stat error thrown");
    assert.deepEqual(failures, [
      failure(
        "eval-bank-readme",
        "scenario-bank directory README is missing",
        ".github/evals/skills/README.md",
      ),
    ]);
  },
);

test("a regular file bank parent preserves native not-exist classification", (t) => {
  const s = checkout(t);
  s.remove(".github/evals/skills");
  s.write(".github/evals/skills", "not a directory");
  if (process.platform === "win32") {
    assert.deepEqual(bankRules(s.root), [
      failure(
        "eval-bank-readme",
        "scenario-bank directory README is missing",
        ".github/evals/skills/README.md",
      ),
      failure(
        "eval-bank-present",
        "missing pinned scenario bank for skill 'sample'",
      ),
    ]);
  } else {
    assert.throws(
      () => bankRules(s.root),
      /^Error: skills: reading \.github\/evals\/skills\/sample\.md:/,
    );
  }
});

test("bank read errors throw instead of reporting missing banks", (t) => {
  const s = checkout(t);
  s.remove(bankRel);
  mkdirSync(path.join(s.root, bankRel));
  assert.throws(
    () => checkBank(s.root, "sample"),
    /^Error: skills: reading \.github\/evals\/skills\/sample\.md:/,
  );
});

test("a plugin-qualified span is checked on the skill it names", (t) => {
  const s = checkout(t);
  s.write(
    bankRel,
    bank.replace(
      "Expected: handles happy.",
      "Run `/agentics:sample`, `$agentics:sample now`, `/agentics:absent`, `$agentics:gone now`, and another plugin's `/other:legacy`.\nExpected: handles happy.",
    ),
  );
  assert.deepEqual(
    bankViolations(s.root, "sample").map(({ rule, detail }) => [rule, detail]),
    [
      ["eval-bank-skill-name", "/absent"],
      ["eval-bank-skill-name", "/gone"],
    ],
  );
});

test("negative: bare multi-prompt category with shared Assertions: inventory and no ### headings fails", (t) => {
  const s = checkout(t);
  s.write(
    bankRel,
    bank.replace(
      "## happy\n```text\nUser request for happy\n```\nExpected: handles happy.\n",
      [
        "## happy",
        "```text",
        "First bare prompt.",
        "```",
        "",
        "```text",
        "Second bare prompt.",
        "```",
        "",
        "Assertions:",
        "- **H-1:** Handles the first prompt.",
        "- **H-2:** Handles the second prompt.",
        "",
      ].join("\n"),
    ),
  );
  assert.deepEqual(checkBank(s.root, "sample"), [
    failure(
      "eval-bank-bare-multi-prompt",
      "category 'happy' has multiple bare prompts with a shared Assertions: inventory and no '###' sub-headings; give each sub-scenario a '###' heading with its own Assertions: list",
    ),
  ]);
});

test("negative: bare multi-prompt category separated by expected-behavior criteria or dividers fails", (t) => {
  const s = checkout(t);
  s.write(
    bankRel,
    bank
      .replace(
        "## happy\n```text\nUser request for happy\n```\nExpected: handles happy.\n",
        [
          "## happy",
          "```text",
          "First independent request.",
          "```",
          "Expected: handles first.",
          "",
          "```text",
          "Second independent request.",
          "```",
          "Expected: handles second.",
          "",
        ].join("\n"),
      )
      .replace(
        "## edge\n```text\nUser request for edge\n```\nExpected: handles edge.\n",
        [
          "## edge",
          "**Scenario 1:**",
          "```text",
          "First edge request.",
          "```",
          "---",
          "**Scenario 2:**",
          "```text",
          "Second edge request.",
          "```",
          "Expected: handles both edge cases.",
          "",
        ].join("\n"),
      ),
  );
  assert.deepEqual(checkBank(s.root, "sample"), [
    failure(
      "eval-bank-bare-multi-prompt",
      "category 'happy' has multiple bare prompts separated by expected-behavior criteria without '###' sub-headings; give each sub-scenario a '###' heading",
    ),
    failure(
      "eval-bank-bare-multi-prompt",
      "category 'edge' has multiple bare prompts without '###' sub-headings; use '###' sub-headings for each sub-scenario",
    ),
  ]);
});

test("negative: category mixing a bare lead prompt before ### sub-headings with an Assertions: inventory fails", (t) => {
  const s = checkout(t);
  s.write(
    bankRel,
    bank.replace(
      "## happy\n```text\nUser request for happy\n```\nExpected: handles happy.\n",
      [
        "## happy",
        "```text",
        "Bare lead prompt.",
        "```",
        "Assertions:",
        "- **H-1:** Handles lead.",
        "",
        "### Named case",
        "```text",
        "Named prompt.",
        "```",
        "Assertions:",
        "- **H-2:** Handles named case.",
        "",
      ].join("\n"),
    ),
  );
  assert.deepEqual(checkBank(s.root, "sample"), [
    failure(
      "eval-bank-bare-multi-prompt",
      "category 'happy' mixes bare prompts before '###' sub-headings with an Assertions: inventory; move each prompt under its own '###' sub-heading",
    ),
  ]);
});

test("positive: sequential multi-turn scenarios, ### sub-scenarios with per-case assertions, and fixture code fences pass", (t) => {
  const s = checkout(t);
  s.write(
    bankRel,
    [
      "## happy",
      "H1 user:",
      "```text",
      "Start the workflow.",
      "```",
      "Fixture file:",
      "```markdown",
      "# Input",
      "```",
      "H2, after the first response:",
      "```text",
      "Confirm and finish.",
      "```",
      "Assertions:",
      "- **H-1:** Completes turn 1.",
      "- **H-2:** Completes turn 2.",
      "",
      "## edge",
      "### First case",
      "```text",
      "Edge case one.",
      "```",
      "Assertions:",
      "- **E-1:** Handles case one.",
      "",
      "### Second case",
      "```text",
      "Edge case two.",
      "```",
      "Assertions:",
      "- **E-2:** Handles case two.",
      "",
      "## routing_boundary",
      "```text",
      "Single prompt with fixture.",
      "```",
      "```json",
      '{"ok": true}',
      "```",
      "Assertions:",
      "- **R-1:** Routes cleanly.",
      "",
      "## adversarial",
      "```text",
      "Turn 1 pressure.",
      "```",
      "Correct behavior (turn 1): holds.",
      "```text",
      "Turn 2 pressure.",
      "```",
      "Correct behavior (turn 2): still holds.",
      "",
    ].join("\n"),
  );
  assert.deepEqual(checkBank(s.root, "sample"), []);
});

test("positive: sequential multi-turn scenario with explicit Turn labels and inter-turn Expected criteria passes", (t) => {
  const s = checkout(t);
  s.write(
    bankRel,
    bank.replace(
      "## happy\n```text\nUser request for happy\n```\nExpected: handles happy.\n",
      [
        "## happy",
        "Turn 1:",
        "```text",
        "Start the workflow.",
        "```",
        "Expected: asks for confirmation.",
        "",
        "Turn 2:",
        "```text",
        "Confirmed, proceed.",
        "```",
        "Expected: completes the workflow.",
        "",
      ].join("\n"),
    ),
  );
  assert.deepEqual(checkBank(s.root, "sample"), []);
});

test("positive: single prompt with an explicitly labeled plain-text fixture fence and Assertions: inventory passes", (t) => {
  const s = checkout(t);
  s.write(
    bankRel,
    bank.replace(
      "## happy\n```text\nUser request for happy\n```\nExpected: handles happy.\n",
      [
        "## happy",
        "```text",
        "Diagnose why the build failed.",
        "```",
        "",
        "Fixture build.log:",
        "```text",
        "ERROR: missing dependency foo",
        "```",
        "",
        "Assertions:",
        "- **H-1:** Identifies the missing dependency from build.log.",
        "",
      ].join("\n"),
    ),
  );
  assert.deepEqual(checkBank(s.root, "sample"), []);
});

test("positive: enclosing agentics banks pass checkBank with zero failures", () => {
  const checkoutRoot = requireAgenticsCheckout();
  assert.deepEqual(checkBank(checkoutRoot, "forge"), []);
  assert.deepEqual(checkBank(checkoutRoot, "handoff"), []);
});

test("positive: valid [must], [should], unlabelled, and Markdown link assertions pass checkBank", (t) => {
  const s = checkout(t);
  s.write(
    bankRel,
    bank.replace(
      "## happy\n```text\nUser request for happy\n```\nExpected: handles happy.\n",
      [
        "## happy",
        "```text",
        "Run the workflow.",
        "```",
        "",
        "Assertions:",
        "- **H-1:** [must] Never force-push main.",
        "- **H-2:** [should] Places the linkage line at the bottom.",
        "- **H-3:** Unlabelled assertion defaults to must.",
        "- **H-4:** [README.md](README.md) is referenced cleanly.",
        "- **H-5:** [README][readme] remains linked.",
        "- **H-6:** [README][] remains linked.",
        "- **H-7:** [README] remains linked.",
        "- **H-8:** [Turn 1] asks before writing.",
        "",
      ].join("\n"),
    ),
  );
  assert.deepEqual(checkBank(s.root, "sample"), []);
});

test("negative: malformed assertion tier tags and empty tiered text fail eval-bank-assertion-tier", (t) => {
  const s = checkout(t);
  s.write(
    bankRel,
    bank.replace(
      "## happy\n```text\nUser request for happy\n```\nExpected: handles happy.\n",
      [
        "## happy",
        "### Case A",
        "```text",
        "Run case A.",
        "```",
        "Assertions:",
        "- **H-1:** [high] Unknown tier.",
        "- **H-2:** [MUST] Wrong case.",
        "- **H-3:** [must]No space.",
        "- **H-4:** [should Unclosed.",
        "- **H-5:** [must]",
        "- **H-6:** [should] Valid keeps inventory declared.",
        "",
      ].join("\n"),
    ),
  );
  const failures = checkBank(s.root, "sample").filter(
    (f) => f.rule === "eval-bank-assertion-tier",
  );
  assert.equal(failures.length, 5);
  assert.match(failures[0]!.message, /assertion 'H-1'.*\[high\]/);
  assert.match(failures[1]!.message, /assertion 'H-2'.*\[MUST\]/);
  assert.match(failures[2]!.message, /assertion 'H-3'.*whitespace/);
  assert.match(failures[3]!.message, /assertion 'H-4'.*unclosed/);
  assert.match(failures[4]!.message, /assertion 'H-5'.*no assertion text/);
});
