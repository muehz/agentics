import { createHash } from "node:crypto";
import { isNotExist } from "../platform/fs-error.ts";
import {
  quoteDiagnostic,
  simpleFoldKey,
  toLower,
  trimSpace,
} from "../encoding/text.ts";
import { portablePath } from "../storage/paths.ts";
import { readFileBounded, type RootedOpener } from "../storage/read.ts";
import type {
  Artifact,
  ArtifactDeclaration,
  Case,
  Transcript,
} from "./bindings.ts";
import { decodeValues, type JsonValue } from "./json-stream.ts";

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

// Replace each malformed UTF-8 byte separately to preserve byte positions.
function inputText(bytes: Buffer): string {
  const text = bytes.toString("utf8");
  if (!text.includes("\ufffd")) return text;
  const chunks: string[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let start = 0;
  for (let offset = 0; offset < bytes.length;) {
    const first = bytes[offset]!;
    if (first < 0x80) {
      offset++;
      continue;
    }
    const width =
      first >= 0xc2 && first <= 0xdf
        ? 2
        : first >= 0xe0 && first <= 0xef
          ? 3
          : first >= 0xf0 && first <= 0xf4
            ? 4
            : 0;
    if (width && offset + width <= bytes.length) {
      try {
        decoder.decode(bytes.subarray(offset, offset + width));
        offset += width;
        continue;
      } catch {
        /* An invalid leading byte consumes one byte. */
      }
    }
    chunks.push(bytes.subarray(start, offset).toString("utf8"), "\ufffd");
    start = ++offset;
  }
  chunks.push(bytes.subarray(start).toString("utf8"));
  return chunks.join("");
}

// Validate complete syntax before typed assignment, as json.Unmarshal does.
// The ordered stream decoder supplies raw numbers and duplicate map members.
function inputValue(input: Uint8Array): JsonValue {
  const bytes = Buffer.from(input);
  // Latin-1 keeps scanner offsets in original bytes, including malformed UTF-8.
  const text = bytes.toString("latin1");
  let position = 0;
  type Frame = {
    kind: "object" | "array";
    state: "first" | "key" | "colon" | "value" | "after";
  };
  const stack: Frame[] = [];
  const space = () => {
    while (/[ \t\r\n]/.test(text[position] ?? "")) position++;
  };
  const fail = (context: string): never => {
    if (position >= text.length)
      throw new SyntaxError("unexpected end of JSON input");
    const char = String.fromCodePoint(
      bytes.subarray(position).toString("utf8").codePointAt(0)!,
    );
    const invalid =
      char === "\ufffd" &&
      !bytes.subarray(position, position + 3).equals(Buffer.from("\ufffd"));
    const quoted = invalid
      ? `\\x${bytes[position]!.toString(16).padStart(2, "0")}`
      : char === "'"
        ? "\\'"
        : char === '"'
          ? '"'
          : quoteDiagnostic(char).slice(1, -1);
    throw new SyntaxError(`invalid character '${quoted}' ${context}`);
  };
  const escapeError = (start: number, end: number): never => {
    const sequence = bytes.subarray(start, end);
    const decoded = sequence.toString("utf8");
    const needsQuote = Array.from(decoded).some(
      (char) =>
        char === "`" ||
        char === "\ufffd" ||
        trimSpace(char) === "" ||
        (char !== "\\" &&
          char !== '"' &&
          quoteDiagnostic(char).slice(1, -1).startsWith("\\")),
    );
    let quoted = `\`${decoded}\``;
    if (needsQuote) {
      quoted = '"';
      for (let offset = 0; offset < sequence.length;) {
        const char = String.fromCodePoint(
          sequence.subarray(offset).toString("utf8").codePointAt(0)!,
        );
        const encoded = Buffer.from(char);
        if (
          !sequence.subarray(offset, offset + encoded.length).equals(encoded)
        ) {
          quoted += `\\x${sequence[offset++]!.toString(16).padStart(2, "0")}`;
        } else {
          quoted += quoteDiagnostic(char).slice(1, -1);
          offset += encoded.length;
        }
      }
      quoted += '"';
    }
    throw new SyntaxError(`invalid escape sequence ${quoted} in string`);
  };
  const string = () => {
    position++;
    while (position < text.length) {
      const char = text[position++]!;
      if (char === '"') return;
      if (char.charCodeAt(0) < 32) {
        position--;
        fail("in string");
      }
      if (char !== "\\") continue;
      const start = position - 1;
      const escaped = text[position++];
      if (escaped === undefined) fail("");
      if (escaped === "u") {
        for (let i = 0; i < 4; i++) {
          if (position >= text.length) fail("");
          if (!/[0-9a-fA-F]/.test(text[position]!)) {
            escapeError(start, Math.min(start + 6, text.length));
          }
          position++;
        }
      } else if (!'"\\/bfnrt'.includes(escaped!)) {
        escapeError(start, position);
      }
    }
    fail("");
  };
  const value = () => {
    space();
    const char = text[position];
    if (char === "{" || char === "[") {
      if (stack.length === 10000) fail("exceeded max depth");
      stack.push({ kind: char === "{" ? "object" : "array", state: "first" });
      position++;
    } else if (char === '"') string();
    else if (char === "t" || char === "f" || char === "n") {
      const literal = char === "t" ? "true" : char === "f" ? "false" : "null";
      for (const expected of literal) {
        if (text[position] !== expected)
          fail(`in literal ${literal} (expecting '${expected}')`);
        position++;
      }
    } else if (char === "-" || /[0-9]/.test(char ?? "")) {
      if (char === "-") position++;
      if (text[position] === "0") position++;
      else {
        if (!/[1-9]/.test(text[position] ?? "")) fail("in numeric literal");
        while (/[0-9]/.test(text[position] ?? "")) position++;
      }
      if (text[position] === ".") {
        position++;
        if (!/[0-9]/.test(text[position] ?? "")) fail("in numeric literal");
        while (/[0-9]/.test(text[position] ?? "")) position++;
      }
      if (text[position] === "e" || text[position] === "E") {
        position++;
        if (text[position] === "+" || text[position] === "-") position++;
        if (!/[0-9]/.test(text[position] ?? "")) fail("in numeric literal");
        while (/[0-9]/.test(text[position] ?? "")) position++;
      }
    } else fail("looking for beginning of value");
  };
  value();
  while (stack.length) {
    space();
    const frame = stack.at(-1)!;
    const close = frame.kind === "object" ? "}" : "]";
    if (frame.state === "first" && text[position] === close) {
      stack.pop();
      position++;
      continue;
    }
    if (frame.state === "first" || frame.state === "key") {
      if (frame.kind === "object") {
        if (text[position] !== '"')
          fail("looking for beginning of object key string");
        string();
        frame.state = "colon";
      } else {
        frame.state = "after";
        value();
      }
    } else if (frame.state === "colon") {
      if (text[position] !== ":") fail("after object key");
      position++;
      frame.state = "value";
    } else if (frame.state === "value") {
      frame.state = "after";
      value();
    } else {
      if (text[position] === close) {
        stack.pop();
        position++;
      } else if (text[position] === ",") {
        position++;
        frame.state = frame.kind === "object" ? "key" : "value";
      } else
        fail(
          frame.kind === "object"
            ? "after object key:value pair"
            : "after array element",
        );
    }
  }
  space();
  if (position !== text.length) fail("after top-level value");
  return decodeValues(inputText(bytes)).next().value!;
}

// Standard padded base64 ignores CR/LF, accepts nonzero padding bits, and reports
// corrupt offsets in UTF-8 bytes. Buffer.from alone silently accepts bad input.
function byteString(text: string): Buffer {
  const bytes = Buffer.from(text);
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let position = 0;
  const corrupt = (offset: number): never => {
    throw new Error(`illegal base64 data at input byte ${offset}`);
  };
  while (position < bytes.length) {
    for (let j = 0; j < 4; j++) {
      if (position === bytes.length) {
        if (j === 0) return Buffer.from(text, "base64");
        corrupt(position - j);
      }
      const byte = bytes[position++]!;
      if (alphabet.includes(String.fromCharCode(byte))) continue;
      if (byte === 10 || byte === 13) {
        j--;
        continue;
      }
      if (byte !== 61 || j < 2) corrupt(position - 1);
      if (j === 2) {
        while (bytes[position] === 10 || bytes[position] === 13) position++;
        if (position === bytes.length) corrupt(bytes.length);
        if (bytes[position] !== 61) corrupt(position - 1);
        position++;
      }
      while (bytes[position] === 10 || bytes[position] === 13) position++;
      if (position < bytes.length) corrupt(position);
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
