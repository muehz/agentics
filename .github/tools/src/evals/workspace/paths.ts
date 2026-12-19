import { realpathSync } from "node:fs";
import path from "node:path";
import { quoteDiagnostic, toLower } from "../encoding/text.ts";
import { portablePath } from "../storage/paths.ts";
import {
  maxWorkspaceExcludeLineChars,
  WorkspaceContainmentError,
  type WorkspaceFixtureRef,
} from "./types.ts";

const fixturePrefix = "evals/fixtures/";
const validSkillName = /^[a-z0-9][a-z0-9._-]*$/;

/**
 * Validates a relative path inside a workspace repository or fixture tree.
 * Rejects empty paths, absolute paths, drive-relative paths, `..` traversal,
 * backslashes, colons, NUL bytes, Windows reserved names, home/tilde expansion,
 * and any `.git` path segment (case-insensitive).
 */
export function validateWorkspaceRelativePath(
  raw: string,
  context = "workspace path",
): string {
  if (typeof raw !== "string" || raw === "") {
    throw new WorkspaceContainmentError(
      `${context}: path must be a non-empty relative path`,
    );
  }
  if (raw.startsWith("~") && (raw === "~" || raw.startsWith("~/"))) {
    throw new WorkspaceContainmentError(
      `${context}: home-relative path ${quoteDiagnostic(raw)} is forbidden`,
    );
  }
  if (
    raw.startsWith("/") ||
    raw.startsWith("\\") ||
    /^[a-zA-Z]:/.test(raw) ||
    path.isAbsolute(raw)
  ) {
    throw new WorkspaceContainmentError(
      `${context}: absolute path ${quoteDiagnostic(raw)} is forbidden`,
    );
  }
  if (raw.includes("..")) {
    for (const part of raw.split(/[\\/]/)) {
      if (part === "..") {
        throw new WorkspaceContainmentError(
          `${context}: path traversal ${quoteDiagnostic(raw)} is forbidden`,
        );
      }
    }
  }
  try {
    portablePath(raw);
  } catch (cause) {
    throw new WorkspaceContainmentError(
      `${context}: unsafe workspace path ${quoteDiagnostic(raw)}`,
      { cause },
    );
  }
  for (const segment of raw.split("/")) {
    if (toLower(segment) === ".git") {
      throw new WorkspaceContainmentError(
        `${context}: .git path ${quoteDiagnostic(raw)} is forbidden`,
      );
    }
  }
  return raw;
}

/**
 * Validates a fixture reference declared in a scenario bank's `Workspace:` block.
 * Accepts `"empty"` or `"evals/fixtures/<skill>/<case>"` with portable segments.
 */
export function validateFixtureRef(
  raw: string,
  expectedSkill?: string,
): WorkspaceFixtureRef {
  if (raw === "empty") {
    return { kind: "empty", identity: "empty" };
  }
  const checked = validateWorkspaceRelativePath(raw, "workspace fixture");
  if (!checked.startsWith(fixturePrefix)) {
    throw new WorkspaceContainmentError(
      `workspace fixture ${quoteDiagnostic(raw)} must be "empty" or start with ${quoteDiagnostic(fixturePrefix)}`,
    );
  }
  const rest = checked.slice(fixturePrefix.length);
  const slash = rest.indexOf("/");
  if (slash <= 0 || slash === rest.length - 1) {
    throw new WorkspaceContainmentError(
      `workspace fixture ${quoteDiagnostic(raw)} must have shape evals/fixtures/<skill>/<case>`,
    );
  }
  const skill = rest.slice(0, slash);
  const casePath = rest.slice(slash + 1);
  if (!validSkillName.test(skill)) {
    throw new WorkspaceContainmentError(
      `workspace fixture skill ${quoteDiagnostic(skill)} is invalid`,
    );
  }
  if (expectedSkill !== undefined && skill !== expectedSkill) {
    throw new WorkspaceContainmentError(
      `workspace fixture ${quoteDiagnostic(raw)} belongs to skill ${quoteDiagnostic(skill)}, expected ${quoteDiagnostic(expectedSkill)}`,
    );
  }
  validateWorkspaceRelativePath(casePath, "workspace fixture case");
  return {
    kind: "bundled",
    skill,
    casePath,
    identity: checked,
  };
}

