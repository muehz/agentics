import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "./root.ts";

test("finds the nearest checkout marker and reports missing markers", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentics-root-"));
  try {
    const empty = join(dir, "empty");
    mkdirSync(empty);
    assert.equal(repoRoot(empty), "");
    mkdirSync(join(dir, ".claude-plugin"));
    writeFileSync(join(dir, ".claude-plugin", "plugin.json"), "{}");
    const nested = join(dir, "a", "b");
    mkdirSync(nested, { recursive: true });
    assert.equal(repoRoot(nested), dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
