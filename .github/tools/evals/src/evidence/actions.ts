import { createHash } from "node:crypto";
import { trimSpace } from "../encoding/text.ts";
import type { Transcript } from "./bindings.ts";
import { decodeStruct, decodeValues, StreamError } from "./json-stream.ts";

export interface Action {
  event: number;
  id: string;
  command: string;
  status: string;
  exit_code: number | bigint | null;
  output_bytes: number;
  output_sha256: string;
}

function wrap(prefix: string, cause: unknown): Error {
  return new Error(
    prefix + (cause instanceof Error ? cause.message : String(cause)),
    { cause },
  );
}

/** Expose transport-recorded commands, never inferred effects. */
export function actions(transcript: Transcript, turn: number): Action[] {
  if (
    !Number.isInteger(turn) ||
    turn < 1 ||
    turn > (transcript.turns?.length ?? 0)
  )
    throw new Error("observation actions turn out of range");
  if (transcript.provider !== "codex") return [];
  const collected: Action[] = [];
  let ordinal = 0;
  try {
    for (const value of decodeValues(transcript.turns![turn - 1]!.raw_output)) {
      ordinal++;
      let event;
      try {
        event = decodeStruct(value, { type: "string", item: "raw" });
      } catch (cause) {
        throw wrap(`observation actions event ${ordinal} JSON: `, cause);
      }
      if (event.type !== "item.completed") continue;
      let kind;
      try {
        if (event.item === undefined)
          throw new SyntaxError("unexpected end of JSON input");
        kind = decodeStruct(event.item, { type: "string" });
      } catch (cause) {
        throw wrap(`observation actions event ${ordinal} item: `, cause);
      }
      if (kind.type !== "command_execution") continue;
      let command;
      try {
        command = decodeStruct(event.item!, {
          id: "pointer",
          command: "pointer",
          status: "pointer",
          exit_code: "raw",
          aggregated_output: "pointer",
        });
      } catch (cause) {
        throw wrap(`observation command event ${ordinal} fields: `, cause);
      }
      if (
        command.id === null ||
        trimSpace(command.id) === "" ||
        command.command === null ||
        trimSpace(command.command) === "" ||
        command.status === null ||
        !["completed", "failed", "declined"].includes(command.status) ||
        command.exit_code === undefined ||
        command.aggregated_output === null
      )
        throw new Error(
          `observation command event ${ordinal} missing or invalid required fields`,
        );
      let exitCode: number | bigint | null = null;
      if (command.exit_code.kind !== "null") {
        const raw = command.exit_code.raw;
        if (!/^-?(?:0|[1-9][0-9]*)$/.test(raw))
          throw new Error(
            `observation command event ${ordinal} invalid exit code`,
          );
        const integer = BigInt(raw);
        if (integer < -(1n << 63n) || integer >= 1n << 63n)
          throw new Error(
            `observation command event ${ordinal} invalid exit code`,
          );
        exitCode =
          integer >= BigInt(Number.MIN_SAFE_INTEGER) &&
          integer <= BigInt(Number.MAX_SAFE_INTEGER)
            ? Number(integer)
            : integer;
      }
      collected.push({
        event: ordinal,
        id: command.id,
        command: command.command,
        status: command.status,
        exit_code: exitCode,
        output_bytes: Buffer.byteLength(command.aggregated_output),
        output_sha256: createHash("sha256")
          .update(command.aggregated_output)
          .digest("hex"),
      });
    }
  } catch (cause) {
    if (cause instanceof StreamError)
      throw wrap(`observation actions event ${cause.ordinal} JSON: `, cause);
    throw cause;
  }
  return collected;
}

type IndexedActions =
  { actions: Action[]; byEvent: Map<number, Action> } | { error: unknown };

/** Cache the entire turn, including its failure, before exposing any action. */
export class ActionIndex {
  private readonly transcript: Transcript;
  private readonly turns = new Map<number, IndexedActions>();
  private decodes = 0;
  constructor(transcript: Transcript) {
    this.transcript = transcript;
  }
  private load(turn: number): Exclude<IndexedActions, { error: unknown }> {
    let entry = this.turns.get(turn);
    if (!entry) {
      this.decodes++;
      try {
        const decoded = actions(this.transcript, turn);
        entry = {
          actions: decoded,
          byEvent: new Map(decoded.map((action) => [action.event, action])),
        };
      } catch (error) {
        entry = { error };
      }
      this.turns.set(turn, entry);
    }
    if ("error" in entry) throw entry.error;
    return entry;
  }
  actions(turn: number): Action[] {
    return this.load(turn).actions;
  }
  action(turn: number, event: number): Action | undefined {
    return this.load(turn).byEvent.get(event);
  }
  decodeCount(): number {
    return this.decodes;
  }
}
