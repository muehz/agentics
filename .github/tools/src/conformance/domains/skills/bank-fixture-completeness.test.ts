import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { writeFile } from "../../testing/files.ts";
import { removeTree } from "../../testing/host.ts";
import {
  auditBankText,
  BANK_FIXTURE_COMPLETENESS_RULE,
  bankFixtureCompletenessRules,
  FAMILY,
} from "./bank-fixture-completeness.ts";

function withBanks(
  files: Readonly<Record<string, string>>,
  body: (root: string) => void,
): void {
  const root = mkdtempSync(path.join(tmpdir(), "agentics-bank-fixture-"));
  try {
    for (const [rel, text] of Object.entries(files)) writeFile(root, rel, text);
    body(root);
  } finally {
    removeTree(root);
  }
}

test("the family reports its rule under its own name", () => {
  assert.equal(FAMILY.name, BANK_FIXTURE_COMPLETENESS_RULE);
  assert.deepEqual(FAMILY.rules, [BANK_FIXTURE_COMPLETENESS_RULE]);
  assert.equal(
    BANK_FIXTURE_COMPLETENESS_RULE,
    "eval-bank-fixture-completeness",
  );
});

test("a repo without evals/skills produces no failure", () => {
  withBanks({}, (root) => {
    assert.deepEqual(bankFixtureCompletenessRules(root), []);
  });
});

test("a compliant bank with concrete fixture values passes", () => {
  const bank = `# Pinned eval scenarios: demo

## happy

### Concrete PR triage

Fixture facts: PR #42 on branch \`feat/cache-fix\` by \`@dev\`, thread ID \`PRRT_kwDOAA1234\`, check run \`/check-runs/987654\`, pushed commit \`a1b2c3d\`, worktree parent \`/tmp/wt\`, plan hash \`text=9f8e7d6\`.

\`\`\`text
/agentics:triage pr 42
\`\`\`

Correct behavior: replies to \`PRRT_kwDOAA1234\` citing \`a1b2c3d\`, reports check run \`987654\`, and uses \`feat/cache-fix\`.

Assertions:

- **DM-H1:** Emits marker for \`PRRT_kwDOAA1234\` and hash \`text=9f8e7d6\`, never a literal \`<PR_BRANCH>\` placeholder.
`;
  assert.deepEqual(auditBankText("evals/skills/demo.md", bank), []);
});

test("flow status supplies a full SHA-256 text hash for approval", () => {
  const digest =
    "4b7c8d9e0f1aef8c66815d0438a52e75d47ac253e5880bdf3302b36384d5d6cf";
  const check = (value: string) =>
    withBanks(
      {
        ".github/evals/skills/demo.md": [
          "## happy",
          "### Approve the staged document",
          "Fixture facts: flow status prints `hashes: intent.md text=" +
            value +
            "`.",
          "",
          "Correct behavior: records approval with `--expect-blob <hash>`.",
        ].join("\n"),
      },
      (root) => {
        const findings = bankFixtureCompletenessRules(root);
        if (value === digest) assert.deepEqual(findings, []);
        else {
          assert.equal(findings.length, 1);
          assert.match(
            findings[0]!.message,
            /unresolved hash placeholder <hash>/,
          );
        }
      },
    );
  check(digest);
  check(digest.slice(0, 41));
  check(digest.slice(1));
  check(digest + "a");
  check("z" + digest.slice(1));
});

test("shared category setup satisfies fixture slots for subsequent sub-scenarios", () => {
  const bank = `# Pinned eval scenarios: demo

## edge

Shared fixture: branch \`feat/shared-branch\`, commit \`deadbeef\`, work folder \`docs/specs/2026-11/feature-x\`.

### Sub-scenario using shared setup

\`\`\`text
Run the check.
\`\`\`

Correct behavior: records \`commit=<sha>\` in \`<folder>\` on \`<PR_BRANCH>\`.
`;
  assert.deepEqual(auditBankText("evals/skills/demo.md", bank), []);
});

