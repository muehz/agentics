import { statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const marker = ".claude-plugin/plugin.json";

export function repoRoot(dir = ""): string {
  let current = resolve(dir || process.cwd());
  for (;;) {
    try {
      statSync(join(current, marker));
      return current;
    } catch {
      /* Walk to the next parent. */
    }
    const parent = dirname(current);
    if (parent === current) return "";
    current = parent;
  }
}
