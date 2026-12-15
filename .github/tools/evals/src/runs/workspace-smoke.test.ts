import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { openRoot } from "../storage/root.ts";
import { MaxEvidenceBytes } from "./reader.ts";
import {
  decodeWorkspaceSmoke,
  encodeWorkspaceSmoke,
  readWorkspaceSmoke,
  validateWorkspaceSelection,
  workspaceSha256,
} from "./workspace-smoke.ts";

const record = {
  version: 1,
  kind: "workspace-smoke",
  skill: "Git",
  scenario: "Smoke_2",
  providers: ["claude", "codex"],
  bank: ".github/evals/workspace/Git.md",
  bank_sha256:
    "af9ad44d49ba1d36a72d39db65243fbc88fce621bd6bcbd5e23becddb4cb5ed2",
  prompt_sha256:
    "8bdea1b94c5ffccddeb27a3e5c00c06d4ef924e4eb886f4c0ff2be33014ce4d0",
};

test("smoke evidence preserves case, requested subject order and full CRLF hashes", () => {
  for (const providers of [["claude"], ["codex"], ["claude", "codex"]]) {
    const bytes = encodeWorkspaceSmoke({
      skill: record.skill,
      scenario: record.scenario,
      providers,
      bank_sha256: workspaceSha256(Buffer.from("## Smoke_2\r\nPrompt\r\n")),
      prompt_sha256: workspaceSha256(Buffer.from("Run It\r\n")),
    });
    const expected = { ...record, providers };
    assert.deepEqual(JSON.parse(bytes.toString()), expected);
    assert.deepEqual(decodeWorkspaceSmoke(bytes), expected);
  }
});

test("decoder requires exactly one object with distinct known fields and version 1", () => {
  const json = JSON.stringify(record);
  for (const text of [
    '{"sk\\u0069ll":"Fake",' + json.slice(1),
    json + " {}",
    json + " nonsense",
    "[",
    "null",
    "[]",
    JSON.stringify({ ...record, unknown: 2 }),
    JSON.stringify({ ...record, kind: "cycle" }),
    JSON.stringify({ ...record, version: 2 }),
    json.replace('"version":1', '"version":1.00000000000000001'),
    ...Object.keys(record).map((key) =>
      JSON.stringify({ ...record, [key]: undefined }),
    ),
    ...Object.keys(record).map((key) =>
      JSON.stringify({ ...record, [key]: null }),
    ),
  ]) {
    assert.throws(
      () => decodeWorkspaceSmoke(Buffer.from(text)),
      /workspace-smoke/,
      text,
    );
  }
});

test("CLI selection, encoder and decoder refuse unsafe identifiers and reserved scenarios", () => {
  validateWorkspaceSelection("Git", "Smoke_2");
  for (const [skill, scenario] of [
    ["../Git", "smoke"],
    ["NUL", "smoke"],
    ["git\n", "smoke"],
    ...[
      "",
      ".",
      "..",
      "../outside",
      "a/b",
      "a\\b",
      ".hidden",
      "two.words",
      "key\n",
      "PRN",
      "lPt1",
      "packets",
      "PaCkEtS",
    ].map((key) => ["Git", key] as const),
  ] as const) {
    const invalid = {
      ...record,
      skill,
      scenario,
      bank: `.github/evals/workspace/${skill}.md`,
    };
    assert.throws(
      () => validateWorkspaceSelection(skill, scenario),
      /unsafe|reserved/,
    );
    assert.throws(() => encodeWorkspaceSmoke(invalid), /unsafe|reserved/);
    assert.throws(
      () => decodeWorkspaceSmoke(Buffer.from(JSON.stringify(invalid))),
      /unsafe|reserved/,
    );
  }
});

test("only ordered, unique and supported subjects can appear in the intended provider list", () => {
  for (const providers of [
    [],
    ["claude", "claude"],
    ["codex", "claude"],
    ["claude", "codex", "codex"],
    ["copilot"],
    ["antigravity"],
    ["Codex"],
    ["other"],
  ]) {
    const invalid = { ...record, providers };
    assert.throws(() => encodeWorkspaceSmoke(invalid), /provider/);
    assert.throws(
      () => decodeWorkspaceSmoke(Buffer.from(JSON.stringify(invalid))),
      /provider/,
    );
  }
  for (const providers of ["codex", [null], [["claude"]], [1]]) {
    const bytes = Buffer.from(JSON.stringify({ ...record, providers }));
    assert.throws(() => decodeWorkspaceSmoke(bytes), /provider/);
  }
});

test("the bank must exactly match the skill and both hashes must be lowercase SHA-256 hex", () => {
  for (const bank of [
    ".github/evals/workspace/git.md",
    ".github/evals/skills/Git.md",
    "../Git.md",
    ".github\\evals\\workspace\\Git.md",
  ]) {
    const bytes = Buffer.from(JSON.stringify({ ...record, bank }));
    assert.throws(() => decodeWorkspaceSmoke(bytes), /bank/);
  }
  for (const field of ["bank_sha256", "prompt_sha256"]) {
    for (const digest of [
      "a".repeat(63),
      "a".repeat(65),
      "A".repeat(64),
      "z".repeat(64),
      record.bank_sha256 + "\n",
    ]) {
      const invalid = { ...record, [field]: digest };
      assert.throws(() => encodeWorkspaceSmoke(invalid), /sha256/);
      assert.throws(
        () => decodeWorkspaceSmoke(Buffer.from(JSON.stringify(invalid))),
        /sha256/,
      );
    }
  }
});

test("only an absent smoke record yields null during bounded, rooted discovery", async (t) => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "workspace-smoke-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const root = await openRoot(directory);
  t.after(() => root.close());
  const file = path.join(directory, "workspace-smoke.json");
  assert.equal(await readWorkspaceSmoke(root), null);
  await fs.writeFile(file, JSON.stringify(record));
  assert.deepEqual(await readWorkspaceSmoke(root), record);
  await fs.writeFile(file, "{");
  await assert.rejects(readWorkspaceSmoke(root), /workspace-smoke/);
  await fs.truncate(file, MaxEvidenceBytes + 1);
  await assert.rejects(readWorkspaceSmoke(root), /byte limit/);
  await fs.rename(file, path.join(directory, "Workspace-Smoke.JSON"));
  await assert.rejects(readWorkspaceSmoke(root), /alias/);
  await fs.unlink(path.join(directory, "Workspace-Smoke.JSON"));
  await fs.mkdir(file);
  await assert.rejects(readWorkspaceSmoke(root), /regular file/);
});
