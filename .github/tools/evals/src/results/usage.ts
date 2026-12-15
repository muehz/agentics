/** One call or a complete sum for each reported metric. */
export interface UsageCounts {
  input_tokens?: bigint;
  output_tokens?: bigint;
  tokens?: bigint;
  turns?: bigint;
}

type Contributions = readonly (UsageCounts | undefined)[];

/** Keep an entry for every expected call or chunk, including those without measurements. */
export function sumUsage(counts: Contributions): UsageCounts | undefined {
  if (counts.length === 0) return undefined;
  const result: UsageCounts = {};
  for (const metric of [
    "input_tokens",
    "output_tokens",
    "tokens",
    "turns",
  ] as const) {
    let sum: bigint | undefined = 0n;
    for (const count of counts) {
      const value = count?.[metric];
      if (value === undefined || value < 0n) {
        sum = undefined;
        break;
      }
      sum += value;
    }
    if (sum !== undefined && sum < 1n << 63n) result[metric] = sum;
  }
  return Object.keys(result).length === 0 ? undefined : result;
}

/** Role measurements retained on one card. */
export interface ObservedUsage {
  subject?: UsageCounts;
  grader?: UsageCounts;
}

/** Fold each role separately so missing grader evidence cannot erase subject counts. */
export function observedUsage(
  subjectCalls: Contributions,
  graderCalls: Contributions,
): ObservedUsage | undefined {
  const subject = sumUsage(subjectCalls);
  const grader = sumUsage(graderCalls);
  if (!subject && !grader) return undefined;
  return { ...(subject && { subject }), ...(grader && { grader }) };
}

/** Derive lane totals only where both roles have complete measurements. */
export function combinedUsage(
  usage: ObservedUsage | undefined,
): UsageCounts | undefined {
  return sumUsage([usage?.subject, usage?.grader]);
}
