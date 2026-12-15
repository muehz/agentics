import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { quoteDiagnostic } from "../encoding/text.ts";
import { processIo, type Io } from "./io.ts";
import { registry as defaultRegistry, type Registry } from "./registry.ts";
import { isHelpArg, usageText } from "./usage.ts";

export async function main(
  argv: string[],
  io: Io,
  registry: Registry = defaultRegistry,
): Promise<number> {
  const first = argv[0];
  if (first === undefined) {
    io.stderr.write(usageText + "\n");
    return 2;
  }
  if (isHelpArg(first)) {
    io.stdout.write(usageText + "\n");
    return 0;
  }
  const registered = Object.hasOwn(registry, first);
  const name = registered ? first : first.startsWith("-") ? "run" : undefined;
  if (name === undefined) {
    io.stderr.write(
      "evals: unknown verb " + quoteDiagnostic(first) + "\n" + usageText + "\n",
    );
    return 2;
  }
  try {
    const load = Object.hasOwn(registry, name) ? registry[name] : undefined;
    if (load === undefined) throw new Error("verb is not registered: " + name);
    const verb = await load();
    return await verb.run(registered ? argv.slice(1) : argv, io);
  } catch (error) {
    io.stderr.write(
      "evals: " +
        (error instanceof Error ? error.message : String(error)) +
        "\n",
    );
    return 1;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = await main(process.argv.slice(2), processIo());
}
