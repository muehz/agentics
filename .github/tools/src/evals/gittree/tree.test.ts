import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { createSandbox } from "../testing/fixture.ts";
import {
  gitEnvironment,
  resolve,
  mergeBase,
  load,
  prefetchOids,
  revisionTree,
  treeFromFiles,
} from "./tree.ts";

test("validates refs and resolved ids before invoking Git", () => {
  assert.throws(
    () => resolve("missing-repo", "-x"),
    { message: 'invalid ref "-x"' },
    "option reached git",
  );
  assert.throws(() => resolve("missing-repo", ""), {
    message: 'invalid ref ""',
  });
  assert.throws(() => mergeBase("missing-repo", "main", "head"), {
    message: 'merge-base needs resolved commit ids, got "main" and "head"',
  });
  assert.throws(() => load("missing-repo", "main"), {
    message: 'load needs a resolved commit id, got "main"',
  });
});

test("reads a selected commit without path-prefix collisions or byte conversion", () => {
  const s = createSandbox();
  try {
    s.initGit();
    s.write("evals/skills/a.md", Buffer.from([65, 13, 10, 255]));
    s.write("evals/skills.yaml", "settings");
    s.commitAll("base", "2026-01-01T00:00:00Z");
    const base = resolve(s.root, "main");
    s.write("later", "next");
    s.commitAll("tip", "2026-01-02T00:00:00Z");
    const tip = resolve(s.root, "HEAD");
    assert.equal(mergeBase(s.root, base, tip), base);
    assert.throws(() => resolve(s.root, "absent"), {
      message: `resolve "absent": no commit by that name in ${s.root}`,
    });
    const tree = load(s.root, base, "evals/skills");
    assert.deepEqual(
      tree.readFile("evals/skills/a.md"),
      Buffer.from([65, 13, 10, 255]),
    );
    assert.throws(
      () => tree.readFile("evals/skills.yaml"),
      /file does not exist/,
    );
    assert.equal(
      load(s.root, base, "evals/skills.yaml")
        .readFile("evals/skills.yaml")
        .toString(),
      "settings",
    );
    assert.deepEqual(load(s.root, base, "absent").readDir("."), []);
    assert.throws(
      () => load(s.root, "a".repeat(40)),
      /git ls-tree -r -z --full-tree .*: exit status 128:/,
    );
  } finally {
    s.dispose();
  }
});

test("a revision lists exact names before reading blobs and caches selected object IDs", () => {
  const s = createSandbox();
  try {
    s.initGit();
    s.write("Dir/a", "same");
    s.write("Dir/b", "same");
    s.write("Dir/c", "other");
    s.commitAll("inputs", "2026-01-01T00:00:00Z");
    const removeBlob = (name: string) => {
      const oid = execFileSync(
        "git",
        ["-C", s.root, "rev-parse", "HEAD:Dir/" + name],
        { encoding: "utf8" },
      ).trim();
      s.remove(".git/objects/" + oid.slice(0, 2) + "/" + oid.slice(2));
    };
    removeBlob("c");
    const tree = revisionTree(s.root, resolve(s.root, "HEAD"));
    assert.equal(tree.lstat("Dir/c").kind, "file");
    assert.throws(() => tree.lstat("dir/c"), /file does not exist/);
    assert.deepEqual(
      tree.readDir("Dir").map((entry) => entry.name),
      ["a", "b", "c"],
    );
    assert.throws(() => tree.readFile("Dir/c"), /cat-file/);
    const bytes = tree.readFile("Dir/a");
    bytes[0] = 0;
    removeBlob("a");
    assert.equal(tree.readFile("Dir/b").toString(), "same");
    assert.equal(tree.stat("Dir/a").size, 4);
  } finally {
    s.dispose();
  }
});

