const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Carries arbitrary bytes in a string without replacing malformed UTF-8. Each
 * invalid byte becomes an unpaired DC80..DCFF surrogate, reserved for that byte.
 * Valid Unicode, including BOM and genuine U+FFFD, retains its ordinary spelling.
 * Independently decoded fragments need not stay canonical when concatenated.
 */
export function decodeByteString(bytes: Uint8Array): string {
  try {
    return decoder.decode(bytes);
  } catch {
    // An invalid UTF-8 byte is decoded separately.
  }
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length;) {
    const first = bytes[offset]!;
    if (first < 0x80) {
      parts.push(String.fromCharCode(first));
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
        parts.push(decoder.decode(bytes.subarray(offset, offset + width)));
        offset += width;
        continue;
      } catch {
        // The next byte may begin a separate valid rune.
      }
    }
    parts.push(String.fromCharCode(0xdc00 + first));
    offset++;
  }
  return parts.join("");
}

/**
 * Reverses reserved unpaired DC80..DCFF byte markers. Valid surrogate pairs take
 * precedence; other lone surrogates retain ordinary UTF-8 replacement behavior.
 * Use this at byte-writing boundaries after composing strings decoded above.
 */
export function encodeByteString(text: string): Uint8Array {
  const parts: Buffer[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) index++;
    } else if (code >= 0xdc80 && code <= 0xdcff) {
      parts.push(
        Buffer.from(text.slice(start, index)),
        Buffer.from([code - 0xdc00]),
      );
      start = index + 1;
    }
  }
  if (start === 0) return Buffer.from(text);
  parts.push(Buffer.from(text.slice(start)));
  return Buffer.concat(parts);
}
