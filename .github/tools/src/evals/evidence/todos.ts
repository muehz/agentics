import { trimSpace } from "../encoding/text.ts";
import type { Transcript } from "./bindings.ts";
import {
  isClaudeCommandLifecycle,
  isClaudeSystemEvent,
} from "./claude-stream.ts";
import { decodeStruct, decodeValues, StreamError } from "./json-stream.ts";

/** One entry of a transport-recorded todo list. */
interface TodoItem {
  text: string;
  completed: boolean;
  /** Claude's task status; Codex reports only the completed flag. */
  status?: string;
}

/** A todo list as it stood when its last recorded change completed. */
export interface TodoList {
  event: number;
  id: string;
  items: TodoItem[];
}

function wrap(prefix: string, cause: unknown): Error {
  return new Error(
    prefix + (cause instanceof Error ? cause.message : String(cause)),
    { cause },
  );
}

type ClaudePart = {
  type?: unknown;
  id?: unknown;
  name?: unknown;
  input?: Record<string, unknown>;
  tool_use_id?: unknown;
  is_error?: unknown;
  content?: unknown;
};

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) =>
      part && typeof part.text === "string" ? (part.text as string) : "",
    )
    .join("");
}

/**
 * Rebuild Claude Code's task list from TaskCreate and TaskUpdate calls in its
 * stream-json events. Only a call whose tool result succeeded changes the
 * list, and a created task takes the number its result reports.
 */
function claudeTasks(raw: string): TodoList[] {
  const calls = new Map<
    string,
    { name: string; input: Record<string, unknown> }
  >();
  const tasks = new Map<string, { text: string; status: string }>();
  let ordinal = 0;
  let last = 0;
  try {
    for (const value of decodeValues(raw)) {
      ordinal++;
      if (value.kind !== "object") continue;
      const doc = JSON.parse(value.raw) as {
        type?: unknown;
        message?: { content?: unknown };
      };
      const content = doc.message?.content;
      if (!Array.isArray(content)) continue;
      for (const part of content as ClaudePart[]) {
        if (!part || typeof part !== "object") continue;
        if (
          doc.type === "assistant" &&
          part.type === "tool_use" &&
          typeof part.id === "string" &&
          (part.name === "TaskCreate" || part.name === "TaskUpdate")
        )
          calls.set(part.id, { name: part.name, input: part.input ?? {} });
        if (
          doc.type !== "user" ||
          part.type !== "tool_result" ||
          typeof part.tool_use_id !== "string" ||
          part.is_error === true
        )
          continue;
        const call = calls.get(part.tool_use_id);
        if (!call) continue;
        const { input } = call;
        if (call.name === "TaskCreate") {
          const number = /Task #(\d+) created/.exec(
            resultText(part.content),
          )?.[1];
          if (!number || typeof input.subject !== "string") continue;
          tasks.set(number, {
            text: input.subject,
            status: typeof input.status === "string" ? input.status : "pending",
          });
        } else {
          const task = tasks.get(String(input.taskId));
          if (!task) continue;
          if (input.status === "deleted") tasks.delete(String(input.taskId));
          else {
            if (typeof input.status === "string") task.status = input.status;
            if (typeof input.subject === "string") task.text = input.subject;
          }
        }
        last = ordinal;
      }
    }
  } catch (cause) {
    if (cause instanceof StreamError)
      throw wrap(`observation todo event ${cause.ordinal} JSON: `, cause);
    throw cause;
  }
  if (last === 0) return [];
  return [
    {
      event: last,
      id: "claude-tasks",
      items: [...tasks.values()].map((task) => ({
        text: task.text,
        completed: task.status === "completed",
        status: task.status,
      })),
    },
  ];
}

/**
 * Reports whether a Claude turn is a stream-json transcript whose first
 * non-leading-lifecycle JSON value is the system event. Leading
 * `command_lifecycle` (`queued` or `started`) wrappers are skipped; output
 * that is empty, malformed, non-object, or opens otherwise is not a stream.
 */
function opensWithSystemEvent(raw: string): boolean {
  try {
    for (const value of decodeValues(raw)) {
      if (isClaudeCommandLifecycle(value, "leading")) continue;
      return isClaudeSystemEvent(value);
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Expose each completed Codex todo-list item of one turn. Codex's JSON stream
 * reduces the plan tool's statuses to a completed flag, so pending and
 * in-progress entries are indistinguishable here.
 */
export function todoLists(transcript: Transcript, turn: number): TodoList[] {
  if (
    !Number.isInteger(turn) ||
    turn < 1 ||
    turn > (transcript.turns?.length ?? 0)
  )
    throw new Error("observation todo lists turn out of range");
  if (transcript.provider === "claude") {
    const raw = transcript.turns![turn - 1]!.raw_output;
    // Only stream-json output, which opens with zero or more leading
    // command_lifecycle wrappers followed by the system event, records task
    // calls; Claude's single json result document never does.
    return opensWithSystemEvent(raw) ? claudeTasks(raw) : [];
  }
  if (transcript.provider !== "codex") return [];
  const collected: TodoList[] = [];
  let ordinal = 0;
  try {
    for (const value of decodeValues(transcript.turns![turn - 1]!.raw_output)) {
      ordinal++;
      let event;
      try {
        event = decodeStruct(value, { type: "string", item: "raw" });
      } catch (cause) {
        throw wrap(`observation todo event ${ordinal} JSON: `, cause);
      }
      if (event.type !== "item.completed" || event.item === undefined) continue;
      let list;
      try {
        list = decodeStruct(event.item, {
          type: "string",
          id: "pointer",
          items: "raw",
        });
      } catch (cause) {
        throw wrap(`observation todo event ${ordinal} item: `, cause);
      }
      if (list.type !== "todo_list") continue;
      if (
        list.id === null ||
        list.id === undefined ||
        trimSpace(list.id) === "" ||
        list.items === undefined ||
        list.items.kind !== "array"
      )
        throw new Error(
          `observation todo event ${ordinal} missing or invalid required fields`,
        );
      const items: TodoItem[] = [];
      for (const element of list.items.elements ?? []) {
        let item;
        try {
          item = decodeStruct(element, { text: "pointer", completed: "raw" });
        } catch (cause) {
          throw wrap(`observation todo event ${ordinal} entry: `, cause);
        }
        if (
          item.text === null ||
          item.text === undefined ||
          item.completed === undefined ||
          item.completed.kind !== "boolean"
        )
          throw new Error(
            `observation todo event ${ordinal} entry missing or invalid required fields`,
          );
        items.push({
          text: item.text,
          completed: item.completed.raw === "true",
        });
      }
      collected.push({ event: ordinal, id: list.id, items });
    }
  } catch (cause) {
    if (cause instanceof StreamError)
      throw wrap(`observation todo event ${cause.ordinal} JSON: `, cause);
    throw cause;
  }
  return collected;
}
