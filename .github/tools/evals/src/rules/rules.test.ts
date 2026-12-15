import assert from "node:assert/strict";
import nativeFs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  DIRECTORY_OPEN_OP,
  fromNodeError,
  FilesystemError,
  isNotExist,
} from "../platform/fs-error.ts";
import { computeRootDigest } from "../digest/digest.ts";
import { recordRules } from "./record.ts";
import { freshnessRules } from "./freshness.ts";
import { bankRules } from "./banks.ts";
import {
  assetFiles,
  immediateDirs,
  oneLine,
  readRepoFile,
  RepoLinkError,
} from "./rules.ts";

function checkout() {
  const root = mkdtempSync(path.join(os.tmpdir(), "agentics-rules-"));
  return {
    root,
    write(rel: string, contents = "skill") {
      const full = path.join(root, rel);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, contents);
    },
    dispose() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}
function link(
  t: { skip(message: string): void },
  target: string,
  destination: string,
  type: "file" | "dir",
): boolean {
  try {
    symlinkSync(target, destination, type);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES" || code === "ENOSYS") {
      t.skip(`symlinks unavailable: ${code}`);
      return false;
    }
    throw error;
  }
}

test("asset files are exact names in byte order and permit a non-file leaf", () => {
  const s = checkout();
  try {
    assert.deepEqual(assetFiles(s.root), []);
    s.write("skills/b/SKILL.md");
    s.write("skills/a/SKILL.md");
    s.write("skills/c/skill.md");
    s.write("skills/not-a-directory");
    mkdirSync(path.join(s.root, "skills/d/SKILL.md"), { recursive: true });
    assert.deepEqual(assetFiles(s.root), [
      "skills/a/SKILL.md",
      "skills/b/SKILL.md",
      "skills/d/SKILL.md",
    ]);
    assert.deepEqual(immediateDirs(s.root, "skills"), ["a", "b", "c", "d"]);
  } finally {
    s.dispose();
  }
});

test("negative: symlinked skill listed", (t) => {
  const s = checkout();
  try {
    s.write("skills/real/SKILL.md");
    s.write("target.md");
    if (
      !link(
        t,
        path.join(s.root, "skills/real"),
        path.join(s.root, "skills/linked"),
        "dir",
      )
    )
      return;
    mkdirSync(path.join(s.root, "skills/leaf"));
    if (
      !link(
        t,
        path.join(s.root, "target.md"),
        path.join(s.root, "skills/leaf/SKILL.md"),
        "file",
      )
    )
      return;
    assert.deepEqual(
      assetFiles(s.root),
      ["skills/real/SKILL.md"],
      "symlinked skill listed",
    );
    assert.deepEqual(immediateDirs(s.root, "skills"), ["leaf", "real"]);
    assert.deepEqual(immediateDirs(s.root, "skills/linked"), []);
  } finally {
    s.dispose();
  }
});

test("a symlinked skills root gives no assets", (t) => {
  const s = checkout();
  try {
    s.write("other/a/SKILL.md");
    if (
      !link(t, path.join(s.root, "other"), path.join(s.root, "skills"), "dir")
    )
      return;
    assert.deepEqual(assetFiles(s.root), []);
  } finally {
    s.dispose();
  }
});

test("repository reads validate local paths and preserve missing-file errors", () => {
  const s = checkout();
  try {
    s.write("dir/file", "hello\r\nworld");
    assert.equal(readRepoFile(s.root, "dir/./file"), "hello\r\nworld");
    assert.equal(readRepoFile(s.root, "dir/../dir/file"), "hello\r\nworld");
    assert.throws(() => readRepoFile(s.root, "dir"), {
      message: `read ${path.join(s.root, "dir")}: ${process.platform === "win32" ? "Incorrect function." : "is a directory"}`,
    });
    assert.throws(() => readRepoFile(s.root, "../x"), {
      message: 'non-local repository path "../x"',
    });
    assert.throws(() => readRepoFile(s.root, "/x"), {
      message: 'non-local repository path "/x"',
    });
    assert.throws(() => readRepoFile(s.root, ""), {
      message: 'non-local repository path ""',
    });
    const missing = path.join(s.root, "dir/missing");
    let expected: Error | undefined;
    try {
      lstatSync(missing);
    } catch (error) {
      expected = fromNodeError(
        "lstat",
        missing,
        error as NodeJS.ErrnoException,
      );
    }
    assert.ok(expected);
    assert.throws(
      () => readRepoFile(s.root, "dir/missing"),
      (error: unknown) =>
        isNotExist(error) &&
        error instanceof Error &&
        error.message === expected.message,
    );
    if (process.platform === "win32") {
      for (const rel of ["C:relative", "C:/absolute", "dir/file:stream", "NUL"])
        assert.throws(
          () => readRepoFile(s.root, rel),
          /non-local repository path/,
        );
      assert.equal(readRepoFile(s.root, "dir\\file"), "hello\r\nworld");
    }
  } finally {
    s.dispose();
  }
});

