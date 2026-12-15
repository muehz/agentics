import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_SCENARIOS,
  MAX_GUIDANCE_LINKS,
  RUBRIC_FILE,
  SKILL_RUNNER_FILE,
  skillTarget,
  targetForAsset,
  validConfiguration,
  validateName,
} from "./target.ts";

test("validateName accepts ASCII letters and digits followed by letters, digits, hyphens or underscores", () => {
  for (const name of ["docs", "forge-2", "a_b", "A", "0", "9-_", "Z9_a-B"]) {
    assert.doesNotThrow(() => validateName(name), name);
  }
  const first =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  for (const character of first) {
    assert.doesNotThrow(() => validateName(character));
    assert.doesNotThrow(() => validateName(`a${character}`));
  }
});

test("negative: validateName rejects unsafe identifiers with complete Go-quoted errors", () => {
  const cases = [
    ["../x", '"../x"'],
    ["a/b", '"a/b"'],
    ["-x", '"-x"'],
    ["_x", '"_x"'],
    ["", '""'],
    ["a\nb", '"a\\nb"'],
    ["a\n", '"a\\n"'],
    ["a\r", '"a\\r"'],
    ["a\r\n", '"a\\r\\n"'],
    ["a\u2028", '"a\\u2028"'],
    ["a\u2029", '"a\\u2029"'],
    ["a\0b", '"a\\x00b"'],
    ['a"b', '"a\\\"b"'],
    ["a\\b", '"a\\\\b"'],
    ["a\x7f", '"a\\x7f"'],
    ["é", '"é"'],
    ["a😀", '"a😀"'],
    [" a", '" a"'],
    ["a ", '"a "'],
    ["a.b", '"a.b"'],
  ] as const;
  for (const [name, quoted] of cases) {
    assert.throws(() => validateName(name), {
      message: `unsafe skill identifier ${quoted}: use one directory name with letters, digits, '-' or '_'`,
    });
  }
});

test("skillTarget resolves the authoritative skill and harness paths", () => {
  const target = skillTarget("docs");
  assert.equal(target.kind, "skill");
  assert.equal(target.name, "docs");
  assert.equal(target.asset, "skills/docs/SKILL.md");
  assert.equal(target.bank, ".github/evals/skills/docs.md");
  assert.equal(
    target.rubric,
    "skills/forge/references/evals/skill-eval-criteria.md",
  );
  assert.equal(
    target.runner,
    "skills/forge/references/evals/skill-eval-runner-prompt.md",
  );
});

test("skillTarget ownership preserves Go's lexical directory prefix", () => {
  const target = skillTarget("docs");
  for (const rel of [
    "skills/docs/SKILL.md",
    "skills/docs/references/a.md",
    "skills/docs/",
    "skills/docs/../other/a.md",
  ]) {
    assert.equal(target.owns(rel), true, rel);
  }
  for (const rel of [
    "skills/docs-other/x.md",
    "skills/docs",
    "skills/docs.md",
    "./skills/docs/a.md",
    "skills\\docs\\a.md",
    "Skills/docs/a.md",
  ]) {
    assert.equal(target.owns(rel), false, rel);
  }
});

test("skillTarget itself does not validate and cleans joined paths like Go path.Join", () => {
  const target = skillTarget("../x");
  assert.equal(target.name, "../x");
  assert.equal(target.asset, "x/SKILL.md");
  assert.equal(target.bank, ".github/evals/x.md");
  assert.equal(target.owns("x/references/a.md"), true);
  assert.equal(target.owns("skills/../x/references/a.md"), false);
});

test("targetForAsset recovers the skill target", () => {
  for (const name of ["docs", "A9_-", "0"]) {
    const target = targetForAsset(`skills/${name}/SKILL.md`);
    assert.equal(target.name, name);
    assert.equal(target.asset, `skills/${name}/SKILL.md`);
    assert.equal(target.bank, `.github/evals/skills/${name}.md`);
    assert.equal(target.owns(`skills/${name}/references/a.md`), true);
  }
});

test("negative: targetForAsset refuses unsupported assets and invalid extracted names", () => {
  const cases = [
    ["agents/x.agent.md", '"agents/x.agent.md"'],
    ["skills/../x/SKILL.md", '"skills/../x/SKILL.md"'],
    ["skills//SKILL.md", '"skills//SKILL.md"'],
    ["skills/-x/SKILL.md", '"skills/-x/SKILL.md"'],
    ["skills/docs\n/SKILL.md", '"skills/docs\\n/SKILL.md"'],
    ["skills/docs/SKILL.md\n", '"skills/docs/SKILL.md\\n"'],
    ["skills/docs/SKILL.md/", '"skills/docs/SKILL.md/"'],
    ["skills/docs/skill.md", '"skills/docs/skill.md"'],
    ["./skills/docs/SKILL.md", '"./skills/docs/SKILL.md"'],
    ["Skills/docs/SKILL.md", '"Skills/docs/SKILL.md"'],
    ["skills\\docs\\SKILL.md", '"skills\\\\docs\\\\SKILL.md"'],
    ["skills/docs/sub/SKILL.md", '"skills/docs/sub/SKILL.md"'],
    ["", '""'],
  ] as const;
  for (const [asset, quoted] of cases) {
    assert.throws(() => targetForAsset(asset), {
      message: `unsupported target asset ${quoted}`,
    });
  }
});

test("packet constants match Go's paths, limit and scenario order", () => {
  assert.equal(
    RUBRIC_FILE,
    "skills/forge/references/evals/skill-eval-criteria.md",
  );
  assert.equal(
    SKILL_RUNNER_FILE,
    "skills/forge/references/evals/skill-eval-runner-prompt.md",
  );
  assert.equal(MAX_GUIDANCE_LINKS, 40);
  assert.deepEqual(DEFAULT_SCENARIOS, [
    "happy",
    "edge",
    "routing_boundary",
    "adversarial",
  ]);
});

test("validConfiguration accepts exactly the three controlled names", () => {
  for (const name of ["with_skill", "old_skill", "without_skill"]) {
    assert.equal(validConfiguration(name), true, name);
  }
  for (const name of [
    "",
    "With_Skill",
    "with-skill",
    "with_skill\n",
    "old_skill ",
    "without_skills",
  ]) {
    assert.equal(validConfiguration(name), false, name);
  }
});
