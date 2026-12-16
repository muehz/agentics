import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createSandbox, canSymlink } from "../testing/fixture.ts";
import { computeRootDigest } from "../digest/digest.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { proofAssetFiles, proveAssets, summaryLine } from "./proof.ts";

const header =
  "model-ladders-reviewed: 2026-01-01\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.0.0\nskills:\n";
const opts = { since: "2026-01-01", kinds: ["skill"] };
const title = "skill-reeval: alpha stamped needs-revision";

function fixture(status = "passing", date = "2026-01-02") {
  const box = createSandbox();
  box.write("skills/alpha/SKILL.md", "# alpha\n");
  box.write(".github/evals/skills/alpha.md", "# alpha bank\n");
  const digest = computeRootDigest(box.root, "alpha");
  const method =
    status === "passing" || status === "needs-revision"
      ? "    grading-method: separate-provider-v1\n"
      : "";
  const record = (name = "alpha", stamp = digest) =>
    box.write(
      ".github/evals/skills.yaml",
      `${header}  ${name}:\n    last-evaluated: ${date}\n    eval-status: ${status}\n    eval-digest: ${stamp}\n${method}`,
    );
  record();
  return { ...box, digest, record };
}

test("proves matching stamps and reports sorted kind summaries", () => {
  const box = fixture();
  try {
    box.write("skills/beta/SKILL.md", "# beta\n");
    box.write(".github/evals/skills/beta.md", "# beta bank\n");
    const beta = computeRootDigest(box.root, "beta");
    box.write(
      ".github/evals/skills.yaml",
      `${header}  beta:\n    last-evaluated: 2026-01-02\n    eval-status: passing\n    eval-digest: ${beta}\n    grading-method: separate-provider-v1\n  alpha:\n    last-evaluated: 2026-01-02\n    eval-status: passing\n    eval-digest: ${box.digest}\n    grading-method: separate-provider-v1\n`,
    );
    assert.deepEqual(proofAssetFiles(box.root, "skill"), ["alpha", "beta"]);
    const result = proveAssets(box.root, opts, []);
    assert.deepEqual(result.mismatches, []);
    assert.deepEqual(result.summaries, [
      { kind: "skill", total: 2, stamped: 2, digestMatch: 2, issues: 0 },
    ]);
    assert.equal(
      summaryLine(result.summaries[0]!),
      "skills: stamped 2/2, digest match 2/2, issues match",
    );
    assert.deepEqual(proveAssets(box.root, { since: "", kinds: [] }, []), {
      mismatches: [],
      summaries: [],
    });
  } finally {
    box.dispose();
  }
});

test("missing entries skip every other check and unstamped status does not count", () => {
  const box = fixture();
  try {
    box.record("beta");
    box.remove(".github/evals/skills/alpha.md");
    const absent = proveAssets(box.root, opts, [{ number: 7, title }]);
    assert.deepEqual(absent.mismatches, [
      "skill alpha: no entry in .github/evals/skills.yaml",
    ]);
    assert.deepEqual(absent.summaries[0], {
      kind: "skill",
      total: 1,
      stamped: 0,
      digestMatch: 0,
      issues: 0,
    });
  } finally {
    box.dispose();
  }
  const unstamped = fixture("not-run", "never");
  try {
    const result = proveAssets(unstamped.root, opts, []);
    assert.deepEqual(result.mismatches, [
      'skill alpha: eval-status "not-run" is not passing or needs-revision',
    ]);
    assert.equal(result.summaries[0]!.stamped, 0);
    assert.equal(result.summaries[0]!.digestMatch, 1);
  } finally {
    unstamped.dispose();
  }
});

test("negative: date floor and never date affect stamping only when since is set", () => {
  const box = fixture();
  const never = fixture("passing", "never");
  try {
    const stale = proveAssets(
      box.root,
      { since: "2026-01-03", kinds: ["skill"] },
      [],
    );
    assert.deepEqual(
      stale.mismatches,
      ["skill alpha: last-evaluated 2026-01-02 is before --since 2026-01-03"],
      "date check missing",
    );
    assert.equal(stale.summaries[0]!.stamped, 0);
    assert.equal(stale.summaries[0]!.digestMatch, 1);
    const dated = proveAssets(never.root, opts, []);
    assert.deepEqual(dated.mismatches, [
      'skill alpha: last-evaluated "never" is not a YYYY-MM-DD date',
    ]);
    assert.equal(dated.summaries[0]!.stamped, 0);
    const undated = proveAssets(
      never.root,
      { since: "", kinds: ["skill"] },
      [],
    );
    assert.deepEqual(undated.mismatches, []);
    assert.equal(undated.summaries[0]!.stamped, 1);
  } finally {
    box.dispose();
    never.dispose();
  }
});

