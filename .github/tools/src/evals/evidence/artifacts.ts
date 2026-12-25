import { createHash } from "node:crypto";
import { isNotExist } from "../platform/fs-error.ts";
import {
  decodeScannedString,
  quoteCharacter,
  scanStringFast,
  type StringScanFlags,
} from "../encoding/json-lex.ts";
import { simpleFoldKey, toLower } from "../encoding/text.ts";
import { portablePath } from "../storage/paths.ts";
import { readFileBounded, type RootedOpener } from "../storage/read.ts";
import type {
  Artifact,
  ArtifactDeclaration,
  Case,
  Transcript,
} from "./bindings.ts";
import type { JsonValue } from "./json-stream.ts";

export const maxArtifactBytes = 1 << 20;
export const maxArtifactTotalBytes = 4 << 20;
export const maxArtifacts = 32;

function padded(number: number): string {
  return number < 0
    ? `-${String(-number).padStart(2, "0")}`
    : String(number).padStart(3, "0");
}
export function artifactName(
  provider: string,
  turn: number,
  index: number,
): string {
  return artifactStageName(`${provider}.turn-${padded(turn)}`, index);
}
export function artifactStageName(stage: string, index: number): string {
  return `${stage}.artifact-${padded(index + 1)}.bin`;
}
export function declarationsForTurn(
  c: Case,
  turn: number,
): ArtifactDeclaration[] {
  return (c.artifacts ?? []).filter(
    (a) => a.turn === turn || a.turn === BigInt(turn),
  );
}
export function validateDeclarations(c: Case): void {
  const declarations = c.artifacts ?? [];
  if (c.version === 1 || c.version === 1n) {
    if (declarations.length)
      throw new Error("observation version 1 cannot declare artifacts");
    return;
  }
  if (declarations.length === 0 || declarations.length > maxArtifacts)
    throw new Error("observation version 2 requires 1..32 artifacts");
  const files = new Set(c.files ?? []);
  for (const file of files) {
    if (
      toLower(file).startsWith("outputs/") ||
      simpleFoldKey(file) === simpleFoldKey("outputs")
    )
      throw new Error(
        "observation artifact outputs must be absent from supplied files",
      );
  }
  const ids = new Set((c.assertions ?? []).map((a) => a.id));
  const paths = new Set<string>();
  for (const a of declarations) {
    if (a.turn < 1 || a.turn > (c.turns ?? []).length)
      throw new Error("observation artifact turn out of range");
    if (!files.has(a.source))
      throw new Error("observation artifact source must be a supplied file");
    if (!ids.has(a.assertion_id))
      throw new Error("observation artifact assertion ID unknown");
    try {
      portablePath(a.path);
      if (!a.path.startsWith("outputs/")) throw new Error();
    } catch {
      throw new Error("observation artifact output path unsafe");
    }
    const key = toLower(a.path);
    for (const prior of paths) {
      if (key.startsWith(prior + "/") || prior.startsWith(key + "/"))
        throw new Error("observation artifact output paths overlap");
    }
    if (paths.has(key))
      throw new Error("observation artifact output path duplicate");
    paths.add(key);
  }
}

export function preflightArtifacts(
  c: Case,
  files: ReadonlyMap<string, Uint8Array>,
): void {
  const counted = new Set<string>();
  let total = 0;
  for (const a of c.artifacts ?? []) {
    const original = files.get(a.source);
    if (original === undefined)
      throw new Error(
        "observation artifact source unavailable in configuration",
      );
    if (original.length > maxArtifactBytes)
      throw new Error("observation artifact source exceeds per-file limit");
    if (counted.has(a.source)) continue;
    counted.add(a.source);
    total += original.length;
    if (total > maxArtifactTotalBytes)
      throw new Error("observation artifact sources exceed total limit");
  }
}

const BASE64_VALID = (() => {
  const table = new Uint8Array(256);
  for (let i = 65; i <= 90; i++) table[i] = 1; // A-Z
  for (let i = 97; i <= 122; i++) table[i] = 1; // a-z
  for (let i = 48; i <= 57; i++) table[i] = 1; // 0-9
  table[43] = 1; // +
  table[47] = 1; // /
  return table;
})();

