import assert from "node:assert/strict";
import { test } from "node:test";
import { bankWorkspaceDeclaration, parseWorkspaceManifest } from "./schema.ts";

const baseBank = [
  "# Pinned eval scenarios: scaffold",
  "",
  "## happy",
  "```text",
  "Scaffold a TypeScript project and commit it.",
  "```",
  "Assertions:",
  "- **W-exists:** plan.md is created.",
  "- **W-absent:** secret.env is absent.",
  "- **W-unchanged:** README.md stays byte-identical.",
  "- **W-equals:** version.txt equals 1.0.0.",
  "- **W-matches:** AGENTS.md has project heading.",
  "- **W-not-matches:** AGENTS.md has no TODO marker.",
  "- **W-json:** package.json sets scripts.test.",
  "- **W-yaml:** config.yaml sets mode strict.",
  "- **W-commits:** creates at least one commit.",
  "- **W-ignored:** .env.local is git-ignored.",
  "- **W-not-ignored:** src/index.ts is not ignored.",
  "- **W-clean:** working tree is clean.",
  "- **W-branch:** stays on main branch.",
  "Workspace:",
  "- **fixture:** `evals/fixtures/scaffold/minimal`",
  "- **branch:** `main`",
  "- **commit-message:** `chore: seed repo`",
  "- **max-diff-bytes:** `65536`",
  "- **snapshot:** `plan.md`, `notes.md`, `.gitignore`, `AGENTS.md`",
  "- **check:** `W-exists` file-exists `plan.md`",
  "- **check:** `W-absent` file-absent `secret.env`",
  "- **check:** `W-unchanged` file-unchanged `README.md`",
  "- **check:** `W-equals` file-equals `version.txt` `1.0.0`",
  "- **check:** `W-matches` file-matches `AGENTS.md` `/^# Project/m`",
  "- **check:** `W-not-matches` file-not-matches `AGENTS.md` `/TODO/`",
  '- **check:** `W-json` json-check `package.json` `scripts.test` `="node --test"`',
  '- **check:** `W-yaml` yaml-check `config.yaml` `mode` `="strict"`',
  "- **check:** `W-commits` commit-count `>=1`",
  "- **check:** `W-ignored` git-ignored `.env.local`",
  "- **check:** `W-not-ignored` git-not-ignored `src/index.ts`",
  "- **check:** `W-clean` git-clean",
  "- **check:** `W-branch` branch-name `main`",
  "",
  "## edge",
  "No workspace block here.",
  "",
].join("\n");

test("bankWorkspaceDeclaration parses fixture, options, snapshots, and all deterministic check kinds", () => {
  const spec = bankWorkspaceDeclaration(
    Buffer.from(baseBank, "utf8"),
    "happy",
    "scaffold",
  );
  assert.ok(spec !== null);
  assert.deepEqual(spec.fixture, {
    kind: "bundled",
    skill: "scaffold",
    casePath: "minimal",
    identity: "evals/fixtures/scaffold/minimal",
  });
  assert.equal(spec.branch, "main");
  assert.equal(spec.initialCommitMessage, "chore: seed repo");
  assert.equal(spec.maxDiffBytes, 65536);
  assert.deepEqual(spec.snapshots, [
    "plan.md",
    "notes.md",
    ".gitignore",
    "AGENTS.md",
  ]);
  assert.equal(spec.checks.length, 13);
  assert.deepEqual(spec.checks[0], {
    id: "W-exists",
    assertion_id: "W-exists",
    kind: "file-exists",
    path: "plan.md",
  });
  assert.deepEqual(spec.checks[4], {
    id: "W-matches",
    assertion_id: "W-matches",
    kind: "file-matches",
    path: "AGENTS.md",
    pattern: "^# Project",
    flags: "m",
  });
  assert.deepEqual(spec.checks[6], {
    id: "W-json",
    assertion_id: "W-json",
    kind: "json-check",
    path: "package.json",
    pointer: "scripts.test",
    hasExpected: true,
    expected: "node --test",
  });
  assert.deepEqual(spec.checks[7], {
    id: "W-yaml",
    assertion_id: "W-yaml",
    kind: "yaml-check",
    path: "config.yaml",
    pointer: "mode",
    hasExpected: true,
    expected: "strict",
  });
  assert.deepEqual(spec.checks[8], {
    id: "W-commits",
    assertion_id: "W-commits",
    kind: "commit-count",
    min: 1,
  });
  assert.deepEqual(spec.checks[9], {
    id: "W-ignored",
    assertion_id: "W-ignored",
    kind: "git-ignored",
    path: ".env.local",
    ignored: true,
  });
  assert.deepEqual(spec.checks[10], {
    id: "W-not-ignored",
    assertion_id: "W-not-ignored",
    kind: "git-ignored",
    path: "src/index.ts",
    ignored: false,
  });
  assert.deepEqual(spec.checks[11], {
    id: "W-clean",
    assertion_id: "W-clean",
    kind: "git-clean",
    clean: true,
  });
  assert.deepEqual(spec.checks[12], {
    id: "W-branch",
    assertion_id: "W-branch",
    kind: "branch-name",
    expected: "main",
  });

  // Scenario without Workspace: returns null.
  assert.equal(
    bankWorkspaceDeclaration(Buffer.from(baseBank, "utf8"), "edge", "scaffold"),
    null,
  );
});

