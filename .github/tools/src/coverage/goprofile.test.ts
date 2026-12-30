import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import type { TestContext } from "node:test";
import {
  convertGoProfile,
  parseGoProfile,
  sourceFunctions,
} from "./goprofile.ts";

const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const fixture = (name: string) =>
  fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
function summary(xml: string) {
  const root = /<coverage\b[^>]*>/.exec(xml)![0];
  const counts = [
    "lines-covered",
    "lines-valid",
    "branches-covered",
    "branches-valid",
  ].map((name) => Number(new RegExp(`${name}="(\\d+)"`).exec(root)![1]));
  const files = new Map<string, Set<number>>();
  for (const match of xml.matchAll(
    /<class\b[^>]*filename="([^"]+)"[^>]*>([\s\S]*?)<\/class>/g,
  )) {
    const lines = files.get(match[1]!) ?? new Set<number>();
    for (const line of match[2]!.matchAll(
      /<line\b[^>]*number="(\d+)"[^>]*hits="(\d+)"/g,
    ))
      if (Number(line[2]) > 0) lines.add(Number(line[1]));
    files.set(match[1]!, lines);
  }
  return { counts, files };
}

// The profile and the reference report are pinned against these frozen copies
// of the profiled sources, so the live production sources must not be read. The
// go.mod is written at run time because a checked-in one outside hooks/go
// fails the area-go-module-set conformance rule.
test("sample profile matches the pinned reference report's counts and covered lines", (t) => {
  const root = mkdtempSync(join(tmpdir(), "agentics-goprofile-sample-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(fixture("hooks-sample-src"), root, { recursive: true });
  writeFileSync(
    join(root, "hooks", "go", "go.mod"),
    "module github.com/muehz/agentics/hooks/go\n\ngo 1.27.4\n",
  );
  const profile = readFileSync(fixture("hooks-sample.out"), "utf8");
  const reference = readFileSync(fixture("hooks-sample.reference.xml"), "utf8");
  const expected = summary(reference);
  const repositoryFiles = new Map(
    [...expected.files].map(([file, lines]) => [`hooks/go/${file}`, lines]),
  );
  assert.deepEqual(
    summary(
      convertGoProfile(profile, {
        module: "hooks/go",
        sourceRoot: root,
      }),
    ),
    { counts: expected.counts, files: repositoryFiles },
  );
  assert.ok(!reference.includes("Users"));
  assert.match(reference, /timestamp="0"/);
});

test("all profile modes parse and invalid ranges report their line", () => {
  for (const mode of ["set", "count", "atomic"]) {
    const parsed = parseGoProfile(
      `mode: ${mode}\nexample.test/p/a.go:2.1,2.9 1 3\n`,
      "mode.out",
    );
    assert.equal(parsed.mode, mode);
    assert.equal(parsed.files.get("example.test/p/a.go")![0]!.count, 3);
  }
  assert.throws(
    () =>
      parseGoProfile(
        "mode: count\nexample.test/p/a.go:3.9,2.1 1 3\n",
        "broken.out",
      ),
    /broken\.out:2:.*range/,
  );
  assert.throws(
    () => parseGoProfile("mode: bogus\n", "broken.out"),
    /broken\.out:1:.*mode/,
  );
  assert.throws(
    () => parseGoProfile("mode: count\nnot a block\n", "broken.out"),
    /broken\.out:2:/,
  );
});

const source = `package sample
var excluded = struct{ F func() int }{F: func() int { return 9 }}; func First() int { return 1 }; func Second() int { return 2 }
var Direct = func() int { return 3 }
var Grouped = (func() int { return 4 })
func Outer() int { local := func() int { return 5 }; return local() }
`;

function synthetic(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "agentics-goprofile-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const module = join(root, "module");
  mkdirSync(module);
  writeFileSync(
    join(module, "go.mod"),
    "module example.test/sample\n\ngo 1.27.3\n",
  );
  writeFileSync(join(module, "sample.go"), source);
  const second = source.split("\n")[1]!;
  const block = (line: number, needle: string, count: number) => {
    const text = source.split("\n")[line - 1]!;
    const start = text.indexOf(needle) + 1;
    return `example.test/sample/sample.go:${line}.${start},${line}.${start + needle.length} 1 ${count}`;
  };
  const profile =
    "mode: count\n" +
    [
      block(2, "return 9", 7),
      block(2, "return 1", 1),
      block(2, "return 2", 0),
      block(3, "return 3", 1),
      block(4, "return 4", 9),
      block(5, "return 5", 2),
    ].join("\n") +
    "\n";
  assert.ok(second.includes("func Second"));
  return { root, module, profile };
}

test("source positions exclude nested initializers and retain separate same-line functions", (t) => {
  const f = synthetic(t);
  const xml = convertGoProfile(f.profile, {
    module: "module",
    sourceRoot: f.root,
  });
  const report = summary(xml);
  // The report holds four methods: First, Second, Direct and Outer.
  assert.deepEqual(report.counts, [3, 4, 0, 0]);
  assert.deepEqual(
    report.files,
    new Map([["module/sample.go", new Set([2, 3, 5])]]),
  );
  assert.match(xml, /name="First"/);
  assert.match(xml, /name="Second"/);
  assert.ok(!xml.includes('name="excluded"'));
  assert.ok(!xml.includes('name="Grouped"'));
});

test("scanner ignores braces in literals/comments and uses byte columns", () => {
  const input =
    'package x\n/* Ω { */ func F[T any](x T) string { _ = `}`; _ = "{\\"}"; _ = \'{\'; return "x" }\n';
  const found = sourceFunctions(input, "test.go");
  assert.equal(found.length, 1);
  assert.equal(found[0]!.name, "F");
  assert.equal(found[0]!.start.column, Buffer.byteLength("/* Ω { */ ") + 1);
  assert.throws(
    () => sourceFunctions("package x\nfunc F() {", "bad.go"),
    /bad\.go.*unclosed/,
  );
});

test("goprofile CLI accepts explicit repository root and defaults it to cwd", (t) => {
  const f = synthetic(t);
  const profile = join(f.root, "profile.out"),
    output = join(f.root, "coverage.xml");
  writeFileSync(profile, f.profile);
  for (const extra of [["--source-root", f.root], []]) {
    const result = spawnSync(
      process.execPath,
      [
        resolve(repo, ".github/tools/src/coverage/cli.ts"),
        "goprofile",
        "--module",
        "module",
        "--profile",
        profile,
        ...extra,
        "--out",
        output,
      ],
      { cwd: f.root, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(summary(readFileSync(output, "utf8")), {
      counts: [3, 4, 0, 0],
      files: new Map([["module/sample.go", new Set([2, 3, 5])]]),
    });
  }
  writeFileSync(
    profile,
    "mode: set\nexample.test/sample/sample.go:5.9,2.1 1 1\n",
  );
  const result = spawnSync(
    process.execPath,
    [
      resolve(repo, ".github/tools/src/coverage/cli.ts"),
      "goprofile",
      "--module",
      "module",
      "--profile",
      profile,
      "--out",
      output,
    ],
    { cwd: f.root, encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /profile\.out:2:.*range/);
});

test("duplicate -coverpkg blocks merge identically across set, count, and atomic modes including >2^31 counts", (t) => {
  const f = synthetic(t);
  const srcLine = source.split("\n")[1]!;
  const needle = "return 1";
  const col = srcLine.indexOf(needle) + 1;
  const range = `example.test/sample/sample.go:2.${col},2.${col + needle.length}`;

  // Test >2^31-1 safe integers in set mode (0x80000000 | 0x100000001 = 0x180000001 = 6442450945).
  const setDup = [
    "mode: set",
    `${range} 1 2147483648`,
    `${range} 1 0`,
    `${range} 1 4294967297`,
    "",
  ].join("\n");
  const setSingle = `mode: set\n${range} 1 6442450945\n`;
  const setDupXml = convertGoProfile(
    setDup,
    { module: "module", sourceRoot: f.root },
    0,
  );
  const setSingleXml = convertGoProfile(
    setSingle,
    { module: "module", sourceRoot: f.root },
    0,
  );
  assert.equal(setDupXml, setSingleXml);
  assert.match(setDupXml, /<line number="2" hits="6442450945"\/>/);

  // Test count and atomic modes sum duplicates identically to pre-summed single blocks.
  for (const mode of ["count", "atomic"] as const) {
    const dup = [
      `mode: ${mode}`,
      `${range} 1 3`,
      `${range} 1 0`,
      `${range} 1 7`,
      "",
    ].join("\n");
    const single = `mode: ${mode}\n${range} 1 10\n`;
    const dupXml = convertGoProfile(
      dup,
      { module: "module", sourceRoot: f.root },
      0,
    );
    const singleXml = convertGoProfile(
      single,
      { module: "module", sourceRoot: f.root },
      0,
    );
    assert.equal(dupXml, singleXml);
    assert.match(dupXml, /<line number="2" hits="10"\/>/);
  }
});

test("parseGoProfile handles CRLF, colon filenames, same-line blocks, overflow lines, and exact error lines", () => {
  const crlf =
    "mode: count\r\nC:/work/a.go:2.1,2.8 1 2\r\nC:/work/a.go:2.10,2.20 1 5\r\nC:/work/a.go:70000.1,70000.9 1 1\r\n";
  const parsed = parseGoProfile(crlf, "win.out");
  assert.equal(parsed.mode, "count");
  assert.equal(parsed.files.get("C:/work/a.go")!.length, 3);

  // Unsafe integer (> MAX_SAFE_INTEGER) reports "invalid coverage integer".
  assert.throws(
    () =>
      parseGoProfile(
        "mode: count\nexample.test/p/a.go:1.1,1.2 1 9007199254740992\n",
        "big.out",
      ),
    /big\.out:2: invalid coverage integer/,
  );
  assert.throws(
    () =>
      parseGoProfile(
        "mode: count\nexample.test/p/a.go:1.1,1.2 9007199254740992 1\n",
        "bigstmt.out",
      ),
    /bigstmt\.out:2: invalid coverage integer/,
  );
  // Empty line in the middle reports the exact line number.
  assert.throws(
    () =>
      parseGoProfile(
        "mode: set\nexample.test/p/a.go:1.1,1.2 1 1\n\nexample.test/p/a.go:2.1,2.2 1 1\n",
        "gap.out",
      ),
    /gap\.out:3: invalid coverage block/,
  );
  // Zero line/column reports "invalid coverage range".
  assert.throws(
    () =>
      parseGoProfile("mode: set\nexample.test/p/a.go:0.1,1.2 1 1\n", "z.out"),
    /z\.out:2: invalid coverage range/,
  );
  // Empty filename before colon reports "invalid coverage block".
  assert.throws(
    () => parseGoProfile("mode: set\n:1.1,1.2 1 1\n", "empty.out"),
    /empty\.out:2: invalid coverage block/,
  );
  // Mode-only profile with trailing whitespace parses cleanly to empty map.
  const empty = parseGoProfile("mode: atomic   \r\n\n", "empty.out");
  assert.equal(empty.mode, "atomic");
  assert.equal(empty.files.size, 0);
});

test("convertGoProfile keeps the blocks of a crowded source line apart", (t) => {
  const root = mkdtempSync(join(tmpdir(), "agentics-goprofile-crowded-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mod = join(root, "mod");
  mkdirSync(mod);
  writeFileSync(join(mod, "go.mod"), "module example.test/one\n\ngo 1.27.3\n");
  // Every function is on line 1 and has one block, counted 1, 2, 3 and so on.
  let line = "package one";
  const rows: string[] = [];
  for (let i = 1; i <= 60; i++) {
    line += `; func F${i}() `;
    rows.push(
      `example.test/one/one.go:1.${line.length + 1},1.${line.length + 13} 1 ${i}`,
    );
    line += "{ return 1 }";
  }
  writeFileSync(join(mod, "one.go"), `${line}\n`);
  const profile = ["mode: count", ...rows, ...rows.toReversed(), ""].join("\n");
  const xml = convertGoProfile(profile, { module: "mod", sourceRoot: root }, 0);
  const hits = [
    ...xml.matchAll(/<method name="F(\d+)"[\s\S]*?<line number="1" hits="(\d+)"/g),
  ].map((match) => [Number(match[1]), Number(match[2])]);
  assert.deepEqual(
    hits,
    rows.map((_, index) => [index + 1, 2 * (index + 1)]),
  );
});

// Deduplication never changes the report, so only its cost can show that a
// crowded line stopped scanning every earlier block. The same number of blocks
// on separate lines gives the reference time on the same machine.
test("blocks on one source line cost about as much as blocks on separate lines", (t) => {
  const root = mkdtempSync(join(tmpdir(), "agentics-goprofile-scaling-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mod = join(root, "mod");
  mkdirSync(mod);
  writeFileSync(join(mod, "go.mod"), "module example.test/one\n\ngo 1.27.3\n");
  writeFileSync(join(mod, "one.go"), "package one\n");
  const blocks = 20_000;
  const profile = (range: (index: number) => string) => {
    const rows = Array.from(
      { length: blocks },
      (_, index) => `example.test/one/one.go:${range(index)} 1 1`,
    );
    return ["mode: count", ...rows, ...rows, ""].join("\n");
  };
  const fastest = (text: string) => {
    let best = Infinity;
    for (let run = 0; run < 3; run++) {
      const start = performance.now();
      convertGoProfile(text, { module: "mod", sourceRoot: root }, 0);
      best = Math.min(best, performance.now() - start);
    }
    return best;
  };
  const separate = fastest(profile((i) => `${i + 1}.1,${i + 1}.9`));
  const crowded = fastest(profile((i) => `1.${i + 1},1.${i + 2}`));
  t.diagnostic(`separate ${separate.toFixed(1)} ms, one line ${crowded.toFixed(1)} ms`);
  assert.ok(
    crowded < 20 * separate,
    `one line took ${crowded} ms, separate lines ${separate} ms`,
  );
});

test("convertGoProfile deduplicates blocks with line numbers >= 65536", (t) => {
  const root = mkdtempSync(join(tmpdir(), "agentics-goprofile-bigline-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mod = join(root, "mod");
  mkdirSync(mod);
  writeFileSync(join(mod, "go.mod"), "module example.test/big\n\ngo 1.27.3\n");
  const padding = "\n".repeat(65538);
  writeFileSync(
    join(mod, "big.go"),
    `package big${padding}func High() int { return 1 }\n`,
  );
  const line = 65539;
  const dup = [
    "mode: count",
    `example.test/big/big.go:${line}.19,${line}.27 1 2`,
    `example.test/big/big.go:${line}.19,${line}.27 1 4`,
    "",
  ].join("\n");
  const xml = convertGoProfile(dup, { module: "mod", sourceRoot: root }, 0);
  assert.match(xml, new RegExp(`<line number="${line}" hits="6"/>`));
});

test("scanner computes exact UTF-8 byte columns across 2-byte, 3-byte, and 4-byte astral characters", () => {
  const prefix1 = "/* Ω 中 🚀 */ ";
  const prefix2 = 'var s = "🚀\\"中"; var r = `Ω\n🚀`; ';
  const input = [
    "package utf8test",
    `${prefix1}func Φω(α int) int { return α }`,
    `${prefix2}func 函数() string { return "🚀" } // 🚀`,
    "",
  ].join("\n");
  const found = sourceFunctions(input, "utf8.go");
  assert.deepEqual(
    found.map((fn) => fn.name),
    ["Φω", "函数"],
  );
  assert.equal(found[0]!.start.line, 2);
  assert.equal(found[0]!.start.column, Buffer.byteLength(prefix1) + 1);
  // Line 3 starts after the newline inside the raw string literal, so line 4 holds `func 函数`.
  assert.equal(found[1]!.start.line, 4);
  assert.equal(found[1]!.start.column, Buffer.byteLength("🚀`; ") + 1);
  assert.throws(
    () => sourceFunctions("package x\n/* unclosed", "bad.go"),
    /bad\.go: unclosed block comment/,
  );
  assert.throws(
    () => sourceFunctions('package x\nvar s = "unclosed', "bad.go"),
    /bad\.go: unclosed literal/,
  );
  assert.throws(
    () => sourceFunctions("package x\nfunc F() {]", "bad.go"),
    /bad\.go: mismatched \]/,
  );
});

test("parseGoProfile validates all delimiters, safe integer bounds, ranges, trailing whitespace, and block sorting", () => {
  // Trailing tabs, form-feeds, NBSP, mode without newline, and interleaved same-length filenames.
  assert.equal(parseGoProfile("mode: set", "s.out").mode, "set");
  assert.equal(parseGoProfile("mode: count\t\v\f\u00a0", "c.out").mode, "count");
  const sorted = parseGoProfile(
    [
      "mode: count",
      "a.go:5.1,5.2 1 1",
      "b.go:1.1,1.2 1 1",
      "a.go:2.10,2.15 1 1",
      "a.go:2.2,2.5 1 1",
      "",
    ].join("\n"),
    "sort.out",
  );
  assert.deepEqual(
    sorted.files.get("a.go")!.map((b) => [b.start.line, b.start.column]),
    [
      [2, 2],
      [2, 10],
      [5, 1],
    ],
  );
  assert.equal(sorted.files.get("b.go")!.length, 1);

  // Exact MAX_SAFE_INTEGER accepted in every numeric field; MAX_SAFE_INTEGER + 1 rejected in each.
  const max = String(Number.MAX_SAFE_INTEGER);
  const over = String(Number.MAX_SAFE_INTEGER + 1);
  assert.equal(
    parseGoProfile(`mode: count\na.go:${max}.${max},${max}.${max} ${max} ${max}\n`)
      .files.get("a.go")![0]!.count,
    Number.MAX_SAFE_INTEGER,
  );
  for (const badInt of [
    `a.go:${over}.1,${over}.2 1 1`,
    `a.go:1.${over},2.2 1 1`,
    `a.go:1.1,${over}.2 1 1`,
    `a.go:1.1,1.${over} 1 1`,
    `a.go:1.1,1.2 ${over} 1`,
    `a.go:1.1,1.2 1 ${over}`,
  ]) {
    assert.throws(
      () => parseGoProfile(`mode: count\n${badInt}\n`, "int.out"),
      /int\.out:2: invalid coverage integer/,
      badInt,
    );
  }

  // Invalid mode headers (trailing characters).
  for (const hdr of ["mode: setx\n", "mode: countx\n", "mode: atomicx\n"]) {
    assert.throws(() => parseGoProfile(hdr, "m.out"), /m\.out:1: invalid coverage mode/);
  }

  // Invalid block syntax at every delimiter/digit position (with a valid line following so contentEnd < length).
  for (const bad of [
    "nocolon",
    "a.go:.1,1.2 1 1",
    "a.go:1a.1,1.2 1 1",
    "a.go:1x1,1.2 1 1",
    "a.go:1",
    "a.go:1.,1.2 1 1",
    "a.go:1.1x1.2 1 1",
    "a.go:1.1",
    "a.go:1.1,.2 1 1",
    "a.go:1.1,1x2 1 1",
    "a.go:1.1,1",
    "a.go:1.1,1. 1 1",
    "a.go:1.1,1.2x1 1",
    "a.go:1.1,1.2",
    "a.go:1.1,1.2  1",
    "a.go:1.1,1.2 1x1",
    "a.go:1.1,1.2 1",
    "a.go:1.1,1.2 1 ",
    "a.go:1.1,1.2 1 1x",
    "a.go:1.1,1.2 1 1/",
    "a.go:1.1,1.2 1 1:",
  ]) {
    assert.throws(
      () => parseGoProfile(`mode: count\n${bad}\na.go:1.1,1.2 1 1\n`, "blk.out"),
      /blk\.out:2: invalid coverage block/,
      bad,
    );
  }

  // Invalid ranges at every bound (zero components and same-line startCol > endCol).
  for (const badRange of [
    "a.go:1.0,1.2 1 1",
    "a.go:1.1,0.2 1 1",
    "a.go:1.1,1.0 1 1",
    "a.go:2.5,2.4 1 1",
  ]) {
    assert.throws(
      () => parseGoProfile(`mode: count\n${badRange}\n`, "rng.out"),
      /rng\.out:2: invalid coverage range/,
      badRange,
    );
  }
});

test("sourceFunctions parses grouped vars, receivers, struct/interface return types, operators, numbers, and unicode identifiers", () => {
  const src = [
    "package demo",
    "type R struct{}",
    "func Proto(x int)",
    "func (r *R) Method(a int) struct{ x int } { return struct{ x int }{x: a} }",
    "func Iface() interface{ M() } { return nil }",
    "func",
    "SplitAfterFunc() int { a := 0x1A_z; a++; a--; _ = 1.5; return a }",
    "var (",
    "  noInit int",
    "  A, B = func() int { return 1 }, func() int { return 2 }",
    "  called = func() int { return 3 }()",
    "  _",
    "  = func() int { return 4 }",
    ")",
    "var aZ_09 = func() int { return 5 }",
    "var aΦ = func() int { return 6 }",
    'var esc = "a\\\nb\\"\\u00a0🚀" + `raw` // eof',
  ].join("\n");
  const fns = sourceFunctions(src, "demo.go");
  assert.deepEqual(
    fns.map((f) => f.name),
    ["Method", "Iface", "SplitAfterFunc", "A", "B", "-", "aZ_09", "aΦ"],
  );
  // Method's end must reach the function body's closing `}`, not `struct{ x int }`.
  const methodLine = src.split("\n")[3]!;
  assert.equal(fns[0]!.end.column, methodLine.length + 1);
  const ifaceLine = src.split("\n")[4]!;
  assert.equal(fns[1]!.end.column, ifaceLine.length + 1);

  // Unclosed raw backtick literal and unmatched closer both throw.
  assert.throws(
    () => sourceFunctions("package x\nvar s = `unclosed", "raw.go"),
    /raw\.go: unclosed literal/,
  );
  assert.throws(
    () => sourceFunctions("package x\n)", "close.go"),
    /close\.go: mismatched \)/,
  );
});

test("convertGoProfile validates module directives, path boundaries, set-mode bitOr, multi-file packages, and adjacent block edges", (t) => {
  const root = mkdtempSync(join(tmpdir(), "agentics-goprofile-edges-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mod = join(root, "mod");
  mkdirSync(join(mod, "sub"), { recursive: true });
  writeFileSync(
    join(mod, "go.mod"),
    'module "example.test/quoted"\n\ngo 1.27.3\n',
  );
  const aGo = [
    "package quoted",
    "func One() int {",
    "  x := 1; y := 2",
    "  return x + y",
    "}",
    "func Two() int { return 2 }",
    "",
  ].join("\n");
  writeFileSync(join(mod, "a.go"), aGo);
  writeFileSync(join(mod, "empty.go"), "package quoted\nconst K = 1\n");
  writeFileSync(join(mod, "sub", "b.go"), "package sub\nfunc Sub() {}\n");

  // Set mode merges distinct blocks on the same line with bitOr (1 | 2 = 3, 3 | 1 = 3) while count sums (3 + 1 = 4).
  // Also tests exact fn.start / fn.end exclusive boundary, out-of-order lines, empty-function file, and quoted go.mod.
  const line6 = aGo.split("\n")[5]!;
  const twoEndCol = line6.length + 1;
  const setProf = [
    "mode: set",
    "example.test/quoted/sub/b.go:2.12,2.14 1 1",
    "example.test/quoted/empty.go:2.1,2.10 1 1",
    "example.test/quoted/a.go:4.3,4.15 1 1",
    "example.test/quoted/a.go:3.3,3.9 1 1",
    "example.test/quoted/a.go:3.11,3.17 1 2",
    "example.test/quoted/a.go:3.3,3.9 1 3",
    `example.test/quoted/a.go:6.18,6.${twoEndCol - 1} 1 1`,
    `example.test/quoted/a.go:6.${twoEndCol},6.${twoEndCol + 2} 1 9`,
    "",
  ].join("\n");
  const setXml = convertGoProfile(setProf, { module: "mod", sourceRoot: root }, 0);
  // Line 3: (1 | 3) | 2 = 3 in set mode, lines sorted ascending (3 before 4), empty.go omitted.
  assert.match(setXml, /<line number="3" hits="3"\/>\s*<line number="4" hits="1"\/>/);
  assert.ok(!setXml.includes("empty.go"));
  assert.match(setXml, /filename="mod\/a\.go"/);
  assert.match(setXml, /filename="mod\/sub\/b\.go"/);

  const countXml = convertGoProfile(
    setProf.replace("mode: set", "mode: count"),
    { module: "mod", sourceRoot: root },
    0,
  );
  // Line 3: (1 + 3) + 2 = 6 in count mode.
  assert.match(countXml, /<line number="3" hits="6"\/>/);

  // Module boundary and go.mod validation errors.
  assert.throws(
    () =>
      convertGoProfile(
        "mode: set\nother.test/a.go:1.1,1.2 1 1\n",
        { module: "mod", sourceRoot: root },
        0,
      ),
    /outside module example\.test\/quoted/,
  );
  assert.throws(
    () =>
      convertGoProfile(
        "mode: set\nexample.test/quoted/../escape.go:1.1,1.2 1 1\n",
        { module: "mod", sourceRoot: root },
        0,
      ),
    /outside module source root/,
  );
  assert.throws(
    () =>
      convertGoProfile(
        "mode: set\n",
        { module: "../outside", sourceRoot: root },
        0,
      ),
    /outside repository source root/,
  );

  const badMod = join(root, "badmod");
  mkdirSync(badMod);
  writeFileSync(join(badMod, "go.mod"), "go 1.27.3\n");
  assert.throws(
    () => convertGoProfile("mode: set\n", { module: "badmod", sourceRoot: root }, 0),
    /missing module directive/,
  );
});
