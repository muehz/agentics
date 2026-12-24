import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { captureDigest, computeDigest } from "../digest/digest.ts";
import { dirTree } from "../repo/tree.ts";
import type { Root, RootedFile } from "../storage/root.ts";
import { artifactPrompt } from "./artifact-prompt.ts";
import { cachedReadRoot } from "./batch-write.ts";
import {
  buildConfiguration,
  buildConfigurationBatch,
} from "./configuration.ts";
import { buildLegacy, buildLegacyBatch } from "./legacy.ts";

const scenarios = ["happy", "edge", "routing_boundary", "adversarial"] as const;

async function tempDir(t: TestContext, prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(
    path.join(await fs.realpath(os.tmpdir()), prefix),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function writeTree(
  root: string,
  files: Record<string, string>,
): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, ...rel.split("/"));
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content);
  }
}

async function createMiniRepo(t: TestContext): Promise<string> {
  const repo = await tempDir(t, "packet-batch-repo-");
  await writeTree(repo, {
    ".claude-plugin/plugin.json":
      '{"name":"agentics","skills":["./skills/docs","./skills/git"]}\n',
    "skills/docs/SKILL.md": [
      "# Docs",
      "",
      "See [guide](references/guide.md) and [shared](../git/references/common.md).",
      "",
    ].join("\n"),
    "skills/docs/references/guide.md":
      "Depth 1 reference -> [deep](deep.md).\n",
    "skills/docs/references/deep.md": "Depth 2 reference.\n",
    "skills/git/SKILL.md": "# Git\n",
    "skills/git/references/common.md": "Shared cross-skill reference v1.\n",
    "skills/forge/references/evals/skill-eval-criteria.md": "# Rubric\n",
    "skills/forge/references/evals/skill-eval-runner-prompt.md": "# Runner\n",
    ".github/evals/skills/docs.md": [
      "# Docs bank",
      "",
      "## happy",
      "```text",
      "Happy request.",
      "```",
      "Expected: happy.",
      "",
      "## edge",
      "```text",
      "Edge request.",
      "```",
      "Expected: edge.",
      "",
      "## routing_boundary",
      "```text",
      "Routing request.",
      "```",
      "Expected: routing.",
      "",
      "## adversarial",
      "```text",
      "Adversarial request.",
      "```",
      "Expected: adversarial.",
      "",
    ].join("\n"),
  });
  return repo;
}

async function readTree(root: string): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>();
  const walk = async (dir: string, prefix: string): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, rel);
      else out.set(rel, await fs.readFile(full));
    }
  };
  await walk(root, "");
  return out;
}

