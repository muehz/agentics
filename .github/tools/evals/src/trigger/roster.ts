import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  parseAllDocuments,
  visit,
  type Alias,
  type Document,
  type Node,
  type Scalar,
  type YAMLMap,
} from "yaml";
import { fields } from "../encoding/json-write.ts";
import { compareBytes, quoteDiagnostic, trimSpace } from "../encoding/text.ts";
import { yamlText } from "../record/yaml-bytes.ts";
import {
  resolveScalarTag,
  rosterParseOptions,
  scalarText,
  shortTag,
  validateScalarTag,
} from "../record/yaml-scalar.ts";
import type { Root } from "../storage/root.ts";
import { readFile } from "./queries.ts";

/** A skill identity and its full routing description, as read from SKILL.md. */
export interface RosterEntry {
  name: string;
  description: string;
}

/**
 * Write `name` before `description` to keep roster wire order.
 */
export function rosterEntryFields(entry: RosterEntry) {
  return fields([
    ["name", entry.name],
    ["description", entry.description],
  ]);
}

const longTagPrefix = "tag:yaml.org,2002:";

function isMergeKey(node: unknown): boolean {
  return (
    isScalar(node) &&
    scalarText(node) === "<<" &&
    (node.tag === `${longTagPrefix}merge` ||
      ((!node.tag || node.tag === "!") && node.type === "PLAIN"))
  );
}

// yaml.v3's Node.Value for a key: the text of a scalar, the anchor name of an
// alias, and nothing for a collection.
function keyValue(node: unknown): string {
  if (isScalar(node)) return scalarText(node);
  if (isAlias(node)) return node.source;
  return "";
}

type Fields = { name: string; description: string };
type Decoded = { ok: true; value: string } | { ok: false };

// A faithful port of how yaml.v3 decodes a mapping into a struct of two string
// fields, which is where its error texts, its merge-key handling and its
// treatment of duplicate keys come from.
class Decoder {
  readonly errors: string[] = [];
  private readonly counter: LineCounter;
  private readonly doc: Document;
  private readonly active = new Set<Alias>();
  private merged: Set<string> | undefined;

  constructor(doc: Document, counter: LineCounter) {
    this.doc = doc;
    this.counter = counter;
  }

  private line(node: unknown): number {
    const start = (node as Node | null)?.range?.[0] ?? 0;
    return this.counter.linePos(start).line;
  }

  private target(alias: Alias): Node {
    const found = alias.resolve(this.doc);
    if (!found)
      throw new Error(`yaml: unknown anchor '${alias.source}' referenced`);
    return found;
  }

  private enter<T>(alias: Alias, body: (target: Node) => T): T {
    if (this.active.has(alias))
      throw new Error(`yaml: anchor '${alias.source}' value contains itself`);
    this.active.add(alias);
    try {
      return body(this.target(alias));
    } finally {
      this.active.delete(alias);
    }
  }

  private scalar(node: Scalar): Decoded {
    const text = scalarText(node);
    if (node.tag && node.tag !== "!") validateScalarTag(node.tag, text);
    const tag = resolveScalarTag(node);
    if (tag === "!!binary") {
      const source = text.replace(/[\r\n]/gu, "");
      if (
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(
          source,
        )
      )
        throw new Error("yaml: !!binary value contains invalid base64 data");
      return {
        ok: true,
        value: Buffer.from(source, "base64").toString("utf8"),
      };
    }
    if (tag === "!!null") return { ok: false };
    return { ok: true, value: text };
  }

  private duplicates(node: YAMLMap): boolean {
    const before = this.errors.length;
    const kind = (key: unknown): string =>
      isAlias(key)
        ? "alias"
        : isMap(key)
          ? "map"
          : isSeq(key)
            ? "seq"
            : "scalar";
    for (let i = 0; i < node.items.length; i++)
      for (let j = i + 1; j < node.items.length; j++) {
        const a = node.items[i]!.key;
        const b = node.items[j]!.key;
        if (kind(a) === kind(b) && keyValue(a) === keyValue(b))
          this.errors.push(
            `line ${this.line(b)}: mapping key ${quoteDiagnostic(keyValue(b))} already defined at line ${this.line(a)}`,
          );
      }
    return this.errors.length > before;
  }

