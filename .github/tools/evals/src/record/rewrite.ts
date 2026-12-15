import { isMap, isScalar, LineCounter, parseDocument } from "yaml";
import { compareBytes, quoteDiagnostic, trimSpace } from "../encoding/text.ts";
import {
  isDigest,
  isValidSkillName,
  parseRecord,
  recordPath,
  validateEntry,
  type Entry,
  type EvalRecord,
} from "./evalrecord.ts";
import { yamlText } from "./yaml-bytes.ts";

export type Values = Entry;

const entryLine = /^  ([a-z0-9]+(?:-[a-z0-9]+)*):[ \t]*$/;
const fieldLine =
  /^    (last-evaluated|eval-status|eval-digest|grading-method):/;

/** Rewrite only the selected entry's lines, then validate the complete record. */
export function rewrite(
  data: Uint8Array,
  name: string,
  values: Values,
): Buffer {
  // Reject a trailing LF because JavaScript's $ can match before it.
  if (!isValidSkillName(name) || name.endsWith("\n"))
    throw new Error(
      `${recordPath}: invalid skill name ${quoteDiagnostic(name)}`,
    );
  try {
    validateEntry(name, values);
    if (values.digest !== "" && values.digest.length !== 64)
      throw new Error(
        `skills.${name}.eval-digest must be 64 lowercase hex, got ${quoteDiagnostic(values.digest)}`,
      );
  } catch (error) {
    throw new Error(`${recordPath}: ${(error as Error).message}`);
  }
  if (!isDigest(values.digest))
    throw new Error(
      `${recordPath}: skills.${name}.eval-digest must be 64 lowercase hex to stamp`,
    );
  const invalid = (reason: string): never => {
    throw new Error(
      `${recordPath}: rewrite produced an invalid record: ${reason}`,
    );
  };
  const before = parseRecord(data);
  // Latin-1 keeps every original byte, including comments, through line edits.
  const lines =
    Buffer.from(data)
      .toString("latin1")
      .match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const newline = lines[0]?.endsWith("\r\n") ? "\r\n" : "\n";
  const skills = lines.findIndex((line) => trimEOL(line) === "skills:");
  if (skills < 0) throw new Error(`${recordPath}: no top-level skills: block`);
  const entryEnds = directEntryEnds(data, skills);
  const last = blockEnd(lines, skills);
  const starts: number[] = [];
  for (let i = skills + 1; i < last; i++) {
    if (entryLine.test(trimEOL(lines[i]!))) starts.push(i);
  }
  const nameAt = (start: number) => entryLine.exec(trimEOL(lines[start]!))![1]!;
  const fields = new Map([
    ["last-evaluated", values.lastEvaluated],
    ["eval-status", values.status],
    ["eval-digest", values.digest],
  ]);
  if (values.gradingMethod !== undefined)
    fields.set("grading-method", values.gradingMethod);
  const out = [...lines];
  let added: 0 | 1 = 0;
  const at = starts.findIndex((start) => nameAt(start) === name);
  if (at >= 0) {
    const start = starts[at]!;
    const stop =
      entryEnds?.get(start) ??
      invalid(`skills.${name} is not a direct block entry`);
    const seen = new Set<string>();
    let after = start + 1;
    for (let i = start + 1; i < stop; i++) {
      const match = fieldLine.exec(trimEOL(out[i]!));
      if (!match) continue;
      const key = match[1]!;
      const value = fields.get(key);
      if (value === undefined) {
        out[i] = "";
        continue;
      }
      seen.add(key);
      out[i] = `    ${key}: ${value}${eolOf(out[i]!)}`;
      after = i + 1;
    }
    const add = [...fields]
      .filter(([key]) => !seen.has(key))
      .map(([key, value]) => `    ${key}: ${value}${newline}`);
    if (add.length) {
      out[after - 1] = ensureEOL(out[after - 1]!, newline);
      out.splice(after, 0, ...add);
    }
  } else {
    const insertAt =
      starts.find((start) => compareBytes(nameAt(start), name) > 0) ?? last;
    if (insertAt !== last && !entryEnds?.has(insertAt))
      invalid("insertion point is not a direct block entry");
    const block = [
      `  ${name}:${newline}`,
      ...Array.from(fields, ([key, value]) => `    ${key}: ${value}${newline}`),
    ];
    out[insertAt - 1] = ensureEOL(out[insertAt - 1]!, newline);
    out.splice(insertAt, 0, ...block);
    added = 1;
  }
  const result = Buffer.from(out.join(""), "latin1");
  const after = (() => {
    try {
      return parseRecord(result);
    } catch (error) {
      const message = (error as Error).message;
      return invalid(
        message.startsWith(`${recordPath}: `)
          ? message.slice(recordPath.length + 2)
          : message,
      );
    }
  })();
  const difference = singleEntryDifference(before, after, name, values, {
    expectedAdded: added,
  });
  if (difference?.kind === "target")
    invalid(`skills.${name} did not take the new values`);
  if (difference?.kind === "top-level") invalid("top-level values changed");
  if (difference?.kind === "other")
    invalid(`skills.${difference.name} changed`);
  if (!entryEnds) invalid("skills is not a two-space block mapping");
  return result;
}

