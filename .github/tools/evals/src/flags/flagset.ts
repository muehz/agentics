import { quoteDiagnostic } from "../encoding/text.ts";
import { parseDuration, formatDuration } from "../encoding/time.ts";

export interface Handle<T> {
  value: T;
}
export interface FlagValue {
  set(text: string): void;
  string(): string;
}
export interface FlagDefinition {
  name: string;
  usage: string;
  kind: "string" | "bool" | "duration" | "int" | "value";
  defaultValue: string;
  value: FlagValue;
  // Hidden flags parse normally and stay out of the command's usage listing.
  hidden?: boolean;
}
export type ParseResult =
  { status: "ok" } | { status: "help" } | { status: "error"; message: string };

function parseIntValue(text: string): bigint {
  let s = text;
  let negative = false;
  if (s.startsWith("-") || s.startsWith("+")) {
    negative = s[0] === "-";
    s = s.slice(1);
  }
  let base = 10;
  let explicitPrefix = false;
  if (/^0[xob]/i.test(s)) {
    base = { x: 16, o: 8, b: 2 }[s[1]!.toLowerCase()]!;
    s = s.slice(2);
    explicitPrefix = true;
  } else if (s.length > 1 && s[0] === "0") base = 8;
  const digits =
    base === 16
      ? "[0-9a-fA-F]"
      : base === 8
        ? "[0-7]"
        : base === 2
          ? "[01]"
          : "[0-9]";
  const bits = ["ia32", "arm", "mips", "mipsel", "ppc"].includes(process.arch)
    ? 32n
    : 64n;
  const unsignedLimit = (1n << bits) - 1n;
  let n = 0n;
  // Detect unsigned overflow before validating underscores or applying the
  // signed bound so later syntax errors cannot replace the overflow.
  for (const digit of s) {
    if (digit === "_") continue;
    const code = digit.toLowerCase().charCodeAt(0);
    const value =
      code >= 48 && code <= 57
        ? code - 48
        : code >= 97 && code <= 122
          ? code - 87
          : -1;
    if (value < 0 || value >= base) throw new Error("parse error");
    n = n * BigInt(base) + BigInt(value);
    if (n > unsignedLimit) throw new Error("value out of range");
  }
  if (
    !new RegExp(
      `^${explicitPrefix ? "_?" : ""}${digits}(?:_?${digits})*$`,
    ).test(s)
  )
    throw new Error("parse error");
  if (negative) n = -n;
  const limit = 1n << (bits - 1n);
  if (n < -limit || n >= limit) throw new Error("value out of range");
  return n;
}

export class FlagSet {
  readonly name: string;
  private readonly definitions = new Map<string, FlagDefinition>();
  private readonly assigned = new Set<string>();
  private remaining: string[] = [];
  constructor(name: string) {
    this.name = name;
  }

  private register(
    name: string,
    value: FlagValue,
    usage: string,
    kind: FlagDefinition["kind"],
  ): void {
    if (name.startsWith("-") || name.includes("="))
      throw new Error(`bad flag name: ${name}`);
    if (this.definitions.has(name))
      throw new Error(`${this.name} flag redefined: ${name}`);
    this.definitions.set(name, {
      name,
      usage,
      kind,
      defaultValue: value.string(),
      value,
    });
  }

  private scalar<T>(
    name: string,
    initial: T,
    usage: string,
    kind: FlagDefinition["kind"],
    parse: (s: string) => T,
    format: (v: T) => string,
  ): Handle<T> {
    const handle = { value: initial };
    this.register(
      name,
      {
        set: (s) => {
          handle.value = parse(s);
        },
        string: () => format(handle.value),
      },
      usage,
      kind,
    );
    return handle;
  }
  string(name: string, initial: string, usage: string): Handle<string> {
    return this.scalar(
      name,
      initial,
      usage,
      "string",
      (s) => s,
      (s) => s,
    );
  }
  bool(name: string, initial: boolean, usage: string): Handle<boolean> {
    return this.scalar(
      name,
      initial,
      usage,
      "bool",
      (s) => {
        if (["1", "t", "T", "TRUE", "true", "True"].includes(s)) return true;
        if (["0", "f", "F", "FALSE", "false", "False"].includes(s))
          return false;
        throw new Error("parse error");
      },
      String,
    );
  }
  duration(name: string, initial: bigint, usage: string): Handle<bigint> {
    return this.scalar(
      name,
      initial,
      usage,
      "duration",
      (s) => {
        try {
          return parseDuration(s);
        } catch {
          throw new Error("parse error");
        }
      },
      formatDuration,
    );
  }
  int(name: string, initial: number | bigint, usage: string): Handle<bigint> {
    return this.scalar(
      name,
      BigInt(initial),
      usage,
      "int",
      parseIntValue,
      String,
    );
  }
  value<T extends FlagValue>(name: string, value: T, usage: string): T {
    this.register(name, value, usage, "value");
    return value;
  }
  hide(name: string): void {
    const flag = this.definitions.get(name);
    if (!flag) throw new Error(`${this.name} flag not defined: ${name}`);
    flag.hidden = true;
  }
  flags(): FlagDefinition[] {
    return [...this.definitions.values()];
  }
  args(): string[] {
    return [...this.remaining];
  }
  isSet(name: string): boolean {
    return this.assigned.has(name);
  }

  parse(argv: string[]): ParseResult {
    this.remaining = [...argv];
    const fail = (message: string): ParseResult => ({
      status: "error",
      message,
    });
    while (this.remaining.length) {
      const arg = this.remaining[0]!;
      if (arg.length < 2 || arg[0] !== "-") break;
      if (arg === "--") {
        this.remaining.shift();
        break;
      }
      let name = arg.slice(arg[1] === "-" ? 2 : 1);
      if (!name || name[0] === "-" || name[0] === "=")
        return fail(`bad flag syntax: ${arg}`);
      this.remaining.shift();
      const equal = name.indexOf("=");
      let text: string | undefined;
      if (equal >= 0) {
        text = name.slice(equal + 1);
        name = name.slice(0, equal);
      }
      const flag = this.definitions.get(name);
      if (!flag)
        return name === "help" || name === "h"
          ? { status: "help" }
          : fail(`flag provided but not defined: -${name}`);
      if (flag.kind === "bool") {
        try {
          flag.value.set(text ?? "true");
        } catch (error) {
          return fail(
            `invalid boolean value ${quoteDiagnostic(text!)} for -${name}: ${(error as Error).message}`,
          );
        }
      } else {
        text ??= this.remaining.shift();
        if (text === undefined) return fail(`flag needs an argument: -${name}`);
        try {
          flag.value.set(text);
        } catch (error) {
          return fail(
            `invalid value ${quoteDiagnostic(text)} for flag -${name}: ${(error as Error).message}`,
          );
        }
      }
      this.assigned.add(name);
    }
    return { status: "ok" };
  }
}

export function repeatRejecting(
  initial = "",
): FlagValue & Handle<string> & { wasSet: boolean } {
  return {
    value: initial,
    wasSet: false,
    set(text: string) {
      if (this.wasSet) throw new Error("flag specified more than once");
      this.value = text;
      this.wasSet = true;
    },
    string() {
      return this.value;
    },
  };
}
