// List outdent guard | list-fence | fence leaked out of its list item
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { FenceContainer } from "./container.ts";

interface Vector {
  name: string;
  lines: string[];
  container: boolean[];
}
const vectors: Vector[] = JSON.parse(
  readFileSync(new URL("./vectors/fence.json", import.meta.url), "utf8"),
);

test("matches every authoritative Go Container vector", () => {
  assert.ok(vectors.length >= 60, "need at least 60 Go snippets");
  for (const vector of vectors) {
    assert.equal(vector.lines.length, vector.container.length, vector.name);
    const fence = new FenceContainer();
    for (const [index, line] of vector.lines.entries()) {
      assert.equal(
        fence.step(line),
        vector.container[index],
        `${vector.name}: line ${index + 1}: ${JSON.stringify(line)}`,
      );
    }
  }
});

test("list-fence", () => {
  const fence = new FenceContainer();
  assert.equal(fence.step("1. step"), false);
  assert.equal(fence.step("    ```bash"), true);
  assert.equal(fence.step("    code"), true);
  assert.equal(
    fence.step("outside"),
    false,
    "fence leaked out of its list item",
  );
  assert.equal(fence.step("    ```"), false);
});

test("quote-ends-fence", () => {
  const fence = new FenceContainer();
  assert.equal(fence.step("> ```"), true);
  assert.equal(fence.step("> code"), true);
  assert.equal(fence.step("outside"), false, "fence leaked out of its quote");
});

test("deep-indent", () => {
  const fence = new FenceContainer();
  assert.equal(fence.step("    ```"), false);
  assert.equal(fence.step("1. step"), false);
  assert.equal(fence.step("       ```"), false);
  assert.equal(fence.step("      ```"), true);
});

test("tab-columns", () => {
  for (const indent of ["\t", " \t", "  \t", "   \t"]) {
    const fence = new FenceContainer();
    assert.equal(fence.step(`${indent}~~~`), false);
    assert.equal(fence.step("1. step"), false);
    assert.equal(fence.step(`${indent}~~~`), true);
    assert.equal(fence.step(`${indent}~~~`), true);
    assert.equal(fence.step(`${indent}outside`), false);
  }
  // Mid-line tabs without leading tabs do not disturb fence state.
  const midTab = new FenceContainer();
  assert.equal(midTab.step("plain\tline"), false);
  assert.equal(midTab.step("```text"), true);
  assert.equal(midTab.step("inside\twith\ttabs"), true);
  assert.equal(midTab.step("```"), true);
  assert.equal(midTab.step("after\tline"), false);
});

// Go TestContainerQuotedListFenceLiteralMarkers.
test("quoted-list fences preserve literal quote and fence markers", () => {
  for (const { name, lines, skip } of [
    {
      name: "multiline",
      lines: [
        "> - item",
        ">   ```",
        ">   > literal",
        ">   [example](fake.md)",
        ">   ```",
        "> [real](real.md)",
      ],
      skip: [false, true, true, true, true, false],
    },
    {
      name: "same-line",
      lines: [
        "> - ```",
        ">   > literal",
        ">   [example](fake.md)",
        ">   ```",
        "> [real](real.md)",
      ],
      skip: [true, true, true, true, false],
    },
    {
      name: "literal fence token",
      lines: [
        "> - ```",
        ">   > ```",
        ">   [example](fake.md)",
        ">   ```",
        "> [real](real.md)",
      ],
      skip: [true, true, true, true, false],
    },
    {
      name: "top-level literal fence token",
      lines: ["```", "> ```", "[example](fake.md)", "```", "[real](real.md)"],
      skip: [true, true, true, true, false],
    },
  ]) {
    const fence = new FenceContainer();
    assert.deepEqual(
      lines.map((line) => fence.step(line)),
      skip,
      name,
    );
  }
});
