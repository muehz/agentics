import type {
  DocumentOptions,
  LineCounter,
  ParseOptions,
  Scalar,
  SchemaOptions,
} from "yaml";
import { isDateOnly } from "../encoding/time.ts";

/** The tags a plain scalar can resolve to under yaml.v3. */
export type PlainTag =
  | "!!str"
  | "!!bool"
  | "!!null"
  | "!!int"
  | "!!float"
  | "!!timestamp"
  | "!!merge";

/** The parse options the roster readers share; `parseRecord` keeps its own. */
export function rosterParseOptions(
  lineCounter: LineCounter,
): ParseOptions & DocumentOptions & SchemaOptions {
  return {
    schema: "failsafe",
    // Tag resolution belongs to the values that are consumed.
    resolveKnownTags: false,
    uniqueKeys: false,
    lineCounter,
    prettyErrors: false,
  };
}

const longTagPrefix = "tag:yaml.org,2002:";

export function shortTag(tag: string): string {
  return tag.startsWith(longTagPrefix)
    ? `!!${tag.slice(longTagPrefix.length)}`
    : tag;
}

export function scalarText(node: Scalar): string {
  return node.source ?? String(node.value ?? "");
}

// The yaml.v3 resolve table decides from the first byte whether a plain scalar
// can be anything but a string; every other first byte is a string outright.
const mapped = new Map<string, PlainTag>([
  ...["true", "True", "TRUE", "false", "False", "FALSE"].map(
    // Stryker disable next-line ArrowFunction: the mutant makes the module throw while loading
    (text) => [text, "!!bool"] as const,
  ),
  // Stryker disable next-line ArrowFunction: the mutant makes the module throw while loading
  ...["", "~", "null", "Null", "NULL"].map((text) => [text, "!!null"] as const),
  ...[
    ".nan",
    ".NaN",
    ".NAN",
    ".inf",
    ".Inf",
    ".INF",
    "+.inf",
    "+.Inf",
    "+.INF",
    "-.inf",
    "-.Inf",
    "-.INF",
  ].map(
    // Stryker disable next-line ArrowFunction: the mutant makes the module throw while loading
    (text) => [text, "!!float"] as const,
  ),
  ["<<", "!!merge"],
]);

function resolveHint(text: string): "N" | "M" | "." | "D" | "S" | undefined {
  if (text === "") return "N";
  const first = text[0]!;
  if (first === "+" || first === "-") return "S";
  if (first >= "0" && first <= "9") return "D";
  if ("yYnNtTfFoO~<".includes(first)) return "M";
  if (first === ".") return ".";
  return undefined;
}

// A layout space in this YAML timestamp subset matches one or more spaces.
export function isPlainYamlTimestamp(value: string): boolean {
  const date = /^(\d{4})-(\d{1,2})-(\d{1,2})(.*)$/su.exec(value);
  if (
    !date ||
    !isDateOnly(
      `${date[1]}-${date[2]!.padStart(2, "0")}-${date[3]!.padStart(2, "0")}`,
    )
  )
    return false;
  if (!date[4]) return true;
  const time =
    /^(?:[Tt](\d{1,2}):(\d{1,2}):(\d{1,2})(?:[.,]\d+)?(Z|[+-]\d{2}:\d{2})| +(\d{1,2}):(\d{1,2}):(\d{1,2})(?:[.,]\d+)?)$/u.exec(
      date[4],
    );
  if (!time) return false;
  const hour = Number(time[1] ?? time[5]);
  const minute = Number(time[2] ?? time[6]);
  const second = Number(time[3] ?? time[7]);
  const zone = time[4];
  return (
    hour < 24 &&
    minute < 60 &&
    second < 60 &&
    (!zone ||
      zone === "Z" ||
      (Number(zone.slice(1, 3)) <= 24 && Number(zone.slice(4)) <= 60))
  );
}

// strconv.ParseInt (signed text, int64 range) or ParseUint (unsigned text,
// uint64 range) with base 0, after the underscores are gone: the value, or
// undefined when the text is not an integer in range.
export function parseYamlInteger(plain: string): bigint | undefined {
  const signed = plain[0] === "+" || plain[0] === "-";
  const unsigned = signed ? plain.slice(1) : plain;
  let digits = unsigned;
  let radix = 10;
  if (/^0[xX]/u.test(unsigned)) {
    radix = 16;
    digits = unsigned.slice(2);
  } else if (/^0[bB]/u.test(unsigned)) {
    radix = 2;
    digits = unsigned.slice(2);
  } else if (/^0[oO]/u.test(unsigned)) {
    radix = 8;
    digits = unsigned.slice(2);
  } else if (unsigned.length > 1 && unsigned[0] === "0") {
    radix = 8;
    digits = unsigned.slice(1);
  }
  const pattern =
    radix === 16
      ? /^[0-9a-fA-F]+$/u
      : radix === 8
        ? /^[0-7]+$/u
        : radix === 2
          ? /^[01]+$/u
          : /^[0-9]+$/u;
  if (!pattern.test(digits)) return undefined;
  const magnitude = BigInt(
    (radix === 16 ? "0x" : radix === 8 ? "0o" : radix === 2 ? "0b" : "") +
      digits,
  );
  if (!signed) return magnitude < 1n << 64n ? magnitude : undefined;
  if (plain[0] === "-") return magnitude <= 1n << 63n ? -magnitude : undefined;
  return magnitude < 1n << 63n ? magnitude : undefined;
}

