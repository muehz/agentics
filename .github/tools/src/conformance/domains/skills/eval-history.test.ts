/** Compares committed exception files in disposable repositories. */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { MARKER } from "../../check.ts";
import { main } from "../../run.ts";
import { fakeHost } from "../../testing/fake-host.ts";
import { writeFile } from "../../testing/files.ts";
import { git, initCheckout } from "../../testing/git-checkout.ts";
import { removeTree } from "../../testing/host.ts";
import { withSkillsRepo } from "../../testing/skills-repo.ts";
import { writeStandardsBaseline } from "../../testing/standards-baseline.ts";
import { checkEvalHistory } from "./eval-history.ts";

const header = "rule\tcategory\tscenario\tdigest\tdetail";
const row = "eval-bank-skill-name\tedge\tExample\t0123456789abcdef\t/one";
const other = row.replace("/one", "/two");

function checkout(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "eval-history-"));
  t.after(() => removeTree(root));
  return history(root);
}

function history(root: string) {
  initCheckout(root);
  function write(skill: string, rows: string[], eol = "\n") {
    writeFile(
      root,
      `.github/evals/skills/${skill}.tolerated.tsv`,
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

async function audit(root: string, env: NodeJS.ProcessEnv) {
  writeStandardsBaseline(root);
  writeFile(root, MARKER, "{}\n");
  writeFile(
    root,
    "compare.mjs",
    'console.log(\'{"done":true,"failures":0}\');\n',
  );
  const host = fakeHost({
    env: { AGX_CONFORMANCE_EVALS_CLI: path.join(root, "compare.mjs"), ...env },
  });
  const status = await main(["skills", "--repo", root], host);
  return { status, stderr: host.stderr(), stdout: host.stdout() };
}

test("offline eval contract CLI warns once on a snapshot without a comparison base", async () => {
  await withSkillsRepo(async (root) => {
    assert.deepEqual(await audit(root, {}), {
      status: 0,
      stderr: "eval history: no comparison base, checking the snapshot only\n",
      stdout: "PASS skills\n",
    });
  });
});

test("offline eval contract CLI compares a local base to committed HEAD and rejects an unreadable base", async () => {
  await withSkillsRepo(async (root) => {
    const { write, commit } = history(root);
    const base = commit();
    write("docs", [row]);
    commit();
    write("docs", []);
    const result = await audit(root, { AGX_EVAL_BASE: base });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /^FAIL skills \[eval-bank-tolerated-added\] \.github\/evals\/skills\/docs\.tolerated\.tsv: tolerated line 2/m,
    );
    for (const invalid of ["", "a".repeat(40)]) {
      const invalidBase = await audit(root, { AGX_EVAL_BASE: invalid });
      assert.equal(invalidBase.status, 1);
      assert.match(
        invalidBase.stderr,
        /ERROR skills: audit could not run: eval history: cannot read base commit/,
      );
    }
  });
});

test("offline eval contract CLI binds a fork PR to its event base and tested merge despite a local override", async () => {
  await withSkillsRepo(async (root) => {
    const { commit } = history(root);
    const base = commit();
    writeFile(root, "assets/icon.svg", "<svg/>");
    const tip = commit();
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
    const event = {
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_SHA: merge,
      AGX_EVAL_PR_BASE: base,
      AGX_EVAL_BASE: "invalid",
    };
    assert.deepEqual(await audit(root, event), {
      status: 0,
      stderr: "",
      stdout: "PASS skills\n",
    });
    for (const [changes, message] of [
      [
        { AGX_EVAL_PR_BASE: "", AGX_EVAL_BASE: base },
        /missing PR base or merge/,
      ],
      [{ GITHUB_SHA: undefined }, /missing PR base or merge/],
      [{ GITHUB_SHA: tip }, /HEAD does not match the tested merge/],
      [{ AGX_EVAL_PR_BASE: tip }, /first parent does not match the base/],
    ] as const) {
      const result = await audit(root, { ...event, ...changes });
      assert.equal(result.status, 1);
      assert.match(result.stderr, message);
    }
  });
});

test("offline eval contract CLI still rejects an invalid bank when history matches", async () => {
  await withSkillsRepo(async (root) => {
    const { commit } = history(root);
    writeFile(root, ".github/evals/skills/docs.md", "# Missing categories\n");
    const base = commit();
    commit();
    const result = await audit(root, { AGX_EVAL_BASE: base });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /^FAIL skills \[eval-bank-heading\] \.github\/evals\/skills\/docs\.md/m,
    );
    assert.doesNotMatch(
      result.stderr,
      /eval history:|eval-bank-tolerated-added/,
    );
  });
});

function added(skill: string, line: number) {
  return {
    rule: "eval-bank-tolerated-added",
    path: `.github/evals/skills/${skill}.tolerated.tsv`,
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
