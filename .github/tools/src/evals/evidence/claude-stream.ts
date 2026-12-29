import type { JsonValue } from "./json-stream.ts";

/** Framed outcome of classifying a decoded Claude JSON value sequence. */
export type ClaudeStreamFrame =
  | { readonly kind: "empty" }
  | {
      readonly kind: "single";
      readonly value: JsonValue;
      readonly extra: boolean;
    }
  | { readonly kind: "stream"; readonly result: JsonValue }
  | {
      readonly kind: "invalid";
      readonly reason:
        | "lifecycle-only"
        | "missing-system"
        | "missing-result"
        | "invalid-sequence";
    };

function exactStringMember(value: JsonValue, key: string): string | undefined {
  if (value.kind !== "object" || value.members === undefined) return undefined;
  let count = 0;
  let matched: JsonValue | undefined;
  for (const [memberKey, memberValue] of value.members) {
    if (memberKey !== key) continue;
    count++;
    if (count > 1) return undefined;
    matched = memberValue;
  }
  if (
    count !== 1 ||
    matched === undefined ||
    matched.kind !== "string" ||
    typeof matched.value !== "string"
  ) {
    return undefined;
  }
  return matched.value;
}

/**
 * Reports whether `value` is a Claude `command_lifecycle` wrapper event whose
 * single exact `"state"` matches the allowed values for `position`.
 */
export function isClaudeCommandLifecycle(
  value: JsonValue,
  position: "leading" | "trailing",
): boolean {
  if (exactStringMember(value, "type") !== "command_lifecycle") return false;
  const state = exactStringMember(value, "state");
  return position === "leading"
    ? state === "queued" || state === "started"
    : state === "completed";
}

/**
 * Reports whether `value` is a Claude `system` stream event with strictly one
 * exact `"type"` member equal to `"system"`.
 */
export function isClaudeSystemEvent(value: JsonValue): boolean {
  return exactStringMember(value, "type") === "system";
}

/**
 * Classifies a decoded Claude JSON value sequence as empty, a standalone
 * single document, a valid `stream-json` transcript, or an invalid stream.
 */
export function classifyClaudeStream(
  values: readonly JsonValue[],
): ClaudeStreamFrame {
  if (values.length === 0) return { kind: "empty" };
  const first = values[0]!;
  if (
    !isClaudeCommandLifecycle(first, "leading") &&
    !isClaudeSystemEvent(first)
  ) {
    return { kind: "single", value: first, extra: values.length > 1 };
  }

  let index = 0;
  while (
    index < values.length &&
    isClaudeCommandLifecycle(values[index]!, "leading")
  ) {
    index++;
  }
  if (index === values.length) {
    return { kind: "invalid", reason: "lifecycle-only" };
  }
  if (!isClaudeSystemEvent(values[index]!)) {
    return { kind: "invalid", reason: "missing-system" };
  }
  index++;

  let result: JsonValue | undefined;
  while (index < values.length) {
    const current = values[index++]!;
    if (exactStringMember(current, "type") === "result") {
      result = current;
      break;
    }
  }
  if (result === undefined) {
    return { kind: "invalid", reason: "missing-result" };
  }

  while (index < values.length) {
    if (!isClaudeCommandLifecycle(values[index]!, "trailing")) {
      return { kind: "invalid", reason: "invalid-sequence" };
    }
    index++;
  }
  return { kind: "stream", result };
}
