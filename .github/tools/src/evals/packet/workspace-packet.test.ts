import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openRoot } from "../storage/root.ts";
import { workspacePermission } from "./artifact-prompt.ts";
import { buildConfiguration } from "./configuration.ts";
import { configurationDigest } from "./identity.ts";
import { link, minimal, put, tree } from "./testing/configuration.ts";
import { readWorkspaceBank } from "./workspace-bank.ts";

const source = ".github/evals/workspace/docs.md";
const canonical = ".github/evals/skills/docs.md";
const declaration = "Workspace:\r\n- **fixture:** `empty`";

async function capture(repo: string, bytes: Buffer, scenario = "smoke") {
  put(repo, source, bytes);
  const root = await openRoot(repo);
  try {
    return await readWorkspaceBank(root, "docs", scenario);
  } finally {
    await root.close();
  }
}

test("a workspace-only packet keeps the captured bank, case order, permissions and raw hashes after replacement", async (t) => {
  const { repo, options, scratch } = minimal(t);
  unlinkSync(join(repo, canonical));
  put(repo, "skills/docs/SKILL.md", "[shared](../git/references/shared.md)");
  const bytes = Buffer.from(
    [
      "## smoke",
      "### café",
      declaration,
      "~~~",
      "### fenced",
      "~~~",
      "###",
      "## elsewhere",
      "### unrelated",
    ].join("\r\n"),
  );
  const workspaceBank = await capture(repo, bytes);
  put(repo, source, "## smoke\n### replacement\n");
  const request = { ...options, scenario: "smoke", workspaceBank };
  const packet = await buildConfiguration(request);
  const read = (file: string) => readFileSync(join(options.outputDir, file));
  assert.deepEqual(read("_eval/bank.md"), bytes);
  const prompt = read("prompt.md");
  const text = prompt.toString();
  assert.ok(text.includes(workspacePermission()));
  assert.match(
    text,
    /Scenario heading: smoke\nScenario category: SMOKE - Workspace smoke/,
  );
  assert.deepEqual(text.match(/^- s\d+: .*$/gm), [
    "- s1: café",
    "- s2: (untitled)",
  ]);
  const context = JSON.parse(read("_eval/context.json").toString());
  assert.equal(context.Category.Key, "smoke");
  assert.match(context.Category.Desc, /Workspace smoke/);
  assert.match(context.Roster, /^- git: /m);
  assert.doesNotMatch(context.Roster, /^- docs: /m);
  assert.equal(
    packet.identity.bank,
    configurationDigest(new Map([["_eval/bank.md", bytes]])),
  );
  assert.deepEqual(packet.smokeHashes, {
    bank_sha256: createHash("sha256").update(bytes).digest("hex"),
    prompt_sha256: createHash("sha256").update(prompt).digest("hex"),
  });

  put(repo, canonical, "## smoke\n### conflicting\n");
  const second = join(scratch, "conflict");
  const another = await buildConfiguration({ ...request, outputDir: second });
  assert.deepEqual(another, packet);
  assert.deepEqual(tree(second), tree(options.outputDir));
});

test("workspace packets refuse old_skill and a selection or source that is not the bank's", async (t) => {
  const { repo, options } = minimal(t);
  const workspaceBank = await capture(
    repo,
    Buffer.from("## happy\n" + declaration),
    "happy",
  );
  for (const change of [
    { configuration: "old_skill" },
    { skill: "git" },
    { scenario: "edge" },
    { workspaceBank: { ...workspaceBank, source: canonical } },
  ]) {
    await assert.rejects(
      buildConfiguration({ ...options, workspaceBank, ...change }),
      /workspace bank.*with_skill/,
    );
  }
});

test("a workspace packet can be built without the skill", async (t) => {
  const { repo, options } = minimal(t);
  const workspaceBank = await capture(
    repo,
    Buffer.from("## happy\n" + declaration),
    "happy",
  );
  await buildConfiguration({
    ...options,
    workspaceBank,
    configuration: "without_skill",
  });
  assert.match(
    readFileSync(join(options.outputDir, "prompt.md"), "utf8"),
    /^Configuration: without_skill\./m,
  );
});

test("smoke guidance omits linked and backticked banks while keeping ordinary references and lead numbering", async (t) => {
  const { repo, options, scratch } = minimal(t);
  const workspaceBank = await capture(
    repo,
    Buffer.from("## happy\nLead text.\n### First\n###\n" + declaration),
    "happy",
  );
  put(
    repo,
    "skills/docs/SKILL.md",
    [
      "[canonical](../../.github/evals/skills/docs.md)",
      "[smoke](../../.github/evals/workspace/docs.md)",
      "`.github/evals/skills/git.md`",
      "`.github/evals/workspace/git.md`",
      "[shared](../../outside.md)",
    ].join("\n"),
  );
  put(repo, ".github/evals/workspace/git.md", "other bank");
  const packet = await buildConfiguration({ ...options, workspaceBank });
  assert.deepEqual([...packet.sharedInputs.keys()], ["outside.md"]);
  assert.deepEqual(
    Object.keys(tree(options.outputDir)).filter((name) =>
      name.startsWith(".github/evals/"),
    ),
    [],
  );
  const prompt = readFileSync(join(options.outputDir, "prompt.md"), "utf8");
  assert.deepEqual(prompt.match(/^- s\d+: .*$/gm), [
    "- s0: lead scenario (text before the first ###)",
    "- s1: First",
    "- s2: (untitled)",
  ]);
  assert.match(prompt, /Scenario category: HAPPY - Workspace smoke/);
  const outputDir = join(scratch, "canonical");
  const normal = await buildConfiguration({ ...options, outputDir });
  assert.ok(!("smokeHashes" in normal));
  assert.deepEqual(
    readFileSync(join(outputDir, "_eval/bank.md")),
    readFileSync(join(repo, canonical)),
  );
  assert.ok(normal.sharedInputs.has(canonical));
  assert.doesNotMatch(
    readFileSync(join(outputDir, "prompt.md"), "utf8"),
    /Workspace smoke/,
  );
});

test("shared inputs cannot reintroduce either bank to a smoke packet", async (t) => {
  const { repo, options } = minimal(t);
  const workspaceBank = await capture(
    repo,
    Buffer.from("## smoke\n" + declaration),
  );
  const sharedInputs = new Map(
    [source, canonical].map((name) => [name, readFileSync(join(repo, name))]),
  );
  const packet = await buildConfiguration({
    ...options,
    scenario: "smoke",
    workspaceBank,
    sharedInputs,
  });
  assert.equal(packet.sharedInputs.size, 0);
  assert.ok(
    !packet.files.includes(source) && !packet.files.includes(canonical),
  );
});

for (const bank of [canonical, source]) {
  test(`smoke guidance rejects a shared symlink into ${bank}`, async (t) => {
    const { repo, options } = minimal(t);
    const workspaceBank = await capture(
      repo,
      Buffer.from("## smoke\n" + declaration),
    );
    put(repo, "skills/docs/SKILL.md", "[shared](../../shared.md)");
    if (!link(t, join(repo, "shared.md"), bank)) return;
    await assert.rejects(
      buildConfiguration({ ...options, scenario: "smoke", workspaceBank }),
      /controlled input alias shared.md: symlink crosses an ownership boundary/,
    );
  });
}
