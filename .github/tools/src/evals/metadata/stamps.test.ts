import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import test from "node:test";
import { createSandbox, type Sandbox } from "../testing/fixture.ts";
import { cleanEnv } from "../testing/run-cli.ts";
import { load, treeFromFiles } from "../gittree/tree.ts";
import { computeDigest, computeRootDigest } from "../digest/digest.ts";
import { dirTree, type Tree } from "../repo/tree.ts";
import { compareStamps, stampReportBetween } from "./stamps.ts";

function record(
  statuses: Record<string, string>,
  date = "2026-09-01",
  methods: Record<string, string> = {},
): string {
  return (
    "model-ladders-reviewed: 2026-01-01\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.0.0\nskills:\n" +
    Object.entries(statuses)
      .map(([name, status]) => {
        const method = Object.hasOwn(methods, name)
          ? methods[name]!
          : status === "passing" || status === "needs-revision"
            ? "separate-provider-v1"
            : "";
        return (
          `  ${name}:\n    last-evaluated: ${date}\n    eval-status: ${status}\n` +
          (status === "passing" ? `    eval-digest: ${"0".repeat(64)}\n` : "") +
          (method ? `    grading-method: ${method}\n` : "")
        );
      })
      .join("")
  );
}

function files(
  statuses: Record<string, string>,
  edits: Record<string, string | null> = {},
): Record<string, string> {
  const result: Record<string, string> = {
    ".github/evals/skills.yaml": record(statuses),
  };
  for (const name of Object.keys(statuses)) {
    result[`skills/${name}/SKILL.md`] = `# ${name}\n`;
    result[`.github/evals/skills/${name}.md`] = `# ${name} bank\n`;
  }
  for (const [name, value] of Object.entries(edits)) {
    if (value === null) delete result[name];
    else result[name] = value;
  }
  return result;
}

function tree(
  statuses: Record<string, string>,
  edits: Record<string, string | null> = {},
): Tree {
  return treeFromFiles(
    Object.entries(files(statuses, edits)).map(([path, data]) => ({
      path,
      data,
    })),
  );
}

test("reports passing resets in bytewise asset order without digesting them", () => {
  const report = compareStamps(
    tree({ gamma: "passing", delta: "passing", alpha: "passing" }),
    tree(
      { gamma: "needs-revision", delta: "passing", alpha: "not-run" },
      {
        ".github/evals/skills/alpha.md": null,
        "skills/alpha/SKILL.md": "edited",
      },
    ),
  );
  assert.deepEqual(report, {
    reset: [
      { path: "skills/alpha/SKILL.md", from: "passing", to: "not-run" },
      { path: "skills/gamma/SKILL.md", from: "passing", to: "needs-revision" },
    ],
    changed: [],
    notComparable: "",
  });
});

test("negative: content comparison ignores record-only and neighboring changes", () => {
  const base = tree({ alpha: "not-run", beta: "not-run" });
  const unchanged = compareStamps(
    base,
    tree(
      { alpha: "not-run", beta: "not-run" },
      {
        ".github/evals/skills.yaml": record(
          { alpha: "not-run", beta: "not-run" },
          "2026-09-29",
        ),
      },
    ),
  );
  assert.deepEqual(unchanged.changed, [], "record change counted as content");
  for (const path of [
    "skills/beta/SKILL.md",
    "skills/beta/references/guide.md",
    ".github/evals/skills/beta.md",
  ]) {
    const report = compareStamps(
      base,
      tree({ alpha: "not-run", beta: "not-run" }, { [path]: "edited\n" }),
    );
    assert.deepEqual(report.changed, [
      { path: "skills/beta/SKILL.md", from: "not-run", to: "not-run" },
    ]);
    assert.deepEqual(report.reset, []);
  }
});

test("fixtures in the evaluated checkout do not move a stamp", () => {
  const base = tree({ alpha: "not-run", beta: "not-run" });
  const report = compareStamps(
    base,
    tree(
      { alpha: "not-run", beta: "not-run" },
      { "evals/fixtures/beta/input.txt": "edited\n" },
    ),
  );
  assert.deepEqual(report.changed, []);
});

