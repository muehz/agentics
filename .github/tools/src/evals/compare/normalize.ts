export interface RegexMask {
  pattern: RegExp;
  replacement: string;
}

export interface Masks {
  root?: string;
  extra?: readonly RegexMask[];
}

/** Replace only nondeterministic values; spacing and other bytes remain significant. */
export function normalizeText(text: string, masks: Masks = {}): string {
  if (masks.root) {
    const roots = new Set([
      masks.root,
      masks.root.replaceAll("\\", "/"),
      masks.root.replaceAll("/", "\\"),
    ]);
    for (const root of Array.from(roots))
      roots.add(JSON.stringify(root).slice(1, -1));
    for (const root of [...roots].sort((a, b) => b.length - a.length))
      text = text.replaceAll(root, "<ROOT>");
  }
  text = text.replace(
    /\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z\b/g,
    "<TIME>",
  );
  text = text.replace(/\b\d{8}T\d{6}Z\b/g, "<STAMP>");
  text = text.replace(/\b127\.0\.0\.1:\d+\b/g, "<LOOPBACK>");
  text = text.replace(
    /("(?:duration_ms|durationMs)"\s*:\s*)-?\d+(?=\s*[,}])/g,
    "$1<MS>",
  );
  for (const mask of masks.extra ?? [])
    text = text.replace(mask.pattern, mask.replacement);
  return text;
}

/** Leave non-UTF-8 data untouched so normalization cannot hide binary differences. */
export function normalizeBytes(bytes: Uint8Array, masks: Masks = {}): Buffer {
  try {
    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);
    return Buffer.from(normalizeText(text, masks));
  } catch {
    return Buffer.from(bytes);
  }
}
