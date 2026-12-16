import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  parseTemplate,
  TemplateParseError,
  type Command,
  type Node,
  type Template,
} from "./template-parse.ts";

const viewTemplate = readFileSync(
  new URL("./templates/view.html", import.meta.url),
  "utf8",
);

function parseOk(source: string): Template {
  return parseTemplate(source);
}

function failure(source: string): TemplateParseError {
  try {
    parseTemplate(source);
  } catch (cause) {
    assert.ok(cause instanceof TemplateParseError, String(cause));
    return cause;
  }
  throw new assert.AssertionError({ message: "expected a parse error" });
}

function first(template: Template): Node {
  const node = template.nodes[0];
  assert.ok(node);
  return node;
}

function printed(source: string): Command {
  const node = first(parseOk(source));
  assert.equal(node.kind, "print");
  return (node as Extract<Node, { kind: "print" }>).command;
}

function countKinds(nodes: readonly Node[], counts: Map<string, number>): void {
  for (const node of nodes) {
    counts.set(node.kind, (counts.get(node.kind) ?? 0) + 1);
    if (node.kind === "if" || node.kind === "with" || node.kind === "range") {
      countKinds(node.body, counts);
      if (node.otherwise) countKinds(node.otherwise, counts);
    }
  }
}

test("the bundled template parses and every action is a node, counting end and else", () => {
  const template = parseOk(viewTemplate);
  const delimiters = viewTemplate.split("{{").length - 1;
  assert.ok(delimiters > 100);
  assert.equal(template.actionCount, delimiters);
  const counts = new Map<string, number>();
  countKinds(template.nodes, counts);
  // Control actions own their end and else actions; everything else is a node.
  const ends = viewTemplate.match(/\{\{-?\s*end\s*-?\}\}/g)?.length ?? 0;
  const elses = viewTemplate.match(/\{\{-?\s*else\s*-?\}\}/g)?.length ?? 0;
  const nodeActions = [...counts.entries()]
    .filter(([kind]) => kind !== "text")
    .reduce((sum, [, count]) => sum + count, 0);
  assert.equal(nodeActions + ends + elses, delimiters);
  assert.ok(ends > 0 && elses > 0);
});

test("negative: actions that span lines are counted by the whole text, not by line", () => {
  const lineBased = viewTemplate
    .split("\n")
    .reduce((sum, row) => sum + (row.match(/\{\{[^}]*\}\}/g)?.length ?? 0), 0);
  const delimiters = viewTemplate.split("{{").length - 1;
  assert.ok(lineBased < delimiters, "some actions span lines");
  assert.equal(parseOk(viewTemplate).actionCount, delimiters);
});

test("text outside actions is kept byte for byte", () => {
  const template = parseOk("a {b} c\r\n\t<p>\n");
  assert.deepEqual(
    template.nodes.map((node) => (node.kind === "text" ? node.text : "")),
    ["a {b} c\r\n\t<p>\n"],
  );
});

test("a trim marker removes whitespace on its own side only", () => {
  const left = parseOk("a \t\r\n {{- .X}} b");
  assert.deepEqual(
    left.nodes.map((n) => (n.kind === "text" ? n.text : n.kind)),
    ["a", "print", " b"],
  );
  const right = parseOk("a {{.X -}} \t\r\n b");
  assert.deepEqual(
    right.nodes.map((n) => (n.kind === "text" ? n.text : n.kind)),
    ["a ", "print", "b"],
  );
});

test("a declaration with a right trim marker trims the following whitespace", () => {
  const template = parseOk("{{$cov := .SubScenarioCoverage -}}\n  x");
  assert.deepEqual(
    template.nodes.map((n) => (n.kind === "text" ? n.text : n.kind)),
    ["declare", "x"],
  );
});

test("a call with a right trim marker trims the following whitespace", () => {
  const template = parseOk(
    "{{$cov := .C -}}\n  {{coverageNote $cov .Provider -}}\n  <p>",
  );
  assert.deepEqual(
    template.nodes.map((n) => (n.kind === "text" ? n.text : n.kind)),
    ["declare", "print", "<p>"],
  );
});

