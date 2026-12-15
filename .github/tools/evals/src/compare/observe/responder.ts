/**
 * Scripted subject and grader answers for the observe comparison.
 *
 * The shim loads this module in its own process and calls the default export
 * once per provider call. It imports nothing from the engine under
 * comparison: the subject's turn number comes from the conversation on
 * stdin, and the grader's card from the staged case, the staged conversation
 * and the output contract in the prompt, so an engine defect cannot shape the
 * answer both engines are compared on.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Invocation, ResponderResult } from "../provider/responders.ts";

type Role = "subject" | "grader";
type Call = {
  invocation: Invocation;
  role: Role;
  /** The subject's 1-based turn; 0 for the grader. */
  turn: number;
};

const subjectHeaders = [
  "AGENTICS_OBSERVE_SUBJECT_V1",
  "AGENTICS_OBSERVE_SUBJECT_V2",
];
const graderHeader = "AGENTICS_OBSERVE_GRADER_V1";
const criteria = [
  "routing_accuracy",
  "workflow_completeness",
  "reference_utilization",
  "output_quality",
  "boundary_discipline",
  "pressure_resilience",
];
// Long enough to outlast any observe timeout; the shim itself ends on its
// release leaf, so the wait is also its lifetime cap.
const hangMs = 600000;
// Declared output path to the staged source it copies. The subject prompt
// names the outputs it may write but not their sources.
const artifactSources: Record<string, string> = {
  "outputs/baseline.txt": "fixtures/original.txt",
};
const absentQuote = "an answer nobody gave";

function fail(message: string): never {
  throw new Error(`responder: ${message}`);
}

/** The fixed answer of subject turn `turn`. */
export function subjectAnswer(turn: number): string {
  return `The observed answer for turn ${turn}.`;
}

function responderDir(invocation: Invocation): string {
  return (
    invocation.env.AGENTICS_EVAL_RESPONDER_DIR ||
    fail("AGENTICS_EVAL_RESPONDER_DIR is not set")
  );
}

/** The conversation is the prompt's last line; its turn is the user message count. */
function subjectTurn(prompt: string): number {
  let messages: unknown;
  try {
    messages = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1));
  } catch {
    fail("the subject prompt ends without a conversation");
  }
  if (!Array.isArray(messages))
    fail("the subject prompt ends without a conversation");
  const turn = messages.filter(
    (message) => (message as { role?: unknown })?.role === "user",
  ).length;
  if (turn === 0) fail("the subject conversation has no user message");
  return turn;
}

function classify(invocation: Invocation): Call {
  const newline = invocation.stdin.indexOf("\n");
  const header =
    newline < 0 ? invocation.stdin : invocation.stdin.slice(0, newline);
  let role: Role;
  if (subjectHeaders.includes(header)) role = "subject";
  else if (header === graderHeader) role = "grader";
  else fail(`unknown prompt header ${JSON.stringify(header)}`);
  const turn = role === "subject" ? subjectTurn(invocation.stdin) : 0;
  appendFileSync(
    join(responderDir(invocation), "responder.log"),
    JSON.stringify({
      lane: invocation.lane,
      callIndex: invocation.callIndex,
      header,
    }) + "\n",
  );
  return { invocation, role, turn };
}

function readStaged(invocation: Invocation, name: string): unknown {
  if (!invocation.cwdFiles.includes(name)) fail(`${name} is not staged`);
  try {
    return JSON.parse(
      readFileSync(join(invocation.cwd, ...name.split("/")), "utf8"),
    );
  } catch {
    fail(`${name} is not readable JSON`);
  }
}

/** The single value the output contract allows for `configuration`. */
function contractConfiguration(prompt: string): string {
  const start = "Output contract (JSON Schema):\n",
    end = "\nCase (grading data):\n";
  const from = prompt.indexOf(start);
  const to = from < 0 ? -1 : prompt.indexOf(end, from + start.length);
  if (to < 0) fail("the grader prompt has no output contract");
  let allowed: unknown;
  try {
    allowed = JSON.parse(prompt.slice(from + start.length, to))?.properties
      ?.configuration?.enum;
  } catch {
    fail("the grader output contract is not JSON");
  }
  if (
    !Array.isArray(allowed) ||
    allowed.length !== 1 ||
    typeof allowed[0] !== "string"
  )
    fail("the grader output contract does not pin one configuration");
  return allowed[0];
}

type Staged = {
  asset: string;
  scenario: string;
  assertions: { id: string; text: string }[];
};
type Message = {
  turn: number;
  assistant: string;
  artifacts?: { assertion_id: string; present: boolean; matches: boolean }[];
};

