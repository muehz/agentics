import { trimSpace } from "../encoding/text.ts";
import { classifyClaudeStream } from "../evidence/claude-stream.ts";
import type { UsageCounts } from "../results/usage.ts";
import { decodeStream, type JsonValue } from "./json-stream.ts";
import type { ParsedJsonStream } from "./response-core.ts";

const maxCount = (1n << 63n) - 1n;

// Missing (undefined) permits an optional fallback. Duplicates (null) do not.
type Member = JsonValue | null | undefined;
function member(value: Member, name: string | RegExp): Member {
  let found: JsonValue | undefined;
  for (const [key, entry] of value?.members ?? []) {
    if (typeof name === "string" ? key !== name : !name.test(key)) continue;
    if (found) return null;
    found = entry;
  }
  return found;
}

function count(value: Member): bigint | undefined {
  if (value?.kind !== "number" || !/^(?:-0|\d{1,19})$/.test(value.raw))
    return undefined;
  const n = BigInt(value.raw);
  return n <= maxCount ? n : undefined;
}

function inputCount(lane: string, usage: Member): bigint | undefined {
  let input = count(member(usage, "input_tokens"));
  if (lane !== "claude" || input === undefined) return input;
  for (const key of [
    "cache_creation_input_tokens",
    "cache_read_input_tokens",
  ]) {
    const field = member(usage, key);
    if (field === undefined) continue;
    const cache = count(field);
    if (cache === undefined || cache + input > maxCount) return undefined;
    input += cache;
  }
  return input;
}

function totalCount(
  supplied: Member,
  input: bigint | undefined,
  output: bigint | undefined,
): bigint | undefined {
  const sum =
    input !== undefined && output !== undefined ? input + output : undefined;
  if (supplied === undefined)
    return sum !== undefined && sum <= maxCount ? sum : undefined;
  const total = count(supplied);
  if (
    total === undefined ||
    (input !== undefined && total < input) ||
    (output !== undefined && total < output) ||
    (sum !== undefined && total !== sum)
  )
    return undefined;
  return total;
}

function measurements(
  input: bigint | undefined,
  output: bigint | undefined,
  supplied: Member,
  turns: bigint | undefined,
): UsageCounts | undefined {
  const total = totalCount(supplied, input, output);
  const result: UsageCounts = {};
  if (input !== undefined) result.input_tokens = input;
  if (output !== undefined) result.output_tokens = output;
  if (total !== undefined) result.tokens = total;
  if (turns !== undefined) result.turns = turns;
  return Object.keys(result).length ? result : undefined;
}

function copilotSplit(
  usage: Member,
  metrics: Member,
  field: "inputTokens" | "outputTokens",
): bigint | undefined {
  if (usage !== undefined && usage?.kind !== "object") return undefined;
  const terminal = member(usage, field);
  if (terminal !== undefined) return count(terminal);
  if (!metrics?.members?.length) return undefined;
  const models = new Set<string>();
  let sum = 0n;
  for (const [model, metric] of metrics.members) {
    if (models.has(model)) return undefined;
    models.add(model);
    const n = count(member(member(metric, "usage"), field));
    if (n === undefined || sum + n > maxCount) return undefined;
    sum += n;
  }
  return sum;
}

// Match the answer reader's child exclusions. Ambiguous ancestry cannot
// establish a root observation or safely exclude an unfinished root turn.
function copilotRoot(event: JsonValue): boolean | undefined {
  const data = member(event, /^data$/i);
  const markers = [
    member(event, /^agentId$/i),
    member(data, /^agentId$/i),
    member(data, /^parentToolCallId$/i),
  ];
  if (markers.some((marker) => marker?.value)) return false;
  if (data === null || markers.includes(null)) return undefined;
  return true;
}

// Compare decoded endpoints without recursion or losing duplicate keys and
// integer precision. Only object order and insignificant spacing can vary.
function sameEndpoint(first: JsonValue, next: JsonValue): boolean {
  const pending: [JsonValue, JsonValue][] = [[first, next]];
  while (pending.length) {
    const [a, b] = pending.pop()!;
    if (a.kind !== b.kind) return false;
    if (a.members && b.members) {
      if (a.members.length !== b.members.length) return false;
      const remaining = new Map(b.members);
      if (remaining.size !== b.members.length) return false;
      for (const [key, value] of a.members) {
        const other = remaining.get(key);
        if (!other) return false;
        remaining.delete(key);
        pending.push([value, other]);
      }
    } else if (a.elements && b.elements) {
      if (a.elements.length !== b.elements.length) return false;
      for (let i = 0; i < a.elements.length; i++)
        pending.push([a.elements[i]!, b.elements[i]!]);
    } else if (a.kind === "number" ? a.raw !== b.raw : a.value !== b.value)
      return false;
  }
  return true;
}