test("repository read refuses a linked component before reading through it", (t) => {
  const s = checkout();
  try {
    s.write("target/file", "must not follow");
    if (
      !link(t, path.join(s.root, "target"), path.join(s.root, "linked"), "dir")
    )
      return;
    assert.throws(
      () => readRepoFile(s.root, "linked/file"),
      (error: unknown) =>
        error instanceof RepoLinkError &&
        error.message === "linked: symlinks are not supported",
    );
    if (
      !link(
        t,
        path.join(s.root, "target/file"),
        path.join(s.root, "file-link"),
        "file",
      )
    )
      return;
    assert.throws(() => readRepoFile(s.root, "file-link"), {
      message: "file-link: symlinks are not supported",
    });
    assert.equal(
      readFileSync(path.join(s.root, "target/file"), "utf8"),
      "must not follow",
    );
  } finally {
    s.dispose();
  }
});

test("immediate directory failures wrap the Go filesystem cause and whitespace is Go-compatible", () => {
  const s = checkout();
  try {
    const missing = path.join(s.root, "skills");
    let expected = "";
    try {
      lstatSync(missing);
    } catch (error) {
      expected = fromNodeError(
        "lstat",
        missing,
        error as NodeJS.ErrnoException,
      ).message;
    }
    assert.throws(() => immediateDirs(s.root, "skills"), {
      message: `skills: reading skills: ${expected}`,
    });
    s.write("file");
    assert.throws(() => immediateDirs(s.root, "file"), {
      message: `skills: reading file: ${process.platform === "win32" ? "open" : DIRECTORY_OPEN_OP} ${path.join(s.root, "file")}: ${process.platform === "win32" ? "The system cannot find the path specified." : "not a directory"}`,
    });
    assert.equal(
      oneLine(" \talpha\r\n\u0085beta\u00a0gamma\uFEFF "),
      "alpha beta gamma\uFEFF",
    );
  } finally {
    s.dispose();
  }
});

test("a trusted checkout-root link preserves asset selection and digest", (t) => {
  const s = checkout();
  const holder = checkout();
  try {
    s.write("skills/tdd/SKILL.md", "normal\n");
    s.write(".github/evals/skills/tdd.md", "bank\n");
    const alias = path.join(holder.root, "checkout");
    if (!link(t, s.root, alias, "dir")) return;
    assert.deepEqual(assetFiles(alias), ["skills/tdd/SKILL.md"]);
    assert.deepEqual(assetFiles(alias), assetFiles(s.root));
    assert.equal(
      computeRootDigest(alias, "tdd"),
      computeRootDigest(s.root, "tdd"),
    );
  } finally {
    holder.dispose();
    s.dispose();
  }
});

test("a linked skills root retains orphan record and empty bank-rule outcomes", (t) => {
  const s = checkout();
  const empty = checkout();
  try {
    s.write("other/tdd/SKILL.md", "sentinel");
    s.write(
      ".github/evals/skills.yaml",
      "model-ladders-reviewed: 2026-01-01\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.2.3\nskills:\n  tdd:\n    last-evaluated: never\n    eval-status: not-run\n",
    );
    if (
      !link(t, path.join(s.root, "other"), path.join(s.root, "skills"), "dir")
    )
      return;
    assert.deepEqual(assetFiles(s.root), []);
    assert.deepEqual(recordRules(s.root), [
      {
        rule: "eval-record-entry",
        path: ".github/evals/skills.yaml",
        message:
          'entry "tdd" names no skill: skills/tdd/SKILL.md does not exist',
      },
    ]);
    assert.deepEqual(freshnessRules(s.root), []);
    const message =
      "skills: no skill directories found — nothing to audit for eval banks";
    assert.throws(() => bankRules(s.root), { message });
    mkdirSync(path.join(empty.root, "skills"));
    assert.throws(() => bankRules(empty.root), { message });
  } finally {
    s.dispose();
    empty.dispose();
  }
});

test("a regular-file skills root selects nothing and retains the bank directory error", () => {
  const s = checkout();
  try {
    s.write("skills", "not a directory");
    assert.deepEqual(assetFiles(s.root), []);
    const full = path.join(s.root, "skills");
    // Go names the failing call: fdopendir on Darwin (internal/poll), getdents
    // as readdirent on other Unix hosts (os/dir_unix.go), open on Windows.
    const op =
      process.platform === "win32"
        ? "open"
        : process.platform === "darwin"
          ? "fdopendir"
          : "readdirent";
    assert.throws(
      () => bankRules(s.root),
      (error) => {
        assert.ok(error instanceof Error);
        assert.equal(
          error.message,
          `skills: reading skills: ${op} ${full}: ${process.platform === "win32" ? "The system cannot find the path specified." : "not a directory"}`,
        );
        assert.ok(error.cause instanceof FilesystemError);
        assert.equal(error.cause.path, full);
        return true;
      },
    );
  } finally {
    s.dispose();
  }
});

