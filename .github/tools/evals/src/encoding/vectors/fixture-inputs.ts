import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { decodeByteString, encodeByteString } from "../byte-string.ts";
import { windowsReparseTags } from "../../platform/testing/fs-fixtures.ts";

export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json };
export type RootBindings = Record<string, string | Buffer | number[]>;
export type Encoding = "bytes" | "utf16";
type PathStyle = "json" | "slash";
export type PathText = {
  $pathText: {
    encoding: Encoding;
    parts: ({ literal: string } | { root: string; style?: PathStyle })[];
  };
};
export type NamedPath = {
  $path: { root: string; encoding: Encoding; relative: string };
};

/** Serialize only explicit JSON values; sorting keys must not reorder semantic arrays. */
export function canonical(value: unknown): string {
  function ordered(item: unknown): Json {
    if (item === null || typeof item === "string" || typeof item === "boolean")
      return item;
    if (typeof item === "number" && Number.isFinite(item)) return item;
    if (Array.isArray(item)) return item.map(ordered);
    if (
      item &&
      typeof item === "object" &&
      Object.getPrototypeOf(item) === Object.prototype
    )
      return Object.fromEntries(
        Object.keys(item)
          .sort()
          .map((key) => [key, ordered((item as Record<string, unknown>)[key])]),
      );
    throw new Error("oracle input is not an explicit JSON value");
  }
  return JSON.stringify(ordered(value));
}

/** Fingerprint the semantic request, excluding physical root bindings at the caller. */
export function fingerprint(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

export function strictBase64(value: unknown): Buffer {
  if (typeof value !== "string") throw new Error("invalid oracle base64");
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value)
    throw new Error("invalid oracle base64");
  return bytes;
}

function unitsBytes(units: readonly number[]): Buffer {
  if (units.some((unit) => !Number.isInteger(unit) || unit < 0 || unit > 65535))
    throw new Error("invalid oracle UTF16 units");
  const result = Buffer.alloc(units.length * 2);
  units.forEach((unit, index) => result.writeUInt16LE(unit, index * 2));
  return result;
}

function bytesFor(
  value: string | Buffer | number[],
  encoding: Encoding,
): Buffer {
  if (encoding === "bytes") {
    if (Array.isArray(value))
      throw new Error("byte path requires bytes, not UTF16 units");
    return typeof value === "string"
      ? Buffer.from(encodeByteString(value))
      : value;
  }
  if (Array.isArray(value)) return unitsBytes(value);
  const text =
    typeof value === "string"
      ? value
      : new TextDecoder("utf-8", { fatal: true }).decode(value);
  return unitsBytes(
    Array.from({ length: text.length }, (_, index) => text.charCodeAt(index)),
  );
}

/** Preserve lexical arguments, including invalid components, without filesystem normalization. */
export function namedPath(
  root: string,
  relative: string | Buffer | number[] = Buffer.alloc(0),
  encoding: Encoding = "bytes",
): NamedPath {
  if (!root) throw new Error("oracle path root is empty");
  return {
    $path: {
      root,
      encoding,
      relative: bytesFor(relative, encoding).toString("base64"),
    },
  };
}