  private wrongType(node: Node, fallback: string): void {
    const tag = node.tag ? shortTag(node.tag) : fallback;
    // A collection's Value is empty, so a custom tag prints an empty quote.
    const value = tag === "!!seq" || tag === "!!map" ? "" : " ``";
    this.errors.push(
      `line ${this.line(node)}: cannot unmarshal ${tag}${value} into string`,
    );
  }

  // Decoding into a string field: scalars decode, anything else is an error.
  private string(node: unknown): Decoded {
    if (isAlias(node)) return this.enter(node, (target) => this.string(target));
    if (isScalar(node)) return this.scalar(node);
    if (isMap(node)) {
      if (!this.duplicates(node)) this.wrongType(node, "!!map");
    } else if (isSeq(node)) this.wrongType(node, "!!seq");
    return { ok: false };
  }

  private keyText(node: unknown): string | undefined {
    if (isAlias(node))
      return this.enter(node, (target) => this.keyText(target));
    if (!isScalar(node)) return undefined;
    const decoded = this.scalar(node);
    return decoded.ok ? decoded.value : undefined;
  }

  decode(node: unknown, out: Fields): void {
    if (isAlias(node)) {
      this.enter(node, (target) => this.decode(target, out));
      return;
    }
    if (!isMap(node)) return;
    if (this.duplicates(node)) return;
    const merged = this.merged;
    this.merged = undefined;
    const done = new Set<string>();
    let mergeNode: unknown;
    for (const pair of node.items) {
      if (isMergeKey(pair.key)) {
        mergeNode = pair.value;
        continue;
      }
      const key = this.string(pair.key);
      if (!key.ok) continue;
      const name = key.value;
      if (merged) {
        if (merged.has(name)) continue;
        merged.add(name);
      }
      if (name !== "name" && name !== "description") continue;
      if (done.has(name)) {
        this.errors.push(
          `line ${this.line(pair.key)}: field ${name} already set in type trigger.RosterEntry`,
        );
        continue;
      }
      done.add(name);
      const value = this.string(pair.value);
      if (value.ok) out[name] = value.value;
    }
    this.merged = merged;
    if (mergeNode !== undefined) this.merge(node, mergeNode, out);
  }

  private merge(parent: YAMLMap, source: unknown, out: Fields): void {
    const outer = this.merged;
    if (!outer) {
      this.merged = new Set();
      for (const pair of parent.items) {
        const text = this.keyText(pair.key);
        if (text !== undefined) this.merged.add(text);
      }
    }
    const wantMap = (): never => {
      throw new Error(
        "yaml: map merge requires map or sequence of maps as the value",
      );
    };
    const mapOrAlias = (node: unknown): void => {
      if (isAlias(node)) {
        if (!isMap(this.target(node))) wantMap();
      } else if (!isMap(node)) wantMap();
      this.decode(node, out);
    };
    if (isSeq(source)) for (const item of source.items) mapOrAlias(item);
    else mapOrAlias(source);
    this.merged = outer;
  }
}

function splitFrontmatter(rel: string, data: Buffer): Buffer {
  // Split raw bytes so a byte-order mark does not start frontmatter and a
  // body with malformed UTF-8 stays unread.
  const lines = data.toString("latin1").replaceAll("\r\n", "\n").split("\n");
  if (lines.length < 3 || lines[0] !== "---")
    throw new Error(`${rel}: missing frontmatter`);
  const end = lines.indexOf("---", 1);
  if (end < 0) throw new Error(`${rel}: unclosed frontmatter`);
  return Buffer.from(`${lines.slice(1, end).join("\n")}\n`, "latin1");
}

