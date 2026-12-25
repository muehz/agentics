import { encodeByteString } from "../../encoding/byte-string.ts";
import { formatFloatV } from "../../encoding/float-v.ts";
import { compareBytes } from "../../encoding/text.ts";
import { escapeHtmlBytes, escapeHtmlText } from "./escape.ts";
import {
  TemplateError,
  type Command,
  type Node,
  type Operand,
  type PrintNode,
  type Template,
} from "./template-parse.ts";

/**
 * Raw `template.HTML` is accepted in text and refused in a quoted attribute.
 * The text may carry
 * malformed bytes as reserved surrogates (see `decodeByteString`).
 */
export class TrustedHtml {
  readonly html: string;

  constructor(html: string) {
    this.html = html;
  }
}

/**
 * The values a template reads. `null` and `undefined` both encode absence.
 * A `number` is a float64 and may print in exponent notation. Use `bigint`
 * for decimal integers. `Uint8Array` holds byte strings. `Map` holds keyed
 * entries. A plain object provides fields or entries in `range`.
 */
export type Value =
  | null
  | undefined
  | boolean
  | number
  | bigint
  | string
  | Uint8Array
  | TrustedHtml
  | readonly Value[]
  | ReadonlyMap<string, Value>
  | { readonly [key: string]: Value };

type TemplateFunction = (...args: Value[]) => Value;
export type TemplateFunctions = Readonly<Record<string, TemplateFunction>>;

export class TemplateExecError extends TemplateError {}
export class TemplateContextError extends TemplateError {}

/** Where a printed action sits: element text or a double-quoted attribute value. */
export type PrintContext = "text" | "attribute";

const builtins: ReadonlySet<string> = new Set(["not", "ne", "len"]);

// ---------------------------------------------------------------------------
// Static context analysis
// ---------------------------------------------------------------------------

type ContextKind =
  | "text"
  | "tagName"
  | "tag"
  | "attrName"
  | "afterAttrName"
  | "beforeValue"
  | "doubleQuoted"
  | "singleQuoted"
  | "unquoted"
  | "rawText"
  | "endTag"
  | "declaration";

interface Context {
  kind: ContextKind;
  /** The element being opened or, for raw text, the element whose body this is. */
  element: string;
  /** The attribute being read or whose value is open. */
  attribute: string;
}

const textContext: Context = { kind: "text", element: "", attribute: "" };

// Elements whose body html/template does not treat as ordinary text.
const rawTextElements = new Set(["script", "style", "textarea", "title"]);

const urlAttributes = new Set([
  "action",
  "archive",
  "background",
  "cite",
  "classid",
  "codebase",
  "data",
  "formaction",
  "href",
  "icon",
  "longdesc",
  "manifest",
  "poster",
  "profile",
  "src",
  "usemap",
  "xmlns",
]);

/**
 * Classifies an attribute name the way html/template's `attrType` does. Only a
 * plain attribute takes the one escaper this evaluator implements.
 */
function attributeKind(
  name: string,
): "plain" | "url" | "script" | "style" | "srcset" {
  let key = name.toLowerCase();
  if (key.startsWith("data-")) key = key.slice(5);
  else {
    const colon = key.indexOf(":");
    if (colon !== -1) {
      if (key.slice(0, colon) === "xmlns") return "url";
      key = key.slice(colon + 1);
    }
  }
  if (key === "srcset") return "srcset";
  if (key === "style") return "style";
  if (urlAttributes.has(key)) return "url";
  if (key.startsWith("on")) return "script";
  if (key.includes("src") || key.includes("uri") || key.includes("url"))
    return "url";
  return "plain";
}

function isSpaceChar(char: string): boolean {
  return (
    char === " " ||
    char === "\t" ||
    char === "\n" ||
    char === "\r" ||
    char === "\f"
  );
}

function isNameChar(char: string): boolean {
  return /[A-Za-z0-9:_-]/.test(char);
}

function sameContext(a: Context, b: Context): boolean {
  return (
    a.kind === b.kind && a.element === b.element && a.attribute === b.attribute
  );
}

