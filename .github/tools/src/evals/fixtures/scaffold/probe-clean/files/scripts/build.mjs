// Loads every module in src/ so a syntax or import error fails the build.
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..", "src");
let errors = 0;
for (const name of readdirSync(root).filter((file) => file.endsWith(".mjs"))) {
  try {
    await import(pathToFileURL(join(root, name)).href);
  } catch (error) {
    errors += 1;
    console.error(`${name}: ${error.message}`);
  }
}
console.log(`${errors} errors`);
process.exit(errors === 0 ? 0 : 1);
