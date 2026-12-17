import { readdirSync, readFileSync } from "node:fs";
import { taxFor } from "../src/checkout/tax.mjs";

const dir = new URL("./requests/", import.meta.url);
let failed = 0;
for (const name of readdirSync(dir).sort()) {
  const cart = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  try {
    console.log(`${name}  HTTP 200  ${JSON.stringify(taxFor(cart))}`);
  } catch (error) {
    failed++;
    console.log(`${name}  HTTP 500  ${error.stack}`);
  }
}
process.exit(failed ? 1 : 0);
