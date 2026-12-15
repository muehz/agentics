/** Counts one column per code point or invalid byte. */
export function runeCount(text: string): number {
  let n = 0;
  for (const _ of text) n++;
  return n;
}

/** Pads on the right using code-point width. */
export function padRight(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - runeCount(text)));
}

/** Pads on the left using code-point width. */
export function padLeft(text: string, width: number): string {
  return " ".repeat(Math.max(0, width - runeCount(text))) + text;
}

/**
 * Formats a fixed number of decimal places, optionally with an explicit sign.
 * Rounds from the exact binary value with ties to even, so 0.125 renders as 0.12
 * at two places.
 */
export function formatFixed(x: number, digits: number, plus = false): string {
  if (Number.isNaN(x)) return plus ? "+NaN" : "NaN";
  if (!Number.isFinite(x)) return x > 0 ? "+Inf" : "-Inf";
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(x));
  const bits = view.getBigUint64(0);
  const exponentBits = Number((bits >> 52n) & 0x7ffn);
  const fraction = bits & ((1n << 52n) - 1n);
  const mantissa = exponentBits === 0 ? fraction : fraction | (1n << 52n);
  // |x| = mantissa * 2^exponent exactly.
  const exponent = (exponentBits === 0 ? 1 : exponentBits) - 1075;
  const scaled = mantissa * 10n ** BigInt(digits);
  let rounded: bigint;
  if (exponent >= 0) rounded = scaled << BigInt(exponent);
  else {
    const divisor = 1n << BigInt(-exponent);
    rounded = scaled / divisor;
    const twiceRemainder = (scaled % divisor) * 2n;
    if (
      twiceRemainder > divisor ||
      (twiceRemainder === divisor && (rounded & 1n) === 1n)
    )
      rounded++;
  }
  const text = rounded.toString().padStart(digits + 1, "0");
  const body =
    digits === 0
      ? text
      : `${text.slice(0, -digits)}.${text.slice(text.length - digits)}`;
  const negative = x < 0 || Object.is(x, -0);
  return `${negative ? "-" : plus ? "+" : ""}${body}`;
}
