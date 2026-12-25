import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  decodeScannedString,
  decodeString,
  quoteCharacter,
  runeAt,
  scanLiteral,
  scanNumber,
  scanString,
  scanStringFast,
  UnpairedSurrogateError,
  wholeInput,
  type Window,
} from "./json-lex.ts";

function invalid(message: string): never {
  throw new Error(message);
}

const truncated = () => invalid("unexpected EOF");

test("replays the Go scalar vectors", () => {
  const vectors = JSON.parse(
    readFileSync(new URL("./vectors/json-read.json", import.meta.url), "utf8"),
  ) as {
    name: string;
    base64?: string;
    expected: string | null;
    value?: string;
  }[];
  let replayed = 0;
  for (const { name, base64, expected, value } of vectors) {
    // Generated nesting vectors start with containers, and string-byte-22 has
    // a valid first string followed by an unterminated second token.
    if (base64 === undefined || name === "string-byte-22") continue;
    const bytes = Buffer.from(base64, "base64");
    const first = /^[\t\n\r ]*(["0-9tfn-])/.exec(bytes.toString("latin1"));
    if (
      first === null ||
      (expected !== null &&
        !/(?: in string|^unexpected EOF| in numeric literal| in literal (?:true|false|null) \(expecting '[a-z]'\))$/.test(
          expected,
        ))
    )
      continue;
    const start = first[0].length - 1;
    const window = wholeInput(bytes);
    const invalidAt = (offset: number, context: string) =>
      invalid("invalid character " + quoteCharacter(bytes, offset) + context);
    const scan = () => {
      if (first[1] === '"')
        return scanString(bytes, start, window, truncated, invalid);
      if (/^[tfn]$/.test(first[1]!)) {
        const literal = scanLiteral(bytes, start, window, truncated, invalidAt);
        assert.ok(literal, name);
        return start + literal[0].length;
      }
      return scanNumber(bytes, start, window, truncated, (offset) =>
        invalidAt(offset, " in numeric literal"),
      );
    };
    if (expected === null) {
      const end = scan();
      assert.equal(end, bytes.length, name);
      if (first[1] === '"')
        assert.equal(decodeString(bytes, start, end), value, name);
    } else assert.throws(scan, { message: expected }, name);
    replayed++;
  }
  assert.ok(replayed >= 500, "replayed " + replayed + " vectors");
});

test("wholeInput exposes every byte without refilling", () => {
  const bytes = Buffer.from("abc");
  const window = wholeInput(bytes);
  assert.equal(window.limit(), 3);
  window.need(3);
  assert.equal(window.limit(), 3);
});

test("quoteCharacter quotes Go runes and malformed bytes", () => {
  const bytes = Buffer.concat([Buffer.from("x'\"\n€"), Buffer.from([0xff])]);
  assert.equal(quoteCharacter(bytes, 1), "'\\''");
  assert.equal(quoteCharacter(bytes, 2), "'\"'");
  assert.equal(quoteCharacter(bytes, 3), "'\\n'");
  assert.equal(quoteCharacter(bytes, 4), "'€'");
  assert.equal(quoteCharacter(bytes, 4, 6), "'\\xe2'");
  assert.equal(quoteCharacter(bytes, 7), "'\\xff'");
});

test("runeAt decodes whole UTF-8 runes within the limit", () => {
  const bytes = Buffer.from("Aé€😀");
  assert.deepEqual(runeAt(bytes, 0), { text: "A", size: 1 });
  assert.deepEqual(runeAt(bytes, 1), { text: "é", size: 2 });
  assert.deepEqual(runeAt(bytes, 3), { text: "€", size: 3 });
  assert.deepEqual(runeAt(bytes, 6), { text: "😀", size: 4 });
  assert.equal(runeAt(bytes, 6, bytes.length - 1), null);
  for (const invalidBytes of [[0xc0], [0xc1], [0xf5], [0xed, 0xa0, 0x80]])
    assert.equal(runeAt(Buffer.from(invalidBytes), 0), null);
});

test("an incomplete rune at the window's end makes the scanner read more first", () => {
  const bytes = Buffer.from('"€"');
  const requests: number[] = [];
  let limit = 2;
  const window: Window = {
    limit: () => limit,
    need(offset) {
      requests.push(offset);
      limit = Math.max(limit, offset + 1);
    },
  };
  assert.equal(scanString(bytes, 0, window, truncated, invalid), 5);
  assert.deepEqual(requests, [1, 2, 3, 4]);
});

test("an invalid escape quotes only the bytes the window holds", () => {
  const bytes = Buffer.from('"\\u0x"}');
  for (const [limit, quoted] of [
    [5, "\\u0x"],
    [6, '\\u0x"'],
    [7, '\\u0x"}'],
  ] as const) {
    const window: Window = {
      limit: () => limit,
      need(offset) {
        assert.ok(offset < limit);
      },
    };
    assert.throws(() => scanString(bytes, 0, window, truncated, invalid), {
      message: "invalid escape sequence " + "`" + quoted + "`" + " in string",
    });
  }
});

test("decodeString replaces invalid bytes and lone escaped surrogates", () => {
  for (const [bytes, expected] of [
    [Buffer.from([0x22, 0xe2, 0x82, 0x22]), "\ufffd\ufffd"],
    [Buffer.from('"\\ud800x\\udc00"'), "\ufffdx\ufffd"],
    [Buffer.from('"\\ud800\\udc80"'), "\u{10080}"],
    [
      Buffer.concat([
        Buffer.from('"a'),
        Buffer.from([0xe2, 0x82]),
        Buffer.from('\\nb"'),
      ]),
      "a\ufffd\ufffd\nb",
    ],
  ] as const) {
    assert.equal(decodeString(bytes, 0, bytes.length), expected);
  }
});

test("negative: scanStringFast and decodeScannedString reject unpaired surrogates when requested", () => {
  const decode = (bytes: Buffer, rejectUnpaired: boolean) => {
    const flags = { hasEscape: false, hasNonAscii: false };
    const end = scanStringFast(bytes, 0, truncated, invalid, flags);
    assert.equal(end, bytes.length);
    return decodeScannedString(
      bytes,
      0,
      end,
      flags.hasEscape,
      flags.hasNonAscii,
      rejectUnpaired,
    );
  };
  // Pure ASCII fast path, valid UTF-8 non-ASCII fast path, valid surrogate pair.
  assert.equal(decode(Buffer.from('"plain-ascii"'), true), "plain-ascii");
  assert.equal(decode(Buffer.from('"café 😀"'), true), "café 😀");
  assert.equal(decode(Buffer.from('"\\u003c\\ud83d\\ude00"'), true), "<😀");

  // Unpaired high, low, reversed, and high-followed-by-pair surrogates fail when strict.
  for (const bad of [
    '"\\ud800"',
    '"\\udc00"',
    '"\\ud800x"',
    '"\\udc00\\ud800"',
    '"\\ud800\\ud83d\\ude00"',
  ]) {
    assert.throws(
      () => decode(Buffer.from(bad), true),
      UnpairedSurrogateError,
      bad,
    );
  }
  assert.equal(
    decode(Buffer.from('"\\ud800\\ud83d\\ude00"'), false),
    "\ufffd😀",
  );
});