test("a bank-ancestor inspection failure prevents content reads and preserves cause and path", (t) => {
  const s = checkout();
  try {
    s.write(".github/evals/skills/tdd.md", "must not read");
    const blocked = path.join(s.root, ".github/evals/skills");
    const sentinel = Object.assign(new Error("inspection sentinel"), {
      code: "EIO",
      path: blocked,
    });
    const lstat = nativeFs.lstatSync;
    const read = nativeFs.readFileSync;
    let reads = 0;
    const inspection = t.mock.method(
      nativeFs,
      "lstatSync",
      (...args: Parameters<typeof nativeFs.lstatSync>) => {
        if (String(args[0]) === blocked) throw sentinel;
        return lstat(...args);
      },
    );
    const content = t.mock.method(
      nativeFs,
      "readFileSync",
      (...args: Parameters<typeof nativeFs.readFileSync>) => {
        reads++;
        return read(...args);
      },
    );
    syncBuiltinESMExports();
    try {
      let text = "";
      assert.throws(
        () => {
          text = readRepoFile(s.root, ".github/evals/skills/tdd.md");
        },
        (error) => {
          assert.ok(error instanceof FilesystemError);
          assert.equal(
            error.message,
            `${process.platform === "win32" ? "GetFileAttributesEx" : "lstat"} ${blocked}: inspection sentinel`,
          );
          assert.equal(error.path, blocked);
          assert.equal(error.cause, sentinel);
          return true;
        },
      );
      assert.equal(text, "");
      assert.equal(reads, 0);
    } finally {
      inspection.mock.restore();
      content.mock.restore();
      syncBuiltinESMExports();
    }
  } finally {
    s.dispose();
  }
});

test("selected skill-leaf inspection failure exposes no assets and preserves its cause", (t) => {
  const s = checkout();
  try {
    s.write("skills/tdd/SKILL.md", "skill");
    const selected = path.join(s.root, "skills/tdd/SKILL.md");
    const sentinel = Object.assign(
      new Error("selected leaf inspection sentinel"),
      { code: "EIO", path: selected },
    );
    const lstat = nativeFs.lstatSync;
    const inspection = t.mock.method(
      nativeFs,
      "lstatSync",
      (...args: Parameters<typeof nativeFs.lstatSync>) => {
        if (String(args[0]) === selected) throw sentinel;
        return lstat(...args);
      },
    );
    syncBuiltinESMExports();
    try {
      let files: string[] = [];
      assert.throws(
        () => {
          files = assetFiles(s.root);
        },
        (error) => {
          assert.ok(error instanceof FilesystemError);
          assert.equal(
            error.message,
            `${process.platform === "win32" ? "GetFileAttributesEx" : "lstat"} ${selected}: selected leaf inspection sentinel`,
          );
          assert.equal(error.path, selected);
          assert.equal(error.cause, sentinel);
          return true;
        },
      );
      assert.deepEqual(files, []);
    } finally {
      inspection.mock.restore();
      syncBuiltinESMExports();
    }
  } finally {
    s.dispose();
  }
});

// readdirSync cannot expose partial names together with an error; this covers metadata only.
test("name-only selection skips failed parent metadata without inspecting unrelated names", (t) => {
  const s = checkout();
  try {
    for (const name of ["a", "bad", "z"])
      s.write(`skills/${name}/SKILL.md`, name);
    s.write("skills/a/aaa", "unrelated");
    const skills = path.join(s.root, "skills");
    const bad = path.join(skills, "bad");
    const unrelated = path.join(skills, "a/aaa");
    const lstat = nativeFs.lstatSync;
    const readdir = nativeFs.readdirSync;
    const calls = new Map<string, number>();
    let unrelatedChecks = 0;
    const inspection = t.mock.method(
      nativeFs,
      "lstatSync",
      (...args: Parameters<typeof nativeFs.lstatSync>) => {
        const name = String(args[0]);
        if (name === unrelated) unrelatedChecks++;
        if (name === bad || name === unrelated)
          throw Object.assign(new Error("parent metadata unavailable"), {
            code: "EIO",
            path: name,
          });
        return lstat(...args);
      },
    );
    const names = t.mock.method(
      nativeFs,
      "readdirSync",
      (...args: Parameters<typeof nativeFs.readdirSync>) => {
        const name = String(args[0]);
        calls.set(name, (calls.get(name) ?? 0) + 1);
        assert.equal(
          args[1],
          undefined,
          "selection must enumerate names without child metadata",
        );
        return readdir(...args);
      },
    );
    syncBuiltinESMExports();
    try {
      assert.deepEqual(assetFiles(s.root), [
        "skills/a/SKILL.md",
        "skills/z/SKILL.md",
      ]);
      assert.equal(calls.get(skills), 1);
      assert.equal(calls.get(path.join(skills, "a")), 1);
      assert.equal(calls.get(path.join(skills, "z")), 1);
      assert.equal(calls.get(bad) ?? 0, 0);
      assert.equal(unrelatedChecks, 0);
    } finally {
      inspection.mock.restore();
      names.mock.restore();
      syncBuiltinESMExports();
    }
  } finally {
    s.dispose();
  }
});
