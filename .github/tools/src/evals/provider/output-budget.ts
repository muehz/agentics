import {
  decodeStruct,
  decodeValues,
  type JsonValue,
} from "../evidence/json-stream.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import type { ParsedJsonStream } from "./response-core.ts";

/**
 * The largest command output, in UTF-8 bytes, each lane's provider shows its
 * model whole. A lane with no entry has no budget.
 */
export const outputBudgets: ReadonlyMap<string, number> = new Map([
  ["codex", 40000],
]);

/**
 * The packet reader's page size, in UTF-8 bytes, per lane: each sits below
 * the size at which the lane's provider stops showing its model a tool result
 * whole (spike of 2026-11-21, #66 and #73). Claude spills a result past about
 * 50,000 characters, Codex cuts near 40 KB and Copilot spills past 20 KiB.
 */
export const readerPageBytes: ReadonlyMap<string, number> = new Map([
  ["claude", 48000],
  ["codex", 30000],
  ["copilot", 8000],
  ["agy", 8000],
]);

/** A command whose recorded output exceeded its lane's budget. */
export interface OverBudget {
  command: string;
  bytes: number;
}

/**
 * Lists, in stream order, the command outputs in retained stdout that exceed
 * the budget, and counts the commands scanned; no budget scans nothing. Bytes
 * are UTF-8 bytes after decoding, so each invalid byte inside an output counts
 * as U+FFFD, 3 bytes. A malformed stream ends the scan with what it found; a
 * malformed event is skipped. A command that is not a string prints as "".
 */
export function scanOutputBudget(
  budget: number | undefined,
  raw: Uint8Array,
  parsed?: ParsedJsonStream,
): { over: OverBudget[]; scanned: number } {
  const over: OverBudget[] = [];
  let scanned = 0;
  if (budget === undefined) return { over, scanned };
  const visit = (value: JsonValue) => {
    try {
      const event = decodeStruct(value, { type: "string", item: "raw" });
      if (event.type !== "item.completed" || event.item === undefined) return;
      const item = decodeStruct(event.item, {
        type: "string",
        command: "raw",
        aggregated_output: "raw",
      });
      if (item.type !== "command_execution") return;
      const output = item.aggregated_output;
      if (output?.kind !== "string") return;
      scanned++;
      const bytes = Buffer.byteLength(output.value as string, "utf8");
      if (bytes > budget)
        over.push({
          command:
            item.command?.kind === "string"
              ? (item.command.value as string)
              : "",
          bytes,
        });
    } catch {
      // An event that does not decode is not a command.
    }
  };
  if (parsed !== undefined) {
    for (const value of parsed.values) visit(value);
    return { over, scanned };
  }
  try {
    for (const value of decodeValues(decodeByteString(raw))) visit(value);
  } catch {
    // A stream that stops decoding keeps what came before.
  }
  return { over, scanned };
}