/** Encode roots only in a caller-declared path-bearing field, never opaque file payloads. */
export function pathText(
  value: string | Buffer | number[],
  roots: RootBindings,
  encoding: Encoding = "bytes",
): PathText {
  const data = bytesFor(value, encoding);
  const bindings = Object.entries(roots)
    .flatMap(([root, value]) => {
      const raw = {
        root,
        bytes: bytesFor(value, encoding),
        style: undefined as PathStyle | undefined,
      };
      if (encoding !== "bytes" || Array.isArray(value)) return [raw];
      const text = typeof value === "string" ? value : decodeByteString(value);
      return [
        raw,
        {
          root,
          bytes: Buffer.from(JSON.stringify(text).slice(1, -1)),
          style: "json" as const,
        },
        {
          root,
          bytes: Buffer.from(encodeByteString(text.replaceAll("\\", "/"))),
          style: "slash" as const,
        },
      ];
    })
    .sort(
      (a, b) => b.bytes.length - a.bytes.length || a.root.localeCompare(b.root),
    );
  if (bindings.some(({ bytes }) => bytes.length === 0))
    throw new Error("oracle root is empty");
  const parts: ({ literal: string } | { root: string; style?: PathStyle })[] =
    [];
  let offset = 0;
  while (offset < data.length) {
    let next:
      | { root: string; bytes: Buffer; index: number; style?: PathStyle }
      | undefined;
    for (const binding of bindings) {
      let index = data.indexOf(binding.bytes, offset);
      if (encoding === "utf16")
        while (index >= 0 && index % 2)
          index = data.indexOf(binding.bytes, index + 1);
      if (index >= 0 && (!next || index < next.index))
        next = { ...binding, index };
    }
    if (!next) {
      parts.push({ literal: data.subarray(offset).toString("base64") });
      break;
    }
    if (next.index > offset)
      parts.push({
        literal: data.subarray(offset, next.index).toString("base64"),
      });
    parts.push({
      root: next.root,
      ...(next.style ? { style: next.style } : {}),
    });
    offset = next.index + next.bytes.length;
  }
  return { $pathText: { encoding, parts } };
}

/** Expand a validated path view against this run's declared roots. */
export function expandPathText(
  value: unknown,
  roots: RootBindings,
): Buffer | number[] {
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).join() !== "$pathText"
  )
    throw new Error("invalid oracle path text");
  const shape = (value as PathText).$pathText;
  if (
    !shape ||
    !["bytes", "utf16"].includes(shape.encoding) ||
    !Array.isArray(shape.parts) ||
    Object.keys(shape).sort().join() !== "encoding,parts"
  )
    throw new Error("invalid oracle path text");
  const chunks = shape.parts.map((part) => {
    if (!part || typeof part !== "object")
      throw new Error("invalid oracle path part");
    if (Object.keys(part).join() === "literal" && "literal" in part)
      return strictBase64(part.literal);
    if (
      ["root", "root,style"].includes(Object.keys(part).sort().join()) &&
      "root" in part &&
      typeof part.root === "string" &&
      Object.hasOwn(roots, part.root)
    ) {
      const value = roots[part.root]!;
      if (part.style === undefined) return bytesFor(value, shape.encoding);
      if (
        shape.encoding !== "bytes" ||
        Array.isArray(value) ||
        !["json", "slash"].includes(part.style)
      )
        throw new Error("invalid oracle root style");
      const text = typeof value === "string" ? value : decodeByteString(value);
      return part.style === "json"
        ? Buffer.from(JSON.stringify(text).slice(1, -1))
        : Buffer.from(encodeByteString(text.replaceAll("\\", "/")));
    }
    throw new Error("invalid or undeclared oracle path root");
  });
  const result = Buffer.concat(chunks);
  if (shape.encoding === "bytes") return result;
  if (result.length % 2) throw new Error("invalid oracle UTF16 byte width");
  return Array.from({ length: result.length / 2 }, (_, index) =>
    result.readUInt16LE(index * 2),
  );
}