/** Bounds edits by value ownership while retaining the existing line format. */
function directEntryEnds(
  data: Uint8Array,
  header: number,
): Map<number, number> | undefined {
  const lineCounter = new LineCounter();
  const { contents } = parseDocument(yamlText(data), {
    schema: "failsafe",
    resolveKnownTags: false,
    uniqueKeys: false,
    keepSourceTokens: true,
    lineCounter,
  });
  if (!isMap(contents)) return;
  const skills = contents.items.find(
    ({ key }) =>
      isScalar(key) &&
      key.value === "skills" &&
      key.range &&
      lineCounter.linePos(key.range[0]).line === header + 1,
  )?.value;
  if (
    !isMap(skills) ||
    skills.srcToken?.type !== "block-map" ||
    skills.srcToken.indent !== 2
  )
    return;
  const ends = new Map<number, number>();
  for (const { key, value } of skills.items) {
    if (!isScalar(key) || !key.range || !isMap(value) || !value.range) continue;
    const start = lineCounter.linePos(key.range[0]);
    if (start.col !== 3) continue;
    const end = lineCounter.linePos(value.range[1]);
    ends.set(start.line - 1, end.col === 1 ? end.line - 1 : end.line);
  }
  return ends;
}

export type EntryUpdateDifference =
  | { kind: "target"; name: string }
  | { kind: "top-level" }
  | { kind: "other"; name: string };

/**
 * Reports the first way `after` differs from `before` with only skills[name]
 * set to `values`: the target entry, then the top-level values and the skill
 * set, then the other entries in `before`'s key order. With `expectedAdded`,
 * the skill set only has to grow by that many keys; without it, after's keys
 * must be exactly before's keys plus `name`.
 */
export function singleEntryDifference(
  before: EvalRecord,
  after: EvalRecord,
  name: string,
  values: Entry,
  options?: { expectedAdded?: 0 | 1 },
): EntryUpdateDifference | undefined {
  if (!sameEntry(after.skills[name], values)) return { kind: "target", name };
  if (
    after.modelLaddersReviewed !== before.modelLaddersReviewed ||
    after.settings.copilotModel !== before.settings.copilotModel ||
    after.settings.copilotVersion !== before.settings.copilotVersion ||
    !sameSkillSet(before, after, name, options?.expectedAdded)
  )
    return { kind: "top-level" };
  for (const [other, entry] of Object.entries(before.skills)) {
    if (other !== name && !sameEntry(after.skills[other], entry))
      return { kind: "other", name: other };
  }
  return undefined;
}

function sameSkillSet(
  before: EvalRecord,
  after: EvalRecord,
  name: string,
  expectedAdded: 0 | 1 | undefined,
): boolean {
  const got = Object.keys(after.skills);
  if (expectedAdded !== undefined)
    return got.length === Object.keys(before.skills).length + expectedAdded;
  const want = new Set(Object.keys(before.skills)).add(name);
  return got.length === want.size && got.every((key) => want.has(key));
}

function sameEntry(a: Entry | undefined, b: Entry): boolean {
  return (
    a?.lastEvaluated === b.lastEvaluated &&
    a.status === b.status &&
    a.digest === b.digest &&
    a.gradingMethod === b.gradingMethod
  );
}

function blockEnd(lines: string[], skills: number): number {
  let end = skills + 1;
  for (let i = skills + 1; i < lines.length; i++) {
    const text = trimEOL(lines[i]!);
    const trimmed = trimSpace(Buffer.from(text, "latin1").toString("utf8"));
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    if (!text.startsWith(" ")) break;
    end = i + 1;
  }
  return end;
}

function trimEOL(line: string): string {
  return line.replace(/[\r\n]+$/, "");
}

function eolOf(line: string): string {
  return line.slice(trimEOL(line).length);
}

function ensureEOL(line: string, newline: string): string {
  return eolOf(line) === "" ? line + newline : line;
}
