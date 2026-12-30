// digest CRLF replacement | negative: crlf files digest like LF files | CRLF digest differs from LF
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createSandbox } from "../testing/fixture.ts";
import { dirTree, type Tree } from "../repo/tree.ts";
import { treeFromFiles, load, resolve, revisionTree } from "../gittree/tree.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { RUBRIC_FILE, SKILL_RUNNER_FILE } from "../packet/target.ts";
import {
  captureDigest,
  computeDigest,
  computeRootDigest,
  createRootDigestCache,
  digestLookup,
  digestMembership,
  digestProtectedPaths,
} from "./digest.ts";

test("only eligible owned destinations enter guidance observations, even when absent or directories", () => {
  const excluded = [
    ".github/evals/skills.yaml",
    "evals/SKILLS.YAML",
    "evals/fixtures/a/file.md",
    "evals/Fixtures/a/file.md",
    "fixtures/a/file.md",
    "Fixtures/a/file.md",
    "shared/.GiT/config",
    "skills/a/references/.git/data",
    "skills/other/SKILL.md",
    "outside.md",
  ];
  const asset = "skills/a/SKILL.md";
  const bank = ".github/evals/skills/a.md";
  const tree = treeFromFiles([
    {
      path: asset,
      data: [...excluded, "skills/a/missing.md", "skills/a/folder"]
        .map((rel) => `[x](../../${rel})`)
        .join("\n"),
    },
    { path: bank, data: "bank" },
    { path: "skills/a/folder/child", data: "ignored" },
    { path: "shared/hidden.md", data: "never reached" },
    ...excluded.map((path) => ({
      path,
      data: "[hidden](../../shared/hidden.md)",
    })),
  ]);
  const result = captureDigest(
    {
      ...tree,
      lstat(path) {
        assert.ok(
          !/(?:^|\/)\.git(?:\/|$)|fixtures|skills\.yaml|skills\/other|outside\.md/i.test(
            path,
          ),
          path,
        );
        return tree.lstat(path);
      },
    },
    "a",
  );
  assert.deepEqual(
    result.guidance,
    new Set([asset, "skills/a/missing.md", "skills/a/folder"]),
  );
  assert.deepEqual(new Set(result.files.keys()), new Set([asset, bank]));
});

test("reserved _eval namespace refusal takes precedence over excluded guidance names", () => {
  const tree = treeFromFiles([
    { path: "skills/a/SKILL.md", data: "[bad](../../_eval/.git/config)\n" },
    { path: ".github/evals/skills/a.md", data: "bank" },
  ]);
  assert.throws(
    () => captureDigest(tree, "a"),
    /guidance references reserved harness namespace/,
  );
});

interface Vector {
  name: string;
  files: Record<string, string>;
  dirs: string[];
  digest: string;
}
const vectors: Vector[] = JSON.parse(
  readFileSync(new URL("./vectors/digest.json", import.meta.url), "utf8"),
);
function adaptVectorFiles(
  files: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(files).map(([rel, bytes]) => [
      rel.replace(/^evals\/skills\//, ".github/evals/skills/"),
      bytes,
    ]),
  );
}
function fixture(vector: Vector) {
  const sandbox = createSandbox();
  for (const [path, bytes] of Object.entries(adaptVectorFiles(vector.files)))
    sandbox.write(path, Buffer.from(bytes, "base64"));
  for (const path of vector.dirs)
    mkdirSync(
      join(
        sandbox.root,
        path.replace(/^evals\/skills(?=\/|$)/, ".github/evals/skills"),
      ),
      { recursive: true },
    );
  return sandbox;
}
// Latin-1 maps bytes one-to-one so the test can normalize even binary vectors
// independently of the production byte loop.
function vectorFrames(files: Record<string, string>): Buffer {
  const paths = Object.keys(files).sort((a, b) =>
    Buffer.compare(Buffer.from(a), Buffer.from(b)),
  );
  return Buffer.concat(
    paths.flatMap((path) => {
      const raw = Buffer.from(files[path]!, "base64").toString("latin1");
      const data = Buffer.from(raw.replaceAll("\r\n", "\n"), "latin1");
      return [
        Buffer.from(`${Buffer.byteLength(path)}:${path}${data.length}:`),
        data,
      ];
    }),
  );
}

test("unversioned frames reproduce every historical Go digest, including fixtures", () => {
  for (const vector of vectors)
    assert.equal(
      createHash("sha256").update(vectorFrames(vector.files)).digest("hex"),
      vector.digest,
      vector.name,
    );
});

