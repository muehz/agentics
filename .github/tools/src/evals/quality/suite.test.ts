import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { readSuite } from "./suite.ts";

test("binds exact example bytes and counts groups separately from eligible cases", async () => {
  const directory = fileURLToPath(
    new URL("../fixtures/quality/example", import.meta.url),
  );
  const hashes = [];
  for (const file of ["inputs.json", "rubrics.json", "taxonomy.json"]) {
    const bytes = await readFile(path.join(directory, file));
    hashes.push(createHash("sha256").update(bytes).digest("hex"));
  }
  const suite = await readSuite(directory, ".");
  assert.equal(
    suite.sha256,
    createHash("sha256").update(hashes.join("\n")).digest("hex"),
  );
  assert.deepEqual(suite.counts, {
    groups: 3,
    cases: 6,
    eligible_cases: 4,
    by_stage: { development: 2, local: 0, policy: 1 },
    by_protocol: {
      text: 2,
      tools: 1,
      approval: 0,
      question: 0,
      dispatch: 0,
      service: 0,
    },
    by_disposition: { development: 2, local: 0, policy: 1, unsupported: 0 },
  });
  assert.deepEqual(
    suite.groups.map((g) => [g.group, g.skill, g.case_ids, g.disposition]),
    [
      ["AB", "schedule", ["A", "B"], "development"],
      ["CD", "schedule", ["C", "D"], "development"],
      ["EF", "schedule", ["E", "F"], "policy"],
    ],
  );
});

function pair() {
  const a = { id: "A", request: "Proceed?", facts: "Window open" };
  const b = { ...a, id: "a", facts: "Window closed" };
  const mode = {
    id: "A",
    name: "Timing",
    applies: "Window",
    pass: "Timely",
    fail: "Late",
    exclude: "No window",
    evidence: "Time",
    distinguish: "Zone",
  };
  const group = {
    group: "A",
    skill: "schedule",
    mode: "A",
    stage: "local",
    protocol: "text",
    expected: { a: "Wait outside", A: "Book now" },
    check: "Check the window.",
  };
  const files = {
    inputs: [a, b],
    rubrics: [group],
    taxonomy: { version: 1, revision: "v1.2", modes: [mode] },
  };
  return { a, b, mode, group, ...files };
}

