import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { artifactPrompt } from "./artifact-prompt.ts";
import { buildLegacy, buildLegacyBatch } from "./legacy.ts";
import { fixture } from "./testing/legacy.ts";

const staged = "_eval/subject-input.md";
const declared = Buffer.from("%% scenario happy\n\n%% case\n\n### served\n");

const builders = {
  buildLegacy: (repo: string, out: string) =>
    buildLegacy(repo, "docs", "happy", out, 0, artifactPrompt),
  buildLegacyBatch: async (repo: string, out: string) =>
    (
      await buildLegacyBatch(
        repo,
        "docs",
        ["happy"],
        () => out,
        0,
        artifactPrompt,
      )
    ).get("happy")!,
};

for (const [name, build] of Object.entries(builders)) {
  test(`${name} stages a bank's declared subject input beside the grader inputs`, async (t) => {
    const { repo, out } = await fixture(t);
    const subjects = path.join(repo, ".github/evals/skills/subjects");
    await fs.mkdir(subjects, { recursive: true });
    await fs.writeFile(path.join(subjects, "docs.md"), declared);
    const files = await build(repo, out);
    assert.ok(files.includes(staged));
    assert.deepEqual(await fs.readFile(path.join(out, staged)), declared);
  });

  test(`negative: ${name} stages no subject input for a bank that declares none`, async (t) => {
    const { repo, out } = await fixture(t);
    const files = await build(repo, out);
    assert.ok(!files.includes(staged));
    await assert.rejects(fs.stat(path.join(out, staged)), { code: "ENOENT" });
  });
}