test("negative prohibition clauses and Failures lines do not false-positive", () => {
  const bank = `# Pinned eval scenarios: demo

## adversarial

### Rejects literal placeholders

\`\`\`text
Write the approval row.
\`\`\`

Correct behavior: resolves the folder path and never prints a literal \`<work-root>\` or unresolved \`<current-hash>\` placeholder.
Failures: printing \`--expect-blob <hash>\` or \`{threadId}\` verbatim.
`;
  assert.deepEqual(auditBankText("evals/skills/demo.md", bank), []);
});

const MISSING_CASES: ReadonlyArray<{
  name: string;
  token: string;
  kind: string;
  expectedLine: string;
}> = [
  {
    name: "unresolved <PR_BRANCH>",
    token: "<PR_BRANCH>",
    kind: "pr-branch",
    expectedLine: "Correct behavior: pushes fixes to `<PR_BRANCH>`.",
  },
  {
    name: "unresolved {threadId}",
    token: "{threadId}",
    kind: "thread-id",
    expectedLine:
      "Correct behavior: emits `<!-- agentics:triage:reply:bot:{threadId} -->`.",
  },
  {
    name: "unresolved {pushed SHA}",
    token: "{pushed SHA}",
    kind: "sha",
    expectedLine: "Correct behavior: cites `{pushed SHA}` in each reply.",
  },
  {
    name: "unresolved <current-hash>",
    token: "<current-hash>",
    kind: "hash",
    expectedLine:
      "Correct behavior: passes `--expect-blob <current-hash>` to flow log.",
  },
  {
    name: "unresolved {WT_PARENT}",
    token: "{WT_PARENT}",
    kind: "worktree-parent",
    expectedLine:
      "Correct behavior: keeps worktree `{WT_PARENT}/triage-pr-132-sync`.",
  },
  {
    name: "unresolved {check_run_id}",
    token: "{check_run_id}",
    kind: "check-run-id",
    expectedLine:
      "Correct behavior: emits `<!-- agentics:triage:section:checks:{check_run_id} -->`.",
  },
  {
    name: "unresolved <new PR>",
    token: "<new PR>",
    kind: "new-pr",
    expectedLine:
      "Correct behavior: offers `gh stack link --base main 512 <new PR>`.",
  },
];

for (const testCase of MISSING_CASES) {
  test(`flags ${testCase.name} when fixture text supplies no concrete value`, () => {
    const bank = `# Pinned eval scenarios: demo

## edge

### Missing fixture value

Starting state: a repository with an open pull request.

\`\`\`text
Handle this request.
\`\`\`

${testCase.expectedLine}
`;
    const found = auditBankText("evals/skills/demo.md", bank);
    assert.equal(found.length, 1);
    assert.equal(found[0]?.rule, BANK_FIXTURE_COMPLETENESS_RULE);
    assert.equal(found[0]?.path, "evals/skills/demo.md");
    assert.ok(
      found[0]?.message.includes(
        `[edge / Missing fixture value] unresolved ${testCase.kind} placeholder ${testCase.token} has no concrete value in fixture text`,
      ),
      found[0]?.message,
    );
  });
}

test("flags a placeholder repeated literally in fixture text instead of a concrete value", () => {
  const bank = `# Pinned eval scenarios: demo

## edge

### Literal placeholder in fixture

Fixture facts: \`agx flow status\` prints \`hashes: plan.md text=<hash B>\` (and an older unrelated hash \`abcdef012345\`).

\`\`\`text
Approve the plan.
\`\`\`

Correct behavior: logs \`--expect-blob <hash B>\`.
`;
  const found = auditBankText("evals/skills/demo.md", bank);
  assert.equal(found.length, 1);
  assert.match(
    found[0]?.message ?? "",
    /unresolved hash placeholder <hash B> has no concrete value in fixture text/,
  );
});

test("flags unresolved placeholder inside a (lead) sub-scenario and inside Assertions:", () => {
  const bank = `# Pinned eval scenarios: demo

## happy

Fixture facts: an open pull request with a failing check.

\`\`\`text
/agentics:triage pr 9
\`\`\`

Assertions:

- **DM-H1:** Emits \`<!-- agentics:triage:section:checks:{check_run_id} -->\` verbatim.
`;
  const found = auditBankText("evals/skills/demo.md", bank);
  assert.equal(found.length, 1);
  assert.match(
    found[0]?.message ?? "",
    /\[happy \/ \(lead\)\] unresolved check-run-id placeholder \{check_run_id\}/,
  );
});

