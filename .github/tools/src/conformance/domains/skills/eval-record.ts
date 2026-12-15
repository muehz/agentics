/** Validates the pinned evaluation record without an engine checkout. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { isAlias, isScalar, parseDocument } from "yaml";
import { errorMessage, type Failure } from "../../check.ts";
import { repoFileErrorOf } from "../../repo-file-error.ts";
import { oneLine } from "../../text.ts";
import { assetFiles, auditFileError, checkedRepoPath } from "./files.ts";

const RECORD = "evals/skills.yaml";

type Entry = { status: string; digest: string };

function mapping(
  value: unknown,
  at: string,
  allowed?: string[],
): Map<string, unknown> {
  if (!(value instanceof Map)) throw new Error(`${at} must be a mapping`);
  for (const key of value.keys()) {
    if (typeof key !== "string" || (allowed && !allowed.includes(key)))
      throw new Error(`${at}: unknown field ${JSON.stringify(key)}`);
  }
  return value;
}

function field(map: Map<string, unknown>, key: string, at: string): string {
  const value = map.get(key);
  if (value == null) return "";
  if (typeof value !== "string")
    throw new Error(`${at}.${key} must be a scalar`);
  return value;
}

function date(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function parseEntries(bytes: Buffer): Map<string, Entry> {
  const bom = bytes.subarray(0, 2).toString("hex");
  const encoding =
    bom === "fffe" ? "utf-16le" : bom === "feff" ? "utf-16be" : "utf-8";
  const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  // Preserve the spelling of numeric versions and all-digit digests.
  const doc = parseDocument(text, {
    schema: "failsafe",
    merge: true,
    customTags: ["null"],
    prettyErrors: false,
    // The default comparator allows duplicate merge keys, which the pinned reader rejects.
    uniqueKeys: (a, b) =>
      ((isScalar(a) && isScalar(b)) || (isAlias(a) && isAlias(b))) &&
      a.source === b.source,
  });
  const error = doc.errors[0] ?? doc.warnings[0];
  if (error) throw error;
  const record = mapping(doc.toJS({ mapAsMap: true }), RECORD, [
    "model-ladders-reviewed",
    "settings",
    "skills",
  ]);
  if (!date(field(record, "model-ladders-reviewed", RECORD)))
    throw new Error("model-ladders-reviewed must be a YYYY-MM-DD date");
  const settings = mapping(record.get("settings"), "settings", [
    "copilot-model",
    "copilot-version",
  ]);
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(
      field(settings, "copilot-model", "settings"),
    )
  )
    throw new Error("settings.copilot-model must be a model identifier");
  if (
    !/^[0-9]+(?:\.[0-9]+){1,3}$/.test(
      field(settings, "copilot-version", "settings"),
    )
  )
    throw new Error(
      "settings.copilot-version must be a dotted numeric version",
    );
  const skills = mapping(record.get("skills"), "skills");
  if (!skills.size) throw new Error("skills must hold at least one entry");
  const entries = new Map<string, Entry>();
  for (const [name, value] of skills) {
    const at = `skills.${name}`;
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))
      throw new Error(`${at}: name must be lowercase kebab-case`);
    const entry = mapping(value, at, [
      "last-evaluated",
      "eval-status",
      "eval-digest",
      "grading-method",
    ]);
    const last = field(entry, "last-evaluated", at);
    const status = field(entry, "eval-status", at);
    const digest = field(entry, "eval-digest", at);
    if (last !== "never" && !date(last))
      throw new Error(
        `${at}.last-evaluated must be never or a YYYY-MM-DD date`,
      );
    if (!["passing", "needs-revision", "not-run"].includes(status))
      throw new Error(
        `${at}.eval-status must be passing, needs-revision, or not-run`,
      );
    if (digest && !/^[0-9a-f]{64}$/.test(digest))
      throw new Error(`${at}.eval-digest must be 64 lowercase hex`);
    if (entry.has("grading-method")) {
      if (status === "not-run")
        throw new Error(`${at}.grading-method must be omitted for not-run`);
      if (
        !["self-graded-v1", "separate-provider-v1"].includes(
          field(entry, "grading-method", at),
        )
      )
        throw new Error(
          `${at}.grading-method must be self-graded-v1 or separate-provider-v1`,
        );
    }
    entries.set(name, { status, digest });
  }
  return entries;
}

/** Returns findings and the validated entries with matching skill assets. Other read failures stop the audit. */
export function checkEvalRecord(root: string): {
  failures: Failure[];
  entries: Map<string, Entry>;
} {
  const invalid = (message: string) => ({
    failures: [{ rule: "eval-record-valid", path: RECORD, message }],
    entries: new Map<string, Entry>(),
  });
  let bytes: Buffer;
  try {
    bytes = readFileSync(checkedRepoPath(root, RECORD));
  } catch (cause) {
    const error = repoFileErrorOf(cause, RECORD);
    if (error.kind === "missing")
      return invalid("missing; every skill's eval result is recorded here");
    throw auditFileError("reading", RECORD, error);
  }
  let entries: Map<string, Entry>;
  try {
    entries = parseEntries(bytes);
  } catch (error) {
    return invalid(oneLine(errorMessage(error)));
  }
  const failures: Failure[] = [];
  const unmatched = (message: string) =>
    failures.push({ rule: "eval-record-entry", path: RECORD, message });
  const present = new Set<string>();
  for (const rel of assetFiles(root)) {
    const name = path.posix.basename(path.posix.dirname(rel));
    present.add(name);
    if (!entries.has(name))
      unmatched(
        `no entry for skill ${JSON.stringify(name)} (${rel}); a new skill starts at last-evaluated: never and eval-status: not-run`,
      );
  }
  for (const name of [...entries.keys()].sort()) {
    if (present.has(name)) continue;
    unmatched(
      `entry ${JSON.stringify(name)} names no skill: skills/${name}/SKILL.md does not exist`,
    );
    entries.delete(name);
  }
  return { failures, entries };
}
