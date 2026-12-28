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

/**
 * Builds the merges GitHub tests for a PR stack. Each layer's head is merged into the merge commit of the layer below
 * it, or into main for the bottom layer, while the event reports the lower layer's head as the base.
 */
function stack(t: TestContext, { root, write, commit } = checkout(t)) {
  const merge = (tree: string, ...parents: string[]) =>
    git(
      root,
      "commit-tree",
      `${tree}^{tree}`,
      ...parents.flatMap((parent) => ["-p", parent]),
      "-m",
      "merge",
    ).trim();
  const main = commit();
  write("lower", [row]);
  const lowerHead = commit();
  const lowerMerge = merge(lowerHead, main, lowerHead);
  const middleHead = commit();
  const middleMerge = merge(middleHead, lowerMerge, middleHead);
  const topHead = commit();
  const topMerge = merge(topHead, middleMerge, topHead);

  /** Fetches one commit the way the Skills job does, so nothing below its parents is available. */
  function fetched(tested: string, depth = 2) {
    const shallow = mkdtempSync(path.join(tmpdir(), "eval-history-shallow-"));
    t.after(() => removeTree(shallow));
    initCheckout(shallow);
    git(root, "update-ref", "refs/heads/tested", tested);
    git(
      shallow,
      "fetch",
      "-q",
      "--no-tags",
      `--depth=${depth}`,
      root,
      "tested",
    );
    git(shallow, "checkout", "-q", "--detach", tested);
    return shallow;
  }
  return {
    root,
    write,
    commit,
    merge,
    fetched,
    main,
    lowerHead,
    lowerMerge,
    middleHead,
    middleMerge,
    topHead,
    topMerge,
  };
}

test("PR history accepts each layer of a stack from a depth-2 checkout that lacks the event base", (t) => {
  const s = stack(t);
  assert.deepEqual(
    checkEvalHistory(s.fetched(s.lowerMerge), s.main, s.lowerMerge),
    [added("lower", 2)],
  );
  for (const [base, tested] of [
    [s.lowerHead, s.middleMerge],
    [s.middleHead, s.topMerge],
  ] as const) {
    const root = s.fetched(tested);
    assert.throws(() => git(root, "cat-file", "-e", base), base);
    assert.deepEqual(checkEvalHistory(root, base, tested), []);
  }
});

test("PR history reports an exception on the layer that adds it and not on the layers above", (t) => {
  const s = stack(t);
  assert.deepEqual(
    checkEvalHistory(s.fetched(s.middleMerge), s.lowerHead, s.middleMerge),
    [],
  );
  s.write("middle", [row]);
  const head = s.commit();
  const tested = s.merge(head, s.lowerMerge, head);
  assert.deepEqual(checkEvalHistory(s.fetched(tested), s.lowerHead, tested), [
    added("middle", 2),
  ]);
  const above = s.merge(head, tested, s.commit());
  assert.deepEqual(checkEvalHistory(s.fetched(above), head, above), []);
});

test("PR history rejects a base that the tested merge's first parent does not record as its merged head", (t) => {
  const s = stack(t);
  const tree = s.topHead;
  for (const [name, base, first] of [
    ["unknown commit", "a".repeat(40), s.lowerMerge],
    ["the lower merge's own base", s.main, s.lowerMerge],
    ["the tested PR's head", s.middleHead, s.lowerMerge],
    ["a head two layers down", s.lowerHead, s.middleMerge],
    ["the parent of a single-parent commit", s.lowerHead, s.middleHead],
    [
      "the second parent of an octopus",
      s.lowerHead,
      s.merge(tree, s.main, s.lowerHead, s.middleHead),
    ],
    [
      "the third parent of an octopus",
      s.lowerHead,
      s.merge(tree, s.main, s.middleHead, s.lowerHead),
    ],
  ] as const) {
    // Git drops a repeated parent, so the second parent must differ from every first parent above.
    const tested = s.merge(tree, first, s.topHead);
    assert.throws(
      () => checkEvalHistory(s.fetched(tested), base, tested),
      /eval history: first parent does not match the base/,
      name,
    );
  }
});

test("PR history requires the first parent's commit to be available", (t) => {
  const s = stack(t);
  const shallow = s.fetched(s.middleMerge, 1);
  assert.throws(
    () => checkEvalHistory(shallow, s.lowerHead, s.middleMerge),
    /eval history: cannot read first parent/,
  );
});