test("reports stale or unavailable digests without discarding other checks", () => {
  const box = fixture();
  try {
    box.write(".github/evals/skills/alpha.md", "# changed bank\n");
    const current = computeRootDigest(box.root, "alpha");
    const stale = proveAssets(box.root, opts, []);
    assert.deepEqual(stale.mismatches, [
      `skill alpha: eval-digest does not match current content (stamped "${box.digest}", current ${current})`,
    ]);
    assert.equal(stale.summaries[0]!.digestMatch, 0);
    box.remove(".github/evals/skills/alpha.md");
    let cause = "";
    try {
      computeRootDigest(box.root, "alpha");
    } catch (error) {
      cause = (error as Error).message;
    }
    assert.ok(cause);
    assert.deepEqual(proveAssets(box.root, opts, []).mismatches, [
      `skill alpha: cannot compute the current digest: ${cause}`,
    ]);
  } finally {
    box.dispose();
  }
});

test("negative: every matching issue is counted in both directions", () => {
  const box = fixture();
  const revision = fixture("needs-revision");
  try {
    const result = proveAssets(box.root, opts, [
      { number: 9, title },
      { number: 2, title },
      { number: 3, title: "skill-reeval: absent stamped needs-revision" },
    ]);
    assert.deepEqual(
      result.mismatches,
      [
        `skill alpha: passing, but issue #9 "${title}" is open`,
        `skill alpha: passing, but issue #2 "${title}" is open`,
      ],
      "all issue mismatches must be counted",
    );
    assert.equal(
      summaryLine(result.summaries[0]!),
      "skills: stamped 1/1, digest match 1/1, issues: 2 mismatches",
    );
    const missing = proveAssets(revision.root, opts, []);
    assert.deepEqual(missing.mismatches, [
      `skill alpha: needs-revision but no open issue titled "${title}"`,
    ]);
    assert.equal(
      summaryLine(missing.summaries[0]!),
      "skills: stamped 1/1, digest match 1/1, issues: 1 mismatch",
    );
    assert.deepEqual(
      proveAssets(revision.root, opts, [{ number: 7, title }]).mismatches,
      [],
    );
  } finally {
    box.dispose();
    revision.dispose();
  }
});

test("asset discovery is name-only and errors precede record reads", () => {
  const box = createSandbox();
  try {
    assert.throws(() => proveAssets(box.root, opts, []), {
      message: `no skills/*/SKILL.md found under ${box.root}; --repo must be an Agentics checkout`,
    });
    assert.throws(() => proofAssetFiles(box.root, 'agent\n"'), {
      message: 'unknown asset kind "agent\\n\\\""',
    });
    mkdirSync(join(box.root, "skills", "beta", "SKILL.md"), {
      recursive: true,
    });
    box.write("skills/alpha/SKILL.md", "x");
    box.write("skills/file", "x");
    box.write("skills/absent/README.md", "x");
    assert.deepEqual(proofAssetFiles(box.root, "skill"), ["alpha", "beta"]);
    assert.throws(() => proveAssets(box.root, opts, []), isNotExist);
  } finally {
    box.dispose();
  }
});

test(
  "asset discovery includes dangling leaf symlinks and linked skill directories",
  {
    skip: !canSymlink() && "host cannot create symlinks",
  },
  () => {
    const box = createSandbox();
    try {
      box.write("target/SKILL.md", "x");
      mkdirSync(join(box.root, "skills", "broken"), { recursive: true });
      symlinkSync("absent", join(box.root, "skills", "broken", "SKILL.md"));
      symlinkSync(
        join(box.root, "target"),
        join(box.root, "skills", "linked"),
        "junction",
      );
      assert.deepEqual(proofAssetFiles(box.root, "skill"), [
        "broken",
        "linked",
      ]);
    } finally {
      box.dispose();
    }
  },
);
