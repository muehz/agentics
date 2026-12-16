import { ContainmentFrameError } from "./windows-containment-framing.ts";

const quote = JSON.stringify;
const invalid: () => never = () => {
  throw new ContainmentFrameError("INVALID_JSON");
};

/** Scan bounds and duplicate top-level op keys without coercing caller data. */
function scan(text: string, checkOp: boolean, maxDepth = 64): void {
  const stack: string[] = [];
  let opSeen = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') {
      const start = i++;
      let closed = false;
      for (; i < text.length; i++) {
        const c = text[i]!;
        if (c === '"') {
          closed = true;
          break;
        }
        if (c.charCodeAt(0) < 0x20) invalid();
        if (c === "\\") {
          const escaped = text[++i];
          if (escaped === "u") {
            if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 1, i + 5))) invalid();
            i += 4;
          } else if (!escaped || !'"\\/bfnrt'.includes(escaped)) invalid();
        }
      }
      if (!closed) invalid();
      if (checkOp && stack.length === 1 && stack[0] === "{") {
        let next = i + 1;
        while (next < text.length && /[\x20\t\r\n]/.test(text[next]!)) next++;
        if (text[next] === ":") {
          let key: unknown;
          try {
            key = JSON.parse(text.slice(start, i + 1));
          } catch {
            invalid();
          }
          if (typeof key === "string" && /^[oO][pP]$/.test(key)) {
            if (opSeen) invalid();
            opSeen = true;
          }
        }
      }
    } else if (ch === "{" || ch === "[") {
      stack.push(ch);
      if (stack.length > maxDepth) invalid();
    } else if (ch === "}" || ch === "]") {
      const open = stack.pop();
      if ((ch === "}" && open !== "{") || (ch === "]" && open !== "["))
        invalid();
    }
  }
  if (stack.length) invalid();
}

/** Check duplicate op keys in a raw data-frame payload before object parsing. */
export function validateInboundFrame(text: string): void {
  scan(text, false, 65);
  const stack: string[] = [];
  let payloadCount = 0,
    payloadStart = -1,
    payloadDepth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') {
      const start = i++;
      for (; i < text.length; i++) {
        if (text[i] === "\\") {
          i++;
          continue;
        }
        if (text[i] === '"') break;
      }
      if (stack.length === 1 && stack[0] === "{") {
        let next = i + 1;
        while (next < text.length && /[\x20\t\r\n]/.test(text[next]!)) next++;
        if (text[next] === ":") {
          let key: unknown;
          try {
            key = JSON.parse(text.slice(start, i + 1));
          } catch {
            invalid();
          }
          if (key === "payload") {
            if (++payloadCount > 1) invalid();
            next++;
            while (next < text.length && /[\x20\t\r\n]/.test(text[next]!))
              next++;
            if (text[next] === "{") payloadStart = next;
          }
        }
      }
    } else if (ch === "{" || ch === "[") {
      stack.push(ch);
      if (i === payloadStart) payloadDepth = stack.length;
    } else if (ch === "}" || ch === "]") {
      if (payloadStart >= 0 && payloadDepth === stack.length && ch === "}") {
        scan(text.slice(payloadStart, i + 1), true);
        payloadStart = -1;
      }
      stack.pop();
    }
  }
}

/** Serialize own data properties without consulting inherited toJSON hooks. */
export function serializeOwnJson(value: unknown): string {
  if (typeof value === "number" && !Number.isFinite(value)) invalid();
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    const text = quote(value);
    return text === undefined ? invalid() : text;
  }
  if (!value || typeof value !== "object") return invalid();
  if (Array.isArray(value)) {
    const pieces: string[] = [];
    for (let i = 0; i < value.length; i++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
      if (!descriptor || !("value" in descriptor)) invalid();
      pieces.push(serializeOwnJson(descriptor.value));
    }
    return `[${pieces.join(",")}]`;
  }
  const pieces: string[] = [];
  for (const key of Object.keys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor)) invalid();
    pieces.push(`${quote(key)}:${serializeOwnJson(descriptor.value)}`);
  }
  return `{${pieces.join(",")}}`;
}

/** Parse bounded JSON into detached deeply frozen values and canonical text. */
export function parseContainmentJson(
  input: unknown,
  control: boolean,
): { value: unknown; text: string } {
  if (typeof input !== "string") return invalid();
  if (Buffer.byteLength(input, "utf8") > 65_536)
    throw new ContainmentFrameError("FRAME_TOO_LARGE");
  scan(input, control);
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch {
    invalid();
  }
  if (control && (!value || typeof value !== "object" || Array.isArray(value)))
    invalid();
  const pending: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  let nodes = 0;
  while (pending.length) {
    const item = pending.pop()!;
    if (++nodes > 10_000 || item.depth > 64) invalid();
    if (typeof item.value === "number" && !Number.isFinite(item.value))
      invalid();
    if (!item.value || typeof item.value !== "object") continue;
    for (const key of Object.keys(item.value)) {
      const descriptor = Object.getOwnPropertyDescriptor(item.value, key);
      if (!descriptor || !("value" in descriptor)) invalid();
      pending.push({ value: descriptor.value, depth: item.depth + 1 });
    }
    Object.freeze(item.value);
  }
  if (control) {
    const opKey = Object.keys(value as object).find((key) =>
      /^[oO][pP]$/.test(key),
    );
    const op =
      opKey === undefined
        ? undefined
        : Object.getOwnPropertyDescriptor(value, opKey)!.value;
    if (typeof op === "string" && /^(?:register|registered|ready)$/i.test(op))
      throw Object.assign(
        new Error("Windows containment: CAPABILITY_UNAVAILABLE"),
        { code: "CAPABILITY_UNAVAILABLE" },
      );
  }
  const text = serializeOwnJson(value);
  if (Buffer.byteLength(text, "utf8") > 65_536)
    throw new ContainmentFrameError("FRAME_TOO_LARGE");
  return { value, text };
}
