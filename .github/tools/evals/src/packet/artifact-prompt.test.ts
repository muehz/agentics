import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ArtifactDeclaration } from "../evidence/bindings.ts";
import { bankArtifactDeclarations } from "../evidence/schema.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { artifactPermission, artifactPrompt } from "./artifact-prompt.ts";
import { renderConfigurationPrompt, renderPrompt } from "./prompt.ts";
import { writeFixture } from "./fixtures/fixture-repo.ts";

const anchors = [
  "You are a READ-ONLY evaluator for the Agentics ",
  " skill. Do NOT modify any files.\n",
  "Do not edit files or call external\nservices.\n",
] as const;
const missing = [
  'artifact prompt: the packet prompt lacks "You are a READ-ONLY evaluator for the Agentics "',
  'artifact prompt: the packet prompt lacks " skill. Do NOT modify any files.\\n"',
  'artifact prompt: the packet prompt lacks "Do not edit files or call external\\nservices.\\n"',
];
const prompt = anchors[0] + "`git`" + anchors[1] + "\n" + anchors[2];
const permission = (paths: readonly string[]) =>
  "You may create files only at these declared output paths: " +
  paths.join(", ") +
  ". Do not modify any other file; describe every other change in your answer instead of applying it.";
const rewritten = (paths: readonly string[]) =>
  "You are an evaluator for the Agentics `git` skill. " +
  permission(paths) +
  "\n\nDo not call external services.\n";
function bank(paths: readonly string[]): Uint8Array {
  return encodeByteString(
    "## happy\nAssertions:\n" +
      paths.map((_, i) => `- **H-${i}:** assertion ${i}\n`).join("") +
      "Artifacts:\n" +
      paths
        .map(
          (path, i) =>
            `- **H-${i}:** turn 1, source \`inputs/${i}\`, output \`${path}\`\n`,
        )
        .join(""),
  );
}
function message(fn: () => unknown): string {
  try {
    fn();
    return "";
  } catch (error) {
    return (error as Error).message;
  }
}
const declared = bank(["outputs/result.txt"]);

test("permission preserves declaration order, duplicates, literal paths and bigint turns without validation", () => {
  const declarations: ArtifactDeclaration[] = [
    {
      turn: 9223372036854775807n,
      source: "",
      path: "z$&$`$'$$",
      assertion_id: "",
    },
    { turn: 0, source: "", path: "../a", assertion_id: "" },
    { turn: 1, source: "", path: "z$&$`$'$$", assertion_id: "" },
  ];
  assert.equal(
    artifactPermission(declarations),
    permission(["z$&$`$'$$", "../a", "z$&$`$'$$"]),
  );
  assert.equal(artifactPermission(null), permission([]));
  assert.equal(artifactPermission([]), permission([]));
});

test("no declared list preserves even a malformed prompt and all original bytes", () => {
  const bytes = Buffer.concat([
    Buffer.from("\ufeff\r\nmalformed\0"),
    Buffer.from([0xfe, 0xff]),
    Buffer.from("�\r\n"),
  ]);
  const original = decodeByteString(bytes);
  for (const input of [Buffer.from("## happy\nNo artifacts.\n"), declared]) {
    const scenario = input === declared ? "missing" : "happy";
    assert.equal(artifactPrompt(original, input, scenario), original);
    assert.deepEqual(
      encodeByteString(artifactPrompt(original, input, scenario)),
      bytes,
    );
  }
});

test("rewrites exactly the first instance of each anchor and preserves surrounding text", () => {
  const surrounding = "\ufeffprefix\r\n";
  const suffix = "\r\nsuffix\0";
  assert.equal(
    artifactPrompt(surrounding + prompt + prompt + suffix, declared, "happy"),
    surrounding + rewritten(["outputs/result.txt"]) + prompt + suffix,
  );
});

test("negative: missing anchors report exact Go quotation in sequential first-error order", () => {
  for (const [i, anchor] of anchors.entries()) {
    assert.equal(
      message(() =>
        artifactPrompt(prompt.replace(anchor, ""), declared, "happy"),
      ),
      missing[i],
    );
  }
  assert.equal(
    message(() => artifactPrompt("", declared, "happy")),
    missing[0],
  );
  assert.equal(
    message(() => artifactPrompt(anchors[0], declared, "happy")),
    missing[1],
  );
  assert.equal(
    message(() => artifactPrompt(anchors[0] + anchors[1], declared, "happy")),
    missing[2],
  );
  assert.equal(
    message(() =>
      artifactPrompt(prompt.replaceAll("\n", "\r\n"), declared, "happy"),
    ),
    missing[1],
  );
});

test("negative: malformed and explicitly empty declarations fail before malformed prompt checks", () => {
  for (const [input, expected] of [
    [
      Buffer.from(
        "## happy\nAssertions:\n- **H-0:** assertion\nArtifacts:\n- bad\n",
      ),
      'scenario "happy" entry 1: want - **<assertion id>:** turn 1, source `<path>`, output `<path>`',
    ],
    [
      Buffer.from("## happy\nArtifacts:\n"),
      'scenario "happy" entry 1: empty Artifacts list',
    ],
  ] as const) {
    assert.equal(
      message(() => artifactPrompt("", input, "happy")),
      expected,
    );
    assert.equal(
      message(() => bankArtifactDeclarations(input, "happy")),
      expected,
    );
  }
});

