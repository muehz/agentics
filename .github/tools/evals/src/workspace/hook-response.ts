import { isUtf8 } from "node:buffer";
import {
  isJSONNumber,
  parseStrict,
  type JSONValue,
} from "../encoding/json-read.ts";

export const blockingHookReply =
  '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Blocked by workspace hook."}}';

function isObject(
  value: JSONValue | undefined,
): value is Record<string, JSONValue> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !isJSONNumber(value)
  );
}

export type HookResponse = Readonly<
  | { outcome: "no_objection"; reply: "{}" }
  | { outcome: "deny" | "error"; reply: typeof blockingHookReply }
>;

/** The bridge checks capture limits and process settlement before decoding. */
export function decodeHookResponse(result: {
  exitCode: number | null;
  stdout: Uint8Array;
  stderr: Uint8Array;
}): HookResponse {
  const fault: HookResponse = { outcome: "error", reply: blockingHookReply };
  if (result.exitCode !== 0 || result.stderr.length !== 0) return fault;
  // parseStrict replaces malformed bytes inside strings, including discarded reasons.
  if (!isUtf8(result.stdout)) return fault;
  let response: JSONValue;
  try {
    response = parseStrict(result.stdout);
  } catch {
    // Parser diagnostics can contain untrusted field names.
    return fault;
  }
  if (!isObject(response)) return fault;
  const keys = Object.keys(response);
  if (!keys.length) return { outcome: "no_objection", reply: "{}" };
  if (keys.length !== 1 || keys[0] !== "hookSpecificOutput") return fault;

  const output = response.hookSpecificOutput;
  if (
    !isObject(output) ||
    output.hookEventName !== "PreToolUse" ||
    output.permissionDecision !== "deny"
  )
    return fault;
  const hasReason = Object.hasOwn(output, "permissionDecisionReason");
  if (hasReason && typeof output.permissionDecisionReason !== "string")
    return fault;
  if (Object.keys(output).length !== (hasReason ? 3 : 2)) return fault;
  return { outcome: "deny", reply: blockingHookReply };
}