// The reader accepts only these code points, in either encoding.
function isReadable(point: number): boolean {
  return (
    point === 0x09 ||
    point === 0x0a ||
    point === 0x0d ||
    (point >= 0x20 && point <= 0x7e) ||
    point === 0x85 ||
    (point >= 0xa0 && point <= 0xd7ff) ||
    (point >= 0xe000 && point <= 0xfffd) ||
    point >= 0x10000
  );
}

function frontmatterText(rel: string, data: Buffer): string {
  const bytes = splitFrontmatter(rel, data);
  try {
    const decoded = yamlText(bytes);
    if ([...decoded].some((char) => !isReadable(char.codePointAt(0)!)))
      throw new Error("yaml: control characters are not allowed");
    return decoded;
  } catch (cause) {
    throw new Error(`${rel}: invalid frontmatter: ${(cause as Error).message}`);
  }
}

function parseFrontmatter(rel: string, data: Buffer): RosterEntry {
  const text = frontmatterText(rel, data);
  const counter = new LineCounter();
  const docs = parseAllDocuments(text, rosterParseOptions(counter));
  const doc = docs[0];
  const invalid = (message: string): never => {
    throw new Error(`${rel}: invalid frontmatter: ${message}`);
  };
  if (!doc) return invalid("EOF");
  if (doc.errors.length) invalid(`yaml: ${doc.errors[0]!.message}`);
  visit(doc, {
    Alias(_key, alias) {
      if (!alias.resolve(doc))
        invalid(`yaml: unknown anchor '${alias.source}' referenced`);
    },
  });
  const root = doc.contents;
  if (!isMap(root)) throw new Error(`${rel}: frontmatter must be a mapping`);
  if (docs.length > 1)
    throw new Error(`${rel}: frontmatter must contain one document`);
  const decoded: Fields = { name: "", description: "" };
  const decoder = new Decoder(doc, counter);
  try {
    decoder.decode(root, decoded);
    if (decoder.errors.length)
      throw new Error(
        `yaml: unmarshal errors:\n  ${decoder.errors.join("\n  ")}`,
      );
  } catch (cause) {
    throw new Error(
      `${rel}: invalid roster fields: ${(cause as Error).message}`,
    );
  }
  for (const pair of root.items) {
    const key = keyValue(pair.key);
    if (
      (key === "name" || key === "description") &&
      !(isScalar(pair.value) && resolveScalarTag(pair.value) === "!!str")
    )
      throw new Error(`${rel}: roster fields must be strings`);
  }
  return { name: decoded.name, description: decoded.description };
}

/** One skill's SKILL.md: its path, the exact bytes read and the parsed entry. */
export interface CapturedSkill {
  path: string;
  bytes: Buffer;
  entry: RosterEntry;
}

/**
 * Reads each skill's `SKILL.md` once in bytewise directory order. The caller
 * owns `root` and closes it.
 */
export async function captureRoster(root: Root): Promise<CapturedSkill[]> {
  const names = (await root.readDir("skills"))
    .map((entry) => entry.name)
    .sort(compareBytes);
  const captured: CapturedSkill[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    // Follow links and report a broken entry as an error.
    const info = await root.stat(`skills/${name}`);
    if (!info.isDirectory()) continue;
    const rel = `skills/${name}/SKILL.md`;
    const bytes = await readFile(root, rel);
    const entry = parseFrontmatter(rel, bytes);
    if (
      trimSpace(entry.name) === "" ||
      trimSpace(entry.description) === "" ||
      seen.has(entry.name)
    )
      throw new Error(`${rel}: missing or duplicate roster identity`);
    seen.add(entry.name);
    captured.push({ path: rel, bytes, entry });
  }
  return captured;
}

/**
 * Captures each skill's frontmatter in bytewise directory order. The caller
 * owns `root` and closes it.
 */
export async function readRoster(root: Root): Promise<RosterEntry[]> {
  return (await captureRoster(root)).map((skill) => skill.entry);
}