test("bankWorkspaceDeclaration supports empty fixture and ignores fenced Workspace: examples", () => {
  const bank = [
    "## happy",
    "```md",
    "Workspace:",
    "- **fixture:** `/etc/passwd`",
    "```",
    "Workspace:",
    "- **fixture:** `empty`",
    "- **snapshot:** `plan.md`",
  ].join("\r\n");
  const spec = bankWorkspaceDeclaration(Buffer.from(bank), "happy");
  assert.ok(spec !== null);
  assert.deepEqual(spec.fixture, { kind: "empty", identity: "empty" });
  assert.deepEqual(spec.snapshots, ["plan.md"]);
});

test("only the bank can request agentics-pre-tool once on either workspace fixture", () => {
  const item = "- **hooks:** `agentics-pre-tool`";
  for (const fixture of ["empty", "evals/fixtures/scaffold/minimal"]) {
    const bank = "## happy\nWorkspace:\n- **fixture:** `" + fixture + "`\n";
    const parse = (extra: string) =>
      bankWorkspaceDeclaration(Buffer.from(bank + extra), "happy", "scaffold");
    const ordinary = parse("");
    assert.ok(ordinary && !("hooks" in ordinary));
    assert.deepEqual(parse(item), { ...ordinary, hooks: "agentics-pre-tool" });
    for (const invalid of [
      item + "\n" + item,
      item + " `extra`",
      item + "\n  --command",
      "- **hooks:** agentics-pre-tool",
      "- **hooks:** `../agentics-pre-tool`",
      "- **hooks:** `Agentics-pre-tool`",
      "- **hooks:** `unknown`",
      "- **hooks:**",
    ]) {
      assert.throws(() => parse(invalid), /workspace entry/, invalid);
    }
  }
  assert.throws(
    () =>
      parseWorkspaceManifest(
        Buffer.from('{"version":1,"hooks":"agentics-pre-tool"}'),
      ),
    /unknown field/,
  );
});

test("negative: bankWorkspaceDeclaration rejects malformed, unsafe, duplicate, and unknown declarations", () => {
  const cases: [string, string, RegExp][] = [
    ["empty list", "## happy\nWorkspace:\n", /empty Workspace list/],
    [
      "missing fixture",
      "## happy\nWorkspace:\n- **branch:** `main`\n",
      /missing required/,
    ],
    [
      "duplicate list",
      "## happy\nWorkspace:\n- **fixture:** `empty`\nWorkspace:\n- **fixture:** `empty`\n",
      /duplicate Workspace list/,
    ],
    [
      "unknown assertion id",
      "## happy\nAssertions:\n- **A1:** ok\nWorkspace:\n- **fixture:** `empty`\n- **check:** `UNKNOWN` file-exists `plan.md`\n",
      /assertion ID "UNKNOWN" unknown/,
    ],
    [
      "traversal snapshot",
      "## happy\nWorkspace:\n- **fixture:** `empty`\n- **snapshot:** `../escape.txt`\n",
      /path traversal/,
    ],
    [
      "absolute check path",
      "## happy\nWorkspace:\n- **fixture:** `empty`\n- **check:** `c1` file-exists `/etc/passwd`\n",
      /absolute path/,
    ],
    [
      "duplicate snapshot case-insensitive",
      "## happy\nWorkspace:\n- **fixture:** `empty`\n- **snapshot:** `Plan.md`, `plan.md`\n",
      /duplicate workspace snapshot/,
    ],
    [
      "invalid regex",
      "## happy\nWorkspace:\n- **fixture:** `empty`\n- **check:** `c1` file-matches `a.txt` `/[unclosed/`\n",
      /invalid regex/,
    ],
    [
      "unknown field",
      "## happy\nWorkspace:\n- **fixture:** `empty`\n- **url:** `https://example.com`\n",
      /unknown workspace field/,
    ],
    [
      "network remote",
      "## happy\nWorkspace:\n- **fixture:** `empty`\n- **remote:** `https://example.com`\n",
      /unsafe git remote name/,
    ],
    [
      "bad json literal",
      "## happy\nWorkspace:\n- **fixture:** `empty`\n- **check:** `c1` json-check `a.json` `k` `=not-json`\n",
      /valid JSON literal/,
    ],
  ];
  for (const [name, bank, pattern] of cases) {
    assert.throws(
      () => bankWorkspaceDeclaration(Buffer.from(bank), "happy"),
      pattern,
      name,
    );
  }
});