async function load(
  t: TestContext,
  { inputs, rubrics, taxonomy }: ReturnType<typeof pair>,
) {
  const cwd = await mkdtemp(path.join(tmpdir(), "suite-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const [key, value] of Object.entries({ inputs, rubrics, taxonomy }))
    await writeFile(path.join(cwd, key + ".json"), JSON.stringify(value));
  return readSuite(cwd, ".");
}

test("separates local text and preserves exact IDs across namespaces", async (t) => {
  const files = pair();
  files.a.facts = "  BOOK NOW  ";
  const suite = await load(t, files);
  assert.equal(suite.counts.eligible_cases, 2);
  assert.equal(suite.counts.by_disposition.local, 1);
  assert.equal(suite.cases.get("A")?.facts, files.a.facts);
  assert.deepEqual(suite.cases.get("a")?.group.case_ids, ["A", "a"]);
});

for (const protocol of [
  "service",
  "tools",
  "question",
  "approval",
  "dispatch",
]) {
  test(protocol + " alone yields zero eligible cases", async (t) => {
    const files = pair();
    files.group.protocol = protocol;
    const suite = await load(t, files);
    assert.equal(suite.counts.eligible_cases, 0);
    assert.equal(suite.groups[0]?.disposition, "unsupported");
  });
}

const invalid: [string, (files: ReturnType<typeof pair>) => void, RegExp][] = [
  [
    "extra input field",
    ({ a }) => Object.assign(a, { notes: "private" }),
    /inputs.*unknown field/,
  ],
  [
    "extra rubric field",
    ({ group }) => Object.assign(group, { title: "private" }),
    /rubrics.*unknown field/,
  ],
  [
    "extra mode field",
    ({ mode }) => Object.assign(mode, { title: "private" }),
    /modes.*unknown field/,
  ],
  [
    "extra taxonomy field",
    ({ taxonomy }) => Object.assign(taxonomy, { title: "private" }),
    /taxonomy.*unknown field/,
  ],
  ["unknown version", ({ taxonomy }) => (taxonomy.version = 2), /version/],
  [
    "version imitation",
    ({ taxonomy }) => Object.assign(taxonomy, { version: { text: "1" } }),
    /version/,
  ],
  ["duplicate input", ({ inputs, a }) => inputs.push(a), /duplicate.*A/],
  [
    "duplicate group",
    ({ rubrics, group }) => rubrics.push(group),
    /duplicate.*A/,
  ],
  [
    "duplicate mode",
    ({ taxonomy, mode }) => taxonomy.modes.push(mode),
    /duplicate.*A/,
  ],
  ["missing mode", ({ group }) => (group.mode = "Other"), /mode.*unknown/],
  [
    "missing definition",
    ({ mode }) => Reflect.deleteProperty(mode, "evidence"),
    /evidence/,
  ],
  ["blank definition", ({ mode }) => (mode.pass = "\u0085"), /pass.*nonblank/],
  [
    "blank revision",
    ({ taxonomy }) => (taxonomy.revision = ""),
    /revision.*nonblank/,
  ],
  ["orphan", ({ inputs, a }) => inputs.push({ ...a, id: "C" }), /C.*no group/],
  ["unknown input", ({ b }) => (b.id = "B"), /unknown input.*a/],
  [
    "repeated membership",
    ({ rubrics, group }) => rubrics.push({ ...group, group: "B" }),
    /multiple groups/,
  ],
  ["blank check", ({ group }) => (group.check = " \t"), /check.*nonblank/],
  [
    "numeric expected map",
    ({ group }) => Object.assign(group, { expected: 1 }),
    /expected.*object/,
  ],
  [
    "blank expectation",
    ({ group }) => (group.expected.A = "\u0085"),
    /expected.A.*nonblank/,
  ],
  [
    "non-pair",
    ({ group }) => Reflect.deleteProperty(group.expected, "a"),
    /expected.*two/,
  ],
  ["unequal requests", ({ b }) => (b.request += " "), /request.*identical/],
  [
    "equal trimmed facts",
    ({ a, b }) => (a.facts = "\u0085" + b.facts + " "),
    /facts.*distinct/,
  ],
  [
    "equal trimmed expectations",
    ({ group }) => (group.expected.a = "  Book now\n"),
    /expected.*distinct/,
  ],
  [
    "answer in request",
    ({ a, b }) => (a.request = b.request = "Can I Book\u0085 now?"),
    /request.*answer/,
  ],
  [
    "answer A in opposite facts",
    ({ b }) => (b.facts = "Try Book\n now."),
    /facts.*answer/,
  ],
  [
    "answer a in opposite facts",
    ({ a }) => (a.facts = "Please Wait\u2003outside."),
    /facts.*answer/,
  ],
  ["own answer in facts", ({ a }) => (a.facts = "Book\t now"), /facts.*answer/],
  ["unknown stage", ({ group }) => (group.stage = "release"), /stage/],
  ["unknown protocol", ({ group }) => (group.protocol = "shell"), /protocol/],
  ["non-ASCII ID", ({ a }) => (a.id = "Å"), /id.*identifier/],
  [
    "overlong skill",
    ({ group }) => (group.skill = "x".repeat(65)),
    /skill.*identifier/,
  ],
  ["empty modes", ({ taxonomy }) => (taxonomy.modes = []), /modes.*nonempty/],
  ["empty inputs", ({ inputs }) => (inputs.length = 0), /inputs.*nonempty/],
  ["empty rubrics", ({ rubrics }) => (rubrics.length = 0), /rubrics.*nonempty/],
];
for (const [name, mutate, reason] of invalid) {
  test("rejects " + name, async (t) => {
    const files = pair();
    mutate(files);
    await assert.rejects(load(t, files), reason);
  });
}
