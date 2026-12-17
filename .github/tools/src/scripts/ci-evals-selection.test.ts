import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  classify,
  integrationTests,
  selectPaths,
} from "./ci-evals-selection.ts";

const SCRIPT = path.join(import.meta.dirname, "ci-evals-selection.ts");

function tempDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentics-evals-select-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(root: string, file: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
}

// A git hook or a caller's environment must not redirect these repositories.
function cleanEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(GIT_|GITHUB_|AGENTICS_)/.test(key) || key === "NODE_TEST_CONTEXT")
      continue;
    env[key] = value;
  }
  return { ...env, ...extra };
}

function git(repo: string, ...args: string[]): string {
  const result = spawnSync(
    "git",
    [
      "-C",
      repo,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.autocrlf=false",
      "-c",
      `core.hooksPath=${path.join(repo, ".git", "no-hooks")}`,
      ...args,
    ],
    { encoding: "utf8", env: cleanEnv() },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function commit(repo: string, message: string): string {
  git(repo, "add", "-A");
  git(repo, "commit", "--allow-empty", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

function newRepo(t: TestContext): { repo: string; base: string } {
  const repo = tempDir(t);
  git(repo, "init", "--initial-branch=main");
  write(repo, "README.md", "start\n");
  write(
    repo,
    "skills/sample/SKILL.md",
    Array.from({ length: 40 }, (_, line) => `line ${line}`).join("\n"),
  );
  return { repo, base: commit(repo, "base") };
}

function pushEvent(before: string): NodeJS.ProcessEnv {
  return cleanEnv({ GITHUB_EVENT_NAME: "push", BEFORE_SHA: before });
}

function pullRequestEvent(base: string): NodeJS.ProcessEnv {
  return cleanEnv({ GITHUB_EVENT_NAME: "pull_request", BASE_SHA: base });
}

const ROWS: [string, readonly string[], string][] = [
  ["engine source", [".github/tools/src/evals/bank/subject.ts"], "full"],
  ["root manifest", ["package.json"], "full"],
  ["root lockfile", ["package-lock.json"], "full"],
  ["tools manifest", [".github/tools/package.json"], "full"],
  ["this workflow", [".github/workflows/test-evals.yml"], "full"],
  ["the launcher", [".github/tools/src/scripts/node-test.ts"], "full"],
  [
    "another CI script",
    [".github/tools/src/scripts/ci-evals-selection.ts"],
    "full",
  ],
  [
    "engine input beside a skill",
    ["skills/a/SKILL.md", "package.json"],
    "full",
  ],
  ["skill only", ["skills/sample/SKILL.md"], "integration"],
  ["eval data only", [".github/evals/skills/sample.md"], "integration"],
  ["plugin manifest", [".claude-plugin/plugin.json"], "integration"],
  [
    "a skill beside unrelated docs",
    ["docs/guide.md", "skills/sample/SKILL.md"],
    "integration",
  ],
  ["unrelated docs", ["docs/guide.md", "README.md"], "none"],
  ["another workflow", [".github/workflows/validate.yml"], "none"],
  ["a nested manifest", ["hooks/go/package.json"], "none"],
  ["a lookalike prefix", ["skills-archive/a.md", "docs/skills/a.md"], "none"],
  [
    "another plugin file",
    [".claude-plugin/marketplace.json", "hooks/go/main.go"],
    "none",
  ],
  ["no paths", [], "full"],
];

for (const [name, paths, mode] of ROWS)
  test(`mode table: ${name} selects ${mode}`, () => {
    const selection = selectPaths(paths);
    assert.equal(selection.mode, mode);
    assert.notEqual(selection.reason, "");
  });

test("none says that no engine input changed", () => {
  assert.match(
    selectPaths(["docs/guide.md"]).reason,
    /no engine input changed/,
  );
});

test("a push compares with its before commit", (t) => {
  const { repo, base } = newRepo(t);
  write(repo, "docs/guide.md", "guide\n");
  const docs = commit(repo, "docs");
  assert.equal(classify(repo, pushEvent(base)).mode, "none");
  write(repo, "package-lock.json", "{}\n");
  commit(repo, "lockfile");
  assert.equal(classify(repo, pushEvent(docs)).mode, "full");
  assert.equal(
    classify(repo, pushEvent(base)).mode,
    "full",
    "every commit since before counts",
  );
});

test("a pull request compares its merge commit with the base", (t) => {
  const { repo } = newRepo(t);
  write(repo, "package.json", "{}\n");
  const base = commit(repo, "an engine input already on the base");
  git(repo, "switch", "-c", "topic");
  write(repo, "skills/sample/SKILL.md", "changed\n");
  commit(repo, "skill");
  git(repo, "switch", "main");
  git(repo, "merge", "--no-ff", "-m", "merge", "topic");
  assert.equal(classify(repo, pullRequestEvent(base)).mode, "integration");
});

test("a rename out of skills/ counts its old path", (t) => {
  const { repo, base } = newRepo(t);
  git(repo, "config", "diff.renames", "true");
  fs.mkdirSync(path.join(repo, "docs"));
  git(repo, "mv", "skills/sample/SKILL.md", "docs/sample.md");
  commit(repo, "move");
  assert.equal(classify(repo, pushEvent(base)).mode, "integration");
});

test("a rename into the engine counts its new path", (t) => {
  const { repo, base } = newRepo(t);
  git(repo, "config", "diff.renames", "true");
  fs.mkdirSync(path.join(repo, ".github/tools/src/evals"), { recursive: true });
  git(repo, "mv", "README.md", ".github/tools/src/evals/README.md");
  commit(repo, "move");
  assert.equal(classify(repo, pushEvent(base)).mode, "full");
});

test("a path that git would quote still matches its row", (t) => {
  const { repo, base } = newRepo(t);
  write(repo, "skills/sample/résumé.md", "text\n");
  commit(repo, "non-ascii");
  assert.equal(classify(repo, pushEvent(base)).mode, "integration");
});

test("an empty diff selects full", (t) => {
  const { repo, base } = newRepo(t);
  commit(repo, "empty");
  const selection = classify(repo, pushEvent(base));
  assert.equal(selection.mode, "full");
  assert.match(selection.reason, /empty/);
});

test("a git failure selects full", (t) => {
  const { repo } = newRepo(t);
  write(repo, "docs/guide.md", "guide\n");
  commit(repo, "docs");
  const missing = "1".repeat(40);
  for (const env of [pushEvent(missing), pullRequestEvent(missing)]) {
    const selection = classify(repo, env);
    assert.equal(selection.mode, "full");
    assert.match(selection.reason, /could not be computed/);
  }
  assert.equal(
    classify(tempDir(t), pushEvent(missing)).mode,
    "full",
    "outside a repository",
  );
});

test("an all-zero, absent or malformed comparison commit selects full", (t) => {
  const { repo } = newRepo(t);
  write(repo, "docs/guide.md", "guide\n");
  commit(repo, "docs");
  for (const before of ["0".repeat(40), "", "HEAD~1", "--output=leak"]) {
    const selection = classify(repo, pushEvent(before));
    assert.equal(selection.mode, "full", before);
    assert.match(selection.reason, /could not be computed/, before);
  }
  assert.equal(fs.existsSync(path.join(repo, "leak")), false);
  assert.equal(
    classify(repo, cleanEnv({ GITHUB_EVENT_NAME: "pull_request" })).mode,
    "full",
  );
});

test("an event that is neither a pull request nor a push selects full", (t) => {
  const { repo, base } = newRepo(t);
  write(repo, "docs/guide.md", "guide\n");
  commit(repo, "docs");
  for (const event of ["workflow_dispatch", "schedule", ""]) {
    const selection = classify(
      repo,
      cleanEnv({
        GITHUB_EVENT_NAME: event,
        BASE_SHA: base,
        BEFORE_SHA: base,
      }),
    );
    assert.equal(selection.mode, "full", event);
    assert.match(selection.reason, /neither a pull request nor a push/);
  }
});

function cli(cwd: string, args: string[], env: NodeJS.ProcessEnv) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.ifError(result.error);
  return result;
}

for (const [mode, file] of [
  ["full", "package.json"],
  ["integration", "skills/sample/extra.md"],
  ["none", "docs/guide.md"],
] as const)
  test(`classify publishes ${mode} as the step output and in the job summary`, (t) => {
    const { repo, base } = newRepo(t);
    write(repo, file, "changed\n");
    commit(repo, "change");
    const outside = tempDir(t);
    const output = path.join(outside, "output");
    const summary = path.join(outside, "summary");
    const result = cli(repo, ["classify"], {
      ...pushEvent(base),
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(output, "utf8"), `mode=${mode}\n`);
    const text = fs.readFileSync(summary, "utf8");
    assert.match(text, new RegExp(`Mode: \`${mode}\``));
    assert.match(
      text,
      mode === "none" ? /Reason: no engine input changed/ : /Reason: .+/,
    );
    assert.match(result.stdout, new RegExp(mode));
  });

test("an unknown command fails", (t) => {
  const result = cli(tempDir(t), ["bogus"], cleanEnv());
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /usage:/);
});

function evalsTree(t: TestContext, files: Record<string, string>): string {
  const dir = tempDir(t);
  for (const [file, text] of Object.entries(files)) write(dir, file, text);
  return dir;
}

const HELPER_FILE = "testing/agentics.ts";

test("a test that imports the checkout helper directly is selected", (t) => {
  const dir = evalsTree(t, {
    [HELPER_FILE]: "export const x = 1;\n",
    "bank/direct.test.ts": 'import { x } from "../testing/agentics.ts";\n',
  });
  assert.deepEqual(integrationTests(dir), ["bank/direct.test.ts"]);
});

test("a test that reaches the checkout helper through another file is selected", (t) => {
  const dir = evalsTree(t, {
    [HELPER_FILE]: "export const x = 1;\n",
    "compare/fixture.ts": 'export { x } from "../testing/agentics.ts";\n',
    "compare/deep/middle.ts": 'export * from "../fixture.ts";\n',
    "compare/deep/indirect.test.ts": 'import {\n  x,\n} from "./middle.ts";\n',
    "compare/dynamic.test.ts": 'await import("./fixture.ts");\n',
    "compare/bare.test.ts": 'import "./fixture.ts";\n',
  });
  assert.deepEqual(integrationTests(dir), [
    "compare/bare.test.ts",
    "compare/deep/indirect.test.ts",
    "compare/dynamic.test.ts",
  ]);
});

test("a test that does not reach the checkout helper is not selected", (t) => {
  const dir = evalsTree(t, {
    [HELPER_FILE]: "export const x = 1;\n",
    "bank/direct.test.ts": 'import { x } from "../testing/agentics.ts";\n',
    "bank/plain.ts": "export const y = 2;\n",
    "bank/plain.test.ts":
      'import assert from "node:assert/strict";\nimport { y } from "./plain.ts";\n',
    "bank/other/testing/agentics.ts": "export const x = 3;\n",
    "bank/other/lookalike.test.ts":
      'import { x } from "./testing/agentics.ts";\n',
  });
  assert.deepEqual(integrationTests(dir), ["bank/direct.test.ts"]);
});

test("an import cycle does not hide or duplicate a test", (t) => {
  const dir = evalsTree(t, {
    [HELPER_FILE]: "export const x = 1;\n",
    "a.ts": 'import "./b.ts";\nimport "./testing/agentics.ts";\n',
    "b.ts": 'import "./a.ts";\n',
    "b.test.ts": 'import "./b.ts";\nimport "./a.ts";\n',
  });
  assert.deepEqual(integrationTests(dir), ["b.test.ts"]);
});

test("a tree with no importer yields no tests", (t) => {
  const dir = evalsTree(t, {
    [HELPER_FILE]: "export const x = 1;\n",
    "plain.test.ts": 'import assert from "node:assert/strict";\n',
  });
  assert.deepEqual(integrationTests(dir), []);
});

test("the real engine tree selects the bank contract proof", () => {
  const selected = integrationTests(
    path.resolve(import.meta.dirname, "../evals"),
  );
  assert.ok(selected.includes("bank/contract-proof.test.ts"));
  assert.ok(selected.every((file) => file.endsWith(".test.ts")));
});

// A workspace whose launcher stub records what it was asked to run.
function workspace(
  t: TestContext,
  options: { checkout: boolean; importer: boolean; exitCode?: number },
): string {
  const root = tempDir(t);
  const evals = ".github/tools/src/evals";
  if (options.checkout) write(root, ".claude-plugin/plugin.json", "{}\n");
  write(root, `${evals}/${HELPER_FILE}`, "export const x = 1;\n");
  write(root, `${evals}/plain.test.ts`, "\n");
  if (options.importer)
    write(
      root,
      `${evals}/bank/direct.test.ts`,
      'import "../testing/agentics.ts";\n',
    );
  write(root, ".github/tools/package.json", '{"type":"module"}\n');
  write(
    root,
    ".github/tools/src/scripts/node-test.ts",
    [
      'import fs from "node:fs";',
      'fs.writeFileSync("launched.json", JSON.stringify(process.argv.slice(2)));',
      `process.exit(${options.exitCode ?? 0});`,
      "",
    ].join("\n"),
  );
  return root;
}

function launched(root: string): unknown {
  const file = path.join(root, ".github/tools/launched.json");
  return fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, "utf8"))
    : undefined;
}

test("integration prints the selected files and runs exactly those", (t) => {
  const root = workspace(t, { checkout: true, importer: true });
  const result = cli(root, ["integration"], cleanEnv());
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /src\/evals\/bank\/direct\.test\.ts/);
  assert.doesNotMatch(result.stdout, /plain\.test\.ts/);
  assert.deepEqual(launched(root), ["src/evals/bank/direct.test.ts"]);
});

test("integration fails with the launcher's exit code", (t) => {
  const root = workspace(t, { checkout: true, importer: true, exitCode: 3 });
  assert.equal(cli(root, ["integration"], cleanEnv()).status, 3);
});

test("integration fails on an empty set without starting the launcher", (t) => {
  const root = workspace(t, { checkout: true, importer: false });
  const result = cli(root, ["integration"], cleanEnv());
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no test file .* imports testing\/agentics\.ts/);
  assert.equal(launched(root), undefined);
});

test("integration fails when no checkout resolves", (t) => {
  const root = workspace(t, { checkout: false, importer: true });
  const result = cli(root, ["integration"], cleanEnv());
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no Agentics checkout resolves/);
  assert.equal(launched(root), undefined);
});

test("integration fails when AGENTICS_CHECKOUT names a directory that is no checkout", (t) => {
  const root = workspace(t, { checkout: true, importer: true });
  const result = cli(
    root,
    ["integration"],
    cleanEnv({ AGENTICS_CHECKOUT: tempDir(t) }),
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no Agentics checkout resolves/);
  assert.equal(launched(root), undefined);
});
