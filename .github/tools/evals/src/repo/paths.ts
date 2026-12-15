import { quoteDiagnostic, simpleFoldKey } from "../encoding/text.ts";
import { createWindowsFullPathResolver } from "../platform/windows-full-path.ts";
import {
  splitWindowsVolume,
  windowsClean,
  windowsIsAbs,
} from "../platform/windows-path.ts";
import { marker, repoRoot } from "./root.ts";

export interface RepoPathFlag {
  name: string;
  value: { value: string };
}

const windows = process.platform === "win32";
const separator = windows ? "\\" : "/";
const fullPath = createWindowsFullPathResolver();

/** Reports whether a path is absolute on the host platform. */
export function isAbsolute(input: string): boolean {
  return windows ? windowsIsAbs(input) : input.startsWith("/");
}

/** Cleans a path lexically using host-platform rules. */
export function clean(input: string): string {
  if (windows) return windowsClean(input);
  const rooted = input.startsWith("/");
  const parts: string[] = [];
  for (const part of input.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length && parts.at(-1) !== "..") parts.pop();
      else if (!rooted) parts.push(part);
    } else parts.push(part);
  }
  return (rooted ? "/" : "") + parts.join("/") || ".";
}

/** Anchor relative options lexically; absolute and empty values retain their original spelling. */
export function resolveRepoPath(
  name: string,
  value: string,
  repo: string,
  cwd = process.cwd(),
): string {
  if (value === "" || isAbsolute(value)) return value;
  if (windows && splitWindowsVolume(value).volume)
    throw new Error(
      `--${name} ${quoteDiagnostic(value)} names a drive but is not absolute; pass an absolute path`,
    );
  if (windows && /^[\\/]/.test(value))
    throw new Error(
      `--${name} ${quoteDiagnostic(value)} is rooted but names no drive; pass an absolute path`,
    );
  let root = repo || repoRoot(cwd);
  if (!root)
    throw new Error(
      `--${name} ${quoteDiagnostic(value)} is relative, but no agentics checkout was found above the working directory (missing ${marker}); pass an absolute path`,
    );
  try {
    root = windows
      ? fullPath(root, cwd)
      : clean(isAbsolute(root) ? root : `${cwd}/${root}`);
  } catch (cause) {
    throw new Error(
      `resolve repository root for --${name}: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
  // The root is already absolute and the option has no volume or leading separator.
  // Joining here must remain lexical: FullPath would trim trailing dots and spaces.
  const resolved = clean(
    root + (root.endsWith(separator) ? "" : separator) + value,
  );
  const same = (a: string, b: string) =>
    windows ? simpleFoldKey(a) === simpleFoldKey(b) : a === b;
  const rootParts = root.split(separator).filter(Boolean);
  const resolvedParts = resolved.split(separator).filter(Boolean);
  if (
    (windows &&
      !same(
        splitWindowsVolume(root).volume,
        splitWindowsVolume(resolved).volume,
      )) ||
    rootParts.some((part, i) => !same(part, resolvedParts[i] ?? ""))
  )
    throw new Error(
      `--${name} ${quoteDiagnostic(value)} resolves outside the repository root ${root}: ${resolved}`,
    );
  return resolved;
}

/** Rewrite options in caller order, preserving completed rewrites on the first refusal. */
export function resolveRepoPaths(
  repo: string,
  flags: readonly RepoPathFlag[],
  cwd = process.cwd(),
): void {
  for (const flag of flags)
    flag.value.value = resolveRepoPath(flag.name, flag.value.value, repo, cwd);
}
