import { trimSpace } from "../encoding/text.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import {
  decodeClaudeValue,
  decodeEventValue,
  decodeStream,
  type JsonValue,
} from "./json-stream.ts";
import {
  classifyClaudeStream,
  isClaudeCommandLifecycle,
  isClaudeSystemEvent,
  type ClaudeStreamFrame,
} from "../evidence/claude-stream.ts";
import { formatJsonSyntaxError } from "../evidence/json-stream.ts";
import { ProviderTransportError } from "./types.ts";

export interface ParsedJsonStream {
  readonly values: readonly JsonValue[];
  readonly error?: unknown;
}

/** Decodes a retained stdout byte stream once, capturing any trailing syntax error. */
export function parseJsonStream(raw: Uint8Array): ParsedJsonStream {
  const values: JsonValue[] = [];
  const stream = decodeStream(raw);
  try {
    for (const value of stream) values.push(value);
    return { values };
  } catch (error) {
    return { values, error };
  }
}

const fail = (message: string): never => {
  throw new ProviderTransportError(message);
};

function streamError(raw: Uint8Array, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return formatJsonSyntaxError(decodeByteString(raw), message);
}

function typedError(value: JsonValue, lane: "claude" | "event"): string {
  const schemas: Record<string, Record<string, string>> = {
    claude: {
      type: "string",
      subtype: "string",
      is_error: "bool",
      result: "string",
      structured_output: "raw",
    },
    event: {
      type: "string",
      message: "string",
      agentId: "string",
      exitCode: "int",
      item: "item",
      data: "data",
    },
    item: { type: "string", text: "string" },
    data: { content: "string", agentId: "string", parentToolCallId: "string" },
  };
  const fold = (s: string) =>
    s.replace(/[a-zſK]/g, (c) =>
      c === "ſ" ? "S" : c === "K" ? "K" : c.toUpperCase(),
    );
  const kind = (v: JsonValue) => (v.kind === "boolean" ? "bool" : v.kind);
  const intBits = process.arch === "ia32" || process.arch === "arm" ? 32n : 64n;
  const itemType =
    'struct { Type string "json:\\"type\\""; Text *string "json:\\"text\\"" }';
  const dataType =
    'struct { Content *string "json:\\"content\\""; AgentID string "json:\\"agentId\\""; ParentToolCallID string "json:\\"parentToolCallId\\"" }';
  const eventType = `struct { Type string "json:\\"type\\""; Message string "json:\\"message\\""; AgentID string "json:\\"agentId\\""; ExitCode *int "json:\\"exitCode\\""; Item ${itemType} "json:\\"item\\""; Data ${dataType} "json:\\"data\\"" }`;
  const walk = (
    v: JsonValue,
    schema: string,
    parent: string,
  ): string | undefined => {
    if (v.kind === "null") return;
    if (v.kind !== "object") {
      if (schema === "item" || schema === "data")
        return `json: cannot unmarshal ${kind(v)} into Go struct field .${parent} of type ${schema === "item" ? itemType : dataType}`;
      return `json: cannot unmarshal ${kind(v)} into Go value of type ${lane === "claude" ? "provider.claudeResult" : eventType}`;
    }
    for (const [key, entry] of v.members ?? []) {
      const entries = Object.entries(schemas[schema]!);
      const target = (entries.find(([tag]) => key === tag) ??
        entries.find(([tag]) => fold(key) === fold(tag)))?.[1];
      if (!target || target === "raw" || entry.kind === "null") continue;
      if (target === "item" || target === "data") {
        const nested = walk(entry, target, parent ? `${parent}.${key}` : key);
        if (nested) return nested;
      } else if (
        entry.kind !==
          (target === "bool"
            ? "boolean"
            : target === "int"
              ? "number"
              : "string") ||
        (target === "int" &&
          (!/^-?(?:0|[1-9][0-9]*)$/.test(entry.raw) ||
            BigInt(entry.raw) < -(1n << (intBits - 1n)) ||
            BigInt(entry.raw) >= 1n << (intBits - 1n)))
      ) {
        const owner = lane === "claude" ? "claudeResult" : "";
        const valueType =
          target === "int" && entry.kind === "number"
            ? `number ${entry.raw}`
            : kind(entry);
        return `json: cannot unmarshal ${valueType} into Go struct field ${owner}.${parent ? parent + "." : ""}${key} of type ${target}`;
      }
    }
  };
  return walk(value, lane, "") ?? "invalid JSON type";
}

