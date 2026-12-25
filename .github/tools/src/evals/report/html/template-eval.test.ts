import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeByteString } from "../../encoding/byte-string.ts";
import {
  analyzeContexts,
  executeTemplate,
  TemplateContextError,
  TemplateExecError,
  TrustedHtml,
  type TemplateFunctions,
  type Value,
} from "./template-eval.ts";
import { parseTemplate } from "./template-parse.ts";

const viewSource = readFileSync(
  new URL("./templates/view.html", import.meta.url),
  "utf8",
);

function run(
  source: string,
  data: Value = null,
  funcs: TemplateFunctions = {},
): string {
  return executeTemplate(parseTemplate(source), data, funcs).toString("utf8");
}

function execFailure(
  source: string,
  data: Value = null,
  funcs: TemplateFunctions = {},
): TemplateExecError {
  try {
    run(source, data, funcs);
  } catch (cause) {
    assert.ok(cause instanceof TemplateExecError, String(cause));
    return cause;
  }
  throw new assert.AssertionError({ message: "expected an execution error" });
}

function contextFailure(source: string): TemplateContextError {
  try {
    analyzeContexts(parseTemplate(source));
  } catch (cause) {
    assert.ok(cause instanceof TemplateContextError, String(cause));
    return cause;
  }
  throw new assert.AssertionError({ message: "expected a context error" });
}

test("negative: false, zero, empty and nil values take the else branch", () => {
  const falsy: Value[] = [
    false,
    0,
    0n,
    -0,
    "",
    null,
    undefined,
    [],
    new Map(),
    {},
    new Uint8Array(),
    new TrustedHtml(""),
  ];
  for (const value of falsy)
    assert.equal(run("{{if .X}}yes{{else}}no{{end}}", { X: value }), "no");
});

test("true, non-zero, non-empty values take the body", () => {
  const truthy: Value[] = [
    true,
    1,
    -1,
    1n,
    "x",
    [0],
    new Map([["k", 0]]),
    { a: 0 },
    new Uint8Array([0]),
    new TrustedHtml("x"),
    Number.NaN,
  ];
  for (const value of truthy)
    assert.equal(run("{{if .X}}yes{{else}}no{{end}}", { X: value }), "yes");
});

test("a map-typed value is falsy when empty and truthy when not, as in Go", () => {
  assert.equal(run("{{if .M}}y{{else}}n{{end}}", { M: new Map() }), "n");
  assert.equal(
    run("{{if .M}}y{{else}}n{{end}}", { M: new Map([["a", 1]]) }),
    "y",
  );
});

test("negative: a range over a map visits keys in bytewise UTF-8 order", () => {
  const out = run("{{range $k, $v := .M}}{{$k}}={{$v}};{{end}}", {
    M: { b: 1, a: 2 },
  });
  assert.equal(out, "a=2;b=1;");
  // 0xE9 sorts after "z" bytewise only if compared as the two bytes C3 A9.
  const accent = run("{{range $k, $v := .M}}{{$k}};{{end}}", {
    M: new Map<string, Value>([
      [String.fromCodePoint(0xe9), 1],
      ["z", 2],
    ]),
  });
  assert.equal(accent, `z;${String.fromCodePoint(0xe9)};`);
  // U+FF5E is EF BD 9E and U+1F600 is F0 9F 98 80, so U+FF5E comes first even
  // though JavaScript orders the astral key first by UTF-16 code unit.
  const bmp = String.fromCodePoint(0xff5e);
  const astral = String.fromCodePoint(0x1f600);
  assert.ok(astral < bmp, "the default JavaScript order differs");
  const order = run("{{range $k, $v := .M}}{{$k}};{{end}}", {
    M: { [astral]: 1, [bmp]: 2 },
  });
  assert.equal(order, `${bmp};${astral};`);
});

test("a range binds one or two variables over lists, maps and nil", () => {
  assert.equal(
    run("{{range $i, $v := .L}}{{$i}}:{{$v}} {{end}}", { L: ["a", "b"] }),
    "0:a 1:b ",
  );
  assert.equal(
    run("{{range $v := .L}}{{$v}} {{end}}", { L: ["a", "b"] }),
    "a b ",
  );
  assert.equal(
    run("{{range $v := .M}}{{$v}} {{end}}", { M: { y: 2, x: 1 } }),
    "1 2 ",
  );
  assert.equal(run("{{range .L}}{{.}},{{end}}", { L: [3, 4] }), "3,4,");
  assert.equal(run("{{range .L}}x{{else}}empty{{end}}", { L: [] }), "empty");
  assert.equal(run("{{range .L}}x{{else}}empty{{end}}", { L: null }), "empty");
  assert.equal(
    run("{{range .L}}x{{else}}empty{{end}}", { L: new Map() }),
    "empty",
  );
});