export interface TreeEntry {
  name: string;
  kind: "absent" | "directory" | "file" | "symlink";
  mode?: number;
  data?: string;
  target?: string;
  reparseTag?: number;
}
/** Validate physical summaries before a recording can supply expected effects. */
export function validateTreeEntries(value: unknown): void {
  if (!Array.isArray(value) || !value.length)
    throw new Error("invalid oracle tree");
  const entries = new Map<string, TreeEntry>();
  for (const entry of value as TreeEntry[]) {
    if (
      !entry ||
      typeof entry !== "object" ||
      !["absent", "file", "directory", "symlink"].includes(entry.kind)
    )
      throw new Error("invalid oracle tree kind");
    const name = strictBase64(entry.name);
    const parts = name.toString("latin1").split("/");
    if (
      name.includes(0) ||
      (name.length &&
        parts.some((part) => !part || part === "." || part === "..")) ||
      entries.has(entry.name)
    )
      throw new Error("invalid or duplicate oracle tree name");
    const allowed = [
      "name",
      "kind",
      ...(entry.kind === "absent" ? [] : ["mode"]),
      ...(entry.kind === "file" ? ["data"] : []),
      ...(entry.kind === "symlink" ? ["target", "reparseTag"] : []),
    ];
    if (Object.keys(entry).some((key) => !allowed.includes(key)))
      throw new Error("invalid oracle tree fields");
    if (
      entry.mode !== undefined &&
      (!Number.isInteger(entry.mode) || entry.mode < 0 || entry.mode > 0o777)
    )
      throw new Error("invalid oracle tree mode");
    if (entry.kind === "file") strictBase64(entry.data);
    if (entry.kind === "symlink") strictBase64(entry.target);
    if (
      entry.reparseTag !== undefined &&
      (!Number.isInteger(entry.reparseTag) ||
        entry.reparseTag <= 0 ||
        entry.reparseTag > 0xffffffff)
    )
      throw new Error("invalid oracle reparse tag");
    if (entry.kind === "absent" && (entry.name !== "" || value.length !== 1))
      throw new Error("invalid oracle absence summary");
    entries.set(entry.name, entry);
  }
  if (!entries.has("")) throw new Error("oracle tree root missing");
  for (const entry of entries.values()) {
    const name = strictBase64(entry.name);
    if (!name.length) continue;
    const index = name.lastIndexOf(47);
    const parent = (
      index < 0 ? Buffer.alloc(0) : name.subarray(0, index)
    ).toString("base64");
    if (entries.get(parent)?.kind !== "directory")
      throw new Error("oracle tree parent is not a directory");
  }
}

/** Observe the owned namespace without following links; retain empty directory leaves. */
export function inputTree(
  root: string | Buffer,
  options: {
    exclude?: string[];
    modes?: boolean;
    windowsReparseTags?: boolean;
  } = {},
): TreeEntry[] {
  const base =
    typeof root === "string" ? Buffer.from(encodeByteString(root)) : root;
  const entries: TreeEntry[] = [];
  const links: { name: Buffer; entry: TreeEntry }[] = [];
  const excluded = new Set(
    (options.exclude ?? []).map((name) =>
      Buffer.from(encodeByteString(name.replaceAll("\\", "/"))).toString(
        "base64",
      ),
    ),
  );
  function recordFile(absolute: Buffer, name: string) {
    const fd = fs.openSync(absolute, "r");
    try {
      const info = fs.fstatSync(fd);
      const mode = options.modes === false ? {} : { mode: info.mode & 0o777 };
      entries.push({
        name,
        kind: "file",
        ...mode,
        data: fs.readFileSync(fd).toString("base64"),
      });
    } finally {
      fs.closeSync(fd);
    }
  }
  function recordSymlink(absolute: Buffer, name: string, target: Buffer) {
    const mode =
      options.modes === false
        ? {}
        : { mode: fs.lstatSync(absolute).mode & 0o777 };
    const entry: TreeEntry = {
      name,
      kind: "symlink",
      ...mode,
      target: target.toString("base64"),
    };
    entries.push(entry);
    links.push({ name: absolute, entry });
  }
  function walkDirectory(
    absolute: Buffer,
    relative: Buffer,
    name: string,
    children: fs.Dirent<Buffer>[],
  ) {
    const mode =
      options.modes === false
        ? {}
        : { mode: fs.lstatSync(absolute).mode & 0o777 };
    entries.push({ name, kind: "directory", ...mode });
    for (const child of children.sort((a, b) => Buffer.compare(a.name, b.name)))
      walk(
        Buffer.concat([absolute, Buffer.from(path.sep), child.name]),
        relative.length
          ? Buffer.concat([relative, Buffer.from("/"), child.name])
          : child.name,
        child,
      );
  }
  function walk(
    absolute: Buffer,
    relative: Buffer,
    dirent?: fs.Dirent<Buffer>,
  ) {
    const name = relative.toString("base64");
    if (excluded.has(name)) return;
    if (dirent) {
      if (dirent.isSymbolicLink()) {
        recordSymlink(
          absolute,
          name,
          fs.readlinkSync(absolute, { encoding: "buffer" }),
        );
      } else if (dirent.isFile()) {
        recordFile(absolute, name);
      } else if (dirent.isDirectory()) {
        walkDirectory(
          absolute,
          relative,
          name,
          fs.readdirSync(absolute, {
            encoding: "buffer",
            withFileTypes: true,
          }),
        );
      } else throw new Error(`unsupported oracle input kind: ${name}`);
      return;
    }
    try {
      const target = fs.readlinkSync(absolute, { encoding: "buffer" });
      recordSymlink(absolute, name, target);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (relative.length === 0 && code === "ENOENT") {
        entries.push({ name, kind: "absent" });
        return;
      }
      if (code !== "EINVAL" && code !== "ENOTSUP" && code !== "UNKNOWN")
        throw error;
    }
    try {
      const children = fs.readdirSync(absolute, {
        encoding: "buffer",
        withFileTypes: true,
      });
      walkDirectory(absolute, relative, name, children);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOTDIR") throw error;
    }
    recordFile(absolute, name);
  }
  walk(base, Buffer.alloc(0));
  if (options.windowsReparseTags && process.platform === "win32") {
    const tags = windowsReparseTags(links.map((link) => link.name));
    links.forEach((link, index) => {
      link.entry.reparseTag = tags[index]!;
    });
  }
  return entries;
}

