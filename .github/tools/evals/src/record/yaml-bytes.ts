/** Decode the BOM-selected encodings accepted by the authoritative YAML reader. */
export function yamlText(input: Uint8Array | string): string {
  if (typeof input === "string") return input;
  const bytes = Buffer.from(input);
  const little = bytes[0] === 0xff && bytes[1] === 0xfe;
  const big = bytes[0] === 0xfe && bytes[1] === 0xff;
  if (!little && !big) {
    // Reject malformed sequences before Buffer decoding can replace them.
    for (let offset = 0; offset < bytes.length;) {
      const lead = bytes[offset]!;
      const width =
        lead < 0x80
          ? 1
          : (lead & 0xe0) === 0xc0
            ? 2
            : (lead & 0xf0) === 0xe0
              ? 3
              : (lead & 0xf8) === 0xf0
                ? 4
                : 0;
      if (!width) throw new Error("yaml: invalid leading UTF-8 octet");
      if (offset + width > bytes.length)
        throw new Error("yaml: incomplete UTF-8 octet sequence");
      let point = lead & (width === 1 ? 0x7f : 0x7f >> width);
      for (let index = 1; index < width; index++) {
        const next = bytes[offset + index]!;
        if ((next & 0xc0) !== 0x80)
          throw new Error("yaml: invalid trailing UTF-8 octet");
        point = (point << 6) + (next & 0x3f);
      }
      if (width > 1 && point < [0, 0, 0x80, 0x800, 0x10000][width]!)
        throw new Error("yaml: invalid length of a UTF-8 sequence");
      if ((point >= 0xd800 && point <= 0xdfff) || point > 0x10ffff)
        throw new Error("yaml: invalid Unicode character");
      offset += width;
    }
    return bytes.toString("utf8");
  }
  const unit = (offset: number): number =>
    little ? bytes.readUInt16LE(offset) : bytes.readUInt16BE(offset);
  let text = "";
  for (let offset = 2; offset < bytes.length;) {
    if (offset + 2 > bytes.length)
      throw new Error("yaml: incomplete UTF-16 character");
    let point = unit(offset);
    offset += 2;
    if (point >= 0xdc00 && point <= 0xdfff)
      throw new Error("yaml: unexpected low surrogate area");
    if (point >= 0xd800 && point <= 0xdbff) {
      if (offset + 2 > bytes.length)
        throw new Error("yaml: incomplete UTF-16 surrogate pair");
      const low = unit(offset);
      if (low < 0xdc00 || low > 0xdfff)
        throw new Error("yaml: expected low surrogate area");
      offset += 2;
      point = 0x10000 + ((point - 0xd800) << 10) + low - 0xdc00;
    }
    if (!(
      point === 9 ||
      point === 10 ||
      point === 13 ||
      (point >= 0x20 && point <= 0x7e) ||
      point === 0x85 ||
      (point >= 0xa0 && point <= 0xd7ff) ||
      (point >= 0xe000 && point <= 0xfffd) ||
      point >= 0x10000
    ))
      throw new Error("yaml: control characters are not allowed");
    text += String.fromCodePoint(point);
  }
  return text;
}