test("negative: a range over a value that cannot be ranged fails", () => {
  assert.match(
    execFailure("{{range .X}}x{{end}}", { X: "text" }).message,
    /range/,
  );
  assert.match(
    execFailure("{{range .X}}x{{end}}", { X: true }).message,
    /range/,
  );
});

test("a with over nil skips the body and takes else, otherwise rebinds the dot", () => {
  assert.equal(run("{{with .P}}body{{else}}none{{end}}", { P: null }), "none");
  assert.equal(
    run("{{with .P}}[{{.Name}}]{{else}}none{{end}}", { P: { Name: "n" } }),
    "[n]",
  );
  assert.equal(run("{{with .P}}x{{end}}", { P: 0 }), "");
});

test("an assignment in a range changes the outer variable and a declaration shadows", () => {
  assert.equal(
    run("{{$x := false}}{{range .L}}{{$x = true}}{{end}}{{$x}}", { L: [1] }),
    "true",
  );
  assert.equal(
    run("{{$x := false}}{{range .L}}{{$x := true}}{{end}}{{$x}}", { L: [1] }),
    "false",
  );
  assert.equal(
    run("{{$x := .A}}{{if .B}}{{$x = .C}}{{end}}{{$x}}", {
      A: "a",
      B: true,
      C: "c",
    }),
    "c",
  );
  assert.equal(
    run("{{$n := .N}}{{range .L}}{{$n}}{{.}}{{end}}", { N: "n", L: [1, 2] }),
    "n1n2",
  );
});

test("the root variable keeps its value inside a range", () => {
  assert.equal(
    run("{{range .L}}{{$.Name}}{{.}}{{end}}", { Name: "r", L: [1, 2] }),
    "r1r2",
  );
});

test("len of nil is zero, of strings is bytes, and of lists and maps is their size", () => {
  assert.equal(run("{{len .Missing}}", { Missing: null }), "0");
  assert.equal(run("{{len .X}}", { X: String.fromCodePoint(0xe9) }), "2");
  assert.equal(run("{{len .X}}", { X: [1, 2, 3] }), "3");
  assert.equal(run("{{len .X}}", { X: new Map([["a", 1]]) }), "1");
});

test("not and ne follow Go's comparison rules", () => {
  assert.equal(
    run('{{if ne .A "b"}}diff{{else}}same{{end}}', { A: "a" }),
    "diff",
  );
  assert.equal(
    run('{{if ne .A "b"}}diff{{else}}same{{end}}', { A: "b" }),
    "same",
  );
  assert.equal(run("{{if not .A}}n{{else}}y{{end}}", { A: 0 }), "n");
  assert.equal(run("{{if ne .A .B}}d{{else}}s{{end}}", { A: 1, B: 1n }), "s");
  assert.match(
    execFailure('{{if ne .A "b"}}x{{end}}', { A: 1 }).message,
    /incompatible types/,
  );
  assert.match(
    execFailure("{{not .A .B}}", { A: 1, B: 2 }).message,
    /wrong number of args/,
  );
});

test("negative: a printed float follows the %v rule and is then escaped", () => {
  assert.equal(run("{{.X}}", { X: 4 }), "4");
  assert.equal(run("{{.X}}", { X: 1234567.5 }), "1.2345675e&#43;06");
  assert.equal(run("{{.X}}", { X: 0.5 }), "0.5");
  assert.equal(run("{{.X}}", { X: 123456789n }), "123456789");
  assert.equal(run("{{.X}}", { X: true }), "true");
});

test("negative: every printed string is escaped in text and in a quoted attribute", () => {
  const hostile = '</pre><svg onload="alert(1)"> & \' + "';
  const out = run('<p title="{{.X}}">{{.X}}</p>', { X: hostile });
  assert.equal(
    out,
    '<p title="&lt;/pre&gt;&lt;svg onload=&#34;alert(1)&#34;&gt; &amp; &#39; &#43; &#34;">' +
      "&lt;/pre&gt;&lt;svg onload=&#34;alert(1)&#34;&gt; &amp; &#39; &#43; &#34;</p>",
  );
});

