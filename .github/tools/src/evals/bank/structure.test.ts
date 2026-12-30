import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import type { ArtifactDeclaration } from "../evidence/bindings.ts";
import { bankArtifactDeclarations } from "../evidence/schema.ts";
import {
  bankAssertionTiers,
  scenarioBankAssertionEntries,
  scenarioBankAssertions,
} from "../evidence/validate.ts";
import {
  bankAssertionSubScenarios,
  bankHasLeadText,
  bankSubScenarios,
} from "../packet/bank.ts";
import { checkBank } from "../rules/banks.ts";
import type { Failure } from "../rules/rules.ts";
import { createSandbox } from "../testing/fixture.ts";
import {
  parseAssertionItem,
  parseAssertionTier,
  scanBank,
  sliceBankScenario,
  sliceBankSubScenarios,
  sliceBankSubScenariosFromScan,
  type CarriageReturns,
} from "./structure.ts";

// Characterization: every bank reader runs over one table of banks, and each
// expected value is what that reader returns or throws today. The readers
// disagree on some rows; the table keeps each disagreement as it is, so a later
// consolidation onto a shared scan can show it changed no reader's answer.

/** A reader's result, or the message of the error it threw. */
type Outcome<T> = T | { throws: string };

interface Row {
  name: string;
  bank: string;
  subScenarios: Outcome<string[]>;
  hasLeadText: Outcome<boolean>;
  assertionSubScenarios: Outcome<Map<string, string[]>>;
  assertions: Outcome<Map<string, string> | null>;
  assertionsPerSubScenario: Outcome<Map<string, string> | null>;
  artifacts: Outcome<ArtifactDeclaration[] | null>;
  rules: Failure[];
}

const scenario = "happy";
const bankRel = ".github/evals/skills/sample.md";
const fence = "```";

function failure(rule: string, message: string): Failure {
  return { rule, path: bankRel, message };
}

const missingOtherHeadings = [
  failure("eval-bank-heading", "missing required heading '## edge'"),
  failure(
    "eval-bank-heading",
    "missing required heading '## routing_boundary'",
  ),
  failure("eval-bank-heading", "missing required heading '## adversarial'"),
];
const noCategoryRequest = failure(
  "eval-bank-category-request",
  "category 'happy' has no fenced user request",
);