function decode<T>(
  value: JsonValue,
  lane: "claude" | "event",
  fn: (v: JsonValue) => T,
): T {
  try {
    return fn(value);
  } catch {
    return fail(typedError(value, lane));
  }
}

function checkSuccessfulClaudeResult(
  result: ReturnType<typeof decodeClaudeValue>,
) {
  if (
    result.type !== "result" ||
    result.subtype !== "success" ||
    result.isError !== false
  ) {
    return fail("missing successful result");
  }
  return result;
}

function decodeClaudeFrame(
  raw: Uint8Array,
  frame: ClaudeStreamFrame,
  trailingError?: unknown,
) {
  if (frame.kind === "empty") return fail("EOF");
  if (frame.kind === "single") {
    // Decode the first document before checking trailing documents or syntax
    // errors so Go-parity type errors take precedence over framing errors.
    const result = decode(frame.value, "claude", decodeClaudeValue);
    if (frame.extra || trailingError !== undefined) {
      return fail("expected one result document");
    }
    return checkSuccessfulClaudeResult(result);
  }
  if (trailingError !== undefined) return fail(streamError(raw, trailingError));
  if (frame.kind === "invalid") {
    return fail(
      frame.reason === "lifecycle-only" || frame.reason === "missing-result"
        ? "missing successful result"
        : "invalid event sequence",
    );
  }
  return checkSuccessfulClaudeResult(
    decode(frame.result, "claude", decodeClaudeValue),
  );
}

function firstClaude(raw: Uint8Array, parsed?: ParsedJsonStream) {
  if (parsed !== undefined) {
    if (parsed.values.length === 0) {
      if (parsed.error !== undefined) {
        return fail(streamError(raw, parsed.error));
      }
      return fail("EOF");
    }
    return decodeClaudeFrame(
      raw,
      classifyClaudeStream(parsed.values),
      parsed.error,
    );
  }
  const stream = decodeStream(raw);
  let first: IteratorResult<JsonValue>;
  try {
    first = stream.next();
  } catch (e) {
    return fail(streamError(raw, e));
  }
  if (first.done) return fail("EOF");
  if (
    !isClaudeSystemEvent(first.value) &&
    !isClaudeCommandLifecycle(first.value, "leading")
  ) {
    const result = decode(first.value, "claude", decodeClaudeValue);
    try {
      if (!stream.next().done) return fail("expected one result document");
    } catch {
      return fail("expected one result document");
    }
    return checkSuccessfulClaudeResult(result);
  }
  // Task-tool observations record Claude's stream-json events, which may be
  // wrapped in leading/trailing command_lifecycle events around the stream.
  const values: JsonValue[] = [first.value];
  try {
    for (let next = stream.next(); !next.done; next = stream.next()) {
      values.push(next.value);
    }
  } catch (e) {
    return fail(streamError(raw, e));
  }
  return decodeClaudeFrame(raw, classifyClaudeStream(values));
}

function finalText(value: string | null): Buffer {
  if (value === null || trimSpace(value) === "")
    return fail("missing final evaluator text");
  return Buffer.from(encodeByteString(value));
}

function memberOf(value: JsonValue, name: string): JsonValue | undefined {
  if (value.kind !== "object" || !value.members) return undefined;
  let found: JsonValue | undefined;
  for (const [key, entry] of value.members) if (key === name) found = entry;
  return found;
}

