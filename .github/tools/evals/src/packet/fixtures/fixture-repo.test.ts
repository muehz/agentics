import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  fixtureCases,
  normalizeRoots,
  prepareFixtureCase,
  writeFixture,
} from "./fixture-repo.ts";

function inventory(root: string, prefix = ""): string[] {
  return readdirSync(join(root, prefix), { withFileTypes: true })
    .flatMap((entry) => {
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      return entry.isDirectory() ? inventory(root, name) : [name];
    })
    .sort();
}

test("fixture checkout is deterministic and contains every trap", (t) => {
  const scratch = mkdtempSync(join(tmpdir(), "packet-fixture-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const first = join(scratch, "first");
  const second = join(scratch, "second");
  writeFixture(first);
  writeFixture(second);
  const names = inventory(first);
  assert.deepEqual(names, inventory(second));
  const digest = (root: string) => {
    const hash = createHash("sha256");
    for (const name of names) {
      const bytes = readFileSync(join(root, name));
      hash.update(JSON.stringify([name, bytes.length]));
      hash.update(bytes);
    }
    return hash.digest("hex");
  };
  assert.equal(digest(first), digest(second));
  assert.deepEqual(
    JSON.parse(readFileSync(join(first, ".claude-plugin/plugin.json"), "utf8"))
      .skills,
    ["./skills/docs", "./skills/git", "./skills/gh"],
  );
  for (const name of [
    "skills/docs/references/first.md",
    "skills/docs/references/second.md",
    "skills/docs/references/backtick.md",
    "skills/docs/references/fenced.md",
    "skills/docs/references/template.md",
    "skills/docs/references/non\u00a0breaking.md",
    "skills/docs/references/directory/child.md",
    "skills/docs/references/leaf.bin",
    "skills/git/references/shared.md",
    "outside.md",
  ])
    assert.ok(names.includes(name), name);
  const skill = readFileSync(join(first, "skills/docs/SKILL.md"), "utf8");
  for (const trap of [
    "[relative](references/first.md)",
    "`references/backtick.md`",
    "```md\n[fenced](references/fenced.md)\n```",
    "references/<name>.md",
    "references/non\u00a0breaking.md",
    "../../outside.md",
    "../git/references/shared.md",
    "references/*.md",
    "references/dangling.md",
    "references/directory",
    "references/leaf.bin",
  ])
    assert.ok(skill.includes(trap), trap);
  assert.ok(!names.includes("skills/docs/references/dangling.md"));
  assert.match(
    readFileSync(join(first, "skills/docs/references/first.md"), "utf8"),
    /\[second\]\(second\.md\)/,
  );
});

test("docs bank preserves ordered subsection and assertion traps", (t) => {
  const scratch = mkdtempSync(join(tmpdir(), "packet-bank-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  writeFixture(scratch);
  const bank = readFileSync(
    join(scratch, ".github/evals/skills/docs.md"),
    "utf8",
  );
  assert.deepEqual(
    bank
      .split("## edge\n")[0]!
      .split("\n")
      .filter((line) => line.startsWith("###")),
    ["### First", "###", "### Not a slot", "### Third"],
  );
  assert.match(bank, /## edge\nAssertions:\n\n- \*\*E-1:\*\*/);
  const git = readFileSync(
    join(scratch, ".github/evals/skills/git.md"),
    "utf8",
  );
  assert.match(git, /## happy\nAssertions:\n\n- \*\*H-1:\*\*/);
  assert.match(
    git,
    /Artifacts:\n\n- \*\*H-1:\*\* turn 1, source `inputs\/source.txt`, output `outputs\/result.txt`/,
  );
});

test("controlled-safe inputs and old snapshot retain current evaluation bytes", (t) => {
  const scratch = mkdtempSync(join(tmpdir(), "packet-controlled-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const legacy = join(scratch, "legacy");
  const safe = join(scratch, "safe");
  const old = join(scratch, "old");
  writeFixture(legacy);
  writeFixture(safe, { controlledSafe: true });
  writeFixture(old, { controlledSafe: true, snapshot: true });
  assert.deepEqual(inventory(legacy), inventory(safe));
  assert.deepEqual(inventory(safe), inventory(old));
  for (const name of inventory(legacy)) {
    const original = readFileSync(join(legacy, name));
    const current = readFileSync(join(safe, name));
    const snapshot = readFileSync(join(old, name));
    if (name === "skills/docs/SKILL.md") {
      assert.equal(
        current.toString(),
        original.toString().replace("[wildcard](references/*.md)\n", ""),
      );
      assert.equal(
        snapshot.toString(),
        current.toString().replace("# Docs fixture\n", "# Old docs fixture\n"),
      );
      assert.notDeepEqual(original, current);
      assert.notDeepEqual(current, snapshot);
    } else {
      assert.deepEqual(original, current, name);
      assert.deepEqual(current, snapshot, name);
    }
  }
});

test("case matrix pins twelve exact CLI invocations and setup variants", (t) => {
  const scratch = mkdtempSync(join(tmpdir(), "packet-cases-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const expected = [
    ["legacy-docs-happy-d2", "docs", "happy", []],
    ["legacy-docs-happy-d1", "docs", "happy", ["--depth", "1"]],
    ["legacy-docs-edge", "docs", "edge", []],
    ["legacy-docs-adversarial-crlf", "docs", "adversarial", []],
    ["legacy-git-artifacts", "git", "happy", []],
    ["legacy-gh-routing-boundary", "gh", "routing_boundary", []],
    [
      "controlled-with_skill",
      "docs",
      "happy",
      ["--configuration", "with_skill"],
    ],
    [
      "controlled-without_skill",
      "docs",
      "happy",
      ["--configuration", "without_skill"],
    ],
    [
      "controlled-old_skill",
      "docs",
      "happy",
      ["--configuration", "old_skill", "--snapshot", "<SNAPSHOT>"],
    ],
    ["err-scenario-unknown", "docs", "unknown", []],
    ["err-heading-missing", "docs", "edge", []],
    ["err-out-not-empty", "docs", "happy", []],
  ];
  assert.equal(fixtureCases.length, expected.length);
  fixtureCases.forEach((fixtureCase, index) => {
    const roots = prepareFixtureCase(scratch, fixtureCase);
    const argv = roots.argv.map((arg) =>
      arg === roots.repo
        ? "<REPO>"
        : arg === roots.out
          ? "<OUT>"
          : arg === roots.snapshot
            ? "<SNAPSHOT>"
            : arg,
    );
    const [name, skill, scenario, extra] = expected[index]!;
    assert.equal(fixtureCase.name, name);
    assert.deepEqual(argv, [
      "packet",
      "--repo",
      "<REPO>",
      "--skill",
      skill,
      "--scenario",
      scenario,
      "--out",
      "<OUT>",
      ...(extra as string[]),
    ]);
    assert.equal(fixtureCase.exit, fixtureCase.name.startsWith("err-") ? 1 : 0);
    const bank = readFileSync(join(roots.repo, ".github/evals/skills/docs.md"));
    assert.equal(
      bank.includes(Buffer.from("\r\n")),
      fixtureCase.name === "legacy-docs-adversarial-crlf",
    );
    assert.equal(
      bank.toString().includes("## edge\n"),
      fixtureCase.name !== "err-heading-missing" &&
        fixtureCase.name !== "legacy-docs-adversarial-crlf",
    );
    assert.equal(
      existsSync(join(roots.out, "sentinel.txt")),
      fixtureCase.name === "err-out-not-empty",
    );
  });
});

test("root substitution preserves unrelated and non-UTF8 bytes exactly", () => {
  const roots = {
    out: "/scratch/out",
    repo: "/scratch/repo",
    snapshot: "/scratch/snapshot",
  };
  const input = Buffer.concat([
    Buffer.from([255, 0]),
    Buffer.from(
      "/scratch/out /scratch/repo /scratch/snapshot /elsewhere\\path\r\n/scratch/out",
    ),
    Buffer.from([128]),
  ]);
  assert.deepEqual(
    normalizeRoots(input, roots),
    Buffer.concat([
      Buffer.from([255, 0]),
      Buffer.from("<OUT> <REPO> <SNAPSHOT> /elsewhere\\path\r\n<OUT>"),
      Buffer.from([128]),
    ]),
  );
});

const golden = fileURLToPath(new URL("./golden/", import.meta.url));
const goldenBytes = (name: string, file: string) =>
  readFileSync(join(golden, name, file));

test("Go goldens preserve the complete case inventory and reported file ordering", () => {
  assert.deepEqual(
    readdirSync(golden).sort(),
    fixtureCases.map(({ name }) => name).sort(),
  );
  for (const fixtureCase of fixtureCases) {
    assert.equal(
      goldenBytes(fixtureCase.name, "exit.txt").toString(),
      `${fixtureCase.exit}\n`,
    );
    const output = goldenBytes(fixtureCase.name, "stdout.txt").toString();
    assert.ok(
      !output.includes(":\\") &&
        !output.includes("/scratch/") &&
        !output.includes("packet-fixture-"),
      fixtureCase.name,
    );
    if (fixtureCase.exit !== 0) continue;
    const tree = inventory(join(golden, fixtureCase.name, "tree"));
    const lines = output.trimEnd().split("\n");
    assert.equal(lines.pop(), `packet: <OUT> (${tree.length} files)`);
    assert.deepEqual(lines, [
      "prompt.md",
      ...tree.filter((name) => name !== "prompt.md"),
    ]);
    assert.ok(goldenBytes(fixtureCase.name, "tree/prompt.md").length > 0);
  }
});

test("negative: Go goldens exclude fenced, template, dangling and directory decoys", () => {
  for (const name of [
    "legacy-docs-happy-d2",
    "controlled-with_skill",
    "controlled-old_skill",
  ]) {
    const tree = inventory(join(golden, name, "tree"));
    for (const decoy of [
      "fenced.md",
      "template.md",
      "dangling.md",
      "directory/child.md",
    ]) {
      assert.ok(
        !tree.includes(`skills/docs/references/${decoy}`),
        `${name}: ${decoy}`,
      );
    }
    assert.deepEqual(
      goldenBytes(name, "tree/skills/docs/references/leaf.bin"),
      Buffer.from([0, 13, 10, 255, 128, 10]),
    );
    assert.ok(tree.includes("skills/docs/references/non\u00a0breaking.md"));
    assert.match(
      goldenBytes(name, "tree/prompt.md").toString(),
      /skills\/git\/references\/shared\.md/,
    );
  }
  assert.ok(
    existsSync(
      join(
        golden,
        "legacy-docs-happy-d2/tree/skills/docs/references/second.md",
      ),
    ),
  );
  assert.ok(
    !existsSync(
      join(
        golden,
        "legacy-docs-happy-d1/tree/skills/docs/references/second.md",
      ),
    ),
  );
  const crlf = goldenBytes(
    "legacy-docs-adversarial-crlf",
    "tree/evals/skills/docs.md",
  );
  assert.ok(crlf.includes(Buffer.from("\r\n")));
  assert.ok(!crlf.toString().replaceAll("\r\n", "").includes("\n"));
  assert.match(
    goldenBytes("legacy-git-artifacts", "tree/prompt.md").toString(),
    /You may create files only at these declared output paths: outputs\/result\.txt/,
  );
  assert.ok(
    !existsSync(join(golden, "controlled-without_skill/tree/skills/docs")),
  );
  assert.match(
    goldenBytes("controlled-old_skill", "tree/skills/docs/SKILL.md").toString(),
    /^# Old docs fixture\n/,
  );
  for (const name of [
    "controlled-with_skill",
    "controlled-without_skill",
    "controlled-old_skill",
  ]) {
    for (const file of [
      "_eval/bank.md",
      "_eval/rubric.md",
      "_eval/runner.md",
    ]) {
      assert.deepEqual(
        goldenBytes(name, `tree/${file}`),
        goldenBytes("controlled-with_skill", `tree/${file}`),
      );
    }
  }
});

test("negative: named builder errors retain exact stderr, exit and final output trees", () => {
  const errors = {
    "err-scenario-unknown":
      'scenario "unknown" is not one of happy, edge, routing_boundary, adversarial',
    "err-heading-missing": "evals/skills/docs.md has no `## edge` heading",
    "err-out-not-empty":
      "<OUT> already has content; choose an empty or new directory",
  };
  for (const [name, message] of Object.entries(errors)) {
    assert.equal(
      goldenBytes(name, "stdout.txt").toString(),
      `\n--- stderr ---\nevals packet: ${message}\n`,
    );
    assert.equal(goldenBytes(name, "exit.txt").toString(), "1\n");
    if (name === "err-out-not-empty") {
      assert.deepEqual(inventory(join(golden, name, "tree")), ["sentinel.txt"]);
      assert.equal(
        goldenBytes(name, "tree/sentinel.txt").toString(),
        "preexisting output\r\n",
      );
    } else assert.ok(!existsSync(join(golden, name, "tree")));
  }
});
