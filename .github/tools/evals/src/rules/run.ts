import { bankRules } from "./banks.ts";
import { freshnessRules } from "./freshness.ts";
import { recordRules } from "./record.ts";
import type { Failure } from "./rules.ts";

export type { Failure } from "./rules.ts";
export { checkBank } from "./banks.ts";

/** Runs the rule groups in order, retaining completed groups' failures on error. */
export function runRules(repoRoot: string): {
  failures: Failure[];
  error: unknown;
} {
  const failures: Failure[] = [];
  for (const group of [recordRules, freshnessRules, bankRules]) {
    try {
      failures.push(...group(repoRoot));
    } catch (error) {
      return { failures, error };
    }
  }
  return { failures, error: null };
}