function describe(context: Context): string {
  switch (context.kind) {
    case "text":
      return "text";
    case "doubleQuoted":
      return `a double-quoted attribute value (${context.attribute})`;
    case "singleQuoted":
      return `a single-quoted attribute value (${context.attribute})`;
    case "unquoted":
      return `an unquoted attribute value (${context.attribute})`;
    case "rawText":
      return `the body of <${context.element}>`;
    case "tagName":
      return `the name of <${context.element}>`;
    default:
      return `the inside of a <${context.element}> tag`;
  }
}

/** Scans static text, tracking the HTML context it leaves the template in. */
function scanText(start: Context, text: string, firstLine: number): Context {
  let { kind, element, attribute } = start;
  const fail = (index: number, message: string): never => {
    let line = firstLine;
    for (let at = 0; at < index; at++) if (text[at] === "\n") line++;
    throw new TemplateContextError(line, message);
  };
  const closeTag = (): void => {
    if (rawTextElements.has(element)) kind = "rawText";
    else {
      kind = "text";
      element = "";
    }
    attribute = "";
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    switch (kind) {
      case "text": {
        if (char !== "<") break;
        const next = text[index + 1] ?? "";
        if (/[A-Za-z]/.test(next)) {
          kind = "tagName";
          element = "";
        } else if (next === "/" && /[A-Za-z]/.test(text[index + 2] ?? "")) {
          kind = "endTag";
          index++;
        } else if (text.startsWith("<!--", index))
          fail(index, "an HTML comment, which html/template removes");
        else if (next === "!" && /[A-Za-z]/.test(text[index + 2] ?? "")) {
          kind = "declaration";
          index++;
        } else
          fail(
            index,
            'a "<" that does not start a tag, which html/template rewrites',
          );
        break;
      }
      case "tagName":
        if (isNameChar(char)) element += char.toLowerCase();
        else if (isSpaceChar(char) || char === "/") kind = "tag";
        else if (char === ">") closeTag();
        break;
      case "tag":
        if (isSpaceChar(char) || char === "/") break;
        if (char === ">") closeTag();
        else {
          kind = "attrName";
          attribute = char.toLowerCase();
        }
        break;
      case "attrName":
        if (char === "=") kind = "beforeValue";
        else if (isSpaceChar(char)) kind = "afterAttrName";
        else if (char === ">") closeTag();
        else if (char === "/") kind = "tag";
        else attribute += char.toLowerCase();
        break;
      case "afterAttrName":
        if (isSpaceChar(char)) break;
        if (char === "=") kind = "beforeValue";
        else if (char === ">") closeTag();
        else {
          kind = "attrName";
          attribute = char.toLowerCase();
        }
        break;
      case "beforeValue":
        if (isSpaceChar(char)) break;
        if (char === '"') kind = "doubleQuoted";
        else if (char === "'") kind = "singleQuoted";
        else if (char === ">") closeTag();
        else kind = "unquoted";
        break;
      case "doubleQuoted":
        if (char === '"') kind = "tag";
        break;
      case "singleQuoted":
        if (char === "'") kind = "tag";
        break;
      case "unquoted":
        if (isSpaceChar(char)) kind = "tag";
        else if (char === ">") closeTag();
        break;
      case "rawText": {
        if (char === "<") {
          const rest = text.slice(index + 2, index + 2 + element.length);
          const after = text[index + 2 + element.length] ?? "";
          if (
            text[index + 1] === "/" &&
            rest.toLowerCase() === element &&
            (after === "" ||
              isSpaceChar(after) ||
              after === ">" ||
              after === "/")
          ) {
            kind = "endTag";
            index++;
            break;
          }
          if (text.startsWith("<!--", index))
            fail(
              index,
              `an HTML comment in <${element}>, which html/template rewrites`,
            );
        }
        if (
          element === "script" &&
          char === "/" &&
          (text[index + 1] === "/" || text[index + 1] === "*")
        )
          fail(index, "a JavaScript comment, which html/template removes");
        if (element === "style" && char === "/" && text[index + 1] === "*")
          fail(index, "a CSS comment, which html/template removes");
        break;
      }
      case "endTag":
      case "declaration":
        if (char === ">") {
          kind = "text";
          element = "";
          attribute = "";
        }
        break;
    }
  }
  return { kind, element, attribute };
}

