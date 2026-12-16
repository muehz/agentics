import { readFileSync } from "node:fs";
import { isUtf8 } from "node:buffer";
import { join } from "node:path";
import {
  parseAllDocuments,
  LineCounter,
  isMap,
  isSeq,
  isScalar,
  isAlias,
  type Node,
} from "yaml";
import { fromNodeError, FilesystemError } from "../platform/fs-error.ts";
import { quoteDiagnostic, oneLine, sortBytes } from "../encoding/text.ts";
import { isDateOnly } from "../encoding/time.ts";
import type { GradingMethod } from "../results/comparison.ts";
import { yamlText } from "./yaml-bytes.ts";
import { validateScalarTag } from "./yaml-scalar.ts";

import { EVALS_RECORD_PATH } from "../repo/eval-paths.ts";
import type { Tree } from "../repo/tree.ts";

export const recordPath = EVALS_RECORD_PATH;
export interface Entry {
  lastEvaluated: string;
  status: string;
  digest: string;
  gradingMethod?: GradingMethod;
}
export interface Settings {
  copilotModel: string;
  copilotVersion: string;
}
export interface EvalRecord {
  modelLaddersReviewed: string;
  settings: Settings;
  skills: Record<string, Entry>;
}
export type { EvalRecord as Record };
export function isValidSkillName(name: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.exec(name)?.[0] === name;
}
export function isDigest(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}
/** Returns the effective method of a validated evaluation record entry. */
export function entryGradingMethod(
  entry: Entry,
): "separate-provider-v1" | null {
  if (entry.status === "not-run") return null;
  if (entry.gradingMethod !== "separate-provider-v1")
    throw new Error(
      `evaluated entry (${quoteDiagnostic(entry.status)}) lacks grading-method separate-provider-v1`,
    );
  return entry.gradingMethod;
}
export function validateEntry(name: string, entry: Entry): void {
  validateEntryFields(name, entry, (_owner, _field, value) =>
    quoteDiagnostic(value),
  );
}
type ValueQuote = (owner: object, field: string, value: string) => string;
function validateEntryFields(
  name: string,
  entry: Entry,
  quote: ValueQuote,
): void {
  if (entry.lastEvaluated !== "never" && !isDateOnly(entry.lastEvaluated))
    throw new Error(
      `skills.${name}.last-evaluated must be never or a YYYY-MM-DD date, got ${quote(entry, "lastEvaluated", entry.lastEvaluated)}`,
    );
  if (!["passing", "needs-revision", "not-run"].includes(entry.status))
    throw new Error(
      `skills.${name}.eval-status must be passing, needs-revision, or not-run, got ${quote(entry, "status", entry.status)}`,
    );
  if (entry.digest !== "" && !isDigest(entry.digest))
    throw new Error(
      `skills.${name}.eval-digest must be 64 lowercase hex, got ${quote(entry, "digest", entry.digest)}`,
    );
  const method = entry.gradingMethod;
  if (entry.status === "not-run") {
    if (method !== undefined)
      throw new Error(
        `skills.${name}.grading-method must be omitted for not-run`,
      );
    return;
  }
  if (method === undefined)
    throw new Error(
      `skills.${name}.grading-method must be separate-provider-v1`,
    );
  if (method !== "separate-provider-v1")
    throw new Error(
      `skills.${name}.grading-method must be separate-provider-v1, got ${quote(entry, "gradingMethod", method)}`,
    );
}
function validate(record: EvalRecord, quote: ValueQuote): void {
  if (!isDateOnly(record.modelLaddersReviewed))
    throw new Error(
      `model-ladders-reviewed must be a YYYY-MM-DD date, got ${quote(record, "modelLaddersReviewed", record.modelLaddersReviewed)}`,
    );
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(record.settings.copilotModel)
  )
    throw new Error(
      `settings.copilot-model must be a model identifier, got ${quote(record.settings, "copilotModel", record.settings.copilotModel)}`,
    );
  if (!/^[0-9]+(?:\.[0-9]+){1,3}$/.test(record.settings.copilotVersion))
    throw new Error(
      `settings.copilot-version must be a dotted numeric version, got ${quote(record.settings, "copilotVersion", record.settings.copilotVersion)}`,
    );
  if (!Object.keys(record.skills).length)
    throw new Error("skills must hold at least one entry");
  for (const name of sortBytes(Object.keys(record.skills))) {
    if (!isValidSkillName(name))
      throw new Error(`skills.${name}: name must be lowercase kebab-case`);
    validateEntryFields(name, record.skills[name]!, quote);
  }
}
type Shape = "Record" | "Settings" | "Entry" | "Skills";
const fields: Record<Exclude<Shape, "Skills">, Record<string, string>> = {
  Record: {
    "model-ladders-reviewed": "modelLaddersReviewed",
    settings: "settings",
    skills: "skills",
  },
  Settings: {
    "copilot-model": "copilotModel",
    "copilot-version": "copilotVersion",
  },
  Entry: {
    "last-evaluated": "lastEvaluated",
    "eval-status": "status",
    "eval-digest": "digest",
    "grading-method": "gradingMethod",
  },
};
function empty(shape: Shape): Record<string, unknown> {
  if (shape === "Record")
    return {
      modelLaddersReviewed: "",
      settings: empty("Settings"),
      skills: {},
    };
  if (shape === "Settings") return { copilotModel: "", copilotVersion: "" };
  if (shape === "Entry") return { lastEvaluated: "", status: "", digest: "" };
  return {};
}
function nullNode(node: Node | null | undefined): boolean {
  if (isScalar(node) && node.tag === "tag:yaml.org,2002:null")
    validateScalarTag(node.tag, node.source ?? String(node.value ?? ""));
  return (
    !node ||
    (isScalar(node) &&
      (node.tag === "tag:yaml.org,2002:null" ||
        (!node.tag &&
          node.type === "PLAIN" &&
          /^(?:|~|null|Null|NULL)$/.test(
            node.source ?? String(node.value ?? ""),
          ))))
  );
}
function scalarText(node: Node | null | undefined): string {
  if (nullNode(node)) return "";
  if (!isScalar(node)) return "";
  validateScalarTag(node.tag, node.source ?? String(node.value ?? ""));
  if (node.tag === "tag:yaml.org,2002:binary") {
    const source = (node.source ?? "").replace(/[\r\n]/g, "");
    if (
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
        source,
      )
    )
      throw new Error("yaml: !!binary value contains invalid base64 data");
    return Buffer.from(source, "base64").toString("utf8");
  }
  return node.source ?? String(node.value ?? "");
}
function quoteBytes(bytes: Buffer): string {
  let result = '"';
  for (let index = 0; index < bytes.length;) {
    const lead = bytes[index]!;
    const width =
      lead < 0x80
        ? 1
        : lead >= 0xc2 && lead <= 0xdf
          ? 2
          : lead >= 0xe0 && lead <= 0xef
            ? 3
            : lead >= 0xf0 && lead <= 0xf4
              ? 4
              : 0;
    if (
      width &&
      index + width <= bytes.length &&
      isUtf8(bytes.subarray(index, index + width))
    ) {
      result += quoteDiagnostic(
        bytes.subarray(index, index + width).toString("utf8"),
      ).slice(1, -1);
      index += width;
    } else {
      result += `\\x${lead.toString(16).padStart(2, "0")}`;
      index++;
    }
  }
  return result + '"';
}
function scalarTag(node: Node): string {
  if (node.tag) return node.tag.replace("tag:yaml.org,2002:", "!!");
  if (isMap(node)) return "!!map";
  if (isSeq(node)) return "!!seq";
  if (isScalar(node) && node.type === "PLAIN") {
    const value = scalarText(node);
    if (/^(?:true|false)$/i.test(value)) return "!!bool";
    if (/^[+-]?(?:[0-9][0-9_]*|0[xob][0-9a-f_]+)$/i.test(value)) return "!!int";
    if (/^[+-]?(?:\d+\.\d*|\.\d+|\d+e[+-]?\d+)$/i.test(value)) return "!!float";
    if (/^\d{4}-\d{2}-\d{2}(?:$|[Tt ])/.test(value)) return "!!timestamp";
  }
  return "!!str";
}

