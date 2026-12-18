/**
 * Conversation handles for subject runs that span several provider processes.
 *
 * Claude and Copilot accept a session id chosen by the caller. Codex and
 * Antigravity assign one and report it on stdout, so their first turn starts
 * without an id and the id is read back before the second turn.
 */
import { randomUUID } from "node:crypto";
import { quoteDiagnostic } from "../encoding/text.ts";
import { ProviderTransportError, type Lane } from "./types.ts";

/**
 * How one provider process relates to the subject conversation it serves.
 * `single` is a conversation that ends with this process, `start` is the first
 * process of one that will be resumed, and `resume` continues one.
 */
export type Conversation =
  | { readonly kind: "single" }
  | { readonly kind: "start"; readonly id?: string }
  | { readonly kind: "resume"; readonly id: string };

/** Returns the conversation handle for the first turn of a case on `lane`. */
export function openConversation(
  lane: string,
  turns: number,
  newId: () => string = randomUUID,
): Conversation {
  if (turns <= 1) return { kind: "single" };
  return lane === "claude" || lane === "copilot"
    ? { kind: "start", id: newId() }
    : { kind: "start" };
}

// A session id becomes a command-line argument, so only the shapes the CLIs
// print are accepted from their output.
const reportedId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

const idEvents: Partial<Record<Lane, { type: string; field: string }>> = {
  codex: { type: "thread.started", field: "thread_id" },
  agy: { type: "init", field: "conversation_id" },
};

/**
 * Returns the handle that continues `conversation` after a successful turn
 * whose raw stdout is `stdout`. Throws a `ProviderTransportError` when the lane
 * assigns its own id and the output names none.
 */
export function continueConversation(
  lane: string,
  conversation: Conversation,
  stdout: Uint8Array,
): Conversation {
  if (conversation.kind === "resume") return conversation;
  if (conversation.kind === "start" && conversation.id !== undefined)
    return { kind: "resume", id: conversation.id };
  const event = idEvents[lane as Lane];
  if (event !== undefined)
    for (const line of Buffer.from(stdout).toString("utf8").split("\n")) {
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof value !== "object" || value === null) continue;
      const record = value as Record<string, unknown>;
      if ((record["type"] ?? record["event"]) !== event.type) continue;
      const id = record[event.field];
      if (typeof id === "string" && reportedId.test(id))
        return { kind: "resume", id };
    }
  throw new ProviderTransportError(
    `${quoteDiagnostic(lane)} reported no session id, so the next turn cannot resume its conversation`,
  );
}