test("negative: bytes that are not valid UTF-8 pass through unchanged", () => {
  const out = executeTemplate(
    parseTemplate("<pre>{{.B}}{{.S}}</pre>"),
    {
      B: new Uint8Array([0x3c, 0xff, 0x41]),
      S: decodeByteString(Buffer.from([0xfe, 0x26])),
    },
    {},
  );
  assert.deepEqual(
    [...out],
    [
      ...Buffer.from("<pre>"),
      ...Buffer.from("&lt;"),
      0xff,
      0x41,
      0xfe,
      ...Buffer.from("&amp;"),
      ...Buffer.from("</pre>"),
    ],
  );
});

test("a trusted HTML value is printed raw in text", () => {
  const html = new TrustedHtml("<b>a+b</b>");
  assert.equal(run("<p>{{.X}}</p>", { X: html }), "<p><b>a+b</b></p>");
});

test("negative: a trusted HTML value reaching a quoted attribute fails", () => {
  const html = new TrustedHtml("<b>x</b>");
  const error = execFailure('<p title="{{.X}}">', { X: html });
  assert.match(error.message, /attribute/);
  assert.equal(error.line, 1);
});

test("negative: an unknown field is an execution error that aborts the render", () => {
  const error = execFailure("ok\n{{.Missing}}", { Other: 1 });
  assert.match(error.message, /can't evaluate field Missing/);
  assert.equal(error.line, 2);
});

test("negative: a field of a nil value is an execution error", () => {
  const error = execFailure("{{.A.B}}", { A: null });
  assert.match(error.message, /nil pointer evaluating/);
  assert.match(
    execFailure("{{.A.B.C}}", { A: { B: undefined } }).message,
    /nil pointer/,
  );
});

test("a missing key of a map is the zero value", () => {
  assert.equal(
    run("{{if .M.k}}y{{else}}n{{end}}", { M: new Map<string, Value>() }),
    "n",
  );
  assert.equal(run("{{.M.k}}", { M: new Map([["k", "v"]]) }), "v");
  assert.match(
    execFailure("{{.M.k.z}}", { M: new Map<string, Value>() }).message,
    /nil pointer/,
  );
});

test("printing nil or a composite value fails", () => {
  assert.match(execFailure("{{.X}}", { X: null }).message, /nil/);
  assert.match(execFailure("{{.X}}", { X: [1] }).message, /print/);
  assert.match(execFailure("{{.X}}", { X: { a: 1 } }).message, /print/);
});

test("functions are called with evaluated operands and their result is escaped", () => {
  const funcs: TemplateFunctions = {
    join: (...args) => args.map(String).join("+"),
    zero: () => "z",
  };
  assert.equal(
    run('{{join .A 2 "s" true}}|{{zero}}', { A: "a" }, funcs),
    "a&#43;2&#43;s&#43;true|z",
  );
});

test("an error from a function aborts the render and writes nothing", () => {
  const funcs: TemplateFunctions = {
    boom: () => {
      throw new Error("bad json");
    },
  };
  const error = execFailure("before{{boom}}after", null, funcs);
  assert.match(error.message, /error calling boom: bad json/);
  assert.equal(error.line, 1);
});

test("negative: a function that is not defined fails even in a branch that is not taken", () => {
  const error = execFailure("{{if .X}}{{nope .X}}{{end}}", { X: false });
  assert.match(error.message, /function "nope" not defined/);
});

test("trim markers remove whitespace around the text that is printed", () => {
  assert.equal(run("a \n {{- .X -}} \n b", { X: "x" }), "axb");
  assert.equal(run("a {{.X}} b", { X: "x" }), "a x b");
});

test("the bundled template passes the context check with four attribute actions", () => {
  const analysis = analyzeContexts(parseTemplate(viewSource));
  const kinds = [...analysis.values()];
  assert.ok(kinds.length > 100);
  // The meta tag's script hash and the three feedback keys are the only
  // actions inside quoted attributes; Go's own dump of the template agrees.
  assert.equal(kinds.filter((kind) => kind === "attribute").length, 4);
  assert.equal(
    kinds.filter((kind) => kind === "text").length + 4,
    kinds.length,
  );
});

test("negative: contexts other than text and a plain double-quoted attribute fail with the line", () => {
  const cases: [string, string][] = [
    ["href", '<p>\n<a\n href="{{.X}}">'],
    ["src", '<img src="{{.X}}">'],
    ["action", '<form action="{{.X}}">'],
    ["srcset", '<img srcset="{{.X}}">'],
    ["style", '<p style="{{.X}}">'],
    ["event handler", '<p onclick="{{.X}}">'],
    ["data url", '<p data-url="{{.X}}">'],
    ["data src", '<p data-imgsrc="{{.X}}">'],
    ["xmlns", '<svg xmlns:x="{{.X}}">'],
    ["single quoted", "<p class='{{.X}}'>"],
    ["unquoted", "<p class={{.X}}>"],
    ["inside a tag", "<p {{.X}}>"],
    ["tag name", "<p{{.X}}>"],
    ["script", "<script>var a = {{.X}};</script>"],
    ["style element", "<style>a { b: {{.X}} }</style>"],
    ["textarea", "<textarea>{{.X}}</textarea>"],
    ["title", "<title>{{.X}}</title>"],
  ];
  for (const [name, source] of cases) {
    const error = contextFailure(source);
    assert.ok(error.line >= 1, name);
  }
  assert.equal(contextFailure('<p>\n<a\n href="{{.X}}">').line, 3);
});

test("negative: text that html/template would rewrite fails the context check", () => {
  const cases: [string, string][] = [
    ["html comment", "<p>a</p><!-- c -->"],
    ["bare less-than", "<p>a < b</p>"],
    ["js line comment", "<script>var a = 1; // c\n</script>"],
    ["js block comment", "<script>/* c */</script>"],
    ["css comment", "<style>/* c */</style>"],
    ["html comment in script", "<script><!-- c\n</script>"],
    ["question mark tag", "<?xml version='1.0'?>"],
  ];
  for (const [name, source] of cases) assert.ok(contextFailure(source), name);
});

test("negative: an if whose branches end in different contexts fails", () => {
  assert.equal(
    contextFailure('<p class="{{if .X}}a"{{end}}>').message,
    "template: line 1: {{if}} branches end in different contexts (the inside of a <p> tag and a double-quoted attribute value (class))",
  );
});

test("negative: a range body that ends in a different context than it starts in fails", () => {
  assert.equal(
    contextFailure("{{range .L}}<p{{end}}").message,
    "template: line 1: {{range}} body ends in a different context (the name of <p>) than it starts in (text)",
  );
});

test("negative: a template that ends inside a tag fails", () => {
  assert.equal(
    contextFailure("<p").message,
    "template: line 1: template ends in a non-text context: the name of <p>",
  );
});

test("ordinary markup and plain attributes pass", () => {
  const source = [
    "<!doctype html>",
    '<html lang="en"><head><meta content="a {{.X}} b"><title>t</title>',
    "<style>a { b: c }</style></head><body>",
    '<p data-key="{{.K}}" class="a {{if .Y}}b{{end}}" hidden>{{.Z}}</p>',
    "<script>var a = 1 < 2 && 3 > 2;</script>",
    "<textarea>text</textarea></body></html>",
  ].join("\n");
  assert.equal(analyzeContexts(parseTemplate(source)).size, 3);
});

test("compiled template caching and scope elision preserve variable shadowing and mutation across repeated executions", () => {
  const tmpl = parseTemplate(
    "{{$sum := 0}}" +
      "{{range $i, $v := .Items}}" +
      "{{if $v}}" +
      "{{$sum = $v}}" +
      "{{$shadow := $i}}" +
      "[{{$i}}:{{$v}}:{{$shadow}}]" +
      "{{end}}" +
      "{{end}}" +
      "|final={{$sum}}",
  );
  const first = executeTemplate(tmpl, { Items: ["a", "", "b"] }, {}).toString(
    "utf8",
  );
  const second = executeTemplate(tmpl, { Items: ["x", "y"] }, {}).toString(
    "utf8",
  );
  assert.equal(first, "[0:a:0][2:b:2]|final=b");
  assert.equal(second, "[0:x:0][1:y:1]|final=y");

  // Scope reuse in a range without body declarations must not leak outer mutations or stale loop vars.
  const reused = parseTemplate(
    "{{$last := 0}}{{range $i, $v := .Items}}{{$last = $v}}{{$i}}={{$v}};{{end}}last={{$last}}",
  );
  assert.equal(
    executeTemplate(reused, { Items: [10, 20, 30] }, {}).toString("utf8"),
    "0=10;1=20;2=30;last=30",
  );
});
