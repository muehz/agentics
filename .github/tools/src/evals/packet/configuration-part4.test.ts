import assert from "node:assert/strict";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test, after } from "node:test";
import { captureDigest, computeRootDigest } from "../digest/digest.ts";
import { dirTree } from "../repo/tree.ts";
import {
  buildConfiguration,
  buildConfigurationBatch,
} from "./configuration.ts";
import { buildLegacy } from "./legacy.ts";
import { artifactPrompt } from "./artifact-prompt.ts";
import { put, minimal, link } from "./testing/configuration.ts";

if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}

test(
  "safe templates URLs fragments fenced unsafe paths and depth boundaries preserve captured binary bytes",
  { timeout: 120_000 },
  async (t) => {
    const { repo, options } = minimal(t);
    put(
      repo,
      "skills/docs/SKILL.md",
      "[x](https://x) [x](#top) [x](references/{UPPER_UNDERSCORE}.md)\n```\n[x](/bad.md)\n```\n[next](references/first.md) [bin](references/leaf.bin)\n",
    );
    put(repo, "skills/docs/references/first.md", "[bad](/at-depth-limit.md)\n");
    const bytes = Buffer.from([0, 13, 10, 0xfe, 0xff, 0xef, 0xbf, 0xbd]);
    put(repo, "skills/docs/references/leaf.bin", bytes);
    const result = await buildConfiguration({ ...options, depth: 1 });
    assert.deepEqual(
      readFileSync(join(options.outputDir, "skills/docs/references/leaf.bin")),
      bytes,
    );
    assert.ok(!result.files.some((name) => name.endsWith("template.md")));
  },
);

for (const mode of [
  "prior-equal",
  "prior-changed",
  "reread-equal",
  "reread-changed",
]) {
  test(
    `negative: common shared ${mode} honors captured equality and current reread`,
    { timeout: 120_000 },
    async (t) => {
      const { repo, options } = minimal(t);
      put(repo, "common.md", "CURRENT\n");
      if (mode.startsWith("prior"))
        put(repo, "skills/docs/SKILL.md", "[common](../../common.md)\n");
      const shared = Buffer.from(
        mode.endsWith("changed") ? "STALE\n" : "CURRENT\n",
      );
      const run = buildConfiguration({
        ...options,
        sharedInputs: new Map([["common.md", shared]]),
      });
      if (mode.endsWith("changed"))
        await assert.rejects(
          run,
          /^Error: common shared input changed: common.md$/,
        );
      else {
        const result = await run;
        assert.deepEqual(result.sharedInputs.get("common.md"), shared);
        assert.notEqual(result.sharedInputs.get("common.md"), shared);
        assert.equal(
          result.inputs.filter((input) => input.path === "common.md").length,
          1,
        );
      }
    },
  );
}

for (const name of ["skills/docs/SKILL.md", "_eval/x", "prompt.md"]) {
  test(
    `negative: common shared rejects mixed ownership ${name}`,
    { timeout: 120_000 },
    async (t) => {
      const { options } = minimal(t);
      await assert.rejects(
        buildConfiguration({
          ...options,
          configuration: "without_skill",
          sharedInputs: new Map([[name, Buffer.alloc(0)]]),
        }),
        /common shared input has mixed ownership/,
      );
    },
  );
}

test(
  "negative: same bytes cannot authorize retargeted shared aliases into target",
  { timeout: 120_000 },
  async (t) => {
    const { repo, options, scratch } = minimal(t);
    put(repo, "shared.md", "SAME BYTES\n");
    put(repo, "skills/docs/private.md", "SAME BYTES\n");
    if (!link(t, join(repo, "common.md"), "shared.md")) return;
    const initial = await buildConfiguration({
      ...options,
      configuration: "without_skill",
      sharedInputs: new Map([["common.md", Buffer.from("SAME BYTES\n")]]),
    });
    unlinkSync(join(repo, "common.md"));
    assert.ok(link(t, join(repo, "common.md"), "skills/docs/private.md"));
    await assert.rejects(
      buildConfiguration({
        ...options,
        outputDir: join(scratch, "retargeted"),
        configuration: "without_skill",
        sharedInputs: initial.sharedInputs,
      }),
      /symlink crosses an ownership boundary/,
    );
  },
);

test(
  "negative: owned alias into shared guidance is refused",
  { timeout: 120_000 },
  async (t) => {
    const { repo, options } = minimal(t);
    put(repo, "skills/docs/SKILL.md", "[alias](references/alias.md)\n");
    if (
      !link(
        t,
        join(repo, "skills/docs/references/alias.md"),
        "../../../outside.md",
      )
    )
      return;
    await assert.rejects(
      buildConfiguration(options),
      /symlink crosses an ownership boundary/,
    );
  },
);