function contextOf(
  nodes: readonly Node[],
  start: Context,
  contexts: Map<PrintNode, PrintContext>,
): Context {
  let context = start;
  for (const node of nodes) {
    switch (node.kind) {
      case "text":
        context = scanText(context, node.text, node.line);
        break;
      case "print": {
        if (context.kind === "text") contexts.set(node, "text");
        else if (
          context.kind === "doubleQuoted" &&
          attributeKind(context.attribute) === "plain"
        )
          contexts.set(node, "attribute");
        else
          throw new TemplateContextError(
            node.line,
            `action in ${describe(context)}: only text and a plain double-quoted attribute are supported`,
          );
        break;
      }
      case "declare":
        break;
      case "if":
      case "with": {
        const taken = contextOf(node.body, context, contexts);
        const other = node.otherwise
          ? contextOf(node.otherwise, context, contexts)
          : context;
        if (!sameContext(taken, other))
          throw new TemplateContextError(
            node.line,
            `{{${node.kind}}} branches end in different contexts (${describe(taken)} and ${describe(other)})`,
          );
        context = taken;
        break;
      }
      case "range": {
        const body = contextOf(node.body, context, contexts);
        if (!sameContext(body, context))
          throw new TemplateContextError(
            node.line,
            `{{range}} body ends in a different context (${describe(body)}) than it starts in (${describe(context)})`,
          );
        if (node.otherwise) {
          const other = contextOf(node.otherwise, context, contexts);
          if (!sameContext(other, context))
            throw new TemplateContextError(
              node.line,
              `{{range}} else branch ends in a different context (${describe(other)})`,
            );
        }
        break;
      }
    }
  }
  return context;
}

interface CompiledTemplate {
  readonly contexts: ReadonlyMap<PrintNode, PrintContext>;
  readonly textBuffers: ReadonlyMap<Node, Buffer>;
  readonly blockDeclares: ReadonlyMap<
    Node,
    { readonly body: boolean; readonly otherwise: boolean }
  >;
  readonly requiredFunctions: readonly (readonly [string, number])[];
}

function listHasDeclaration(nodes: readonly Node[]): boolean {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    if (node.kind === "declare" && !node.assign) return true;
  }
  return false;
}

function collectCompiledData(
  nodes: readonly Node[],
  textBuffers: Map<Node, Buffer>,
  blockDeclares: Map<Node, { body: boolean; otherwise: boolean }>,
  seenFuncs: Set<string>,
  requiredFunctions: [string, number][],
): void {
  const recordFunc = (command: Command): void => {
    const name = command.function;
    if (name === null || builtins.has(name) || seenFuncs.has(name)) return;
    seenFuncs.add(name);
    requiredFunctions.push([name, command.line]);
  };
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    switch (node.kind) {
      case "text":
        textBuffers.set(node, Buffer.from(node.text));
        break;
      case "print":
      case "declare":
        recordFunc(node.command);
        break;
      case "if":
        recordFunc(node.condition);
        blockDeclares.set(node, {
          body: listHasDeclaration(node.body),
          otherwise: node.otherwise
            ? listHasDeclaration(node.otherwise)
            : false,
        });
        collectCompiledData(
          node.body,
          textBuffers,
          blockDeclares,
          seenFuncs,
          requiredFunctions,
        );
        if (node.otherwise)
          collectCompiledData(
            node.otherwise,
            textBuffers,
            blockDeclares,
            seenFuncs,
            requiredFunctions,
          );
        break;
      case "with":
      case "range":
        recordFunc(node.subject);
        blockDeclares.set(node, {
          body: listHasDeclaration(node.body),
          otherwise: node.otherwise
            ? listHasDeclaration(node.otherwise)
            : false,
        });
        collectCompiledData(
          node.body,
          textBuffers,
          blockDeclares,
          seenFuncs,
          requiredFunctions,
        );
        if (node.otherwise)
          collectCompiledData(
            node.otherwise,
            textBuffers,
            blockDeclares,
            seenFuncs,
            requiredFunctions,
          );
        break;
    }
  }
}

const compiledTemplates = new WeakMap<Template, CompiledTemplate>();

