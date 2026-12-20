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

/** One scripted result. */
export interface DispatchEntry {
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
 * `Agent` result, an optional `subagent_type`. Throws on anything else, so a
 * typo cannot silently change what a subject is served.
 */
export function parseDispatchEntry(
  value: unknown,
  tool: DispatchTool,
): DispatchEntry {
  if (!isRecord(value)) throw new Error("a dispatch result is an object");
  for (const key of Object.keys(value))
    if (key !== "result" && key !== "subagent_type")
      throw new Error(
        `unknown dispatch result field ${quoteDiagnostic(key)}; allowed fields are subagent_type and result`,
      );
  const { result, subagent_type: type } = value;
  if (typeof result !== "string" || trimSpace(result) === "")
    throw new Error("a dispatch result needs a non-empty result string");
  if (Buffer.byteLength(result) > maxDispatchResultBytes)
    throw new Error(
      `a dispatch result is over ${maxDispatchResultBytes} bytes`,
    );
  if (type === undefined) return { result };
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
  return { subagentType: type, result };
}

function totalBytes(script: DispatchScript): number {
  return [...script.agent, ...script.schedule].reduce(
    (sum, entry) =>
      sum + Buffer.byteLength(entry.result) + (entry.subagentType?.length ?? 0),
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
export function parseDispatchJson(text: string): DispatchScript {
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
        return parseDispatchEntry(entry, tool);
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
    })),
    schedule: script.schedule.map((entry) => ({ result: entry.result })),
  });
}

/** Which scripted result a call takes, or -1 when none is left. */
export function nextEntry(
  entries: readonly DispatchEntry[],
  taken: ReadonlySet<number>,
  subagentType: string | undefined,
): number {
  return entries.findIndex(
    (entry, index) =>
      !taken.has(index) &&
      (entry.subagentType === undefined || entry.subagentType === subagentType),
  );
}

/** One recorded call, as the stand-in appends it to its log. */
export interface DispatchCall {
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
        return `=== ${where} (${how})\narguments: ${JSON.stringify(call.arguments, null, 2)}\nresult given to the subject:\n${call.result}\n`;
      })
      .join("\n") + "\n"
  );
}
