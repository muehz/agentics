import assert from "node:assert/strict";
import { test } from "node:test";
import { quotesMarkdown } from "./quote-match.ts";

const wrapped =
  "Do the references contain enough detail to execute the\r\n  workflow? Never publish.\n\nAsk **first**, then run `npm test`.\n- Keep `snake_case` and *.md files.\n- Stop.";

for (const [name, quote] of [
  ["exact text across a wrap", "execute the\r\n  workflow?"],
  ["a wrapped line quoted on one line", "to execute the workflow?"],
  ["one source line quoted across two", "Never\npublish."],
  ["dropped bold and code markers", "Ask first, then run npm test."],
  ["added bold markers", "**Never** publish."],
  ["half of a bold pair", "first**, then run npm test."],
  ["an exact marker", "`"],
] as const)
  test(`a citation matches ${name}`, () => {
    assert.ok(quotesMarkdown(wrapped, quote));
    assert.ok(quotesMarkdown(Buffer.from(wrapped), quote));
  });

for (const [name, quote] of [
  ["a changed word", "to execute the plan?"],
  ["a dropped word", "Never publish. first, then run"],
  ["elided text", "Do the references ... execute the workflow?"],
  ["changed case", "never publish."],
  ["changed punctuation", "execute the workflow. Never publish."],
  ["words joined across a wrap", "execute theworkflow?"],
  ["a dropped blank line", "Never publish. Ask first"],
  ["a dropped list marker", "npm test. Keep snake_case"],
  ["a dropped underscore", "Keep snakecase"],
  ["a dropped glob", "and .md files"],
  ["only markers", "****"],
  ["only whitespace the source lacks", "\n\n\n"],
] as const)
  test(`a citation rejects ${name}`, () => {
    assert.equal(quotesMarkdown(wrapped, quote), false);
  });

test("a quoted replacement character cannot match malformed bytes", () => {
  const malformed = Buffer.concat([
    Buffer.from("Ready "),
    Buffer.from([0xff]),
    Buffer.from("\nnow."),
  ]);
  assert.equal(quotesMarkdown(malformed, "Ready \ufffd now."), false);
  assert.equal(quotesMarkdown(malformed, "\ufffd"), false);
});