/** A field allowlist is required before JSON text or base64 is interpreted as a path. */
export function jsonPaths(
  options: {
    text?: string[];
    base64?: string[];
    omit?: string[];
    trees?: string[];
  } = {},
) {
  const matches = (patterns: string[] | undefined, keys: string[]) =>
    patterns?.some((pattern) => {
      const parts = pattern.split(".");
      return (
        parts.length === keys.length &&
        parts.every((part, index) => part === "*" || part === keys[index])
      );
    }) ?? false;
  function visit(
    value: unknown,
    roots: RootBindings,
    decode: boolean,
    keys: string[] = [],
  ): Json {
    const tree = matches(options.trees, keys);
    if (tree && !decode) validateTreeEntries(value);
    const base64 = matches(options.base64, keys);
    if ((base64 || matches(options.text, keys)) && value !== null) {
      if (decode) {
        const data = expandPathText(value, roots);
        if (!Buffer.isBuffer(data))
          throw new Error("JSON field requires byte path codec");
        return base64 ? data.toString("base64") : decodeByteString(data);
      }
      if (typeof value !== "string")
        throw new Error("declared path field must be string or null");
      return pathText(
        base64 ? strictBase64(value) : value,
        roots,
      ) as unknown as Json;
    }
    if (Array.isArray(value)) {
      const result = value.map((item, index) =>
        visit(item, roots, decode, [...keys, String(index)]),
      );
      if (tree && decode) validateTreeEntries(result);
      return result;
    }
    if (tree && decode) throw new Error("invalid oracle tree array");
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value)
          .filter(([key]) => !matches(options.omit, [...keys, key]))
          .map(([key, item]) => [
            key,
            visit(item, roots, decode, [...keys, key]),
          ]),
      );
    canonical(value);
    return value as Json;
  }
  return {
    encode: (value: unknown, roots: RootBindings) => visit(value, roots, false),
    decode: (value: unknown, roots: RootBindings) => visit(value, roots, true),
  };
}
