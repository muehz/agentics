// A dependency-free stand-in for ESLint's `no-unused-vars`: a `const`, `let` or `var` name that
// appears once in its file is reported. Exported declarations are not.
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const problems = [];
for (const dir of ["src", "test", "scripts"]) {
  for (const name of readdirSync(join(root, dir)).filter((file) => file.endsWith(".mjs"))) {
    const text = readFileSync(join(root, dir, name), "utf8");
    text.split("\n").forEach((line, index) => {
      const match = /^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/.exec(line);
      if (!match) return;
      const escaped = match[1].replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
      const uses = text.match(new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`, "g")) ?? [];
      if (uses.length === 1) {
        problems.push(`${dir}/${name}:${index + 1}  '${match[1]}' is assigned a value but never used  no-unused-vars`);
      }
    });
  }
}
for (const problem of problems) console.log(problem);
console.log(problems.length === 1 ? "1 problem" : `${problems.length} problems`);
process.exit(problems.length === 0 ? 0 : 1);
