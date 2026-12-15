import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test, after } from "node:test";
import { buildConfiguration } from "./configuration.ts";
import { references } from "./references.ts";
import { put, minimal } from "./testing/configuration.ts";

if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}

for (const [heading, accepts] of [
  ["## happy\r\n", true],
  ["```\n## happy\n```\n", true],
  ["## happy\r\r\n", false],
  ["## happy \n", false],
  ["## other\n", false],
] as const) {
  test(
    `controlled heading uses raw one-CR policy ${JSON.stringify(heading)}`,
    { timeout: 120_000 },
    async (t) => {
      const { repo, options } = minimal(t);
      put(repo, ".github/evals/skills/docs.md", heading);
      const run = buildConfiguration({
        ...options,
        configuration: "without_skill",
      });
      if (accepts) await run;
      else await assert.rejects(run, /^Error: bank missing scenario heading$/);
    },
  );
}

for (const [guidance, expected] of [
  ["[x](/absolute.md)", /unsafe guidance reference "\/absolute.md"/],
  ["[x](a\\b.md)", /unsafe guidance reference/],
  ["[x](C:relative.md)", /unsafe guidance reference/],
  ["[x](references/CON.md)", /unsafe portable path/],
  ["[x](references/*.md)", /unsafe portable path/],
  ["`references\\bad.md`", /unsafe guidance reference/],
  ["`skills/x:y.md`", /unsafe guidance reference/],
  [
    "[x](../../_eval/hidden.md)",
    /guidance references reserved harness namespace/,
  ],
] as const) {
  test(
    `negative: controlled guidance refuses ${guidance}`,
    { timeout: 120_000 },
    async (t) => {
      const { repo, options } = minimal(t);
      put(repo, "skills/docs/SKILL.md", guidance);
      await assert.rejects(buildConfiguration(options), expected);
      assert.equal(existsSync(options.outputDir), false);
    },
  );
}

for (const [guidance, expected] of [
  [
    "`references\\bad.md` [x](/absolute.md)",
    /unsafe guidance reference "\/absolute.md"/,
  ],
  ["[x](references/CON.md) [x](/absolute.md)", /unsafe portable path/],
  ["`evals/a:b`", /unsafe guidance reference/],
] as const) {
  test(
    `negative: controlled guidance refusal order ${guidance}`,
    { timeout: 120_000 },
    async (t) => {
      const { repo, options } = minimal(t);
      put(repo, "skills/docs/SKILL.md", guidance);
      await assert.rejects(buildConfiguration(options), expected);
      assert.equal(existsSync(options.outputDir), false);
    },
  );
}

const twoPassCounterexample =
  "-   item\n```\n```\n    ```\n    [x](a.md) `skills/x/y.md`\n    ```\n";

test(
  "controlled guidance follows references only after two unfence passes",
  { timeout: 120_000 },
  async (t) => {
    const { repo, options } = minimal(t);
    put(repo, "skills/docs/SKILL.md", twoPassCounterexample);
    put(repo, "skills/docs/a.md", "# A\n");
    put(repo, "skills/x/y.md", "# Y\n");
    assert.deepEqual(
      references("skills/docs/SKILL.md", twoPassCounterexample),
      ["skills/docs/a.md", "skills/x/y.md"],
    );
    const result = await buildConfiguration(options);
    assert.equal(options.configuration, "with_skill");
    assert.deepEqual(result.files, [
      "prompt.md",
      "_eval/bank.md",
      "_eval/context.json",
      "_eval/rubric.md",
      "_eval/runner.md",
      "skills/docs/SKILL.md",
    ]);
  },
);

test(
  "negative: controlled guidance validates the text unfenced once",
  { timeout: 120_000 },
  async (t) => {
    const { repo, options } = minimal(t);
    put(
      repo,
      "skills/docs/SKILL.md",
      twoPassCounterexample.replace("[x](a.md)", "[x](/absolute.md)"),
    );
    await assert.rejects(
      buildConfiguration(options),
      /unsafe guidance reference "\/absolute.md"/,
    );
    assert.equal(existsSync(options.outputDir), false);
  },
);