/**
 * Antigravity uses only the exact event key to distinguish a stream from a
 * standalone result. The last result supplies the answer, but every result
 * can report a conversation id.
 */
export function agyEnvelope(value: JsonValue): {
  event: string | undefined;
  results: JsonValue[];
} {
  if (value.kind !== "object") return fail("expected JSON object");
  const field = memberOf(value, "event");
  if (field === undefined) return { event: undefined, results: [value] };
  if (typeof field.value !== "string") return fail("invalid event sequence");
  const results: JsonValue[] = [];
  if (field.value === "result")
    for (const [key, entry] of value.members!)
      if (key === "result") results.push(entry);
  return { event: field.value, results };
}

function decodeAgyEnvelope(
  raw: Uint8Array,
  parsed?: ParsedJsonStream,
): {
  status: string;
  response: string | null;
  error: string | null;
  structuredOutput?: JsonValue;
} {
  let lastResult: JsonValue | undefined;
  let count = 0;
  let sawStreamEvent = false;
  const consume = (value: JsonValue) => {
    count++;
    const { event, results } = agyEnvelope(value);
    if (event !== undefined) {
      sawStreamEvent = true;
      if (lastResult !== undefined) return fail("invalid event sequence");
      if (event === "result") {
        const inner = results.at(-1);
        if (!inner || inner.kind !== "object")
          return fail("missing result object");
        lastResult = inner;
      }
      return;
    }
    if (sawStreamEvent || count > 1)
      return fail("expected one result document");
    lastResult = results[0];
  };
  if (parsed !== undefined) {
    for (const value of parsed.values) consume(value);
    if (parsed.error !== undefined) return fail(streamError(raw, parsed.error));
  } else {
    const stream = decodeStream(raw);
    for (;;) {
      let next: IteratorResult<JsonValue>;
      try {
        next = stream.next();
      } catch (e) {
        return fail(streamError(raw, e));
      }
      if (next.done) break;
      consume(next.value);
    }
  }
  if (count === 0) return fail("EOF");
  if (!lastResult) return fail("missing completion event");
  const statusField = memberOf(lastResult, "status");
  const status =
    statusField?.kind === "string" && typeof statusField.value === "string"
      ? statusField.value
      : "";
  const responseField = memberOf(lastResult, "response");
  const response =
    responseField?.kind === "string" && typeof responseField.value === "string"
      ? responseField.value
      : null;
  const errorField = memberOf(lastResult, "error");
  const error =
    errorField?.kind === "string" && typeof errorField.value === "string"
      ? errorField.value
      : null;
  const structuredOutput = memberOf(lastResult, "structured_output");
  if (status !== "SUCCESS") {
    return fail(
      error && trimSpace(error) !== ""
        ? `provider reported failure: ${error}`
        : "missing successful result",
    );
  }
  return { status, response, error, structuredOutput };
}

function agyCompactionReason(value: JsonValue): string | null {
  if (value.kind !== "object") return null;
  const eventField = memberOf(value, "event");
  if (eventField?.kind === "string" && typeof eventField.value === "string") {
    if (/compact/i.test(eventField.value))
      return `context compacted (${eventField.value})`;
    if (eventField.value === "step_update") {
      const update = memberOf(value, "step_update");
      if (update?.kind === "object") {
        const stepType = memberOf(update, "step_type");
        if (
          stepType?.kind === "string" &&
          typeof stepType.value === "string" &&
          /compact/i.test(stepType.value)
        ) {
          return `context compacted (${stepType.value})`;
        }
        const compacted = memberOf(update, "compacted");
        if (compacted?.kind === "boolean" && compacted.value === true) {
          return "context compacted during turn";
        }
      }
    }
  }
  return null;
}

/**
 * Inspects an Antigravity (`agy`) `stream-json` stdout capture for context
 * compaction events. Returns a diagnostic reason when compaction occurred, or
 * `null` when no compaction was observed.
 */