test("V3 versions the historical frames even when membership is unchanged", () => {
  for (const vector of vectors) {
    // Go hashed checkout fixtures. The next test covers their exclusion.
    if (vector.name === "fixture") continue;
    const sandbox = fixture(vector);
    try {
      const frames = vectorFrames(adaptVectorFiles(vector.files));
      const expected = createHash("sha256")
        .update("eval-digest-v3\n")
        .update(frames)
        .digest("hex");
      const v2 = createHash("sha256")
        .update("eval-digest-v2\n")
        .update(frames)
        .digest("hex");
      const actual = computeRootDigest(sandbox.root, "a");
      assert.equal(actual, expected, vector.name);
      assert.notEqual(actual, vector.digest, vector.name);
      assert.notEqual(actual, v2, vector.name);
    } finally {
      sandbox.dispose();
    }
  }
});
test("the Go fixture vector digests as the same tree without its fixture", () => {
  const vector = vectors.find((v) => v.name === "fixture")!;
  const without = {
    ...vector,
    files: Object.fromEntries(
      Object.entries(vector.files).filter(
        ([path]) => !path.startsWith("evals/fixtures/"),
      ),
    ),
  };
  const full = fixture(vector);
  const bare = fixture(without);
  try {
    const digest = computeRootDigest(full.root, "a");
    assert.equal(digest, computeRootDigest(bare.root, "a"));
    assert.notEqual(digest, vector.digest, "Go hashed the fixture");
  } finally {
    full.dispose();
    bare.dispose();
  }
});
test("negative: crlf files digest like LF files", () => {
  const lf = vectors.find((v) => v.name === "lf")!;
  const crlf = vectors.find((v) => v.name === "crlf")!;
  const sandbox = fixture(crlf);
  const plain = fixture(lf);
  const lone = fixture(vectors.find((v) => v.name === "lone-cr")!);
  try {
    const expected = computeRootDigest(plain.root, "a");
    assert.equal(
      computeRootDigest(sandbox.root, "a"),
      expected,
      "CRLF digest differs from LF",
    );
    assert.notEqual(computeRootDigest(lone.root, "a"), expected);
  } finally {
    sandbox.dispose();
    plain.dispose();
    lone.dispose();
  }
});
test("rejects every symlink component and non-regular digest input", () => {
  const sandbox = fixture(vectors[0]!);
  try {
    sandbox.write("skills/a/references/x.md", "reference");
    const real = dirTree(sandbox.root);
    for (const path of [
      "skills",
      "skills/a",
      "skills/a/SKILL.md",
      "skills/a/references",
      "skills/a/references/x.md",
      ".github",
      ".github/evals",
      ".github/evals/skills",
      ".github/evals/skills/a.md",
    ]) {
      const tree: Tree = {
        ...real,
        lstat: (value) =>
          value === path ? { kind: "symlink", size: 0 } : real.lstat(value),
      };
      assert.throws(() => computeDigest(tree, "a"), {
        message: `${path}: symlinks are not supported`,
      });
    }
    const tree: Tree = {
      ...real,
      lstat: (value) =>
        value === "skills/a/SKILL.md"
          ? { kind: "other", size: 0 }
          : real.lstat(value),
    };
    assert.throws(() => computeDigest(tree, "a"), {
      message: "skills/a/SKILL.md: not a regular file",
    });
  } finally {
    sandbox.dispose();
  }
});
test("fixed inputs reject case aliases before reading the affected bytes", () => {
  const asset = "skills/a/SKILL.md";
  const bank = ".github/evals/skills/a.md";
  const unlinked = "skills/a/references/nested/file.md";
  for (const [path, alias, keepExact] of [
    [bank, ".github/evals/skills/A.md", true],
    [bank, ".github/evals/Skills/a.md", false],
    [asset, "skills/a/skill.md", true],
    [asset, "skills/A/SKILL.md", false],
    [unlinked, "skills/a/references/nested/File.md", true],
    [unlinked, "skills/a/references/Nested/file.md", true],
    [unlinked, "skills/a/References/nested/file.md", false],
  ] as const) {
    const tree = treeFromFiles(
      [asset, bank, unlinked, alias]
        .filter((rel) => keepExact || rel !== path)
        .map((rel) => ({ path: rel, data: "body" })),
    );
    const reads: string[] = [];
    const watched: Tree = {
      ...tree,
      readFile(rel) {
        reads.push(rel);
        return tree.readFile(rel);
      },
    };
    assert.throws(
      () => computeDigest(watched, "a"),
      /ambiguous case alias/,
      alias,
    );
    assert.ok(!reads.includes(path) && !reads.includes(alias), alias);
  }
});

test("required bank errors remain unwrapped and evidence is not input", () => {
  const sandbox = fixture(vectors[0]!);
  try {
    const tree = dirTree(sandbox.root);
    const before = computeDigest(tree, "a");
    sandbox.write(".github/evals/skills.yaml", "evidence");
    assert.equal(computeDigest(tree, "a"), before);
    sandbox.remove(".github/evals/skills/a.md");
    let expected: unknown;
    try {
      tree.lstat(".github/evals/skills/a.md");
    } catch (error) {
      expected = error;
    }
    assert.ok(isNotExist(expected));
    assert.throws(() => computeDigest(tree, "a"), {
      message: (expected as Error).message,
    });
    const sentinel = new Error("bank unavailable");
    const throwing: Tree = {
      ...tree,
      lstat: (path) => {
        if (path === ".github/evals/skills/a.md") throw sentinel;
        return tree.lstat(path);
      },
    };
    assert.throws(
      () => computeDigest(throwing, "a"),
      (error) => error === sentinel,
    );
  } finally {
    sandbox.dispose();
  }
});
test("validates skill names", () => {
  const sandbox = fixture(vectors[0]!);
  try {
    assert.throws(() => computeDigest(dirTree(sandbox.root), "Bad_Name"), {
      message: 'invalid skill name "Bad_Name"',
    });
    assert.throws(() => computeDigest(dirTree(sandbox.root), "a\n"), {
      message: 'invalid skill name "a\\n"',
    });
  } finally {
    sandbox.dispose();
  }
});

