import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { computeRootDigest } from "../../digest/digest.ts";
import type { ListOpenQualityIssuesOptions } from "../../metadata/issues.ts";
import type { ProofIssue } from "../../metadata/proof.ts";
import { fakeIo } from "../testing/fake-io.ts";
import * as proof from "./proof.ts";

type ListIssues = (
  options: ListOpenQualityIssuesOptions,
) => Promise<readonly ProofIssue[]>;
const injectedRun = proof.runProof;

function checkout(status = "passing") {
  const root = mkdtempSync(join(tmpdir(), "agentics-proof-verb-"));
  for (const dir of [
    ".claude-plugin",
    "skills/alpha",
    ".github/evals/skills",
    "nested",
  ])
    mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, ".claude-plugin/plugin.json"), "{}\n");
  writeFileSync(join(root, "skills/alpha/SKILL.md"), "# alpha\n");
  writeFileSync(join(root, ".github/evals/skills/alpha.md"), "# alpha bank\n");
  const digest = computeRootDigest(root, "alpha");
  const method =
    status === "passing" || status === "needs-revision"
      ? "    grading-method: separate-provider-v1\n"
      : "";
  writeFileSync(
    join(root, ".github/evals/skills.yaml"),
    `model-ladders-reviewed: 2026-01-01\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.0.0\nskills:\n  alpha:\n    last-evaluated: 2026-01-02\n    eval-status: ${status}\n    eval-digest: ${digest}\n${method}`,
  );
  return {
    root,
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("real lister fails missing credentials without making a request", async () => {
  const box = checkout();
  try {
    const io = fakeIo({ cwd: box.root, env: {} });
    assert.equal(await proof.run(["--repo", box.root], io), 1);
    assert.equal(
      io.stderrText,
      "evals proof: listing open skill-quality issues: no GitHub credential: set GH_TOKEN or GITHUB_TOKEN\n",
    );
    assert.equal(io.stdoutText, "");
  } finally {
    box.dispose();
  }
});

test("prints only the summary for matching stamps and forwards caller context", async () => {
  const box = checkout();
  try {
    const env = { GITHUB_API_URL: "http://127.0.0.1:1/", GH_TOKEN: "x" };
    const io = fakeIo({ cwd: join(box.root, "nested"), env });
    let calls = 0;
    const result = await injectedRun(
      ["--since", "2026-01-01", "--github-repo", "owner/project"],
      io,
      {
        listOpenQualityIssues: async (options) => {
          calls++;
          assert.equal(options.owner, "owner");
          assert.equal(options.name, "project");
          assert.equal(options.env, env);
          assert.equal(options.signal, io.signal);
          return [];
        },
      },
    );
    assert.equal(result, 0);
    assert.equal(calls, 1);
    assert.equal(
      io.stdoutText,
      "skills: stamped 1/1, digest match 1/1, issues match\n",
    );
    assert.equal(io.stderrText, "");
  } finally {
    box.dispose();
  }
});

test("prints every mismatch before its summary and exits one", async () => {
  const box = checkout("needs-revision");
  try {
    const io = fakeIo({ cwd: box.root, env: {} });
    assert.equal(
      await injectedRun(["--repo", box.root], io, {
        listOpenQualityIssues: async () => [],
      }),
      1,
    );
    assert.equal(
      io.stdoutText,
      'skill alpha: needs-revision but no open issue titled "skill-reeval: alpha stamped needs-revision"\nskills: stamped 1/1, digest match 1/1, issues: 1 mismatch\n',
    );
    assert.equal(io.stderrText, "");
  } finally {
    box.dispose();
  }
});

test("negative: validates arguments, checkout and assets before listing issues", async () => {
  const empty = mkdtempSync(join(tmpdir(), "agentics-proof-empty-"));
  try {
    let calls = 0;
    const listOpenQualityIssues: ListIssues = async () => {
      calls++;
      return [];
    };
    const cases: [string[], string][] = [
      [["extra"], "evals proof: unexpected arguments\n"],
      [
        ["--since", "2026-02-30"],
        'evals proof: --since must be YYYY-MM-DD, not "2026-02-30"\n',
      ],
      [
        ["--since", "2026-2-03", "--github-repo", "a/b/c"],
        'evals proof: --since must be YYYY-MM-DD, not "2026-2-03"\n',
      ],
      ...["a/b/c", "a/", "/b", "ab"].map((value): [string[], string] => [
        ["--github-repo", value],
        `evals proof: --github-repo must be OWNER/REPO, not "${value}"\n`,
      ]),
      [[], "evals proof: no checkout found; pass --repo\n"],
      [
        ["--repo", empty],
        `evals proof: no skills/*/SKILL.md found under ${empty}; --repo must be an Agentics checkout\n`,
      ],
    ];
    for (const [argv, error] of cases) {
      const io = fakeIo({ cwd: empty, env: {} });
      assert.equal(await injectedRun(argv, io, { listOpenQualityIssues }), 2);
      assert.equal(io.stderrText, error);
      assert.equal(io.stdoutText, "");
      assert.equal(calls, 0, "network before argument check");
    }
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("listing and proof failures retain their distinct prefixes", async () => {
  const box = checkout();
  try {
    const failed = fakeIo({ cwd: box.root, env: {} });
    assert.equal(
      await injectedRun([], failed, {
        listOpenQualityIssues: async (options) => {
          assert.equal(options.owner, "muehz");
          assert.equal(options.name, "agentics");
          throw new Error("service unavailable");
        },
      }),
      1,
    );
    assert.equal(
      failed.stderrText,
      "evals proof: listing open skill-quality issues: service unavailable\n",
    );
    assert.equal(failed.stdoutText, "");
    writeFileSync(join(box.root, ".github/evals/skills.yaml"), "skills: {}\n");
    const invalid = fakeIo({ cwd: box.root, env: {} });
    let listed = false;
    assert.equal(
      await injectedRun([], invalid, {
        listOpenQualityIssues: async () => {
          listed = true;
          return [];
        },
      }),
      1,
    );
    assert.equal(listed, true);
    assert.equal(
      invalid.stderrText,
      'evals proof: .github/evals/skills.yaml: model-ladders-reviewed must be a YYYY-MM-DD date, got ""\n',
    );
    assert.equal(invalid.stdoutText, "");
  } finally {
    box.dispose();
  }
});

test("help and unknown flags use their Go-compatible streams without listing", async () => {
  let calls = 0;
  const deps = {
    listOpenQualityIssues: async () => {
      calls++;
      return [];
    },
  };
  const bad = fakeIo({ cwd: tmpdir(), env: {} });
  assert.equal(await injectedRun(["--bogus"], bad, deps), 2);
  assert.match(
    bad.stderrText,
    /^flag provided but not defined: -bogus\nUsage of evals proof:\n/,
  );
  assert.match(bad.stderrText, /repository holding the skill-quality issues/);
  assert.equal(bad.stdoutText, "");
  const help = fakeIo({ cwd: tmpdir(), env: {} });
  assert.equal(await injectedRun(["--help"], help, deps), 0);
  assert.equal(help.stderrText, "");
  assert.equal(
    help.stdoutText,
    bad.stderrText.slice(bad.stderrText.indexOf("Usage of")),
  );
  assert.equal(calls, 0, "network before argument check");
});
