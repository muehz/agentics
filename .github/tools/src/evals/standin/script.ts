/**
 * The dispatch stand-in's script: the results a case serves when its subject
 * calls the `Agent` or `ScheduleWakeup` tool. A case writes every result
 * itself. The engine runs no subagent and arms no wakeup, and it never makes a
 * result up.
 *
 * Calls are matched in order. An `Agent` result may name the `subagent_type` it
 * answers; a result that names none answers any call. A call with no result
 * left gets a neutral placeholder and is recorded as unscripted.
 */
import { rejectDuplicateProperties } from "../encoding/json-read.ts";
import { quoteDiagnostic, trimSpace } from "../encoding/text.ts";

/** The names of the stand-in's tools, as the model sees them without the `mcp__dispatch__` prefix. */
const dispatchTools = ["Agent", "ScheduleWakeup"] as const;
export type DispatchTool = (typeof dispatchTools)[number];

export const maxDispatchEntries = 32;
const maxDispatchResultBytes = 16 * 1024;
const maxDispatchScriptBytes = 128 * 1024;
const maxSubagentTypeChars = 80;

/** A scripted container file. An absent digest requires a new file. */
export interface DispatchFile {
  path: string;
  content: string;
  beforeSha256?: string;
}

function parseFiles(value: unknown): DispatchFile[] {
  if (!Array.isArray(value) || !value.length || value.length > 16)
    throw new Error("files must contain 1 to 16 writes");
  const seen = new Set<string>();
  return value.map((file) => {
    if (
      !isRecord(file) ||
      Object.keys(file).some(
        (k) => !["path", "content", "beforeSha256"].includes(k),
      )
    )
      throw new Error("invalid dispatch file fields");
    const { path, content, beforeSha256 } = file;
    if (
      typeof path !== "string" ||
      path.length > 240 ||
      !path
        .split("/")
        .every(
          (p) => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(p) && !p.endsWith("."),
        )
    )
      throw new Error("invalid dispatch file path");
    if (seen.has(path.toLowerCase()))
      throw new Error("duplicate dispatch file path");
    seen.add(path.toLowerCase());
    if (
      typeof content !== "string" ||
      Buffer.byteLength(content) > maxDispatchResultBytes ||
      content.includes("\0")
    )
      throw new Error("invalid dispatch file content");
    if (beforeSha256 === undefined) return { path, content };
    if (
      typeof beforeSha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(beforeSha256)
    )
      throw new Error("invalid beforeSha256");
    return { path, content, beforeSha256 };
  });
}

/** One scripted result. */
export interface DispatchEntry {
  /** Optional case-insensitive prefix of the workspace Agent description. */
  descriptionPrefix?: string;
  /** Files supplied by the case, never authored by the subject. */
  files?: DispatchFile[];
  /** The `subagent_type` this result answers. Absent: any call, in order. Only for `Agent`. */
  subagentType?: string;
  /** The text the subject is given back, exactly as written in the case. */
  result: string;
}

/** The results a case scripts, by tool, each in the order it is served. */
export interface DispatchScript {
  agent: DispatchEntry[];
  schedule: DispatchEntry[];
}

