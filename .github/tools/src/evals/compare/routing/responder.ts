/**
 * Scripted routing answers for the trigger comparisons.
 *
 * The shim loads this module in its own process and calls the default export
 * once per provider call; the shim, not this module, wraps `text` in the
 * lane's vendor output. It imports nothing from the engine under comparison
 * and writes nothing: the answer is a function of the routing prompt on stdin
 * (the JSON the engines send: `roster`, `query`, `instructions`) and of
 * `AGENTICS_EVAL_SHIM_MODE`, so an engine defect cannot shape what both engines
 * are compared on.
 *
 * The query carries its own answer as one `ROUTE:<word>` marker: a skill name
 * or `NONE` is the selection, `BAD` an answer that is no selection, `FAIL` a
 * failing provider, `HANG` a call that outlasts any timeout, and
 * `DESCENDANT` a valid answer from a call that leaves a process running.
 */
import type { Invocation, ResponderResult } from "../provider/responders.ts";

// Long enough to outlast any comparison timeout; the shim itself ends on its
// release leaf, so the wait is also its lifetime cap.
const hangMs = 600000;
// Fixed, because the retained stderr file is compared byte for byte.
const failure = "provider failed\n";
const markerPattern = /ROUTE:([A-Za-z0-9_-]+)/g;

function fail(message: string): never {
  throw new Error(`responder: ${message}`);
}

type Prompt = { roster: { name?: unknown }[]; query: string };

function readPrompt(stdin: string): Prompt {
  let value: unknown;
  try {
    // Parsing decodes the prompt's escaped `<`, `>` and `&`.
    value = JSON.parse(stdin);
  } catch {
    return fail("the routing prompt is not JSON");
  }
  const prompt = value as { roster?: unknown; query?: unknown } | null;
  if (
    typeof prompt !== "object" ||
    prompt === null ||
    typeof prompt.query !== "string" ||
    !Array.isArray(prompt.roster)
  )
    return fail("the routing prompt is not JSON");
  return prompt as Prompt;
}

function markerOf(query: string): string {
  const found = [...query.matchAll(markerPattern)];
  if (found.length !== 1) fail("the query has no single ROUTE: marker");
  return found[0]![1]!;
}

function validMode(mode: string): boolean {
  return mode === "ok" || mode === "fail-all";
}

/**
 * The mode of one lane. The setting is what the scenario service emits: one
 * bare default, then `<lane>=<mode>` entries, and a lane entry wins. Unset or
 * empty means `ok`, for scenarios that set only the responder.
 */
function modeFor(setting: string | undefined, lane: string): string {
  if (!setting) return "ok";
  const chosen = new Map<string, string>();
  for (const entry of setting.split(",")) {
    const at = entry.indexOf("=");
    const key = at < 0 ? "" : entry.slice(0, at);
    const mode = at < 0 ? entry : entry.slice(at + 1);
    if (chosen.has(key))
      fail(
        `AGENTICS_EVAL_SHIM_MODE: mode is given twice for ${key || "every lane"}`,
      );
    if (!validMode(mode))
      fail(`AGENTICS_EVAL_SHIM_MODE: unknown mode ${JSON.stringify(mode)}`);
    chosen.set(key, mode);
  }
  return (
    chosen.get(lane) ??
    chosen.get("") ??
    fail(`AGENTICS_EVAL_SHIM_MODE: no mode for lane ${lane}`)
  );
}

/** Answer one routing call as the mode `AGENTICS_EVAL_SHIM_MODE` names for its lane. */
export default function respond(invocation: Invocation): ResponderResult {
  const mode = modeFor(invocation.env.AGENTICS_EVAL_SHIM_MODE, invocation.lane);
  if (mode === "fail-all") return { exit: 1, stderr: failure };
  const prompt = readPrompt(invocation.stdin);
  const marker = markerOf(prompt.query);
  const answer = (selection: string) =>
    invocation.lane === "claude" && invocation.argv.includes("--json-schema")
      ? JSON.stringify({ selection })
      : selection;
  switch (marker) {
    case "HANG":
      return { delayMs: hangMs };
    case "DESCENDANT":
      return { text: answer("NONE"), descendant: true };
    case "BAD":
      return { text: answer("two words") };
    case "FAIL":
      return { exit: 1, stderr: failure };
    default:
      return { text: answer(marker) };
  }
}