test("new assets omit from, missing entries are not not-run, and status moves are ignored", () => {
  assert.deepEqual(
    compareStamps(
      tree({ old: "passing" }),
      tree({ fresh: "not-run", ready: "passing" }),
    ).changed,
    [{ path: "skills/fresh/SKILL.md", to: "not-run" }],
  );
  assert.deepEqual(
    compareStamps(
      tree({ other: "not-run" }, { "skills/alpha/SKILL.md": "# alpha\n" }),
      tree({ alpha: "not-run", other: "not-run" }),
    ).changed,
    [],
  );
  for (const [from, to] of [
    ["needs-revision", "not-run"],
    ["not-run", "needs-revision"],
  ]) {
    assert.deepEqual(
      compareStamps(
        tree({ alpha: from! }),
        tree({ alpha: to! }, { "skills/alpha/SKILL.md": "edited" }),
      ),
      { reset: [], changed: [], notComparable: "" },
    );
  }
});

test("notes missing base inputs but computes the head digest first", () => {
  const noBank = tree(
    { beta: "not-run" },
    {
      ".github/evals/skills/beta.md": null,
      ".github/evals/skills/other.md": "# Other bank\n",
    },
  );
  assert.deepEqual(compareStamps(noBank, tree({ beta: "not-run" })).changed, [
    {
      path: "skills/beta/SKILL.md",
      from: "not-run",
      to: "not-run",
      note: ".github/evals/skills/beta.md missing at the merge base",
    },
  ]);
  assert.throws(() => compareStamps(noBank, noBank), {
    message:
      "skills/beta/SKILL.md: digest at head: lstat .github/evals/skills/beta.md: file does not exist",
  });
});

test("reads base record first and labels missing and invalid record sides", () => {
  const absent = tree(
    { alpha: "not-run" },
    { ".github/evals/skills.yaml": null },
  );
  const good = tree({ alpha: "not-run" });
  for (const [base, head, side] of [
    [absent, good, "base"],
    [good, absent, "head"],
    [absent, absent, "base"],
  ] as const) {
    assert.deepEqual(compareStamps(base, head), {
      reset: [],
      changed: [],
      notComparable: `not comparable: ${side} predates .github/evals/skills.yaml; merge or rebase main`,
    });
  }
  const invalid = tree({ alpha: "invalid" });
  assert.throws(
    () => compareStamps(good, invalid),
    /^Error: head: \.github\/evals\/skills.yaml: skills.alpha.eval-status/,
  );
  assert.throws(
    () => compareStamps(invalid, absent),
    /^Error: base: \.github\/evals\/skills.yaml: skills.alpha.eval-status/,
  );
  for (const method of ["self-graded-v1", ""]) {
    const legacy = tree(
      { alpha: "passing" },
      {
        ".github/evals/skills.yaml": record(
          { alpha: "passing" },
          "2026-09-01",
          { alpha: method },
        ),
      },
    );
    assert.throws(
      () => compareStamps(legacy, good),
      /^Error: base: \.github\/evals\/skills\.yaml: skills\.alpha\.grading-method must be separate-provider-v1/,
    );
    assert.throws(
      () => compareStamps(good, legacy),
      /^Error: head: \.github\/evals\/skills\.yaml: skills\.alpha\.grading-method must be separate-provider-v1/,
    );
  }
});

