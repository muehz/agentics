const LIMIT = 1n << 63n;
const units: Record<string, bigint> = {
  ns: 1n,
  us: 1000n,
  µs: 1000n,
  μs: 1000n,
  ms: 1000000n,
  s: 1000000000n,
  m: 60000000000n,
  h: 3600000000000n,
};

export class DurationParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GoDurationError";
  }
}

function quoteTime(text: string): string {
  let result = '"';
  for (const byte of Buffer.from(text)) {
    if (byte >= 128 || byte < 32)
      result += `\\x${byte.toString(16).padStart(2, "0")}`;
    else if (byte === 34 || byte === 92)
      result += `\\${String.fromCharCode(byte)}`;
    else result += String.fromCharCode(byte);
  }
  return result + '"';
}

export function parseDuration(text: string): bigint {
  const invalid = (): never => {
    throw new DurationParseError(`time: invalid duration ${quoteTime(text)}`);
  };
  const missing = (): never => {
    throw new DurationParseError(
      `time: missing unit in duration ${quoteTime(text)}`,
    );
  };
  let i = 0;
  const negative = text[0] === "-";
  if (text[0] === "+" || negative) i++;
  if (text.slice(i) === "0") return 0n;
  if (i === text.length) return invalid();
  let total = 0n;
  while (i < text.length) {
    const match = /^(\d*)(?:\.(\d*))?/.exec(text.slice(i))!;
    const whole = match[1] ?? "";
    const frac = match[2] ?? "";
    if (!whole && !frac) return invalid();
    i += match[0].length;
    const unitStart = i;
    while (i < text.length && !/[0-9.]/.test(text[i]!)) i++;
    if (i === unitStart) return missing();
    const key = text.slice(unitStart, i);
    const unit = Object.hasOwn(units, key) ? units[key] : undefined;
    if (unit === undefined)
      throw new DurationParseError(
        `time: unknown unit ${quoteTime(key)} in duration ${quoteTime(text)}`,
      );
    const integer = BigInt(whole || "0");
    if (integer > LIMIT || integer * unit > LIMIT) return invalid();
    let fraction = 0n;
    let scale = 1;
    let full = false;
    for (const digit of frac) {
      if (full) continue;
      const next = fraction * 10n + BigInt(digit);
      if (fraction > (LIMIT - 1n) / 10n || next > LIMIT) {
        full = true;
        continue;
      }
      fraction = next;
      scale *= 10;
    }
    const part =
      integer * unit +
      BigInt(Math.trunc(Number(fraction) * (Number(unit) / scale)));
    total += part;
    if (total > LIMIT) return invalid();
  }
  if (!negative && total === LIMIT) return invalid();
  return negative ? -total : total;
}

function fractional(value: bigint, digits: number): string {
  if (value === 0n) return "";
  return `.${value.toString().padStart(digits, "0").replace(/0+$/, "")}`;
}

export function formatDuration(nanoseconds: bigint): string {
  if (nanoseconds === 0n) return "0s";
  const sign = nanoseconds < 0n ? "-" : "";
  let n = nanoseconds < 0n ? -nanoseconds : nanoseconds;
  if (n < 1000000000n) {
    if (n < 1000n) return `${sign}${n}ns`;
    const unit = n < 1000000n ? 1000n : 1000000n;
    return `${sign}${n / unit}${fractional(n % unit, unit === 1000n ? 3 : 6)}${unit === 1000n ? "µs" : "ms"}`;
  }
  const hours = n / 3600000000000n;
  n %= 3600000000000n;
  const minutes = n / 60000000000n;
  n %= 60000000000n;
  const seconds = n / 1000000000n;
  return `${sign}${hours ? `${hours}h` : ""}${hours || minutes ? `${minutes}m` : ""}${seconds}${fractional(n % 1000000000n, 9)}s`;
}

export function isDateOnly(text: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1]!;
}
