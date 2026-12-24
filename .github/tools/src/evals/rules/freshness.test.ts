import assert from "node:assert/strict";
import { mkdirSync, renameSync, symlinkSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { canSymlink, createSandbox } from "../testing/fixture.ts";
import { computeRootDigest } from "../digest/digest.ts";
import { freshnessRules } from "./freshness.ts";
import { RepoLinkError } from "./rules.ts";

function record(status = "passing", digest = ""): string {
  const method =
    status === "passing" || status === "needs-revision"
      ? "    grading-method: separate-provider-v1\n"
      : "";
  return `model-ladders-reviewed: 2026-01-01\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.2.3\nskills:\n  alpha:\n    last-evaluated: 2026-11-07\n    eval-status: ${status}\n${digest ? `    eval-digest: ${digest}\n` : ""}${method}`;
}
function checkout() {
  const s = createSandbox();
  s.write("skills/alpha/SKILL.md", "skill");
  s.write(".github/evals/skills/alpha.md", "bank");
  return s;
}

test("missing, unreadable and malformed records do not duplicate the record rule", () => {
  const s = checkout();
  try {
    assert.deepEqual(freshnessRules(s.root), []);
    s.write(".github/evals/skills.yaml", "bad-key: value\n");
    assert.deepEqual(freshnessRules(s.root), []);
    s.remove(".github/evals/skills.yaml");
    mkdirSync(path.join(s.root, ".github/evals/skills.yaml"));
    assert.deepEqual(freshnessRules(s.root), []);
    s.remove(".github/evals/skills.yaml");
    s.remove(".github/evals/skills/alpha.md");
    for (const [status, digest] of [
      ["not-run", ""],
      ["not-run", "a".repeat(64)],
      ["needs-revision", "a".repeat(64)],
    ] as const) {
      const historical = record(status, digest);
      s.write(".github/evals/skills.yaml", historical);
      assert.deepEqual(
        freshnessRules(s.root),
        [],
        `${status} must never compute its missing digest inputs`,
      );
      assert.deepEqual(
        s.read(".github/evals/skills.yaml"),
        Buffer.from(historical),
      );
    }
  } finally {
    s.dispose();
  }
});

test("passing claims require a digest bound to the current raw inputs", () => {
  const s = checkout();
  try {
    s.write(".github/evals/skills.yaml", record());
    assert.deepEqual(freshnessRules(s.root), [
      {
        rule: "eval-digest",
        path: ".github/evals/skills.yaml",
        message:
          "skills.alpha: passing requires eval-digest: <64 lowercase hex>; re-evaluate or set not-run",
      },
    ]);
    const digest = computeRootDigest(s.root, "alpha");
    s.write(".github/evals/skills.yaml", record("passing", digest));
    assert.deepEqual(freshnessRules(s.root), []);
    s.write(".github/evals/skills/alpha.md", "changed bank");
    assert.deepEqual(freshnessRules(s.root), [
      {
        rule: "eval-digest",
        path: ".github/evals/skills.yaml",
        message:
          "skills.alpha: passing evaluation does not match current content; re-evaluate or set not-run",
      },
    ]);
    s.write(".github/evals/skills.yaml", record("needs-revision", digest));
    assert.deepEqual(freshnessRules(s.root), []);
  } finally {
    s.dispose();
  }
});

test(
  "negative: a linked required bank aborts the audit rather than becoming a failure",
  { skip: !canSymlink() },
  () => {
    const s = checkout();
    try {
      s.write(".github/evals/skills.yaml", record("passing", "a".repeat(64)));
      s.write("bank-target.md", "bank");
      s.remove(".github/evals/skills/alpha.md");
      s.symlink(
        ".github/evals/skills/alpha.md",
        path.join(s.root, "bank-target.md"),
      );
      assert.throws(
        () => freshnessRules(s.root),
        (error: unknown) => {
          assert.ok(
            error instanceof RepoLinkError,
            "required bank link was demoted to a failure",
          );
          assert.equal(
            error.message,
            ".github/evals/skills/alpha.md: symlinks are not supported",
          );
          return true;
        },
        "required bank link was demoted to a failure",
      );
      s.write(".github/evals/skills.yaml", record("not-run"));
      assert.deepEqual(freshnessRules(s.root), []);
    } finally {
      s.dispose();
    }
  },
);

test(
  "a linked reference becomes the digest verification failure",
  { skip: !canSymlink() },
  () => {
    const s = checkout();
    try {
      s.write(".github/evals/skills.yaml", record("passing", "a".repeat(64)));
      s.write("guide-target.md", "guide");
      s.symlink(
        "skills/alpha/references/guide.md",
        path.join(s.root, "guide-target.md"),
      );
      assert.deepEqual(freshnessRules(s.root), [
        {
          rule: "eval-digest",
          path: ".github/evals/skills.yaml",
          message:
            "skills.alpha: cannot verify passing evaluation: skills/alpha/references/guide.md: symlinks are not supported",
        },
      ]);
    } finally {
      s.dispose();
    }
  },
);

test("missing required inputs are digest failures instead of precheck audit errors", () => {
  const s = checkout();
  try {
    s.write(".github/evals/skills.yaml", record("passing", "a".repeat(64)));
    s.remove(".github/evals/skills/alpha.md");
    const failures = freshnessRules(s.root);
    assert.equal(failures.length, 1);
    assert.equal(failures[0]!.rule, "eval-digest");
    assert.match(
      failures[0]!.message,
      /^skills\.alpha: cannot verify passing evaluation: /,
    );
    assert.match(failures[0]!.message, /evals[\\/]skills[\\/]alpha\.md/);
  } finally {
    s.dispose();
  }
});

test(
  "linked reference and required bank preserve competing digest error precedence",
  { skip: !canSymlink() },
  () => {
    const s = checkout();
    try {
      const reference = "skills/alpha/references/nested/example.md";
      s.write(reference, "reference");
      s.write(
        ".github/evals/skills.yaml",
        record("passing", computeRootDigest(s.root, "alpha")),
      );
      assert.deepEqual(freshnessRules(s.root), []);
      for (const [source, target] of [
        [reference, "reference-target.md"],
        [".github/evals/skills/alpha.md", "bank-target.md"],
      ]) {
        s.write(target!, s.read(source!));
        s.remove(source!);
        s.symlink(source!, path.join(s.root, target!));
      }
      assert.throws(() => computeRootDigest(s.root, "alpha"), {
        message: `${reference}: symlinks are not supported`,
      });
      assert.throws(
        () => freshnessRules(s.root),
        (error) =>
          error instanceof RepoLinkError &&
          error.message ===
            ".github/evals/skills/alpha.md: symlinks are not supported",
      );
    } finally {
      s.dispose();
    }
  },
);

for (const rel of ["skills/alpha/references", "skills/alpha/references/item"]) {
  test(
    `reference link ${rel} remains an eval-digest failure`,
    { skip: !canSymlink() },
    () => {
      const s = checkout();
      try {
        s.write("skills/alpha/references/item", "reference");
        s.write("reference-target/item", "reference");
        s.write(
          ".github/evals/skills.yaml",
          record("passing", computeRootDigest(s.root, "alpha")),
        );
        assert.deepEqual(freshnessRules(s.root), []);
        s.remove(rel);
        const directory = rel === "skills/alpha/references";
        symlinkSync(
          path.join(
            s.root,
            directory ? "reference-target" : "reference-target/item",
          ),
          path.join(s.root, rel),
          directory ? "dir" : "file",
        );
        assert.throws(() => computeRootDigest(s.root, "alpha"), {
          message: `${rel}: symlinks are not supported`,
        });
        let failures: ReturnType<typeof freshnessRules> = [];
        assert.doesNotThrow(() => {
          failures = freshnessRules(s.root);
        }, "an enumerated reference link must remain a rule failure");
        assert.deepEqual(failures, [
          {
            rule: "eval-digest",
            path: ".github/evals/skills.yaml",
            message: `skills.alpha: cannot verify passing evaluation: ${rel}: symlinks are not supported`,
          },
        ]);
      } finally {
        s.dispose();
      }
    },
  );
}

test("negative: editing linked guidance in another skill does not invalidate a passing skill", (t) => {
  const s = checkout();
  t.after(() => s.dispose());
  s.write("skills/alpha/SKILL.md", "[guide](../beta/references/guide.md)");
  s.write("skills/beta/SKILL.md", "beta skill");
  s.write("skills/beta/references/guide.md", "before");
  s.write(".github/evals/skills/beta.md", "beta bank");
  const alpha = record("passing", computeRootDigest(s.root, "alpha"));
  const claims =
    alpha +
    `  beta:
    last-evaluated: 2026-11-07
    eval-status: passing
    eval-digest: ${computeRootDigest(s.root, "beta")}
    grading-method: separate-provider-v1
`;
  s.write(".github/evals/skills.yaml", claims);
  assert.deepEqual(freshnessRules(s.root), []);
  s.write("skills/beta/references/guide.md", "after");
  assert.deepEqual(freshnessRules(s.root), [
    {
      rule: "eval-digest",
      path: ".github/evals/skills.yaml",
      message:
        "skills.beta: passing evaluation does not match current content; re-evaluate or set not-run",
    },
  ]);
  assert.equal(s.read(".github/evals/skills.yaml").toString(), claims);
});

test("a fixture in the evaluated checkout does not invalidate a passing evaluation", () => {
  const s = checkout();
  try {
    s.write(
      ".github/evals/skills.yaml",
      record("passing", computeRootDigest(s.root, "alpha")),
    );
    assert.deepEqual(freshnessRules(s.root), []);
    s.write("evals/fixtures/alpha/item", "fixture");
    assert.deepEqual(freshnessRules(s.root), []);
  } finally {
    s.dispose();
  }
});

for (const rel of [
  "skills/alpha/SKILL.md",
  "skills/alpha/references/nested/example.md",
]) {
  test(`a comment in ${rel} invalidates its bound passing evaluation`, () => {
    const s = checkout();
    try {
      s.write("skills/alpha/references/nested/example.md", "# Reference\n");
      const before = computeRootDigest(s.root, "alpha");
      s.write(".github/evals/skills.yaml", record("passing", before));
      assert.deepEqual(freshnessRules(s.root), []);
      s.write(rel, s.read(rel).toString() + "\n<!-- one comment -->\n");
      assert.notEqual(computeRootDigest(s.root, "alpha"), before);
      assert.deepEqual(freshnessRules(s.root), [
        {
          rule: "eval-digest",
          path: ".github/evals/skills.yaml",
          message:
            "skills.alpha: passing evaluation does not match current content; re-evaluate or set not-run",
        },
      ]);
    } finally {
      s.dispose();
    }
  });
}

function boundFreshnessFixture() {
  const s = checkout();
  try {
    s.write(
      "skills/alpha/SKILL.md",
      '---\nname: alpha\ndescription: Test skill for alpha.\nversion: "1.0.0"\nmetadata:\n    surfaces: [claude-code]\n---\n\n# alpha\n\nA current-state body.\n',
    );
    s.write(
      ".github/evals/skills/alpha.md",
      "# alpha scenario bank\n\n## happy\n\n```text\nHappy-path request.\n```\n\n## edge\n\n```text\nEdge-case request.\n```\n\n## routing_boundary\n\n```text\nRouting-boundary request.\n```\n\n## adversarial\n\n```text\nInitial adversarial request.\n```\n\n```text\nPressure turn.\n```\n",
    );
    s.write("skills/alpha/references/nested/example.md", "# Reference\n");
    const before = computeRootDigest(s.root, "alpha");
    s.write(
      ".github/evals/skills.yaml",
      record("passing", before).replace("2026-11-07", "2026-08-09"),
    );
    assert.deepEqual(freshnessRules(s.root), []);
    return { s, before };
  } catch (error) {
    s.dispose();
    throw error;
  }
}

test("one bound passing fixture survives record sibling and CRLF edits then rejects a new reference", () => {
  const { s, before } = boundFreshnessFixture();
  try {
    s.write(
      ".github/evals/skills.yaml",
      s
        .read(".github/evals/skills.yaml")
        .toString()
        .replace("2026-08-09", "2026-09-05"),
    );
    s.write("skills/sibling/references/example.md", "outside scope");
    for (const rel of [
      "skills/alpha/SKILL.md",
      "skills/alpha/references/nested/example.md",
      ".github/evals/skills/alpha.md",
    ])
      s.write(rel, s.read(rel).toString().replaceAll("\n", "\r\n"));
    assert.equal(computeRootDigest(s.root, "alpha"), before);
    assert.deepEqual(freshnessRules(s.root), []);
    s.write("skills/alpha/references/new.txt", "new file");
    assert.notEqual(computeRootDigest(s.root, "alpha"), before);
    assert.deepEqual(freshnessRules(s.root), [
      {
        rule: "eval-digest",
        path: ".github/evals/skills.yaml",
        message:
          "skills.alpha: passing evaluation does not match current content; re-evaluate or set not-run",
      },
    ]);
  } finally {
    s.dispose();
  }
});

for (const change of ["rename", "delete", "body-stamp"]) {
  test(`a bound passing fixture becomes stale after ${change}`, () => {
    const { s, before } = boundFreshnessFixture();
    try {
      const rel = "skills/alpha/references/nested/example.md";
      if (change === "rename")
        renameSync(path.join(s.root, rel), path.join(s.root, rel + ".renamed"));
      else if (change === "delete") s.remove(rel);
      else {
        const skill = s.read("skills/alpha/SKILL.md").toString();
        assert.ok(skill.includes("A current-state body."));
        s.write(
          "skills/alpha/SKILL.md",
          skill.replace(
            "A current-state body.",
            "    eval-digest: body content",
          ),
        );
      }
      assert.notEqual(computeRootDigest(s.root, "alpha"), before);
      assert.deepEqual(freshnessRules(s.root), [
        {
          rule: "eval-digest",
          path: ".github/evals/skills.yaml",
          message:
            "skills.alpha: passing evaluation does not match current content; re-evaluate or set not-run",
        },
      ]);
    } finally {
      s.dispose();
    }
  });
}