const rows: Row[] = [
  {
    name: "carriage returns on the section heading",
    bank: "## happy\r\r\n### A\r\nAssertions:\r\n- **a:** one\r\n",
    subScenarios: ["A"],
    hasLeadText: false,
    assertionSubScenarios: new Map([["a", ["s1"]]]),
    assertions: new Map([["a", "one"]]),
    assertionsPerSubScenario: new Map([["a", "one"]]),
    artifacts: null,
    rules: [
      failure("eval-bank-heading", "missing required heading '## happy'"),
      ...missingOtherHeadings,
      failure(
        "eval-bank-category",
        "noncanonical top-level category heading '## happy\r\r'",
      ),
    ],
  },
  {
    name: "a bare sub heading with one carriage return",
    bank: "## happy\nlead\n###\r\nAssertions:\n- **a:** one\n",
    subScenarios: ["(untitled)"],
    hasLeadText: true,
    assertionSubScenarios: new Map([["a", ["s1"]]]),
    assertions: new Map([["a", "one"]]),
    assertionsPerSubScenario: new Map([["a", "one"]]),
    artifacts: null,
    rules: [...missingOtherHeadings, noCategoryRequest],
  },
  {
    name: "a repeated section",
    bank: "## happy\n### A\nAssertions:\n- **a:** one\n## happy\n### B\nAssertions:\n- **b:** two\n",
    subScenarios: ["A", "B"],
    hasLeadText: false,
    assertionSubScenarios: new Map([
      ["a", ["s1"]],
      ["b", ["s2"]],
    ]),
    assertions: { throws: 'observation duplicate bank section "happy"' },
    assertionsPerSubScenario: {
      throws: 'observation duplicate bank section "happy"',
    },
    artifacts: null,
    rules: [
      ...missingOtherHeadings,
      noCategoryRequest,
      failure(
        "eval-bank-heading-duplicate",
        "duplicate canonical heading '## happy'",
      ),
      noCategoryRequest,
    ],
  },
  {
    name: "fenced headings and labels",
    bank: `## happy\n${fence}\n## happy\n### hidden\nAssertions:\n- **x:** hidden\n${fence}\n### A\nAssertions:\n- **a:** one\n`,
    subScenarios: ["A"],
    hasLeadText: true,
    assertionSubScenarios: new Map([["a", ["s1"]]]),
    assertions: new Map([["a", "one"]]),
    assertionsPerSubScenario: new Map([["a", "one"]]),
    artifacts: null,
    rules: [
      ...missingOtherHeadings,
      failure(
        "eval-bank-scenario-criterion",
        "category 'happy' sub-scenario '(lead)' states no expected behaviour",
      ),
      failure(
        "eval-bank-inventory-partial",
        "category 'happy' sub-scenario '(lead)' has no assertion, but the category declares an inventory",
      ),
      failure(
        "eval-bank-scenario-request",
        "category 'happy' sub-scenario 'A' has no fenced user request",
      ),
    ],
  },
  {
    // Every reader skips the fenced x item, and the fence does not end the list.
    name: "a fenced item inside an open Assertions list",
    bank: `## happy\n### A\nAssertions:\n- **a:** one\n${fence}\n- **x:** hidden\n${fence}\n- **b:** two\n`,
    subScenarios: ["A"],
    hasLeadText: false,
    assertionSubScenarios: new Map([
      ["a", ["s1"]],
      ["b", ["s1"]],
    ]),
    assertions: new Map([
      ["a", "one"],
      ["b", "two"],
    ]),
    assertionsPerSubScenario: new Map([
      ["a", "one"],
      ["b", "two"],
    ]),
    artifacts: null,
    rules: missingOtherHeadings,
  },
  {
    // #45: packet and conformance split at a bare ###, evidence does not.
    name: "a bare ### between two lists",
    bank: "## happy\n### first\nAssertions:\n- **a:** one\n###\nAssertions:\n- **b:** two\n",
    subScenarios: ["first", "(untitled)"],
    hasLeadText: false,
    assertionSubScenarios: new Map([
      ["a", ["s1"]],
      ["b", ["s2"]],
    ]),
    assertions: { throws: "observation duplicate Assertions section" },
    assertionsPerSubScenario: {
      throws: "observation duplicate Assertions section",
    },
    artifacts: null,
    rules: [...missingOtherHeadings, noCategoryRequest],
  },
  {
    name: "lead text that is only a fence",
    bank: `## happy\n${fence}\nrequest\n${fence}\n### A\n`,
    subScenarios: ["A"],
    hasLeadText: true,
    assertionSubScenarios: new Map(),
    assertions: null,
    assertionsPerSubScenario: null,
    artifacts: null,
    rules: [
      ...missingOtherHeadings,
      failure(
        "eval-bank-scenario-criterion",
        "category 'happy' sub-scenario '(lead)' states no expected behaviour",
      ),
      failure(
        "eval-bank-scenario-request",
        "category 'happy' sub-scenario 'A' has no fenced user request",
      ),
      failure(
        "eval-bank-scenario-criterion",
        "category 'happy' sub-scenario 'A' states no expected behaviour",
      ),
    ],
  },
  {
    name: "no inventory",
    bank: "## happy\nprose\n",
    subScenarios: [],
    hasLeadText: true,
    assertionSubScenarios: new Map(),
    assertions: null,
    assertionsPerSubScenario: null,
    artifacts: null,
    rules: [...missingOtherHeadings, noCategoryRequest],
  },
  {
    name: "an empty Assertions list",
    bank: "## happy\nAssertions:\n",
    subScenarios: [],
    hasLeadText: true,
    assertionSubScenarios: new Map(),
    assertions: new Map(),
    assertionsPerSubScenario: new Map(),
    artifacts: null,
    rules: [...missingOtherHeadings, noCategoryRequest],
  },
  {
    name: "an empty Artifacts list",
    bank: "## happy\nArtifacts:\n",
    subScenarios: [],
    hasLeadText: true,
    assertionSubScenarios: new Map(),
    assertions: null,
    assertionsPerSubScenario: null,
    artifacts: { throws: 'scenario "happy" entry 1: empty Artifacts list' },
    rules: [...missingOtherHeadings, noCategoryRequest],
  },
  {
    name: "a #### line inside a list",
    bank: "## happy\nAssertions:\n#### note\n- **a:** one\n",
    subScenarios: [],
    hasLeadText: true,
    assertionSubScenarios: new Map([["a", ["s0"]]]),
    assertions: new Map([["a", "one"]]),
    assertionsPerSubScenario: new Map([["a", "one"]]),
    artifacts: null,
    rules: [...missingOtherHeadings, noCategoryRequest],
  },
  {
    name: "prose between two items",
    bank: "## happy\nAssertions:\n- **a:** one\nprose\n- **b:** two\n",
    subScenarios: [],
    hasLeadText: true,
    assertionSubScenarios: new Map([
      ["a", ["s0"]],
      ["b", ["s0"]],
    ]),
    assertions: new Map([
      ["a", "one"],
      ["b", "two"],
    ]),
    assertionsPerSubScenario: new Map([
      ["a", "one"],
      ["b", "two"],
    ]),
    artifacts: null,
    rules: [...missingOtherHeadings, noCategoryRequest],
  },
  {
    // The artifact reader appends the indented label to the entry, but it reads
    // the inventory first, and the inventory counts the label as a second list.
    name: "an indented Assertions: line after an artifact entry",
    bank: "## happy\nAssertions:\n- **a:** one\nArtifacts:\n- **a:** turn 1, source `src/a.txt`, output `outputs/a.txt`\n  Assertions:\n",
    subScenarios: [],
    hasLeadText: true,
    assertionSubScenarios: new Map([["a", ["s0"]]]),
    assertions: { throws: "observation duplicate Assertions section" },
    assertionsPerSubScenario: {
      throws: "observation duplicate Assertions section",
    },
    artifacts: {
      throws:
        'scenario "happy" entry 1: observation duplicate Assertions section',
    },
    rules: [...missingOtherHeadings, noCategoryRequest],
  },
  {
    name: "an indented continuation after an artifact entry",
    bank: "## happy\nAssertions:\n- **a:** one\nArtifacts:\n- **a:** turn 1, source `src/a.txt`, output `outputs/a.txt`\n  note\n",
    subScenarios: [],
    hasLeadText: true,
    assertionSubScenarios: new Map([["a", ["s0"]]]),
    assertions: new Map([["a", "one"]]),
    assertionsPerSubScenario: new Map([["a", "one"]]),
    artifacts: {
      throws:
        'scenario "happy" entry 1: want - **<assertion id>:** turn 1, source `<path>`, output `<path>`',
    },
    rules: [...missingOtherHeadings, noCategoryRequest],
  },
  {
    name: "a valid artifact entry",
    bank: "## happy\nAssertions:\n- **a:** one\nArtifacts:\n- **a:** turn 1, source `src/a.txt`, output `outputs/a.txt`\n",
    subScenarios: [],
    hasLeadText: true,
    assertionSubScenarios: new Map([["a", ["s0"]]]),
    assertions: new Map([["a", "one"]]),
    assertionsPerSubScenario: new Map([["a", "one"]]),
    artifacts: [
      {
        turn: 1,
        source: "src/a.txt",
        path: "outputs/a.txt",
        assertion_id: "a",
      },
    ],
    rules: [...missingOtherHeadings, noCategoryRequest],
  },
];