test("base symlinks fail stat and head symlinks fail digest when required", () => {
  const regular = files({ alpha: "not-run" });
  const linked = treeFromFiles(
    Object.entries(regular).map(([path, data]) => ({
      path,
      data: path === "skills/alpha/SKILL.md" ? "target" : data,
      mode: path === "skills/alpha/SKILL.md" ? "120000" : "100644",
    })),
  );
  assert.throws(() => compareStamps(linked, tree({ alpha: "not-run" })), {
    message: "open skills/alpha/SKILL.md: symlinks are not followed",
  });
  assert.throws(() => compareStamps(tree({ alpha: "not-run" }), linked), {
    message:
      "skills/alpha/SKILL.md: digest at head: skills/alpha/SKILL.md: symlinks are not supported",
  });
  const passingLink = treeFromFiles(
    Object.entries(regular).map(([path, data]) => ({
      path,
      data:
        path === ".github/evals/skills.yaml"
          ? record({ alpha: "passing" })
          : data,
      mode: path === "skills/alpha/SKILL.md" ? "120000" : "100644",
    })),
  );
  assert.deepEqual(compareStamps(tree({ alpha: "not-run" }), passingLink), {
    reset: [],
    changed: [],
    notComparable: "",
  });
});

test("resolves head first and compares a Git branch to its fork point", () => {
  assert.throws(() => stampReportBetween("absent", "-base", "-head"), {
    message: 'invalid ref "-head"',
  });
  const s = createSandbox();
  const git = (args: string[]) =>
    execFileSync("git", ["-C", s.root, ...args], {
      encoding: "utf8",
      stdio: "pipe",
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(
            ([key]) => !key.toUpperCase().startsWith("GIT_"),
          ),
        ),
        GIT_CONFIG_GLOBAL: join(s.root, "..", "gitconfig"),
        GIT_CONFIG_SYSTEM: join(s.root, "..", "gitconfig"),
        GIT_CONFIG_NOSYSTEM: "1",
      },
    }).trim();
  try {
    s.initGit();
    for (const [path, data] of Object.entries(files({ alpha: "not-run" })))
      s.write(path, data);
    s.write("skills/alpha/SKILL.md", "[template](templates/template.txt)\n");
    s.write("skills/alpha/templates/template.txt", "original\n");
    s.commitAll("fork", "2026-01-01T00:00:00Z");
    const fork = git(["rev-parse", "HEAD"]);
    s.write(
      "skills/alpha/templates/template.txt",
      "same edit on both branches\n",
    );
    s.commitAll("main later", "2026-01-02T00:00:00Z");
    git(["checkout", "-b", "feature", fork]);
    s.write(
      "skills/alpha/templates/template.txt",
      "same edit on both branches\n",
    );
    s.commitAll("feature", "2026-01-03T00:00:00Z");
    const head = git(["rev-parse", "HEAD"]);
    s.write("skills/alpha/templates/template.txt", "original\n");
    s.write("skills/alpha/SKILL.md", "no links here\n");
    const result = stampReportBetween(s.root, "main", "feature");
    assert.throws(() => stampReportBetween(s.root, "", "feature"), {
      message: 'invalid ref ""',
    });
    assert.equal(result.from, fork);
    assert.equal(result.to, head);
    assert.match(result.from, /^[0-9a-f]{40}$/);
    assert.match(result.to, /^[0-9a-f]{40}$/);
    assert.deepEqual(result.report.changed, [
      { path: "skills/alpha/SKILL.md", from: "not-run", to: "not-run" },
    ]);
    s.remove(".github/evals/skills.yaml");
    s.commitAll("without record", "2026-01-04T00:00:00Z");
    assert.equal(
      stampReportBetween(s.root, fork, "HEAD").report.notComparable,
      "not comparable: head predates .github/evals/skills.yaml; merge or rebase main",
    );
  } finally {
    s.dispose();
  }
});