function mappingIndentError(
  node: Node | null | undefined,
  counter: LineCounter,
  errorOffset: number,
): string | undefined {
  if (isSeq(node)) {
    for (const item of node.items) {
      const nested = mappingIndentError(item as Node, counter, errorOffset);
      if (nested) return nested;
    }
  }
  if (!isMap(node)) return;
  const syntax = node.srcToken;
  let offset = syntax?.offset;
  for (const pair of node.items) {
    const item = pair.srcToken;
    if (syntax?.type === "block-map" && item && offset === errorOffset) {
      const key =
        item.start.find((part) => part.type === "explicit-key-ind") ?? item.key;
      if (key && "indent" in key && key.indent !== syntax.indent) {
        // yaml.v3 reports the containing mapping's zero-based context line,
        // falling back to the unexpected key's line when that context is zero.
        // Composer error offsets may instead point at intervening comments.
        const context = counter.linePos(syntax.offset).line - 1;
        const line = context || counter.linePos(key.offset).line - 1;
        return `${line ? `line ${line}: ` : ""}did not find expected key`;
      }
    }
    const nested =
      mappingIndentError(pair.key as Node, counter, errorOffset) ??
      mappingIndentError(pair.value as Node, counter, errorOffset);
    if (nested) return nested;
    // Composer checks each key at the previous value's end, before consuming
    // comments or whitespace. Match that position so later errors cannot win.
    offset = (pair.value as Node | null)?.range?.[2];
  }
}