// Go TestComputeFSMatchesCompute.
test("native and in-memory trees digest the same explicit input bytes", () => {
  const files = {
    "skills/demo/SKILL.md":
      "---\nname: demo\nmetadata:\n    surfaces: [codex]\n---\nBody\r\n",
    "skills/demo/references/a.md": "Reference A\n",
    "skills/demo/references/sub/b.md": "Reference B\n",
    ".github/evals/skills/demo.md": "# Synthetic bank\n",
  };
  const sandbox = createSandbox();
  try {
    for (const [path, data] of Object.entries(files)) sandbox.write(path, data);
    const memory = treeFromFiles(
      Object.entries(files).map(([path, data]) => ({ path, data })),
    );
    assert.equal(
      computeDigest(memory, "demo"),
      computeRootDigest(sandbox.root, "demo"),
    );
  } finally {
    sandbox.dispose();
  }
});

// Go TestDigestCoversFormerStampLines.
test("former evaluation stamp lines remain digest input at either indent and newline", () => {
  for (const indent of ["  ", "    "]) {
    for (const newline of ["\n", "\r\n"]) {
      const sandbox = createSandbox();
      try {
        sandbox.write(".github/evals/skills/demo.md", "# Synthetic bank\n");
        const skill = `---\nname: demo\nmetadata:\n${indent}surfaces: [codex]\n${indent}last-evaluated: old-date\n${indent}eval-status: not-run\n${indent}eval-digest: old-digest\n---\nBody\n`;
        const write = (text: string) =>
          sandbox.write("skills/demo/SKILL.md", text.replaceAll("\n", newline));
        sandbox.write("skills/demo/SKILL.md", skill);
        const before = computeRootDigest(sandbox.root, "demo");
        write(skill);
        assert.equal(computeRootDigest(sandbox.root, "demo"), before);
        for (const [old, changed] of [
          ["old-date", "new-date"],
          ["not-run", "passed"],
          ["old-digest", "new-digest"],
        ]) {
          write(skill.replace(old!, changed!));
          assert.notEqual(
            computeRootDigest(sandbox.root, "demo"),
            before,
            `${indent.length}/${JSON.stringify(newline)}: ${old}`,
          );
        }
        write(skill.replace(`${indent}eval-status: not-run\n`, ""));
        assert.notEqual(
          computeRootDigest(sandbox.root, "demo"),
          before,
          "removed eval-status line",
        );
      } finally {
        sandbox.dispose();
      }
    }
  }
});

// Go TestDigestCoversEveryFrontmatterLine.
test("frontmatter nested scalar body and later-document bytes all change the digest", () => {
  for (const indent of ["  ", "    "]) {
    for (const newline of ["\n", "\r\n"]) {
      const sandbox = createSandbox();
      try {
        const skill = `---\nname: demo\nmetadata:\n${indent}surfaces: [codex]\n${indent}eval-status: not-run\n${indent}nested:\n${indent}${indent}eval-status: nested-status\n${indent}notes: |\n${indent}${indent}eval-digest: scalar-digest\n---\neval-status: body-status\n---\nmetadata:\n${indent}last-evaluated: later-date\n`;
        const files = {
          "skills/demo/SKILL.md": skill,
          "skills/demo/references/a.md": "Reference A\n",
          "skills/demo/references/z.md": "Reference Z\n",
          ".github/evals/skills/demo.md": "# Synthetic bank\n",
        };
        const write = (path: string, text: string) =>
          sandbox.write(path, text.replaceAll("\n", newline));
        for (const [path, data] of Object.entries(files)) write(path, data);
        const before = computeRootDigest(sandbox.root, "demo");
        for (const token of [
          "codex",
          "not-run",
          "nested-status",
          "scalar-digest",
          "body-status",
          "later-date",
        ]) {
          write(
            "skills/demo/SKILL.md",
            skill.replace(token, token + "-changed"),
          );
          assert.notEqual(
            computeRootDigest(sandbox.root, "demo"),
            before,
            `${indent.length}/${JSON.stringify(newline)}: ${token}`,
          );
          write("skills/demo/SKILL.md", skill);
        }
        for (const [path, data] of Object.entries(files)) {
          if (path === "skills/demo/SKILL.md") continue;
          write(path, data + "Changed\n");
          assert.notEqual(
            computeRootDigest(sandbox.root, "demo"),
            before,
            path,
          );
          write(path, data);
        }
        for (const [path, data] of Object.entries(files))
          sandbox.write(path, data);
        assert.equal(
          computeRootDigest(sandbox.root, "demo"),
          before,
          "LF/CRLF normalization",
        );
      } finally {
        sandbox.dispose();
      }
    }
  }
});

