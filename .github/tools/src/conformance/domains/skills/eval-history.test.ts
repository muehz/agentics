/** Compares committed exception files in disposable repositories. */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { writeFile } from "../../testing/files.ts";
import { git, initCheckout } from "../../testing/git-checkout.ts";
import { removeTree } from "../../testing/host.ts";
import { checkEvalHistory } from "./eval-history.ts";

const header = "rule\tcategory\tscenario\tdigest\tdetail";
const row = "eval-bank-skill-name\tedge\tExample\t0123456789abcdef\t/one";
const other = row.replace("/one", "/two");

function checkout(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "eval-history-"));
  t.after(() => removeTree(root));
  initCheckout(root);
  function write(skill: string, rows: string[], eol = "\n") {
    writeFile(
      root,
      `evals/skills/${skill}.tolerated.tsv`,
      [header, ...rows, ""].join(eol),
    );
  }
  function commit() {
    git(root, "add", "-A");
    git(root, "commit", "--allow-empty", "-qm", "fixture");
    return git(root, "rev-parse", "HEAD").trim();
  }
  return { root, write, commit };
}

function added(skill: string, line: number) {
  return {
    rule: "eval-bank-tolerated-added",
    path: `evals/skills/${skill}.tolerated.tsv`,
    message: `tolerated line ${line} adds an exception relative to the base`,
  };
}

test("history identifies every added occurrence by path and line despite equal total row counts", (t) => {
  const { root, write, commit } = checkout(t);
  write("substitution", [row]);
  write("copies", [row, row, other, other]);
  write("source", [row, other]);
  write("destination", [other]);
  write("reordered", [row, other]);
  const base = commit();

  write("substitution", [other]);
  write("copies", [row, row, row, row]);
  write("source", []);
  write("destination", [other, row]);
  write("new", [row]);
  write("reordered", [other, row], "\r\n");
  commit();
  write("substitution", [row]);

  assert.deepEqual(checkEvalHistory(root, base), [
    added("copies", 4),
    added("copies", 5),
    added("destination", 3),
    added("new", 2),
    added("substitution", 2),
  ]);
});

test("history requires a readable base commit even if no companion exists", (t) => {
  const { root, commit } = checkout(t);
  const base = commit();
  const tree = git(root, "rev-parse", "HEAD^{tree}").trim();
  for (const invalid of ["HEAD", base.slice(0, 10), "", "a".repeat(40), tree])
    assert.throws(
      () => checkEvalHistory(root, invalid),
      /eval history: cannot read base commit/,
      invalid,
    );
});

test("PR history requires HEAD to be the supplied merge with the supplied base as first parent", (t) => {
  const { root, write, commit } = checkout(t);
  write("alpha", [row, other, row]);
  const base = commit();
  write("alpha", [other, row]);
  const tip = commit();
  assert.throws(
    () => checkEvalHistory(root, base, tip),
    /expected a two-parent merge/,
  );
  const merge = git(
    root,
    "commit-tree",
    "HEAD^{tree}",
    "-p",
    base,
    "-p",
    tip,
    "-m",
    "merge",
  ).trim();
  git(root, "update-ref", "HEAD", merge);
  assert.throws(
    () => checkEvalHistory(root, base, tip),
    /HEAD does not match the tested merge/,
  );
  assert.throws(
    () => checkEvalHistory(root, tip, merge),
    /first parent does not match the base/,
  );
  assert.deepEqual(checkEvalHistory(root, base, merge), []);
});

test("local history compares an older base without a bank directory and ignores replacement refs", (t) => {
  const { root, write, commit } = checkout(t);
  const base = commit();
  write("alpha", [row]);
  commit();
  write("alpha", [other]);
  const head = commit();
  git(root, "replace", base, head);
  assert.deepEqual(checkEvalHistory(root, base), [added("alpha", 2)]);
});