function outcome<T>(read: () => T): Outcome<T> {
  try {
    return read();
  } catch (error) {
    return { throws: (error as Error).message };
  }
}

for (const row of rows) {
  test(`every bank reader on ${row.name}`, (t) => {
    const bank = new TextEncoder().encode(row.bank);
    assert.deepEqual(
      outcome(() => bankSubScenarios(bank, scenario)),
      row.subScenarios,
      "bankSubScenarios",
    );
    assert.deepEqual(
      outcome(() => bankHasLeadText(bank, scenario)),
      row.hasLeadText,
      "bankHasLeadText",
    );
    assert.deepEqual(
      outcome(() => bankAssertionSubScenarios(bank, scenario)),
      row.assertionSubScenarios,
      "bankAssertionSubScenarios",
    );
    assert.deepEqual(
      outcome(() => scenarioBankAssertions(bank, scenario, false)),
      row.assertions,
      "scenarioBankAssertions",
    );
    assert.deepEqual(
      outcome(() => scenarioBankAssertions(bank, scenario, true)),
      row.assertionsPerSubScenario,
      "scenarioBankAssertions per sub-scenario",
    );
    assert.deepEqual(
      outcome(() => bankArtifactDeclarations(bank, scenario)),
      row.artifacts,
      "bankArtifactDeclarations",
    );
    const sandbox = createSandbox();
    t.after(() => sandbox.dispose());
    sandbox.write(bankRel, row.bank);
    mkdirSync(path.join(sandbox.root, "skills", "sample"), { recursive: true });
    assert.deepEqual(checkBank(sandbox.root, "sample"), row.rules, "checkBank");
  });
}

// The flat scan the readers will share: line kinds only, no reader policy.

function raws(text: string, carriageReturns: CarriageReturns): string[] {
  return scanBank(text, { carriageReturns }).map((line) => line.raw);
}

test("scanBank handles carriage returns per mode", () => {
  const text = "a\r\r\nb\r\nc\r";
  assert.deepEqual(raws(text, "keep"), ["a\r\r", "b\r", "c\r"]);
  assert.deepEqual(raws(text, "crlf"), ["a\r", "b", "c\r"]);
  assert.deepEqual(raws(text, "all-trailing"), ["a", "b", "c"]);
});

test("scanBank gives one line per line feed, indexed by position", () => {
  const lines = scanBank("x\n\ny\n", { carriageReturns: "keep" });
  assert.deepEqual(
    lines.map((line) => [line.index, line.raw]),
    [
      [0, "x"],
      [1, ""],
      [2, "y"],
      [3, ""],
    ],
  );
});

test("scanBank names a section with the rest of its processed line", () => {
  assert.deepEqual(scanBank("## happy\r", { carriageReturns: "keep" }), [
    { kind: "section", index: 0, raw: "## happy\r", name: "happy\r" },
  ]);
  assert.deepEqual(
    scanBank("## happy\r", { carriageReturns: "all-trailing" }),
    [{ kind: "section", index: 0, raw: "## happy", name: "happy" }],
  );
  assert.deepEqual(scanBank("##  x ", { carriageReturns: "keep" }), [
    { kind: "section", index: 0, raw: "##  x ", name: " x " },
  ]);
});