export function resolvePlainTag(text: string): PlainTag {
  const hint = resolveHint(text);
  if (hint === undefined) return "!!str";
  const known = mapped.get(text);
  if (known !== undefined) return known;
  if (hint === ".")
    return /^\.[0-9](?:_?[0-9])*(?:[eE][-+]?[0-9](?:_?[0-9])*)?$/u.test(text) &&
      Number.isFinite(Number(text.replaceAll("_", "")))
      ? "!!float"
      : "!!str";
  if (hint !== "D" && hint !== "S") return "!!str";
  if (isPlainYamlTimestamp(text)) return "!!timestamp";
  const plain = text.replaceAll("_", "");
  if (parseYamlInteger(plain) !== undefined) return "!!int";
  if (
    /^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?$/u.test(
      plain,
    ) &&
    Number.isFinite(Number(plain))
  )
    return "!!float";
  return "!!str";
}

/**
 * The tag yaml.v3 gives a scalar node: an explicit tag as written (long
 * built-in tags shortened; a bare `!` counts as none), `!!str` for a quoted or
 * block scalar, and otherwise what a plain scalar resolves to.
 */
export function resolveScalarTag(node: Scalar): string {
  if (node.tag && node.tag !== "!") return shortTag(node.tag);
  if (node.type !== "PLAIN") return "!!str";
  return resolvePlainTag(scalarText(node));
}

function timestamp(value: string): boolean {
  const date = /^(\d{4})-(\d{1,2})-(\d{1,2})(.*)$/.exec(value);
  if (
    !date ||
    !isDateOnly(
      `${date[1]}-${date[2]!.padStart(2, "0")}-${date[3]!.padStart(2, "0")}`,
    )
  )
    return false;
  if (!date[4]) return true;
  const time =
    /^(?:[Tt](\d{1,2}):(\d{1,2}):(\d{1,2})(?:[.,]\d+)?(Z|[+-]\d{2}:\d{2})| (\d{1,2}):(\d{1,2}):(\d{1,2})(?:[.,]\d+)?)$/.exec(
      date[4],
    );
  if (!time) return false;
  const hour = Number(time[1] ?? time[5]);
  const minute = Number(time[2] ?? time[6]);
  const second = Number(time[3] ?? time[7]);
  const zone = time[4];
  return (
    hour < 24 &&
    minute < 60 &&
    second < 60 &&
    (!zone ||
      zone === "Z" ||
      (Number(zone.slice(1, 3)) <= 24 && Number(zone.slice(4)) <= 60))
  );
}

function integer(value: string): bigint | undefined {
  const sign = value[0] === "-" ? -1n : 1n;
  const unsigned = value.replace(/^[+-]/, "");
  let digits = unsigned;
  let radix = 10;
  if (/^0[xX]/.test(unsigned)) {
    radix = 16;
    digits = unsigned.slice(2);
  } else if (/^0[bB]/.test(unsigned)) {
    radix = 2;
    digits = unsigned.slice(2);
  } else if (/^0[oO]/.test(unsigned)) {
    radix = 8;
    digits = unsigned.slice(2);
  } else if (unsigned.startsWith("0") && unsigned.length > 1) {
    radix = 8;
  }
  const pattern =
    radix === 16
      ? /^[0-9a-f]+$/i
      : radix === 8
        ? /^[0-7]+$/
        : radix === 2
          ? /^[01]+$/
          : /^[0-9]+$/;
  if (!pattern.test(digits)) return undefined;
  const parsed =
    sign *
    BigInt(
      (radix === 16 ? "0x" : radix === 8 ? "0o" : radix === 2 ? "0b" : "") +
        digits,
    );
  return parsed >= -(1n << 63n) && parsed < 1n << 64n ? parsed : undefined;
}

/** Validate explicit built-in tags only when the record decoder consumes a value. */
export function validateScalarTag(
  tag: string | undefined,
  value: string,
): void {
  const expected = tag?.replace("tag:yaml.org,2002:", "!!");
  if (
    !expected ||
    !["!!int", "!!float", "!!bool", "!!timestamp", "!!null"].includes(expected)
  )
    return;
  let actual = "!!str";
  let number: bigint | undefined;
  if (["", "~", "null", "Null", "NULL"].includes(value)) actual = "!!null";
  else if (["true", "True", "TRUE", "false", "False", "FALSE"].includes(value))
    actual = "!!bool";
  else if (/^[+-]?\.(?:inf|Inf|INF)$|^\.(?:nan|NaN|NAN)$/.test(value))
    actual = "!!float";
  else if (expected === "!!timestamp" && timestamp(value))
    actual = "!!timestamp";
  else if (/^[0-9+-]/.test(value)) {
    const plain = value.replaceAll("_", "");
    number = integer(plain);
    if (number !== undefined) actual = "!!int";
    else if (
      /^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?$/.test(
        plain,
      ) &&
      Number.isFinite(Number(plain))
    )
      actual = "!!float";
  } else if (
    value.startsWith(".") &&
    /^\.[0-9](?:_?[0-9])*(?:[eE][-+]?[0-9](?:_?[0-9])*)?$/.test(value) &&
    Number.isFinite(Number(value.replaceAll("_", "")))
  )
    actual = "!!float";
  if (
    actual === expected ||
    (expected === "!!float" &&
      actual === "!!int" &&
      number !== undefined &&
      number < 1n << 63n)
  )
    return;
  throw new Error(
    `yaml: cannot decode ${actual} \`${value}\` as a ${expected}`,
  );
}
