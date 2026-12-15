import { readFileSync } from "node:fs";
import path from "node:path";
import {
  fromNodeError,
  FilesystemError,
  isNotExist,
} from "../platform/fs-error.ts";
import { quoteDiagnostic, sortBytes } from "../encoding/text.ts";
import { parseRecord, recordPath } from "../record/evalrecord.ts";
import { assetFiles, oneLine, type Failure } from "./rules.ts";

export function recordRules(repoRoot: string): Failure[] {
  const full = path.join(repoRoot, recordPath);
  let bytes: Buffer;
  try {
    bytes = readFileSync(full);
  } catch (error) {
    const cause =
      (error as NodeJS.ErrnoException).code === "EISDIR"
        ? new FilesystemError(
            "read",
            full,
            "other",
            process.platform === "win32"
              ? "Incorrect function."
              : "is a directory",
          )
        : fromNodeError("open", full, error as NodeJS.ErrnoException);
    if (isNotExist(cause))
      return [
        {
          rule: "eval-record-valid",
          path: recordPath,
          message: "missing; every skill's eval result is recorded here",
        },
      ];
    throw new Error(`skills: reading ${recordPath}: ${cause.message}`, {
      cause,
    });
  }
  let record: ReturnType<typeof parseRecord>;
  try {
    record = parseRecord(bytes);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const prefix = `${recordPath}: `;
    return [
      {
        rule: "eval-record-valid",
        path: recordPath,
        message: oneLine(
          message.startsWith(prefix) ? message.slice(prefix.length) : message,
        ),
      },
    ];
  }
  const failures: Failure[] = [];
  const present = new Set<string>();
  for (const rel of assetFiles(repoRoot)) {
    const name = path.posix.basename(path.posix.dirname(rel));
    present.add(name);
    if (!Object.hasOwn(record.skills, name))
      failures.push({
        rule: "eval-record-entry",
        path: recordPath,
        message: `no entry for skill ${quoteDiagnostic(name)} (${rel}); a new skill starts at last-evaluated: never and eval-status: not-run`,
      });
  }
  for (const name of sortBytes(Object.keys(record.skills)))
    if (!present.has(name))
      failures.push({
        rule: "eval-record-entry",
        path: recordPath,
        message: `entry ${quoteDiagnostic(name)} names no skill: skills/${name}/SKILL.md does not exist`,
      });
  return failures;
}