test("negative: a dash that is not followed by whitespace is part of the action", () => {
  const command = printed("{{-3}}");
  assert.equal(command.function, null);
  assert.deepEqual(command.args, [{ kind: "number", value: -3 }]);
  const kept = parseOk("a {{-3}}");
  assert.equal(first(kept).kind, "text");
  assert.equal((first(kept) as { text: string }).text, "a ");
});

test("the trim set is exactly space, tab, carriage return and line feed", () => {
  const nbsp = String.fromCodePoint(0xa0);
  const template = parseOk(`a${nbsp} {{- .X}}`);
  assert.equal((first(template) as { text: string }).text, `a${nbsp}`);
  const vertical = parseOk("a" + String.fromCodePoint(0x0b) + "{{- .X}}");
  assert.equal(
    (first(vertical) as { text: string }).text,
    "a" + String.fromCodePoint(0x0b),
  );
});

test("a multi-line action with two arguments parses", () => {
  const command = printed('{{ne\n  .PreviousStatus "compatible"}}');
  assert.equal(command.function, "ne");
  assert.deepEqual(command.args, [
    { kind: "field", chain: ["PreviousStatus"] },
    { kind: "string", value: "compatible" },
  ]);
  const node = first(
    parseOk('{{if ne\n .PreviousStatus "compatible"}}x{{end}}'),
  ) as Extract<Node, { kind: "if" }>;
  assert.equal(node.kind, "if");
  assert.equal(node.condition.function, "ne");
  assert.equal(node.condition.args.length, 2);
});

test("a range over a multi-line pipeline and a range with two variables parse", () => {
  const spanning = first(
    parseOk("{{range\n  .Configurations}}x{{end}}"),
  ) as Extract<Node, { kind: "range" }>;
  assert.equal(spanning.kind, "range");
  assert.deepEqual(spanning.subject.args, [
    { kind: "field", chain: ["Configurations"] },
  ]);
  const two = first(
    parseOk("{{range $name, $stat := .ByCriterion}}{{$name}}{{end}}"),
  ) as Extract<Node, { kind: "range" }>;
  assert.equal(two.keyVariable, "$name");
  assert.equal(two.valueVariable, "$stat");
  const one = first(parseOk("{{range $v := .L}}{{$v}}{{end}}")) as Extract<
    Node,
    { kind: "range" }
  >;
  assert.equal(one.keyVariable, null);
  assert.equal(one.valueVariable, "$v");
});

test("range, with and if keep their else branch", () => {
  const range = first(parseOk("{{range .L}}a{{else}}b{{end}}")) as Extract<
    Node,
    { kind: "range" }
  >;
  assert.equal(range.body.length, 1);
  assert.equal(range.otherwise?.length, 1);
  const withNode = first(parseOk("{{with .P}}a{{else}}b{{end}}")) as Extract<
    Node,
    { kind: "with" }
  >;
  assert.equal(withNode.otherwise?.length, 1);
  const plain = first(parseOk("{{if .P}}a{{end}}")) as Extract<
    Node,
    { kind: "if" }
  >;
  assert.equal(plain.otherwise, null);
});

test("operands: dot, field chains, root and variable chains, literals", () => {
  assert.deepEqual(printed("{{.}}").args, [{ kind: "dot" }]);
  assert.deepEqual(printed("{{.A.B.C}}").args, [
    { kind: "field", chain: ["A", "B", "C"] },
  ]);
  assert.deepEqual(printed("{{$.Previous}}").args, [
    { kind: "variable", name: "$", chain: ["Previous"] },
  ]);
  const node = parseOk("{{$s := f .}}{{$s.Quality.X}}");
  assert.deepEqual((node.nodes[1] as { command: Command }).command.args, [
    { kind: "variable", name: "$s", chain: ["Quality", "X"] },
  ]);
  assert.deepEqual(printed('{{f "a b" 3 -2 1.5 true false}}').args, [
    { kind: "string", value: "a b" },
    { kind: "number", value: 3 },
    { kind: "number", value: -2 },
    { kind: "number", value: 1.5 },
    { kind: "bool", value: true },
    { kind: "bool", value: false },
  ]);
});