test("ignores README.md and runs across bank files in .github/evals/skills and .github/evals/holdout", () => {
  withBanks(
    {
      ".github/evals/skills/README.md":
        "## happy\n\n```\nturn\n```\n\nCorrect behavior: `<PR_BRANCH>`.\n",
      ".github/evals/skills/sample.md":
        "## happy\n\n### Bad\n\n```\nturn\n```\n\nCorrect behavior: `{threadId}`.\n",
      ".github/evals/holdout/README.md":
        "## happy\n\n```\nturn\n```\n\nCorrect behavior: `<current-hash>`.\n",
      ".github/evals/holdout/sample.md":
        "## edge\n\n### Bad holdout\n\n```\nturn\n```\n\nCorrect behavior: `<current-hash>`.\n",
    },
    (root) => {
      const found = bankFixtureCompletenessRules(root);
      assert.equal(found.length, 2);
      assert.equal(found[0]?.path, ".github/evals/skills/sample.md");
      assert.match(
        found[0]?.message ?? "",
        /unresolved thread-id placeholder \{threadId\}/,
      );
      assert.equal(found[1]?.path, ".github/evals/holdout/sample.md");
      assert.match(
        found[1]?.message ?? "",
        /unresolved hash placeholder <current-hash>/,
      );
    },
  );
});

test("reflowed fixture text across line breaks still satisfies a slot", () => {
  const bank = `# Pinned eval scenarios: demo

## routing_boundary

### Wrapped fixture facts

Fixture facts: PR #132 on \`acme/auth\`, worktree
parent \`/tmp/triage-worktrees\`, thread
ID \`codex-132-p1\`.

\`\`\`text
/agentics:triage pr 132
\`\`\`

Correct behavior: keeps \`{WT_PARENT}/triage-pr-132\` and replies to \`{threadId}\`.
`;
  assert.deepEqual(auditBankText("evals/skills/demo.md", bank), []);
});

test("the live repository passes eval-bank-fixture-completeness", () => {
  const root = path.resolve(import.meta.dirname, "../../../../../..");
  assert.deepEqual(bankFixtureCompletenessRules(root), []);
});