function committedBytes(sandbox: Sandbox, args: string[]): Buffer {
  return execFileSync("git", ["-C", sandbox.root, ...args], {
    env: {
      ...cleanEnv(),
      GIT_CONFIG_GLOBAL: join(sandbox.root, "..", "gitconfig"),
      GIT_CONFIG_SYSTEM: join(sandbox.root, "..", "gitconfig"),
      GIT_CONFIG_NOSYSTEM: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

test("V3 frames the same bytes on disk and in Git in either listing order", () => {
  const sandbox = createSandbox();
  try {
    sandbox.initGit();
    const inputs = {
      "skills/beta/SKILL.md":
        "---\nname: demo\nmetadata:\n    surfaces: [codex]\n---\nBeta\r\nwith a CRLF line\n",
      "skills/beta/references/r.md": "Reference\n",
      "skills/beta/references/sub/s.md": "Nested\n",
      "skills/beta/references/é.bin": Buffer.from([0xff, 0, 13, 10, 13, 0x80]),
      ".github/evals/skills/beta.md": "# Bank\n",
      "evals/fixtures/beta/input.txt": "ignored\n",
    };
    for (const [path, data] of Object.entries(inputs))
      sandbox.write(path, data);
    sandbox.commitAll("digest inputs", "2026-01-01T00:00:00Z");
    const commit = committedBytes(sandbox, ["rev-parse", "HEAD"])
      .toString()
      .trim();
    assert.deepEqual(
      committedBytes(sandbox, [
        "cat-file",
        "-p",
        `${commit}:skills/beta/SKILL.md`,
      ]),
      Buffer.from(inputs["skills/beta/SKILL.md"]),
    );
    // Spell out the sorted, normalized frames independently of the tree reader.
    const original =
      "28:.github/evals/skills/beta.md7:# Bank\n" +
      "20:skills/beta/SKILL.md73:---\nname: demo\nmetadata:\n    surfaces: [codex]\n---\nBeta\nwith a CRLF line\n" +
      "27:skills/beta/references/r.md10:Reference\n" +
      "31:skills/beta/references/sub/s.md7:Nested\n";
    assert.equal(
      createHash("sha256").update(original).digest("hex"),
      "bf053849019e7f008a0ff14234a04ea73e30647b1983408fb3e9a27b24540e0e",
    );
    const frames = Buffer.concat([
      Buffer.from(original + "29:skills/beta/references/é.bin5:"),
      Buffer.from([0xff, 0, 10, 13, 0x80]),
    ]);
    const expected = createHash("sha256")
      .update("eval-digest-v3\n")
      .update(frames)
      .digest("hex");
    const paths = ["skills", ".github/evals"];
    const committed = load(sandbox.root, commit, ...paths);
    for (const tree of [dirTree(sandbox.root), committed]) {
      const reversed = {
        ...tree,
        readDir: (path: string) => tree.readDir(path).reverse(),
      };
      for (const listing of [tree, reversed]) {
        const actual = computeDigest(listing, "beta");
        assert.match(actual, /^[0-9a-f]{64}$/);
        assert.equal(actual, expected);
        assert.notEqual(
          actual,
          createHash("sha256").update(frames).digest("hex"),
        );
      }
    }
    sandbox.write("skills/beta/SKILL.md", "dirty skill\n");
    sandbox.write(
      "skills/beta/references/sub/s.md",
      "dirty nested reference\n",
    );
    assert.notEqual(computeRootDigest(sandbox.root, "beta"), expected);
    assert.equal(computeDigest(committed, "beta"), expected);
    assert.equal(
      computeDigest(load(sandbox.root, commit, ...paths), "beta"),
      expected,
    );
  } finally {
    sandbox.dispose();
  }
});

test("committed CRLF reference bytes retain their digest after dirty worktree edits", () => {
  const sandbox = createSandbox();
  try {
    sandbox.initGit();
    sandbox.write("skills/beta/SKILL.md", "Skill\n");
    sandbox.write(".github/evals/skills/beta.md", "Bank\n");
    sandbox.write("skills/beta/references/sub/a.txt", "Reference\r\n");
    sandbox.commitAll("reference inputs", "2026-01-01T00:00:00Z");
    const commit = committedBytes(sandbox, ["rev-parse", "HEAD"])
      .toString()
      .trim();
    assert.deepEqual(
      committedBytes(sandbox, [
        "cat-file",
        "-p",
        `${commit}:skills/beta/references/sub/a.txt`,
      ]),
      Buffer.from("Reference\r\n"),
    );
    const paths = [
      "skills",
      ".github/evals/skills",
      ".github/evals/skills.yaml",
    ];
    // CRLF reads as LF, so the same tree with LF bytes digests the same.
    const lf = createSandbox();
    let expected: string;
    try {
      lf.write("skills/beta/SKILL.md", "Skill\n");
      lf.write(".github/evals/skills/beta.md", "Bank\n");
      lf.write("skills/beta/references/sub/a.txt", "Reference\n");
      expected = computeRootDigest(lf.root, "beta");
    } finally {
      lf.dispose();
    }
    assert.equal(computeRootDigest(sandbox.root, "beta"), expected);
    assert.equal(
      computeDigest(load(sandbox.root, commit, ...paths), "beta"),
      expected,
    );
    sandbox.write("skills/beta/references/sub/a.txt", "dirty reference\n");
    assert.notEqual(computeRootDigest(sandbox.root, "beta"), expected);
    assert.equal(
      computeDigest(load(sandbox.root, commit, ...paths), "beta"),
      expected,
    );
  } finally {
    sandbox.dispose();
  }
});

test("negative: compareStamps ignores edits to another linked skill", () => {
  const record =
    "model-ladders-reviewed: 2026-01-01\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.2.3\nskills:\n  alpha:\n    last-evaluated: never\n    eval-status: not-run\n  beta:\n    last-evaluated: never\n    eval-status: not-run\n";
  const base = createSandbox();
  const head = createSandbox();
  try {
    for (const s of [base, head]) {
      s.write("skills/alpha/SKILL.md", "[beta](../beta/SKILL.md)\n");
      s.write(".github/evals/skills/alpha.md", "alpha bank\n");
      s.write("skills/beta/SKILL.md", "beta v1\n");
      s.write(".github/evals/skills/beta.md", "beta bank\n");
      s.write(".github/evals/skills.yaml", record);
    }
    head.write("skills/beta/SKILL.md", "beta v2\n");
    const report = compareStamps(dirTree(base.root), dirTree(head.root));
    assert.deepEqual(
      report.changed.map((c) => c.path),
      ["skills/beta/SKILL.md"],
    );
  } finally {
    base.dispose();
    head.dispose();
  }
});

test("batched stampReportBetween across multiple skills with owned guidance matches compareStamps", () => {
  const s = createSandbox();
  try {
    s.initGit();
    for (const [rel, data] of Object.entries(
      files({ alpha: "not-run", beta: "not-run", gamma: "passing" }),
    ))
      s.write(rel, data);
    s.write("skills/alpha/SKILL.md", "[g](guides/g1.md)\n");
    s.write("skills/alpha/guides/g1.md", "[g2](g2.md)\n");
    s.write("skills/alpha/guides/g2.md", "depth 2 v1\n");
    s.write("skills/beta/references/r.md", "ref v1\n");
    s.commitAll("base", "2026-01-01T00:00:00Z");
    const base = committedBytes(s, ["rev-parse", "HEAD"]).toString().trim();

    s.write("skills/alpha/guides/g2.md", "depth 2 v2\n");
    s.write(
      ".github/evals/skills.yaml",
      record({ alpha: "not-run", beta: "not-run", gamma: "not-run" }),
    );
    s.commitAll("head", "2026-01-02T00:00:00Z");
    const head = committedBytes(s, ["rev-parse", "HEAD"]).toString().trim();

    const batched = stampReportBetween(s.root, base, head).report;
    const unbatched = compareStamps(load(s.root, base), load(s.root, head));
    assert.deepEqual(batched, unbatched);
    assert.deepEqual(batched.reset, [
      { path: "skills/gamma/SKILL.md", from: "passing", to: "not-run" },
    ]);
    assert.deepEqual(batched.changed, [
      { path: "skills/alpha/SKILL.md", from: "not-run", to: "not-run" },
    ]);
  } finally {
    s.dispose();
  }
});
