/** Validates the pinned evaluation record without an engine checkout. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { isAlias, isScalar, parseDocument, type ScalarTag } from "yaml";
import { errorMessage, type Failure } from "../../check.ts";
import { repoFileErrorOf } from "../../repo-file-error.ts";
import { oneLine } from "../../text.ts";
import { assetFiles, auditFileError, checkedRepoPath } from "./files.ts";
import type { SkillsTreeModel } from "./tree-model.ts";

const RECORD = ".github/evals/skills.yaml";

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
  if (value instanceof Error) throw value;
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

// The record consumes scalar text, even for explicit numeric or date tags.
// Defer errors until field lookup so a shadowed merge value is never consumed.
function taggedText(
  name: string,
  valid: (source: string) => boolean,
): ScalarTag {
  return {
    tag: `tag:yaml.org,2002:${name}`,
    resolve: (source) =>
      valid(source) ? source : new Error(`invalid !!${name} value`),
  };
}

function integer(source: string): bigint | undefined {
  const digits = source.replace(/^[+-]/, "").replaceAll("_", "");
  if (!/^(?:0x[0-9a-f]+|0b[01]+|0o[0-7]+|0[0-7]*|[1-9]\d*)$/i.test(digits))
    return undefined;
  if (digits.replace(/^(?:0[xbo])?0*/i, "").length > 64) return undefined;
  const n = BigInt(/^0\d/.test(digits) ? "0o" + digits : digits);
  if (source.startsWith("-")) return n <= 1n << 63n ? -n : undefined;
  return n < 1n << 64n ? n : undefined;
}

const binary: ScalarTag = {
  tag: "tag:yaml.org,2002:binary",
  resolve(source) {
    // Buffer.from alone silently accepts misplaced padding and non-base64 characters.
    const data = source.replace(/[\r\n]/g, "");
    if (
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
        data,
      )
    )
      return new Error("!!binary value contains invalid base64 data");
    return Buffer.from(data, "base64").toString("utf8");
  },
};

function parseEntries(bytes: Buffer): Map<string, Entry> {
  const bom = bytes.subarray(0, 2).toString("hex");
  const encoding =
    bom === "fffe" ? "utf-16le" : bom === "feff" ? "utf-16be" : "utf-8";
  const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  // Preserve the spelling of numeric versions and all-digit digests.
  const doc = parseDocument(text, {
    schema: "failsafe",
    merge: true,
    customTags: [
      "null",
      binary,
      taggedText("timestamp", date),
      taggedText("bool", (value) =>
        /^(?:true|True|TRUE|false|False|FALSE)$/.test(value),
      ),
      taggedText("int", (value) => integer(value) !== undefined),
      taggedText("float", (value) => {
        // The pinned reader resolves integers first and promotes only signed int64 values.
        const parsed = integer(value);
        if (parsed !== undefined) return parsed < 1n << 63n;
        const number = value.replaceAll("_", "");
        return (
          /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(number) &&
          Number.isFinite(Number(number))
        );
      }),
    ],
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
    if (status === "not-run") {
      if (entry.has("grading-method"))
        throw new Error(`${at}.grading-method must be omitted for not-run`);
    } else if (
      !entry.has("grading-method") ||
      field(entry, "grading-method", at) !== "separate-provider-v1"
    ) {
      throw new Error(`${at}.grading-method must be separate-provider-v1`);
    }
    entries.set(name, { status, digest });
  }
  return entries;
}

/** Returns findings and the validated entries with matching skill assets. Other read failures stop the audit. */
export function checkEvalRecord(
  root: string,
  tree?: SkillsTreeModel,
): {
  failures: Failure[];
  entries: Map<string, Entry>;
} {
  const invalid = (message: string) => ({
    failures: [{ rule: "eval-record-valid", path: RECORD, message }],
    entries: new Map<string, Entry>(),
  });
  let bytes: Buffer;
  try {
    const file = tree
      ? tree.checkedPath(RECORD)
      : checkedRepoPath(root, RECORD);
    bytes = readFileSync(file);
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
  const assets = tree ? tree.declarationFiles() : assetFiles(root);
  for (const rel of assets) {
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