test("loads committed symlink blobs without following them and drops submodules", () => {
  const s = createSandbox();
  try {
    s.initGit();
    s.write("target", "target bytes");
    s.commitAll("base", "2026-01-01T00:00:00Z");
    const base = resolve(s.root, "HEAD");
    const git = (args: string[], input?: string) =>
      execFileSync("git", ["-C", s.root, ...args], { input, encoding: "utf8" });
    const oid = git(["hash-object", "-w", "--stdin"], "target").trim();
    git(["update-index", "--add", "--cacheinfo", `120000,${oid},link`]);
    git(["update-index", "--add", "--cacheinfo", `160000,${base},module`]);
    const treeId = git(["write-tree"]).trim();
    const tree = load(s.root, base);
    assert.equal(tree.readFile("target").toString(), "target bytes");
    // Resolve only accepts commits; commit-tree creates a commit from the staged index without checking it out.
    const commit = execFileSync(
      "git",
      [
        "-C",
        s.root,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.com",
        "commit-tree",
        treeId,
        "-p",
        base,
      ],
      { input: "links\n", encoding: "utf8" },
    ).trim();
    const linked = load(s.root, commit);
    const orphan = execFileSync(
      "git",
      [
        "-C",
        s.root,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.com",
        "commit-tree",
        treeId,
      ],
      { input: "unrelated\n", encoding: "utf8" },
    ).trim();
    assert.throws(() => mergeBase(s.root, base, orphan), {
      message: `no merge base between ${base} and ${orphan}; a shallow clone may lack the history`,
    });
    assert.equal(linked.lstat("link").kind, "symlink");
    assert.throws(() => linked.readFile("link"), {
      message: "open link: symlinks are not followed",
    });
    assert.throws(() => linked.stat("link"), {
      message: "open link: symlinks are not followed",
    });
    assert.equal(linked.readLink("link"), "target");
    assert.throws(() => linked.lstat("module"), /file does not exist/);
    const revision = revisionTree(s.root, commit);
    assert.equal(revision.lstat("link").kind, "symlink");
    assert.equal(revision.lstat("module").kind, "dir");
    assert.deepEqual(revision.readDir("module"), []);
  } finally {
    s.dispose();
  }
});

test("in-memory tree validates names, sorts bytewise, and does not expose mutable bytes", () => {
  const source = Buffer.from("one");
  const tree = treeFromFiles([
    { path: "dir/z", data: source },
    { path: "dir/a", data: "two", mode: "100755" },
    { path: "link", data: "dir/a", mode: "120000" },
  ]);
  source[0] = 0;
  const read = tree.readFile("dir/z");
  read[0] = 0;
  assert.equal(tree.readFile("dir/z").toString(), "one");
  assert.deepEqual(
    tree.readDir("dir").map((e) => e.name),
    ["a", "z"],
  );
  assert.equal(tree.stat("dir").kind, "dir");
  assert.throws(() => tree.readFile("../outside"), /invalid argument/);
  assert.throws(() => tree.readDir("dir/a"), /not a directory/);
  assert.throws(() => tree.lstat("missing\0name"), {
    message: "lstat missing\0name: file does not exist",
    kind: "not-exist",
  });
  const nulTree = treeFromFiles([
    { path: "in\0memory", data: "valid fs path" },
  ]);
  assert.equal(nulTree.readFile("in\0memory").toString(), "valid fs path");
});

// Go TestGitFailuresCarryStderr.
test("Git command failures retain missing-tree and nonrepository stderr", () => {
  const repository = createSandbox();
  const notRepository = createSandbox();
  try {
    repository.initGit();
    repository.write("skills/demo/SKILL.md", "Skill\n");
    repository.commitAll("fixture", "2026-01-01T00:00:00Z");
    const missing = "0".repeat(40);
    assert.throws(
      () => load(repository.root, missing, "skills"),
      (error) => {
        assert.ok(error instanceof Error);
        assert.ok(
          error.message.includes(`git ls-tree -r -z --full-tree ${missing}`),
        );
        assert.ok(error.message.includes("fatal: not a tree object"));
        assert.equal(error.message.endsWith(": "), false);
        return true;
      },
    );
    assert.throws(
      () => resolve(notRepository.root, "HEAD"),
      (error) => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.includes('resolve "HEAD": git rev-parse'));
        assert.ok(error.message.includes("not a git repository"));
        assert.equal(error.message.endsWith(": "), false);
        return true;
      },
    );
  } finally {
    repository.dispose();
    notRepository.dispose();
  }
});

test("accepts only whole 40- or 64-digit lowercase hex commit ids", () => {
  const s = createSandbox();
  try {
    s.initGit();
    s.commitAll("base", "2026-01-01T00:00:00Z");
    const base = resolve(s.root, "HEAD");
    for (const id of [
      `${base}0`,
      `x${base}`,
      `${base}${"0".repeat(23)}`,
      `${base}${"g".repeat(24)}`,
      base.toUpperCase(),
    ])
      assert.throws(() => load(s.root, id), {
        message: `load needs a resolved commit id, got "${id}"`,
      });
    // A SHA-256 length id passes validation and reaches Git, which rejects it in a SHA-1 repository.
    const long = "a".repeat(64);
    assert.throws(() => mergeBase(s.root, long, long), {
      message: new RegExp(`^git merge-base ${long} ${long}: exit status 128: `),
    });
  } finally {
    s.dispose();
  }
});