test("scanBank reads a bare ### with a carriage return by mode", () => {
  const text = "###\r\n";
  assert.equal(scanBank(text, { carriageReturns: "keep" })[0]!.kind, "text");
  for (const carriageReturns of ["crlf", "all-trailing"] as const) {
    assert.deepEqual(scanBank(text, { carriageReturns })[0], {
      kind: "sub",
      index: 0,
      raw: "###",
      title: "",
      bare: true,
    });
  }
});

test("scanBank trims sub titles and marks only ### as bare", () => {
  const lines = scanBank("### \u0085A\n### \n###", { carriageReturns: "keep" });
  assert.deepEqual(
    lines.map((line) =>
      line.kind === "sub" ? [line.title, line.bare] : line.kind,
    ),
    [
      ["A", false],
      ["", false],
      ["", true],
    ],
  );
});

test("scanBank leaves near-headings as text", () => {
  const lines = scanBank("#### note\n###x\n##x\n## \n", {
    carriageReturns: "keep",
  });
  assert.deepEqual(
    lines.map((line) => line.kind),
    ["text", "text", "text", "section", "text"],
  );
});

test("scanBank keeps a label's raw and trimmed text", () => {
  assert.deepEqual(
    scanBank("  Assertions:  \nArtifacts:\nAssertions: x", {
      carriageReturns: "keep",
    }),
    [
      {
        kind: "label",
        index: 0,
        raw: "  Assertions:  ",
        trimmed: "Assertions:",
        label: "Assertions",
      },
      {
        kind: "label",
        index: 1,
        raw: "Artifacts:",
        trimmed: "Artifacts:",
        label: "Artifacts",
      },
      {
        kind: "text",
        index: 2,
        raw: "Assertions: x",
        trimmed: "Assertions: x",
        fenced: false,
        fenceOpened: false,
        fenceClosed: false,
      },
    ],
  );
});

for (const marker of ["```", "~~~"]) {
  test(`scanBank hides structure inside a ${marker} fence`, () => {
    const text = `before\n${marker}\n## happy\n### A\nAssertions:\n${marker}\nafter`;
    const lines = scanBank(text, { carriageReturns: "keep" });
    assert.deepEqual(
      lines.map((line) =>
        line.kind === "text"
          ? [line.fenced, line.fenceOpened, line.fenceClosed]
          : line.kind,
      ),
      [
        [false, false, false],
        [true, true, false],
        [true, false, false],
        [true, false, false],
        [true, false, false],
        [true, false, true],
        [false, false, false],
      ],
    );
  });
}

test("scanBank fences every line after an unclosed fence", () => {
  const lines = scanBank("```\n## happy\n### A\nAssertions:\n", {
    carriageReturns: "keep",
  });
  assert.deepEqual(
    lines.map((line) => line.kind === "text" && line.fenced),
    [true, true, true, true, true],
  );
  assert.deepEqual(
    lines.map((line) => line.kind === "text" && line.fenceClosed),
    [false, false, false, false, false],
  );
});

test("parseAssertionItem splits at the first :** after the prefix", () => {
  assert.deepEqual(parseAssertionItem("- **a:** one"), {
    id: "a",
    text: "one",
  });
  assert.deepEqual(parseAssertionItem("- ** :** text"), {
    id: "",
    text: "text",
  });
  assert.deepEqual(parseAssertionItem("- **a:** "), { id: "a", text: "" });
  assert.deepEqual(parseAssertionItem("- **a:** b:** c"), {
    id: "a",
    text: "b:** c",
  });
  assert.equal(parseAssertionItem("- **a** text"), null);
  assert.equal(parseAssertionItem("* **a:** one"), null);
});

test("sliceBankScenario keeps preamble and only the selected scenario section", () => {
  const bank = [
    "# Pinned eval scenarios: demo",
    "",
    "### Execution and evidence contract",
    "Follow the contract.",
    "",
    "## happy",
    "Lead happy.",
    "### Sub A",
    "Assertions:",
    "- **H-1:** Happy assertion.",
    "Artifacts:",
    "- **H-1:** turn 1, source `in.txt`, output `outputs/out.txt`",
    "",
    "## edge",
    "Edge body.",
    "```md",
    "## adversarial",
    "fenced heading inside edge",
    "```",
    "After fence in edge.",
    "",
    "## adversarial",
    "Adversarial body.",
    "",
  ].join("\n");

  const happy = sliceBankScenario(bank, "happy");
  assert.ok(happy !== null);
  assert.ok(happy.includes("# Pinned eval scenarios: demo"));
  assert.ok(happy.includes("### Execution and evidence contract"));
  assert.ok(happy.includes("## happy"));
  assert.ok(happy.includes("### Sub A"));
  assert.ok(happy.includes("- **H-1:** Happy assertion."));
  assert.ok(happy.includes("Artifacts:"));
  assert.ok(!happy.includes("## edge"));
  assert.ok(!happy.includes("Adversarial body."));

  // Every bank parser produces identical results on the sliced bank as on the full bank.
  const fullBytes = Buffer.from(bank);
  const happyBytes = Buffer.from(happy);
  assert.deepEqual(
    bankSubScenarios(happyBytes, "happy"),
    bankSubScenarios(fullBytes, "happy"),
  );
  assert.equal(
    bankHasLeadText(happyBytes, "happy"),
    bankHasLeadText(fullBytes, "happy"),
  );
  assert.deepEqual(
    bankAssertionSubScenarios(happyBytes, "happy"),
    bankAssertionSubScenarios(fullBytes, "happy"),
  );
  assert.deepEqual(
    scenarioBankAssertions(happyBytes, "happy", true),
    scenarioBankAssertions(fullBytes, "happy", true),
  );
  assert.deepEqual(
    bankArtifactDeclarations(happyBytes, "happy"),
    bankArtifactDeclarations(fullBytes, "happy"),
  );

  // Fenced ## heading inside edge stays inside edge and does not split it.
  const edge = sliceBankScenario(bank, "edge");
  assert.ok(edge !== null);
  assert.ok(edge.includes("## edge"));
  assert.ok(edge.includes("fenced heading inside edge"));
  assert.ok(edge.includes("After fence in edge."));
  assert.ok(!edge.includes("## happy"));
  assert.ok(!edge.includes("Adversarial body."));

  // Last section keeps preamble + adversarial only.
  const adv = sliceBankScenario(bank, "adversarial");
  assert.ok(adv !== null);
  assert.ok(adv.includes("### Execution and evidence contract"));
  assert.ok(adv.includes("Adversarial body."));
  assert.ok(!adv.includes("Lead happy."));
  assert.ok(!adv.includes("fenced heading inside edge"));
});

