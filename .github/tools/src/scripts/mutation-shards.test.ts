import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  balanceFileShards,
  baseAreaSources,
  parseStrykerShard,
  STRYKER_SHARDS,
  strykerShardArea,
  strykerShardFiles,
  strykerShardsFor,
} from "./mutation-shards.ts";

const ROOT = path.resolve(import.meta.dirname, "../../../..");

function lines(root: string, file: string): number {
  return fs.readFileSync(path.join(root, file), "utf8").split("\n").length;
}

test("parseStrykerShard resolves valid shard targets and rejects out-of-range numbers", () => {
  for (const [prefix, spec] of Object.entries(STRYKER_SHARDS)) {
    for (let n = 1; n <= spec.shards; n++) {
      assert.deepEqual(parseStrykerShard(`${prefix}-${n}`), {
        prefix,
        spec,
        index: n - 1,
      });
    }
    for (const bad of [
      `${prefix}-0`,
      `${prefix}-01`,
      `${prefix}-${spec.shards + 1}`,
    ]) {
      assert.throws(
        () => parseStrykerShard(bad),
        new RegExp(`unknown shard ${bad}; expected 1\\.\\.${spec.shards}`),
      );
    }
  }
  for (const unsharded of [
    "tools-rest",
    "release-rest",
    ".github/tools/src/conformance",
    "x/tools-rest-1",
    "tools-rest-1-extra",
    "evals-bank",
    "other-1",
  ]) {
    assert.equal(parseStrykerShard(unsharded), undefined, unsharded);
  }
});

test("balanceFileShards assigns largest line-count files first with alphabetical and shard-index tie-breaking", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "balance-shards-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // Make a.ts and b.ts tie on line count while c.ts is fewer lines with many
  // more bytes so character-length splitting would reorder the assignment.
  fs.writeFileSync(path.join(dir, "a.ts"), "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n");
  fs.writeFileSync(path.join(dir, "b.ts"), "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n");
  fs.writeFileSync(
    path.join(dir, "c.ts"),
    `${"x".repeat(200)}\n${"y".repeat(200)}\n`,
  );
  fs.writeFileSync(path.join(dir, "d.ts"), "1\n2\n");
  assert.deepEqual(
    balanceFileShards(["d.ts", "b.ts", "c.ts", "a.ts"], 2, dir),
    [
      ["a.ts", "c.ts"],
      ["b.ts", "d.ts"],
    ],
  );
  assert.deepEqual(
    balanceFileShards(["a.ts", "b.ts", "c.ts", "d.ts"], 2, dir),
    [
      ["a.ts", "c.ts"],
      ["b.ts", "d.ts"],
    ],
  );
});

test("each sharded TypeScript area partitions its base sources exactly once and stays line-balanced", () => {
  for (const [prefix, spec] of Object.entries(STRYKER_SHARDS)) {
    const all = baseAreaSources(spec);
    const shards = strykerShardsFor(prefix);
    assert.equal(shards.length, spec.shards, prefix);
    for (let i = 0; i < spec.shards; i++) {
      const target = `${prefix}-${i + 1}`;
      assert.ok(shards[i]!.length > 0, target);
      assert.deepEqual(strykerShardFiles(target), shards[i], target);
      for (const file of shards[i]!) {
        assert.equal(strykerShardArea(file), target, file);
      }
    }
    assert.deepEqual(shards.flat().sort(), all, prefix);
    const sizes = shards.map((shard) =>
      shard.reduce((sum, file) => sum + lines(ROOT, file), 0),
    );
    const largest = Math.max(...all.map((file) => lines(ROOT, file)));
    assert.ok(
      Math.max(...sizes) - Math.min(...sizes) <= largest,
      `${prefix} unbalanced shards: ${sizes.join(", ")}`,
    );
  }
});

test("strykerShardArea returns undefined for commands, unknown, and excluded files", () => {
  assert.equal(
    strykerShardArea(".github/tools/src/release/commands/pack.ts"),
    undefined,
  );
  assert.equal(
    strykerShardArea(".github/tools/src/scripts/does-not-exist.ts"),
    undefined,
  );
  assert.equal(
    strykerShardArea(".github/tools/src/scripts/mutation-config.ts"),
    undefined,
  );
  assert.throws(
    () => strykerShardsFor("unknown"),
    /unknown sharded area unknown/,
  );
  assert.throws(
    () => strykerShardFiles("tools-rest"),
    /unknown sharded area tools-rest/,
  );
});

test("line endings do not move files across shards and a new file lands in exactly one shard", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stryker-shards-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const spec = STRYKER_SHARDS["release-rest"]!;
  const origFiles = baseAreaSources(spec);
  for (const rel of origFiles) {
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(
      dest,
      fs.readFileSync(path.join(ROOT, rel), "utf8").replace(/\r?\n/g, "\r\n"),
    );
  }
  assert.deepEqual(
    strykerShardsFor("release-rest", dir),
    strykerShardsFor("release-rest"),
  );
  const added = ".github/tools/src/release/added.ts";
  fs.writeFileSync(path.join(dir, added), "export const x = 1;\n");
  fs.writeFileSync(
    path.join(dir, ".github/tools/src/release/added.test.ts"),
    "export {};\n",
  );
  const after = strykerShardsFor("release-rest", dir);
  assert.equal(
    after.filter((shard) => shard.includes(added)).length,
    1,
    "new production file must land in exactly one shard",
  );
  assert.deepEqual(after.flat().sort(), [...origFiles, added].sort());
  assert.equal(
    balanceFileShards([], 2, dir).every((shard) => shard.length === 0),
    true,
  );
  assert.throws(() => strykerShardFiles("conformance-1", dir), /has no files/);
});
