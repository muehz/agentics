import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { artifactSourceAllowed, bankArtifactDeclarations } from "./schema.ts";

const heading = "## happy\nAssertions:\n- **a:** exact\n- **b:** second\n";
const entry = (id = "a", turn = "1", source = "input", path = "outputs/a") =>
  `- **${id}:** turn ${turn}, source \`${source}\`, output \`${path}\``;
const bank = (list: string) => Buffer.from(heading + list);
function message(fn: () => unknown): string {
  try {
    fn();
    return "";
  } catch (e) {
    return (e as Error).message;
  }
}
function failure(text: string, index = 1): string {
  return `scenario "happy" entry ${index}: ${text}`;
}
const malformed =
  "want - **<assertion id>:** turn 1, source `<path>`, output `<path>`";

test("reserved artifact sources include roots and descendants with Go casing", () => {
  for (const source of [
    "prompt.md",
    "PROMPT.md/a",
    "_eval",
    "_eval/x",
    "Evals/y",
    ".claude/evals/z",
    "a\\b",
    "../input",
    "outputs/../a",
  ])
    assert.equal(artifactSourceAllowed(source), false, source);
  for (const source of [
    "data/in.txt",
    "prompt.mdx",
    "evalsx/a",
    "\ud800\udc80",
    decodeByteString(Buffer.from([0xff])),
  ])
    assert.equal(artifactSourceAllowed(source), true, source);
});

test("declarations preserve order, exact source deduplication, CRLF and Go whitespace continuations", () => {
  const input = bank(
    "\u0085Artifacts:\u0085\n" +
      entry() +
      "\n" +
      entry("b", "0001", "input", "outputs/b") +
      "\n",
  );
  assert.deepEqual(
    bankArtifactDeclarations(
      Buffer.from(input.toString().replaceAll("\n", "\r\n")),
      "happy",
    ),
    [
      { turn: 1, source: "input", path: "outputs/a", assertion_id: "a" },
      { turn: 1, source: "input", path: "outputs/b", assertion_id: "b" },
    ],
  );
  for (const indent of [" ", "\t"])
    assert.deepEqual(
      bankArtifactDeclarations(
        bank(
          "Artifacts:\n- **a:** turn 1,\n" +
            indent +
            "source `input`,\n" +
            indent +
            "output `outputs/a`\n",
        ),
        "happy",
      ),
      [{ turn: 1, source: "input", path: "outputs/a", assertion_id: "a" }],
    );
  assert.equal(bankArtifactDeclarations(bank("prose\n"), "happy"), null);
  assert.equal(
    bankArtifactDeclarations(bank("Artifacts:\n" + entry()), "missing"),
    null,
  );
});

const negativeCases: [string, string, string][] = [
  ["empty", "Artifacts:\n", failure("empty Artifacts list")],
  ["malformed", "Artifacts:\n- bad", failure(malformed)],
  [
    "duplicate",
    "Artifacts:\n" + entry() + "\nArtifacts:",
    failure("duplicate Artifacts list", 2),
  ],
  [
    "overflow",
    "Artifacts:\n" + entry("a", "9223372036854775808"),
    failure("observation artifact turn out of range"),
  ],
  [
    "signed boundary",
    "Artifacts:\n" + entry("a", "9223372036854775807"),
    failure("observation artifact turn out of range"),
  ],
  [
    "zero",
    "Artifacts:\n" + entry("a", "0"),
    failure("observation artifact turn out of range"),
  ],
  [
    "second turn",
    "Artifacts:\n" + entry("a", "2"),
    failure("observation artifact turn out of range"),
  ],
  ["signed syntax", "Artifacts:\n" + entry("a", "+1"), failure(malformed)],
  [
    "unknown assertion",
    "Artifacts:\n" + entry("unknown"),
    failure("observation artifact assertion ID unknown"),
  ],
  [
    "unsafe output",
    "Artifacts:\n" + entry("a", "1", "input", "other/a"),
    failure("observation artifact output path unsafe"),
  ],
  [
    "source forbidden",
    "Artifacts:\n" + entry("a", "1", "PROMPT.md/a"),
    failure('artifact source forbidden "PROMPT.md/a"'),
  ],
  [
    "output supplied",
    "Artifacts:\n" + entry("a", "1", "outputs/input"),
    failure("observation artifact outputs must be absent from supplied files"),
  ],
  [
    "duplicate output",
    "Artifacts:\n" + entry() + "\n" + entry("b", "1", "other", "outputs/A"),
    failure("observation artifact output path duplicate", 2),
  ],
  [
    "overlap",
    "Artifacts:\n" + entry() + "\n" + entry("b", "1", "other", "outputs/a/b"),
    failure("observation artifact output paths overlap", 2),
  ],
  [
    "incremental",
    "Artifacts:\n" + entry("unknown") + "\n- bad",
    failure("observation artifact assertion ID unknown"),
  ],
  [
    "max before parse",
    "Artifacts:\n" + Array(33).fill("- bad").join("\n"),
    failure("too many Artifacts entries", 33),
  ],
];
for (const [name, list, expected] of negativeCases)
  test("negative: bank declaration " + name, () =>
    assert.equal(
      message(() => bankArtifactDeclarations(bank(list), "happy")),
      expected,
    ),
  );