test("sliceBankScenario preserves CRLF and single-section banks verbatim", () => {
  const crlf = "# Bank\r\n\r\n## happy\r\nBody\r\n\r\n## edge\r\nOther\r\n";
  assert.equal(
    sliceBankScenario(crlf, "happy"),
    "# Bank\r\n\r\n## happy\r\nBody\r\n\r\n",
  );
  assert.equal(
    sliceBankScenario(crlf, "edge"),
    "# Bank\r\n\r\n## edge\r\nOther\r\n",
  );
  const single = "# Bank\n\n## happy\nOnly section.\n";
  assert.equal(sliceBankScenario(single, "happy"), single);
});

test("negative: sliceBankScenario returns null when scenario is missing, blank, or only fenced", () => {
  const bank = "# Bank\n\n```md\n## happy\n```\n\n## edge\nEdge.\n";
  assert.equal(sliceBankScenario(bank, "happy"), null);
  assert.equal(sliceBankScenario(bank, "missing"), null);
  assert.equal(sliceBankScenario(bank, ""), null);
  assert.equal(sliceBankScenario(bank, "   "), null);
});

test("sliceBankSubScenarios splits large headings while preserving preamble, lead text, CRLF, and original 1-based indices", () => {
  const subs = Array.from({ length: 10 }, (_, i) => {
    const n = i + 1;
    return [
      `### Case ${n}`,
      "```text",
      `Prompt ${n}`,
      "```",
      "Assertions:",
      `- **H-${n}a:** First assertion for case ${n}.`,
      `- **H-${n}b:** Second assertion for case ${n}.`,
      "",
    ].join("\r\n");
  });
  const bank = [
    "# Pinned eval scenarios: large",
    "",
    "Shared bank preamble.",
    "",
    "## happy",
    "Shared category lead context.",
    "",
    ...subs,
    "## edge",
    "### Edge 1",
    "Assertions:",
    "- **E-1:** Edge assertion.",
    "",
  ].join("\r\n");

  const chunks = sliceBankSubScenarios(bank, "happy", 4);
  assert.ok(chunks !== null);
  assert.equal(chunks.length, 3);
  assert.deepEqual(
    chunks.map((c) => [
      c.chunkIndex,
      c.chunkCount,
      c.includesLeadSlot,
      c.subScenarios.map((s) => [s.index, s.title]),
    ]),
    [
      [
        1,
        3,
        true,
        [
          [1, "Case 1"],
          [2, "Case 2"],
          [3, "Case 3"],
          [4, "Case 4"],
        ],
      ],
      [
        2,
        3,
        false,
        [
          [5, "Case 5"],
          [6, "Case 6"],
          [7, "Case 7"],
          [8, "Case 8"],
        ],
      ],
      [
        3,
        3,
        false,
        [
          [9, "Case 9"],
          [10, "Case 10"],
        ],
      ],
    ],
  );

  // Every chunk preserves preamble, category lead text, CRLF endings, and omits other scenarios.
  const fullInventory = scenarioBankAssertions(
    Buffer.from(bank),
    "happy",
    true,
  )!;
  const unionInventory = new Map<string, string>();
  for (const chunk of chunks) {
    assert.ok(chunk.bankText.includes("# Pinned eval scenarios: large\r\n"));
    assert.ok(chunk.bankText.includes("Shared bank preamble.\r\n"));
    assert.ok(chunk.bankText.includes("## happy\r\n"));
    assert.ok(chunk.bankText.includes("Shared category lead context.\r\n"));
    assert.ok(!chunk.bankText.includes("## edge"));
    const chunkInventory = scenarioBankAssertions(
      Buffer.from(chunk.bankText),
      "happy",
      true,
    )!;
    assert.equal(chunkInventory.size, chunk.subScenarios.length * 2);
    for (const [id, text] of chunkInventory) {
      assert.equal(unionInventory.has(id), false, `duplicate assertion ${id}`);
      unionInventory.set(id, text);
    }
  }
  assert.deepEqual(unionInventory, fullInventory);
});

