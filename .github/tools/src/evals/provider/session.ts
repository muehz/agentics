/**
 * Conversation handles for subject runs that span several provider processes.
 *
 * Claude and Copilot accept a session id chosen by the caller. Codex and
 * Antigravity assign one and report it on stdout, so their first turn starts
 * without an id and the id is read back before the second turn.
 */
import { randomUUID } from "node:crypto";
import { quoteDiagnostic } from "../encoding/text.ts";
import type { JsonValue } from "./json-stream.ts";
import { parseJsonStream, type ParsedJsonStream } from "./response-core.ts";
import { ProviderTransportError } from "./types.ts";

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

// Only provider envelopes name the conversation. An id in a tool call or
// in the model's answer has no bearing on which session produced the turn.
function* sessionIds(
  lane: string,
  stream: ParsedJsonStream,
): Generator<JsonValue> {
  if (lane !== "codex" && lane !== "agy") return;
  const field = lane === "codex" ? "thread_id" : "conversation_id";
  for (const value of stream.values) {
    const fields = new Map(value.members);
    let envelope: JsonValue | undefined = value;
    if (lane === "codex") {
      if (
        (fields.get("type") ?? fields.get("event"))?.value !== "thread.started"
      )
        continue;
    } else {
      // Antigravity can return the result directly or wrap it in a stream
      // event. Both forms can repeat the conversation id.
      const event = (fields.get("event") ?? fields.get("type"))?.value;
      const standalone = event === undefined && fields.has("status");
      if (event === "result") envelope = fields.get("result");
      else if (event !== "init" && !standalone) continue;
    }
    for (const [key, id] of envelope?.members ?? [])
      if (key === field) yield id;
  }
}

/**
 * Validates a successful turn, including the last, and returns its resume
 * handle. A provider-assigned id is required on the first turn. Later turns
 * may omit it, but every id reported must agree with the case's handle.
 */
export function continueConversation(
  lane: string,
  conversation: Conversation,
  stdout: Uint8Array | ParsedJsonStream,
): Conversation {
  if (conversation.kind === "single") return conversation;
  let id = conversation.id;
  const stream =
    stdout instanceof Uint8Array ? parseJsonStream(stdout) : stdout;
  for (const report of sessionIds(lane, stream)) {
    if (id !== undefined && report.value !== id)
      throw new ProviderTransportError(
        `${quoteDiagnostic(lane)} session id mismatch`,
      );
    if (typeof report.value !== "string" || !reportedId.test(report.value))
      break;
    id = report.value;
  }
  if (id === undefined)
    throw new ProviderTransportError(
      `${quoteDiagnostic(lane)} reported no session id, so the next turn cannot resume its conversation`,
    );
  return { kind: "resume", id };
}
