/**
 * Parses a queue file into named entries before any cycle starts. Each line is a set of `evals cycle` flags; queue sets
 * the output and repository flags itself.
 */
import { createHash } from "node:crypto";
import { sep } from "node:path";

import type { HelpRequest } from "../cli/cycle-flags.ts";
import type { Config } from "../cycle/config.ts";
import { message } from "../platform/error-message.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { compareBytes, fields, trimSpace } from "../encoding/text.ts";
import { clean } from "../repo/paths.ts";
import type { Entry } from "./types.ts";

/**
 * Parses one queue line's cycle flags. It throws to refuse the line and returns a help request when the line asks for
 * help; the queue refuses both.
 */
export type QueueLineParser = (
  name: string,
  argv: string[],
) => Config | HelpRequest;

/** The cycle flags queue sets itself, so a line may not. */
const queueOwnedFlags = ["out", "output", "repo"];

/**
 * Validates every queue line and names its entry. The entry id hashes the words as written, never the resolved
 * configuration, so a relative path names the same entry in every checkout and on every platform. Each config's output
 * directory is a placeholder that every attempt replaces.
 */
export function parseFile(
  data: Uint8Array,
  repo: string,
  root: string,
  parse: QueueLineParser,
): Entry[] {
  // Omit an empty root when joining the path.
  const placeholder = clean(
    root === "" ? ".queue-parse" : root + sep + ".queue-parse",
  );
  const entries: Entry[] = [];
  const seen = new Map<string, number>();
  // A default TextDecoder would drop a leading byte order mark itself, so a
  // second one would vanish too. Strip exactly one from the bytes.
  let text = decodeByteString(data);
  if (text.startsWith("\ufeff")) text = text.slice(1);
  const raws = text.split("\n");
  for (let index = 0; index < raws.length; index++) {
    const line = index + 1;
    // Trimming also drops the \r of a CRLF file, which would otherwise end up
    // in the last word and change the entry id.
    const trimmed = trimSpace(raws[index]!);
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    if (/["']/.test(trimmed))
      throw new Error(
        `line ${line}: quotes are not supported; write cycle flags as plain words`,
      );
    const words = fields(trimmed);
    for (const word of words) {
      if (word.startsWith("#"))
        throw new Error(`line ${line}: comments must start the line`);
      const name = queueFlagName(word);
      if (name !== null && queueOwnedFlags.includes(name))
        throw new Error(
          `line ${line}: --${name} is set by queue; remove it from the line`,
        );
    }
    let result: Config | HelpRequest;
    try {
      result = parse("evals cycle", [
        ...words,
        "--out",
        placeholder,
        "--repo",
        repo,
      ]);
    } catch (cause) {
      throw new Error(`line ${line}: ${message(cause)}`, { cause });
    }
    if ("status" in result && result.status === "help")
      throw new Error(`line ${line}: help is not a cycle flag`);
    const config = result as Config;
    const sum = createHash("sha256")
      .update(encodeByteString(canonicalQueueFlags(words)))
      .digest("hex");
    let id = `skill-${config.skill}-${sum.slice(0, 8)}`;
    const count = (seen.get(id) ?? 0) + 1;
    seen.set(id, count);
    // A confirmation run is the same line again.
    if (count > 1) id = `${id}-${count}`;
    entries.push({ id, line, config });
  }
  if (entries.length === 0) throw new Error("queue file has no cycle lines");
  return entries;
}

/** Recognizes one or two leading dashes and an optional `=value`. */
function queueFlagName(word: string): string | null {
  if (!word.startsWith("-") || word === "-" || word === "--") return null;
  let name = word.slice(1);
  if (name.startsWith("-")) name = name.slice(1);
  const equals = name.indexOf("=");
  if (equals >= 0) name = name.slice(0, equals);
  return name === "" ? null : name;
}

/** Cycle flags that take no argument unless given with `=value`. */
const booleanCycleFlags = new Set(["skip-controls"]);

/**
 * Renders a line's flags as sorted --name=value pairs, so an entry id ignores flag order and spelling. Value flags
 * without =value consume the next word; boolean flags default to `true`.
 */
function canonicalQueueFlags(words: readonly string[]): string {
  const pairs: string[] = [];
  const lastBoolean = new Map<string, string>();
  for (let index = 0; index < words.length; index++) {
    const word = words[index]!;
    const name = queueFlagName(word);
    if (name === null) continue;
    const equals = word.indexOf("=");
    if (booleanCycleFlags.has(name)) {
      // FlagSet.bool uses last-wins semantics; retain only the effective value
      // so repeated assignments in different orders hash distinctly.
      lastBoolean.set(name, equals >= 0 ? word.slice(equals + 1) : "true");
      continue;
    }
    if (equals >= 0) {
      pairs.push(`--${name}=${word.slice(equals + 1)}`);
      continue;
    }
    let value = "";
    if (index + 1 < words.length) {
      value = words[index + 1]!;
      index++;
    }
    pairs.push(`--${name}=${value}`);
  }
  for (const [name, value] of lastBoolean) {
    pairs.push(`--${name}=${value}`);
  }
  return pairs.sort(compareBytes).join("\n");
}
