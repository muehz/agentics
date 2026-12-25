import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import type { Config } from "../cycle/config.ts";
import { canSymlink, createSandbox } from "../compare/fixture.ts";
import { preflightQueueAssets } from "./assets.ts";

function config(repoRoot: string, skill: string, ref = ""): Config {
  return {
    repoRoot,
    skill,
    providers: [],
    outputDir: "",
    timeout: 0n,
    baseline: "",
    baselineSet: false,
    ref,
    outputDefaulted: false,
  };
}

const date = "2026-01-01T00:00:00Z";

test("a present skill passes and a missing skill names the entry line", () => {
  const s = createSandbox();
  try {
    s.write("skills/here/SKILL.md", "skill\n");
    assert.doesNotThrow(() =>
      preflightQueueAssets([{ line: 1, config: config(s.root, "here") }]),
    );
    assert.throws(
      () =>
        preflightQueueAssets([
          { line: 1, config: config(s.root, "here") },
          { line: 2, config: config(s.root, "ghost") },
        ]),
      { message: "line 2: skill ghost not found" },
    );
  } finally {
    s.dispose();
  }
});

// oracle: TestPreflightRejectsNonRegularAsset
test("negative: a directory asset is not found", () => {
  const s = createSandbox();
  try {
    s.write("skills/bad/SKILL.md/child", "x");
    assert.throws(
      () => preflightQueueAssets([{ line: 7, config: config(s.root, "bad") }]),
      { message: "line 7: skill bad not found" },
      "expected a not-found error",
    );
  } finally {
    s.dispose();
  }
});

test(
  "negative: a symlinked asset is not found",
  { skip: canSymlink() ? false : "file symlinks are unavailable" },
  () => {
    const s = createSandbox();
    try {
      s.write("real/SKILL.md", "skill\n");
      s.symlink("skills/linked/SKILL.md", "../../real/SKILL.md");
      assert.throws(
        () =>
          preflightQueueAssets([{ line: 4, config: config(s.root, "linked") }]),
        { message: "line 4: skill linked not found" },
        "expected a not-found error",
      );
    } finally {
      s.dispose();
    }
  },
);

test("negative: the first failing entry alone is reported with its recorded line", () => {
  const s = createSandbox();
  try {
    s.write("skills/ok/SKILL.md", "skill\n");
    assert.throws(
      () =>
        preflightQueueAssets([
          { line: 1, config: config(s.root, "ok") },
          { line: 3, config: config(s.root, "first") },
          { line: 5, config: config(s.root, "second") },
        ]),
      { message: "line 3: skill first not found" },
    );
  } finally {
    s.dispose();
  }
});

test("a ref entry reads the commit and never the checkout", () => {
  const s = createSandbox();
  try {
    s.initGit();
    s.write("skills/kept/SKILL.md", "skill\n");
    s.commitAll("base", date);
    s.remove("skills/kept");
    s.write("skills/uncommitted/SKILL.md", "skill\n");
    assert.doesNotThrow(
      () =>
        preflightQueueAssets([
          { line: 1, config: config(s.root, "kept", "HEAD") },
        ]),
      "negative: a ref entry ignores the checkout",
    );
    assert.throws(
      () =>
        preflightQueueAssets([
          { line: 2, config: config(s.root, "uncommitted", "HEAD") },
        ]),
      { message: "line 2: skill uncommitted not found at HEAD" },
    );
  } finally {
    s.dispose();
  }
});

test("negative: a ref asset that is a directory or a committed symlink is not found", () => {
  const s = createSandbox();
  try {
    s.initGit();
    s.write("skills/bad/SKILL.md/child", "x");
    s.commitAll("dir", date);
    assert.throws(
      () =>
        preflightQueueAssets([
          { line: 2, config: config(s.root, "bad", "HEAD") },
        ]),
      { message: "line 2: skill bad not found at HEAD" },
    );

    const git = (args: string[], input?: string) =>
      execFileSync("git", ["-C", s.root, ...args], {
        input,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Agentics Fixture",
          GIT_AUTHOR_EMAIL: "fixture@example.com",
          GIT_COMMITTER_NAME: "Agentics Fixture",
          GIT_COMMITTER_EMAIL: "fixture@example.com",
        },
      });
    git(["rm", "-r", "-q", "--cached", "skills/bad"]);
    const oid = git(["hash-object", "-w", "--stdin"], "target").trim();
    git([
      "update-index",
      "--add",
      "--cacheinfo",
      `120000,${oid},skills/bad/SKILL.md`,
    ]);
    git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", "link"]);
    assert.throws(
      () =>
        preflightQueueAssets([
          { line: 2, config: config(s.root, "bad", "HEAD") },
        ]),
      { message: "line 2: skill bad not found at HEAD" },
    );
  } finally {
    s.dispose();
  }
});

test("a ref entry with a skill added later is not found at the older commit", () => {
  const s = createSandbox();
  try {
    s.initGit();
    s.write("other", "x");
    s.commitAll("base", date);
    s.write("skills/late/SKILL.md", "skill\n");
    s.commitAll("late", "2026-01-02T00:00:00Z");
    assert.doesNotThrow(() =>
      preflightQueueAssets([
        { line: 1, config: config(s.root, "late", "HEAD") },
      ]),
    );
    assert.throws(
      () =>
        preflightQueueAssets([
          { line: 6, config: config(s.root, "late", "HEAD~1") },
        ]),
      { message: "line 6: skill late not found at HEAD~1" },
    );
  } finally {
    s.dispose();
  }
});

test("negative: an unknown ref carries the git error under the line prefix", () => {
  const s = createSandbox();
  try {
    s.initGit();
    s.write("skills/here/SKILL.md", "skill\n");
    s.commitAll("base", date);
    assert.throws(
      () =>
        preflightQueueAssets([
          { line: 2, config: config(s.root, "here", "nope") },
        ]),
      {
        message: `line 2: resolve "nope": no commit by that name in ${s.root}`,
      },
    );
  } finally {
    s.dispose();
  }
});

test("multiple entries sharing a ref validate in one batch and still report the first failing line", () => {
  const s = createSandbox();
  try {
    s.initGit();
    s.write("skills/a/SKILL.md", "a\n");
    s.write("skills/b/SKILL.md", "b\n");
    s.commitAll("seed", date);
    assert.doesNotThrow(() =>
      preflightQueueAssets([
        { line: 1, config: config(s.root, "a", "HEAD") },
        { line: 2, config: config(s.root, "b", "HEAD") },
        { line: 3, config: config(s.root, "a", "HEAD") },
      ]),
    );
    assert.throws(
      () =>
        preflightQueueAssets([
          { line: 1, config: config(s.root, "a", "HEAD") },
          { line: 4, config: config(s.root, "missing1", "HEAD") },
          { line: 7, config: config(s.root, "missing2", "HEAD") },
        ]),
      { message: "line 4: skill missing1 not found at HEAD" },
    );
  } finally {
    s.dispose();
  }
});