test("negative: all JavaScript replacement tokens remain literal and paths keep declaration order", () => {
  const paths = ["outputs/z$&b.md", "outputs/ac$'d$$e$1f.md"];
  assert.equal(artifactPrompt(prompt, bank(paths), "happy"), rewritten(paths));
});

test("rewrites preserve FE, FF and genuine U+FFFD as distinct output and untouched bytes", () => {
  const rawFE = decodeByteString(Buffer.from([0xfe]));
  const rawFF = decodeByteString(Buffer.from([0xff]));
  const paths = [
    `outputs/fe-${rawFE}`,
    `outputs/ff-${rawFF}`,
    "outputs/unicode-�",
  ];
  const before = "\ufeff\r\n" + rawFE + rawFF + "�\0";
  const after = "\r\n" + rawFF + rawFE + "�";
  const actual = artifactPrompt(before + prompt + after, bank(paths), "happy");
  assert.deepEqual(
    encodeByteString(actual),
    encodeByteString(before + rewritten(paths) + after),
  );
  assert.equal(actual, before + rewritten(paths) + after);
});

test("legacy and every controlled renderer integrate the git happy fixture and retain suffix bytes", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentics-artifact-fixture-"));
  try {
    writeFixture(dir);
    const input = readFileSync(join(dir, ".github/evals/skills/git.md"));
    const cat = { key: "happy", desc: "fixture" };
    const renders = [
      renderPrompt(
        "git",
        "skills/git/SKILL.md",
        ".github/evals/skills/git.md",
        cat,
        "roster",
        [],
      ),
    ];
    for (const configuration of ["with_skill", "without_skill", "old_skill"])
      renders.push(
        renderConfigurationPrompt(
          "git",
          "skills/git/SKILL.md",
          "_eval/bank.md",
          "_eval/rubric.md",
          "_eval/runner.md",
          configuration,
          cat,
          "roster",
          ["one", "two"],
        ),
      );
    for (const rendered of renders) {
      const expected = rendered
        .replace("You are a READ-ONLY evaluator", "You are an evaluator")
        .replace("Do NOT modify any files.", permission(["outputs/result.txt"]))
        .replace(
          "Do not edit files or call external\nservices.\n",
          "Do not call external services.\n",
        );
      assert.deepEqual(
        encodeByteString(artifactPrompt(rendered, input, "happy")),
        encodeByteString(expected),
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("artifact rendering preserves complete prompt bytes, error order, repeated anchors and direct permissions", () => {
  const raw = decodeByteString(Buffer.from([0xfe, 0xff]));
  const requests = [
    { Prompt: prompt, Bank: declared, Scenario: "happy" },
    { Prompt: prompt + prompt, Bank: declared, Scenario: "happy" },
    {
      Prompt: "\ufeff\r\n" + raw + "�" + prompt + raw + "\0\r\n",
      Bank: bank([
        "outputs/raw-" + raw,
        "outputs/unicode-�",
        "outputs/$&$'$$$1",
      ]),
      Scenario: "happy",
    },
    ...anchors.map((anchor) => ({
      Prompt: prompt.replace(anchor, ""),
      Bank: declared,
      Scenario: "happy",
    })),
    ...[
      "",
      anchors[0],
      anchors[0] + anchors[1],
      prompt.replaceAll("\n", "\r\n"),
    ].map((Prompt) => ({ Prompt, Bank: declared, Scenario: "happy" })),
    { Prompt: "malformed" + raw, Bank: declared, Scenario: "missing" },
    ...[
      "## happy\nNo list\n",
      "## happy\nArtifacts:\n",
      "## happy\nArtifacts:\n- bad\n",
    ].map((Bank) => ({
      Prompt: "",
      Bank: Buffer.from(Bank),
      Scenario: "happy",
    })),
  ];
  const permissions: (ArtifactDeclaration[] | null)[] = [
    null,
    [],
    [
      { turn: 1, source: "", path: "z$&$`$'$$", assertion_id: "" },
      { turn: 1, source: "", path: "../a�", assertion_id: "" },
    ],
  ];
  const expected = JSON.parse(
    readFileSync(
      new URL(
        "./fixtures/recorded-cases/artifact-prompt.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as {
    Version: string;
    Results: { Output: string | null; Error: string }[];
    Permissions: string[];
  };
  assert.equal(expected.Version, "go1.27.4");
  assert.equal(expected.Results.length, requests.length);
  for (const [i, input] of requests.entries()) {
    let Output: string | null = null;
    const Error = message(() => {
      Output = Buffer.from(
        encodeByteString(
          artifactPrompt(input.Prompt, input.Bank, input.Scenario),
        ),
      ).toString("base64");
    });
    const recorded = expected.Results[i]!;
    assert.deepEqual(
      { Output, Error },
      { Output: recorded.Output, Error: recorded.Error },
      `artifact request ${i}`,
    );
  }
  for (const [i, declarations] of permissions.entries()) {
    assert.equal(
      Buffer.from(encodeByteString(artifactPermission(declarations))).toString(
        "base64",
      ),
      expected.Permissions[i],
    );
  }
});