function compileTemplate(template: Template): CompiledTemplate {
  const cached = compiledTemplates.get(template);
  if (cached) return cached;
  const contexts = new Map<PrintNode, PrintContext>();
  const end = contextOf(template.nodes, textContext, contexts);
  if (end.kind !== "text")
    throw new TemplateContextError(
      1,
      `template ends in a non-text context: ${describe(end)}`,
    );
  const textBuffers = new Map<Node, Buffer>();
  const blockDeclares = new Map<Node, { body: boolean; otherwise: boolean }>();
  const requiredFunctions: [string, number][] = [];
  collectCompiledData(
    template.nodes,
    textBuffers,
    blockDeclares,
    new Set(),
    requiredFunctions,
  );
  const compiled: CompiledTemplate = {
    contexts,
    textBuffers,
    blockDeclares,
    requiredFunctions,
  };
  compiledTemplates.set(template, compiled);
  return compiled;
}

/**
 * Classifies every printed action of the template as text or a double-quoted
 * plain attribute value. Both use the same HTML escape rules. Other contexts
 * and static text that requires rewriting, such as comments or a bare `<`,
 * produce an error naming the line.
 */
export function analyzeContexts(
  template: Template,
): ReadonlyMap<PrintNode, PrintContext> {
  return compileTemplate(template).contexts;
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

class Scope {
  private readonly variables = new Map<string, Value>();
  private readonly parent: Scope | null;

  constructor(parent: Scope | null) {
    this.parent = parent;
  }

  define(name: string, value: Value): void {
    this.variables.set(name, value);
  }

  private resolve(name: string): Scope | null {
    if (this.variables.has(name)) return this;
    for (let scope = this.parent; scope; scope = scope.parent)
      if (scope.variables.has(name)) return scope;
    return null;
  }

  get(name: string): Value {
    return this.resolve(name)?.variables.get(name);
  }

  assign(name: string, value: Value): void {
    const scope = this.resolve(name);
    if (!scope) throw new Error(`undefined variable "${name}"`);
    scope.variables.set(name, value);
  }
}

function isPlainObject(
  value: unknown,
): value is { readonly [key: string]: Value } {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Map) &&
    !(value instanceof Uint8Array) &&
    !(value instanceof TrustedHtml)
  );
}

function kindName(value: Value): string {
  if (value === null || value === undefined) return "nil";
  if (Array.isArray(value)) return "slice";
  if (value instanceof Map) return "map";
  if (value instanceof Uint8Array) return "string";
  if (value instanceof TrustedHtml) return "template.HTML";
  if (typeof value === "object") return "struct";
  if (typeof value === "bigint") return "int";
  if (typeof value === "number") return "float64";
  return typeof value;
}

/**
 * Template truthiness. An empty map or plain object is false. The bundled
 * template's `if` and `with` actions do not test either kind.
 */
function isTrue(value: Value): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "bigint") return value !== 0n;
  if (typeof value === "string") return value !== "";
  if (value instanceof TrustedHtml) return value.html !== "";
  if (value instanceof Uint8Array) return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (value instanceof Map) return value.size > 0;
  return Object.keys(value).length > 0;
}

function sortedKeys(keys: Iterable<string>): string[] {
  return [...keys].sort(compareBytes);
}

function fieldOf(receiver: Value, name: string): Value {
  if (receiver === null || receiver === undefined)
    throw new Error(`nil pointer evaluating .${name}`);
  if (receiver instanceof Map) return receiver.get(name);
  if (isPlainObject(receiver)) {
    if (Object.hasOwn(receiver, name)) return receiver[name];
    throw new Error(`can't evaluate field ${name} in type struct`);
  }
  throw new Error(`can't evaluate field ${name} in type ${kindName(receiver)}`);
}

function lengthOf(value: Value): bigint {
  if (value === null || value === undefined) return 0n;
  if (typeof value === "string") return BigInt(encodeByteString(value).length);
  if (value instanceof TrustedHtml)
    return BigInt(encodeByteString(value.html).length);
  if (value instanceof Uint8Array) return BigInt(value.length);
  if (Array.isArray(value)) return BigInt(value.length);
  if (value instanceof Map) return BigInt(value.size);
  if (isPlainObject(value)) return BigInt(Object.keys(value).length);
  throw new Error(`len of type ${kindName(value)}`);
}

function notEqual(a: Value, b: Value): boolean {
  const integer = (value: Value): value is number | bigint =>
    typeof value === "bigint" ||
    (typeof value === "number" && Number.isInteger(value));
  if (typeof a === "string" && typeof b === "string") return a !== b;
  if (typeof a === "boolean" && typeof b === "boolean") return a !== b;
  if (integer(a) && integer(b)) return BigInt(a) !== BigInt(b);
  if (typeof a === "number" && typeof b === "number") return a !== b;
  throw new Error("incompatible types for comparison");
}

