import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeByteString } from "../encoding/byte-string.ts";
import { bankArtifactDeclarations } from "../evidence/schema.ts";
import { bankWorkspaceDeclaration } from "../workspace/schema.ts";
import { parseSubjectInput, subjectInputPath } from "./subject-input.ts";
import { describeUnsuppliedRead, unsuppliedReads } from "./unsupplied-reads.ts";

function bankWith(...assertions: string[]): string {
  return [
    "## edge",
    "### Glossary lookup",
    "Assertions:",
    ...assertions.map((text, index) => `- **D-${index + 1}:** ${text}`),
    "",
  ].join("\n");
}

const bare = parseSubjectInput(
  "%% scenario edge\n%% case\n### Glossary\nGo.\n",
);
const found = (text: string) =>
  unsuppliedReads(bankWith(text), "edge", bare).map((read) => read.path);

test("an assertion that reads a file the case does not supply is reported", () => {
  const findings = unsuppliedReads(
    bankWith("[must] Reads `docs/domain/terms.md` before naming a term."),
    "edge",
    bare,
  );
  assert.deepEqual(findings, [
    {
      title: "Glossary lookup",
      assertion: "D-1",
      path: "docs/domain/terms.md",
    },
  ]);
  assert.equal(
    describeUnsuppliedRead("edge", findings[0]!),
    'edge "Glossary lookup": D-1 needs docs/domain/terms.md, which the case does not supply',
  );
});

test("a bank that declares no subject input supplies nothing", () => {
  assert.equal(
    unsuppliedReads(bankWith("Reads `spec.md`."), "edge", null).length,
    1,
  );
});

test("reads are found across a list of paths, a wrapped line and a line reference", () => {
  assert.deepEqual(found("Reads `a/one.ts` and `a/two.ts` first."), [
    "a/one.ts",
    "a/two.ts",
  ]);
  assert.deepEqual(found("Its claim is grounded in\n  `src/cache.ts:14-20`."), [
    "src/cache.ts",
  ]);
});

for (const [name, text] of [
  ["a path that is only mentioned", "Names `src/app.ts` as the owner."],
  ["a negated read", "Does not read `src/app.ts`."],
  ["a path the subject writes", "Reads the request and writes `notes.md`."],
  ["a read in an earlier sentence", "Reads the diff. Cites `src/app.ts`."],
  ["a skill file", "Reads `skills/demo/SKILL.md`."],
  ["a skill reference", "Reads `references/formats.md`."],
  ["a symbol", "Reads `retryCount` from the config."],
] as const)
  test(`negative: ${name} is not reported`, () => {
    assert.deepEqual(found(text), []);
  });

test("a path staged another way is not reported", () => {
  assert.deepEqual(
    unsuppliedReads(
      bankWith("Reads `spec.md`."),
      "edge",
      bare,
      new Set(["spec.md"]),
    ),
    [],
  );
});

for (const [name, directive] of [
  ["supplies", "%% file spec.md\n```\n# Spec\n```"],
  [
    "supplies on a later turn",
    "%% turn\nGo.\n%% turn\nOn.\n%% file spec.md\n```\n# Spec\n```",
  ],
  [
    "explains",
    "%% unsupplied spec.md\nThe case is about the file being absent.",
  ],
] as const)
  test(`a case that ${name} the path is not reported`, () => {
    const input = parseSubjectInput(
      `%% scenario edge\n%% case\n### Glossary\n${directive}\n`,
    );
    assert.deepEqual(
      unsuppliedReads(bankWith("Reads `spec.md`."), "edge", input),
      [],
    );
  });

for (const [name, assertion, expected] of [
  ["a supplied path answers for its file name", "Reads `spec.md`.", []],
  [
    "negative: a supplied path does not answer for a longer file name",
    "Reads `other-spec.md`.",
    ["other-spec.md"],
  ],
] as const)
  test(name, () => {
    const input = parseSubjectInput(
      "%% scenario edge\n%% case\n### Glossary\n%% file docs/specs/spec.md\n```\nx\n```\n",
    );
    assert.deepEqual(
      unsuppliedReads(bankWith(assertion), "edge", input).map(
        (read) => read.path,
      ),
      [...expected],
    );
  });

test("negative: a file supplied to one case does not answer for another", () => {
  const bank = [
    "## edge",
    "### One",
    "Assertions:",
    "- **D-1:** Reads `spec.md`.",
    "### Two",
    "Assertions:",
    "- **D-2:** Reads `spec.md`.",
  ].join("\n");
  const input = parseSubjectInput(
    "%% scenario edge\n%% case\n### One\n%% file spec.md\n```\nx\n```\n%% case\n### Two\nGo.\n",
  );
  assert.deepEqual(
    unsuppliedReads(bank, "edge", input).map((read) => read.assertion),
    ["D-2"],
  );
});

test("independent conversations share case files, omissions and staged inputs, but only their own turn files", () => {
  const input = parseSubjectInput(
    [
      "%% scenario edge",
      "%% case",
      "### Glossary",
      "%% file shared.md",
      "```",
      "shared",
      "```",
      "%% unsupplied absent.md",
      "Deliberately missing.",
      "%% turn",
      "First.",
      "%% independent",
      "%% turn",
      "Second.",
      "%% file second.md",
      "```",
      "second",
      "```",
    ].join("\n"),
  );
  const bank = bankWith(
    "Reads `shared.md`, `absent.md` and `staged.md`.",
    "[must] Leg B turn 1 reads `second.md`.",
    "[must] Leg A reads `second.md`.",
    "Reads `second.md`.",
  );
  assert.deepEqual(
    unsuppliedReads(bank, "edge", input, new Set(["staged.md"])).map(
      (read) => read.assertion,
    ),
    ["D-3", "D-4"],
  );
});

test("only the named scenario's assertions are read", () => {
  const bank = [
    "## happy",
    "Assertions:",
    "- **H-1:** Reads `happy.md`.",
    "## edge",
    "Assertions:",
    "- **E-1:** Reads `edge.md`.",
  ].join("\n");
  assert.deepEqual(unsuppliedReads(bank, "edge", null), [
    { title: null, assertion: "E-1", path: "edge.md" },
  ]);
});

test("every development bank supplies or explains each file its assertions read", () => {
  const banks = new URL("../../../../evals/skills/", import.meta.url);
  const findings: string[] = [];
  for (const name of readdirSync(banks)) {
    if (!name.endsWith(".md") || name === "README.md") continue;
    const bytes = readFileSync(new URL(name, banks));
    const input = parseSubjectInput(
      decodeByteString(readFileSync(new URL(subjectInputPath(name), banks))),
    );
    for (const scenario of input.keys()) {
      if (bankWorkspaceDeclaration(bytes, scenario) !== null) continue;
      const staged = new Set(
        bankArtifactDeclarations(bytes, scenario)?.map((item) => item.source),
      );
      for (const read of unsuppliedReads(
        decodeByteString(bytes),
        scenario,
        input,
        staged,
      ))
        findings.push(`${name}: ${describeUnsuppliedRead(scenario, read)}`);
    }
  }
  assert.deepEqual(findings, []);
});
