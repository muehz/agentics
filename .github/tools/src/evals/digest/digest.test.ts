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
  digestMembership,
  digestProtectedPaths,
} from "./digest.ts";

test("only eligible destinations enter guidance observations, even when absent or directories", () => {
  const excluded = [
    ".github/evals/skills.yaml",
    "evals/SKILLS.YAML",
    "evals/fixtures/a/file.md",
    "evals/Fixtures/a/file.md",
    "fixtures/a/file.md",
    "Fixtures/a/file.md",
    "shared/.GiT/config",
    "skills/a/references/.git/data",
  ];
  const asset = "skills/a/SKILL.md";
  const bank = ".github/evals/skills/a.md";
  const tree = treeFromFiles([
    {
      path: asset,
      data: [...excluded, "missing.md", "folder"]
        .map((rel) => `[x](../../${rel})`)
        .join("\n"),
    },
    { path: bank, data: "bank" },
    { path: "folder/child", data: "ignored" },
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
          !/(?:^|\/)\.git(?:\/|$)|fixtures|skills\.yaml/i.test(path),
          path,
        );
        return tree.lstat(path);
      },
    },
    "a",
  );
  assert.deepEqual(result.guidance, new Set([asset, "missing.md", "folder"]));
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

test("V2 versions the historical frames even when membership is unchanged", () => {
  for (const vector of vectors) {
    // Go hashed checkout fixtures. The next test covers their exclusion.
    if (vector.name === "fixture") continue;
    const sandbox = fixture(vector);
    try {
      const expected = createHash("sha256")
        .update("eval-digest-v2\n")
        .update(vectorFrames(adaptVectorFiles(vector.files)))
        .digest("hex");
      const actual = computeRootDigest(sandbox.root, "a");
      assert.equal(actual, expected, vector.name);
      assert.notEqual(actual, vector.digest, vector.name);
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

test("guidance frames count each reachable path once despite cycles and overlap", () => {
  const inputs = {
    "skills/a/SKILL.md": [
      "[guide](references/guide.md) [again](references/guide.md#top)",
      "[short](../../shared.md) `scripts/run.sh`",
      "~~~",
      "[fenced](../../ignored.md)",
      "~~~",
    ].join("\r\n"),
    "skills/a/references/guide.md":
      "[cycle](../SKILL.md) [long](../../../shared.md)",
    "skills/a/references/unlinked.md": "[other](../../../ignored.md)",
    ".github/evals/skills/a.md": "[other](../../ignored.md)",
    "shared.md": "[leaf](é.bin) [again](é.bin)",
    "é.bin": Buffer.from([0xff, 13, 10, 0]),
  };
  const entries = Object.entries(inputs);
  const tree = treeFromFiles([
    ...entries.map(([path, data]) => ({ path, data })),
    { path: "ignored.md", data: "decoy" },
    { path: "skills/a/scripts/run.sh", data: "inline only" },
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
    .update("eval-digest-v2\n")
    .update(vectorFrames(encoded))
    .digest("hex");
  assert.equal(result.digest, expected);
  assert.deepEqual(reads.sort(), Object.keys(inputs).sort());
  assert.deepEqual(result.files.get("é.bin"), inputs["é.bin"]);
  assert.ok(!result.guidance.has("skills/a/references/unlinked.md"));
});

test("guidance additions, renames and removals change the digest with the source unchanged", (t) => {
  const s = createSandbox();
  t.after(() => s.dispose());
  s.write("skills/a/SKILL.md", "[guide](../../guide.md)");
  s.write(".github/evals/skills/a.md", "bank");
  s.write("guide.md", "[a](a.txt) [b](b.txt)");
  const digest = () => computeRootDigest(s.root, "a");
  const missing = digest();
  s.write("a.txt", "same");
  const first = digest();
  assert.notEqual(first, missing);
  s.remove("a.txt");
  s.write("b.txt", "same");
  assert.notEqual(digest(), first);
  assert.notEqual(digest(), missing);
  s.remove("b.txt");
  assert.equal(digest(), missing);
});

test("guidance expands the runner only for its owner, and never seeds from the rubric", () => {
  const tree = treeFromFiles([
    { path: "skills/forge/SKILL.md", data: "forge" },
    { path: ".github/evals/skills/forge.md", data: "bank" },
    { path: "skills/a/SKILL.md", data: "a" },
    { path: ".github/evals/skills/a.md", data: "bank" },
    { path: SKILL_RUNNER_FILE, data: "[runner](../../../../runner.md)" },
    { path: RUBRIC_FILE, data: "[rubric](../../../../rubric.md)" },
    { path: "runner.md", data: "runner" },
    { path: "rubric.md", data: "rubric" },
  ]);
  const owner = captureDigest(tree, "forge");
  assert.ok(owner.files.has("runner.md"));
  assert.ok(owner.files.has(RUBRIC_FILE));
  assert.ok(!owner.files.has("rubric.md"));
  assert.ok(!captureDigest(tree, "a").files.has("runner.md"));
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

test("each revision discovers its own root template without opening unrelated blobs", () => {
  const s = createSandbox();
  try {
    s.initGit();
    s.write(".github/evals/skills/a.md", "bank\n");
    s.write("unrelated.txt", "unrelated");
    s.write("one.txt", "first");
    s.write("two.txt", "second");
    s.write("skills/a/SKILL.md", "[one](../../one.txt)");
    s.commitAll("one", "2026-01-01T00:00:00Z");
    const first = computeRootDigest(s.root, "a");
    s.write("skills/a/SKILL.md", "[two](../../two.txt)");
    s.commitAll("two", "2026-01-02T00:00:00Z");
    const second = computeRootDigest(s.root, "a");
    s.write("two.txt", "dirty");
    const oid = execFileSync(
      "git",
      ["-C", s.root, "rev-parse", "HEAD:unrelated.txt"],
      { encoding: "utf8" },
    ).trim();
    s.remove(".git/objects/" + oid.slice(0, 2) + "/" + oid.slice(2));
    for (const [ref, selected, ignored, expected] of [
      ["HEAD~1", "one.txt", "two.txt", first],
      ["HEAD", "two.txt", "one.txt", second],
    ] as const) {
      const tree = revisionTree(s.root, resolve(s.root, ref));
      const result = captureDigest(tree, "a");
      assert.equal(result.digest, expected);
      assert.ok(result.files.has(selected));
      assert.ok(!result.files.has(ignored));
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

test("linked submodule directories agree across disk, load, and revisionTree", () => {
  const s = createSandbox();
  try {
    s.initGit();
    s.write(
      "skills/alpha/SKILL.md",
      "[sub](../../vendor/sub) [missing](../../vendor/sub/absent.md)\n",
    );
    s.write(".github/evals/skills/alpha.md", "bank\n");
    s.commitAll("base", "2026-01-01T00:00:00Z");
    const base = resolve(s.root, "HEAD");
    const git = (args: string[], input?: string) =>
      execFileSync("git", ["-C", s.root, ...args], { input, encoding: "utf8" });
    git(["update-index", "--add", "--cacheinfo", `160000,${base},vendor/sub`]);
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
    s.write("vendor/sub/.git", "gitdir: ../../.git/modules/vendor/sub\n");
    s.write("vendor/sub/other.md", "unlinked submodule file\n");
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
