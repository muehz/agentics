import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { computeRootDigest } from "../../digest/digest.ts";
import { fakeIo } from "../testing/fake-io.ts";
import { run } from "./digest.ts";

function checkout(): string {
  const root = mkdtempSync(join(tmpdir(), "agentics-digest-verb-"));
  for (const path of [
    ".claude-plugin",
    "skills/alpha",
    ".github/evals/skills",
    "nested",
  ])
    mkdirSync(join(root, path), { recursive: true });
  writeFileSync(join(root, ".claude-plugin/plugin.json"), "{}");
  writeFileSync(join(root, "skills/alpha/SKILL.md"), "skill\n");
  writeFileSync(join(root, ".github/evals/skills/alpha.md"), "bank\n");
  return root;
}

test("prints the content digest and discovers a checkout from io.cwd", async () => {
  const root = checkout();
  try {
    for (const argv of [
      ["--skill", "alpha", "--repo", root],
      ["--skill", "alpha"],
    ]) {
      const io = fakeIo({ cwd: join(root, "nested"), env: {} });
      assert.equal(await run(argv, io), 0);
      assert.equal(io.stdoutText, `${computeRootDigest(root, "alpha")}\n`);
      assert.equal(io.stderrText, "");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("requires the skill and refuses positional arguments before computing", async () => {
  for (const argv of [[], ["--skill", ""], ["--skill", "alpha", "extra"]]) {
    const io = fakeIo({ cwd: tmpdir(), env: {} });
    assert.equal(await run(argv, io), 2, "missing skill must not compute");
    assert.equal(io.stderrText, "evals digest: --skill is required\n");
    assert.equal(io.stdoutText, "");
  }
  const io = fakeIo({ cwd: tmpdir(), env: {} });
  assert.equal(await run(["--skill", "alpha"], io), 2);
  assert.equal(io.stderrText, "evals digest: no checkout found; pass --repo\n");
});

test("reports digest failures and preserves file-system diagnostics", async () => {
  const root = checkout();
  try {
    const invalid = fakeIo({ cwd: root, env: {} });
    assert.equal(await run(["--skill", "Bad_Name"], invalid), 1);
    assert.equal(
      invalid.stderrText,
      'evals digest: invalid skill name "Bad_Name"\n',
    );
    rmSync(join(root, ".github/evals/skills/alpha.md"));
    const missing = fakeIo({ cwd: root, env: {} });
    assert.equal(await run(["--skill", "alpha"], missing), 1);
    let expected = "";
    try {
      computeRootDigest(root, "alpha");
    } catch (error) {
      expected = (error as Error).message;
    }
    assert.match(expected, /\.github\/evals\/skills\/alpha\.md/);
    assert.equal(missing.stderrText, `evals digest: ${expected}\n`);
    assert.equal(missing.stdoutText, "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("routes flag errors and help to the Go-compatible streams", async () => {
  const io = fakeIo({ cwd: tmpdir(), env: {} });
  assert.equal(await run(["--bogus"], io), 2);
  assert.match(
    io.stderrText,
    /^flag provided but not defined: -bogus\nUsage of evals digest:\n/,
  );
  assert.equal(io.stdoutText, "");
  const help = fakeIo({ cwd: tmpdir(), env: {} });
  assert.equal(await run(["-h"], help), 0);
  assert.equal(
    help.stdoutText,
    io.stderrText.slice(io.stderrText.indexOf("Usage of")),
  );
  assert.equal(help.stderrText, "");
});