test("reports each Git failure with its exact command, status, and trimmed stderr", () => {
  const s = createSandbox();
  const notRepository = createSandbox();
  try {
    s.initGit();
    s.write("a b.md", "spaced");
    s.write("empty", "");
    s.commitAll("base", "2026-01-01T00:00:00Z");
    const base = resolve(s.root, "HEAD");
    const missing = "a".repeat(40);
    // A non-quiet merge-base failure keeps Git's message rather than claiming a missing merge base.
    assert.throws(() => mergeBase(s.root, base, missing), {
      message: new RegExp(
        `^git merge-base ${base} ${missing}: exit status 128: fatal: .*${missing}$`,
      ),
    });
    // Exit status 128 with empty stderr is not the quiet "no such commit" failure.
    assert.throws(() => resolve(s.root, "HEAD@{9}"), {
      message:
        'resolve "HEAD@{9}": git rev-parse --verify --quiet HEAD@{9}^{commit}: exit status 128',
    });
    // Exit status 1 with stderr is not quiet either: a tree does not peel to a commit.
    const tree = execFileSync(
      "git",
      ["-C", s.root, "rev-parse", "HEAD^{tree}"],
      { encoding: "utf8" },
    ).trim();
    assert.throws(
      () => resolve(s.root, tree),
      (error) => {
        assert.ok(error instanceof Error);
        assert.match(
          error.message,
          new RegExp(
            `^resolve "${tree}": git rev-parse --verify --quiet ${tree}\\^\\{commit\\}: exit status 1: error: \\S`,
          ),
        );
        return true;
      },
    );
    assert.throws(
      () => resolve(notRepository.root, "HEAD"),
      (error) => {
        assert.ok(error instanceof Error);
        assert.match(
          error.message,
          /^resolve "HEAD": git rev-parse --verify --quiet HEAD\^\{commit\}: exit status 128: fatal: not a git repository[^\n]*$/,
        );
        assert.ok(error.cause instanceof Error);
        assert.match(
          error.cause.message,
          /^git rev-parse --verify --quiet HEAD\^\{commit\}: exit status 128: fatal: not a git repository/,
        );
        return true;
      },
    );
    // Git receives each argument intact, without shell word splitting.
    assert.equal(
      load(s.root, base, "a b.md").readFile("a b.md").toString(),
      "spaced",
    );
    const loaded = load(s.root, base);
    assert.equal(loaded.readFile("empty").length, 0);
    assert.deepEqual(loaded.readDir("."), [
      { name: "a b.md", kind: "file" },
      { name: "empty", kind: "file" },
    ]);
  } finally {
    s.dispose();
    notRepository.dispose();
  }
});

test("reads a symlink's stored target and refuses invalid and missing names", () => {
  const tree = treeFromFiles([
    { path: "dir/a", data: "two" },
    { path: "dir/link", data: "../outside/a", mode: "120000" },
  ]);
  assert.equal(tree.readLink("dir/link"), "../outside/a");
  assert.throws(() => tree.readLink("../link"), {
    message: "readlink ../link: invalid argument",
    kind: "other",
  });
  assert.throws(() => tree.readLink("dir/absent"), {
    message: "readlink dir/absent: file does not exist",
    kind: "not-exist",
  });
});

test("negative: a path that is not a symlink has no stored target", () => {
  const tree = treeFromFiles([{ path: "dir/a", data: "two" }]);
  for (const name of ["dir/a", "dir", "."])
    assert.throws(() => tree.readLink(name), {
      message: `readlink ${name}: invalid argument`,
      kind: "other",
    });
});