test("buildConfigurationBatch matches buildConfiguration byte-for-byte and hardlinks identical packet files", async (t) => {
  const repo = await createMiniRepo(t);
  const serialOut = await tempDir(t, "packet-serial-");
  const batchOut = await tempDir(t, "packet-batch-");

  const serialWith = new Map<
    string,
    Awaited<ReturnType<typeof buildConfiguration>>
  >();
  const serialWithout = new Map<
    string,
    Awaited<ReturnType<typeof buildConfiguration>>
  >();
  for (const scenario of scenarios) {
    const first = await buildConfiguration({
      repoRoot: repo,
      snapshotRoot: "",
      skill: "docs",
      scenario,
      configuration: "with_skill",
      outputDir: path.join(serialOut, "packets", scenario),
      depth: 2,
      artifactPrompt,
    });
    const second = await buildConfiguration({
      repoRoot: repo,
      snapshotRoot: "",
      skill: "docs",
      scenario,
      configuration: "without_skill",
      outputDir: path.join(
        serialOut,
        "controls",
        "without_skill",
        "packets",
        scenario,
      ),
      depth: 2,
      sharedInputs: first.sharedInputs,
      artifactPrompt,
    });
    serialWith.set(scenario, first);
    serialWithout.set(scenario, second);
  }

  let linkCalls = 0;
  const batch = await buildConfigurationBatch(
    {
      repoRoot: repo,
      skill: "docs",
      scenarios,
      configurations: [
        {
          configuration: "with_skill",
          snapshotRoot: "",
          outputDirFor: (s) => path.join(batchOut, "packets", s),
        },
        {
          configuration: "without_skill",
          snapshotRoot: "",
          outputDirFor: (s) =>
            path.join(batchOut, "controls", "without_skill", "packets", s),
        },
      ],
      depth: 2,
      artifactPrompt,
    },
    {
      linkFile: async (src, dst) => {
        linkCalls++;
        // Never hardlink directly into the repository checkout.
        assert.ok(
          !src.startsWith(repo),
          `must not hardlink checkout file ${src}`,
        );
        await fs.link(src, dst);
      },
    },
  );

  assert.ok(linkCalls > 0, "expected identical packet files to be hardlinked");
  for (const scenario of scenarios) {
    assert.deepEqual(
      batch.get("with_skill")!.get(scenario)!.identity,
      serialWith.get(scenario)!.identity,
    );
    assert.deepEqual(
      batch.get("without_skill")!.get(scenario)!.identity,
      serialWithout.get(scenario)!.identity,
    );
    assert.deepEqual(
      await readTree(path.join(batchOut, "packets", scenario)),
      await readTree(path.join(serialOut, "packets", scenario)),
    );
    assert.deepEqual(
      await readTree(
        path.join(batchOut, "controls", "without_skill", "packets", scenario),
      ),
      await readTree(
        path.join(serialOut, "controls", "without_skill", "packets", scenario),
      ),
    );
  }

  // Verify the hardlinked packet files share an inode inside batchOut, and NOT with repo.
  const happySkillStat = await fs.stat(
    path.join(batchOut, "packets", "happy", "skills", "docs", "SKILL.md"),
    { bigint: true },
  );
  const edgeSkillStat = await fs.stat(
    path.join(batchOut, "packets", "edge", "skills", "docs", "SKILL.md"),
    { bigint: true },
  );
  const repoSkillStat = await fs.stat(
    path.join(repo, "skills", "docs", "SKILL.md"),
    { bigint: true },
  );
  assert.equal(happySkillStat.ino, edgeSkillStat.ino);
  assert.notEqual(happySkillStat.ino, repoSkillStat.ino);
});

