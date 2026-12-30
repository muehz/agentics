import { installHooks } from "./install-hooks-core.ts";

try {
  installHooks(process.argv.includes("--required"));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