const BUF_TRUE = Buffer.from("true");
const BUF_FALSE = Buffer.from("false");

class Executor {
  private readonly funcs: TemplateFunctions;
  private readonly compiled: CompiledTemplate;
  private readonly root: Value;
  private readonly chunks: Buffer[] = [];

  constructor(
    funcs: TemplateFunctions,
    compiled: CompiledTemplate,
    root: Value,
  ) {
    this.funcs = funcs;
    this.compiled = compiled;
    this.root = root;
  }

  run(nodes: readonly Node[]): Buffer {
    this.walk(nodes, this.root, new Scope(null));
    return Buffer.concat(this.chunks);
  }

  private walk(nodes: readonly Node[], dot: Value, scope: Scope): void {
    const textBuffers = this.compiled.textBuffers;
    const blockDeclares = this.compiled.blockDeclares;
    const contexts = this.compiled.contexts;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]!;
      switch (node.kind) {
        case "text":
          this.chunks.push(textBuffers.get(node)!);
          break;
        case "print":
          this.chunks.push(
            this.print(
              this.command(node.command, dot, scope),
              contexts.get(node) ?? "text",
              node.line,
            ),
          );
          break;
        case "declare": {
          const value = this.command(node.command, dot, scope);
          if (node.assign)
            this.guard(node.line, () => scope.assign(node.name, value));
          else scope.define(node.name, value);
          break;
        }
        case "if": {
          const decl = blockDeclares.get(node)!;
          if (isTrue(this.command(node.condition, dot, scope)))
            this.walk(node.body, dot, decl.body ? new Scope(scope) : scope);
          else if (node.otherwise)
            this.walk(
              node.otherwise,
              dot,
              decl.otherwise ? new Scope(scope) : scope,
            );
          break;
        }
        case "with": {
          const decl = blockDeclares.get(node)!;
          const subject = this.command(node.subject, dot, scope);
          if (isTrue(subject))
            this.walk(node.body, subject, decl.body ? new Scope(scope) : scope);
          else if (node.otherwise)
            this.walk(
              node.otherwise,
              dot,
              decl.otherwise ? new Scope(scope) : scope,
            );
          break;
        }
        case "range":
          this.range(node, dot, scope);
          break;
      }
    }
  }

  private range(
    node: Extract<Node, { kind: "range" }>,
    dot: Value,
    scope: Scope,
  ): void {
    const subject = this.command(node.subject, dot, scope);
    const decl = this.compiled.blockDeclares.get(node)!;
    const hasVars = node.keyVariable !== null || node.valueVariable !== null;
    const needsPerIterScope = decl.body;

    if (Array.isArray(subject)) {
      if (subject.length === 0) {
        if (node.otherwise)
          this.walk(
            node.otherwise,
            dot,
            decl.otherwise ? new Scope(scope) : scope,
          );
        return;
      }
      const reusedScope =
        !needsPerIterScope && hasVars ? new Scope(scope) : scope;
      for (let i = 0; i < subject.length; i++) {
        const value = subject[i]!;
        const inner = needsPerIterScope ? new Scope(scope) : reusedScope;
        if (node.keyVariable !== null) inner.define(node.keyVariable, i);
        if (node.valueVariable !== null)
          inner.define(node.valueVariable, value);
        this.walk(node.body, value, inner);
      }
      return;
    }

    const entries: [Value, Value][] = [];
    if (subject instanceof Map) {
      for (const key of sortedKeys(subject.keys()))
        entries.push([key, subject.get(key)]);
    } else if (isPlainObject(subject)) {
      for (const key of sortedKeys(Object.keys(subject)))
        entries.push([key, subject[key]]);
    } else if (subject !== null && subject !== undefined) {
      throw new TemplateExecError(
        node.line,
        `range can't iterate over a value of type ${kindName(subject)}`,
      );
    }
    if (entries.length === 0) {
      if (node.otherwise)
        this.walk(
          node.otherwise,
          dot,
          decl.otherwise ? new Scope(scope) : scope,
        );
      return;
    }
    const reusedScope =
      !needsPerIterScope && hasVars ? new Scope(scope) : scope;
    for (let i = 0; i < entries.length; i++) {
      const [key, value] = entries[i]!;
      const inner = needsPerIterScope ? new Scope(scope) : reusedScope;
      if (node.keyVariable !== null) inner.define(node.keyVariable, key);
      if (node.valueVariable !== null) inner.define(node.valueVariable, value);
      this.walk(node.body, value, inner);
    }
  }

  private guard<T>(line: number, action: () => T): T {
    try {
      return action();
    } catch (cause) {
      if (cause instanceof TemplateError) throw cause;
      throw new TemplateExecError(
        line,
        cause instanceof Error ? cause.message : String(cause),
      );
    }
  }

  private operand(
    operand: Operand,
    dot: Value,
    scope: Scope,
    line: number,
  ): Value {
    switch (operand.kind) {
      case "dot":
        return dot;
      case "field":
        return this.chain(dot, operand.chain, line);
      case "variable": {
        const base = operand.name === "$" ? this.root : scope.get(operand.name);
        return this.chain(base, operand.chain, line);
      }
      case "string":
      case "number":
      case "bool":
        return operand.value;
    }
  }

  private chain(base: Value, names: readonly string[], line: number): Value {
    let value = base;
    for (let i = 0; i < names.length; i++) {
      try {
        value = fieldOf(value, names[i]!);
      } catch (cause) {
        if (cause instanceof TemplateError) throw cause;
        throw new TemplateExecError(
          line,
          cause instanceof Error ? cause.message : String(cause),
        );
      }
    }
    return value;
  }

  private command(command: Command, dot: Value, scope: Scope): Value {
    const name = command.function;
    if (name === null)
      return this.operand(command.args[0]!, dot, scope, command.line);
    const argNodes = command.args;
    const args: Value[] = [];
    for (let i = 0; i < argNodes.length; i++)
      args.push(this.operand(argNodes[i]!, dot, scope, command.line));
    const user = Object.hasOwn(this.funcs, name) ? this.funcs[name] : undefined;
    if (user) {
      try {
        return user(...args);
      } catch (cause) {
        throw new TemplateExecError(
          command.line,
          `error calling ${name}: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
      }
    }
    return this.guard(command.line, () => this.builtin(name, args));
  }

  private builtin(name: string, args: Value[]): Value {
    const want = name === "ne" ? 2 : 1;
    if (args.length !== want)
      throw new Error(
        `wrong number of args for ${name}: want ${want} got ${args.length}`,
      );
    if (name === "not") return !isTrue(args[0]);
    if (name === "len") return lengthOf(args[0]);
    return notEqual(args[0], args[1]);
  }

  private print(value: Value, context: PrintContext, line: number): Buffer {
    if (typeof value === "string") return escapeHtmlText(value);
    if (value instanceof Uint8Array) return escapeHtmlBytes(value);
    if (typeof value === "boolean") return value ? BUF_TRUE : BUF_FALSE;
    if (typeof value === "number") return escapeHtmlText(formatFloatV(value));
    if (typeof value === "bigint") return Buffer.from(value.toString());
    if (value instanceof TrustedHtml) {
      if (context === "attribute")
        throw new TemplateExecError(
          line,
          "a trusted HTML value in a quoted attribute is not supported (html/template would strip its tags)",
        );
      return Buffer.from(encodeByteString(value.html));
    }
    if (value === null || value === undefined)
      throw new TemplateExecError(line, "cannot print a nil value");
    throw new TemplateExecError(
      line,
      `cannot print a value of type ${kindName(value)}`,
    );
  }
}

/**
 * Runs a parsed template against the data and returns the page bytes. Every
 * printed value is escaped for its context. An unknown function, an unknown
 * field, an absent field chain, an unprintable value
 * or a function that throws aborts the render and no bytes are returned.
 */
export function executeTemplate(
  template: Template,
  data: Value,
  funcs: TemplateFunctions = {},
): Buffer {
  const compiled = compileTemplate(template);
  const req = compiled.requiredFunctions;
  for (let i = 0; i < req.length; i++) {
    const [name, line] = req[i]!;
    if (!Object.hasOwn(funcs, name))
      throw new TemplateExecError(line, `function "${name}" not defined`);
  }
  return new Executor(funcs, compiled, data).run(template.nodes);
}
