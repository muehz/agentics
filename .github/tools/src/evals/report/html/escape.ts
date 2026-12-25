import { encodeByteString } from "../../encoding/byte-string.ts";

/**
 * Marks the seven bytes replaced by Go's `html/template` plain escaper
 * (`htmlReplacementTable` with `badRunes` on), all `<= 0x3e`.
 */
const escapableByte = (() => {
  const table = new Uint8Array(0x3f);
  table[0x00] = 1; // U+FFFD (3 bytes)
  table[0x22] = 1; // &#34; (5 bytes)
  table[0x26] = 1; // &amp; (5 bytes)
  table[0x27] = 1; // &#39; (5 bytes)
  table[0x2b] = 1; // &#43; (5 bytes)
  table[0x3c] = 1; // &lt; (4 bytes)
  table[0x3e] = 1; // &gt; (4 bytes)
  return table;
})();

/**
 * Escapes a printed value for text and for a double-quoted attribute value.
 * A byte of a multi-byte character is never in the table, so a byte scan
 * leaves malformed input untouched.
 *
 * Returns a zero-copy view when no escapable byte appears. Otherwise writes
 * into a single growing buffer in one pass using capacity-guarded batches so
 * the hot loop performs no per-byte bounds or growth checks while keeping
 * peak memory proportional to output size.
 */
export function escapeHtmlBytes(bytes: Uint8Array): Buffer {
  const len = bytes.length;
  const buf = Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let first = -1;
  for (let i = 0; i < len; i++) {
    const b = buf[i]!;
    if (b <= 0x3e && escapableByte[b] !== 0) {
      first = i;
      break;
    }
  }
  if (first === -1) return buf;

  let cap = len + Math.max(64, len >> 1);
  let out = Buffer.allocUnsafe(cap);
  if (first > 0) buf.copy(out, 0, 0, first);
  let pos = first;
  let i = first;

  while (i < len) {
    let avail = ((cap - pos) / 5) | 0;
    if (avail < 64) {
      const nextCap = Math.max(cap * 2, pos + (len - i) + 320);
      const grown = Buffer.allocUnsafe(nextCap);
      out.copy(grown, 0, 0, pos);
      out = grown;
      cap = nextCap;
      avail = ((cap - pos) / 5) | 0;
    }
    const batchEnd = i + avail < len ? i + avail : len;
    for (; i < batchEnd; i++) {
      const b = buf[i]!;
      if (b > 0x3e) {
        out[pos++] = b;
        continue;
      }
      switch (b) {
        case 0x22:
          out[pos] = 0x26;
          out[pos + 1] = 0x23;
          out[pos + 2] = 0x33;
          out[pos + 3] = 0x34;
          out[pos + 4] = 0x3b;
          pos += 5;
          break;
        case 0x26:
          out[pos] = 0x26;
          out[pos + 1] = 0x61;
          out[pos + 2] = 0x6d;
          out[pos + 3] = 0x70;
          out[pos + 4] = 0x3b;
          pos += 5;
          break;
        case 0x27:
          out[pos] = 0x26;
          out[pos + 1] = 0x23;
          out[pos + 2] = 0x33;
          out[pos + 3] = 0x39;
          out[pos + 4] = 0x3b;
          pos += 5;
          break;
        case 0x2b:
          out[pos] = 0x26;
          out[pos + 1] = 0x23;
          out[pos + 2] = 0x34;
          out[pos + 3] = 0x33;
          out[pos + 4] = 0x3b;
          pos += 5;
          break;
        case 0x3c:
          out[pos] = 0x26;
          out[pos + 1] = 0x6c;
          out[pos + 2] = 0x74;
          out[pos + 3] = 0x3b;
          pos += 4;
          break;
        case 0x3e:
          out[pos] = 0x26;
          out[pos + 1] = 0x67;
          out[pos + 2] = 0x74;
          out[pos + 3] = 0x3b;
          pos += 4;
          break;
        case 0x00:
          out[pos] = 0xef;
          out[pos + 1] = 0xbf;
          out[pos + 2] = 0xbd;
          pos += 3;
          break;
        default:
          out[pos++] = b;
      }
    }
  }
  return pos === out.length ? out : out.subarray(0, pos);
}

/** Escapes a byte string that carries malformed bytes as reserved surrogates. */
export function escapeHtmlText(text: string): Buffer {
  return escapeHtmlBytes(encodeByteString(text));
}