test("offline eval contract CLI passes an upper layer of a PR stack", async () => {
  await withSkillsRepo(async (root) => {
    const { commit } = history(root);
    const merge = (...parents: string[]) =>
      git(
        root,
        "commit-tree",
        "HEAD^{tree}",
        ...parents.flatMap((parent) => ["-p", parent]),
        "-m",
        "merge",
      ).trim();
    const main = commit();
    const lowerHead = commit();
    const head = commit();
    const tested = merge(merge(main, lowerHead), head);
    git(root, "update-ref", "HEAD", tested);
    assert.deepEqual(
      await audit(root, {
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_SHA: tested,
        AGX_EVAL_PR_BASE: lowerHead,
      }),
      { status: 0, stderr: "", stdout: "PASS skills\n" },
    );
  });
});

test("offline eval contract CLI checks only additions on the tested PR in a shallow checkout", async (t) => {
  await withSkillsRepo(async (root) => {
    const s = stack(t, history(root));
    const upper = s.fetched(s.middleMerge);
    assert.throws(() => git(upper, "cat-file", "-e", s.lowerHead));
    assert.deepEqual(
      await audit(upper, {
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_SHA: s.middleMerge,
        AGX_EVAL_PR_BASE: s.lowerHead,
      }),
      { status: 0, stderr: "", stdout: "PASS skills\n" },
    );

    s.write("lower", [row, other]);
    const head = s.commit();
    const tested = s.merge(head, s.lowerMerge, head);
    for (const [merge, base, line] of [
      [s.lowerMerge, s.main, 2],
      [tested, s.lowerHead, 3],
    ] as const) {
      const result = await audit(s.fetched(merge), {
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_SHA: merge,
        AGX_EVAL_PR_BASE: base,
      });
      assert.equal(result.status, 1);
      assert.equal(
        result.stderr,
        `FAIL skills [eval-bank-tolerated-added] .github/evals/skills/lower.tolerated.tsv: ${added("lower", line).message}\nskills: 1 failure(s)\n`,
      );
    }
  });
});

test("offline eval contract CLI rejects unrelated bases and unreadable comparison parents for single and stacked PRs", async (t) => {
  await withSkillsRepo(async (root) => {
    const s = stack(t, history(root));
    // A root commit with the same tree as main is readable but has no ancestry in the stack.
    const unrelated = s.merge(s.main);
    for (const [name, merge, base, missing] of [
      ["single", s.lowerMerge, s.main, /eval history: cannot read base commit/],
      [
        "stacked",
        s.middleMerge,
        s.lowerHead,
        /eval history: cannot read first parent/,
      ],
    ] as const) {
      const event = { GITHUB_EVENT_NAME: "pull_request", GITHUB_SHA: merge };
      await t.test(`${name} PR with an unrelated base`, async () => {
        git(root, "update-ref", "HEAD", merge);
        const mismatch = await audit(root, {
          ...event,
          AGX_EVAL_PR_BASE: unrelated,
        });
        assert.match(
          mismatch.stderr,
          /eval history: first parent does not match the base/,
        );
        assert.equal(mismatch.status, 1);
      });

      await t.test(`${name} PR without the comparison parent`, async () => {
        const shallow = await audit(s.fetched(merge, 1), {
          ...event,
          AGX_EVAL_PR_BASE: base,
        });
        assert.match(shallow.stderr, missing);
        assert.equal(shallow.status, 1);
      });
    }
  });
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

test("OID-diff batching skips unchanged companions and decodes multiple multibyte UTF-8 blobs accurately", (t) => {
  const { root, write, commit } = checkout(t);
  const utf8Row =
    "S-01\t2026-08-01\tcaf\u00e9 \u2014 \ud83e\uddea baseline rationale";
  const utf8Added =
    "S-02\t2026-08-02\tmulti-byte \u2014 \ud83d\ude00 added row";
  write("unchanged", [utf8Row]);
  write("modified", [utf8Row]);
  const base = commit();
  // Leave unchanged untouched (identical blob OID), edit modified, and add brand-new added-skill.
  write("modified", [utf8Row, utf8Added]);
  write("added-skill", [utf8Added]);
  commit();
  assert.deepEqual(checkEvalHistory(root, base), [
    added("added-skill", 2),
    added("modified", 3),
  ]);
});