test("shared revisionTree blob cache deduplicates identical OIDs across commits", () => {
  const s = createSandbox();
  try {
    s.initGit();
    s.write("shared.txt", "unchanged content\n");
    s.write("edited.txt", "v1\n");
    s.commitAll("base", "2026-01-01T00:00:00Z");
    const base = resolve(s.root, "HEAD");
    s.write("edited.txt", "v2\n");
    s.commitAll("head", "2026-01-02T00:00:00Z");
    const head = resolve(s.root, "HEAD");

    const shared = new Map<string, Buffer>();
    const baseTree = revisionTree(s.root, base, undefined, shared);
    const headTree = revisionTree(s.root, head, undefined, shared);
    const sharedOid = baseTree.oidOf("shared.txt")!;
    assert.equal(sharedOid, headTree.oidOf("shared.txt"));
    prefetchOids(
      s.root,
      [sharedOid, baseTree.oidOf("edited.txt")!, headTree.oidOf("edited.txt")!],
      shared,
    );
    assert.equal(shared.size, 3);
    // Remove shared blob from .git/objects to prove headTree serves from shared cache.
    s.remove(
      ".git/objects/" + sharedOid.slice(0, 2) + "/" + sharedOid.slice(2),
    );
    assert.equal(
      headTree.readFile("shared.txt").toString(),
      "unchanged content\n",
    );
    assert.equal(baseTree.readFile("edited.txt").toString(), "v1\n");
    assert.equal(headTree.readFile("edited.txt").toString(), "v2\n");
  } finally {
    s.dispose();
  }
});

test("validPath accepts valid astral surrogate pairs and rejects lone surrogates", () => {
  const astral = "dir/🚀-note.md";
  const tree = treeFromFiles([{ path: astral, data: "ok" }]);
  assert.equal(tree.lstat(astral).kind, "file");
  assert.equal(tree.readFile(astral).toString(), "ok");
  assert.deepEqual(tree.readDir("dir"), [{ name: "🚀-note.md", kind: "file" }]);

  for (const invalid of [
    "dir/\ud800.md",
    "dir/\udc00.md",
    "dir/\udc00\ud800.md",
    "dir/\ud800/\udc00.md",
    "dir/\ud83d",
  ]) {
    assert.throws(() => tree.lstat(invalid), /invalid argument/, invalid);
    assert.throws(
      () => treeFromFiles([{ path: invalid, data: "bad" }]),
      /invalid argument/,
      invalid,
    );
  }
});

test("ignores local Git replacement objects across load, revisionTree, and mergeBase", () => {
  const s = createSandbox();
  try {
    s.initGit();
    const gitEnv = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => !key.toUpperCase().startsWith("GIT_"),
        ),
      ),
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.com",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.com",
      GIT_AUTHOR_DATE: "2026-01-02T00:00:00Z",
      GIT_COMMITTER_DATE: "2026-01-02T00:00:00Z",
      GIT_CONFIG_NOSYSTEM: "1",
    };
    const git = (args: string[]) =>
      execFileSync(
        "git",
        ["-C", s.root, "-c", "commit.gpgsign=false", ...args],
        {
          env: gitEnv,
          encoding: "utf8",
        },
      ).trim();
    s.write("file.txt", "original");
    s.commitAll("base", "2026-01-01T00:00:00Z");
    const base = resolve(s.root, "HEAD");
    s.write("file.txt", "replaced");
    s.commitAll("later", "2026-01-02T00:00:00Z");
    const later = resolve(s.root, "HEAD");
    const laterTree = git(["rev-parse", `${later}^{tree}`]);
    const orphan = git(["commit-tree", laterTree, "-m", "orphan replacement"]);
    git(["replace", base, orphan]);

    // Plain Git honors the local replacement.
    assert.equal(git(["show", `${base}:file.txt`]), "replaced");

    // gittree reads the real underlying commit and ancestry.
    assert.equal(
      load(s.root, base, "file.txt").readFile("file.txt").toString(),
      "original",
    );
    assert.equal(
      revisionTree(s.root, base).readFile("file.txt").toString(),
      "original",
    );
    assert.equal(mergeBase(s.root, base, later), base);
  } finally {
    s.dispose();
  }
});

test("gitEnvironment overrides existing GIT_NO_REPLACE_OBJECTS entries", () => {
  const posix = gitEnvironment(
    {
      GIT_NO_REPLACE_OBJECTS: "0",
      GIT_GRAFT_FILE: "/tmp/grafts",
      PATH: "/usr/bin",
    },
    "linux",
  );
  assert.equal(posix["GIT_NO_REPLACE_OBJECTS"], "1");
  assert.equal("GIT_GRAFT_FILE" in posix, false);
  assert.equal(posix["PATH"], "/usr/bin");

  const win = gitEnvironment(
    {
      git_no_replace_objects: "0",
      git_graft_file: "C:\\temp\\grafts",
      Path: "C:\\Windows",
    },
    "win32",
  );
  assert.equal(win["GIT_NO_REPLACE_OBJECTS"], "1");
  assert.equal("git_no_replace_objects" in win, false);
  assert.equal("git_graft_file" in win, false);
  assert.equal(win["Path"], "C:\\Windows");
});

