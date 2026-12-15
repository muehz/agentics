import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { maxRawOutputBytes } from "../provider/redaction.ts";
import { MaxEvidenceBytes } from "../runs/reader.ts";
import { openRoot } from "../storage/root.ts";
import { bankSubScenarios } from "./bank.ts";
import { put } from "./testing/configuration.ts";
import { scratch } from "./testing/legacy.ts";
import { readWorkspaceBank, workspaceBankSource } from "./workspace-bank.ts";

const source = ".github/evals/workspace/git.md";
const canonical = ".github/evals/skills/git.md";
const empty = "Workspace:\n- **fixture:** `empty`";
const smoke = "## smoke\n" + empty;

async function checkout(t: TestContext) {
  const repo = await scratch(t);
  const root = await openRoot(repo);
  t.after(() => root.close());
  return { repo, root };
}

test("captures the workspace bank once with or without a conflicting canonical bank", async (t) => {
  const { repo, root } = await checkout(t);
  const bytes = Buffer.from(
    [
      "~~~md",
      "## smoke",
      "Workspace:",
      "### decoy",
      "~~~",
      "## smoke",
      "### café",
      "Workspace:",
      "- **fixture:** `evals/fixtures/git/example`",
      "~~~",
      "Artifacts:",
      "~~~",
      "###",
      "## Smoke",
      "### sibling",
      "Workspace:",
      "- **fixture:** `empty`",
      "Artifacts:",
    ].join("\r\n"),
  );
  put(repo, source, bytes);
  const opens = t.mock.method(root, "open");
  for (const count of [1, 2]) {
    if (count === 2) put(repo, canonical, smoke);
    const bank = await readWorkspaceBank(root, "git", "smoke");
    assert.equal(opens.mock.callCount(), count);
    assert.equal(bank.source, source);
    assert.equal(bank.skill, "git");
    assert.equal(bank.scenario, "smoke");
    assert.deepEqual(bank.bytes, bytes);
    assert.deepEqual(bank.declaration.fixture, {
      kind: "bundled",
      skill: "git",
      casePath: "example",
      identity: "evals/fixtures/git/example",
    });
    assert.deepEqual(bankSubScenarios(bank.bytes, bank.scenario), [
      "café",
      "(untitled)",
    ]);
  }
});

test("validates the skill before deriving a source path", () => {
  assert.equal(
    workspaceBankSource("Git_2"),
    ".github/evals/workspace/Git_2.md",
  );
  assert.throws(
    () => workspaceBankSource("../skills/git"),
    /unsafe skill identifier/,
  );
});

test("never falls back to a canonical bank", async (t) => {
  const { repo, root } = await checkout(t);
  put(repo, canonical, smoke);
  await assert.rejects(
    readWorkspaceBank(root, "git", "smoke"),
    /evals\/workspace\/git\.md: file does not exist/,
  );
});

test("rejects a case alias of the selected source", async (t) => {
  const { repo, root } = await checkout(t);
  put(repo, ".github/evals/workspace/Git.md", smoke);
  await assert.rejects(
    readWorkspaceBank(root, "git", "smoke"),
    /ambiguous case alias/,
  );
});

test("rejects a workspace directory aliased to the canonical directory", async (t) => {
  const { repo, root } = await checkout(t);
  put(repo, canonical, smoke);
  symlinkSync(
    join(repo, ".github/evals/skills"),
    join(repo, ".github/evals/workspace"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await assert.rejects(
    readWorkspaceBank(root, "git", "smoke"),
    /controlled input alias/,
  );
});

test("rejects banks exceeding the 16 MiB runner and evidence limit", async (t) => {
  assert.ok(MaxEvidenceBytes <= maxRawOutputBytes);
  const { repo, root } = await checkout(t);
  put(repo, source, Buffer.alloc((16 << 20) + 1));
  await assert.rejects(
    readWorkspaceBank(root, "git", "smoke"),
    /input exceeds 16777216-byte limit/,
  );
});

test("requires one valid Workspace declaration for the selected skill", async (t) => {
  const { repo, root } = await checkout(t);
  for (const [body, error] of [
    ["### case\n## sibling\n" + empty, /requires a Workspace:/],
    [empty + "\n### case\n" + empty, /duplicate Workspace list/],
    ["Workspace:", /empty Workspace list/],
    [
      "Workspace:\n- **fixture:** `evals/fixtures/other/example`",
      /belongs to skill "other", expected "git"/,
    ],
  ] as const) {
    put(repo, source, "## smoke\n" + body);
    await assert.rejects(readWorkspaceBank(root, "git", "smoke"), error, body);
  }
  put(repo, source, smoke);
  const bank = await readWorkspaceBank(root, "git", "smoke");
  assert.deepEqual(bank.declaration.fixture, {
    kind: "empty",
    identity: "empty",
  });
});

test("requires exactly one unfenced, case-sensitive heading without whitespace aliases", async (t) => {
  const { repo, root } = await checkout(t);
  for (const text of [
    "##  smoke\n" + empty,
    "## smoke\t\n" + empty,
    "## smoke\r\r\n" + empty,
    smoke + "\n## \u00a0smoke",
    smoke + "\n## smoke",
    "```md\n" + smoke + "\n```\n## Smoke\n" + empty,
    "## sibling\n" + empty,
  ]) {
    put(repo, source, text);
    await assert.rejects(
      readWorkspaceBank(root, "git", "smoke"),
      /exactly one.*## smoke/,
      text,
    );
  }
});

test("refuses even an empty Artifacts label anywhere in the selected section", async (t) => {
  const { repo, root } = await checkout(t);
  for (const body of [
    "Artifacts:\n" + empty,
    empty + "\n### later\n  Artifacts:\t",
  ]) {
    put(repo, source, "## smoke\n" + body);
    await assert.rejects(
      readWorkspaceBank(root, "git", "smoke"),
      /Artifacts:/,
      body,
    );
  }
});
