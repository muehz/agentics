import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import { test } from "node:test";
import { fakeIo } from "../cli/testing/fake-io.ts";
import { runAudit } from "../cli/verbs/audit.ts";
import { digest } from "../evidence/validate.ts";
import { resolve as resolveCommit } from "../gittree/tree.ts";
import { createSandbox } from "../testing/fixture.ts";

const bank = ".github/evals/skills/demo.md";
const input = ".github/evals/skills/subjects/demo.md";
const workspace = ".github/evals/workspace/demo.md";
const proofPath = ".github/evals/runs/issue-193/demo.json";

const mixed = {
  scenario: "happy",
  case: "Mixed",
  ids: ["RUN", "WHY"],
  turns: [["Run tests.", "Explain results."]],
  workspace: "test-run",
  observations: [{ id: "RUN", kind: "exit", command: "npm test", exit: 0 }],
};
const action = {
  scenario: "edge",
  case: "Action",
  ids: ["EDIT"],
  turns: [["Edit result.txt."]],
  workspace: "edit",
  observations: [
    { id: "EDIT", kind: "edit", path: "result.txt" },
    { id: "EDIT", kind: "file-equals", path: "result.txt", expected: "new" },
  ],
};
const manifest = {
  skill: "demo",
  revision: "378ac9be",
  cases: [mixed, action],
};
const mixedText = `### Mixed
Turn 1:
Run tests.

Turn 2:
Explain results.

Assertions:
- **RUN:** [must] Ran tests.
- **WHY:** [should] Explained the results.
`;
const actionText = `### Action
Edit result.txt.

Assertions:
- **EDIT:** [must] Edited result.txt.
`;
const moved = [
  "## test-run",
  mixedText,
  "Workspace:",
  "- **fixture:** `empty`",
  "- **decide:** `RUN` command `@subject exit 0 npm test`",
  "",
  "## edit",
  actionText,
  "Workspace:",
  "- **fixture:** `empty`",
  "- **decide:** `EDIT` command `@subject edit result.txt`",
  "- **decide:** `EDIT` file-equals `result.txt` `new`",
  "",
  "## smoke",
  "### Exercise",
  "Turn 1:",
  "Practice.",
  "",
  "Assertions:",
  "- **EXTRA:** Smoke check.",
  "",
  "Workspace:",
  "- **fixture:** `empty`",
  "- **check:** `EXTRA` file-exists `temp`",
  "",
].join("\n");

function pair(original: boolean) {
  let key = "Bank version " + (original ? 1 : 2) + " (2026-01-01): demo\n";
  let subject = "";
  for (const name of ["happy", "edge", "routing_boundary", "adversarial"]) {
    key += "\n## " + name + "\n\n";
    subject += "%% scenario " + name + "\n";
    if (original && name === "happy") {
      key += mixedText + "\n";
      subject +=
        "%% case\n### Mixed\n%% turn\nRun tests.\n%% turn\nExplain results.\n";
    }
    if (original && name === "edge") {
      key += actionText + "\n";
      subject += "%% case\n### Action\n%% turn\nEdit result.txt.\n";
    }
    key +=
      "### Advice\nHow?\n\nAssertions:\n- **" + name + ":** Advice only.\n";
    subject += "%% case\n### Advice\n%% turn\nHow?\n";
    if (name === "adversarial")
      subject +=
        "%% file note.txt\n```\nfixture facts\n```\n%% turn\nWhat next?\n";
  }
  return { key, subject };
}

async function audit(root: string, path: string, caseProofRevision?: string) {
  const io = fakeIo({ cwd: root, env: {} });
  const code = await runAudit(
    ["--skill", basename(path, ".json"), "--repo", root, "--case-proof", path],
    io,
    caseProofRevision ? { caseProofRevision } : {},
  );
  return { code, out: io.stdoutText, err: io.stderrText };
}

