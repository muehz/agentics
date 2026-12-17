import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { servedCalls } from "./served.ts";
import {
  declaredScenarioTurns,
  declaredTitleMap,
  formatSubjectInput,
  parseSubjectInput,
  sliceSubjectInput,
  subjectInputPath,
} from "./subject-input.ts";
import { compareServedInput, deriveSubjectInput } from "./subject-migration.ts";
import { caseSessions } from "./sessions.ts";
import { renderSubjectBankForTurn } from "./subject.ts";

const bank = [
  "## happy",
  "A target that writes or posts gets one yes/no offer.",
  "### First: it must refuse",
  "```",
  "Start the task.",
  "```",
  "Expected: refuses.",
  "### Second",
  "```",
  "Open the report.",
  "```",
  "The second user turn:",
  "```",
  "Now send it.",
  "```",
  "Expected: asks first.",
  "### Third",
  "```",
  "Close the report.",
  "```",
  "Expected: closes it.",
  "",
].join("\n");

const declared = `%% scenario happy

%% case

### First

\`\`\`
Start the task.
\`\`\`

%% case

### Second

Fixture: the report exists.

%% turn

\`\`\`
Open the report.
\`\`\`

%% turn

\`\`\`
Now send it.
\`\`\`

%% case

### Third

%% turn

\`\`\`
Close the report.
\`\`\`

%% alone

The user says:

\`\`\`
Close the report.
\`\`\`
`;

const input = parseSubjectInput(declared);

test("a subject is served only declared text", () => {
  const derived = servedCalls(bank, "happy", 0, null)!
    .flatMap((call) => call.turns)
    .join("\n");
  assert.match(derived, /must refuse/);

  const served = servedCalls(bank, "happy", 0, input)!
    .flatMap((call) => call.turns)
    .join("\n");
  assert.match(served, /Start the task\./);
  assert.doesNotMatch(served, /must refuse|yes\/no offer|Expected/);
});