// Single-pass byte-level JSON parser matching json.Unmarshal syntax diagnostics
// and Go per-byte invalid UTF-8 replacement while preserving duplicate members.
function inputValue(input: Uint8Array): JsonValue {
  const buf = Buffer.isBuffer(input)
    ? input
    : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const len = buf.length;
  let position = 0;
  const strFlags: StringScanFlags = { hasEscape: false, hasNonAscii: false };

  const space = () => {
    while (position < len) {
      const b = buf[position]!;
      if (b === 32 || b === 9 || b === 13 || b === 10) position++;
      else break;
    }
  };

  function failMessage(message: string): never {
    throw new SyntaxError(message);
  }
  function truncated(): never {
    return failMessage("unexpected end of JSON input");
  }
  function fail(context: string, at = position): never {
    if (at >= len) return truncated();
    return failMessage(
      `invalid character ${quoteCharacter(buf, at, len)} ${context}`,
    );
  }

  const readString = (): string => {
    const start = position;
    position = scanStringFast(buf, position, truncated, failMessage, strFlags);
    return decodeScannedString(
      buf,
      start,
      position,
      strFlags.hasEscape,
      strFlags.hasNonAscii,
      false,
    );
  };

  type Frame =
    | {
        kind: "object";
        state: number; // 0=first, 1=key, 2=after
        key: string;
        members: [string, JsonValue][];
      }
    | {
        kind: "array";
        state: number; // 0=first, 2=after
        elements: JsonValue[];
      };
  const stack: Frame[] = [];

  const readAtomOrOpen = (): JsonValue | undefined => {
    space();
    if (position >= len) truncated();
    const b = buf[position]!;
    if (b === 123) {
      if (stack.length === 10000) fail("exceeded max depth");
      stack.push({ kind: "object", state: 0, key: "", members: [] });
      position++;
      return undefined;
    }
    if (b === 91) {
      if (stack.length === 10000) fail("exceeded max depth");
      stack.push({ kind: "array", state: 0, elements: [] });
      position++;
      return undefined;
    }
    if (b === 34) {
      return { kind: "string", raw: "", value: readString() };
    }
    if (b === 116 || b === 102 || b === 110) {
      const lit = b === 116 ? "true" : b === 102 ? "false" : "null";
      for (let i = 1; i < lit.length; i++) {
        const at = position + i;
        if (at >= len) truncated();
        if (buf[at] !== lit.charCodeAt(i))
          fail(`in literal ${lit} (expecting '${lit[i]}')`, at);
      }
      position += lit.length;
      return b === 110
        ? { kind: "null", raw: "null", value: null }
        : { kind: "boolean", raw: lit, value: b === 116 };
    }
    if (b === 45 || (b >= 48 && b <= 57)) {
      const start = position;
      if (b === 45) position++;
      if (position >= len) fail("in numeric literal");
      const first = buf[position]!;
      if (first === 48) {
        position++;
      } else if (first >= 49 && first <= 57) {
        position++;
        while (position < len && buf[position]! >= 48 && buf[position]! <= 57)
          position++;
      } else {
        fail("in numeric literal");
      }
      if (position < len && buf[position] === 46) {
        position++;
        if (position >= len || buf[position]! < 48 || buf[position]! > 57)
          fail("in numeric literal");
        position++;
        while (position < len && buf[position]! >= 48 && buf[position]! <= 57)
          position++;
      }
      if (position < len && (buf[position] === 101 || buf[position] === 69)) {
        position++;
        if (position < len && (buf[position] === 43 || buf[position] === 45))
          position++;
        if (position >= len || buf[position]! < 48 || buf[position]! > 57)
          fail("in numeric literal");
        position++;
        while (position < len && buf[position]! >= 48 && buf[position]! <= 57)
          position++;
      }
      const raw = buf.toString("latin1", start, position);
      return { kind: "number", raw, value: Number(raw) };
    }
    return fail("looking for beginning of value");
  };

  let current = readAtomOrOpen();
  while (true) {
    if (current !== undefined) {
      if (stack.length === 0) break;
      const top = stack[stack.length - 1]!;
      if (top.kind === "object") top.members.push([top.key, current]);
      else top.elements.push(current);
      top.state = 2;
      current = undefined;
    }
    space();
    if (position >= len) truncated();
    const top = stack[stack.length - 1]!;
    const b = buf[position]!;
    if (top.kind === "object") {
      if (top.state === 0 && b === 125) {
        position++;
        stack.pop();
        current = { kind: "object", raw: "", members: top.members };
        continue;
      }
      if (top.state === 2) {
        if (b === 125) {
          position++;
          stack.pop();
          current = { kind: "object", raw: "", members: top.members };
          continue;
        }
        if (b !== 44) fail("after object key:value pair");
        position++;
        space();
        if (position >= len) truncated();
        if (buf[position] !== 34)
          fail("looking for beginning of object key string");
      } else if (b !== 34) {
        fail("looking for beginning of object key string");
      }
      top.key = readString();
      space();
      if (position >= len) truncated();
      if (buf[position] !== 58) fail("after object key");
      position++;
      current = readAtomOrOpen();
    } else {
      if (top.state === 0 && b === 93) {
        position++;
        stack.pop();
        current = { kind: "array", raw: "", elements: top.elements };
        continue;
      }
      if (top.state === 2) {
        if (b === 93) {
          position++;
          stack.pop();
          current = { kind: "array", raw: "", elements: top.elements };
          continue;
        }
        if (b !== 44) fail("after array element");
        position++;
      }
      current = readAtomOrOpen();
    }
  }
  space();
  if (position !== len) fail("after top-level value");
  return current;
}