export function parseRecord(bytes: Uint8Array | string): EvalRecord {
  try {
    const counter = new LineCounter();
    const docs = parseAllDocuments(yamlText(bytes), {
      schema: "failsafe",
      // Tag resolution belongs to consumed values; a merge may shadow invalid source values.
      resolveKnownTags: false,
      uniqueKeys: false,
      lineCounter: counter,
      prettyErrors: false,
      keepSourceTokens: true,
    });
    const doc = docs[0];
    if (!doc) throw new Error("file holds no mapping");
    if (doc.errors.length) {
      if (doc.errors.some((e) => e.message.includes("base64")))
        throw new Error("yaml: !!binary value contains invalid base64 data");
      // BAD_INDENT also covers flow collections; yaml exposes no finer code.
      if (
        doc.errors[0]?.code === "BAD_INDENT" &&
        doc.errors[0].message ===
          "All mapping items must start at the same column"
      ) {
        const message = mappingIndentError(
          doc.contents,
          counter,
          doc.errors[0].pos[0],
        );
        if (message) throw new Error(`yaml: ${message}`);
      }
      throw new Error(`yaml: ${doc.errors.map((e) => e.message).join(" ")}`);
    }
    const errors: string[] = [];
    const active = new Set<Node>();
    const suppliedFields = new WeakMap<object, Set<string>>();
    // YAML binary scalars can contain invalid UTF-8; keep their original bytes
    // until validation so the quoted diagnostics preserve their exact spelling.
    const binaryFields = new WeakMap<object, Map<string, Buffer>>();
    function rememberBinary(
      owner: object,
      field: string,
      node: Node | null | undefined,
    ): void {
      node = resolve(node);
      if (isScalar(node) && node.tag === "tag:yaml.org,2002:binary") {
        const fields = binaryFields.get(owner) ?? new Map<string, Buffer>();
        fields.set(
          field,
          Buffer.from((node.source ?? "").replace(/[\r\n]/g, ""), "base64"),
        );
        binaryFields.set(owner, fields);
      }
    }
    const line = (node: Node) => counter.linePos(node.range?.[0] ?? 0).line;
    const resolve = (
      node: Node | null | undefined,
    ): Node | null | undefined => {
      if (isAlias(node)) {
        const target = node.resolve(doc);
        if (!target)
          throw new Error(`yaml: unknown anchor '${node.source}' referenced`);
        return target;
      }
      return node;
    };
    function wrong(node: Node, target: string): void {
      let value = "";
      if (!isSeq(node) && !isMap(node)) {
        const text = scalarText(node);
        const b = Buffer.from(text);
        value = ` \`${b.length > 10 ? b.subarray(0, 7).toString() + "..." : text}\``;
      }
      errors.push(
        `line ${line(node)}: cannot unmarshal ${scalarTag(node)}${value} into ${target}`,
      );
    }
    function string(node: Node | null | undefined): string {
      node = resolve(node);
      if (nullNode(node)) return "";
      if (!isScalar(node)) {
        if (node) wrong(node, "string");
        return "";
      }
      return scalarText(node);
    }
    function mapping(
      input: Node | null | undefined,
      shape: Shape,
      excluded: ReadonlySet<string> = new Set(),
    ): Record<string, unknown> {
      const node = resolve(input);
      const output = empty(shape);
      if (nullNode(node)) return output;
      if (!isMap(node)) {
        if (node)
          wrong(
            node,
            shape === "Skills"
              ? "map[string]evalrecord.Entry"
              : `evalrecord.${shape}`,
          );
        return output;
      }
      if (active.has(node))
        throw new Error("yaml: alias value contains itself");
      active.add(node);
      try {
        let duplicate = false;
        for (let i = 0; i < node.items.length; i++)
          for (let j = i + 1; j < node.items.length; j++) {
            const a = node.items[i]!.key as Node;
            const b = node.items[j]!.key as Node;
            const nodeValue = (n: Node) =>
              isScalar(n)
                ? (n.source ?? String(n.value ?? ""))
                : isAlias(n)
                  ? n.source
                  : "";
            if (
              a &&
              b &&
              a.constructor === b.constructor &&
              nodeValue(a) === nodeValue(b)
            ) {
              errors.push(
                `line ${line(b)}: mapping key ${quoteDiagnostic(nodeValue(b))} already defined at line ${line(a)}`,
              );
              duplicate = true;
            }
          }
        if (duplicate) return output;
        let merge: Node | null | undefined;
        const set = new Set<string>();
        suppliedFields.set(output, set);
        for (const pair of node.items) {
          const key = resolve(pair.key as Node);
          const raw = pair.value as Node;
          if (
            isScalar(key) &&
            key.source === "<<" &&
            (key.tag === "tag:yaml.org,2002:merge" ||
              (!key.tag && key.type === "PLAIN"))
          ) {
            merge = raw;
            continue;
          }
          if (nullNode(key)) continue;
          if (!isScalar(key)) {
            if (key) wrong(key, "string");
            continue;
          }
          const name = string(key);
          const field =
            shape === "Skills" ? name : (fields[shape][name] ?? name);
          // Skip shadowed merge values before decoding, even when they have the wrong type.
          if (excluded.has(field)) continue;
          if (shape === "Skills") {
            Object.defineProperty(output, name, {
              value: mapping(raw, "Entry"),
              writable: true,
              enumerable: true,
              configurable: true,
            });
            set.add(name);
            continue;
          }
          const prop = Object.hasOwn(fields[shape], name)
            ? fields[shape][name]
            : undefined;
          if (!prop) {
            if (key)
              errors.push(
                `line ${line(key)}: field ${name} not found in type evalrecord.${shape}`,
              );
            continue;
          }
          output[prop] =
            shape === "Record" && name === "settings"
              ? mapping(raw, "Settings")
              : shape === "Record" && name === "skills"
                ? mapping(raw, "Skills")
                : string(raw);
          rememberBinary(output, prop, raw);
          set.add(prop);
        }
        if (merge) {
          const sources = resolve(merge);
          const list = isSeq(sources) ? sources.items : [sources];
          for (const source of list) {
            const target = resolve(source as Node);
            if (!isMap(target))
              throw new Error(
                "yaml: map merge requires map or sequence of maps as the value",
              );
            const values = mapping(
              target,
              shape,
              new Set([...excluded, ...set]),
            );
            for (const key of suppliedFields.get(values) ?? [])
              if (!set.has(key)) {
                Object.defineProperty(output, key, {
                  value: values[key],
                  writable: true,
                  enumerable: true,
                  configurable: true,
                });
                set.add(key);
                const binary = binaryFields.get(values)?.get(key);
                if (binary) {
                  const fields =
                    binaryFields.get(output) ?? new Map<string, Buffer>();
                  fields.set(key, binary);
                  binaryFields.set(output, fields);
                }
              }
          }
        }
        return output;
      } finally {
        active.delete(node);
      }
    }
    const record = mapping(
      doc.contents as Node,
      "Record",
    ) as unknown as EvalRecord;
    if (errors.length)
      throw new Error(`yaml: unmarshal errors: ${errors.join(" ")}`);
    if (docs.length > 1) throw new Error("more than one YAML document");
    validate(record, (owner, field, value) => {
      const bytes = binaryFields.get(owner)?.get(field);
      return bytes ? quoteBytes(bytes) : quoteDiagnostic(value);
    });
    return record;
  } catch (error) {
    throw new Error(
      `${recordPath}: ${oneLine(error instanceof Error ? error.message : String(error))}`,
    );
  }
}
function readError(error: unknown): never {
  if (error instanceof FilesystemError) {
    const wrapped = new FilesystemError(error.op, error.path, error.kind, "");
    wrapped.message = `${recordPath}: ${error.message}`;
    throw wrapped;
  }
  throw new Error(
    `${recordPath}: ${error instanceof Error ? error.message : String(error)}`,
    { cause: error },
  );
}
export function readRecord(root: string): EvalRecord {
  const path = join(root, recordPath);
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    return readError(
      fromNodeError("open", path, error as NodeJS.ErrnoException),
    );
  }
  return parseRecord(bytes);
}
export function readRecordTree(tree: Tree): EvalRecord {
  let bytes: Buffer;
  try {
    bytes = tree.readFile(recordPath);
  } catch (error) {
    return readError(error);
  }
  return parseRecord(bytes);
}
export function freshnessProblem(
  record: EvalRecord,
  name: string,
  digest: () => string,
): string {
  const entry = Object.hasOwn(record.skills, name)
    ? record.skills[name]
    : undefined;
  if (!entry || entry.status !== "passing") return "";
  if (!isDigest(entry.digest))
    return "passing requires eval-digest: <64 lowercase hex>; re-evaluate or set not-run";
  let current: string;
  try {
    current = digest();
  } catch (error) {
    return `cannot verify passing evaluation: ${error instanceof Error ? error.message : String(error)}`;
  }
  return current === entry.digest
    ? ""
    : "passing evaluation does not match current content; re-evaluate or set not-run";
}
export function settingsLines(settings: Settings): string {
  return `copilot-model=${settings.copilotModel}\ncopilot-version=${settings.copilotVersion}\n`;
}
