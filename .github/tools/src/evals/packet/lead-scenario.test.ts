import { strict as assert } from "node:assert";
import { test } from "node:test";
import { subScenarioIds } from "../runs/coverage.ts";
import { bankHasLeadText, bankSubScenarios } from "./bank.ts";
import { renderConfigurationPrompt, type Category } from "./prompt.ts";

const bank = Buffer.from(
  [
    "# fixture",
    "",
    "## happy",
    "",
    "Lead request:",
    "",
    "### First",
    "body",
    "",
    "## edge",
    "",
    "### Bare-goal scenario",
    "body",
    "### Second",
    "body",
    "",
    "## routing_boundary",
    "```text",
    "fenced lead request",
    "```",
    "### Root-cause scenario",
    "",
    "## adversarial",
    "   ",
    "\t",
    "###",
    "body",
    "",
  ].join("\r\n"),
);

test("bankHasLeadText finds non-blank text before the first ### only", () => {
  assert.equal(bankHasLeadText(bank, "happy"), true);
  assert.equal(bankHasLeadText(bank, "edge"), false);
  // A fenced request is lead text, and its fence markers are not headings.
  assert.equal(bankHasLeadText(bank, "routing_boundary"), true);
  // Whitespace-only lines are blank; a bare ### still ends the lead.
  assert.equal(bankHasLeadText(bank, "adversarial"), false);
  assert.equal(bankHasLeadText(bank, "missing"), false);
});

test("negative: a ## or ### inside a fence neither opens nor closes the lead", () => {
  const fenced = Buffer.from(
    "## edge\n~~~\n### not a heading\n~~~\n### Real\n## happy\n```\n## edge\nhidden\n```\n",
  );
  assert.equal(bankHasLeadText(fenced, "edge"), true);
  const noLead = Buffer.from(
    "## happy\n```\n## edge\nhidden\n```\n## edge\n### Real\n",
  );
  assert.equal(bankHasLeadText(noLead, "edge"), false);
});

function prompt(heading: string): string {
  const category: Category = { key: heading, desc: "fixture" };
  return renderConfigurationPrompt(
    "docs",
    "skills/docs/SKILL.md",
    "_eval/bank.md",
    "_eval/rubric.md",
    "_eval/runner.md",
    "with_skill",
    category,
    "- git: manage history",
    bankSubScenarios(bank, heading),
    bankHasLeadText(bank, heading),
  );
}

test("a heading with no lead text lists no s0 slot and keeps the s1.. ids", () => {
  const text = prompt("edge");
  assert.ok(
    text.includes(
      "\nSub-scenarios under this heading:\n- s1: Bare-goal scenario\n- s2: Second\n" +
        "Exercise every listed sub-scenario. Cover each in the rubric scores and narrative evidence.\n",
    ),
  );
  assert.ok(!text.includes("s0"));
  assert.ok(!text.includes("not only the lead"));
  // Coverage counts only the listed sub-scenarios.
  assert.deepEqual(subScenarioIds(text), ["s1", "s2"]);
});

test("a heading with lead text keeps the s0 lead line and its coverage slot", () => {
  const text = prompt("happy");
  assert.ok(
    text.includes(
      "\nSub-scenarios under this heading:\n- s0: lead scenario (text before the first ###)\n- s1: First\n" +
        "Exercise every listed sub-scenario, not only the lead.",
    ),
  );
  assert.deepEqual(subScenarioIds(text), ["s0", "s1"]);
  assert.equal(
    text,
    renderConfigurationPrompt(
      "docs",
      "skills/docs/SKILL.md",
      "_eval/bank.md",
      "_eval/rubric.md",
      "_eval/runner.md",
      "with_skill",
      { key: "happy", desc: "fixture" },
      "- git: manage history",
      ["First"],
    ),
    "a lead heading renders byte for byte as before",
  );
});