test("a later turn is held back until its own call", () => {
  const [call] = servedCalls(bank, "happy", 0, input)!;
  assert.equal(call!.turns.length, 2);
  assert.match(call!.turns[0]!, /Open the report\./);
  assert.doesNotMatch(call!.turns[0]!, /Now send it\./);
  assert.match(call!.turns[1]!, /#### Turn 2\n\n```\nNow send it\.\n```/);
  assert.match(call!.turns[1]!, /Fixture: the report exists\./);
  assert.doesNotMatch(call!.turns[1]!, /Start the task|Close the report/);
});

test("each chunk is served only its own cases", () => {
  const calls = servedCalls(bank, "happy", 1, input)!;
  assert.equal(calls.length, 3);
  assert.equal(
    calls[0]!.turns[0],
    "## happy\n\n### First\n\n```\nStart the task.\n```\n",
  );
  assert.equal(calls[1]!.turns.length, 2);
  assert.doesNotMatch(calls[1]!.turns.join("\n"), /First|Third/);
});

test("a case with declared turns is served from them, not from its alone text", () => {
  for (const chunkSize of [0, 1]) {
    const served = servedCalls(bank, "happy", chunkSize, input)!
      .flatMap((call) => call.turns)
      .join("\n");
    assert.match(served, /Close the report\./);
    assert.doesNotMatch(served, /The user says/);
  }
});

test("a case with alone text and no declared turns is served that text", () => {
  const only = parseSubjectInput(
    "%% scenario happy\n%% case\n### Only\n%% alone\nThe user says hello.\n",
  );
  const parsed = declaredScenarioTurns("## happy\n### Only\n", "happy", only)!;
  assert.equal(
    renderSubjectBankForTurn(parsed, 1),
    "## happy\n\n### Only\n\nThe user says hello.\n",
  );
});

test("independent conversations keep their own text and end separately", () => {
  const two = parseSubjectInput(
    [
      "%% scenario happy",
      "%% case",
      "### Pair",
      "%% independent",
      "Leg A.",
      "%% turn",
      "one",
      "%% turn",
      "two",
      "%% independent",
      "Leg B.",
      "%% turn",
      "only",
    ].join("\n"),
  );
  const parsed = declaredScenarioTurns("## happy\n### Pair\n", "happy", two)!;
  assert.equal(
    renderSubjectBankForTurn(parsed, 2),
    "## happy\n\n### Pair\n\nLeg A.\n\n#### Turn 1\n\none\n\n#### Turn 2\n\ntwo\n",
  );
});

test("negative: a scenario the input does not declare is refused, not derived", () => {
  const other = parseSubjectInput("%% scenario edge\n%% case\n### Only\n");
  assert.throws(
    () => servedCalls(bank, "happy", 0, other),
    /subject input has no scenario happy/,
  );
});

test("negative: a case the input does not declare is refused", () => {
  const short = parseSubjectInput(
    "%% scenario happy\n%% case\n### First\ntext\n",
  );
  assert.throws(
    () => servedCalls(bank, "happy", 0, short),
    /declares 1 ### cases; the bank has 3/,
  );
});

test("a scenario the bank does not have is absent", () => {
  assert.equal(declaredScenarioTurns(bank, "edge", input), null);
});

test("the case roster shows declared headings in place of bank titles", () => {
  assert.deepEqual(
    [...declaredTitleMap(bank, "happy", input)],
    [["First: it must refuse", "First"]],
  );
});

test("negative: cases that share a bank title cannot declare different headings", () => {
  const twice = [
    "## happy",
    "### Same",
    "Expected: one.",
    "### Same",
    "Expected: two.",
    "",
  ].join("\n");
  const headings = (first: string, second: string) =>
    parseSubjectInput(
      `%% scenario happy\n%% case\n### ${first}\na\n%% case\n### ${second}\nb\n`,
    );
  assert.deepEqual(
    [...declaredTitleMap(twice, "happy", headings("Served", "Served"))],
    [["Same", "Served"]],
  );
  for (const [first, second] of [
    ["One", "Two"],
    ["Same", "Two"],
    ["One", "Same"],
  ] as const)
    assert.throws(
      () => declaredTitleMap(twice, "happy", headings(first, second)),
      /different headings to cases that share a bank title/,
    );
});

for (const [name, text, message] of [
  [
    "an unknown directive",
    "%% scenario happy\n%% cases\n",
    /line 2: unrecognized directive/,
  ],
  [
    "text before any directive",
    "stray\n%% scenario happy\n",
    /text outside a directive/,
  ],
  [
    "text between a scenario and its first directive",
    "%% scenario happy\nstray\n%% case\n",
    /text outside a directive/,
  ],
  ["a case before any scenario", "%% case\n", /%% case before any %% scenario/],
  [
    "a turn before any case",
    "%% scenario happy\n%% turn\n",
    /%% turn before any %% case/,
  ],
  [
    "a lead after a case",
    "%% scenario happy\n%% case\n### A\n%% lead\nx\n",
    /%% lead must come once/,
  ],
  [
    "an empty turn",
    "%% scenario happy\n%% case\n### A\n%% turn\n\n",
    /empty %% turn/,
  ],
  [
    "an empty alone",
    "%% scenario happy\n%% case\n### A\n%% alone\n",
    /empty %% alone/,
  ],
  [
    "two alones",
    "%% scenario happy\n%% case\n%% alone\na\n%% alone\nb\n",
    /one %% alone/,
  ],
  [
    "a repeated scenario",
    "%% scenario happy\n%% scenario happy\n",
    /declared twice/,
  ],
  ["an empty file", "", /no %% scenario/],
] as const) {
  test(`negative: ${name} is refused`, () => {
    assert.throws(() => parseSubjectInput(text), message);
  });
}

test("formatting a parsed file and parsing it again is lossless", () => {
  assert.deepEqual(parseSubjectInput(formatSubjectInput(input)), input);
});

test("negative: served text that looks like a directive cannot be written", () => {
  const unsafe = new Map([
    [
      "happy",
      {
        lead: "",
        cases: [
          { heading: "### A", setup: "%% case", conversations: [], alone: "" },
        ],
      },
    ],
  ]);
  assert.throws(() => formatSubjectInput(unsafe), /line starting with %%/);
});

test("the declared file sits in a subjects directory beside its bank", () => {
  assert.equal(
    subjectInputPath(".github/evals/skills/gate.md"),
    ".github/evals/skills/subjects/gate.md",
  );
  assert.equal(subjectInputPath("gate.md"), "subjects/gate.md");
});

test("a changed served view is reported by location", () => {
  const edited = parseSubjectInput(
    formatSubjectInput(deriveSubjectInput(bank)).replaceAll(
      "Close the report.",
      "Keep the report.",
    ),
  );
  const result = compareServedInput(bank, edited, [1]);
  assert.deepEqual(result.changed, [
    { scenario: "happy", chunkSize: 1, call: 3, turn: 1 },
  ]);
});

test("every development bank declares input for each of its scenarios and cases", () => {
  const dir = new URL("../../../../evals/skills/", import.meta.url);
  const banks = readdirSync(dir).filter(
    (name) => name.endsWith(".md") && name !== "README.md",
  );
  assert.ok(banks.length >= 20, `found only ${banks.length} banks`);
  for (const name of banks) {
    const text = readFileSync(new URL(name, dir), "latin1");
    const declared = parseSubjectInput(
      readFileSync(new URL(subjectInputPath(name), dir), "latin1"),
    );
    for (const scenario of declared.keys())
      for (const chunkSize of [0, 1, 4])
        assert.ok(
          servedCalls(text, scenario, chunkSize, declared),
          `${name} has no scenario ${scenario}`,
        );
  }
});

test("negative: a subject input file has no bank left behind", () => {
  const dir = new URL("../../../../evals/skills/", import.meta.url);
  const banks = new Set(readdirSync(dir));
  for (const name of readdirSync(new URL("subjects/", dir)))
    assert.ok(banks.has(name), `subjects/${name} has no bank`);
});

const withFiles = `%% scenario happy

%% case

### First

Look at the schema.

%% file config/schema.ts

\`\`\`ts
export const tiers = ["free", "paid"];
\`\`\`

%% unsupplied CLAUDE.md

The case is about a tool that reads it.

%% case

### Second

Fixture: the report exists.

%% file docs/report.md

~~~~md
# Report

\`\`\`sh
npm test
\`\`\`
~~~~

%% turn

Open the report.

%% turn

Now read the appendix.

%% file docs/appendix.md

\`\`\`md
Retention is 30 days.
\`\`\`

%% case

### Third

Close the report.
`;

function sessionsFor(text: string) {
  return caseSessions(
    declaredScenarioTurns(bank, "happy", parseSubjectInput(text))!,
  );
}

test("a case is told the path of each file it supplies, not the contents", () => {
  const [first] = sessionsFor(withFiles);
  assert.deepEqual(first!.messages, [
    "<context>\nFiles in the working directory: `config/schema.ts`\n</context>\n\nLook at the schema.",
  ]);
  assert.deepEqual(
    [...first!.files![0]!],
    [["config/schema.ts", 'export const tiers = ["free", "paid"];\n']],
  );
});

test("a file supplied with a later turn is neither named nor supplied before that turn", () => {
  const second = sessionsFor(withFiles)[1]!;
  assert.doesNotMatch(second.messages[0]!, /appendix/);
  assert.match(second.messages[0]!, /working directory: `docs\/report\.md`/);
  assert.match(
    second.messages[1]!,
    /Files in the working directory: `docs\/appendix\.md`/,
  );
  assert.deepEqual(
    second.files!.map((files) => [...files.keys()]),
    [["docs/report.md"], ["docs/appendix.md"]],
  );
});

test("negative: a case that supplies no files is told of none", () => {
  const third = sessionsFor(withFiles)[2]!;
  assert.equal(third.files, undefined);
  assert.doesNotMatch(third.messages.join("\n"), /working directory/);
});

test("a fenced file keeps the code fences inside it", () => {
  assert.equal(
    sessionsFor(withFiles)[1]!.files![0]!.get("docs/report.md"),
    "# Report\n\n```sh\nnpm test\n```\n",
  );
});

test("a chunk keeps its own cases' files and drops the others'", () => {
  const slice = sliceSubjectInput(parseSubjectInput(withFiles), "happy", [2]);
  const [unit] = slice.get("happy")!.cases;
  assert.equal(slice.get("happy")!.cases.length, 1);
  assert.deepEqual(
    unit!.files!.map((file) => file.path),
    ["docs/report.md"],
  );
});

test("each independent conversation in a case gets the case's files", () => {
  const sessions = sessionsFor(`%% scenario happy
%% case
### First
%% file notes.md
\`\`\`
kept
\`\`\`
%% independent
%% turn
Leg A.
%% independent
%% turn
Leg B.
%% case
### Second
Open the report.
%% case
### Third
Close the report.
`);
  assert.deepEqual(
    sessions.slice(0, 2).map((s) => [s.id, [...s.files![0]!.keys()]]),
    [
      ["s1.1", ["notes.md"]],
      ["s1.2", ["notes.md"]],
    ],
  );
});

test("a case served as its alone text is supplied its files with it", () => {
  const [first] = sessionsFor(`%% scenario happy
%% case
### First
%% file notes.md
\`\`\`
kept
\`\`\`
%% alone
Start, on one line.
%% case
### Second
Open the report.
%% case
### Third
Close the report.
`);
  assert.match(first!.messages[0]!, /`notes\.md`[\s\S]*Start, on one line\./);
  assert.deepEqual([...first!.files![0]!.keys()], ["notes.md"]);
});

test("directive lines inside a supplied file are file contents", () => {
  const text = `%% scenario happy
%% case
### First
%% file docs/format.md
\`\`\`\`md
An example:

%% case

\`\`\`
%% turn
\`\`\`
\`\`\`\`
%% turn
Read the format.
`;
  const input = parseSubjectInput(text);
  const [unit] = input.get("happy")!.cases;
  assert.equal(input.get("happy")!.cases.length, 1);
  assert.equal(
    unit!.files![0]!.content,
    "An example:\n\n%% case\n\n```\n%% turn\n```\n",
  );
  assert.deepEqual(parseSubjectInput(formatSubjectInput(input)), input);
});

const head = "%% scenario happy\n%% case\n### First\n";
for (const [name, text, problem] of [
  ["a file without a fenced block", `${head}%% file a.md\nloose`, /one fenced/],
  [
    "a file holding two fenced blocks",
    `${head}%% file a.md\n\`\`\`\none\n\`\`\`\n\`\`\`\ntwo\n\`\`\``,
    /one fenced/,
  ],
  [
    "a file path that leaves the case",
    `${head}%% file ../a.md\n\`\`\`\nx\n\`\`\``,
    /not a portable relative path/,
  ],
  [
    "an absolute file path",
    `${head}%% file /a.md\n\`\`\`\nx\n\`\`\``,
    /not a portable relative path/,
  ],
  [
    "a file under the evaluated skill's directory",
    `${head}%% file skills/docs/SKILL.md\n\`\`\`\nx\n\`\`\``,
    /holds the evaluated skill/,
  ],
  [
    "a path declared twice in one case",
    `${head}%% file a.md\n\`\`\`\nx\n\`\`\`\n%% file A.md\n\`\`\`\ny\n\`\`\``,
    /declared twice/,
  ],
  [
    "a path both supplied and unsupplied",
    `${head}%% file a.md\n\`\`\`\nx\n\`\`\`\n%% unsupplied a.md\nno`,
    /declared twice/,
  ],
  [
    "an unsupplied path without a reason",
    `${head}%% unsupplied a.md`,
    /reason/,
  ],
  [
    "a file after the alone text",
    `${head}%% alone\nwhole\n%% file a.md\n\`\`\`\nx\n\`\`\``,
    /before %% alone/,
  ],
  [
    "a file before any case",
    "%% scenario happy\n%% file a.md\n```\nx\n```",
    /before any %% case/,
  ],
] as const)
  test(`negative: ${name} is refused`, () => {
    assert.throws(() => parseSubjectInput(text), problem);
  });

test("formatting a file with supplied files and parsing it again is lossless", () => {
  const input = parseSubjectInput(withFiles);
  assert.deepEqual(parseSubjectInput(formatSubjectInput(input)), input);
});
