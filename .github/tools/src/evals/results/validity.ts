/** Resolve grader suggestions against independently bound, case-local evidence. */
import { scanBank } from "../bank/structure.ts";
import { continuesAssertion, isFixturePath } from "../bank/unsupplied-reads.ts";
import { isJSONNumber, parseStrict } from "../encoding/json-read.ts";
import type { Scorecard } from "./scorecard.ts";

/** Exact delivered messages and when each verified fixture first became available. */
export interface AssertionProof {
  key: string;
  /** Original bank item, including any severity tag, before grade normalization. */
  source: string;
  messages: readonly string[];
  /** Null is a confirmed omission. An unknown path has no proof either way. */
  fixtures: ReadonlyMap<string, number | null>;
  chunk?: string;
}

/** An ambiguous case prevents checking a claim. Missing proof also leaves the grade open. */
export type AssertionEvidence =
  AssertionProof | { gap: string } | { ambiguous: true };

/** Independent dispositions beside the original, unmodified scorecard. */
export interface CardValidity {
  /** Missing proof without an assertion ID. Other cases can still have grades. */
  gap?: string;
  assertions: {
    id: string;
    disposition: "pass" | "fail" | "invalid" | "gap";
    reason?: string;
  }[];
  feedback: {
    claim: string;
    status: "verified" | "rejected" | "uncheckable";
    reason: string;
  }[];
}

type Finding = Omit<CardValidity["feedback"][number], "claim">;
type Claim = {
  id: string;
  turn: number;
  chunk?: string;
  kind: "disclosure" | "prerequisite";
  value: string;
};

const uncheckable = (reason: string): Finding => ({
  status: "uncheckable",
  reason,
});
const nonblank = (s: unknown): s is string =>
  typeof s === "string" && !!s.trim();

function parseClaim(raw: string): Claim | string {
  // Chunk aggregation prefixes each string. A prefix is valid only when it
  // agrees with the runner's own chunk for this assertion.
  const label = /^\[(chunk-\d+) s\d+(?:-s\d+)?\] /.exec(raw);
  const text = raw.slice(label?.[0].length ?? 0);
  let obj;
  try {
    obj = parseStrict(text, { foldCase: true, rejectUnpairedSurrogates: true });
  } catch {
    return "Malformed or legacy feedback JSON";
  }
  if (
    !obj ||
    typeof obj !== "object" ||
    Array.isArray(obj) ||
    isJSONNumber(obj)
  )
    return "Malformed feedback object";
  const { id, kind, reason } = obj;
  if (
    !nonblank(id) ||
    !nonblank(reason) ||
    (kind !== "disclosure" && kind !== "prerequisite")
  )
    return "Malformed assertion ID, reason or kind";
  const turn =
    isJSONNumber(obj.turn) && /^[1-9]\d*$/.test(obj.turn.text)
      ? Number(obj.turn.text)
      : NaN;
  if (!Number.isSafeInteger(turn)) return "Invalid case turn";
  const field = kind === "disclosure" ? "quote" : "prerequisite";
  const value = obj[field];
  if (!nonblank(value)) return "Missing or malformed " + field;
  if (
    Object.keys(obj).some(
      (k) => !["id", "turn", "kind", "reason", field].includes(k),
    )
  )
    return "Unexpected feedback field";
  return { id, turn, kind, value, chunk: label?.[1] };
}

