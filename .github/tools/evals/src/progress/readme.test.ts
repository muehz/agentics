import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PROGRESS_EVENTS, validateProgressLine } from "./validate.ts";

const README = new URL("../../docs/ENGINE.md", import.meta.url);
const VERBS = [
  "observe",
  "trigger",
  "dispatch run",
  "cycle",
  "queue",
  "baseline",
  "run",
  "workspace",
];
const KNOWN_MODELS = new Set(["claude-haiku-5-5", "gpt-6-luna"]);

/** The text under `## Progress stream`, up to the next level-2 heading. */
function section(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const start = lines.indexOf("## Progress stream");
  assert.notEqual(start, -1, "no ## Progress stream section");
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

/** The body lines of every fenced block with the given label. */
function fences(text: string, label: string): string[][] {
  const blocks: string[][] = [];
  let current: string[] | undefined;
  for (const line of text.split("\n")) {
    if (current === undefined) {
      if (line === "```" + label) current = [];
    } else if (line === "```") {
      blocks.push(current);
      current = undefined;
    } else current.push(line);
  }
  return blocks;
}

/** Every problem the shipped validator finds in the section's example lines. */
function checkSection(markdown: string): string[] {
  const blocks = fences(section(markdown), "jsonl");
  assert.equal(blocks.length, 1, "expected exactly one jsonl block");
  const problems: string[] = [];
  for (const line of blocks[0]!) {
    problems.push(...validateProgressLine(line));
  }
  return problems;
}

const markdown = readFileSync(README, "utf8");

test("every example line validates and all seven events appear", () => {
  assert.deepEqual(checkSection(markdown), []);
  const lines = fences(section(markdown), "jsonl")[0]!;
  const seen = new Set(
    lines.map((line) => (JSON.parse(line) as { event: string }).event),
  );
  assert.deepEqual([...seen].sort(), Object.keys(PROGRESS_EVENTS).sort());
});

test("example lines are compact and keep the builders' key order", () => {
  for (const line of fences(section(markdown), "jsonl")[0]!) {
    assert.equal(JSON.stringify(JSON.parse(line)), line);
    assert.deepEqual(
      Object.keys(JSON.parse(line) as object).slice(0, 4),
      ["v", "ts", "event", "run"],
      line,
    );
  }
});

test("the section has no json block and uses only known model ids", () => {
  const text = section(markdown);
  assert.deepEqual(fences(text, "json"), []);
  for (const id of text.match(/\b(?:claude|gpt)-[a-z0-9][a-z0-9.-]*/g) ?? []) {
    assert.ok(KNOWN_MODELS.has(id), `unknown model id ${id}`);
  }
});

test("the section names every verb and every event", () => {
  const text = section(markdown);
  for (const verb of VERBS) {
    assert.ok(text.includes("`" + verb + "`"), `verb ${verb} not named`);
  }
  for (const event of Object.keys(PROGRESS_EVENTS)) {
    assert.ok(text.includes("`" + event + "`"), `event ${event} not named`);
  }
});

test("the section explains when progress is written and how the flag is documented", () => {
  const text = section(markdown);
  assert.match(text, /writes progress events when a supported verb receives/);
  assert.match(text, /omitted from verb help/);
});

test("workspace documents the selected heading, smoke limits and inspection commands", () => {
  assert.match(
    section(markdown),
    /\| `workspace`\s*\| `workspace`\s*\| the selected `--scenario` key\s*\| `with_skill`\s*\| the selected providers/,
  );
  const recipe = markdown
    .split("#### Run a workspace smoke scenario")[1]
    ?.split("\n### ")[0];
  assert.ok(recipe);
  for (const text of [
    "evals workspace --repo ROOT --skill git --scenario smoke --out DIR --codex MODEL",
    "evals/workspace/<skill>.md",
    "AGENTICS_EVAL_ALLOW_WINDOWS_CODEX_WORKSPACE=1",
    "workspace-smoke.json",
    "evals report --results DIR",
    "evals view --results DIR --out NEW.html",
    "`stamp` requires a cycle",
  ])
    assert.ok(recipe.includes(text), "missing " + text);
});

test("negative: a README example without durationMs is rejected", () => {
  const lines = markdown.split("\n");
  const index = lines.findIndex(
    (line) => line.includes('"event":"lane.end"') && line.startsWith("{"),
  );
  assert.notEqual(index, -1, "no lane.end example line");
  const parsed = JSON.parse(lines[index]!) as Record<string, unknown>;
  delete parsed["durationMs"];
  lines[index] = JSON.stringify(parsed);
  assert.deepEqual(checkSection(lines.join("\n")), [
    "lane.end missing durationMs",
  ]);
});
