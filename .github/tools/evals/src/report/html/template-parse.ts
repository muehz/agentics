/**
 * A parser for the subset of Go's `text/template` that the bundled viewer
 * template uses: text, `{{field chain}}`, `{{$var}}`, `{{$var := command}}`,
 * `{{$var = command}}`, `{{func arg...}}`, `{{if}}`, `{{with}}`, `{{range}}`
 * with one or two variables, `{{else}}`, `{{end}}` and the trim markers
 * `{{-` and `-}}`. Anything else is a parse error that names the line, so an
 * edit to the template cannot silently change what it means.
 */

/** A parse or execution failure that names the template line it concerns. */
export class TemplateError extends Error {
  readonly line: number;

  constructor(line: number, message: string) {
    super(`template: line ${line}: ${message}`);
    this.name = new.target.name;
    this.line = line;
  }
}

export class TemplateParseError extends TemplateError {}

export type Operand =
  | { kind: "dot" }
  | { kind: "field"; chain: string[] }
  | { kind: "variable"; name: string; chain: string[] }
  | { kind: "string"; value: string }
  | { kind: "number"; value: number }
  | { kind: "bool"; value: boolean };

/**
 * One command of an action: a call (`function` names it, `args` are its
 * operands) or a single operand (`function` is null, `args` holds one).
 */
export interface Command {
  function: string | null;
  args: Operand[];
  line: number;
}

export interface TextNode {
  kind: "text";
  text: string;
  line: number;
}

/** `{{command}}`: evaluates the command and prints the escaped result. */
export interface PrintNode {
  kind: "print";
  command: Command;
  line: number;
}

/** `{{$name := command}}` or, with `assign`, `{{$name = command}}`. */
export interface DeclareNode {
  kind: "declare";
  name: string;
  assign: boolean;
  command: Command;
  line: number;
}

export interface IfNode {
  kind: "if";
  condition: Command;
  body: Node[];
  otherwise: Node[] | null;
  line: number;
}

export interface WithNode {
  kind: "with";
  subject: Command;
  body: Node[];
  otherwise: Node[] | null;
  line: number;
}

export interface RangeNode {
  kind: "range";
  keyVariable: string | null;
  valueVariable: string | null;
  subject: Command;
  body: Node[];
  otherwise: Node[] | null;
  line: number;
}

export type Node =
  TextNode | PrintNode | DeclareNode | IfNode | WithNode | RangeNode;

export interface Template {
  nodes: Node[];
  /** Every `{{ }}` action of the source, `end` and `else` included. */
  actionCount: number;
}

type TokenType =
  | "dot"
  | "field"
  | "variable"
  | "ident"
  | "string"
  | "number"
  | "bool"
  | "declare"
  | "assign"
  | "comma";

interface Token {
  type: TokenType;
  text: string;
  chain: string[];
  value: string;
}

interface TextItem {
  type: "text";
  text: string;
  line: number;
}

interface ActionItem {
  type: "action";
  tokens: Token[];
  line: number;
}

type Item = TextItem | ActionItem;

const unsupportedKeywords = new Set([
  "template",
  "block",
  "define",
  "break",
  "continue",
  "nil",
]);

// Builtins of text/template that the viewer does not use; only `not`, `ne` and
// `len` are evaluated, so a call to any other builtin is refused up front.
const unsupportedBuiltins = new Set([
  "and",
  "or",
  "eq",
  "lt",
  "le",
  "gt",
  "ge",
  "index",
  "slice",
  "print",
  "printf",
  "println",
  "html",
  "js",
  "urlquery",
  "call",
]);

// The template trims exactly these four bytes beside a trim marker.
function isSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 13 || code === 10;
}

