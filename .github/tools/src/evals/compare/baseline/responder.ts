/**
 * Scripted provider answers for the baseline comparisons.
 *
 * The shim loads this module in its own process and calls the default export
 * once per provider call. The answer is the `ok` card of the shared responder
 * (every criterion 5); under `lower:<skill>/<scenario>/<criterion>` the one
 * card with that identity scores the criterion 3, an integer, so the card
 * stays valid for the cycle that reads it. The mode comes from
 * `AGENTICS_EVAL_SHIM_MODE` in the setting the scenario service emits: one bare
 * default, then `<lane>=<mode>` entries, and a lane entry wins.
 */
import {
  ok,
  type Invocation,
  type ResponderResult,
} from "../provider/responders.ts";

const lowered = 3;
const lowerMode = /^lower:([^/]+)\/([^/]+)\/(.+)$/;

function fail(message: string): never {
  throw new Error(`responder: ${message}`);
}

function validMode(mode: string): boolean {
  return mode === "ok" || lowerMode.test(mode);
}

/** The mode of one lane; unset or empty means `ok`. */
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

/** Answer one provider call in the mode `AGENTICS_EVAL_SHIM_MODE` names for its lane. */
export default function respond(invocation: Invocation): ResponderResult {
  const mode = modeFor(invocation.env.AGENTICS_EVAL_SHIM_MODE, invocation.lane);
  const answer = ok(invocation);
  const match = lowerMode.exec(mode);
  if (match === null) return answer;
  const [, skill, scenario, criterion] = match as unknown as [
    string,
    string,
    string,
    string,
  ];
  const card = JSON.parse(answer.text!) as {
    asset: string;
    scenario: string;
    scores: Record<string, number>;
  };
  if (card.asset !== `skills/${skill}/SKILL.md` || card.scenario !== scenario)
    return answer;
  if (!Object.hasOwn(card.scores, criterion))
    fail(`criterion ${criterion} is not scored`);
  card.scores[criterion] = lowered;
  return { text: JSON.stringify(card) };
}