test(
  "shared skill entrypoint at depth 2 stages its local depth-3 reference leaves without crawling unrelated skills or depth 4",
  { timeout: 120_000 },
  async (t) => {
    const { repo, options, scratch } = minimal(t);
    put(
      repo,
      "skills/docs/SKILL.md",
      "Read [principles check](../routing/references/contracts/principles-check.md).\n",
    );
    put(
      repo,
      "skills/routing/references/contracts/principles-check.md",
      "Load `skills/principles/SKILL.md` and the applicable principle leaf.\n",
    );
    put(
      repo,
      "skills/principles/SKILL.md",
      [
        "# Principles index",
        "- [Cohesion](references/cohesion.md)",
        "- `references/sub/clarity.md`",
        "- [Unrelated skill](../git/references/unrelated.md)",
        "- [Target secret](../docs/references/unreferenced.md)",
      ].join("\n") + "\n",
    );
    put(
      repo,
      "skills/principles/references/cohesion.md",
      "# Cohesion\nSee [depth 4](depth4.md).\n",
    );
    put(repo, "skills/principles/references/depth4.md", "# Depth 4 omitted\n");
    put(repo, "skills/principles/references/sub/clarity.md", "# Clarity\n");
    put(repo, "skills/git/references/unrelated.md", "# Unrelated omitted\n");
    put(repo, "skills/docs/references/unreferenced.md", "# Secret omitted\n");

    const withSkill = await buildConfiguration({ ...options, depth: 2 });
    assert.ok(
      withSkill.files.includes("skills/principles/SKILL.md"),
      "depth-2 shared skill entrypoint must be staged",
    );
    assert.ok(
      withSkill.files.includes("skills/principles/references/cohesion.md"),
      "depth-3 shared reference leaf must be staged",
    );
    assert.ok(
      withSkill.files.includes("skills/principles/references/sub/clarity.md"),
      "depth-3 nested shared reference leaf must be staged",
    );
    assert.equal(
      withSkill.inputs.find(
        (input) => input.path === "skills/principles/references/cohesion.md",
      )?.role,
      "shared",
    );
    // Negative bounds: no depth-4 recursion, no cross-skill hop, no leak back into target.
    assert.ok(
      !withSkill.files.includes("skills/principles/references/depth4.md"),
      "depth-4 leaf must not be staged",
    );
    assert.ok(
      !withSkill.files.includes("skills/git/references/unrelated.md"),
      "unrelated cross-skill reference from depth-2 entrypoint must not be staged",
    );
    assert.ok(
      !withSkill.files.includes("skills/docs/references/unreferenced.md"),
      "target-owned reference from depth-2 entrypoint must not be staged",
    );

    // without_skill inherits the exact same shared leaves and shared identity.
    const withoutSkill = await buildConfiguration({
      ...options,
      configuration: "without_skill",
      outputDir: join(scratch, "without-depth3"),
      depth: 2,
      sharedInputs: withSkill.sharedInputs,
    });
    assert.equal(withoutSkill.identity.shared, withSkill.identity.shared);
    assert.ok(
      withoutSkill.files.includes("skills/principles/references/cohesion.md"),
    );

    // Legacy packet builder matches the exact same bounded depth-3 leaf closure.
    const legacyFiles = await buildLegacy(
      repo,
      "docs",
      "happy",
      join(scratch, "legacy-depth3"),
      2,
      artifactPrompt,
    );
    assert.ok(legacyFiles.includes("skills/principles/references/cohesion.md"));
    assert.ok(
      legacyFiles.includes("skills/principles/references/sub/clarity.md"),
    );
    assert.ok(!legacyFiles.includes("skills/principles/references/depth4.md"));
    assert.ok(!legacyFiles.includes("skills/git/references/unrelated.md"));
    assert.ok(!legacyFiles.includes("skills/docs/references/unreferenced.md"));
  },
);

test("configuration and digest reject case aliases in guidance ancestors and leaves", async (t) => {
  const { repo, options } = minimal(t);
  for (const rel of ["Scripts/run.sh", "scripts/RUN.sh"]) {
    put(repo, "skills/docs/SKILL.md", `[run](${rel})`);
    put(repo, "skills/docs/scripts/run.sh", "script");
    await assert.rejects(buildConfiguration(options), /ambiguous case alias/);
    assert.throws(
      () => computeRootDigest(repo, "docs"),
      /ambiguous case alias/,
    );
  }
});

