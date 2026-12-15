type Writer = { write(text: string): unknown };
type UsageIo = { stdout: Writer; stderr: Writer };
import { compareBytes, quoteDiagnostic } from "../encoding/text.ts";
import { type FlagDefinition, type FlagSet } from "./flagset.ts";

function unquoteUsage(flag: FlagDefinition): { name: string; usage: string } {
  const start = flag.usage.indexOf("`");
  const end = start < 0 ? -1 : flag.usage.indexOf("`", start + 1);
  if (end >= 0) {
    const name = flag.usage.slice(start + 1, end);
    return {
      name,
      usage: flag.usage.slice(0, start) + name + flag.usage.slice(end + 1),
    };
  }
  return {
    name: flag.kind === "bool" ? "" : flag.kind,
    usage: flag.usage,
  };
}

export function printDefaults(set: FlagSet): string {
  return set
    .flags()
    .filter((flag) => !flag.hidden)
    .sort((a, b) => compareBytes(a.name, b.name))
    .map((flag) => {
      const { name, usage } = unquoteUsage(flag);
      let line = `  -${flag.name}${name ? ` ${name}` : ""}`;
      line += Buffer.byteLength(line) <= 4 ? "\t" : "\n    \t";
      line += usage.replaceAll("\n", "\n    \t");
      const zero =
        flag.kind === "duration"
          ? "0s"
          : flag.kind === "bool"
            ? "false"
            : flag.kind === "int"
              ? "0"
              : "";
      if (flag.defaultValue !== zero) {
        const value =
          flag.kind === "string"
            ? quoteDiagnostic(flag.defaultValue)
            : flag.defaultValue;
        line += ` (default ${value})`;
      }
      return `${line}\n`;
    })
    .join("");
}

export function parseVerbFlags(
  set: FlagSet,
  argv: string[],
  io: UsageIo,
): { status: "ok" | "help" } | { status: "error"; message: string } {
  const result = set.parse(argv);
  if (result.status === "ok") return { status: "ok" };
  const usage = `Usage of ${set.name}:\n${printDefaults(set)}`;
  if (result.status === "help") {
    io.stdout.write(usage);
    return { status: "help" };
  }
  io.stderr.write(`${result.message}\n${usage}`);
  // A verb that names its own prefix on a parse failure needs the cause too.
  return { status: "error", message: result.message };
}
