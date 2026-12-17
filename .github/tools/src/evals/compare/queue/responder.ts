/**
 * Scripted provider answers for the queue comparisons and tests.
 *
 * The shim loads this module in its own process and calls the default export
 * once per provider call. The login probe asks one fixed question; every other
 * prompt is a cycle prompt and is answered by the shared cycle responders. The
 * answer is a function of the prompt, `AGENTICS_EVAL_SHIM_MODE`, and one marker
 * file, so an engine defect cannot shape what both engines are compared on.
 *
 * The only state is the marker of the first happy subject call. It lives in the
 * service's own `AGENTICS_EVAL_RESPONDER_DIR`, which every side gets fresh; a
 * variable shared by both sides would be consumed by the first side to run.
 */
import { closeSync, openSync } from "node:fs";
import { join } from "node:path";
import {
  badCard,
  fixtureStage,
  ok,
  type Invocation,
  type ResponderResult,
} from "../provider/responders.ts";

const probeQuestion = "Reply with the single word ok.";
// Long enough to outlast any comparison timeout; the shim itself ends on its
// release leaf, so the wait is also its lifetime cap.
const hangMs = 600000;
// Fixed, because the probe tail quotes the retained stderr.
const failure = "provider failed\n";
const markerName = "queue-first-transport";
const modes = new Set([
  "ok",
  "probe-ok-dot",
  "probe-no",
  "probe-exit3",
  "probe-hang",
  "bad-card",
  "fail-first-transport",
]);

function fail(message: string): never {
  throw new Error(`responder: ${message}`);
}

/**
 * The mode of one lane. The setting is what the scenario service emits: one
 * bare default, then `<lane>=<mode>` entries, and a lane entry wins. Unset or
 * empty means `ok`.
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
    if (!modes.has(mode))
      fail(`AGENTICS_EVAL_SHIM_MODE: unknown mode ${JSON.stringify(mode)}`);
    chosen.set(key, mode);
  }
  return (
    chosen.get(lane) ??
    chosen.get("") ??
    fail(`AGENTICS_EVAL_SHIM_MODE: no mode for lane ${lane}`)
  );
}

// True for the first happy subject call and false afterwards: the
// exclusive create is the whole state.
function firstCall(env: Record<string, string>): boolean {
  const directory = env.AGENTICS_EVAL_RESPONDER_DIR;
  if (!directory) fail("AGENTICS_EVAL_RESPONDER_DIR is not set");
  try {
    closeSync(openSync(join(directory, markerName), "wx"));
    return true;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "EEXIST") return false;
    return fail((cause as Error).message);
  }
}

// A subject is not told its scenario, so that comes from where the lane keeps
// its reader files.
function isHappy(invocation: Invocation): boolean {
  if (/^Scenario heading: happy\r?$/m.test(invocation.stdin)) return true;
  const wiring = invocation.argv.join("\n").replaceAll("\\", "/");
  return /\/happy\/+[^/]*\.(?:mcp\.json|reader\.jsonl)/.test(wiring);
}

function probeAnswer(mode: string): ResponderResult {
  switch (mode) {
    case "probe-ok-dot":
      return { text: "OK." };
    case "probe-no":
      return { text: "no" };
    case "probe-exit3":
      return { exit: 3, stderr: failure };
    case "probe-hang":
      return { delayMs: hangMs };
    default:
      return { text: "ok" };
  }
}

/** Answer one provider call in the mode `AGENTICS_EVAL_SHIM_MODE` names for its lane. */
export default function respond(invocation: Invocation): ResponderResult {
  const mode = modeFor(invocation.env.AGENTICS_EVAL_SHIM_MODE, invocation.lane);
  if (invocation.stdin === probeQuestion) return probeAnswer(mode);
  if (mode === "bad-card") return badCard(invocation);
  if (
    mode === "fail-first-transport" &&
    fixtureStage(invocation) !== "grader" &&
    isHappy(invocation) &&
    firstCall(invocation.env)
  )
    return { stdout: "not a provider envelope\n" };
  return ok(invocation);
}
