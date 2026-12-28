/**
 * Conversation handles for subject runs that span several provider processes.
 *
 * Claude and Copilot accept a session id chosen by the caller. Codex and
 * Antigravity assign one and report it on stdout, so their first turn starts
 * without an id and the id is read back before the second turn.
 */
import { randomUUID } from "node:crypto";
import { quoteDiagnostic } from "../encoding/text.ts";
import {
  decodeEventValue,
  structMembers,
  type JsonValue,
} from "./json-stream.ts";
import {
  agyEnvelope,
  parseJsonStream,
  type ParsedJsonStream,
} from "./response-core.ts";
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

function* agyIds(value: JsonValue): Generator<JsonValue> {
  for (const [key, member] of value.members ?? [])
    if (key === "conversation_id") yield member;
}

// Inspect only provider envelopes. A tool payload or the model's answer can
// contain unrelated session ids, even in an otherwise valid response.
function* sessionIds(
  lane: string,
  stream: ParsedJsonStream,
): Generator<JsonValue> {
  for (const value of stream.values) {
    switch (lane) {
      case "claude":
        yield* structMembers(value, "session_id");
        break;
      case "copilot": {
        const { type } = decodeEventValue(value);
        if (type === "session.start") {
          for (const data of structMembers(value, "data"))
            yield* structMembers(data, "sessionId");
        } else if (type === "result") yield* structMembers(value, "sessionId");
        break;
      }
      case "codex": {
        const { type } = decodeEventValue(value);
        // Older captures may identify the start by event alone.
        if (
          (type || new Map(value.members).get("event")?.value) ===
          "thread.started"
        )
          yield* structMembers(value, "thread_id");
        break;
      }
      case "agy": {
        const { event, results } = agyEnvelope(value);
        if (event === "init" || event === "result") yield* agyIds(value);
        for (const result of results) yield* agyIds(result);
        break;
      }
    }
  }
}

/**
 * Validates a successful turn, including the last, and returns its resume
 * handle. A single turn needs no id, but all reported ids must agree.
 * For a resumable case without a caller-selected id the first turn must supply one.
 * Later turns may omit it, but every reported id must match the case's handle.
 */
export function continueConversation(
  lane: string,
  conversation: Conversation,
  stdout: Uint8Array | ParsedJsonStream,
): Conversation {
  let id = conversation.kind === "single" ? undefined : conversation.id;
  const stream =
    stdout instanceof Uint8Array ? parseJsonStream(stdout) : stdout;
  for (const report of sessionIds(lane, stream)) {
    if (id === undefined) {
      if (typeof report.value !== "string" || !reportedId.test(report.value)) {
        if (conversation.kind === "single")
          throw new ProviderTransportError(
            `${quoteDiagnostic(lane)} reported an invalid session id`,
          );
        break;
      }
      id = report.value;
    } else if (report.value !== id)
      throw new ProviderTransportError(
        `${quoteDiagnostic(lane)} session id mismatch`,
      );
  }
  if (conversation.kind === "single") return conversation;
  if (id === undefined)
    throw new ProviderTransportError(
      `${quoteDiagnostic(lane)} reported no session id, so the next turn cannot resume its conversation`,
    );
  return { kind: "resume", id };
}