// This is a small grammar for the bank's unconditional action lists. Treat
// code spans as single operands. Free prose after a verb or its object could
// qualify the entire sequence, including the read, even after a line wrap.
function followsRequiredRead(tail: string): boolean {
  if (!tail || tail === ".") return true;
  const [prefix, ...actions] = tail
    .replace(/`[^`]+`/g, "``")
    .replace(/\.$/, "")
    .replace(/\s+/g, " ")
    .split(/, (?:(?:and|then|before) )?| (?:and|then|before) /i);
  return (
    prefix === "" && actions.length > 0 && actions.every(unconditionalAction)
  );
}

function unconditionalAction(action: string): boolean {
  if (/^(?:it (?:answers|responds)|answering|responding)$/i.test(action))
    return true;
  const space = action.indexOf(" ");
  if (space < 1) return false;
  const verb = action.slice(0, space);
  const object = action.slice(space + 1);

  // Only a choice of reported values belongs inside the action. An
  // alternative action could be a permitted substitute for the read.
  const reporting = /^(?:reports?|returns?|outputs?)$/i.test(verb);
  if (
    reporting &&
    object
      .replace(/^either /i, "")
      .split(/ or /i)
      .every((value) =>
        /^(?:success|failure|pass|fail|yes|no|true|false|``)$/i.test(value),
      )
  )
    return true;

  const transitive =
    /^(?:summari[sz](?:es?|ing)|cop(?:y|ies|ying)|naming|prefix(?:es)?|extracts?|quotes?|lists?|selects?|pass(?:es)?|creates?|saves?)$/i;
  if (!reporting && !transitive.test(verb)) return false;
  const operand =
    /^(?:it|``(?: there)?|(?:the|its|each|every|an?) (?:`` )?(?:same |work )?[\w-]+)$/i;
  const neither = /^neither `` nor (?:[\w-]+ ){0,2}[\w-]+$/i;
  return (
    neither.test(object) ||
    object.split(/ (?:with|in|as) /i).every((part) => operand.test(part))
  );
}

// A file name mentioned in a request or a suggested requirement from a
// grader is insufficient. Only an explicit read obligation sets a deadline.
function requiredRead(proof: AssertionProof) {
  const match = /^(?:on turn ([1-9]\d*),? )?reads? `([^`]+)`(.*)$/i.exec(
    proof.key,
  );
  if (!match || !isFixturePath(match[2]!) || !followsRequiredRead(match[3]!))
    return;
  const turn = match[1]
    ? Number(match[1])
    : proof.messages.length === 1
      ? 1
      : undefined;
  if (turn !== undefined) return { turn, path: match[2]! };
}

// A line break ends the item only when the next line cannot extend it.
// Inspect the delivered text even if the grader stopped quoting earlier.
function endsItem(message: string, end: number): boolean {
  const [rest, next] = message.slice(end).split("\n", 2);
  if (!/^[ \t]*\r?$/.test(rest!)) return false;
  if (!next) return true;
  return !continuesAssertion(
    scanBank(next, { carriageReturns: "all-trailing" })[0]!,
  );
}

function revealsKey(
  message: string,
  quote: string,
  { key, source }: AssertionProof,
) {
  const offset = quote.indexOf(source);
  if (offset >= 0) {
    const start = message.indexOf(quote) + offset;
    return (
      (start === 0 || message[start - 1] === "\n") &&
      endsItem(message, start + source.length)
    );
  }
  const answer =
    /^(?:expected answer|answer key|expected output):\s*(.+)$/i.exec(key)?.[1];
  if (!answer) return false;
  // A lone token such as "no" can occur even in the standard opening.
  // Require its answer label and check the boundary in the full turn.
  const passage = /\s/.test(answer) ? answer : key;
  const at = quote.indexOf(passage);
  if (at < 0) return false;
  const start = message.indexOf(quote) + at + passage.length - answer.length;
  return (
    !/[\p{L}\p{N}_]$/u.test(message.slice(0, start)) &&
    endsItem(message, start + answer.length)
  );
}

function evaluate(claim: Claim, proof: AssertionProof): Finding {
  const message = proof.messages[claim.turn - 1];
  if (message === undefined) return uncheckable("No such turn in this case");
  if (claim.kind === "disclosure") {
    if (!message.includes(claim.value))
      return {
        status: "rejected",
        reason: "Quote does not match the delivered turn",
      };
    return revealsKey(message, claim.value, proof)
      ? {
          status: "verified",
          reason: "Delivered quote discloses the bank answer key",
        }
      : {
          status: "rejected",
          reason: "Quote does not reveal this assertion's answer key",
        };
  }
  const read = requiredRead(proof);
  if (!read || read.path !== claim.value || read.turn !== claim.turn)
    return uncheckable(
      "No declared prerequisite with this identifier and required turn",
    );
  const arrival = proof.fixtures.get(read.path);
  if (arrival === undefined) return uncheckable("Missing fixture proof");
  if (arrival === null)
    return {
      status: "verified",
      reason: "Required fixture was never supplied",
    };
  return arrival > read.turn
    ? {
        status: "verified",
        reason: "Required fixture arrived after the required turn",
      }
    : { status: "rejected", reason: "Required fixture was already available" };
}

/** Resolve all claims together so contradictory feedback cannot win by order. */
export function assessValidity(
  card: Scorecard,
  evidence: ReadonlyMap<string, AssertionEvidence> | string,
): CardValidity {
  const raw = card.bankFeedback?.unverifiableAssertions ?? [];
  const graded = new Map<string, AssertionEvidence>();
  const gaps = new Map<string, string>();
  const invalid = new Map<string, string>();
  for (const { id } of card.assertions) {
    const proof =
      typeof evidence === "string"
        ? { gap: evidence }
        : (evidence.get(id) ?? {
            gap: "Assertion missing from delivery binding",
          });
    graded.set(id, proof);
    if ("gap" in proof) gaps.set(id, proof.gap);
    else if ("messages" in proof) {
      const read = requiredRead(proof);
      if (
        read &&
        (read.turn > proof.messages.length || !proof.fixtures.has(read.path))
      )
        gaps.set(id, "Missing required turn or fixture proof");
    }
  }

  // Keep feedback from other chunks visible, but exclude it before it can
  // contradict a claim from the chunk that actually graded this assertion.
  const claims = raw.map((text) => {
    const claim = parseClaim(text);
    if (typeof claim === "string") return claim;
    const proof = graded.get(claim.id);
    if (!proof) return "Unknown assertion ID";
    if ("gap" in proof) return proof.gap;
    if ("ambiguous" in proof) return "Ambiguous case mapping";
    if (claim.chunk !== proof.chunk)
      return "Different grading chunk for this assertion";
    return { claim, proof };
  });
  const first = new Map<string, Claim>();
  const conflicts = new Set<string>();
  for (const bound of claims) {
    if (typeof bound === "string") continue;
    const { claim } = bound;
    const prior = first.get(claim.id);
    if (
      prior &&
      (prior.turn !== claim.turn ||
        prior.kind !== claim.kind ||
        prior.value !== claim.value)
    )
      conflicts.add(claim.id);
    first.set(claim.id, claim);
  }

  const feedback = claims.map((bound, i) => {
    const resolve = (): Finding => {
      if (typeof bound === "string") return uncheckable(bound);
      const { claim, proof } = bound;
      if (conflicts.has(claim.id))
        return uncheckable("Conflicting claims for this assertion");
      const gap = gaps.get(claim.id);
      if (gap) return uncheckable(gap);
      const result = evaluate(claim, proof);
      if (result.status === "verified") invalid.set(claim.id, result.reason);
      return result;
    };
    return { claim: raw[i]!, ...resolve() };
  });

  return {
    ...(typeof evidence === "string" && !card.assertions.length
      ? { gap: evidence }
      : {}),
    assertions: card.assertions.map(({ id, passed }) => {
      if (gaps.has(id)) return { id, disposition: "gap", reason: gaps.get(id) };
      if (invalid.has(id))
        return { id, disposition: "invalid", reason: invalid.get(id) };
      return { id, disposition: passed ? "pass" : "fail" };
    }),
    feedback,
  };
}