// Go TestEvalDigestUnrelatedMapping.
test("stamp-like keys in unrelated mappings remain digest input", () => {
  for (const prefix of ["other:\n", "metadata:\n  nested:\n"]) {
    const sandbox = createSandbox();
    try {
      sandbox.write(".github/evals/skills/demo.md", "# Synthetic bank\n");
      const skill = `---\nname: demo\n${prefix}    eval-status: unrelated\n---\nBody\n`;
      sandbox.write("skills/demo/SKILL.md", skill);
      const before = computeRootDigest(sandbox.root, "demo");
      sandbox.write(
        "skills/demo/SKILL.md",
        skill.replace("eval-status: unrelated", "eval-status: changed"),
      );
      assert.notEqual(computeRootDigest(sandbox.root, "demo"), before, prefix);
    } finally {
      sandbox.dispose();
    }
  }
});

test("guidance frames count each reachable owned path once despite cycles and overlap", () => {
  const inputs = {
    "skills/a/SKILL.md": [
      "[guide](references/guide.md) [again](references/guide.md#top)",
      "[short](docs/shared.md) [foreign](../other/SKILL.md) `scripts/run.sh`",
      "~~~",
      "[fenced](docs/ignored.md)",
      "~~~",
    ].join("\r\n"),
    "skills/a/references/guide.md":
      "[cycle](../SKILL.md) [long](../docs/shared.md)",
    "skills/a/references/unlinked.md": "[other](../docs/ignored.md)",
    ".github/evals/skills/a.md": "[other](../../skills/a/docs/ignored.md)",
    "skills/a/docs/shared.md": "[leaf](é.bin) [again](é.bin)",
    "skills/a/docs/é.bin": Buffer.from([0xff, 13, 10, 0]),
  };
  const entries = Object.entries(inputs);
  const tree = treeFromFiles([
    ...entries.map(([path, data]) => ({ path, data })),
    { path: "skills/a/docs/ignored.md", data: "decoy" },
    { path: "skills/a/scripts/run.sh", data: "inline only" },
    { path: "skills/other/SKILL.md", data: "other skill" },
  ]);
  const reads: string[] = [];
  const result = captureDigest(
    {
      ...tree,
      readFile(path) {
        reads.push(path);
        return tree.readFile(path);
      },
    },
    "a",
  );
  const encoded = Object.fromEntries(
    entries.map(([path, data]) => [path, Buffer.from(data).toString("base64")]),
  );
  const expected = createHash("sha256")
    .update("eval-digest-v3\n")
    .update(vectorFrames(encoded))
    .digest("hex");
  assert.equal(result.digest, expected);
  assert.deepEqual(reads.sort(), Object.keys(inputs).sort());
  assert.deepEqual(
    result.files.get("skills/a/docs/é.bin"),
    inputs["skills/a/docs/é.bin"],
  );
  assert.ok(!result.guidance.has("skills/a/references/unlinked.md"));
  assert.ok(!result.files.has("skills/other/SKILL.md"));
  assert.ok(!result.guidance.has("skills/other/SKILL.md"));
});

test("owned guidance additions, renames and removals change the digest with the source unchanged", (t) => {
  const s = createSandbox();
  t.after(() => s.dispose());
  s.write("skills/a/SKILL.md", "[guide](docs/guide.md)");
  s.write(".github/evals/skills/a.md", "bank");
  s.write("skills/a/docs/guide.md", "[a](a.txt) [b](b.txt)");
  const digest = () => computeRootDigest(s.root, "a");
  const missing = digest();
  s.write("skills/a/docs/a.txt", "same");
  const first = digest();
  assert.notEqual(first, missing);
  s.remove("skills/a/docs/a.txt");
  s.write("skills/a/docs/b.txt", "same");
  assert.notEqual(digest(), first);
  assert.notEqual(digest(), missing);
  s.remove("skills/a/docs/b.txt");
  assert.equal(digest(), missing);
});

test("guidance expands the runner only for its owner, and never seeds from the rubric", () => {
  const tree = treeFromFiles([
    { path: "skills/forge/SKILL.md", data: "forge" },
    { path: ".github/evals/skills/forge.md", data: "bank" },
    { path: "skills/a/SKILL.md", data: "a" },
    { path: ".github/evals/skills/a.md", data: "bank" },
    {
      path: SKILL_RUNNER_FILE,
      data: "[runner](../../scripts/runner.md) [ext](../../../../ext.md)",
    },
    { path: RUBRIC_FILE, data: "[rubric](../../scripts/rubric.md)" },
    { path: "skills/forge/scripts/runner.md", data: "runner" },
    { path: "skills/forge/scripts/rubric.md", data: "rubric" },
    { path: "ext.md", data: "external" },
  ]);
  const owner = captureDigest(tree, "forge");
  assert.ok(owner.files.has("skills/forge/scripts/runner.md"));
  assert.ok(!owner.files.has("ext.md"));
  assert.ok(owner.files.has(RUBRIC_FILE));
  assert.ok(!owner.files.has("skills/forge/scripts/rubric.md"));
  assert.ok(
    !captureDigest(tree, "a").files.has("skills/forge/scripts/runner.md"),
  );
});