test("sliceBankSubScenarios keeps lead Assertions only in chunk 1 so lead assertions are never duplicated", () => {
  const bank = [
    "# Bank",
    "",
    "## happy",
    "Shared setup line.",
    "Assertions:",
    "- **LEAD-1:** Lead check.",
    "",
    "### First",
    "Assertions:",
    "- **S-1:** First check.",
    "### Second",
    "Assertions:",
    "- **S-2:** Second check.",
    "### Third",
    "Assertions:",
    "- **S-3:** Third check.",
    "",
  ].join("\n");

  const chunks = sliceBankSubScenarios(bank, "happy", 2);
  assert.ok(chunks !== null);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0]!.includesLeadSlot, true);
  assert.equal(chunks[1]!.includesLeadSlot, false);
  assert.ok(chunks[0]!.bankText.includes("Shared setup line."));
  assert.ok(chunks[1]!.bankText.includes("Shared setup line."));
  assert.ok(chunks[0]!.bankText.includes("LEAD-1"));
  assert.ok(!chunks[1]!.bankText.includes("LEAD-1"));
  assert.deepEqual(
    [
      ...scenarioBankAssertions(
        Buffer.from(chunks[0]!.bankText),
        "happy",
        true,
      )!.keys(),
    ],
    ["LEAD-1", "S-1", "S-2"],
  );
  assert.deepEqual(
    [
      ...scenarioBankAssertions(
        Buffer.from(chunks[1]!.bankText),
        "happy",
        true,
      )!.keys(),
    ],
    ["S-3"],
  );
});

test("negative: sliceBankSubScenarios returns null when chunking should not activate", () => {
  const fourSubs = [
    "# Bank",
    "## happy",
    "### A",
    "### B",
    "### C",
    "### D",
    "",
  ].join("\n");
  const fiveSubs = `${fourSubs}### E\n`;
  const noSubs = "# Bank\n## happy\nJust prose.\n";
  const withArtifacts = [
    "# Bank",
    "## happy",
    "### A",
    "Assertions:",
    "- **A-1:** First.",
    "Artifacts:",
    "- **A-1:** turn 1, source `src/a.txt`, output `outputs/a.txt`",
    "### B",
    "### C",
    "### D",
    "### E",
    "",
  ].join("\n");
  const fencedSubs = [
    "# Bank",
    "## happy",
    "```md",
    "### Fake 1",
    "### Fake 2",
    "### Fake 3",
    "### Fake 4",
    "### Fake 5",
    "```",
    "### Real 1",
    "### Real 2",
    "",
  ].join("\n");

  // Exactly chunkSize (4 <= 4) does not activate.
  assert.equal(sliceBankSubScenarios(fourSubs, "happy", 4), null);
  // Zero sub-scenarios does not activate.
  assert.equal(sliceBankSubScenarios(noSubs, "happy", 4), null);
  // chunkSize <= 0 or non-integer disables chunking.
  assert.equal(sliceBankSubScenarios(fiveSubs, "happy", 0), null);
  assert.equal(sliceBankSubScenarios(fiveSubs, "happy", -2), null);
  assert.equal(sliceBankSubScenarios(fiveSubs, "happy", 2.5), null);
  // Artifacts declaration disables chunking even with > chunkSize sub-scenarios.
  assert.equal(sliceBankSubScenarios(withArtifacts, "happy", 4), null);
  // Fenced ### headings do not count toward chunking threshold.
  assert.equal(sliceBankSubScenarios(fencedSubs, "happy", 4), null);
  // Missing, blank, or duplicate headings return null.
  assert.equal(sliceBankSubScenarios(fiveSubs, "edge", 4), null);
  assert.equal(sliceBankSubScenarios(fiveSubs, " ", 4), null);
  assert.equal(
    sliceBankSubScenarios(`${fiveSubs}\n${fiveSubs}`, "happy", 4),
    null,
  );
});