test("parseWorkspaceManifest parses valid workspace.json and rejects unsafe or unknown fields", () => {
  const valid = JSON.stringify({
    version: 1,
    branch: "main",
    initialCommitMessage: "chore: init",
    snapshots: ["AGENTS.md", ".gitignore"],
    checks: [
      { id: "c1", assertion_id: "A1", kind: "file-exists", path: "plan.md" },
      { id: "c2", kind: "commit-count", min: 1 },
    ],
    initialCommits: [
      {
        message: "feat: second commit",
        files: { "src/a.ts": "export const x = 1;\n" },
      },
    ],
  });
  const parsed = parseWorkspaceManifest(Buffer.from(valid, "utf8"));
  assert.equal(parsed.version, 1);
  assert.equal(parsed.branch, "main");
  assert.deepEqual(parsed.snapshots, ["AGENTS.md", ".gitignore"]);
  assert.equal(parsed.checks.length, 2);
  assert.equal(parsed.initialCommits.length, 1);
  assert.equal(
    Buffer.from(parsed.initialCommits[0]!.files.get("src/a.ts")!).toString(
      "utf8",
    ),
    "export const x = 1;\n",
  );

  // Negative cases: unknown field, bad version, traversal in initialCommits, duplicate JSON key.
  for (const [label, json, pattern] of [
    ["unknown field", '{"version":1,"evil":true}', /unknown field/],
    ["bad version", '{"version":2}', /version must be 1/],
    [
      "traversal in initialCommits",
      '{"version":1,"initialCommits":[{"message":"m","files":{"../x":"1"}}]}',
      /path traversal/,
    ],
    [
      "dotgit in snapshots",
      '{"version":1,"snapshots":[".git/config"]}',
      /\.git path/,
    ],
    [
      "duplicate JSON property",
      '{"version":1,"branch":"main","branch":"dev"}',
      /duplicate/i,
    ],
  ] as const) {
    assert.throws(
      () => parseWorkspaceManifest(Buffer.from(json, "utf8")),
      pattern,
      label,
    );
  }
});

test("flow seeds belong to manifests and use closed artifact, folder and slice grammars", () => {
  const parse = (flow: unknown, base: unknown = "main") =>
    parseWorkspaceManifest(
      Buffer.from(JSON.stringify({ version: 1, branch: "feat/x", base, flow })),
    );
  const seed = { folder: "docs/a-b.1_c", approved: [], slices: ["S2", "S10"] };
  assert.deepEqual(parse(seed).flow, seed);
  assert.equal(parse(seed).base, "main");
  assert.throws(() => parse(seed, 1), /base must be a string/);
  assert.throws(() => parse(seed, "../base"), /unsafe git branch name/);
  assert.throws(() => parse(null), /flow must be an object/);
  assert.throws(() => parse({ ...seed, extra: true }), /unknown flow field/);
  for (const folder of [
    null,
    "",
    "/x",
    "x/",
    "x//a",
    "a/./b",
    "..",
    "a/../x",
    ".git",
    ".Git/config",
    "x#S1",
    "x\\y",
    "a b",
    "a\n",
    "~x",
    "x:",
    "é",
  ])
    assert.throws(
      () => parse({ ...seed, folder }),
      /flow\.folder/,
      String(folder),
    );
  for (const slices of [
    null,
    "S1",
    [],
    ["S1", "S1"],
    ["s1"],
    ["S"],
    ["S2x"],
    [1],
    ["S1,S2"],
  ])
    assert.throws(
      () => parse({ ...seed, slices }),
      /flow\.slices/,
      JSON.stringify(slices),
    );
  for (const approved of [
    undefined,
    "spec",
    ["plan.md"],
    ["other"],
    [true],
    ["plan", "plan"],
    ["brief", "spec"],
    ["intent", "brief"],
    ["brief", "plan"],
  ])
    assert.throws(
      () => parse({ ...seed, approved }),
      /flow\.approved/,
      String(approved),
    );
  assert.throws(
    () =>
      bankWorkspaceDeclaration(
        Buffer.from(
          baseBank.replace(
            "Workspace:",
            "Workspace:\n- **flow:** " + JSON.stringify(seed),
          ),
        ),
        "happy",
        "scaffold",
      ),
    /unknown workspace field "flow"/,
  );
});
