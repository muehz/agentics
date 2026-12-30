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
  ["half of a code span", "first, then run `npm"],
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

const literal =
  "Exclude `/docs/specs/**/temp/` and docs/**/draft.\nCall `f(**options)` or 2**3, then **stop** and run **`npm test`**.\n\n```js\n\ng(**rest)\n```\n\nPower is x ** y.";

for (const quote of [
  "Exclude `/docs/specs/**/temp/` and docs/**/draft. Call",
  "Exclude /docs/specs/**/temp/ and docs/**/draft. Call",
  "Call `f(**options)` or 2**3, then stop and run npm test.",
])
  test(`a citation keeps literal asterisks in ${quote}`, () => {
    assert.ok(quotesMarkdown(literal, quote));
  });

for (const quote of [
  "Exclude `/docs/specs//temp/`",
  "Exclude /docs/specs//temp/",
  "docs//draft",
  "Call f(options)",
  "or 23, then",
  "g(rest)",
  "is x  y.",
])
  test(`a citation rejects lost asterisks in ${quote}`, () => {
    assert.equal(quotesMarkdown(literal, quote), false);
  });

const substitution = "Run ``echo `whoami` now``\nonce.\n\n```sh\nX=`date`\n```";

for (const [quote, expected] of [
  ["Run ``echo `whoami` now`` once.", true],
  ["now once.", true],
  ["Run echo whoami now", false],
  ["Run `echo whoami now` once.", false],
  ["X=date", false],
] as const)
  test(`backticks inside code ${expected ? "allow" : "reject"} ${quote}`, () => {
    assert.equal(quotesMarkdown(substitution, quote), expected);
  });

test("a stray backtick does not turn later paragraphs into code", () => {
  assert.ok(quotesMarkdown("A stray ` mark.\n\n**Stop** `now`.", "Stop now."));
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