// Standard padded base64 ignores CR/LF, accepts nonzero padding bits, and reports
// corrupt offsets in UTF-8 bytes. Buffer.from alone silently accepts bad input.
function byteString(text: string): Buffer {
  const len = text.length;
  let position = 0;
  const corrupt = (offset: number): never => {
    throw new Error(`illegal base64 data at input byte ${offset}`);
  };
  while (position < len) {
    for (let j = 0; j < 4; j++) {
      if (position === len) {
        if (j === 0) return Buffer.from(text, "base64");
        corrupt(position - j);
      }
      const code = text.charCodeAt(position++);
      if (code < 128 && BASE64_VALID[code] === 1) continue;
      if (code === 10 || code === 13) {
        j--;
        continue;
      }
      if (code !== 61 || j < 2) corrupt(position - 1);
      if (j === 2) {
        while (
          position < len &&
          (text.charCodeAt(position) === 10 || text.charCodeAt(position) === 13)
        )
          position++;
        if (position === len) corrupt(len);
        if (text.charCodeAt(position) !== 61) corrupt(position - 1);
        position++;
      }
      while (
        position < len &&
        (text.charCodeAt(position) === 10 || text.charCodeAt(position) === 13)
      )
        position++;
      if (position < len) corrupt(position);
      return Buffer.from(text, "base64");
    }
  }
  return Buffer.from(text, "base64");
}
function byteMap(inputs: Uint8Array): ReadonlyMap<string, Uint8Array> {
  const root = inputValue(inputs);
  const files = new Map<string, Uint8Array>();
  if (root.kind === "null") return files;
  const kind = (v: JsonValue) => (v.kind === "boolean" ? "bool" : v.kind);
  if (root.kind !== "object")
    throw new TypeError(
      `json: cannot unmarshal ${kind(root)} into Go value of type map[string][]uint8`,
    );
  let failure: Error | undefined;
  for (const [key, value] of root.members!) {
    const pointer = key.replaceAll("~", "~0").replaceAll("/", "~1");
    const field = `json: cannot unmarshal ${kind(value)} into ${key === "" ? "Go value" : `Go struct field .${pointer}`} of type []uint8`;
    let data: Buffer = Buffer.alloc(0);
    if (value.kind === "string") {
      try {
        data = byteString(value.value as string);
      } catch (cause) {
        failure ??= new TypeError(`${field}: ${(cause as Error).message}`);
      }
    } else if (value.kind === "array") {
      data = Buffer.alloc(value.elements!.length);
      for (const [index, element] of value.elements!.entries()) {
        if (element.kind === "null") continue;
        if (
          element.kind === "number" &&
          /^\d+$/.test(element.raw) &&
          Number(element.raw) <= 255
        )
          data[index] = Number(element.raw);
        else
          failure ??= new TypeError(
            `json: cannot unmarshal ${kind(element)}${element.kind === "number" ? ` ${element.raw}` : ""} into .${pointer}.${index} of type uint8`,
          );
      }
    } else if (value.kind !== "null") failure ??= new TypeError(field);
    files.set(key, data);
  }
  if (failure) throw failure;
  return files;
}

