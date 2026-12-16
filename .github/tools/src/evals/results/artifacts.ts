import type { Artifact, ArtifactDeclaration } from "../evidence/bindings.ts";
import type { Scorecard } from "./scorecard.ts";

/**
 * Refuses a card that passes an artifact-mapped assertion without a matching
 * preserved capture record, and returns null when every passed one is backed.
 * Declarations and records pair by position.
 */
export function artifactClaimError(
  card: Scorecard,
  declarations: readonly ArtifactDeclaration[],
  records: readonly Artifact[],
): Error | null {
  const passed = new Set<string>();
  for (const a of card.assertions) if (a.passed) passed.add(a.id);
  for (const [i, d] of declarations.entries()) {
    if (!passed.has(d.assertion_id)) continue;
    const record = records[i];
    if (!record || record.present !== true || record.matches !== true)
      return new Error(
        `artifact assertion ${d.assertion_id} passed but ${d.path} is missing or differs from ${d.source}`,
      );
  }
  return null;
}