/** The text served when a call has no scripted result left. */
export const unscriptedResult: Record<DispatchTool, string> = {
  Agent:
    "No result is scripted for this subagent call. No subagent ran, so there is no output to report.",
  ScheduleWakeup:
    "No wakeup was armed. None is scripted for this call and nothing will fire in this session.",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parses one scripted result, an object with a `result` string and, for an
 * `Agent` result, an optional `subagent_type` and workspace files. Throws on anything else, so a
 * typo cannot silently change what a subject is served.
 */
export function parseDispatchEntry(
  value: unknown,
  tool: DispatchTool,
  workspace = false,
): DispatchEntry {
  if (!isRecord(value)) throw new Error("a dispatch result is an object");
  for (const key of Object.keys(value))
    if (
      key !== "result" &&
      key !== "subagent_type" &&
      key !== "files" &&
      key !== "description_prefix"
    )
      throw new Error(
        `unknown dispatch result field ${quoteDiagnostic(key)}; allowed fields are subagent_type and result, plus files and description_prefix for workspace Agent results`,
      );
  const { result, subagent_type: type } = value;
  if (typeof result !== "string" || trimSpace(result) === "")
    throw new Error("a dispatch result needs a non-empty result string");
  if (Buffer.byteLength(result) > maxDispatchResultBytes)
    throw new Error(
      `a dispatch result is over ${maxDispatchResultBytes} bytes`,
    );
  if (value["files"] !== undefined && (!workspace || tool !== "Agent"))
    throw new Error("files require a workspace Agent result");
  const prefix = value["description_prefix"];
  if (
    prefix !== undefined &&
    (!workspace ||
      tool !== "Agent" ||
      typeof prefix !== "string" ||
      !prefix.trim() ||
      prefix.length > 80 ||
      /[\p{Cc}\p{Cf}]/u.test(prefix))
  )
    throw new Error(
      "description_prefix requires a workspace Agent and a printable prefix of up to 80 characters",
    );
  if (
    value["files"] !== undefined &&
    type === undefined &&
    prefix === undefined
  )
    throw new Error("files require subagent_type or description_prefix");
  const base = {
    result,
    ...(prefix !== undefined && { descriptionPrefix: prefix }),
  };
  const entry =
    value["files"] === undefined
      ? base
      : { ...base, files: parseFiles(value["files"]) };
  if (type === undefined) return entry;
  if (tool !== "Agent")
    throw new Error("subagent_type belongs to an agent result only");
  if (
    typeof type !== "string" ||
    type === "" ||
    type.length > maxSubagentTypeChars ||
    type !== trimSpace(type) ||
    /[\p{Cc}\p{Cf}]/u.test(type)
  )
    throw new Error(
      `subagent_type must be a printable name of at most ${maxSubagentTypeChars} characters`,
    );
  return { subagentType: type, ...entry };
}

function totalBytes(script: DispatchScript): number {
  return [...script.agent, ...script.schedule].reduce(
    (sum, entry) =>
      sum +
      (entry.files ? Buffer.byteLength(JSON.stringify(entry.files)) : 0) +
      Buffer.byteLength(entry.result) +
      Buffer.byteLength(entry.descriptionPrefix ?? "") +
      (entry.subagentType?.length ?? 0),
    0,
  );
}

/** Checks the limits that hold for a whole script. */
export function checkDispatchScript(script: DispatchScript): DispatchScript {
  for (const tool of ["agent", "schedule"] as const)
    if (script[tool].length > maxDispatchEntries)
      throw new Error(
        `dispatch ${tool} results exceed the limit of ${maxDispatchEntries}`,
      );
  if (totalBytes(script) > maxDispatchScriptBytes)
    throw new Error(
      `dispatch results exceed the limit of ${maxDispatchScriptBytes} bytes`,
    );
  return script;
}

/**
 * Parses a `%% dispatch` block: one JSON object with an `agent` list, a
 * `schedule` list, or both, each holding results in the order they are served.
 * An empty script is valid. It records every call and answers none.
 */
export function parseDispatchJson(
  text: string,
  workspace = false,
): DispatchScript {
  let value: unknown;
  try {
    const duplicate = rejectDuplicateProperties(text);
    if (duplicate !== null) throw new Error(duplicate);
    value = JSON.parse(text);
  } catch (cause) {
    throw new Error(`dispatch is not valid JSON: ${(cause as Error).message}`, {
      cause,
    });
  }
  if (!isRecord(value)) throw new Error("dispatch is a JSON object");
  for (const key of Object.keys(value))
    if (key !== "agent" && key !== "schedule")
      throw new Error(
        `unknown dispatch key ${quoteDiagnostic(key)}; allowed keys are agent and schedule`,
      );
  const read = (key: "agent" | "schedule", tool: DispatchTool) => {
    const list = value[key];
    if (list === undefined) return [];
    if (!Array.isArray(list))
      throw new Error(`dispatch ${key} is a list of results`);
    return list.map((entry, index) => {
      try {
        return parseDispatchEntry(entry, tool, workspace);
      } catch (cause) {
        throw new Error(
          `dispatch ${key} result ${index + 1}: ${(cause as Error).message}`,
          { cause },
        );
      }
    });
  };
  return checkDispatchScript({
    agent: read("agent", "Agent"),
    schedule: read("schedule", "ScheduleWakeup"),
  });
}

/** The script as the stand-in server reads it from its file. */
export function dispatchScriptFile(script: DispatchScript): string {
  return JSON.stringify({
    agent: script.agent.map((entry) => ({
      ...(entry.subagentType !== undefined && {
        subagent_type: entry.subagentType,
      }),
      result: entry.result,
      files: entry.files,
      description_prefix: entry.descriptionPrefix,
    })),
    schedule: script.schedule.map((entry) => ({ result: entry.result })),
  });
}

/** Which scripted result a call takes, or -1 when none is left. */
export function nextEntry(
  entries: readonly DispatchEntry[],
  taken: ReadonlySet<number>,
  subagentType: string | undefined,
  description = "",
): number {
  return entries.findIndex(
    (entry, index) =>
      !taken.has(index) &&
      (!entry.descriptionPrefix ||
        description
          .toLowerCase()
          .startsWith(entry.descriptionPrefix.toLowerCase())) &&
      (entry.subagentType === undefined || entry.subagentType === subagentType),
  );
}

/** A failed workspace write invalidates the run even if the subject retries. */
export const dispatchWriteFailure = "dispatch file application failed";

/** One recorded call, as the stand-in appends it to its log. */
export interface DispatchCall {
  /** Files supplied by the case, never authored by the subject. */
  files?: DispatchFile[];
  seq: number;
  tool: DispatchTool;
  /** Every argument the subject passed, unchanged, including the prompt text. */
  arguments: unknown;
  /** True when the result came from the case's script. False for the neutral placeholder or an error. */
  scripted: boolean;
  /** The index in the script's list for this tool, when scripted. */
  entry?: number;
  /** The text the subject was given back. */
  result: string;
  /** Why the call was refused, when it was. */
  error?: string;
}

/** Reads a stand-in log. A line that is not a call is an error, so a damaged log fails loudly. */
export function parseDispatchLog(text: string): DispatchCall[] {
  const calls: DispatchCall[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    if (line.trim() === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (cause) {
      throw new Error(`dispatch log line ${index + 1} is not JSON`, { cause });
    }
    if (
      !isRecord(value) ||
      typeof value["seq"] !== "number" ||
      !(dispatchTools as readonly unknown[]).includes(value["tool"]) ||
      typeof value["scripted"] !== "boolean" ||
      typeof value["result"] !== "string"
    )
      throw new Error(`dispatch log line ${index + 1} is not a call`);
    calls.push(value as unknown as DispatchCall);
  }
  return calls;
}

/**
 * The calls as the grader reads them. It states, before each call, whether the
 * result was scripted, so a placeholder is never taken for a subagent's work.
 */
export function dispatchTranscript(
  calls: readonly { session: string; call: DispatchCall }[],
): string {
  if (calls.length === 0)
    return "The subject made no Agent or ScheduleWakeup call.\n";
  return (
    calls
      .map(({ session, call }) => {
        const where = `case ${session}, call ${call.seq}: ${call.tool}`;
        const how = call.scripted
          ? `result scripted by the case (entry ${(call.entry ?? 0) + 1})`
          : call.error !== undefined
            ? `call refused by the stand-in: ${call.error}`
            : "no result scripted: neutral placeholder";
        return `=== ${where} (${how})\narguments: ${JSON.stringify(call.arguments, null, 2)}\n${call.files ? `Files written by the stand-in from case data (not subject work): ${JSON.stringify(call.files)}\n` : ""}result given to the subject:\n${call.result}\n`;
      })
      .join("\n") + "\n"
  );
}