test("gitEnvironment isolates Git config, disables executable hooks, and strips relative PATH entries", () => {
  const posix = gitEnvironment(
    {
      GIT_CONFIG_GLOBAL: "/tmp/user.gitconfig",
      GIT_CONFIG_SYSTEM: "/etc/gitconfig",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.fsmonitor",
      GIT_CONFIG_VALUE_0: "sh -c 'echo bad'",
      GIT_CONFIG_PARAMETERS: "'core.fsmonitor=true'",
      GIT_DIR: "/tmp/other.git",
      GIT_EXTERNAL_DIFF: "/tmp/ext-diff",
      PATH: ".:./bin:/usr/bin:/bin",
    },
    "linux",
  );
  assert.equal(posix["GIT_CONFIG_GLOBAL"], "/dev/null");
  assert.equal(posix["GIT_CONFIG_SYSTEM"], "/dev/null");
  assert.equal(posix["GIT_CONFIG_NOSYSTEM"], "1");
  assert.equal(posix["GIT_ATTR_NOSYSTEM"], "1");
  assert.equal(posix["GIT_NO_REPLACE_OBJECTS"], "1");
  assert.equal(posix["GIT_TERMINAL_PROMPT"], "0");
  assert.equal(posix["GIT_PAGER"], "cat");
  for (const stripped of [
    "GIT_CONFIG_COUNT",
    "GIT_CONFIG_KEY_0",
    "GIT_CONFIG_VALUE_0",
    "GIT_DIR",
    "GIT_EXTERNAL_DIFF",
  ]) {
    assert.equal(stripped in posix, false, `${stripped} should be stripped`);
  }
  assert.equal(posix["PATH"], "/usr/bin:/bin");
  for (const param of [
    "'core.fsmonitor=false'",
    "'core.untrackedCache=false'",
    "'core.hooksPath=/dev/null'",
    "'core.excludesFile='",
    "'core.attributesFile='",
    "'core.commitGraph=false'",
    "'diff.external='",
    "'protocol.allow=never'",
    "'credential.helper='",
  ]) {
    assert.ok(
      posix["GIT_CONFIG_PARAMETERS"]?.includes(param),
      `expected GIT_CONFIG_PARAMETERS to include ${param}`,
    );
  }

  const win = gitEnvironment(
    {
      git_config_global: "C:\\Users\\demo\\.gitconfig",
      git_config_count: "1",
      git_config_key_0: "core.fsmonitor",
      git_config_value_0: "evil.cmd",
      Path: ".;relative\\bin;C:\\Windows\\System32",
    },
    "win32",
  );
  assert.equal(win["GIT_CONFIG_GLOBAL"], "");
  assert.equal(win["GIT_CONFIG_SYSTEM"], "");
  assert.equal("git_config_global" in win, false);
  assert.equal("git_config_count" in win, false);
  assert.equal("git_config_key_0" in win, false);
  assert.equal("git_config_value_0" in win, false);
  assert.equal(win["Path"], "C:\\Windows\\System32");

  const scoped = gitEnvironment(
    { PATH: "/repo/bin:/usr/bin" },
    "linux",
    "/repo",
  );
  assert.equal(scoped["PATH"], "/usr/bin");
  assert.ok(
    scoped["GIT_CONFIG_PARAMETERS"]?.includes("'safe.directory=/repo'"),
    "expected safe.directory for scoped repository",
  );
});

test("mergeBase rejects local .git/info/grafts", () => {
  const s = createSandbox();
  try {
    s.initGit();
    const gitEnv = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => !key.toUpperCase().startsWith("GIT_"),
        ),
      ),
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.com",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.com",
      GIT_AUTHOR_DATE: "2026-01-02T00:00:00Z",
      GIT_COMMITTER_DATE: "2026-01-02T00:00:00Z",
      GIT_CONFIG_NOSYSTEM: "1",
    };
    const git = (args: string[]) =>
      execFileSync(
        "git",
        ["-C", s.root, "-c", "commit.gpgsign=false", ...args],
        { env: gitEnv, encoding: "utf8" },
      ).trim();
    s.write("file.txt", "original");
    s.commitAll("base", "2026-01-01T00:00:00Z");
    const base = resolve(s.root, "HEAD");
    const baseTree = git(["rev-parse", `${base}^{tree}`]);
    const orphan = git(["commit-tree", baseTree, "-m", "orphan"]);
    s.write(".git/info/grafts", `${orphan} ${base}\n`);

    assert.throws(() => mergeBase(s.root, base, orphan), /graft/);
  } finally {
    s.dispose();
  }
});
