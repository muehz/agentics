import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test, after } from "node:test";
import { buildConfiguration } from "./configuration.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { SKILL_RUNNER_FILE } from "./target.ts";
import { put, minimal } from "./testing/configuration.ts";

if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}

test(
  "forge runner is both current harness and snapshot-owned guidance",
  { timeout: 120_000 },
  async (t) => {
    const { repo, snapshot, options } = minimal(t);
    put(repo, "skills/forge/SKILL.md", "CURRENT FORGE\n");
    put(snapshot, "skills/forge/SKILL.md", "OLD FORGE\n");
    put(repo, ".github/evals/skills/forge.md", "## happy\n");
    put(snapshot, SKILL_RUNNER_FILE, "OLD RUNNER\n");
    const result = await buildConfiguration({
      ...options,
      skill: "forge",
      configuration: "old_skill",
    });
    assert.equal(
      readFileSync(join(options.outputDir, SKILL_RUNNER_FILE), "utf8"),
      "OLD RUNNER\n",
    );
    assert.deepEqual(
      readFileSync(join(options.outputDir, "_eval/runner.md")),
      readFileSync(join(repo, SKILL_RUNNER_FILE)),
    );
    assert.equal(
      result.inputs.find((input) => input.path === SKILL_RUNNER_FILE)?.role,
      "skill",
    );
  },
);

for (const present of ["missing", "file", "directory", "case"]) {
  test(
    `negative: snapshot optional absence versus current ${present} never falls back`,
    { timeout: 120_000 },
    async (t) => {
      const { repo, snapshot, options } = minimal(t);
      put(snapshot, "skills/docs/SKILL.md", "OLD\n[next](references/new.md)\n");
      if (present === "file")
        put(repo, "skills/docs/references/new.md", "CURRENT ONLY");
      if (present === "directory")
        mkdirSync(join(repo, "skills/docs/references/new.md"));
      if (present === "case")
        put(repo, "skills/docs/references/NEW.md", "CASE ALIAS");
      put(repo, "skills/docs/references/unreferenced.md", "IGNORED");
      if (present === "missing") {
        const result = await buildConfiguration({
          ...options,
          configuration: "old_skill",
        });
        assert.ok(
          !result.files.some(
            (name) =>
              name.endsWith("new.md") || name.endsWith("unreferenced.md"),
          ),
        );
      } else {
        await assert.rejects(
          buildConfiguration({ ...options, configuration: "old_skill" }),
          (error) => {
            assert.match(
              (error as Error).message,
              /^skills\/docs\/references\/new.md: present in the current tree but missing from the old_skill snapshot:/,
            );
            assert.ok(isNotExist((error as Error).cause));
            return true;
          },
        );
        assert.equal(existsSync(options.outputDir), false);
      }
    },
  );
}
