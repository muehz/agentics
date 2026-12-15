import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  assertNoHostRepoReference,
  assertOutsideHostRepo,
  validateBranchName,
  validateFixtureRef,
  validateWorkspaceRelativePath,
} from "./paths.ts";
import { WorkspaceContainmentError } from "./types.ts";

test("validateWorkspaceRelativePath accepts safe portable repo paths", () => {
  for (const valid of [
    "plan.md",
    "state.tsv",
    ".gitignore",
    "AGENTS.md",
    "src/app/index.ts",
    ".github/workflows/ci.yml",
    "docs/specs/2026-11/note.md",
  ]) {
    assert.equal(validateWorkspaceRelativePath(valid), valid);
  }
});

test("negative: validateWorkspaceRelativePath rejects traversal, absolute paths, .git, and unsafe names", () => {
  const rejected = [
    "",
    ".",
    "..",
    "../secret.txt",
    "a/../../escape.txt",
    "a/../b",
    "/etc/passwd",
    "/tmp/file.txt",
    "\\Windows\\System32\\cmd.exe",
    "C:\\Users\\demo\\file.txt",
    "C:/Users/demo/file.txt",
    "C:relative.txt",
    "\\\\server\\share\\file.txt",
    "~",
    "~/.gitconfig",
    ".git",
    ".git/config",
    ".GIT/hooks/pre-commit",
    "nested/.git/HEAD",
    "a\\b.txt",
    "foo\0bar",
    "CON",
    "nested/NUL.txt",
    "trailing ",
    "trailing.",
    "a//b.txt",
    "a/./b.txt",
  ];
  for (const bad of rejected) {
    assert.throws(
      () => validateWorkspaceRelativePath(bad),
      WorkspaceContainmentError,
      `expected rejection for ${JSON.stringify(bad)}`,
    );
  }
});

test("validateFixtureRef accepts empty and bundled evals/fixtures/<skill>/<case> references", () => {
  assert.deepEqual(validateFixtureRef("empty"), {
    kind: "empty",
    identity: "empty",
  });
  assert.deepEqual(
    validateFixtureRef("evals/fixtures/git/basic-branch", "git"),
    {
      kind: "bundled",
      skill: "git",
      casePath: "basic-branch",
      identity: "evals/fixtures/git/basic-branch",
    },
  );
  assert.deepEqual(
    validateFixtureRef("evals/fixtures/scaffold/ts/minimal", "scaffold"),
    {
      kind: "bundled",
      skill: "scaffold",
      casePath: "ts/minimal",
      identity: "evals/fixtures/scaffold/ts/minimal",
    },
  );
});

test("negative: validateFixtureRef rejects traversal, host paths, missing case, and skill mismatch", () => {
  for (const [ref, skill] of [
    ["", undefined],
    ["/abs/fixtures/git/a", undefined],
    ["C:/fixtures/git/a", undefined],
    ["../fixtures/git/a", undefined],
    ["evals/fixtures/git", undefined],
    ["evals/fixtures/git/", undefined],
    ["evals/fixtures/../secret/a", undefined],
    ["evals/fixtures/git/../../etc", undefined],
    ["evals/fixtures/git/.git", undefined],
    ["fixtures/git/case1", undefined],
    ["evals/fixtures/other/case1", "git"],
  ] as const) {
    assert.throws(
      () => validateFixtureRef(ref, skill),
      WorkspaceContainmentError,
      `expected rejection for ${JSON.stringify(ref)}`,
    );
  }
});

test("validateBranchName accepts safe branch names and rejects flag-like or invalid refs", () => {
  for (const ok of ["main", "feat/real-repo", "release-1.0", "fix_issue_42"]) {
    assert.equal(validateBranchName(ok), ok);
  }
  for (const bad of [
    "",
    "-b",
    "--upload-pack=evil",
    "/leading",
    "trailing/",
    "bad..ref",
    "bad@{0}",
    "@",
    "foo.lock",
    "has space",
    "a\\b",
  ]) {
    assert.throws(
      () => validateBranchName(bad),
      WorkspaceContainmentError,
      `expected rejection for branch ${JSON.stringify(bad)}`,
    );
  }
});

test("negative: assertOutsideHostRepo rejects equal, nested, and ancestor directories", async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), "evals-ws-paths-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const hostRepo = path.join(scratch, "host-repo");
  const insideHost = path.join(hostRepo, "tmp-ws");
  const dotDotPrefixInsideHost = path.join(hostRepo, "..cache", "ws");
  const siblingWs = path.join(scratch, "disposable-ws");
  await mkdir(insideHost, { recursive: true });
  await mkdir(dotDotPrefixInsideHost, { recursive: true });
  await mkdir(siblingWs, { recursive: true });

  // Sibling outside host repo is allowed.
  assertOutsideHostRepo(siblingWs, hostRepo);

  // Equal, child, dot-dot-prefixed child (`..cache`), and parent of host repo are all refused.
  for (const candidate of [
    hostRepo,
    insideHost,
    dotDotPrefixInsideHost,
    scratch,
  ]) {
    assert.throws(
      () => assertOutsideHostRepo(candidate, hostRepo),
      WorkspaceContainmentError,
      `expected overlap refusal for ${candidate}`,
    );
  }

  // Direct host-repo path reference in a workspace path is refused.
  assert.throws(
    () => assertNoHostRepoReference(hostRepo, hostRepo),
    WorkspaceContainmentError,
  );
});