test("guidance rejects unsafe and reserved references, aliases, links and failed reads", () => {
  const bank = { path: ".github/evals/skills/a.md", data: "bank" };
  const asset = { path: "skills/a/SKILL.md", data: "[run](scripts/run.sh)" };
  const script = { path: "skills/a/scripts/run.sh", data: "run" };
  for (const [data, error] of [
    ["[bad](/absolute)", /unsafe guidance reference/],
    ["`references\\file.md`", /unsafe guidance reference/],
    ["[bad](../../_eval/context.json)", /reserved harness namespace/],
    ["[bad](../../../escape)", /unsafe portable path/],
  ] as const)
    assert.throws(
      () => computeDigest(treeFromFiles([bank, { ...asset, data }]), "a"),
      error,
    );
  for (const path of ["skills/a/scripts", script.path])
    assert.throws(
      () =>
        computeDigest(
          treeFromFiles([
            bank,
            asset,
            { path, data: "sibling", mode: "120000" },
          ]),
          "a",
        ),
      /symlinks are not supported/,
    );
  const aliases = treeFromFiles([
    bank,
    asset,
    script,
    { ...script, path: "skills/a/scripts/RUN.sh" },
  ]);
  assert.throws(() => computeDigest(aliases, "a"), /ambiguous case alias/);
  const tree = treeFromFiles([bank, asset, script]);
  const irregular: Tree = {
    ...tree,
    lstat(path) {
      return path === script.path
        ? { kind: "other", size: 0 }
        : tree.lstat(path);
    },
  };
  assert.throws(() => computeDigest(irregular, "a"), /not a regular file/);
  const unavailable: Tree = {
    ...tree,
    readFile(path) {
      if (path === script.path) throw new Error("script unavailable");
      return tree.readFile(path);
    },
  };
  assert.throws(() => computeDigest(unavailable, "a"), /script unavailable/);
});

test("membership names two required files and one walked directory", () => {
  assert.deepEqual(digestMembership("alpha"), {
    files: ["skills/alpha/SKILL.md", ".github/evals/skills/alpha.md"],
    directories: ["skills/alpha/references"],
  });
});

test("each revision discovers its own owned template without opening unrelated or foreign blobs", () => {
  const s = createSandbox();
  try {
    s.initGit();
    s.write(".github/evals/skills/a.md", "bank\n");
    s.write("unrelated.txt", "unrelated");
    s.write("skills/b/SKILL.md", "foreign");
    s.write("skills/a/templates/one.txt", "first");
    s.write("skills/a/templates/two.txt", "second");
    s.write("skills/a/SKILL.md", "[one](templates/one.txt) [b](../b/SKILL.md)");
    s.commitAll("one", "2026-01-01T00:00:00Z");
    const first = computeRootDigest(s.root, "a");
    s.write("skills/a/SKILL.md", "[two](templates/two.txt) [b](../b/SKILL.md)");
    s.commitAll("two", "2026-01-02T00:00:00Z");
    const second = computeRootDigest(s.root, "a");
    s.write("skills/a/templates/two.txt", "dirty");
    for (const ignoredPath of ["unrelated.txt", "skills/b/SKILL.md"]) {
      const oid = execFileSync(
        "git",
        ["-C", s.root, "rev-parse", `HEAD:${ignoredPath}`],
        { encoding: "utf8" },
      ).trim();
      s.remove(".git/objects/" + oid.slice(0, 2) + "/" + oid.slice(2));
    }
    for (const [ref, selected, ignored, expected] of [
      [
        "HEAD~1",
        "skills/a/templates/one.txt",
        "skills/a/templates/two.txt",
        first,
      ],
      [
        "HEAD",
        "skills/a/templates/two.txt",
        "skills/a/templates/one.txt",
        second,
      ],
    ] as const) {
      const tree = revisionTree(s.root, resolve(s.root, ref));
      const result = captureDigest(tree, "a");
      assert.equal(result.digest, expected);
      assert.ok(result.files.has(selected));
      assert.ok(!result.files.has(ignored));
      assert.ok(!result.files.has("skills/b/SKILL.md"));
    }
  } finally {
    s.dispose();
  }
});

// The engine ships its own artifact fixtures, so a checkout's evals/fixtures/
// is never digest input.
test("fixtures in the evaluated checkout are not digest input", () => {
  const base = [
    { path: "skills/demo/SKILL.md", data: "Skill\n" },
    { path: ".github/evals/skills/demo.md", data: "Bank\n" },
  ];
  const without = computeDigest(treeFromFiles(base), "demo");
  const withFixture = computeDigest(
    treeFromFiles([
      ...base,
      { path: "evals/fixtures/demo/in/source.txt", data: "Fixture\n" },
    ]),
    "demo",
  );
  assert.equal(withFixture, without);
  const linked = treeFromFiles([
    ...base,
    { path: "evals/fixtures", data: "elsewhere", mode: "120000" },
  ]);
  assert.equal(computeDigest(linked, "demo"), without);
});

