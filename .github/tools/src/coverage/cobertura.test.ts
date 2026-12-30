import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { serializeCobertura, toCobertura } from "./cobertura.ts";

test("Cobertura escapes filenames and derives totals from merged hits", () => {
  const xml = toCobertura(
    new Map([
      [
        ".github/tools/src/a&b.ts",
        {
          lines: new Map([
            [1, 3],
            [2, 0],
          ]),
          branches: new Map([
            ["1,0,0", 2],
            ["1,0,1", 0],
          ]),
        },
      ],
    ]),
  );
  assert.match(xml, /filename="\.github\/tools\/src\/a&amp;b.ts"/);
  assert.match(
    xml,
    /lines-covered="1" lines-valid="2" branches-covered="1" branches-valid="2"/,
  );
  assert.match(
    xml,
    /<line number="1" hits="3" branch="true" condition-coverage="50% \(1\/2\)"/,
  );
});

test("empty coverage has finite zero rates", () => {
  const xml = toCobertura(new Map());
  assert.match(xml, /line-rate="0.00000000" branch-rate="0.00000000"/);
  assert.doesNotMatch(xml, /NaN|Infinity/);
});

test("LCOV keeps the exact XML for ordered files, branches and escaped attributes", () => {
  const xml = toCobertura(
    new Map([
      [
        ".github/tools/src/z.ts",
        { lines: new Map([[6, 0]]), branches: new Map() },
      ],
      [
        ".github/tools/src/a&b'c.ts",
        {
          lines: new Map([
            [2, 0],
            [1, 3],
          ]),
          branches: new Map([
            ["1,0,0", 2],
            ["1,0,1", 0],
            ["1,0,2", 0],
          ]),
        },
      ],
    ]),
  );
  assert.match(xml, /filename="\.github\/tools\/src\/a&amp;b&apos;c\.ts"/);
  assert.match(xml, /condition-coverage="33% \(1\/3\)"/);
  // Captured from the LCOV writer before extraction, including the final LF.
  assert.equal(
    createHash("sha256").update(xml).digest("hex"),
    "e315cd1bece62af0eb82d2dfaf1acd585d2aeb584553e5dbf89c6bb244968b30",
  );
});

test("toCobertura indexes branches by canonical line key and preserves go-layout formatting", () => {
  const xml = toCobertura(
    new Map([
      [
        ".github/tools/src/multi.ts",
        {
          lines: new Map([
            [10, 4],
            [1, 0],
            [5, 2],
          ]),
          branches: new Map([
            ["5,0,0", 1],
            ["5,0,1", 2],
            ["10,0,0", 0],
            ["10,0,1", 0],
            // Non-canonical and orphan keys count toward file totals without matching line 1.
            ["01,0,0", 1],
            [",0,0", 1],
            ["99,0,0", 0],
          ]),
        },
      ],
    ]),
  );
  assert.match(
    xml,
    /lines-covered="2" lines-valid="3" branches-covered="4" branches-valid="7"/,
  );
  assert.match(xml, /<line number="1" hits="0" branch="false"\/>/);
  assert.match(
    xml,
    /<line number="5" hits="2" branch="true" condition-coverage="100% \(2\/2\)"\/>/,
  );
  assert.match(
    xml,
    /<line number="10" hits="4" branch="true" condition-coverage="0% \(0\/2\)"\/>/,
  );

  // Empty Go layout emits a blank line inside <packages> and keeps apostrophes unescaped in Go layout.
  const emptyGo = serializeCobertura(
    { timestamp: 0, lineCount: { covered: 0, valid: 0 }, packages: [] },
    "go",
  );
  assert.match(emptyGo, /  <packages>\n\n  <\/packages>/);

  const nonEmptyGo = serializeCobertura(
    {
      timestamp: 42,
      lineCount: { covered: 1, valid: 1 },
      packages: [
        {
          name: "pkg'name",
          lineCount: { covered: 1, valid: 1 },
          classes: [
            {
              name: "a'b.go",
              filename: "a'b.go",
              lineCount: { covered: 1, valid: 1 },
              methods: [
                {
                  name: "F'1",
                  lineCount: { covered: 1, valid: 1 },
                  lines: [{ number: 3, hits: 5 }],
                },
              ],
              lines: [{ number: 3, hits: 5 }],
            },
          ],
        },
      ],
    },
    "go",
    "hooks/go",
  );
  assert.match(nonEmptyGo, /<package name="pkg'name"/);
  assert.match(nonEmptyGo, /filename="hooks\/go\/a'b\.go"/);
  assert.match(nonEmptyGo, /<method name="F'1"/);
  assert.equal(
    nonEmptyGo,
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE coverage SYSTEM "http://cobertura.sourceforge.net/xml/coverage-04.dtd">',
      '<coverage line-rate="1.00000000" branch-rate="0.00000000" version="" timestamp="42" lines-covered="1" lines-valid="1" branches-covered="0" branches-valid="0" complexity="0">',
      "  <sources>",
      "    <source>.</source>",
      "  </sources>",
      "  <packages>",
      '    <package name="pkg\'name" line-rate="1.00000000" branch-rate="0" complexity="0"><classes>',
      '      <class name="a\'b.go" filename="hooks/go/a\'b.go" line-rate="1.00000000" branch-rate="0" complexity="0">',
      "        <methods>",
      '          <method name="F\'1" signature="" line-rate="1.00000000" branch-rate="0" complexity="0"><lines><line number="3" hits="5"/></lines></method>',
      "        </methods>",
      "        <lines>",
      '          <line number="3" hits="5"/>',
      "        </lines>",
      "      </class>",
      "    </classes></package>",
      "  </packages>",
      "</coverage>",
      "",
    ].join("\n"),
  );
});

test("toCobertura escapes all XML special characters and parses branch line keys at every boundary", () => {
  const xml = toCobertura(
    new Map([
      [
        '.github/tools/src/a&b"c<d>e\'f.ts',
        {
          lines: new Map([
            [0, 1],
            [9, 1],
            [10, 1],
            [19, 1],
            [9007199254740991, 1],
          ]),
          branches: new Map([
            ["0,0,0", 1],
            ["9,0,0", 1],
            ["10,0,0", 1],
            ["19,0,0", 1],
            ["9007199254740991,0,0", 1],
            // Comma-less canonical key matches line 9; non-canonical/malformed keys do not match any line.
            ["9", 0],
            ["9007199254740992,0,0", 1],
            ["1a,0,0", 1],
            ["1/,0,0", 1],
            ["1:,0,0", 1],
            ["/,0,0", 1],
            [":,0,0", 1],
            ["", 1],
            ["bad", 1],
          ]),
        },
      ],
    ]),
  );
  assert.match(
    xml,
    /filename="\.github\/tools\/src\/a&amp;b&quot;c&lt;d&gt;e&apos;f\.ts"/,
  );
  assert.match(
    xml,
    /<line number="0" hits="1" branch="true" condition-coverage="100% \(1\/1\)"\/>/,
  );
  assert.match(
    xml,
    /<line number="9" hits="1" branch="true" condition-coverage="50% \(1\/2\)"\/>/,
  );
  assert.match(
    xml,
    /<line number="10" hits="1" branch="true" condition-coverage="100% \(1\/1\)"\/>/,
  );
  assert.match(
    xml,
    /<line number="19" hits="1" branch="true" condition-coverage="100% \(1\/1\)"\/>/,
  );
  assert.match(
    xml,
    /<line number="9007199254740991" hits="1" branch="true" condition-coverage="100% \(1\/1\)"\/>/,
  );
});
