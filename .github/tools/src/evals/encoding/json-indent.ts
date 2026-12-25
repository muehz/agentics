const indentCache: string[] = [
  "\n",
  "\n  ",
  "\n    ",
  "\n      ",
  "\n        ",
  "\n          ",
  "\n            ",
  "\n              ",
  "\n                ",
];

function indentAt(depth: number): string {
  let cached = indentCache[depth];
  if (cached === undefined) {
    cached = "\n" + "  ".repeat(depth);
    indentCache[depth] = cached;
  }
  return cached;
}

/**
 * Re-indents compact JSON text with two spaces per level and one space after
 * each colon. Every element sits on its own line, while empty containers stay
 * on one line. The input must be compact (no whitespace outside strings), as
 * `marshal` from json-write.ts produces; no trailing newline is added.
 */
export function indentJson(compact: string): string {
  const len = compact.length;
  const parts: string[] = [];
  let chunkStart = 0;
  let depth = 0;
  for (let i = 0; i < len; i++) {
    const code = compact.charCodeAt(i);
    if (code === 34) {
      let end = compact.indexOf('"', i + 1);
      while (end !== -1) {
        let slashes = 0;
        for (let k = end - 1; k > i && compact.charCodeAt(k) === 92; k--)
          slashes++;
        if ((slashes & 1) === 0) break;
        end = compact.indexOf('"', end + 1);
      }
      if (end === -1) break;
      i = end;
      continue;
    }
    if (code === 123 || code === 91) {
      const next = compact.charCodeAt(i + 1);
      if (next === 125 || next === 93) {
        i++;
      } else {
        depth++;
        parts.push(compact.slice(chunkStart, i + 1), indentAt(depth));
        chunkStart = i + 1;
      }
    } else if (code === 125 || code === 93) {
      depth--;
      if (i > chunkStart) parts.push(compact.slice(chunkStart, i));
      parts.push(indentAt(depth));
      chunkStart = i;
    } else if (code === 44) {
      parts.push(compact.slice(chunkStart, i + 1), indentAt(depth));
      chunkStart = i + 1;
    } else if (code === 58) {
      parts.push(compact.slice(chunkStart, i + 1), " ");
      chunkStart = i + 1;
    }
  }
  if (chunkStart === 0) return compact;
  if (chunkStart < len) parts.push(compact.slice(chunkStart));
  return parts.join("");
}