test("linked owned submodule directories agree across disk, load, and revisionTree", () => {
  const s = createSandbox();
  try {
    s.initGit();
    s.write(
      "skills/alpha/SKILL.md",
      "[sub](vendor/sub) [missing](vendor/sub/absent.md)\n",
    );
    s.write(".github/evals/skills/alpha.md", "bank\n");
    s.commitAll("base", "2026-01-01T00:00:00Z");
    const base = resolve(s.root, "HEAD");
    const git = (args: string[], input?: string) =>
      execFileSync("git", ["-C", s.root, ...args], { input, encoding: "utf8" });
    git([
      "update-index",
      "--add",
      "--cacheinfo",
      `160000,${base},skills/alpha/vendor/sub`,
    ]);
    const treeId = git(["write-tree"]).trim();
    const commit = git(
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.com",
        "commit-tree",
        treeId,
        "-p",
        base,
      ],
      "add submodule\n",
    ).trim();
    // Simulate an initialized submodule directory on disk; linking the directory
    // or a missing file inside it must agree across dirTree, revisionTree, and load.
    s.write(
      "skills/alpha/vendor/sub/.git",
      "gitdir: ../../../../.git/modules/skills/alpha/vendor/sub\n",
    );
    s.write("skills/alpha/vendor/sub/other.md", "unlinked submodule file\n");
    const fromDisk = computeDigest(dirTree(s.root), "alpha");
    const fromRevision = computeDigest(revisionTree(s.root, commit), "alpha");
    const fromLoad = computeDigest(load(s.root, commit), "alpha");
    assert.equal(fromRevision, fromDisk);
    assert.equal(fromLoad, fromDisk);
  } finally {
    s.dispose();
  }
});

test("a bank that declares its subject input digests that file too", () => {
  const files = {
    "skills/a/SKILL.md": "---\nname: a\n---\n",
    ".github/evals/skills/a.md": "## happy\n",
  };
  const path = ".github/evals/skills/subjects/a.md";
  const digest = (extra: Record<string, string>) =>
    computeDigest(
      treeFromFiles(
        Object.entries({ ...files, ...extra }).map(([name, text]) => ({
          path: name,
          data: Buffer.from(text),
        })),
      ),
      "a",
    );
  const without = digest({});
  const declared = digest({ [path]: "%% scenario happy\n" });
  assert.notEqual(declared, without);
  assert.notEqual(digest({ [path]: "%% scenario edge\n" }), declared);
  assert.equal(
    digest({ ".github/evals/skills/subjects/other.md": "x" }),
    without,
  );
});

test("a skill's declared subject input is protected before the file exists", (t) => {
  const sandbox = createSandbox();
  t.after(() => sandbox.dispose());
  sandbox.write("skills/a/SKILL.md", "# a\n");
  assert.ok(
    digestProtectedPaths(sandbox.root, "a").repo.includes(
      ".github/evals/skills/subjects/a.md",
    ),
  );
});

test("negative: cross-skill and external links do not affect the digest while remaining protected from progress writes", (t) => {
  const sandbox = createSandbox();
  t.after(() => sandbox.dispose());
  sandbox.write(
    "skills/a/SKILL.md",
    [
      "[own](scripts/run.sh)",
      "[other](../b/SKILL.md)",
      "[contract](../routing/references/contracts/gates.md)",
      "[ext](../../templates/shared.txt)",
    ].join("\n"),
  );
  sandbox.write("skills/a/scripts/run.sh", "echo v1\n");
  sandbox.write(".github/evals/skills/a.md", "bank\n");
  sandbox.write("skills/b/SKILL.md", "[leaf](references/leaf.md)\n");
  sandbox.write("skills/b/references/leaf.md", "leaf v1\n");
  sandbox.write("skills/routing/references/contracts/gates.md", "gate v1\n");
  sandbox.write("templates/shared.txt", "shared v1\n");

  const before = computeRootDigest(sandbox.root, "a");
  const protectedRepo = digestProtectedPaths(sandbox.root, "a").repo;
  assert.ok(protectedRepo.includes("skills/a/scripts/run.sh"));
  assert.ok(protectedRepo.includes("skills/b/SKILL.md"));
  assert.ok(protectedRepo.includes("skills/b/references/leaf.md"));
  assert.ok(
    protectedRepo.includes("skills/routing/references/contracts/gates.md"),
  );
  assert.ok(protectedRepo.includes("templates/shared.txt"));

  // Editing or removing linked files owned by another skill or outside skills/a/
  // must leave skills/a's digest completely unchanged.
  sandbox.write("skills/b/SKILL.md", "edited skill b\n");
  sandbox.write("skills/b/references/leaf.md", "edited leaf\n");
  sandbox.write(
    "skills/routing/references/contracts/gates.md",
    "edited gate\n",
  );
  sandbox.write("templates/shared.txt", "edited shared\n");
  assert.equal(computeRootDigest(sandbox.root, "a"), before);

  sandbox.remove("skills/b/SKILL.md");
  sandbox.remove("templates/shared.txt");
  assert.equal(computeRootDigest(sandbox.root, "a"), before);

  // Even unreadable or symlinked non-owned links must never be stat'd or read.
  const real = dirTree(sandbox.root);
  const trapped: Tree = {
    ...real,
    lstat(rel) {
      if (
        rel.startsWith("skills/b") ||
        rel.startsWith("skills/routing") ||
        rel.startsWith("templates")
      )
        throw new Error(`foreign path should not be stat'd: ${rel}`);
      return real.lstat(rel);
    },
    readFile(rel) {
      if (
        rel.startsWith("skills/b") ||
        rel.startsWith("skills/routing") ||
        rel.startsWith("templates")
      )
        throw new Error(`foreign path should not be read: ${rel}`);
      return real.readFile(rel);
    },
  };
  assert.equal(computeDigest(trapped, "a"), before);

  // Editing an owned file outside references/ still invalidates the digest.
  sandbox.write("skills/a/scripts/run.sh", "echo v2\n");
  assert.notEqual(computeRootDigest(sandbox.root, "a"), before);
});