function copilotUsage(
  raw: Uint8Array,
  parsed?: ParsedJsonStream,
): UsageCounts | undefined {
  const starts = new Map<string, JsonValue>();
  const ends = new Map<string, JsonValue>();
  let validTurns = true;
  // undefined until the first shutdown, null once fallback is disqualified.
  let metrics: Member;
  const events: Iterable<JsonValue> =
    parsed !== undefined ? parsed.values : decodeStream(raw);
  for (const event of events) {
    const data = member(event, "data");
    const root = copilotRoot(event);
    // The answer decoder accepts case aliases. Do not mistake a masked
    // result for the terminal one or silently skip a possible endpoint.
    const types = event.members?.filter(([key]) => /^type$/i.test(key)) ?? [];
    if (types.length !== 1 || types[0]?.[0] !== "type") {
      for (const [, { value }] of types) {
        if (
          value === "session.resume" ||
          (root !== false && value === "session.shutdown")
        )
          metrics = null;
        if (
          root !== false &&
          (value === "assistant.turn_start" || value === "assistant.turn_end")
        )
          validTurns = false;
      }
      continue;
    }
    const type = types[0][1].value;
    if (type === "result") {
      if (
        !root ||
        count(member(event, "exitCode")) !== 0n ||
        member(event, /^exitCode$/i) === null
      )
        return undefined;
      const usage = member(event, "usage");
      return measurements(
        copilotSplit(usage, metrics, "inputTokens"),
        copilotSplit(usage, metrics, "outputTokens"),
        member(usage, "totalTokens"),
        validTurns && ends.size && starts.size === ends.size
          ? BigInt(ends.size)
          : undefined,
      );
    }
    if (type === "session.resume") metrics = null;
    if (root === false) continue;
    if (type === "session.shutdown") {
      metrics =
        root &&
        metrics === undefined &&
        member(data, "shutdownType")?.value === "routine"
          ? (member(data, "modelMetrics") ?? null)
          : null;
    }
    if (type !== "assistant.turn_start" && type !== "assistant.turn_end")
      continue;
    const id = member(data, "turnId")?.value;
    const endpoints = type === "assistant.turn_start" ? starts : ends;
    if (
      !root ||
      typeof id !== "string" ||
      !trimSpace(id) ||
      (endpoints === ends && !starts.has(id)) ||
      (endpoints.has(id) && !sameEndpoint(endpoints.get(id)!, event))
    ) {
      validTurns = false;
    } else endpoints.set(id, event);
  }
  return undefined;
}

// The answer parser already validated the sequence. Require an unambiguous
// terminal identity before attributing any measurements to that answer.
function terminalResult(lane: string, last: JsonValue): Member {
  if (lane === "codex")
    return member(last, "type")?.value === "turn.completed" ? last : undefined;
  if (lane === "claude")
    return member(last, "type")?.value === "result" &&
      member(last, "subtype")?.value === "success" &&
      member(last, "is_error")?.value === false
      ? last
      : undefined;
  if (lane === "agy") {
    const event = member(last, "event");
    if (event !== undefined && event?.value !== "result") return undefined;
    const result = event ? member(last, "result") : last;
    if (member(result, "status")?.value === "SUCCESS") return result;
  }
  return undefined;
}

function claudeCandidate(
  raw: Uint8Array,
  parsed?: ParsedJsonStream,
): JsonValue | undefined {
  let values: readonly JsonValue[];
  if (parsed !== undefined) {
    if (parsed.error !== undefined) return undefined;
    values = parsed.values;
  } else {
    try {
      values = [...decodeStream(raw)];
    } catch {
      return undefined;
    }
  }
  const frame = classifyClaudeStream(values);
  if (frame.kind === "single" && !frame.extra) return frame.value;
  if (frame.kind === "stream") return frame.result;
  return undefined;
}

/** Read optional metadata only after the response selector accepts these bytes. */
export function acceptedUsage(
  lane: string,
  raw: Uint8Array,
  parsed?: ParsedJsonStream,
): UsageCounts | undefined {
  if (lane === "copilot") return copilotUsage(raw, parsed);
  if (lane !== "codex" && lane !== "claude" && lane !== "agy") return undefined;
  let last: JsonValue | undefined;
  if (lane === "claude") {
    last = claudeCandidate(raw, parsed);
  } else if (parsed !== undefined) {
    last = parsed.values.at(-1);
  } else {
    for (const event of decodeStream(raw)) last = event;
  }
  const terminal = last && terminalResult(lane, last);
  if (!terminal) return undefined;
  return resultUsage(lane, terminal);
}

/** Match a single Claude exhaustion result without accepting it as a response. */
export function claudeStructuredFailure(
  raw: Uint8Array,
): { usage: UsageCounts | undefined } | undefined {
  const events = decodeStream(raw);
  const event = events.next().value;
  if (
    !event ||
    !events.next().done ||
    member(event, "type")?.value !== "result" ||
    member(event, "subtype")?.value !== "error_max_structured_output_retries" ||
    member(event, "terminal_reason")?.value !==
      "structured_output_retry_exhausted" ||
    member(event, "is_error")?.value !== true
  )
    return undefined;
  return { usage: resultUsage("claude", event) };
}

function resultUsage(
  lane: string,
  terminal: JsonValue,
): UsageCounts | undefined {
  const usage = member(terminal, "usage");
  return measurements(
    inputCount(lane, usage),
    count(member(usage, "output_tokens")),
    lane === "agy" ? member(usage, "total_tokens") : undefined,
    lane === "codex" ? 1n : count(member(terminal, "num_turns")),
  );
}