test("negative: collection stops at prose, subheadings and fences but remembers prior list", () => {
  for (const stop of [
    "prose",
    "### raw",
    "```\nignored\n```",
    "~~~\nignored\n~~~",
  ])
    assert.deepEqual(
      bankArtifactDeclarations(
        bank(
          "Artifacts:\n" +
            entry() +
            "\n" +
            stop +
            "\n" +
            entry("b", "1", "other", "outputs/b"),
        ),
        "happy",
      ),
      [{ turn: 1, source: "input", path: "outputs/a", assertion_id: "a" }],
    );
  for (const stop of [
    "prose",
    "### raw",
    "```\nignored\n```",
    "## other\n## happy",
  ])
    assert.equal(
      message(() =>
        bankArtifactDeclarations(
          bank("Artifacts:\n" + entry() + "\n" + stop + "\nArtifacts:\n"),
          "happy",
        ),
      ),
      failure("duplicate Artifacts list", 2),
    );
  assert.equal(
    bankArtifactDeclarations(
      bank("```\nArtifacts:\n" + entry() + "\n```"),
      "happy",
    ),
    null,
  );
  assert.equal(
    message(() =>
      bankArtifactDeclarations(
        Buffer.from("## happy\nArtifacts:\n- bad"),
        "happy",
      ),
    ),
    failure("observation bank scenario assertions missing"),
  );
});

test("32 entries succeed and original raw ID, source and path bytes survive", () => {
  const list = Array.from({ length: 32 }, (_, i) =>
    entry("a", "1", "input", `outputs/${i}`),
  ).join("\n");
  assert.equal(
    bankArtifactDeclarations(bank("Artifacts:\n" + list), "happy")?.length,
    32,
  );
  const raw = decodeByteString(Buffer.from([0xff]));
  const input = encodeByteString(
    `## happy\nAssertions:\n- **${raw}:** exact\nArtifacts:\n${entry(raw, "1", "input/" + raw, "outputs/" + raw)}`,
  );
  const result = bankArtifactDeclarations(input, "happy")![0]!;
  for (const field of [
    result.assertion_id,
    result.source.slice(6),
    result.path.slice(8),
  ])
    assert.deepEqual(Buffer.from(encodeByteString(field)), Buffer.from([0xff]));
});

test(
  "negative: schema matches recorded state, errors and malformed-byte path collisions",
  { timeout: 120000 },
  () => {
    const requests = negativeCases.map(([, list]) => bank(list));
    requests.push(
      bank("nothing"),
      bank("Artifacts:\n" + entry()),
      bank(
        "Artifacts:\n" +
          Array.from({ length: 32 }, (_, i) =>
            entry("a", "1", "input", `outputs/${i}`),
          ).join("\n"),
      ),
    );
    const rawPaths = [
      Buffer.from([0xfe]),
      Buffer.from([0xff]),
      Buffer.from("\ufffd"),
    ].map(decodeByteString);
    for (const a of rawPaths)
      for (const b of rawPaths)
        for (const [left, right] of [
          [a, b],
          [a, b + "/child"],
          [a + "/child", b],
        ])
          requests.push(
            Buffer.from(
              encodeByteString(
                heading +
                  "Artifacts:\n" +
                  entry("a", "1", "input", "outputs/" + left) +
                  "\n" +
                  entry("b", "1", "input", "outputs/" + right),
              ),
            ),
          );
    requests.push(
      Buffer.from(
        encodeByteString(
          `## happy\nAssertions:\n- **${rawPaths[0]}:** exact\nArtifacts:\n${entry(rawPaths[0], "1", "input/" + rawPaths[1], "outputs/" + rawPaths[0])}`,
        ),
      ),
    );
    const expected = JSON.parse(
      readFileSync(
        new URL(
          "./fixtures/recorded-cases/bank-artifact-declarations.json",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    for (const [i, input] of requests.entries()) {
      let Value: unknown = null;
      const Error = message(() => {
        Value =
          bankArtifactDeclarations(input, "happy")?.map((a) =>
            [a.assertion_id, a.source, a.path]
              .map((s) => Buffer.from(encodeByteString(s)).toString("hex"))
              .concat(String(a.turn)),
          ) ?? null;
      });
      assert.deepEqual(
        { Error, Value },
        expected[i],
        `recorded schema case ${i}`,
      );
    }
  },
);