export function detectAgyCompaction(
  raw: Uint8Array,
  parsed?: ParsedJsonStream,
): string | null {
  if (parsed !== undefined) {
    for (const value of parsed.values) {
      const reason = agyCompactionReason(value);
      if (reason !== null) return reason;
    }
    return null;
  }
  try {
    const stream = decodeStream(raw);
    for (let next = stream.next(); !next.done; next = stream.next()) {
      const reason = agyCompactionReason(next.value);
      if (reason !== null) return reason;
    }
  } catch {
    // Malformed streams are handled by extractProviderOutput / transport parsing.
  }
  return null;
}

/** Extract the constrained object without changing its original JSON bytes. */
export function extractClaudeStructuredOutput(
  raw: Uint8Array,
  parsed?: ParsedJsonStream,
): Buffer {
  const value = firstClaude(raw, parsed).structuredOutput;
  if (!value || value.kind !== "object")
    return fail(`missing structured_output (${value?.kind ?? "absent"})`);
  return Buffer.from(encodeByteString(value.raw));
}

/** Extract Antigravity's constrained `structured_output` object without altering its raw JSON bytes. */
export function extractAgyStructuredOutput(
  raw: Uint8Array,
  parsed?: ParsedJsonStream,
): Buffer {
  const value = decodeAgyEnvelope(raw, parsed).structuredOutput;
  if (!value || value.kind !== "object")
    return fail(`missing structured_output (${value?.kind ?? "absent"})`);
  return Buffer.from(encodeByteString(value.raw));
}

/** Extract a completed provider answer and recovered-error warnings. */
export function extractProviderOutput(
  lane: string,
  raw: Uint8Array,
  parsed?: ParsedJsonStream,
): { final: Buffer; warnings: string[] } {
  if (lane === "claude")
    return { final: finalText(firstClaude(raw, parsed).result), warnings: [] };
  if (lane === "agy")
    return {
      final: finalText(decodeAgyEnvelope(raw, parsed).response),
      warnings: [],
    };
  if (lane !== "codex" && lane !== "copilot")
    return fail("unsupported provider");
  let final: string | null = null,
    completed = false,
    recovering = false;
  const warnings: string[] = [];
  const consume = (value: JsonValue) => {
    const event = decode(value, "event", decodeEventValue);
    if (!event.type || completed) return fail("invalid event sequence");
    if (lane === "codex") {
      if (
        event.type === "item.completed" &&
        event.item.type === "agent_message"
      ) {
        final = event.item.text;
        recovering = false;
      } else if (event.type === "turn.completed") completed = true;
      else if (event.type === "turn.failed")
        return fail("provider reported failure");
      else if (event.type === "error") {
        const warning = `recovered provider error: ${event.message}`;
        warnings.push(warning.endsWith(": ") ? warning.slice(0, -2) : warning);
        recovering = true;
      }
    } else {
      if (
        event.type === "assistant.message" &&
        !event.agentId &&
        !event.data.agentId &&
        !event.data.parentToolCallId
      )
        final = event.data.content;
      else if (event.type === "result") {
        if (event.exitCode !== 0n) return fail("missing successful result");
        completed = true;
      }
    }
  };
  if (parsed !== undefined) {
    for (const value of parsed.values) consume(value);
    if (parsed.error !== undefined) return fail(streamError(raw, parsed.error));
  } else {
    const stream = decodeStream(raw);
    for (;;) {
      let next: IteratorResult<JsonValue>;
      try {
        next = stream.next();
      } catch (e) {
        return fail(streamError(raw, e));
      }
      if (next.done) break;
      consume(next.value);
    }
  }
  if (recovering)
    return fail("provider reported failure: error event with no later answer");
  if (!completed) return fail("missing completion event");
  return { final: finalText(final), warnings };
}
