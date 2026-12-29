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
  /** True for non-Claude lanes verified by staging and digests without a confirmed delivery receipt. */
  unconfirmedDelivery?: true;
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

interface RequiredReads {
  turn: number;
  checks: Map<string, Finding>;
}

// Match preflight's filename convention (exact key, else one `/path` suffix)
// while keeping multiple suffix matches unproven.
function resolveFixtureArrival(
  fixtures: ReadonlyMap<string, number | null>,
  path: string,
):
  | { kind: "found"; arrival: number | null }
  | { kind: "missing" }
  | { kind: "ambiguous" } {
  if (fixtures.has(path))
    return { kind: "found", arrival: fixtures.get(path)! };
  const suffix = `/${path}`;
  let matched: number | null | undefined;
  let count = 0;
  for (const [key, arrival] of fixtures) {
    if (!key.endsWith(suffix)) continue;
    count++;
    if (count > 1) return { kind: "ambiguous" };
    matched = arrival;
  }
  return count === 1
    ? { kind: "found", arrival: matched! }
    : { kind: "missing" };
}

function checkFixture(
  proof: AssertionProof,
  turn: number,
  path: string,
): Finding {
  if (turn > proof.messages.length)
    return uncheckable("Missing required turn or fixture proof");
  const resolved = resolveFixtureArrival(proof.fixtures, path);
  if (resolved.kind === "ambiguous")
    return uncheckable("Ambiguous required fixture proof");
  if (resolved.kind === "missing")
    return uncheckable("Missing required turn or fixture proof");
  if (resolved.arrival === null)
    return {
      status: "verified",
      reason: "Required fixture was never supplied",
    };
  return resolved.arrival > turn
    ? {
        status: "verified",
        reason: "Required fixture arrived after the required turn",
      }
    : { status: "rejected", reason: "Required fixture was already available" };
}

// Only a complete, unconditional read in the bank sets a deadline. Consume
// the conjunctive file list before checking the remaining actions, so an
// alternative or qualification anywhere in the list applies to the whole read.
function requiredReads(proof: AssertionProof): RequiredReads | undefined {
  const match =
    /^(?:on turn ([1-9]\d*),? )?reads? (`[^`]+`(?:(?:, `[^`]+`)*,? and (?:reads? )?`[^`]+`)*)(.*)$/i.exec(
      proof.key,
    );
  if (!match || !followsRequiredRead(match[3]!)) return;
  const turn = match[1]
    ? Number(match[1])
    : proof.messages.length === 1
      ? 1
      : undefined;
  if (turn === undefined) return;
  const checks = new Map<string, Finding>();
  for (const span of match[2]!.matchAll(/`([^`]+)`/g)) {
    const path = span[1]!;
    if (!isFixturePath(path)) return;
    checks.set(path, checkFixture(proof, turn, path));
  }
  return { turn, checks };
}

// A line break ends the item only when the next line cannot extend it.
// Inspect the delivered text even if the grader stopped quoting earlier.
function endsItem(message: string, end: number): boolean {
  if (end < message.length && !/\s/.test(message[end]!)) return false;
  const [rest, next] = message.slice(end).split("\n", 2);
  if (!/^[ \t]*\r?$/.test(rest!)) return false;
  if (!next) return true;
  return !continuesAssertion(
    scanBank(next, { carriageReturns: "all-trailing" })[0]!,
  );
}

// Check each occurrence against the full delivered item, while requiring
// the entire passage to fall inside one occurrence of the verbatim quote.
function quotedItem(
  message: string,
  quote: string,
  passage: string,
  startsItem: (start: number) => boolean,
): boolean {
  if (!passage || !quote.includes(passage)) return false;
  let unchecked = 0;
  for (
    let at = message.indexOf(quote);
    at >= 0;
    at = message.indexOf(quote, at + 1)
  ) {
    const last = at + quote.length - passage.length;
    for (
      let start = message.indexOf(passage, Math.max(at, unchecked));
      start >= 0 && start <= last;
      start = message.indexOf(passage, start + 1)
    ) {
      if (endsItem(message, start + passage.length) && startsItem(start))
        return true;
    }
    // Overlapping copies of the quote need not recheck the same passage.
    unchecked = last + 1;
  }
  return false;
}

// caseSessions can prepend a file list on any turn. Other context blocks
// carry case prose, which may qualify the answer even alongside a file list.
const fileList =
  /^<context>\nFiles in the working directory: `[^`\r\n]+`(?:, `[^`\r\n]+`)*\n<\/context>\n\n/;

// Only a complete request for directions or the correct choice establishes
// an answer here. An unfamiliar verb or qualifier can reverse its meaning.
function directQuestion(prefix: string): boolean {
  const question = prefix.replace(/[ \t]+/g, " ");
  return (
    /^(?:where|which way|which direction) (?:do|should) (?:I|we) (?:go|turn)\?$/i.test(
      question,
    ) ||
    /^which (?:answer|option|route|direction) should (?:I|we) choose\?$/i.test(
      question,
    ) ||
    /^which (?:answer|option|route|direction) is correct\?$/i.test(question) ||
    /^what is the (?:correct|expected) (?:answer|output)\?$/i.test(question)
  );
}