export async function validateStoredArtifacts(
  root: RootedOpener,
  c: Case,
  t: Transcript,
  inputs: Uint8Array,
): Promise<void> {
  if ((c.version === 2 || c.version === 2n) && t.provider !== "codex")
    throw new Error("observation version 2 supports Codex only");
  let files: ReadonlyMap<string, Uint8Array>;
  try {
    files = byteMap(inputs);
  } catch (cause) {
    throw new Error(
      `observation artifact retained inputs: ${(cause as Error).message}`,
      { cause },
    );
  }
  validateDeclarations(c);
  preflightArtifacts(c, files);
  const total = { bytes: 0 };
  for (const [ti, turn] of (t.turns ?? []).entries()) {
    await validateArtifactRecords(
      root,
      declarationsForTurn(c, ti + 1),
      turn.artifacts,
      files,
      (ai) => artifactName(t.provider, ti + 1, ai),
      total,
    );
  }
}

export async function validateArtifactRecords(
  root: RootedOpener,
  declarations: readonly ArtifactDeclaration[] | null | undefined,
  records: readonly Artifact[] | null | undefined,
  files: ReadonlyMap<string, Uint8Array>,
  name: (index: number) => string,
  total: { bytes: number },
  equality?: ((index: number, record: Artifact) => void | Promise<void>) | null,
): Promise<void> {
  declarations ??= [];
  records ??= [];
  if (records.length !== declarations.length)
    throw new Error("observation artifact declaration inventory mismatch");
  for (const [ai, record] of records.entries()) {
    const declaration = declarations[ai]!;
    if (
      record.path !== declaration.path ||
      record.source !== declaration.source ||
      record.assertion_id !== declaration.assertion_id ||
      record.present == null ||
      record.matches == null
    )
      throw new Error("observation artifact metadata mismatch");
    if (record.file !== name(ai))
      throw new Error("observation artifact retained filename mismatch");
    if (equality) await equality(ai, record);
    let data: Buffer | undefined;
    let failure: unknown;
    try {
      data = await readFileBounded(root, name(ai), maxArtifactBytes);
    } catch (cause) {
      failure = cause;
    }
    if (!record.present) {
      if (
        !isNotExist(failure) ||
        (record.bytes !== 0 && record.bytes !== 0n) ||
        record.sha256 !== "" ||
        record.matches
      )
        throw new Error("observation missing artifact metadata inconsistent");
      continue;
    }
    if (failure)
      throw new Error(
        `observation artifact retained bytes: ${(failure as Error).message}`,
        { cause: failure },
      );
    total.bytes += data!.length;
    if (total.bytes > maxArtifactTotalBytes)
      throw new Error("observation artifact captures exceed total limit");
    if (
      (record.bytes !== data!.length &&
        record.bytes !== BigInt(data!.length)) ||
      record.sha256 !== createHash("sha256").update(data!).digest("hex")
    )
      throw new Error("observation artifact digest or size mismatch");
    if (
      !equality &&
      record.matches !==
        data!.equals(files.get(record.source) ?? Buffer.alloc(0))
    )
      throw new Error("observation artifact equality mismatch");
  }
}