test(
  "negative: depth-1 builds stay strictly 1-hop and depth-2 shared entrypoints keep safety and ownership checks",
  { timeout: 120_000 },
  async (t) => {
    const { repo, options, scratch } = minimal(t);
    put(
      repo,
      "skills/docs/SKILL.md",
      "Direct link to [principles](../principles/SKILL.md).\n",
    );
    put(
      repo,
      "skills/principles/SKILL.md",
      "- [Cohesion](references/cohesion.md)\n",
    );
    put(repo, "skills/principles/references/cohesion.md", "# Cohesion\n");

    const depthOne = await buildConfiguration({
      ...options,
      outputDir: join(scratch, "d1"),
      depth: 1,
    });
    assert.ok(depthOne.files.includes("skills/principles/SKILL.md"));
    assert.ok(
      !depthOne.files.includes("skills/principles/references/cohesion.md"),
      "--depth 1 must stay strictly 1-hop",
    );

    // Unsafe link inside a depth-2 shared skill entrypoint is still refused.
    put(
      repo,
      "skills/docs/SKILL.md",
      "Read [contract](../routing/references/contracts/principles-check.md).\n",
    );
    put(
      repo,
      "skills/routing/references/contracts/principles-check.md",
      "Read `skills/principles/SKILL.md`.\n",
    );
    put(repo, "skills/principles/SKILL.md", "[bad](/absolute.md)\n");
    await assert.rejects(
      buildConfiguration({
        ...options,
        outputDir: join(scratch, "unsafe-d2"),
        depth: 2,
      }),
      /unsafe guidance reference "\/absolute\.md"/,
    );

    // Ownership boundary symlink inside a depth-3 leaf is still refused.
    put(repo, "skills/principles/SKILL.md", "[alias](references/alias.md)\n");
    put(repo, "skills/docs/secret.md", "SECRET\n");
    if (
      link(
        t,
        join(repo, "skills/principles/references/alias.md"),
        "../../docs/secret.md",
      )
    ) {
      await assert.rejects(
        buildConfiguration({
          ...options,
          outputDir: join(scratch, "symlink-d3"),
          depth: 2,
        }),
        /symlink crosses an ownership boundary/,
      );
    }
  },
);

test(
  "configuration packets and digest exclude record, fixture, and git paths without expanding their links",
  { timeout: 120_000 },
  async (t) => {
    const { repo, options, scratch } = minimal(t);
    put(
      repo,
      "skills/docs/SKILL.md",
      [
        "[record](../../evals/skills.yaml)",
        "[eval-fix](../../evals/fixtures/guide.md)",
        "[fix](../../fixtures/guide.md)",
        "[git-cfg](../../.git/config)",
        "[git-notes](../../shared/.GiT/notes.md)",
        "[legit](../../shared/legit.md)",
        "[own-legit](scripts/legit.md)",
      ].join("\n") + "\n",
    );
    put(repo, ".github/evals/skills.yaml", "skills: {}\n");
    put(
      repo,
      "evals/fixtures/guide.md",
      "[hidden](../../shared/from-evals-fixtures.md)\n",
    );
    put(repo, "fixtures/guide.md", "[hidden](../shared/from-fixtures.md)\n");
    put(repo, ".git/config", "[core]\n\trepositoryformatversion = 0\n");
    put(repo, "shared/.GiT/notes.md", "[hidden](../../shared/from-git.md)\n");
    put(repo, "shared/from-evals-fixtures.md", "hidden 1\n");
    put(repo, "shared/from-fixtures.md", "hidden 2\n");
    put(repo, "shared/from-git.md", "hidden 3\n");
    put(repo, "shared/legit.md", "visible\n");
    put(repo, "skills/docs/scripts/legit.md", "owned visible\n");

    const serial = await buildConfiguration({
      ...options,
      outputDir: join(scratch, "serial"),
      depth: 2,
    });
    const batch = (
      await buildConfigurationBatch({
        repoRoot: repo,
        skill: options.skill,
        scenarios: [options.scenario],
        configurations: [
          {
            configuration: "with_skill",
            snapshotRoot: "",
            outputDirFor: (s) => join(scratch, "batch", s),
          },
        ],
        depth: 2,
        artifactPrompt,
      })
    )
      .get("with_skill")!
      .get(options.scenario)!;

    const digest = captureDigest(dirTree(repo), options.skill);
    const forbidden = [
      ".github/evals/skills.yaml",
      "evals/fixtures/guide.md",
      "fixtures/guide.md",
      ".git/config",
      "shared/.GiT/notes.md",
      "shared/from-evals-fixtures.md",
      "shared/from-fixtures.md",
      "shared/from-git.md",
    ];
    for (const result of [serial, batch]) {
      for (const path of forbidden) {
        assert.ok(
          !result.files.includes(path),
          `excluded or transitive-only path staged: ${path}`,
        );
      }
      assert.ok(result.files.includes("shared/legit.md"));
    }
    assert.ok(digest.files.has("skills/docs/scripts/legit.md"));
    assert.ok(!digest.files.has("shared/legit.md"));
    assert.ok(!digest.guidance.has("shared/legit.md"));
    for (const path of forbidden) {
      assert.ok(!digest.files.has(path), `unexpected digest file: ${path}`);
      assert.ok(
        !digest.guidance.has(path),
        `unexpected digest guidance: ${path}`,
      );
    }
  },
);
