import { encodeByteString } from "../../encoding/byte-string.ts";

/**
 * Replacements of the escaper that Go's `html/template` applies to a plain
 * value in text and in a quoted attribute (`htmlReplacementTable` with
 * `badRunes` on), indexed by byte. Only these seven bytes change; every other
 * byte, valid UTF-8 or not, is copied as is.
 */
const replacements: readonly (Buffer | undefined)[] = (() => {
  const table: (Buffer | undefined)[] = new Array(256).fill(undefined);
  table[0x00] = Buffer.from(String.fromCodePoint(0xfffd));
  table[0x22] = Buffer.from("&#34;");
  table[0x26] = Buffer.from("&amp;");
  table[0x27] = Buffer.from("&#39;");
  table[0x2b] = Buffer.from("&#43;");
  table[0x3c] = Buffer.from("&lt;");
  table[0x3e] = Buffer.from("&gt;");
  return table;
})();

/**
 * Escapes a printed value for text and for a double-quoted attribute value.
 * A byte of a multi-byte character is never in the table, so a byte scan
 * leaves malformed input untouched.
 *
 * The output size is counted first and the result is written into one
 * allocation, so memory stays proportional to the output however many bytes
 * are replaced. Retained evidence can be megabytes of escapable bytes, and a
 * buffer view per replacement would cost many times the output itself.
 */
export function escapeHtmlBytes(bytes: Uint8Array): Buffer {
  let size = bytes.length;
  for (let index = 0; index < bytes.length; index++) {
    const replacement = replacements[bytes[index]!];
    if (replacement !== undefined) size += replacement.length - 1;
  }
  if (size === bytes.length) return Buffer.from(bytes);
  const out = Buffer.allocUnsafe(size);
  let position = 0;
  for (let index = 0; index < bytes.length; index++) {
    const byte = bytes[index]!;
    const replacement = replacements[byte];
    if (replacement === undefined) out[position++] = byte;
    else position += replacement.copy(out, position);
  }
  return out;
}

/** Escapes a byte string that carries malformed bytes as reserved surrogates. */
export function escapeHtmlText(text: string): Buffer {
  return escapeHtmlBytes(encodeByteString(text));
}