/** A card that passes observation validation, citing `quote` from turn 1. */
function card(invocation: Invocation, quote?: string): string {
  const c = readStaged(invocation, "_eval/case.json") as Staged;
  const conversation = readStaged(
    invocation,
    "_eval/conversation.json",
  ) as Message[];
  const first = conversation[0];
  if (typeof first?.assistant !== "string")
    fail("the staged conversation has no first turn");
  // The first words of turn 1, copied as they stand, so the quote is an exact
  // substring of that turn's assistant text.
  const cited =
    quote ?? /\S+(?:\s+\S+){0,2}/.exec(first.assistant)?.[0] ?? first.assistant;
  // An assertion bound to a capture can pass only when the capture is exact.
  const exact = (id: string) =>
    conversation.every((message) =>
      (message.artifacts ?? []).every(
        (artifact) =>
          artifact.assertion_id !== id ||
          (artifact.present === true && artifact.matches === true),
      ),
    );
  return JSON.stringify({
    provider: invocation.lane,
    model: "observe-fixture",
    asset: c.asset,
    scenario: c.scenario,
    configuration: contractConfiguration(invocation.stdin),
    scores: Object.fromEntries(criteria.map((name) => [name, 4])),
    evidence: "delivered messages",
    highest_risk: "limited fixture",
    top_fix: "none needed",
    recommendation: "stop",
    assertions: (c.assertions ?? []).map(({ id, text }) => ({
      id,
      text,
      passed: exact(id),
      evidence: {
        turn: 1,
        quote: cited,
        reason: "observed response",
        actions: [],
      },
    })),
    claims: [],
    bank_feedback: {
      could_pass_wrong_output: [],
      uncovered_outcomes: [],
      unverifiable_assertions: [],
    },
  });
}

function ok(call: Call): ResponderResult {
  return {
    text:
      call.role === "subject"
        ? subjectAnswer(call.turn)
        : card(call.invocation),
  };
}

// The counter is kept per lane because a scenario may run several lanes
// against one responder directory.
function graderCall(invocation: Invocation): number {
  const path = join(
    responderDir(invocation),
    `grader-calls.${invocation.lane}.count`,
  );
  let count = 0;
  try {
    count = Number(readFileSync(path, "utf8"));
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
  }
  writeFileSync(path, String(count + 1));
  return count;
}

/** The output paths the subject prompt permits on this turn. */
function declaredOutputs(prompt: string): string[] {
  const match =
    /You may write only these declared output files: (\[.*?\])\. /.exec(prompt);
  if (!match) return [];
  const paths: unknown = JSON.parse(match[1]!);
  if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string"))
    fail("the declared outputs are not a list of paths");
  return paths;
}

// The shim writes each file as UTF-8 text, so only a UTF-8 source can be
// reproduced byte for byte; anything else is refused instead of altered.
function artifact(call: Call): ResponderResult {
  if (call.role !== "subject") return ok(call);
  const { invocation } = call;
  const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const files: Record<string, string> = {};
  for (const output of declaredOutputs(invocation.stdin)) {
    const source = artifactSources[output];
    if (source === undefined) fail(`no source for declared output ${output}`);
    if (!invocation.cwdFiles.includes(source))
      fail(`artifact source ${source} is not staged`);
    try {
      files[output] = strict.decode(
        readFileSync(join(invocation.cwd, ...source.split("/"))),
      );
    } catch {
      fail(`artifact source ${source} is not UTF-8 text`);
    }
  }
  return { ...ok(call), files };
}

const modes: Record<string, (call: Call) => ResponderResult> = {
  ok,
  "bad-quote-once": (call) =>
    call.role === "grader" && graderCall(call.invocation) === 0
      ? { text: card(call.invocation, absentQuote) }
      : ok(call),
  "bad-quote-always": (call) =>
    call.role === "grader"
      ? { text: card(call.invocation, absentQuote) }
      : ok(call),
  "subject-exit": (call) =>
    call.role === "subject" && call.turn === 1
      ? { exit: 1, stderr: "provider failed\n" }
      : ok(call),
  hang: () => ({ delayMs: hangMs }),
  // The shim starts the descendant before it waits, so a timed-out turn
  // always leaves a live descendant to kill.
  "hang-descendant": (call) =>
    call.role === "subject" && call.turn === 1
      ? { delayMs: hangMs, descendant: true }
      : ok(call),
  descendant: (call) =>
    call.role === "grader" ? { ...ok(call), descendant: true } : ok(call),
  // Neither an absent quote nor an inventory error, so no regrade follows.
  "bad-card": (call) =>
    call.role === "grader" ? { text: "not a scorecard" } : ok(call),
  artifact,
};

/** `ok`, or lane-qualified entries such as `ok,codex=hang`; a bare entry is the default. */
function modeFor(setting: string | undefined, lane: string): string {
  if (!setting) fail("AGENTICS_EVAL_SHIM_MODE: mode is not set");
  const chosen = new Map<string, string>();
  for (const entry of setting.split(",")) {
    const at = entry.indexOf("=");
    const key = at < 0 ? "" : entry.slice(0, at),
      mode = at < 0 ? entry : entry.slice(at + 1);
    if (chosen.has(key))
      fail(
        `AGENTICS_EVAL_SHIM_MODE: mode is given twice for ${key || "every lane"}`,
      );
    if (!Object.hasOwn(modes, mode))
      fail(`AGENTICS_EVAL_SHIM_MODE: unknown mode ${JSON.stringify(mode)}`);
    chosen.set(key, mode);
  }
  return (
    chosen.get(lane) ??
    chosen.get("") ??
    fail(`AGENTICS_EVAL_SHIM_MODE: no mode for lane ${lane}`)
  );
}

/** Answer one subject or grader call in the mode `AGENTICS_EVAL_SHIM_MODE` names for its lane. */
export default function respond(invocation: Invocation): ResponderResult {
  const mode = modeFor(invocation.env.AGENTICS_EVAL_SHIM_MODE, invocation.lane);
  return modes[mode]!(classify(invocation));
}