test("buildConfigurationBatch falls back cleanly to atomic publication when hardlinking fails", async (t) => {
  const repo = await createMiniRepo(t);
  const batchOut = await tempDir(t, "packet-batch-fallback-");
  let attempts = 0;

  const batch = await buildConfigurationBatch(
    {
      repoRoot: repo,
      skill: "docs",
      scenarios: ["happy", "edge"],
      configurations: [
        {
          configuration: "with_skill",
          snapshotRoot: "",
          outputDirFor: (s) => path.join(batchOut, "packets", s),
        },
        {
          configuration: "without_skill",
          snapshotRoot: "",
          outputDirFor: (s) =>
            path.join(batchOut, "controls", "without_skill", "packets", s),
        },
      ],
      depth: 2,
      artifactPrompt,
    },
    {
      linkFile: async () => {
        attempts++;
        throw Object.assign(new Error("cross-device link"), { code: "EXDEV" });
      },
    },
  );

  assert.ok(attempts > 0);
  assert.equal(batch.get("with_skill")!.size, 2);
  assert.equal(batch.get("without_skill")!.size, 2);
  const edgeSkill = await fs.readFile(
    path.join(batchOut, "packets", "edge", "skills", "docs", "SKILL.md"),
    "utf8",
  );
  assert.match(edgeSkill, /# Docs/);
});

test("buildConfigurationBatch takes one shared snapshot so mid-staging repo edits never mix shared identities", async (t) => {
  const repo = await createMiniRepo(t);
  const batchOut = await tempDir(t, "packet-batch-snapshot-");
  let mutated = false;

  const batch = await buildConfigurationBatch(
    {
      repoRoot: repo,
      skill: "docs",
      scenarios,
      configurations: [
        {
          configuration: "with_skill",
          snapshotRoot: "",
          outputDirFor: (s) => path.join(batchOut, "packets", s),
        },
        {
          configuration: "without_skill",
          snapshotRoot: "",
          outputDirFor: (s) =>
            path.join(batchOut, "controls", "without_skill", "packets", s),
        },
      ],
      depth: 2,
      artifactPrompt,
    },
    {
      // Mutate the shared cross-skill reference once writing begins; all packets
      // must keep the single up-front snapshot identity.
      linkFile: async (src, dst) => {
        if (!mutated) {
          mutated = true;
          await fs.writeFile(
            path.join(repo, "skills", "git", "references", "common.md"),
            "Shared cross-skill reference v2 (edited mid-staging).\n",
          );
        }
        await fs.link(src, dst);
      },
    },
  );

  assert.equal(mutated, true);
  const sharedHashes = new Set<string>();
  for (const configName of ["with_skill", "without_skill"]) {
    for (const scenario of scenarios) {
      sharedHashes.add(batch.get(configName)!.get(scenario)!.identity.shared);
    }
  }
  assert.equal(sharedHashes.size, 1);
  const stagedShared = await fs.readFile(
    path.join(
      batchOut,
      "controls",
      "without_skill",
      "packets",
      "adversarial",
      "skills",
      "git",
      "references",
      "common.md",
    ),
    "utf8",
  );
  assert.equal(stagedShared, "Shared cross-skill reference v1.\n");
});

test("buildLegacyBatch matches buildLegacy byte-for-byte and hardlinks shared packet files", async (t) => {
  const repo = await createMiniRepo(t);
  const serialOut = await tempDir(t, "packet-legacy-serial-");
  const batchOut = await tempDir(t, "packet-legacy-batch-");

  const serialLists = new Map<string, string[]>();
  for (const scenario of scenarios) {
    serialLists.set(
      scenario,
      await buildLegacy(
        repo,
        "docs",
        scenario,
        path.join(serialOut, "packets", scenario),
        2,
        artifactPrompt,
      ),
    );
  }

  let linkCalls = 0;
  const batchLists = await buildLegacyBatch(
    repo,
    "docs",
    scenarios,
    (scenario) => path.join(batchOut, "packets", scenario),
    2,
    artifactPrompt,
    {
      linkFile: async (src, dst) => {
        linkCalls++;
        await fs.link(src, dst);
      },
    },
  );

  assert.ok(linkCalls > 0);
  for (const scenario of scenarios) {
    assert.deepEqual(batchLists.get(scenario), serialLists.get(scenario));
    assert.deepEqual(
      await readTree(path.join(batchOut, "packets", scenario)),
      await readTree(path.join(serialOut, "packets", scenario)),
    );
  }
});

test("cachedReadRoot forwards open flags and openRoot unchanged", async () => {
  const calls: Array<{ rel: string; flags: number | undefined }> = [];
  const fakeFile = { name: "x", fd: 1 } as unknown as RootedFile;
  const openedRoots: string[] = [];
  const inner: Root = {
    async open(rel, flags) {
      calls.push({ rel, flags });
      return fakeFile;
    },
    async lstat() {
      throw new Error("unused");
    },
    async stat() {
      throw new Error("unused");
    },
    async readDir() {
      return [];
    },
    async readlink() {
      return "";
    },
    async openRoot(rel) {
      openedRoots.push(rel);
      return inner;
    },
    async close() {},
  };
  const wrapped = cachedReadRoot(inner);
  const nonblockNoFollow = 0x1800;
  assert.equal(await wrapped.open("fifo", nonblockNoFollow), fakeFile);
  assert.equal(await wrapped.open("plain"), fakeFile);
  assert.deepEqual(calls, [
    { rel: "fifo", flags: nonblockNoFollow },
    { rel: "plain", flags: undefined },
  ]);
  assert.equal(await wrapped.openRoot?.("sub"), inner);
  assert.deepEqual(openedRoots, ["sub"]);
});

test("buildConfigurationBatch and buildLegacyBatch stage depth-3 shared skill reference leaves identically to serial builders", async (t) => {
  const repo = await createMiniRepo(t);
  await writeTree(repo, {
    "skills/docs/SKILL.md":
      "# Docs\n\nSee [principles check](../routing/references/contracts/principles-check.md).\n[script](scripts/run.sh) [template](../../templates/page.txt#top)\n",
    "skills/docs/scripts/run.sh": "echo docs\n",
    "templates/page.txt": "template\n",
    "skills/routing/references/contracts/principles-check.md":
      "Consult `skills/principles/SKILL.md`.\n",
    "skills/principles/SKILL.md":
      "# Principles\n- [Cohesion](references/cohesion.md)\n- [Other](../git/references/common.md)\n",
    "skills/principles/references/cohesion.md":
      "# Cohesion\nSee [depth4](depth4.md).\n",
    "skills/principles/references/depth4.md": "# Depth 4 omitted\n",
  });
  const cfgBatchOut = await tempDir(t, "packet-depth3-cfg-batch-");
  const cfgSerialOut = await tempDir(t, "packet-depth3-cfg-serial-");
  const legBatchOut = await tempDir(t, "packet-depth3-leg-batch-");

  const serial = await buildConfiguration({
    repoRoot: repo,
    snapshotRoot: "",
    skill: "docs",
    scenario: "happy",
    configuration: "with_skill",
    outputDir: path.join(cfgSerialOut, "happy"),
    depth: 2,
    artifactPrompt,
  });
  const batch = await buildConfigurationBatch({
    repoRoot: repo,
    skill: "docs",
    scenarios: ["happy", "edge"],
    configurations: [
      {
        configuration: "with_skill",
        snapshotRoot: "",
        outputDirFor: (s) => path.join(cfgBatchOut, "packets", s),
      },
      {
        configuration: "without_skill",
        snapshotRoot: "",
        outputDirFor: (s) =>
          path.join(cfgBatchOut, "controls", "without_skill", "packets", s),
      },
    ],
    depth: 2,
    artifactPrompt,
  });

  const batchHappy = batch.get("with_skill")!.get("happy")!;
  assert.deepEqual(batchHappy.files, serial.files);
  assert.deepEqual(batchHappy.identity, serial.identity);
  assert.ok(
    batchHappy.files.includes("skills/principles/references/cohesion.md"),
  );
  assert.ok(
    !batchHappy.files.includes("skills/principles/references/depth4.md"),
  );
  assert.ok(!batchHappy.files.includes("skills/git/references/common.md"));
  const tree = dirTree(repo);
  const { digest, files, guidance } = captureDigest(tree, "docs");
  const selected = serial.inputs
    .filter(({ role }) => role === "skill" || role === "shared")
    .map(({ path }) => path);
  const ownedSelected = serial.inputs
    .filter(({ role }) => role === "skill")
    .map(({ path }) => path);
  assert.deepEqual(
    [...files.keys()].sort(),
    [
      ...ownedSelected,
      ".github/evals/skills/docs.md",
      "skills/docs/references/guide.md",
      "skills/docs/references/deep.md",
    ].sort(),
  );
  assert.deepEqual(guidance, new Set(ownedSelected));
  for (const rel of ["skills/docs/scripts/run.sh"]) {
    assert.ok(selected.includes(rel), rel);
    const file = path.join(repo, rel);
    const original = await fs.readFile(file);
    await fs.appendFile(file, "edit\n");
    assert.notEqual(computeDigest(tree, "docs"), digest, rel);
    await fs.writeFile(file, original);
  }
  for (const rel of [
    "templates/page.txt",
    "skills/principles/SKILL.md",
    "skills/principles/references/cohesion.md",
  ]) {
    assert.ok(selected.includes(rel), rel);
    const file = path.join(repo, rel);
    const original = await fs.readFile(file);
    await fs.appendFile(file, "edit\n");
    assert.equal(computeDigest(tree, "docs"), digest, rel);
    await fs.writeFile(file, original);
  }
  assert.equal(
    batch.get("without_skill")!.get("happy")!.identity.shared,
    batchHappy.identity.shared,
  );

  const legacyBatch = await buildLegacyBatch(
    repo,
    "docs",
    ["happy", "edge"],
    (s) => path.join(legBatchOut, "packets", s),
    2,
    artifactPrompt,
  );
  assert.ok(
    legacyBatch
      .get("happy")!
      .includes("skills/principles/references/cohesion.md"),
  );
  assert.ok(
    !legacyBatch
      .get("happy")!
      .includes("skills/principles/references/depth4.md"),
  );
  assert.ok(
    !legacyBatch.get("happy")!.includes("skills/git/references/common.md"),
  );
});