test("createRootDigestCache matches computeRootDigest across LF, CRLF, lone-CR, and subject inputs", (t) => {
  const s = createSandbox();
  t.after(() => s.dispose());
  s.write("skills/lf/SKILL.md", "No carriage returns here\n");
  s.write(".github/evals/skills/lf.md", "## happy\n");
  s.write("skills/crlf/SKILL.md", "Line 1\r\n\r\nLine 2\r\r\nEnd\r");
  s.write("skills/crlf/references/ref.md", "Ref\r\n");
  s.write(".github/evals/skills/crlf.md", "## happy\r\n");
  s.write(".github/evals/skills/subjects/crlf.md", "%% scenario happy\n");

  const cache = createRootDigestCache(s.root);
  for (const name of ["lf", "crlf"]) {
    assert.equal(
      cache.computeDigest(name),
      computeRootDigest(s.root, name),
      name,
    );
  }
  assert.equal(
    cache.cachedFile(".github/evals/skills/lf.md")?.toString("utf8"),
    "## happy\n",
  );
  assert.equal(cache.cachedFile("skills/nonexistent/SKILL.md"), undefined);
});

test("negative: standalone computeDigest catches duplicate dir entries, late leaf swaps, and late parent swaps", () => {
  const base = treeFromFiles([
    { path: "skills/a/SKILL.md", data: "[guide](docs/guide.md)\n" },
    { path: "skills/a/docs/guide.md", data: "guide\n" },
    { path: ".github/evals/skills/a.md", data: "bank\n" },
  ]);
  const duplicateDir: Tree = {
    ...base,
    readDir(rel) {
      const entries = base.readDir(rel);
      if (rel === "skills/a")
        return [...entries, { name: "SKILL.md", kind: "file" }];
      return entries;
    },
  };
  assert.throws(() => computeDigest(duplicateDir, "a"), /ambiguous case alias/);

  let skillChecks = 0;
  const lateLink: Tree = {
    ...base,
    lstat(rel) {
      if (rel === "skills/a/SKILL.md" && ++skillChecks >= 2)
        return { kind: "symlink", size: 0 };
      return base.lstat(rel);
    },
  };
  assert.throws(
    () => computeDigest(lateLink, "a"),
    /skills\/a\/SKILL\.md: symlinks are not supported/,
  );

  let fixedRead = false;
  let guideRead = false;
  const lateParentAfterFixed: Tree = {
    ...base,
    lstat(rel) {
      if (rel === "skills/a" && fixedRead) return { kind: "symlink", size: 0 };
      return base.lstat(rel);
    },
    readFile(rel) {
      if (rel === "skills/a/SKILL.md") fixedRead = true;
      if (rel === "skills/a/docs/guide.md") guideRead = true;
      return base.readFile(rel);
    },
  };
  assert.throws(
    () => computeDigest(lateParentAfterFixed, "a"),
    /skills\/a: symlinks are not supported/,
  );
  assert.equal(guideRead, false);

  let parentChecks = 0;
  let guideReadLate = false;
  const lateParentBeforeGuide: Tree = {
    ...base,
    lstat(rel) {
      // Checks 1 & 2 are fixed-file and guidance-root lookups of SKILL.md;
      // check 3 is the guidance lookup of skills/a/docs/guide.md.
      if (rel === "skills/a" && ++parentChecks >= 3)
        return { kind: "symlink", size: 0 };
      return base.lstat(rel);
    },
    readFile(rel) {
      if (rel === "skills/a/docs/guide.md") guideReadLate = true;
      return base.readFile(rel);
    },
  };
  assert.throws(
    () => computeDigest(lateParentBeforeGuide, "a"),
    /skills\/a: symlinks are not supported/,
  );
  assert.equal(guideReadLate, false);
});

