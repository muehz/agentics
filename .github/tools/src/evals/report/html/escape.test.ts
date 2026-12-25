import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeByteString } from "../../encoding/byte-string.ts";
import { escapeHtmlBytes, escapeHtmlText } from "./escape.ts";

const text = (value: string): string =>
  escapeHtmlBytes(Buffer.from(value)).toString("utf8");

test("each of the seven table characters maps to its replacement", () => {
  assert.equal(text('"'), "&#34;");
  assert.equal(text("&"), "&amp;");
  assert.equal(text("'"), "&#39;");
  assert.equal(text("<"), "&lt;");
  assert.equal(text(">"), "&gt;");
  assert.equal(text("+"), "&#43;");
  assert.equal(
    [...escapeHtmlBytes(Buffer.from([0x00]))].join(","),
    "239,191,189",
  );
});

test("negative: a plus sign is escaped, as html/template does", () => {
  assert.equal(text("a+b"), "a&#43;b");
  assert.equal(text("1.2345675e+06"), "1.2345675e&#43;06");
  assert.equal(text("+3"), "&#43;3");
});

test("characters outside the table pass through untouched", () => {
  const controls = String.fromCodePoint(0x09, 0x0a, 0x5c, 0xa0, 0x2028, 0xfdd0);
  const sample = "plain text, ()[]{}=/ é 日本語 😀 " + controls;
  assert.equal(text(sample), sample);
  assert.equal(text("`"), "`");
});

test("negative: bytes that are not valid UTF-8 survive byte for byte", () => {
  const input = Buffer.from([0x61, 0xff, 0x62, 0xe2, 0x82, 0x3c, 0xc0, 0x80]);
  const out = escapeHtmlBytes(input);
  assert.deepEqual(
    [...out],
    [0x61, 0xff, 0x62, 0xe2, 0x82, 0x26, 0x6c, 0x74, 0x3b, 0xc0, 0x80],
  );
});

test("a replacement character in the input is kept, and only NUL is replaced", () => {
  const replacement = String.fromCodePoint(0xfffd);
  assert.equal(text(replacement), replacement);
  assert.equal(
    escapeHtmlBytes(Buffer.from("a\0b")).toString("utf8"),
    `a${replacement}b`,
  );
});

test("a Go string carrying byte markers escapes the table characters and restores the bytes", () => {
  const carried = decodeByteString(Buffer.from([0x3c, 0xff, 0x26, 0xfe, 0x22]));
  assert.deepEqual(
    [...escapeHtmlText(carried)],
    [
      0x26, 0x6c, 0x74, 0x3b, 0xff, 0x26, 0x61, 0x6d, 0x70, 0x3b, 0xfe, 0x26,
      0x23, 0x33, 0x34, 0x3b,
    ],
  );
});

test("an empty value escapes to nothing", () => {
  assert.equal(escapeHtmlBytes(new Uint8Array()).length, 0);
  assert.equal(escapeHtmlText("").length, 0);
});

test("a megabyte of escapable bytes escapes exactly and in bounded memory", () => {
  const size = 1 << 20;
  const input = Buffer.alloc(size, 0x22);
  const before = process.memoryUsage().rss;
  const out = escapeHtmlBytes(input);
  const growth = process.memoryUsage().rss - before;
  assert.equal(out.length, size * 5);
  assert.equal(out.toString("latin1"), "&#34;".repeat(size));
  // The output is 5 MiB. A buffer view per replacement cost about 150 MiB.
  assert.ok(growth < 64 * 1024 * 1024, `rss grew by ${growth} bytes`);
});

test("negative: replacements and plain runs interleave at the right offsets", () => {
  const input = Buffer.from([
    0x3c, 0x61, 0x61, 0x00, 0x26, 0x26, 0x62, 0xff, 0x27, 0x2b, 0x3e,
  ]);
  const expected = Buffer.concat([
    Buffer.from("&lt;aa"),
    Buffer.from([0xef, 0xbf, 0xbd]),
    Buffer.from("&amp;&amp;b"),
    Buffer.from([0xff]),
    Buffer.from("&#39;&#43;&gt;"),
  ]);
  assert.deepEqual(escapeHtmlBytes(input), expected);
});

test("escapeHtmlBytes returns plain Buffer inputs without copying and grows cleanly across batch boundaries", () => {
  const plain = Buffer.from("no escapable bytes here 0123456789 _-./: café 😀");
  const untouched = escapeHtmlBytes(plain);
  assert.equal(untouched, plain);

  // Interleave plain spans and dense escapable sequences across multiple growth steps.
  const dense = Buffer.concat([
    Buffer.from("a".repeat(250)),
    Buffer.from("<>&\"'+"),
    Buffer.from([0x00]),
    Buffer.from("b".repeat(512)),
    Buffer.from("\"\"&&<<>>++''"),
    Buffer.from([0x00, 0x00]),
  ]);
  const out = escapeHtmlBytes(dense);
  const expected = Buffer.concat([
    Buffer.from("a".repeat(250)),
    Buffer.from("&lt;&gt;&amp;&#34;&#39;&#43;\ufffd"),
    Buffer.from("b".repeat(512)),
    Buffer.from(
      "&#34;&#34;&amp;&amp;&lt;&lt;&gt;&gt;&#43;&#43;&#39;&#39;\ufffd\ufffd",
    ),
  ]);
  assert.deepEqual(out, expected);
});
