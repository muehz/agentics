import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSandbox,
  SymlinkUnavailable,
  type Sandbox,
} from "../compare/fixture.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { checkPaths, dispatchSkillLimit, selectSkills } from "./select.ts";

const symlinkSkip =
  "creating symlinks needs developer mode or elevation on Windows";
const escapePrefix = "candidate symlink escapes the checkout: ";

function withSkills(names: string[], body: (sandbox: Sandbox) => void): void {
  const sandbox = createSandbox();
  try {
    for (const name of names)
      sandbox.write(`skills/${name}/SKILL.md`, `# ${name}\n`);
    body(sandbox);
  } finally {
    sandbox.dispose();
  }
}

// Runs a symlink case, or reports the skip when the host cannot create links.
function withLinks(
  t: test.TestContext,
  body: (sandbox: Sandbox) => void,
): void {
  const sandbox = createSandbox();
  try {
    body(sandbox);
  } catch (error) {
    if (!(error instanceof SymlinkUnavailable)) throw error;
    t.skip(symlinkSkip);
  } finally {
    sandbox.dispose();
  }
}

test("the skill cap is three", () => {
  assert.equal(dispatchSkillLimit, 3);
});

test('value "a, b c,a" with three skills, selectSkills, selected [a,b,c]', () => {
  withSkills(["a", "b", "c"], ({ root }) => {
    assert.deepEqual(selectSkills("a, b c,a", root), {
      selected: ["a", "b", "c"],
      omitted: [],
    });
  });
});

// oracle: TestSelectionValidation
test("Go vector with a newline, a duplicate and a fourth name, selectSkills, the fourth omitted", () => {
  withSkills(["a", "b", "c", "d"], ({ root }) => {
    assert.deepEqual(selectSkills("a, b a\nc d", root), {
      selected: ["a", "b", "c"],
      omitted: ["d"],
    });
  });
});

test("four distinct names, selectSkills, three selected and the fourth omitted in first-seen order", () => {
  withSkills(["d", "c", "b", "a"], ({ root }) => {
    const selection = selectSkills("d,c b a", root);
    assert.deepEqual(selection.selected, ["d", "c", "b"]);
    assert.deepEqual(selection.omitted, ["a"]);
  });
});

test("Unicode separators, selectSkills, U+0085 and U+00A0 split and U+FEFF does not", () => {
  withSkills(["a", "b", "c"], ({ root }) => {
    assert.deepEqual(selectSkills("a\u0085b\u00a0c", root).selected, [
      "a",
      "b",
      "c",
    ]);
    assert.throws(
      () => selectSkills("a\ufeffb", root),
      /^Error: unsafe skill identifier /,
    );
  });
});

// oracle: TestSelectionValidation (unsafe skill identifier)
test('negative: value "a,../x", selectSkills, the name validation message', () => {
  withSkills(["a"], ({ root }) => {
    assert.throws(() => selectSkills("a,../x", root), {
      message: `unsafe skill identifier "../x": use one directory name with letters, digits, '-' or '_'`,
    });
  });
});

test('negative: value "missing,../x", selectSkills, the unknown skill reported first', () => {
  withSkills([], ({ root }) => {
    assert.throws(() => selectSkills("missing,../x", root), {
      message: "unknown skill: missing",
    });
  });
});

test("negative: a name with no SKILL.md, selectSkills, unknown skill: z", () => {
  withSkills(["a"], ({ root }) => {
    assert.throws(() => selectSkills("a z", root), {
      message: "unknown skill: z",
    });
  });
});

test("negative: SKILL.md is a directory, selectSkills, unknown skill: d", () => {
  withSkills([], (sandbox) => {
    sandbox.write("skills/d/SKILL.md/inner", "x");
    assert.throws(() => selectSkills("d", sandbox.root), {
      message: "unknown skill: d",
    });
  });
});

// oracle: TestSelectionValidation (unknown skill: missing after three valid names)
test("negative: three valid skills then an invalid or unknown name, selectSkills, error rather than omission", () => {
  withSkills(["a", "b", "c"], ({ root }) => {
    assert.throws(() => selectSkills("a b c ../x", root), {
      message: `unsafe skill identifier "../x": use one directory name with letters, digits, '-' or '_'`,
    });
    assert.throws(() => selectSkills("a b c missing", root), {
      message: "unknown skill: missing",
    });
    assert.throws(() => selectSkills("a b c d missing", root), {
      message: "unknown skill: d",
    });
  });
});

// oracle: TestSelectionValidation (empty value)
test("negative: whitespace-only value, selectSkills, the explicit-names message", () => {
  withSkills([], ({ root }) => {
    for (const value of ["", " , \t\n", "\u00a0"])
      assert.throws(() => selectSkills(value, root), {
        message:
          "skills must be explicit directory names separated by spaces or commas",
      });
  });
});

// oracle: TestDispatchRejectsExternalSymlink
test("negative: tracked symlink to ../outside, checkPaths, the escape message naming the link", (t) => {
  withLinks(t, (sandbox) => {
    sandbox.write("../outside", "x");
    sandbox.write("plain.txt", "x");
    sandbox.symlink("dir/link", "../../outside");
    sandbox.initGit();
    sandbox.commitAll("fixture", "2000-01-01T00:00:00Z");
    assert.throws(() => checkPaths(sandbox.root), {
      message: `${escapePrefix}dir/link`,
    });
  });
});

test("tracked symlinks inside the checkout, checkPaths, passes", (t) => {
  withLinks(t, (sandbox) => {
    sandbox.write("target.txt", "x");
    sandbox.write("..data/file", "x");
    sandbox.symlink("link", "target.txt");
    sandbox.symlink("dotted", "..data/file");
    sandbox.initGit();
    sandbox.commitAll("fixture", "2000-01-01T00:00:00Z");
    checkPaths(sandbox.root);
  });
});

test("negative: a dangling tracked symlink, checkPaths, a not-exist error rather than the escape", (t) => {
  withLinks(t, (sandbox) => {
    sandbox.symlink("dangling", "missing-target");
    sandbox.initGit();
    sandbox.commitAll("fixture", "2000-01-01T00:00:00Z");
    assert.throws(
      () => checkPaths(sandbox.root),
      (error: Error) =>
        isNotExist(error) && !error.message.startsWith(escapePrefix),
    );
  });
});

test("negative: a tracked file missing from the working tree, checkPaths, a not-exist error", () => {
  const sandbox = createSandbox();
  try {
    sandbox.write("gone.txt", "x");
    sandbox.initGit();
    sandbox.commitAll("fixture", "2000-01-01T00:00:00Z");
    sandbox.remove("gone.txt");
    assert.throws(
      () => checkPaths(sandbox.root),
      (error: Error) =>
        isNotExist(error) && !error.message.startsWith(escapePrefix),
    );
  } finally {
    sandbox.dispose();
  }
});

test("negative: a directory that is not a repository, checkPaths, list candidate files: exit status 128", () => {
  const root = mkdtempSync(
    join(realpathSync(tmpdir()), "agentics-dispatch-nogit-"),
  );
  try {
    assert.throws(() => checkPaths(root), {
      message: "list candidate files: exit status 128",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("tracked symlink to the checkout root, checkPaths, passes because the relative result is .", (t) => {
  withLinks(t, (sandbox) => {
    try {
      symlinkSync(".", join(sandbox.root, "self"), "dir");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
      throw new SymlinkUnavailable(error);
    }
    sandbox.initGit();
    sandbox.commitAll("fixture", "2000-01-01T00:00:00Z");
    checkPaths(sandbox.root);
  });
});