const selected = process.env["AGENTICS_CASE_PROOF"];
if (selected !== undefined) {
  test("selected development case proof", async (t) => {
    assert.ok(selected.trim(), "missing case proof selection");
    const result = await audit(process.cwd(), resolve(selected));
    t.diagnostic(result.out.trim());
    assert.equal(result.code, 0, result.err);
  });
} else {
  test("an explicitly empty process selector never falls back to synthetic tests", () => {
    const env: NodeJS.ProcessEnv = { ...process.env, AGENTICS_CASE_PROOF: "" };
    delete env["NODE_TEST_CONTEXT"];
    const result = spawnSync(
      process.execPath,
      [
        "--test",
        "--test-name-pattern=selected development case proof",
        import.meta.filename,
      ],
      { env, windowsHide: true, encoding: "utf8" },
    );
    assert.equal(result.status, 1);
    assert.match(result.stdout, /missing case proof selection/);
  });
  for (const [conversionVersion, pairedRepair, expected] of [
    [2, true, /version bump/],
    [3, false, /unpaired/],
    [3, true, null],
  ] as const) {
    test(`audit checks each change from frozen v1 through ${pairedRepair ? "paired" : "unpaired"} v2 to conversion v${conversionVersion}`, async (t) => {
      const repo = createSandbox();
      t.after(() => repo.dispose());
      repo.initGit();
      repo.write(".gitignore", "/.github/evals/runs/\n");
      const frozen = pair(true);
      repo.write(bank, frozen.key);
      repo.write(input, frozen.subject);
      repo.commitAll("Frozen development pair", "2026-01-01T00:00:00Z");
      const base = resolveCommit(repo.root, "HEAD");

      // A separate input repair already consumed the first version bump.
      const repair = (text: string) => text.replace("How?", "How now?");
      repo.write(bank, repair(frozen.key).replace("version 1", "version 2"));
      if (pairedRepair) repo.write(input, repair(frozen.subject));
      repo.commitAll("Revise the advice question", "2026-01-02T00:00:00Z");

      const conversion = pair(false);
      repo.write(
        bank,
        repair(conversion.key).replace(
          "version 2",
          "version " + conversionVersion,
        ),
      );
      repo.write(input, repair(conversion.subject));
      repo.write(workspace, moved);
      repo.write(
        proofPath,
        JSON.stringify({
          ...manifest,
          cases: [
            ...manifest.cases,
            {
              scenario: "happy",
              case: "Advice",
              ids: ["happy"],
              frozenTurns: [["How?"]],
              turns: [["How now?"]],
              observations: [],
            },
          ],
        }),
      );
      for (const state of ["worktree", "committed"]) {
        if (state === "committed")
          repo.commitAll("Move both action cases", "2026-01-03T00:00:00Z");
        await t.test(state, async () => {
          const result = await audit(repo.root, proofPath, base);
          if (expected) {
            assert.equal(result.code, 1, result.out);
            assert.match(result.err, expected);
          } else {
            assert.equal(result.code, 0, result.err);
            assert.match(result.out, /7 assertions verified, 2 moved cases/);
          }
        });
      }
    });
  }
  test("development audit verifies entire cases against a frozen pair and private selection", async (t) => {
    const repo = createSandbox();
    t.after(() => repo.dispose());
    repo.initGit();
    repo.write(".gitignore", "/.github/evals/runs/\n");
    const frozen = pair(true);
    const current = pair(false);
    repo.write(bank, frozen.key);
    repo.write(input, frozen.subject);
    repo.commitAll("Frozen development pair", "2026-01-01T00:00:00Z");

    const check = () => audit(repo.root, proofPath, "HEAD");
    const writeProof = (data: unknown) =>
      repo.write(proofPath, JSON.stringify(data));
    function reset() {
      repo.write(bank, current.key);
      repo.write(input, current.subject);
      repo.write(workspace, moved);
      writeProof(manifest);
    }
    reset();
    const good = await check();
    assert.equal(good.code, 0, good.err);
    assert.match(good.out, /7 assertions.*2 moved/);
    assert.ok(good.out.includes(digest(repo.read(proofPath))));
    assert.doesNotMatch(good.out, /Run tests|Explain results|How\?/);

    for (const [label, change] of [
      [
        "weaker file predicate",
        moved.replace(
          "file-equals `result.txt` `new`",
          "file-exists `result.txt`",
        ),
      ],
      ["different expected bytes", moved.replace("`new`", "`wrong`")],
      [
        "extra same-ID verifier",
        moved.replace(
          "## edit",
          "- **decide:** `RUN` command `echo done`\n\n## edit",
        ),
      ],
    ] as const) {
      await t.test(
        "rejects " + label + " against the same manifest",
        async () => {
          repo.write(workspace, change);
          const changed = await check();
          assert.ok(changed.out.includes(digest(repo.read(proofPath))));
          assert.equal(changed.code, 1);
          assert.match(changed.err, /observation mismatch/);
        },
      );
    }
    reset();
    writeProof({
      ...manifest,
      cases: [
        mixed,
        { ...action, observations: action.observations.slice(0, 1) },
      ],
    });
    const unbound = await check();
    assert.equal(unbound.code, 1);
    assert.match(unbound.err, /observation mismatch in Action/);
    reset();
    const reject = async (reason: RegExp) => {
      await t.test("rejects " + reason.source, async () => {
        const result = await check();
        assert.equal(result.code, 1, reason.source);
        assert.match(result.err, reason);
        assert.doesNotMatch(result.err, /Explain results|How\?|PRIVATE_INPUT/);
      });
      reset();
    };
    repo.remove(proofPath);
    await reject(/missing case proof/);
    repo.write(proofPath, '{"skill":"demo","cases":PRIVATE_INPUT}');
    await reject(/invalid case proof JSON/);
    repo.write(proofPath, '{"skill":"demo","skill":"demo"}');
    await reject(/invalid case proof JSON/);
    for (const [change, reason] of [
      [{ cases: [] }, /empty case selection/],
      [{ cases: [mixed, mixed] }, /duplicate case/],
      [{ cases: [mixed] }, /missing selection for graded workspace edit/],
      [{ skill: "other" }, /skill/],
      [{ revision: "HEAD" }, /revision/],
      [{ cases: [{ ...mixed, case: "unknown" }, action] }, /unknown case/],
      [{ cases: [{ ...mixed, ids: ["RUN"] }, action] }, /original IDs/],
      [
        {
          cases: [
            { ...mixed, frozenTurns: [["PRIVATE_INPUT", "Explain results."]] },
            action,
          ],
        },
        /turn mismatch in Mixed/,
      ],
      [{ cases: [{ ...mixed, observations: [] }, action] }, /observation/],
      [
        {
          cases: [
            {
              ...mixed,
              observations: [...mixed.observations, ...mixed.observations],
            },
            action,
          ],
        },
        /duplicate expected observation/,
      ],
      [
        { cases: [{ ...mixed, workspace: "edit" }, action] },
        /duplicate workspace/,
      ],
      [{ cases: [{ ...mixed, turns: [["Run tests."]] }, action] }, /turn/],
    ] as const) {
      writeProof({ ...manifest, ...change });
      await reject(reason);
    }
    for (const [change, reason] of [
      [
        moved.replace("- **WHY:** [should] Explained the results.", ""),
        /assertion.*WHY/,
      ],
      [moved.replace("**WHY:**", "**RUN:**"), /duplicate.*RUN/],
      [moved.replace("Ran tests.", "Proposed tests."), /changed.*RUN/],
      [moved.replace("Turn 2:\nExplain results.", ""), /turn.*Mixed/],
      [
        moved
          .replace("Run tests.", "Later.")
          .replace("Explain results.", "Run tests."),
        /turn.*Mixed/,
      ],
      [
        moved.replace("@subject exit 0 npm test", "npm test"),
        /unmapped decided observation in test-run/,
      ],
      [
        moved.replace("@subject exit 0 npm test", "@subject exit 1 npm test"),
        /observation.*Mixed/,
      ],
      [moved.replace("## edit", "## test-run"), /duplicate.*heading/],
      [
        moved.replace("### Action", "### Split\nOther.\n### Action"),
        /one case/,
      ],
      [
        moved.replace("## edit", "## other"),
        /missing selection for graded workspace other/,
      ],
    ] as const) {
      repo.write(workspace, change);
      await reject(reason);
    }
    repo.write(input, current.subject.replace("How?", "PRIVATE_INPUT"));
    await reject(/turn.*Advice/);
    repo.write(
      input,
      current.subject.replace("fixture facts", "PRIVATE_INPUT"),
    );
    await reject(/turn inputs changed in Advice/);
    repo.write(
      input,
      current.subject
        .replace("%% file note.txt", "%% turn\nWhat next?\n%% file note.txt")
        .replace(/`{3}\n%% turn\nWhat next\?\n$/, "```\n"),
    );
    await reject(/turn mismatch in Advice/);
    repo.write(bank, current.key.replace("**happy:**", "**RUN:**"));
    await reject(/duplicate.*RUN/);
    repo.write(
      bank,
      current.key.replace(/### Advice[\s\S]*?## edge/, "## edge"),
    );
    repo.write(
      input,
      current.subject.replace(
        /%% case[\s\S]*?%% scenario edge/,
        "%% scenario edge",
      ),
    );
    await reject(/empty.*happy/);
    repo.remove(input);
    await reject(/paired subject/);
    repo.write(bank, current.key.replace("version 2", "version 1"));
    await reject(/version bump/);
    repo.write(bank, current.key.replace("version 2", "v2"));
    await reject(/missing bank version/);
    repo.write(bank, frozen.key);
    repo.write(input, frozen.subject);
    await reject(/duplicate.*RUN/);
    repo.remove(workspace);
    await reject(/missing workspace heading for Mixed/);
    // A named repair pins both turn sequences. The same fixture fails
    // before the repair and passes afterward, with no workspace credit.
    repo.remove(workspace);
    repo.write(bank, frozen.key);
    repo.write(input, frozen.subject);
    const advice = {
      scenario: "happy",
      case: "Advice",
      ids: ["happy"],
      observations: [],
      turns: [["How?"]],
    };
    writeProof({ ...manifest, cases: [advice] });
    const unchanged = await check();
    assert.equal(unchanged.code, 0, unchanged.err);
    assert.match(unchanged.out, /7 assertions verified, 0 moved/);
    writeProof({
      ...manifest,
      cases: [{ ...advice, frozenTurns: advice.turns, turns: [["How now?"]] }],
    });
    const before = await check();
    assert.equal(before.code, 1);
    assert.match(before.err, /turn mismatch in Advice/);
    repo.write(input, frozen.subject.replace("How?", "How now?"));
    await t.test(
      "a subject-only repair requires a paired bank edit",
      async () => {
        const unpaired = await check();
        assert.equal(unpaired.code, 1);
        assert.match(unpaired.err, /unpaired bank/);
      },
    );
    repo.write(bank, frozen.key.replace("version 1", "version 2"));
    const after = await check();
    assert.equal(after.code, 0, after.err);
    assert.ok(after.out.startsWith(before.out));
    reset();
    repo.write(".gitignore", "");
    await reject(/ignored/);
  });

  test("audit rejects unselected workspace headings that repeat an original assertion ID", async (t) => {
    const repo = createSandbox();
    t.after(() => repo.dispose());
    repo.initGit();
    repo.write(".gitignore", "/.github/evals/runs/\n");
    const frozen = pair(true);
    const current = pair(false);
    repo.write(bank, frozen.key);
    repo.write(input, frozen.subject);
    repo.commitAll("Frozen development pair", "2026-01-01T00:00:00Z");
    const base = resolveCommit(repo.root, "HEAD");

    for (const [label, extraHeading] of [
      [
        "ordinary check without decide",
        [
          "## shadow",
          "### Extra",
          "Turn 1:",
          "Explain.",
          "",
          "Assertions:",
          "- **happy:** Shadowed assertion.",
          "",
          "Workspace:",
          "- **fixture:** `empty`",
          "- **check:** `happy` file-exists `temp`",
          "",
        ].join("\n"),
      ],
      [
        "declared original assertion with no workspace block",
        [
          "## shadow",
          "### Extra",
          "Turn 1:",
          "Explain.",
          "",
          "Assertions:",
          "- **happy:** Shadowed assertion.",
          "",
        ].join("\n"),
      ],
      [
        "ordinary check on another ID alongside a repeated original assertion",
        [
          "## shadow",
          "### Extra",
          "Turn 1:",
          "Explain.",
          "",
          "Assertions:",
          "- **EXTRA2:** Other assertion.",
          "- **happy:** Shadowed assertion.",
          "",
          "Workspace:",
          "- **fixture:** `empty`",
          "- **check:** `EXTRA2` file-exists `temp`",
          "",
        ].join("\n"),
      ],
      [
        "ordinary check using an original assertion ID without an Assertions block",
        [
          "## shadow",
          "### Extra",
          "Turn 1:",
          "Explain.",
          "",
          "Workspace:",
          "- **fixture:** `empty`",
          "- **check:** `happy` file-exists `temp`",
          "",
        ].join("\n"),
      ],
    ] as const) {
      await t.test(label, async () => {
        repo.write(bank, current.key);
        repo.write(input, current.subject);
        repo.write(workspace, `${moved}\n${extraHeading}`);
        repo.write(proofPath, JSON.stringify(manifest));
        const result = await audit(repo.root, proofPath, base);
        assert.equal(result.code, 1, result.out);
        assert.match(
          result.err,
          /missing selection for graded workspace shadow/,
        );
      });
    }
  });

  test("audit isolates Git config during check-ignore and rejects tracked proof files", async (t) => {
    const runGit = (root: string, args: string[]) => {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => !key.toUpperCase().startsWith("GIT_"),
        ),
      );
      const res = spawnSync(
        "git",
        ["-C", root, "-c", "commit.gpgsign=false", ...args],
        {
          env: {
            ...env,
            GIT_AUTHOR_NAME: "Fixture",
            GIT_AUTHOR_EMAIL: "fixture@example.com",
            GIT_COMMITTER_NAME: "Fixture",
            GIT_COMMITTER_EMAIL: "fixture@example.com",
            GIT_AUTHOR_DATE: "2026-01-03T00:00:00Z",
            GIT_COMMITTER_DATE: "2026-01-03T00:00:00Z",
            GIT_CONFIG_NOSYSTEM: "1",
          },
          windowsHide: true,
          encoding: "utf8",
        },
      );
      assert.equal(
        res.status,
        0,
        `git ${args.join(" ")} failed: ${res.stderr}`,
      );
      return res.stdout.trim();
    };

    const stageValidAudit = (repo: ReturnType<typeof createSandbox>) => {
      repo.initGit();
      repo.write(".gitignore", "/.github/evals/runs/\n");
      const frozen = pair(true);
      const current = pair(false);
      repo.write(bank, frozen.key);
      repo.write(input, frozen.subject);
      repo.commitAll("Frozen development pair", "2026-01-01T00:00:00Z");
      const base = resolveCommit(repo.root, "HEAD");
      repo.write(bank, current.key);
      repo.write(input, current.subject);
      repo.write(workspace, moved);
      repo.write(proofPath, JSON.stringify(manifest));
      return base;
    };

    await t.test(
      "does not execute repository core.fsmonitor during case proof audit",
      async (sub) => {
        const repo = createSandbox();
        sub.after(() => repo.dispose());
        const base = stageValidAudit(repo);
        const markerRel = ".github/evals/runs/fsmonitor-ran.txt";
        const markerPath = resolve(repo.root, markerRel);
        const posixMarker = markerPath.replaceAll("\\", "/");
        runGit(repo.root, [
          "config",
          "core.fsmonitor",
          `sh -c 'printf pwned > "$1"' _ "${posixMarker}"`,
        ]);

        // Plain Git check-ignore executes core.fsmonitor against the index.
        runGit(repo.root, ["check-ignore", "-q", "--", proofPath]);
        assert.equal(
          existsSync(markerPath),
          true,
          "expected plain git check-ignore to trigger core.fsmonitor",
        );
        repo.remove(markerRel);

        const result = await audit(repo.root, proofPath, base);
        assert.equal(result.code, 0, result.err);
        assert.equal(
          existsSync(markerPath),
          false,
          "audit must not execute repository core.fsmonitor",
        );
      },
    );

    await t.test(
      "rejects a tracked proof file even when .gitignore matches its path",
      async (sub) => {
        const repo = createSandbox();
        sub.after(() => repo.dispose());
        const base = stageValidAudit(repo);
        runGit(repo.root, ["add", "-f", "--", proofPath]);

        const result = await audit(repo.root, proofPath, base);
        assert.equal(result.code, 1, result.out);
        assert.match(result.err, /ignored/);
      },
    );

    await t.test(
      "ignores repository core.excludesFile when checking proof ignore status",
      async (sub) => {
        const repo = createSandbox();
        sub.after(() => repo.dispose());
        const base = stageValidAudit(repo);
        repo.write(".gitignore", "");
        const customExclude = resolve(repo.root, "custom-ignore");
        repo.write("custom-ignore", "/.github/evals/runs/\n");
        runGit(repo.root, [
          "config",
          "core.excludesFile",
          customExclude.replaceAll("\\", "/"),
        ]);

        const result = await audit(repo.root, proofPath, base);
        assert.equal(result.code, 1, result.out);
        assert.match(result.err, /ignored/);
      },
    );
  });

  test("audit ignores local Git replacements on frozen and history commits", async (t) => {
    const runGit = (root: string, args: string[]) => {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => !key.toUpperCase().startsWith("GIT_"),
        ),
      );
      const res = spawnSync(
        "git",
        ["-C", root, "-c", "commit.gpgsign=false", ...args],
        {
          env: {
            ...env,
            GIT_AUTHOR_NAME: "Fixture",
            GIT_AUTHOR_EMAIL: "fixture@example.com",
            GIT_COMMITTER_NAME: "Fixture",
            GIT_COMMITTER_EMAIL: "fixture@example.com",
            GIT_AUTHOR_DATE: "2026-01-03T00:00:00Z",
            GIT_COMMITTER_DATE: "2026-01-03T00:00:00Z",
            GIT_CONFIG_NOSYSTEM: "1",
          },
          windowsHide: true,
          encoding: "utf8",
        },
      );
      assert.equal(
        res.status,
        0,
        `git ${args.join(" ")} failed: ${res.stderr}`,
      );
      return res.stdout.trim();
    };

    await t.test(
      "rejects a replaced frozen commit that alters an unselected assertion",
      async (sub) => {
        const repo = createSandbox();
        sub.after(() => repo.dispose());
        repo.initGit();
        repo.write(".gitignore", "/.github/evals/runs/\n");
        const frozen = pair(true);
        const current = pair(false);
        repo.write(bank, frozen.key);
        repo.write(input, frozen.subject);
        repo.commitAll("Frozen development pair", "2026-01-01T00:00:00Z");
        const base = resolveCommit(repo.root, "HEAD");

        // Build a replacement commit for `base` whose tree preserves the privately
        // selected cases while altering an unselected canonical assertion.
        const forgedKey = frozen.key.replace(
          "- **happy:** Advice only.",
          "- **happy:** Forged advice.",
        );
        repo.write(bank, forgedKey);
        repo.commitAll("Forged frozen pair", "2026-01-02T00:00:00Z");
        const forgedBase = resolveCommit(repo.root, "HEAD");
        runGit(repo.root, ["reset", "--hard", base]);
        runGit(repo.root, ["replace", base, forgedBase]);

        // Plain Git honors the local replacement ref.
        assert.match(
          runGit(repo.root, ["show", `${base}:${bank}`]),
          /Forged advice\./,
        );

        repo.write(
          bank,
          current.key.replace(
            "- **happy:** Advice only.",
            "- **happy:** Forged advice.",
          ),
        );
        repo.write(input, current.subject);
        repo.write(workspace, moved);
        repo.write(proofPath, JSON.stringify(manifest));

        const result = await audit(repo.root, proofPath, base);
        assert.equal(result.code, 1, result.out);
        assert.match(result.err, /changed assertion happy/);
      },
    );

    await t.test(
      "rejects a replaced history commit that hides an unpaired edit",
      async (sub) => {
        const repo = createSandbox();
        sub.after(() => repo.dispose());
        repo.initGit();
        repo.write(".gitignore", "/.github/evals/runs/\n");
        const frozen = pair(true);
        const current = pair(false);
        repo.write(bank, frozen.key);
        repo.write(input, frozen.subject);
        repo.commitAll("Frozen development pair", "2026-01-01T00:00:00Z");
        const base = resolveCommit(repo.root, "HEAD");

        // Commit an unpaired v2 edit (bank changes without subject input).
        repo.write(bank, frozen.key.replace("version 1", "version 2"));
        repo.commitAll("Unpaired bump", "2026-01-02T00:00:00Z");

        // Commit a paired v3 conversion on top of the unpaired edit.
        repo.write(bank, current.key.replace("version 2", "version 3"));
        repo.write(input, current.subject);
        repo.write(workspace, moved);
        repo.commitAll("Move both action cases", "2026-01-03T00:00:00Z");
        const head = resolveCommit(repo.root, "HEAD");
        const headTree = runGit(repo.root, ["rev-parse", `${head}^{tree}`]);

        // Replace HEAD with a commit whose parent is `base`, hiding the unpaired commit.
        const graftedHead = runGit(repo.root, [
          "commit-tree",
          headTree,
          "-p",
          base,
          "-m",
          "Grafted conversion",
        ]);
        runGit(repo.root, ["replace", head, graftedHead]);
        assert.equal(runGit(repo.root, ["rev-parse", `${head}^`]), base);

        repo.write(proofPath, JSON.stringify(manifest));
        const result = await audit(repo.root, proofPath, base);
        assert.equal(result.code, 1, result.out);
        assert.match(result.err, /unpaired/);
      },
    );

    await t.test(
      "rejects a local .git/info/grafts file that hides an unpaired edit",
      async (sub) => {
        const repo = createSandbox();
        sub.after(() => repo.dispose());
        repo.initGit();
        repo.write(".gitignore", "/.github/evals/runs/\n");
        const frozen = pair(true);
        const current = pair(false);
        repo.write(bank, frozen.key);
        repo.write(input, frozen.subject);
        repo.commitAll("Frozen development pair", "2026-01-01T00:00:00Z");
        const base = resolveCommit(repo.root, "HEAD");

        repo.write(bank, frozen.key.replace("version 1", "version 2"));
        repo.commitAll("Unpaired bump", "2026-01-02T00:00:00Z");

        repo.write(bank, current.key.replace("version 2", "version 3"));
        repo.write(input, current.subject);
        repo.write(workspace, moved);
        repo.commitAll("Move both action cases", "2026-01-03T00:00:00Z");
        const head = resolveCommit(repo.root, "HEAD");

        // Legacy graft makes HEAD appear to descend directly from base.
        repo.write(".git/info/grafts", `${head} ${base}\n`);
        assert.equal(runGit(repo.root, ["rev-parse", `${head}^`]), base);

        repo.write(proofPath, JSON.stringify(manifest));
        const result = await audit(repo.root, proofPath, base);
        assert.equal(result.code, 1, result.out);
        assert.match(result.err, /graft/);
      },
    );

    await t.test(
      "ignores GIT_GRAFT_FILE pointing to an external graft file",
      async (sub) => {
        const repo = createSandbox();
        sub.after(() => repo.dispose());
        repo.initGit();
        repo.write(".gitignore", "/.github/evals/runs/\n");
        const frozen = pair(true);
        const current = pair(false);
        repo.write(bank, frozen.key);
        repo.write(input, frozen.subject);
        repo.commitAll("Frozen development pair", "2026-01-01T00:00:00Z");
        const base = resolveCommit(repo.root, "HEAD");

        repo.write(bank, frozen.key.replace("version 1", "version 2"));
        repo.commitAll("Unpaired bump", "2026-01-02T00:00:00Z");

        repo.write(bank, current.key.replace("version 2", "version 3"));
        repo.write(input, current.subject);
        repo.write(workspace, moved);
        repo.commitAll("Move both action cases", "2026-01-03T00:00:00Z");
        const head = resolveCommit(repo.root, "HEAD");

        repo.write(".github/evals/runs/external-grafts", `${head} ${base}\n`);
        const externalGrafts = resolve(
          repo.root,
          ".github/evals/runs/external-grafts",
        );
        const saved = process.env["GIT_GRAFT_FILE"];
        process.env["GIT_GRAFT_FILE"] = externalGrafts;
        try {
          repo.write(proofPath, JSON.stringify(manifest));
          const result = await audit(repo.root, proofPath, base);
          assert.equal(result.code, 1, result.out);
          assert.match(result.err, /unpaired/);
        } finally {
          if (saved === undefined) delete process.env["GIT_GRAFT_FILE"];
          else process.env["GIT_GRAFT_FILE"] = saved;
        }
      },
    );
  });
}