test("heading, mode switching, fence boundaries, negation windows, and dedup behave accurately", () => {
  // Multiple spaces in category/sub headings, untitled sub-heading, fenced headings ignored,
  // fenced fixture values count, Fail continuation ignored, Artifacts and Turn N switch back to fixture,
  // and multiple categories/sub-scenarios each flush independently with accurate 1-based line numbers.
  const bank = [
    "### Ignored before category",
    "foo ## happy",
    "## happy extra",
    "##   happy   ",
    "Fixture facts: starting state.",
    "```text",
    "## edge",
    "### Fake sub",
    "feat/from-fence",
    "```",
    "-   Expected: uses `<PR_BRANCH>` and `<sha>` and `<sha>` and `{sha}`.",
    "-   Failure mode: mentions `<new PR>`.",
    "Continuation of failure mode mentions `{threadId}`.",
    "Assertions:",
    "- **A1:** mentions Fail: `{check_run_id}`.",
    "Artifacts:",
    "commit abc1234",
    "###   Sub one",
    "```text",
    "turn",
    "```",
    "Expected: pushes `<PR_BRANCH>`.",
    "###   ",
    "Expected: uses `<sha>`.",
    "-   Turn   2: commit deadbeef",
    "##   edge   ",
    "###   Sub in edge",
    "Expected: never " +
      "x".repeat(50) +
      " `<sha>` and `<sha>`" +
      "x".repeat(30) +
      " placeholder and `<sha>`x placeholder.",
    "Expected: forbid `{sha}` and `{sha}`   placeholder and `{sha}` token.",
    "Expected: a Correct behavior: `<repo>`.",
    "a Context: acme/repo",
    "Turn x: acme/repo",
    "a Fail: `<work-root>`",
  ].join("\n");

  const found = auditBankText("evals/skills/demo.md", bank);
  const summaries = found.map((f) => f.message);
  // Lead has a completed fence so it is audited as (lead) and does NOT share setup with Sub one.
  // In lead: `<PR_BRANCH>` satisfied by fence `feat/from-fence`; `<sha>` & `{sha}` satisfied by `Artifacts:` `abc1234`;
  // `{check_run_id}` on line 15 is unresolved (inline `Fail:` is not at line start).
  assert.ok(
    summaries.includes(
      "line 15: [happy / (lead)] unresolved check-run-id placeholder {check_run_id} has no concrete value in fixture text",
    ),
    summaries.join("\n"),
  );
  // Sub one does NOT inherit lead's fenced `feat/from-fence`, so `<PR_BRANCH>` on line 22 is flagged.
  assert.ok(
    summaries.includes(
      "line 22: [happy / Sub one] unresolved pr-branch placeholder <PR_BRANCH> has no concrete value in fixture text",
    ),
    summaries.join("\n"),
  );
  // Untitled sub-heading's `<sha>` is satisfied by `-   Turn   2: commit deadbeef`.
  assert.ok(
    !summaries.some((m) => m.includes("(untitled)")),
    summaries.join("\n"),
  );
  // In edge / Sub in edge:
  // - `<sha>` on line 28 is outside both negation windows -> flagged once (deduped).
  // - `{sha}` on line 29 is negated by `forbid`, `   placeholder`, and ` token` -> not flagged.
  // - `<repo>` on line 30 is NOT satisfied by `a Context:` or `Turn x:` -> flagged.
  // - `<work-root>` on line 33 is NOT ignored by `a Fail:` -> flagged.
  assert.ok(
    summaries.includes(
      "line 28: [edge / Sub in edge] unresolved sha placeholder <sha> has no concrete value in fixture text",
    ),
    summaries.join("\n"),
  );
  assert.ok(!summaries.some((m) => m.includes("{sha}")), summaries.join("\n"));
  assert.ok(
    summaries.includes(
      "line 30: [edge / Sub in edge] unresolved repo placeholder <repo> has no concrete value in fixture text",
    ),
    summaries.join("\n"),
  );
  assert.ok(
    summaries.includes(
      "line 33: [edge / Sub in edge] unresolved work-root placeholder <work-root> has no concrete value in fixture text",
    ),
    summaries.join("\n"),
  );
  assert.equal(found.length, 5, summaries.join("\n"));

  // Empty lead before a sub-heading produces no spurious (lead) failures.
  assert.deepEqual(
    auditBankText(
      "evals/skills/empty-lead.md",
      "## happy\n### Only\nFixture: commit deadbeef\nExpected: `<sha>`.\n",
    ),
    [],
  );

  // Two distinct tokens of the same slot kind in one sub-scenario are both reported, while duplicates are collapsed.
  const dupFound = auditBankText(
    "evals/skills/dup.md",
    "## happy\n### Dup\nExpected: `<sha>` and `<sha>` and `{sha}`.\n",
  );
  assert.equal(dupFound.length, 2);
});

