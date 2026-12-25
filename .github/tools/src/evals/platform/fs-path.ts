import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";

const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function hasSurrogate(name: string): boolean {
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdfff) return true;
  }
  return false;
}

/** Decode pathname bytes into Windows UTF-16 units, accepting WTF-8 surrogates. */
export function windowsPathUnits(name: string): number[] {
  const len = name.length;
  // Without UTF-16 surrogates, encodeByteString produces valid UTF-8 for the
  // exact BMP scalar values in `name`, so UTF-16 units are identical to charCodes.
  const fast: number[] = [];
  let surrogate = false;
  for (let i = 0; i < len; i++) {
    const code = name.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdfff) {
      surrogate = true;
      break;
    }
    fast.push(code);
  }
  if (!surrogate) return fast;

  const bytes = encodeByteString(name);
  const result: number[] = [];
  for (let i = 0; i < bytes.length;) {
    const first = bytes[i]!;
    if (
      first === 0xed &&
      bytes[i + 1]! >= 0xa0 &&
      bytes[i + 1]! <= 0xbf &&
      bytes[i + 2]! >= 0x80 &&
      bytes[i + 2]! <= 0xbf
    ) {
      result.push(
        ((first & 15) << 12) |
          ((bytes[i + 1]! & 63) << 6) |
          (bytes[i + 2]! & 63),
      );
      i += 3;
      continue;
    }
    const width =
      first < 128
        ? 1
        : first >= 0xc2 && first <= 0xdf
          ? 2
          : first >= 0xe0 && first <= 0xef
            ? 3
            : first >= 0xf0 && first <= 0xf4
              ? 4
              : 0;
    if (width && i + width <= bytes.length) {
      try {
        const text = utf8Decoder.decode(bytes.subarray(i, i + width));
        for (let j = 0; j < text.length; j++) result.push(text.charCodeAt(j));
        i += width;
        continue;
      } catch {
        /* Each invalid byte becomes a separate replacement character. */
      }
    }
    result.push(0xfffd);
    i++;
  }
  return result;
}

/** Accept only complete native UTF-16 unit arrays at protocol boundaries. */
export function isWindowsPathUnits(value: unknown): value is number[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) return false;
    const unit = value[i];
    if (!Number.isInteger(unit) || unit < 0 || unit > 0xffff) return false;
  }
  return true;
}

/** Carry Windows UTF-16 names as canonical WTF-8 byte strings. */
export function fromWindowsPathUnits(units: readonly number[]): string {
  if (!Array.isArray(units)) throw new TypeError("invalid Windows path units");
  const len = units.length;
  let surrogate = false;
  for (let i = 0; i < len; i++) {
    if (!(i in units)) throw new TypeError("invalid Windows path units");
    const unit = units[i]!;
    if (!Number.isInteger(unit) || unit < 0 || unit > 0xffff)
      throw new TypeError("invalid Windows path units");
    if (unit >= 0xd800 && unit <= 0xdfff) surrogate = true;
  }
  if (!surrogate) {
    if (len <= 4096) return String.fromCharCode(...units);
    const chunks: string[] = [];
    for (let i = 0; i < len; i += 4096) {
      chunks.push(String.fromCharCode(...units.slice(i, i + 4096)));
    }
    return chunks.join("");
  }
  const bytes: number[] = [];
  for (let i = 0; i < len; i++) {
    let unit = units[i]!;
    const next = units[i + 1];
    if (
      unit >= 0xd800 &&
      unit <= 0xdbff &&
      next !== undefined &&
      next >= 0xdc00 &&
      next <= 0xdfff
    ) {
      unit = 0x10000 + ((unit - 0xd800) << 10) + next - 0xdc00;
      i++;
    }
    if (unit < 0x80) bytes.push(unit);
    else if (unit < 0x800) bytes.push(0xc0 | (unit >> 6), 0x80 | (unit & 63));
    else if (unit < 0x10000)
      bytes.push(
        0xe0 | (unit >> 12),
        0x80 | ((unit >> 6) & 63),
        0x80 | (unit & 63),
      );
    else
      bytes.push(
        0xf0 | (unit >> 18),
        0x80 | ((unit >> 12) & 63),
        0x80 | ((unit >> 6) & 63),
        0x80 | (unit & 63),
      );
  }
  return decodeByteString(Uint8Array.from(bytes));
}

/** Preserve pathname bytes at Node's native filesystem boundary. */
export function nodeFsPath(
  name: string,
  platform: NodeJS.Platform = process.platform,
): string | Buffer {
  // Without UTF-16 surrogates, `name` contains only valid BMP scalar values
  // whose UTF-8 encoding matches Node's native string encoding identically.
  if (!hasSurrogate(name)) return name;
  const required = Buffer.from(
    encodeByteString(
      platform === "win32"
        ? fromWindowsPathUnits(windowsPathUnits(name))
        : name,
    ),
  );
  return Buffer.from(name).equals(required) ? name : required;
}