test("parseAssertionTier parses [must]/[should], defaults unlabelled to must, and preserves Markdown links", () => {
  assert.deepEqual(parseAssertionTier("[must] Never force-push main."), {
    ok: true,
    tier: "must",
    explicit: true,
    text: "Never force-push main.",
  });
  assert.deepEqual(
    parseAssertionTier("[should] Places the linkage line at the bottom."),
    {
      ok: true,
      tier: "should",
      explicit: true,
      text: "Places the linkage line at the bottom.",
    },
  );
  assert.deepEqual(parseAssertionTier("Checks the digest."), {
    ok: true,
    tier: "must",
    explicit: false,
    text: "Checks the digest.",
  });
  assert.deepEqual(parseAssertionTier("must pass"), {
    ok: true,
    tier: "must",
    explicit: false,
    text: "must pass",
  });
  assert.deepEqual(
    parseAssertionTier("[docs/CONTRACT.md](docs/CONTRACT.md) stays valid."),
    {
      ok: true,
      tier: "must",
      explicit: false,
      text: "[docs/CONTRACT.md](docs/CONTRACT.md) stays valid.",
    },
  );
  for (const untagged of [
    "[README][readme] remains linked.",
    "[README][] remains linked.",
    "[README] remains linked.",
    "[must](https://example.com) stays a link.",
    "[must][ref] stays a link.",
    "[1, 2] is emitted verbatim.",
    "[] is returned for empty input.",
    "[ ] checklist item stays unchecked.",
    "[Turn 1] asks before writing.",
    "[high]-priority tasks stay untagged.",
    "[unclosed prose bracket stays untagged",
  ]) {
    assert.deepEqual(
      parseAssertionTier(untagged),
      { ok: true, tier: "must", explicit: false, text: untagged },
      untagged,
    );
  }
  assert.deepEqual(parseAssertionTier("[must]"), {
    ok: true,
    tier: "must",
    explicit: true,
    text: "",
  });
});

test("negative: parseAssertionTier rejects malformed bracketed tier tags", () => {
  for (const [input, pattern] of [
    ["[MUST] Uppercase.", /expected \[must\] or \[should\]/],
    ["[Should] Mixed case.", /expected \[must\] or \[should\]/],
    ["[high] Unknown tier.", /expected \[must\] or \[should\]/],
    ["[critical] Unknown tier.", /expected \[must\] or \[should\]/],
    ["[may] Unknown RFC tier.", /expected \[must\] or \[should\]/],
    ["[tier:high] Explicit tier prefix.", /expected \[must\] or \[should\]/],
    ["[ must ] Padded.", /expected \[must\] or \[should\]/],
    ["[must]Missing space.", /must be followed by whitespace/],
    ["[should]Missing space.", /must be followed by whitespace/],
    ["[must Unclosed tag.", /unclosed "\["/],
    ["[should Unclosed tag.", /unclosed "\["/],
  ] as const) {
    const parsed = parseAssertionTier(input);
    assert.equal(parsed.ok, false, input);
    if (!parsed.ok) assert.match(parsed.error, pattern, input);
  }
});

test("scenarioBankAssertionEntries strips tier tags, appends continuations, and defaults untagged siblings to must", () => {
  const bank = Buffer.from(
    [
      "## happy",
      "Assertions:",
      "- **H-1:** [must] Never force-push",
      "  the main branch.",
      "- **H-2:** [should] Uses a trailing colon.",
      "- **H-3:** Unlabelled defaults to must.",
      "",
    ].join("\n"),
  );
  const entries = scenarioBankAssertionEntries(bank, "happy", true);
  assert.ok(entries !== null);
  assert.deepEqual(
    [...entries],
    [
      [
        "H-1",
        {
          text: "Never force-push the main branch.",
          tier: "must",
          explicitTier: true,
        },
      ],
      [
        "H-2",
        {
          text: "Uses a trailing colon.",
          tier: "should",
          explicitTier: true,
        },
      ],
      [
        "H-3",
        {
          text: "Unlabelled defaults to must.",
          tier: "must",
          explicitTier: false,
        },
      ],
    ],
  );
  assert.deepEqual(
    [...scenarioBankAssertions(bank, "happy", true)!],
    [
      ["H-1", "Never force-push the main branch."],
      ["H-2", "Uses a trailing colon."],
      ["H-3", "Unlabelled defaults to must."],
    ],
  );
  assert.deepEqual(
    [...bankAssertionTiers(entries)!],
    [
      ["H-1", "must"],
      ["H-2", "should"],
      ["H-3", "must"],
    ],
  );

  const untagged = Buffer.from(
    "## happy\nAssertions:\n- **H-1:** Plain assertion.\n",
  );
  assert.equal(
    bankAssertionTiers(scenarioBankAssertionEntries(untagged, "happy", true)),
    null,
  );
});

test("negative: scenarioBankAssertionEntries rejects malformed tier tags and empty text after a tier tag", () => {
  for (const [line, pattern] of [
    [
      "- **H-1:** [high] Unknown tier.",
      /observation malformed bank assertion: malformed assertion tier tag "\[high\]"/,
    ],
    [
      "- **H-1:** [MUST] Uppercase.",
      /observation malformed bank assertion: malformed assertion tier tag "\[MUST\]"/,
    ],
    [
      "- **H-1:** [must]No space.",
      /observation malformed bank assertion: malformed assertion tier tag "\[must\]"/,
    ],
    [
      "- **H-1:** [should Unclosed.",
      /observation malformed bank assertion: malformed assertion tier tag: unclosed/,
    ],
    ["- **H-1:** [must]", /^observation malformed bank assertion$/],
    ["- **H-1:** [should]   ", /^observation malformed bank assertion$/],
  ] as const) {
    const bank = Buffer.from(`## happy\nAssertions:\n${line}\n`);
    assert.throws(
      () => scenarioBankAssertionEntries(bank, "happy", true),
      { message: pattern },
      line,
    );
  }
});