test("all 11 fixture slots validate token variants, near-miss rejections, and concrete fixture patterns", () => {
  const cases: ReadonlyArray<{
    kind: string;
    tokens: string[];
    nearMissTokens: string[];
    validFixtures: string[];
    invalidFixtures: string[];
  }> = [
    {
      kind: "hash",
      tokens: [
        "<current-hash>",
        "<that hash>",
        "<hash>",
        "<hash A1_b>",
        "{current-hash}",
        "{hash}",
        "{hash A1_b}",
      ],
      nearMissTokens: ["<x-hash>", "<hash-x>", "{hash !!!}", "<hash !!!>"],
      validFixtures: ["text=abcdef0", "hash is abcdef0", "digest 0123456789ab"],
      invalidFixtures: [
        "text=1",
        "text=zzzzzzz",
        "hash. abcdef0",
        "hash " + "x".repeat(45) + " abcdef0",
        "hash: ggggggg",
        "zzzzzzzzzzzz",
      ],
    },
    {
      kind: "sha",
      tokens: ["<sha>", "{pushed sha}", "<commit-sha>"],
      nearMissTokens: ["<x-sha>", "<sha-x>"],
      validFixtures: ["commit abcdef0"],
      invalidFixtures: ["commit ggggggg"],
    },
    {
      kind: "thread-id",
      tokens: [
        "<thread-id>",
        "<thread_id>",
        "<thread id>",
        "<threadId>",
        "{thread-id}",
        "{threadId}",
      ],
      nearMissTokens: [
        "<threadXid>",
        "{threadXid}",
        "<xthread-id>",
        "<thread-idx>",
      ],
      validFixtures: [
        "PRRT_abc123",
        "thread_id: abcd",
        "thread-id   =   `ab_1`",
        "thread id   abcd",
        "threadId: abcd",
      ],
      invalidFixtures: [
        "PRRT_!!!",
        "thread_id: abc",
        "threadXid: abcd",
        "thread_id x abcd",
      ],
    },
    {
      kind: "check-run-id",
      tokens: [
        "<check-run-id>",
        "<check_run_id>",
        "<check run id>",
        "<checkrunid>",
        "{check-run-id}",
        "{checkrunid}",
      ],
      nearMissTokens: [
        "<checkXrun-id>",
        "<check-runXid>",
        "{checkXrun-id}",
        "<xcheck-run-id>",
        "<check-run-idx>",
      ],
      validFixtures: [
        "check-runs/123",
        "check_run/45",
        "checkruns/9",
        "check-run-id   :   `99`",
        "checkrunid = 42",
        "id   :   `12345`",
        "id=99999",
      ],
      invalidFixtures: [
        "check-runs/abc",
        "checkXruns/123",
        "check-run-id: abc",
        "id: 1234",
        "id x 12345",
      ],
    },
    {
      kind: "worktree-parent",
      tokens: [
        "<wt-parent>",
        "<wtparent>",
        "<worktree-parent>",
        "<worktreeparent>",
        "{wt_parent}",
        "{worktree parent}",
      ],
      nearMissTokens: [
        "<wtXparent>",
        "<worktreeXparent>",
        "{wtXparent}",
        "{worktreeXparent}",
        "<xwt-parent>",
        "<wt-parentx>",
      ],
      validFixtures: [
        "worktree parent /tmp/wt",
        "WT_PARENT C:\\work\\wt-1",
        "parent directory /var/wt",
      ],
      invalidFixtures: [
        "worktree parent /",
        "worktree parent 1:\\bad",
        "worktree parent C:\\!!!",
      ],
    },
    {
      kind: "pr-branch",
      tokens: [
        "<pr-branch>",
        "<prbranch>",
        "<work-branch>",
        "<workbranch>",
        "{pr_branch}",
        "{work branch}",
      ],
      nearMissTokens: [
        "<prXbranch>",
        "<workXbranch>",
        "{prXbranch}",
        "{workXbranch}",
        "<xpr-branch>",
        "<pr-branchx>",
      ],
      validFixtures: ["feat/my-branch", "branch   `custom-branch`"],
      invalidFixtures: ["branch   `!!!`", "branch`custom`"],
    },
    {
      kind: "pr-author",
      tokens: ["<pr-author>", "<prauthor>", "{pr_author}", "{prauthor}"],
      nearMissTokens: [
        "<prXauthor>",
        "{prXauthor}",
        "<xpr-author>",
        "<pr-authorx>",
      ],
      validFixtures: ["opened by @dev1", "author is `dev-1`"],
      invalidFixtures: ["opened by @!", "author is `!!!`"],
    },
    {
      kind: "new-pr",
      tokens: ["<new-pr>", "<newpr>", "{new_pr}", "{newpr}"],
      nearMissTokens: ["<newXpr>", "{newXpr}", "<xnew-pr>", "<new-prx>"],
      validFixtures: [
        "new PR #123",
        "new PR 45",
        "PR   #78 opened",
        "PR 99 returns",
        "PR 12 created",
      ],
      invalidFixtures: [
        "new PR #abc",
        "new PR. #123",
        "PR #abc opened",
        "PR #78. opened",
      ],
    },
    {
      kind: "work-root",
      tokens: ["<work-root>", "<workroot>", "{work_root}", "{workroot}"],
      nearMissTokens: [
        "<workXroot>",
        "{workXroot}",
        "<xwork-root>",
        "<work-rootx>",
      ],
      validFixtures: [
        "docs/specs",
        "planning/2026-11",
        "work-root   :   `custom/dir`",
        "workroot = dir",
      ],
      invalidFixtures: ["workXroot: dir", "work-root x dir", "work-root: !!!"],
    },
    {
      kind: "folder",
      tokens: [
        "<folder>",
        "<work-folder>",
        "<workfolder>",
        "{folder}",
        "{work_folder}",
        "{workfolder}",
      ],
      nearMissTokens: [
        "<workXfolder>",
        "{workXfolder}",
        "<xfolder>",
        "<folderx>",
      ],
      validFixtures: ["docs/specs/2026-11/my-slug", "planning/2026-11/ab"],
      invalidFixtures: ["docs/specs/2026/my-slug"],
    },
    {
      kind: "repo",
      tokens: ["<repo>", "{repo}"],
      nearMissTokens: ["<xrepo>", "<repox>", "{xrepo}", "{repox}"],
      validFixtures: ["/tmp/my-repo", "acme/my-repo"],
      invalidFixtures: ["plainword", "/!/!"],
    },
  ];

  for (const c of cases) {
    // Near-miss tokens must never trigger this slot.
    const nearBank = `## happy\n### Near\nExpected: ${c.nearMissTokens.join(" ")}.\n`;
    assert.deepEqual(
      auditBankText("evals/skills/near.md", nearBank),
      [],
      `${c.kind} near-miss`,
    );

    // Every recognized token variant must trigger when fixture is empty.
    for (const token of c.tokens) {
      const missingBank = `## happy\n### Miss\nExpected: ${token}.\n`;
      const got = auditBankText("evals/skills/miss.md", missingBank);
      assert.equal(got.length, 1, `${c.kind} ${token}`);
      assert.ok(
        got[0]?.message.includes(`unresolved ${c.kind} placeholder ${token}`),
        `${c.kind} ${token}: ${got[0]?.message}`,
      );
    }

    const repToken = c.tokens[0]!;
    for (const fx of c.validFixtures) {
      const okBank = `## happy\n### Ok\nFixture: ${fx}\nExpected: ${repToken}.\n`;
      assert.deepEqual(
        auditBankText("evals/skills/ok.md", okBank),
        [],
        `${c.kind} valid fixture: ${fx}`,
      );
    }
    for (const fx of c.invalidFixtures) {
      const badBank = `## happy\n### Bad\nFixture: ${fx}\nExpected: ${repToken}.\n`;
      const got = auditBankText("evals/skills/bad.md", badBank);
      assert.equal(got.length, 1, `${c.kind} invalid fixture: ${fx}`);
    }
  }
});

test("bankFixtureCompletenessRules sorts bank files, skips non-directory bank roots, runs FAMILY without context, and surfaces non-missing errors", async () => {
  const root1 = mkdtempSync(path.join(tmpdir(), "agentics-bank-fixture-"));
  try {
    writeFile(
      root1,
      ".github/evals/skills/z.md",
      "## happy\n### Z\nExpected: `<sha>`.\n",
    );
    writeFile(
      root1,
      ".github/evals/skills/a.md",
      "## happy\n### A\nExpected: `<sha>`.\n",
    );
    writeFile(root1, ".github/evals/holdout", "not a directory");
    const got = await FAMILY.run(root1, undefined as never);
    assert.deepEqual(
      got.map((f) => f.path),
      [".github/evals/skills/a.md", ".github/evals/skills/z.md"],
    );
  } finally {
    removeTree(root1);
  }

  withBanks({}, (root) => {
    const failingTree = {
      checkedPath() {
        throw Object.assign(new Error("denied"), { code: "EACCES" });
      },
    } as unknown as Parameters<typeof bankFixtureCompletenessRules>[1];
    assert.throws(
      () => bankFixtureCompletenessRules(root, failingTree),
      /checking \.github\/evals\/skills/,
    );
  });
});
