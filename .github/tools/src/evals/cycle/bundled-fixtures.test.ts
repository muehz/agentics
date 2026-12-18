import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  bundledFixturePath,
  bundledFixtureRoot,
  readBundledFixture,
} from "./bundled-fixtures.ts";

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

test("the bundled fixture root is the fixtures directory of this repository", () => {
  const expected = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "fixtures",
  );
  assert.equal(path.resolve(bundledFixtureRoot), path.resolve(expected));
  assert.ok(existsSync(bundledFixtureRoot));
});

// The forge bank's happy scenario byte-copies these two files. Changing them
// changes the scenario's inputs for every consumer, so the digests are pinned
// here and a change is a deliberate, reviewed one.
test("the forge fixtures keep the bytes Agentics committed", () => {
  const pinned: [string, string][] = [
    [
      "skills/issue-intake/SKILL.md",
      "b521ffe7454462f2473297b17a32120efc36a45f355b40bd9b38c4f4ffd25257",
    ],
    [
      "skills/issue-intake/references/intake.md",
      "e125ba9c52e66b90b9a813f4a3dcdc01303656107dfc3970139b1a26ed970a15",
    ],
  ];
  for (const [source, digest] of pinned) {
    const bytes = readBundledFixture("forge", source);
    assert.ok(bytes, source);
    assert.equal(sha256(bytes), digest, source);
  }
});

test("a fixture the engine does not ship reads as absent, not as an error", () => {
  assert.equal(
    readBundledFixture("forge", "skills/missing/SKILL.md"),
    undefined,
  );
  assert.equal(readBundledFixture("no-such-skill", "a.txt"), undefined);
});

test("the root argument selects another directory, and only that one is read", () => {
  const root = mkdtempSync(path.join(tmpdir(), "agentics-bundled-fixtures-"));
  try {
    assert.equal(readBundledFixture("alpha", "in.txt", root), undefined);
    mkdirSync(path.join(root, "alpha"));
    writeFileSync(path.join(root, "alpha", "in.txt"), "scratch\n");
    assert.equal(
      Buffer.from(readBundledFixture("alpha", "in.txt", root)!).toString(),
      "scratch\n",
    );
    // The shipped directory holds no such skill.
    assert.equal(readBundledFixture("alpha", "in.txt"), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a fixture is named by the evals/fixtures path Agentics banks use", () => {
  assert.equal(
    bundledFixturePath("forge", "skills/issue-intake/SKILL.md"),
    "evals/fixtures/forge/skills/issue-intake/SKILL.md",
  );
});