test("digestLookup, createRootDigestCache, and digestProtectedPaths enforce non-dir errors, caching, and snapshot routing", (t) => {
  // Traversing through a regular file fails with "<prefix>: not a directory".
  const fileTree = treeFromFiles([
    { path: "skills/a/SKILL.md", data: "skill" },
    { path: ".github/evals/skills/a.md", data: "bank" },
  ]);
  assert.throws(
    () => digestLookup(fileTree)("skills/a/SKILL.md/child"),
    /skills\/a\/SKILL\.md: not a directory/,
  );

  // Root-level case alias ("Skills" instead of "skills") detected via parent=".".
  const misCasedRoot = treeFromFiles([
    { path: "Skills/a/SKILL.md", data: "skill" },
    { path: ".github/evals/skills/a.md", data: "bank" },
  ]);
  assert.throws(
    () => computeDigest(misCasedRoot, "a"),
    /ambiguous case alias skills\/a\/references/,
  );

  // Fixed file turning into a directory before guidance lookup fails with "<rel>: not a regular file".
  let skillStatCount = 0;
  const swappedToDir: Tree = {
    ...fileTree,
    lstat(rel) {
      if (rel === "skills/a/SKILL.md" && ++skillStatCount >= 2)
        return { kind: "dir", size: 0 };
      return fileTree.lstat(rel);
    },
  };
  assert.throws(
    () => computeDigest(swappedToDir, "a"),
    /skills\/a\/SKILL\.md: not a regular file/,
  );

  // createRootDigestCache caches verified prefixes, lstats, readDirs, file bytes, and ENOENT errors across calls.
  const s = createSandbox();
  t.after(() => s.dispose());
  s.write("skills/alpha/SKILL.md", "alpha\n");
  s.write("skills/alpha/references/r.md", "ref\n");
  s.write(".github/evals/skills/alpha.md", "bank-a\n");
  s.write("skills/beta/SKILL.md", "beta\n");
  s.write(".github/evals/skills/beta.md", "bank-b\n");

  const cache = createRootDigestCache(s.root);
  const alphaDigest = cache.computeDigest("alpha");
  assert.throws(() => cache.computeDigest("missing"));
  // Mutate disk after caching: cached lookups/files/errors must remain stable.
  s.write("skills/alpha/SKILL.md", "mutated\n");
  s.write("skills/missing/SKILL.md", "created-late\n");
  s.write(".github/evals/skills/missing.md", "created-late\n");
  assert.equal(cache.computeDigest("alpha"), alphaDigest);
  assert.throws(() => cache.computeDigest("missing"));
  // Second skill sharing cached `skills` and `.github/evals/skills` prefixes succeeds too.
  assert.equal(cache.computeDigest("beta"), computeRootDigest(s.root, "beta"));

  // digestProtectedPaths: invalid skill name (with and without snapshotRoot) and non-file asset.
  assert.deepEqual(digestProtectedPaths(s.root, "Bad_Name"), {
    repo: ["skills/Bad_Name/references"],
    snapshot: [],
  });
  assert.deepEqual(digestProtectedPaths(s.root, "Bad_Name", s.root), {
    repo: [],
    snapshot: ["skills/Bad_Name/references"],
  });

  const dirAsset = createSandbox();
  t.after(() => dirAsset.dispose());
  mkdirSync(join(dirAsset.root, "skills/a/SKILL.md"), { recursive: true });
  assert.deepEqual(digestProtectedPaths(dirAsset.root, "a"), {
    repo: ["skills/a/references"],
    snapshot: [],
  });

  // digestProtectedPaths with snapshotRoot routes owned non-reference guidance to snapshot and non-owned to repo.
  const repoSb = createSandbox();
  const snapSb = createSandbox();
  t.after(() => {
    repoSb.dispose();
    snapSb.dispose();
  });
  repoSb.write(".github/evals/skills/a.md", "bank\n");
  repoSb.write("skills/b/SKILL.md", "other skill\n");
  snapSb.write(
    "skills/a/SKILL.md",
    [
      "[ref](references/nested.md)",
      "[owned](scripts/owned.sh)",
      "[dir](docs/folder)",
      "[other](../b/SKILL.md)",
    ].join("\n"),
  );
  snapSb.write("skills/a/references/nested.md", "ref\n");
  snapSb.write("skills/a/scripts/owned.sh", "sh\n");
  mkdirSync(join(snapSb.root, "skills/a/docs/folder"), { recursive: true });

  const overlay = digestProtectedPaths(repoSb.root, "a", snapSb.root);
  assert.ok(overlay.snapshot.includes("skills/a/references"));
  assert.ok(overlay.snapshot.includes("skills/a/scripts/owned.sh"));
  assert.ok(overlay.snapshot.includes("skills/a/docs/folder"));
  assert.ok(!overlay.snapshot.includes("skills/a/references/nested.md"));
  assert.ok(!overlay.snapshot.includes("skills/b/SKILL.md"));
  assert.ok(overlay.repo.includes(".github/evals/skills/a.md"));
  assert.ok(overlay.repo.includes(".github/evals/skills/subjects/a.md"));
  assert.ok(overlay.repo.includes("skills/b/SKILL.md"));
  assert.ok(!overlay.repo.includes("skills/a/scripts/owned.sh"));
});
