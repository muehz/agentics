import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  canSymlink,
  createSandbox,
  SymlinkUnavailable,
  tinyCheckout,
} from "./fixture.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

test("sandbox commits are deterministic and dispose removes them", () => {
  const a = createSandbox();
  const b = createSandbox();
  try {
    for (const s of [a, b]) {
      s.initGit();
      s.write("dir/file.txt", "hello\n");
      s.commitAll("first", "2026-01-01T00:00:00Z");
    }
    const rev = (root: string) =>
      execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: root,
        encoding: "utf8",
      }).trim();
    assert.equal(rev(a.root), rev(b.root), "commit ids differ");
    assert.equal(a.read("dir/file.txt").toString(), "hello\n");
    a.remove("dir/file.txt");
    assert.equal(existsSync(path.join(a.root, "dir/file.txt")), false);
  } finally {
    a.dispose();
    b.dispose();
  }
  assert.equal(existsSync(a.root), false);
});

test("sandbox git ignores inherited repository overrides", () => {
  const s = createSandbox();
  const keys = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"] as const;
  const previous = keys.map((key) => process.env[key]);
  try {
    for (const key of keys) process.env[key] = path.join(s.root, "missing");
    s.initGit();
    s.write("file", "content");
    s.commitAll("isolated", "2026-01-01T00:00:00Z");
    assert.ok(existsSync(path.join(s.root, ".git", "HEAD")));
  } finally {
    keys.forEach((key, index) => {
      const value = previous[index];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
    s.dispose();
  }
});

test("sandbox git does not write an inherited index path", () => {
  const s = createSandbox();
  const previous = process.env.GIT_INDEX_FILE;
  const redirected = path.join(s.root, "redirected-index");
  try {
    s.initGit();
    s.write("file", "content");
    process.env.GIT_INDEX_FILE = redirected;
    s.commitAll("isolated", "2026-01-01T00:00:00Z");
    assert.equal(
      existsSync(redirected),
      false,
      "inherited index must not be written",
    );
    assert.ok(existsSync(path.join(s.root, ".git", "index")));
  } finally {
    if (previous === undefined) delete process.env.GIT_INDEX_FILE;
    else process.env.GIT_INDEX_FILE = previous;
    s.dispose();
  }
});

test("tiny checkout contains its fixtures", () => {
  const s = createSandbox();
  try {
    tinyCheckout(s, { repoRoot });
    for (const skill of ["alpha", "beta"]) {
      assert.ok(s.read(`skills/${skill}/SKILL.md`).length);
      assert.ok(s.read(`skills/${skill}/references/guide.md`).length);
      const bank = s.read(`.github/evals/skills/${skill}.md`).toString();
      for (const heading of [
        "happy",
        "edge",
        "routing_boundary",
        "adversarial",
      ])
        assert.match(bank, new RegExp(`## ${heading}`));
    }
    assert.match(
      s.read(".github/evals/skills.yaml").toString(),
      /copilot-model: gpt-test/,
    );
    assert.ok(s.read(".github/evals/skills/README.md").length);
  } finally {
    s.dispose();
  }
});

test("symlink capability agrees with a real creation and is cached", () => {
  const capable = canSymlink();
  assert.equal(canSymlink(), capable);
  const s = createSandbox();
  try {
    s.write("target", "data");
    if (capable) {
      s.symlink("link", "target");
      assert.equal(s.read("link").toString(), "data");
    } else assert.throws(() => s.symlink("link", "target"), SymlinkUnavailable);
  } finally {
    s.dispose();
  }
});
