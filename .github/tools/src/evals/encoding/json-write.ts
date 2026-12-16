import { encodeByteString } from "./byte-string.ts";

/** Lone JavaScript surrogates become U+FFFD in JSON output. */
type FieldValue = readonly [string, unknown];
const wrappers = new WeakSet<object>();
type Tagged =
  | { tag: "fields"; entries: readonly FieldValue[] }
  | { tag: "map"; entries: readonly FieldValue[] }
  | { tag: "int64"; value: bigint };

export function int64(value: bigint): Tagged {
  if (value < -(1n << 63n) || value >= 1n << 63n)
    throw new RangeError("int64 out of range");
  return wrap({ tag: "int64", value });
}

export function fields(entries: readonly FieldValue[]): Tagged {
  return wrap({ tag: "fields", entries });
}
function wrap<T extends Tagged>(value: T): T {
  wrappers.add(value);
  return value;
}
export function sortedMap(record: Record<string, unknown>): Tagged {
  const entries = Object.entries(record).sort(([a], [b]) =>
    Buffer.compare(encodeByteString(a), encodeByteString(b)),
  );
  return wrap({ tag: "map", entries });
}
function quote(text: string): string {
  let output = '"';
  for (const c of text) {
    const code = c.codePointAt(0)!;
    const short: Record<string, string> = {
      '"': '\\"',
      "\\": "\\\\",
      "\n": "\\n",
      "\r": "\\r",
      "\t": "\\t",
      "\b": "\\b",
      "\f": "\\f",
    };
    if (short[c]) output += short[c];
    else if (
      code < 0x20 ||
      code === 0x3c ||
      code === 0x3e ||
      code === 0x26 ||
      code === 0x2028 ||
      code === 0x2029
    )
      output += `\\u${code.toString(16).padStart(4, "0")}`;
    else if (code >= 0xd800 && code <= 0xdfff) output += "\ufffd";
    else output += c;
  }
  return output + '"';
}

function tagged(value: object): value is Tagged {
  return wrappers.has(value);
}

export function marshal(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return quote(value);
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("json: unsupported value");
    return Object.is(value, -0)
      ? "-0"
      : JSON.stringify(value).replace(/e-0(\d+)/, "e-$1");
  }
  if (Array.isArray(value)) return `[${value.map(marshal).join(",")}]`;
  if (typeof value !== "object") throw new TypeError("json: unsupported value");
  if (tagged(value)) {
    switch (value.tag) {
      case "int64":
        return value.value.toString();
      case "fields":
      case "map":
        return `{${value.entries.map(([key, v]) => `${quote(key)}:${marshal(v)}`).join(",")}}`;
    }
  }
  return marshal(sortedMap(value as Record<string, unknown>));
}

export function encodeLine(value: unknown): string {
  return marshal(value) + "\n";
}
