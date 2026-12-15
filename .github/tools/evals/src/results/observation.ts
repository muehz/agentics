import { ActionIndex } from "../evidence/actions.ts";
import {
  InventoryError,
  type Case,
  type Transcript,
} from "../evidence/bindings.ts";
import { validateCitation } from "../evidence/validate.ts";
import { encodeByteString } from "../encoding/byte-string.ts";
import { quoteDiagnostic, trimSpace } from "../encoding/text.ts";
import type { Scorecard } from "./scorecard.ts";

/** Extracts the final assistant text from raw transport output; it throws when the output is not a completed answer. */
export type ExtractOutput = (
  provider: string,
  raw: Uint8Array,
) => { final: Uint8Array };

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  Buffer.from(a).equals(Buffer.from(b));

/**
 * Checks grade identity and citations against retained case and transcript
 * evidence. The caller supplies `extract`, which validates raw transport output.
 */
export function validateObservationCard(
  card: Scorecard | null,
  c: Case,
  t: Transcript,
  extract: ExtractOutput,
): void {
  if (card === null) throw new Error("observation card missing");
  const version = BigInt(t.version);
  if (version !== BigInt(c.version) || (version !== 1n && version !== 2n))
    throw new Error("observation transcript version must match case version");
  if (!/^(?:[0-9a-fA-F]{2}){32}$/.test(t.inputs_sha256))
    throw new Error("observation transcript inputs digest invalid");
  if (
    card.provider !== t.provider ||
    card.requestedModel !== t.requested_model ||
    card.configuration !== t.configuration ||
    card.asset !== c.asset ||
    t.asset !== c.asset ||
    card.scenario !== c.scenario ||
    t.scenario !== c.scenario
  )
    throw new Error("observation transcript identity mismatch");
  if (t.bank_sha256 !== c.bank_sha256)
    throw new Error("observation transcript bank digest mismatch");
  const turns = t.turns ?? [];
  const caseTurns = c.turns ?? [];
  if (turns.length !== caseTurns.length)
    throw new Error("observation transcript turn count mismatch");
  for (const [i, turn] of turns.entries()) {
    if (turn.user !== caseTurns[i])
      throw new Error(`observation transcript user mismatch at turn ${i + 1}`);
    if (trimSpace(turn.assistant) === "" || trimSpace(turn.raw_output) === "")
      throw new Error(`observation transcript empty output at turn ${i + 1}`);
    if (turn.duration_ms < 0)
      throw new Error(
        `observation transcript negative duration at turn ${i + 1}`,
      );
    let final: Uint8Array | null = null;
    try {
      final = extract(t.provider, encodeByteString(turn.raw_output)).final;
    } catch {
      // A failed extraction is reported with the same message as a differing one.
    }
    if (final === null || !sameBytes(final, encodeByteString(turn.assistant)))
      throw new Error(
        `observation transcript raw output mismatch at turn ${i + 1}`,
      );
  }
  const caseAssertions = c.assertions ?? [];
  if (card.assertions.length !== caseAssertions.length)
    throw new InventoryError("observation card assertion inventory mismatch");
  const expected = new Map<string, string>();
  const seen = new Set<string>();
  for (const a of caseAssertions) expected.set(a.id, a.text);
  const index = new ActionIndex(t);
  for (const a of card.assertions) {
    if (a.passed)
      for (const turn of turns)
        for (const artifact of turn.artifacts ?? [])
          if (
            artifact.assertion_id === a.id &&
            (artifact.present !== true || artifact.matches !== true)
          )
            throw new Error(
              `observation artifact assertion ${quoteDiagnostic(a.id)} cannot pass without exact preserved bytes`,
            );
    if (seen.has(a.id))
      throw new InventoryError(
        `observation card duplicate assertion ${quoteDiagnostic(a.id)}`,
      );
    seen.add(a.id);
    if (expected.get(a.id) !== a.text)
      throw new InventoryError(
        `observation card assertion text mismatch for ${quoteDiagnostic(a.id)}`,
      );
    try {
      validateCitation(encodeByteString(a.evidence), t, index);
    } catch (cause) {
      throw new Error(
        `observation assertion ${quoteDiagnostic(a.id)}: ${(cause as Error).message}`,
        { cause },
      );
    }
  }
  for (const [i, claim] of card.claims.entries()) {
    try {
      validateCitation(encodeByteString(claim.evidence), t, index);
    } catch (cause) {
      throw new Error(
        `observation claim ${i + 1}: ${(cause as Error).message}`,
        { cause },
      );
    }
  }
}
