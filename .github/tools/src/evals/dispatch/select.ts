import { spawnSync } from "node:child_process";
import { lstatSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fieldsFunc, isWhitespaceCodePoint } from "../encoding/text-fields.ts";
import { childEnvironment } from "../platform/child-environment.ts";
import { fromNodeError } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { validateName } from "../packet/target.ts";
import { isLocal } from "../repo/is-local.ts";

/** The most skills one dispatch runs; later distinct names are omitted. */
export const dispatchSkillLimit = 3;

/** Selected and omitted skill names in first-seen order. */
export interface Selection {
  selected: string[];
  omitted: string[];
}

/**
 * Parses an explicit skill list separated by commas or Unicode whitespace.
 * Every name is validated and must name a regular skills/<name>/SKILL.md,
 * including names past the cap, so a typo is refused rather than silently
 * omitted. Duplicates are skipped without counting toward the cap.
 */
export function selectSkills(value: string, root: string): Selection {
  const selection: Selection = { selected: [], omitted: [] };
  const seen = new Set<string>();
  const names = fieldsFunc(
    value,
    (codePoint) => codePoint === 0x2c || isWhitespaceCodePoint(codePoint),
  );
  if (names.length === 0)
    throw new Error(
      "skills must be explicit directory names separated by spaces or commas",
    );
  for (const name of names) {
    validateName(name);
    let regular = false;
    try {
      regular = statSync(
        nodeFsPath(path.join(root, "skills", name, "SKILL.md")),
      ).isFile();
    } catch {
      // Any stat failure means the skill is not present in this checkout.
    }
    if (!regular) throw new Error(`unknown skill: ${name}`);
    if (seen.has(name)) continue;
    seen.add(name);
    if (selection.selected.length < dispatchSkillLimit)
      selection.selected.push(name);
    else selection.omitted.push(name);
  }
  return selection;
}

function gitFailure(result: ReturnType<typeof spawnSync>): string {
  const error = result.error as NodeJS.ErrnoException | undefined;
  if (error?.code === "ENOENT")
    return `exec: "git": executable file not found in ${process.platform === "win32" ? "%PATH%" : "$PATH"}`;
  if (error) return error.message;
  if (result.signal) return `signal: ${result.signal}`;
  return `exit status ${result.status}`;
}

/**
 * Refuses a tracked symlink whose resolved target leaves the checkout, so a
 * candidate cannot make packet assembly copy runner files. Root is compared
 * exactly as given: a root reached through a link reports an escape, as the
 * reference implementation does.
 */
export function checkPaths(root: string): void {
  const result = spawnSync("git", ["-C", root, "ls-files", "-z"], {
    env: childEnvironment(process.env),
    shell: false,
    windowsHide: true,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error || result.status !== 0)
    throw new Error(`list candidate files: ${gitFailure(result)}`, {
      cause: result.error,
    });
  for (const name of decodeByteString(result.stdout).split("\0")) {
    if (name === "") continue;
    const file = path.join(root, name);
    let link: boolean;
    try {
      link = lstatSync(nodeFsPath(file)).isSymbolicLink();
    } catch (error) {
      throw fromNodeError("lstat", file, error as NodeJS.ErrnoException);
    }
    if (!link) continue;
    let target: string;
    try {
      target = decodeByteString(
        realpathSync(nodeFsPath(file), { encoding: "buffer" }),
      );
    } catch (error) {
      const failed = (error as NodeJS.ErrnoException).path;
      throw fromNodeError(
        "lstat",
        typeof failed === "string" ? failed : file,
        error as NodeJS.ErrnoException,
      );
    }
    const relative = path.relative(root, target) || ".";
    if (!isLocal(relative))
      throw new Error(`candidate symlink escapes the checkout: ${name}`);
  }
}