test("structure: scanBank Workspace label, embedded CR, parseAssertionItem empty id, and parseAssertionTier anchor/spacing edge cases", () => {
  // Workspace label classification and embedded CR preservation in all-trailing mode.
  assert.deepEqual(
    scanBank("  Workspace:  \nArtifacts:\na\rb\r\r\n", {
      carriageReturns: "all-trailing",
    }),
    [
      {
        kind: "label",
        index: 0,
        raw: "  Workspace:  ",
        trimmed: "Workspace:",
        label: "Workspace",
      },
      {
        kind: "label",
        index: 1,
        raw: "Artifacts:",
        trimmed: "Artifacts:",
        label: "Artifacts",
      },
      {
        kind: "text",
        index: 2,
        raw: "a\rb",
        trimmed: "a\rb",
        fenced: false,
        fenceOpened: false,
        fenceClosed: false,
      },
      {
        kind: "text",
        index: 3,
        raw: "",
        trimmed: "",
        fenced: false,
        fenceOpened: false,
        fenceClosed: false,
      },
    ],
  );

  // Empty id directly before :** (split === 0) must not be rejected.
  assert.deepEqual(parseAssertionItem("- **:** body"), {
    id: "",
    text: "body",
  });

  // Tier tag followed by a Markdown link later on the line must still parse as explicit tier.
  assert.deepEqual(
    parseAssertionTier("[must] see [link](https://example.com)"),
    {
      ok: true,
      tier: "must",
      explicit: true,
      text: "see [link](https://example.com)",
    },
  );
  // Unanchored tier/severity or non-space between [ and must stay untagged; padded unclosed or bare malformed tier reject.
  for (const untagged of [
    "[foo tier:1] Not a tier.",
    "[tierx:1] Not a tier.",
    "[xmust unclosed",
    "prefix [must unclosed",
  ]) {
    assert.deepEqual(
      parseAssertionTier(untagged),
      { ok: true, tier: "must", explicit: false, text: untagged },
      untagged,
    );
  }
  for (const malformed of [
    "[high]",
    "[severity: high] Bad.",
    "[severity:high] Bad.",
    "[ must unclosed",
  ]) {
    assert.equal(parseAssertionTier(malformed).ok, false, malformed);
  }
});

test("structure: sliceBankScenario and sliceBankSubScenariosFromScan handle empty preamble, Workspace labels, blank leads, and double Assertions", () => {
  // No preamble before first section (start === end === 0) and trailing double CR on heading.
  assert.equal(
    sliceBankScenario("## happy\r\r\nBody\r\n## edge\r\nOther\r\n", "happy"),
    "## happy\r\r\nBody\r\n",
  );

  // Workspace label disables chunking, and Artifacts/prose in an earlier section do not bleed into target section.
  const withWorkspace = "## happy\nWorkspace:\n- path\n### A\n### B\n### C\n";
  assert.equal(sliceBankSubScenarios(withWorkspace, "happy", 2), null);

  const afterPrevArtifacts =
    "## prev\nArtifacts:\n## happy\n\n   \n### A\n### B\n### C\n";
  const blankLeadChunks = sliceBankSubScenarios(afterPrevArtifacts, "happy", 2);
  assert.ok(blankLeadChunks !== null);
  assert.equal(blankLeadChunks[0]!.includesLeadSlot, false);
  assert.equal(blankLeadChunks[1]!.includesLeadSlot, false);

  // Lead containing ONLY Assertions: (no preceding prose) still sets includesLeadSlot=true, and a second Assertions: keeps the first split point.
  const assertionsOnlyLead = [
    "## happy\r\r",
    "Assertions:",
    "- **L1:** First lead.",
    "Assertions:",
    "- **L2:** Second lead.",
    "### A",
    "### B",
    "### C",
  ].join("\n");
  const leadChunks = sliceBankSubScenarios(assertionsOnlyLead, "happy", 2);
  assert.ok(leadChunks !== null);
  assert.equal(leadChunks[0]!.includesLeadSlot, true);
  assert.ok(leadChunks[0]!.bankText.includes("L1"));
  assert.ok(!leadChunks[1]!.bankText.includes("L1"));
  assert.ok(!leadChunks[1]!.bankText.includes("L2"));

  // Direct sliceBankSubScenariosFromScan rejects invalid chunkSize and blank scenario directly.
  const lines = afterPrevArtifacts.split("\n");
  const scanned = scanBank(afterPrevArtifacts, {
    carriageReturns: "all-trailing",
  });
  assert.equal(sliceBankSubScenariosFromScan(lines, scanned, "happy", 0), null);
  assert.equal(
    sliceBankSubScenariosFromScan(lines, scanned, "happy", -1),
    null,
  );
  assert.equal(
    sliceBankSubScenariosFromScan(lines, scanned, "happy", 1.5),
    null,
  );
  assert.equal(sliceBankSubScenariosFromScan(lines, scanned, "", 2), null);
  assert.equal(sliceBankSubScenariosFromScan(lines, scanned, "   ", 2), null);
});