function hasUnsafeBranchChar(branch: string): boolean {
  for (let i = 0; i < branch.length; i++) {
    const code = branch.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return /[ ~^:?*[\\]/.test(branch);
}

/** Validates a git branch name for `git init -b <branch>` and `branch-name` checks. */
export function validateBranchName(branch: string): string {
  if (
    typeof branch !== "string" ||
    branch === "" ||
    branch.startsWith("-") ||
    branch.startsWith("/") ||
    branch.endsWith("/") ||
    branch.endsWith(".") ||
    branch.endsWith(".lock") ||
    branch.includes("..") ||
    branch.includes("//") ||
    branch.includes("@{") ||
    branch === "@" ||
    hasUnsafeBranchChar(branch)
  ) {
    throw new WorkspaceContainmentError(
      `unsafe git branch name ${quoteDiagnostic(branch)}`,
    );
  }
  return branch;
}

const remoteNamePattern = /^[a-z][a-z0-9_-]{0,30}$/;

/** Validates the name of the workspace's local remote, which becomes a git remote name and a config section. */
export function validateRemoteName(remote: string): string {
  if (typeof remote !== "string" || !remoteNamePattern.test(remote)) {
    throw new WorkspaceContainmentError(
      `unsafe git remote name ${quoteDiagnostic(String(remote))}; use lowercase letters, digits, "-" or "_"`,
    );
  }
  return remote;
}

/**
 * Validates one line of the seeded `.git/info/exclude`. The seed is the only
 * way a bank reaches a `.git` file, so a line is one printable ignore pattern:
 * no control character can end it early or start a second entry, and it names
 * no path, so there is nothing for traversal to resolve.
 */
export function validateExcludeLine(line: string): string {
  if (typeof line !== "string" || line === "") {
    throw new WorkspaceContainmentError(
      "git exclude line must be a non-empty string",
    );
  }
  if (line.length > maxWorkspaceExcludeLineChars) {
    throw new WorkspaceContainmentError(
      `git exclude line exceeds ${maxWorkspaceExcludeLineChars} characters`,
    );
  }
  for (let i = 0; i < line.length; i++) {
    const code = line.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      throw new WorkspaceContainmentError(
        `git exclude line ${quoteDiagnostic(line)} holds a control character`,
      );
    }
  }
  return line;
}

export function canonicalForComparison(dir: string): string {
  const resolved = path.resolve(dir);
  let canonical: string;
  try {
    canonical = realpathSync.native(resolved);
  } catch {
    try {
      canonical = realpathSync(resolved);
    } catch {
      canonical = resolved;
    }
  }
  const normalized = canonical.replace(/[\\/]+$/, "") || canonical;
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

export function pathWithin(child: string, parent: string): boolean {
  if (child === parent) return true;
  const rel = path.relative(parent, child);
  return (
    rel !== "" &&
    rel !== ".." &&
    !rel.startsWith(".." + path.sep) &&
    !rel.startsWith("../") &&
    !path.isAbsolute(rel)
  );
}

/**
 * Ensures `candidateDir` is strictly disjoint from `hostRepoRoot` (neither equal,
 * inside it, nor an ancestor of it) so disposable temp repos can never touch or
 * overlap the host checkout.
 */
export function assertOutsideHostRepo(
  candidateDir: string,
  hostRepoRoot?: string,
): void {
  if (!hostRepoRoot) return;
  const candidate = canonicalForComparison(candidateDir);
  const host = canonicalForComparison(hostRepoRoot);
  if (pathWithin(candidate, host) || pathWithin(host, candidate)) {
    throw new WorkspaceContainmentError(
      `disposable workspace ${quoteDiagnostic(candidateDir)} overlaps host repository ${quoteDiagnostic(hostRepoRoot)}`,
    );
  }
}

/**
 * Rejects strings that reference the host repository path directly (for example
 * in fixture specs or snapshot paths).
 */
export function assertNoHostRepoReference(
  rawPath: string,
  hostRepoRoot?: string,
  context = "workspace path",
): void {
  validateWorkspaceRelativePath(rawPath, context);
  if (!hostRepoRoot) return;
  const resolvedHost = canonicalForComparison(hostRepoRoot);
  const candidateNorm =
    process.platform === "win32"
      ? rawPath.replaceAll("/", "\\").toLowerCase()
      : rawPath;
  if (candidateNorm.includes(resolvedHost)) {
    throw new WorkspaceContainmentError(
      `${context}: host repository path reference ${quoteDiagnostic(rawPath)} is forbidden`,
    );
  }
}
