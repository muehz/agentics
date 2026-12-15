// Backtick info guard | info-backtick | opened a fence that CommonMark does not open
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { FenceState } from "./state.ts";

interface Vector {
  name: string;
  lines: string[];
  state: { step: boolean; open: boolean }[];
  container: boolean[];
}
const vectors: Vector[] = JSON.parse(
  readFileSync(new URL("./vectors/fence.json", import.meta.url), "utf8"),
);

test("matches every authoritative Go State vector", () => {
  assert.ok(vectors.length >= 60, "need at least 60 Go snippets");
  assert.equal(
    new Set(vectors.map((vector) => vector.name)).size,
    vectors.length,
  );
  for (const vector of vectors) {
    assert.equal(vector.lines.length, vector.state.length, vector.name);
    assert.equal(vector.lines.length, vector.container.length, vector.name);
    const fence = new FenceState();
    assert.equal(fence.open(), false, `${vector.name}: initial state`);
    for (const [index, line] of vector.lines.entries()) {
      assert.deepEqual(
        { step: fence.step(line), open: fence.open() },
        vector.state[index],
        `${vector.name}: line ${index + 1}: ${JSON.stringify(line)}`,
      );
      assert.equal(typeof vector.container[index], "boolean", vector.name);
    }
  }
});

test("info-backtick", () => {
  const fence = new FenceState();
  assert.equal(
    fence.step("``` lang`code"),
    false,
    "opened a fence that CommonMark does not open",
  );
  assert.equal(fence.open(), false);
  assert.equal(fence.step("ordinary content"), false);
});

test("short-closer", () => {
  const fence = new FenceState();
  assert.equal(fence.step("````"), true);
  assert.equal(fence.step("```"), true);
  assert.equal(fence.open(), true, "short closer closed the fence");
  assert.equal(fence.step("`````"), true);
  assert.equal(fence.open(), false);
});

test("other-char-closer", () => {
  const fence = new FenceState();
  fence.step("```");
  assert.equal(fence.step("~~~~"), true);
  assert.equal(fence.open(), true, "different marker closed the fence");
});

test("four-spaces", () => {
  const fence = new FenceState();
  assert.equal(fence.step("    ```"), false, "four spaces opened a fence");
  assert.equal(fence.open(), false);
  assert.equal(fence.step("   ```"), true);
  assert.equal(fence.step("    ```"), true);
  assert.equal(fence.open(), true, "four spaces closed a fence");
});

test("tab-indent", () => {
  const fence = new FenceState();
  assert.equal(fence.step("\t```"), true);
  assert.equal(fence.open(), true);
  assert.equal(fence.step("\t```"), true);
  assert.equal(fence.open(), false);
});

test("trim-unicode", () => {
  const fence = new FenceState();
  assert.equal(fence.step("\u00a0```\u0085"), true);
  assert.equal(fence.open(), true);
  assert.equal(fence.step("```\u0085"), true);
  assert.equal(fence.open(), false);
  assert.equal(fence.step("\ufeff```"), false, "Go does not trim a BOM");
});
