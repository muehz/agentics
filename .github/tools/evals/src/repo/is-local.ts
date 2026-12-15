import path from "node:path";
import { createWindowsPathValidator } from "./windows-path.ts";

let validWindowsPath: ((name: string) => boolean) | undefined;

/**
 * Reports whether `rel` is a non-empty relative path that stays inside its
 * starting directory. On Windows, volume names and reserved device names
 * also make a path nonlocal.
 */
export function isLocal(rel: string): boolean {
  if (rel === "") return false;
  if (process.platform === "win32") {
    if (/^[\\/]/.test(rel) || rel.includes(":")) return false;
    validWindowsPath ??= createWindowsPathValidator();
    // IsLocal is lexical; NUL is rejected later by the filesystem, not as an escape.
    for (const part of rel.split(/[\\/]/)) {
      if (!part.includes("\0") && !validWindowsPath(part)) return false;
    }
  } else if (path.isAbsolute(rel)) return false;
  const clean = path.normalize(rel);
  return clean !== ".." && !clean.startsWith(`..${path.sep}`);
}