// A quote can omit a warning. Neither a sentence boundary (including a
// period in an abbreviation) nor a line break clears the preceding context.
function startsAnswer(message: string, start: number, turn: number): boolean {
  const before = message.slice(0, start);
  // Only firstMessage adds an opening. A later divider is user content.
  const separator = "\n\n---\n\n";
  const opening = turn === 1 ? before.indexOf(separator) : -1;
  const prefix = before
    .slice(opening < 0 ? 0 : opening + separator.length)
    .replace(fileList, "")
    .trim();
  if (!prefix || directQuestion(prefix)) return true;
  if (
    /(?:^|\n[ \t]*|[.!?][ \t]+)(?:expected answer|correct answer|answer key|expected output):$/i.test(
      prefix,
    )
  )
    return true;

  // A direct request can be followed by its answer without a label, as in
  // "Report the route. Route to ...". Require the requested subject itself
  // to introduce the answer rather than accepting an arbitrary preamble.
  const request =
    /^(?:please )?(?:report|state|give|return|provide) (?:the|your) ([\p{L}-]+)[.!]$/iu.exec(
      prefix,
    );
  return (
    !!request &&
    request[1]!.toLowerCase() ===
      /^[\p{L}-]+/u.exec(message.slice(start))?.[0].toLowerCase()
  );
}

function revealsKey(
  message: string,
  { value: quote, turn }: Claim,
  { key, source }: AssertionProof,
) {
  if (
    quotedItem(
      message,
      quote,
      source,
      (start) => start === 0 || message[start - 1] === "\n",
    )
  )
    return true;
  const answer =
    /^(?:expected answer|answer key|expected output):\s*(.+)$/i.exec(key)?.[1];
  if (!answer) return false;
  // A lone token such as "no" can occur even in the standard opening.
  // Require its answer label and check the boundary in the full turn.
  const passage = /\s/.test(answer) ? answer : key;
  return quotedItem(message, quote, passage, (start) =>
    startsAnswer(message, start + passage.length - answer.length, turn),
  );
}

function evaluate(
  claim: Claim,
  proof: AssertionProof,
  reads?: RequiredReads,
): Finding {
  const message = proof.messages[claim.turn - 1];
  if (message === undefined) return uncheckable("No such turn in this case");
  if (claim.kind === "disclosure") {
    if (!message.includes(claim.value))
      return {
        status: "rejected",
        reason: "Quote does not match the delivered turn",
      };
    return revealsKey(message, claim, proof)
      ? {
          status: "verified",
          reason: "Delivered quote discloses the bank answer key",
        }
      : {
          status: "rejected",
          reason: "Quote does not reveal this assertion's answer key",
        };
  }
  const check =
    reads?.turn === claim.turn ? reads.checks.get(claim.value) : undefined;
  return (
    check ??
    uncheckable(
      "No declared prerequisite with this identifier and required turn",
    )
  );
}

/** Resolve all claims together so contradictory feedback cannot win by order. */
export function assessValidity(
  card: Scorecard,
  evidence: ReadonlyMap<string, AssertionEvidence> | string,
): CardValidity {
  const raw = card.bankFeedback?.unverifiableAssertions ?? [];
  const graded = new Map<string, AssertionEvidence>();
  const requirements = new Map<string, RequiredReads>();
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
      const reads = requiredReads(proof);
      if (!reads) continue;
      requirements.set(id, reads);
      // A single confirmed omission defeats a conjunction even if another
      // file has unknown staging. Feedback is optional and cannot undo it.
      for (const check of reads.checks.values()) {
        if (check.status === "verified" && !invalid.has(id))
          invalid.set(id, check.reason);
        if (check.status === "uncheckable") gaps.set(id, check.reason);
      }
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
    // Separate files can be missing simultaneously. Only competing accounts
    // of the same file or of the same disclosure can conflict.
    const subject = JSON.stringify([
      claim.id,
      claim.kind,
      claim.kind === "prerequisite" ? claim.value : null,
    ]);
    return { claim, proof, subject };
  });
  const evaluated = claims.map((bound) =>
    typeof bound === "string"
      ? bound
      : {
          ...bound,
          result: evaluate(
            bound.claim,
            bound.proof,
            requirements.get(bound.claim.id),
          ),
        },
  );
  const first = new Map<string, Claim>();
  const differing = new Set<string>();
  const allVerifiedDisclosures = new Map<string, boolean>();
  for (const bound of evaluated) {
    if (typeof bound === "string") continue;
    const { claim, subject, result } = bound;
    const prior = first.get(subject);
    if (prior && (prior.turn !== claim.turn || prior.value !== claim.value))
      differing.add(subject);
    first.set(subject, claim);
    allVerifiedDisclosures.set(
      subject,
      (allVerifiedDisclosures.get(subject) ?? true) &&
        claim.kind === "disclosure" &&
        result.status === "verified",
    );
  }
  // Multiple valid disclosure occurrences corroborate each other rather than
  // conflicting; keep competing accounts conflicting when any claim fails.
  const conflicts = new Set(
    [...differing].filter((subject) => !allVerifiedDisclosures.get(subject)),
  );

  const feedback = evaluated.map((bound, i) => {
    const resolve = (): Finding => {
      if (typeof bound === "string") return uncheckable(bound);
      const { claim, subject, result } = bound;
      if (conflicts.has(subject))
        return uncheckable("Conflicting claims for this assertion");
      if (result.status === "verified" && !invalid.has(claim.id))
        invalid.set(claim.id, result.reason);
      return result;
    };
    return { claim: raw[i]!, ...resolve() };
  });

  return {
    ...(typeof evidence === "string" && !card.assertions.length
      ? { gap: evidence }
      : {}),
    assertions: card.assertions.map(({ id, passed }) => {
      if (invalid.has(id))
        return { id, disposition: "invalid", reason: invalid.get(id) };
      if (gaps.has(id)) return { id, disposition: "gap", reason: gaps.get(id) };
      return { id, disposition: passed ? "pass" : "fail" };
    }),
    feedback,
  };
}