function isLetter(code: number): boolean {
  return (
    (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95
  );
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function trimStartSpace(text: string): string {
  let start = 0;
  while (start < text.length && isSpace(text.charCodeAt(start))) start++;
  return text.slice(start);
}

function trimEndSpace(text: string): string {
  let end = text.length;
  while (end > 0 && isSpace(text.charCodeAt(end - 1))) end--;
  return text.slice(0, end);
}

function countLines(text: string): number {
  let lines = 0;
  let index = text.indexOf("\n");
  while (index !== -1) {
    lines++;
    index = text.indexOf("\n", index + 1);
  }
  return lines;
}

function readFieldChain(input: string, start: number): [string[], number] {
  const chain: string[] = [];
  let pos = start;
  while (input.charCodeAt(pos) === 46 && isLetter(input.charCodeAt(pos + 1))) {
    let end = pos + 1;
    while (isLetter(input.charCodeAt(end)) || isDigit(input.charCodeAt(end)))
      end++;
    chain.push(input.slice(pos + 1, end));
    pos = end;
  }
  return [chain, pos];
}

function readString(
  input: string,
  start: number,
  line: number,
): [string, number] {
  let value = "";
  let pos = start + 1;
  for (;;) {
    if (pos >= input.length)
      throw new TemplateParseError(line, "unterminated quoted string");
    const code = input.charCodeAt(pos);
    if (code === 10)
      throw new TemplateParseError(line, "unterminated quoted string");
    if (code === 34) return [value, pos + 1];
    if (code !== 92) {
      value += input[pos];
      pos++;
      continue;
    }
    const escape = input[pos + 1];
    const simple: Record<string, string> = {
      n: "\n",
      t: "\t",
      r: "\r",
      '"': '"',
      "\\": "\\",
    };
    const text = escape === undefined ? undefined : simple[escape];
    if (text === undefined)
      throw new TemplateParseError(
        line,
        `unsupported escape sequence in quoted string`,
      );
    value += text;
    pos += 2;
  }
}

interface LexedAction {
  tokens: Token[];
  end: number;
  endLine: number;
  trimRight: boolean;
}

function lexAction(
  input: string,
  start: number,
  startLine: number,
): LexedAction {
  const tokens: Token[] = [];
  let pos = start;
  let line = startLine;
  if (input.charCodeAt(pos) === 45 && isSpace(input.charCodeAt(pos + 1))) pos++;
  let sawToken = false;
  for (;;) {
    while (pos < input.length && isSpace(input.charCodeAt(pos))) {
      if (input.charCodeAt(pos) === 10) line++;
      pos++;
    }
    if (pos >= input.length)
      throw new TemplateParseError(startLine, "unclosed action");
    if (input.startsWith("}}", pos))
      return { tokens, end: pos + 2, endLine: line, trimRight: false };
    if (
      input.startsWith("-}}", pos) &&
      pos > start &&
      isSpace(input.charCodeAt(pos - 1))
    )
      return { tokens, end: pos + 3, endLine: line, trimRight: true };
    if (!sawToken && input.startsWith("/*", pos))
      throw new TemplateParseError(startLine, "unsupported comment action");
    sawToken = true;
    const code = input.charCodeAt(pos);
    if (code === 34) {
      const [value, next] = readString(input, pos, line);
      tokens.push({
        type: "string",
        text: input.slice(pos, next),
        chain: [],
        value,
      });
      pos = next;
    } else if (code === 46) {
      const [chain, next] = readFieldChain(input, pos);
      if (chain.length > 0)
        tokens.push({
          type: "field",
          text: input.slice(pos, next),
          chain,
          value: "",
        });
      else if (isDigit(input.charCodeAt(pos + 1)))
        throw new TemplateParseError(line, "unsupported number syntax");
      else {
        tokens.push({ type: "dot", text: ".", chain: [], value: "" });
        pos++;
        continue;
      }
      pos = next;
    } else if (code === 36) {
      let end = pos + 1;
      while (isLetter(input.charCodeAt(end)) || isDigit(input.charCodeAt(end)))
        end++;
      const name = input.slice(pos, end);
      const [chain, next] = readFieldChain(input, end);
      tokens.push({ type: "variable", text: name, chain, value: name });
      pos = next;
    } else if (
      isDigit(code) ||
      ((code === 45 || code === 43) && isDigit(input.charCodeAt(pos + 1)))
    ) {
      const match = /^[+-]?\d+(\.\d+)?/.exec(input.slice(pos, pos + 64));
      const text = match![0];
      const after = input.charCodeAt(pos + text.length);
      if (!(
        isSpace(after) ||
        after === 125 ||
        (after === 45 && input.startsWith("-}}", pos + text.length))
      ))
        throw new TemplateParseError(line, `bad number syntax: "${text}"`);
      tokens.push({ type: "number", text, chain: [], value: text });
      pos += text.length;
    } else if (isLetter(code)) {
      let end = pos + 1;
      while (isLetter(input.charCodeAt(end)) || isDigit(input.charCodeAt(end)))
        end++;
      const text = input.slice(pos, end);
      const type = text === "true" || text === "false" ? "bool" : "ident";
      tokens.push({ type, text, chain: [], value: text });
      pos = end;
    } else if (code === 58 && input.charCodeAt(pos + 1) === 61) {
      tokens.push({ type: "declare", text: ":=", chain: [], value: "" });
      pos += 2;
    } else if (code === 61 && input.charCodeAt(pos + 1) !== 61) {
      tokens.push({ type: "assign", text: "=", chain: [], value: "" });
      pos++;
    } else if (code === 44) {
      tokens.push({ type: "comma", text: ",", chain: [], value: "" });
      pos++;
    } else if (code === 124) {
      throw new TemplateParseError(line, "unsupported pipeline");
    } else if (code === 40 || code === 41) {
      throw new TemplateParseError(line, "unsupported parenthesized pipeline");
    } else if (code === 96) {
      throw new TemplateParseError(line, "unsupported raw string");
    } else {
      throw new TemplateParseError(
        line,
        `unsupported character ${JSON.stringify(input[pos])} in action`,
      );
    }
  }
}

function lexItems(input: string): { items: Item[]; actionCount: number } {
  const items: Item[] = [];
  let actionCount = 0;
  let pos = 0;
  let line = 1;
  let trimNext = false;
  for (;;) {
    const open = input.indexOf("{{", pos);
    const textEnd = open === -1 ? input.length : open;
    const raw = input.slice(pos, textEnd);
    let text = raw;
    if (trimNext) text = trimStartSpace(text);
    const leftTrim =
      open !== -1 &&
      input.charCodeAt(open + 2) === 45 &&
      isSpace(input.charCodeAt(open + 3));
    if (leftTrim) text = trimEndSpace(text);
    if (text !== "") items.push({ type: "text", text, line });
    line += countLines(raw);
    if (open === -1) return { items, actionCount };
    const lexed = lexAction(input, open + 2, line);
    items.push({ type: "action", tokens: lexed.tokens, line });
    actionCount++;
    line = lexed.endLine;
    pos = lexed.end;
    trimNext = lexed.trimRight;
  }
}

interface Terminator {
  kind: "else" | "end";
  line: number;
}

class Parser {
  private readonly items: Item[];
  private index = 0;
  private readonly scopes: Set<string>[] = [new Set(["$"])];

  constructor(items: Item[]) {
    this.items = items;
  }

  parseTemplate(): Node[] {
    const { nodes, terminator } = this.parseList();
    if (terminator !== null)
      throw new TemplateParseError(
        terminator.line,
        `unexpected {{${terminator.kind}}}`,
      );
    return nodes;
  }

  private bind(name: string): void {
    this.scopes[this.scopes.length - 1]!.add(name);
  }

  private require(name: string, line: number): void {
    for (const scope of this.scopes) if (scope.has(name)) return;
    throw new TemplateParseError(line, `undefined variable "${name}"`);
  }

  private parseList(): { nodes: Node[]; terminator: Terminator | null } {
    const nodes: Node[] = [];
    while (this.index < this.items.length) {
      const item = this.items[this.index++]!;
      if (item.type === "text") {
        nodes.push({ kind: "text", text: item.text, line: item.line });
        continue;
      }
      const head = item.tokens[0];
      if (head?.type === "ident") {
        if (head.text === "end" || head.text === "else") {
          if (item.tokens.length > 1)
            throw new TemplateParseError(
              item.line,
              head.text === "else"
                ? "unsupported else with a condition (else if, else with)"
                : "unexpected tokens after end",
            );
          return {
            nodes,
            terminator: { kind: head.text, line: item.line },
          };
        }
        if (unsupportedKeywords.has(head.text))
          throw new TemplateParseError(
            item.line,
            `unsupported action "${head.text}"`,
          );
        if (
          head.text === "if" ||
          head.text === "with" ||
          head.text === "range"
        ) {
          nodes.push(this.parseControl(head.text, item));
          continue;
        }
      }
      nodes.push(this.parseSimple(item));
    }
    return { nodes, terminator: null };
  }

  private parseSimple(item: ActionItem): Node {
    const tokens = item.tokens;
    if (tokens.length === 0)
      throw new TemplateParseError(item.line, "missing value for command");
    const head = tokens[0]!;
    const op = tokens[1];
    if (
      head.type === "variable" &&
      head.chain.length === 0 &&
      (op?.type === "declare" || op?.type === "assign")
    ) {
      const command = this.parseCommand(tokens.slice(2), item.line);
      const assign = op.type === "assign";
      if (assign) this.require(head.text, item.line);
      else this.bind(head.text);
      return {
        kind: "declare",
        name: head.text,
        assign,
        command,
        line: item.line,
      };
    }
    return {
      kind: "print",
      command: this.parseCommand(tokens, item.line),
      line: item.line,
    };
  }

  private parseControl(
    keyword: "if" | "with" | "range",
    item: ActionItem,
  ): Node {
    let rest = item.tokens.slice(1);
    let keyVariable: string | null = null;
    let valueVariable: string | null = null;
    const rangeVariables: string[] = [];
    const declares = rest.findIndex((token) => token.type === "declare");
    if (declares !== -1) {
      if (keyword !== "range")
        throw new TemplateParseError(
          item.line,
          `unsupported variable declaration in ${keyword}`,
        );
      const names = rest.slice(0, declares);
      const shape = names.map((token) => token.type).join(" ");
      if (shape !== "variable" && shape !== "variable comma variable")
        throw new TemplateParseError(
          item.line,
          "unsupported range variable declaration",
        );
      for (const token of names)
        if (token.type === "variable") {
          if (token.chain.length > 0)
            throw new TemplateParseError(item.line, "bad range variable");
          rangeVariables.push(token.text);
        }
      if (rangeVariables.length === 2) keyVariable = rangeVariables[0]!;
      valueVariable = rangeVariables[rangeVariables.length - 1]!;
      rest = rest.slice(declares + 1);
    }
    if (rest.some((token) => token.type === "assign"))
      throw new TemplateParseError(
        item.line,
        `unsupported assignment in ${keyword}`,
      );
    const command = this.parseCommand(rest, item.line);
    this.scopes.push(new Set(rangeVariables));
    const body = this.parseList();
    this.scopes.pop();
    if (body.terminator === null)
      throw new TemplateParseError(
        item.line,
        `unexpected EOF: unclosed {{${keyword}}}`,
      );
    let otherwise: Node[] | null = null;
    if (body.terminator.kind === "else") {
      this.scopes.push(new Set());
      const rest = this.parseList();
      this.scopes.pop();
      if (rest.terminator === null)
        throw new TemplateParseError(
          item.line,
          `unexpected EOF: unclosed {{${keyword}}} after else`,
        );
      if (rest.terminator.kind === "else")
        throw new TemplateParseError(
          rest.terminator.line,
          "unexpected {{else}}",
        );
      otherwise = rest.nodes;
    }
    if (keyword === "range")
      return {
        kind: "range",
        keyVariable,
        valueVariable,
        subject: command,
        body: body.nodes,
        otherwise,
        line: item.line,
      };
    if (keyword === "with")
      return {
        kind: "with",
        subject: command,
        body: body.nodes,
        otherwise,
        line: item.line,
      };
    return {
      kind: "if",
      condition: command,
      body: body.nodes,
      otherwise,
      line: item.line,
    };
  }

  private parseCommand(tokens: Token[], line: number): Command {
    if (tokens.length === 0)
      throw new TemplateParseError(line, "missing value for command");
    const head = tokens[0]!;
    if (head.type === "ident") {
      if (unsupportedBuiltins.has(head.text))
        throw new TemplateParseError(
          line,
          `unsupported builtin function "${head.text}"`,
        );
      const args = tokens.slice(1).map((token) => this.operand(token, line));
      return { function: head.text, args, line };
    }
    const operand = this.operand(head, line);
    if (tokens.length > 1)
      throw new TemplateParseError(line, "can't give argument to non-function");
    return { function: null, args: [operand], line };
  }

  private operand(token: Token, line: number): Operand {
    switch (token.type) {
      case "dot":
        return { kind: "dot" };
      case "field":
        return { kind: "field", chain: token.chain };
      case "variable":
        this.require(token.text, line);
        return { kind: "variable", name: token.text, chain: token.chain };
      case "string":
        return { kind: "string", value: token.value };
      case "number":
        return { kind: "number", value: Number(token.value) };
      case "bool":
        return { kind: "bool", value: token.value === "true" };
      case "ident":
        throw new TemplateParseError(
          line,
          `unsupported function "${token.text}" as an argument`,
        );
      default:
        throw new TemplateParseError(
          line,
          `unexpected "${token.text}" in command`,
        );
    }
  }
}

/** Parses the template text, failing on the first construct outside the subset. */
export function parseTemplate(source: string): Template {
  const { items, actionCount } = lexItems(source);
  const nodes = new Parser(items).parseTemplate();
  return { nodes, actionCount };
}
