import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test, after } from "node:test";
import { buildLegacy } from "./legacy.ts";
import { artifactPrompt } from "./artifact-prompt.ts";
import { catalog } from "./catalog.ts";
import { compareBytes } from "../encoding/text.ts";
import { RUBRIC_FILE, SKILL_RUNNER_FILE } from "./target.ts";
import { prepareFixtureCase, writeFixture } from "./fixtures/fixture-repo.ts";
import {
  fixture,
  goldenCases,
  goldens,
  scratch,
  tree,
} from "./testing/legacy.ts";
import { withAgenticsPrompt } from "./testing/recorded-prompt.ts";

if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}

for (const row of goldenCases.slice(2)) {
  test(`${row.exit ? "negative: " : ""}legacy Go golden ${row.name}`, async (t) => {
    const roots = prepareFixtureCase(await scratch(t), row);
    const expected = await fs.readFile(
      path.join(goldens, row.name, "stdout.txt"),
      "utf8",
    );
    const expectedTree = await tree(path.join(goldens, row.name, "tree"));
    const run = () =>
      buildLegacy(
        roots.repo,
        row.skill,
        row.scenario,
        roots.out,
        "depth" in row ? row.depth : 2,
        artifactPrompt,
      );
    if (row.exit) {
      const message = expected
        .split("evals packet: ")[1]!
        .trimEnd()
        .replaceAll("<OUT>", roots.out)
        .replaceAll("evals/skills/", ".github/evals/skills/");
      await assert.rejects(run(), { message });
    } else {
      const files = await run();
      const [prompt, ...paths] = expected
        .split("\n")
        .filter((line) => line && !line.startsWith("packet: "));
      const expectedFiles = [
        "_eval/bank.md",
        "_eval/rubric.md",
        ...paths.map((p) =>
          p.replaceAll("evals/skills/", ".github/evals/skills/"),
        ),
      ].sort(compareBytes);
      assert.deepEqual(files, [prompt, ...expectedFiles]);
      assert.equal(files[0], "prompt.md");
      assert.deepEqual(files.slice(1), files.slice(1).sort(compareBytes));
      if (expectedTree["prompt.md"])
        expectedTree["prompt.md"] = Buffer.from(
          withAgenticsPrompt(expectedTree["prompt.md"])
            .toString("latin1")
            .replaceAll("evals/skills/", ".github/evals/skills/"),
          "latin1",
        );
      const legacyBank = `evals/skills/${row.skill}.md`;
      const movedBank = `.github/evals/skills/${row.skill}.md`;
      if (expectedTree[legacyBank]) {
        expectedTree[movedBank] = expectedTree[legacyBank];
        delete expectedTree[legacyBank];
      }
      expectedTree["_eval/bank.md"] = expectedTree[movedBank]!;
      expectedTree["_eval/rubric.md"] = expectedTree[RUBRIC_FILE]!;
    }
    assert.deepEqual(await tree(roots.out), expectedTree);
    if (!row.exit && process.platform !== "win32") {
      for (const file of Object.keys(await tree(roots.out))) {
        assert.equal(
          (await fs.stat(path.join(roots.out, file))).mode & 0o777,
          0o600,
          file,
        );
        assert.equal(
          (await fs.stat(path.dirname(path.join(roots.out, file)))).mode &
            0o777,
          0o755,
          file,
        );
      }
    }
  });
}

test("negative: missing renderer, unsafe name, nonempty output, marker and required inputs precede catalog", async (t) => {
  const { repo, out } = await fixture(t);
  const failCatalog = async () => {
    throw new Error("catalog must be later");
  };
  await assert.rejects(
    buildLegacy(repo, "../bad", "happy", out, 2, undefined as never),
    { message: "packet artifact prompt renderer is required" },
  );
  await assert.rejects(
    buildLegacy(repo, "../bad", "happy", out, 2, artifactPrompt),
    /unsafe skill identifier/,
  );
  await fs.mkdir(out);
  await fs.writeFile(path.join(out, "sentinel"), "keep");
  await fs.rm(path.join(repo, "skills/docs/SKILL.md"));
  await assert.rejects(
    buildLegacy(repo, "docs", "nope", out, 2, artifactPrompt, {
      catalog: failCatalog,
    }),
    { message: `${out} already has content; choose an empty or new directory` },
  );
  assert.deepEqual(await tree(out), { sentinel: Buffer.from("keep") });
  await fs.rm(out, { recursive: true });
  await assert.rejects(
    buildLegacy(repo, "docs", "nope", out, 2, artifactPrompt, {
      catalog: failCatalog,
    }),
    /skills\/docs\/SKILL.md: statat/,
  );
  assert.deepEqual(await tree(out), {});
  for (const name of [
    ".github/evals/skills/docs.md",
    RUBRIC_FILE,
    SKILL_RUNNER_FILE,
  ]) {
    writeFixture(repo);
    await fs.rm(path.join(repo, name));
    await assert.rejects(
      buildLegacy(repo, "docs", "nope", out, 2, artifactPrompt, {
        catalog: failCatalog,
      }),
      (error: Error) => error.message.startsWith(`${name}: statat`),
    );
  }
  writeFixture(repo);
  await fs.rm(path.join(repo, ".claude-plugin/plugin.json"));
  await fs.mkdir(path.join(repo, ".claude-plugin/plugin.json"));
  await assert.rejects(
    buildLegacy(repo, "docs", "happy", out, 2, artifactPrompt),
    { message: ".claude-plugin/plugin.json: not a regular file" },
  );
});

test("markerless checkout collects an existing runner and skips only a missing runner", async (t) => {
  const { repo, out } = await fixture(t);
  await fs.rm(path.join(repo, ".claude-plugin/plugin.json"));
  assert.ok(
    (await buildLegacy(repo, "docs", "happy", out, 0, artifactPrompt)).includes(
      SKILL_RUNNER_FILE,
    ),
  );
  await fs.rm(path.join(repo, SKILL_RUNNER_FILE));
  const files = await buildLegacy(
    repo,
    "docs",
    "happy",
    out + "2",
    -1,
    artifactPrompt,
  );
  assert.deepEqual(files, [
    "prompt.md",
    ".github/evals/skills/docs.md",
    "_eval/bank.md",
    "_eval/rubric.md",
    "skills/docs/SKILL.md",
    RUBRIC_FILE,
  ]);
});

test("negative: catalog order, duplicate match, and catalog failure retain Go precedence", async (t) => {
  const { repo, out } = await fixture(t);
  const injected: typeof catalog = async (root, kind) => {
    assert.equal(kind, "skill");
    assert.ok((await root.stat("skills/docs/SKILL.md")).isFile());
    return {
      roster: "custom roster",
      categories: [
        { key: "happy", desc: "first" },
        { key: "z", desc: "z" },
        { key: "happy", desc: "last" },
      ],
    };
  };
  await assert.rejects(
    buildLegacy(repo, "docs", "nope", out, 2, artifactPrompt, {
      catalog: injected,
    }),
    { message: 'scenario "nope" is not one of happy, z, happy' },
  );
  await assert.rejects(
    buildLegacy(repo, "docs", "nope", out, 2, artifactPrompt, {
      catalog: async () => {
        throw new Error("catalog broken");
      },
    }),
    { message: "catalog broken" },
  );
  await buildLegacy(repo, "docs", "happy", out, 0, artifactPrompt, {
    catalog: injected,
  });
  assert.match(
    await fs.readFile(path.join(out, "prompt.md"), "utf8"),
    /Scenario category: HAPPY - last/,
  );
});