test("calls: no argument, several arguments and the json function", () => {
  const none = printed("{{scriptHash}}");
  assert.equal(none.function, "scriptHash");
  assert.deepEqual(none.args, []);
  const several = printed("{{cost .DurationMS .N}}");
  assert.equal(several.function, "cost");
  assert.equal(several.args.length, 2);
  const json = printed("{{json .}}");
  assert.equal(json.function, "json");
  assert.deepEqual(json.args, [{ kind: "dot" }]);
});

test("string literals keep escapes and a closing delimiter inside the quotes", () => {
  const command = printed('{{f "a}}b\\"c\\\\d\\n"}}');
  assert.deepEqual(command.args, [{ kind: "string", value: 'a}}b"c\\d\n' }]);
});

test("declarations and assignments are nodes of their own", () => {
  const template = parseOk("{{$x := false}}{{$x = true}}");
  const [declare, assign] = template.nodes as Extract<
    Node,
    { kind: "declare" }
  >[];
  assert.equal(declare?.kind, "declare");
  assert.equal(declare?.assign, false);
  assert.equal(assign?.assign, true);
  assert.equal(declare?.name, "$x");
});

test("an unterminated if fails with the line it opened on", () => {
  const error = failure("a\nb\n{{if .X}}\nc");
  assert.equal(error.line, 3);
  assert.match(error.message, /line 3/);
  assert.match(error.message, /unclosed|EOF/);
});

test("an end or an else with nothing open fails with its line", () => {
  assert.equal(failure("a\n{{end}}").line, 2);
  assert.equal(failure("a\nb\n{{else}}").line, 3);
  assert.equal(failure("{{if .X}}{{else}}{{else}}{{end}}").line, 1);
});

test("an unterminated action fails with a line number", () => {
  const error = failure("a\n\n{{.X");
  assert.equal(error.line, 3);
  assert.match(error.message, /unclosed action/);
});

test("negative: constructs outside the subset fail as unsupported", () => {
  const sources = [
    '{{template "x"}}',
    "{{block}}",
    '{{define "x"}}{{end}}',
    "{{.X | f}}",
    "{{/* comment */}}",
    "{{if .A}}a{{else if .B}}b{{end}}",
    "{{range .L}}{{break}}{{end}}",
    "{{range .L}}{{continue}}{{end}}",
    "{{if (not .A)}}a{{end}}",
    "{{printf .A}}",
    "{{index .A 1}}",
    "{{eq .A .B}}",
    "{{and .A .B}}",
    "{{or .A .B}}",
  ];
  for (const source of sources) {
    const error = failure(source);
    assert.match(error.message, /unsupported/, source);
    assert.ok(error.line >= 1, source);
  }
});

test("a word that is not a keyword is a function name, never a field", () => {
  const call = printed("{{endd}}");
  assert.equal(call.function, "endd");
  assert.deepEqual(call.args, []);
});

test("a variable that was never declared is a parse error", () => {
  assert.match(failure("{{$x}}").message, /undefined variable "\$x"/);
  assert.match(failure("{{$x = true}}").message, /undefined variable "\$x"/);
});

test("a variable declared in a branch is not visible after its end", () => {
  assert.match(
    failure("{{if .A}}{{$x := .B}}{{end}}{{$x}}").message,
    /undefined variable "\$x"/,
  );
  const outer = parseOk("{{$x := .B}}{{if .A}}{{$x = true}}{{end}}{{$x}}");
  assert.equal(outer.nodes.length, 3);
});

test("an operand cannot take arguments and an action needs a value", () => {
  assert.match(failure("{{.A .B}}").message, /argument/);
  assert.match(failure("{{}}").message, /missing value/);
  assert.match(failure("{{if}}x{{end}}").message, /missing value/);
});
