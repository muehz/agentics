import type { JSONValue } from "../encoding/json-read.ts";
import { positiveInteger, type Cohort, type Slot } from "./cohort.ts";
import { sha256 } from "./input.ts";
import { closed, nonblank, object, oneOf, QualityError } from "./suite.ts";

const verdicts = [
  "pass",
  "fail",
  "withhold",
  "policy",
  "not_applicable",
  "error",
] as const;
export type Verdict = (typeof verdicts)[number];
export interface Judgment {
  readonly reading: number;
  readonly verdict: Verdict;
}

function readJudgments(
  values: JSONValue[],
  response: string,
  limit: number,
  source: string,
) {
  const seen = new Set<number>();
  const readings: Judgment[] = values.map((item, index) => {
    const at = source + ".judgments[" + index + "]";
    const row = object(item, at);
    const verdict = oneOf(row.verdict, at + ".verdict", verdicts);
    const binary = verdict === "pass" || verdict === "fail";
    const fields = ["reading", "verdict", "reason"];
    if (binary) fields.push("quote");
    closed(row, at, fields);
    const reading = positiveInteger(row.reading, at + ".reading");
    if (reading > limit) throw new QualityError(at + ".reading: out of range");
    if (seen.has(reading)) throw new QualityError(at + ".reading: duplicate");
    seen.add(reading);
    const reason = nonblank(row.reason, at + ".reason");
    const omission =
      verdict === "fail" && reason === "omission" && row.quote === null;
    if (
      binary &&
      !omission &&
      !response.includes(nonblank(row.quote, at + ".quote"))
    )
      throw new QualityError(at + ".quote: expected exact response substring");
    return { reading, verdict };
  });
  return readings.sort((a, b) => a.reading - b.reading);
}

export type Disposition =
  | Exclude<Verdict, "error">
  | "grading_error"
  | "missing_primary"
  | "missing_execution"
  | "execution_error";

export interface ResolvedSlot extends Omit<Slot, "execution"> {
  readonly execution_id: string | null;
  readonly response_sha256: string | null;
  /** Observed readings only, sorted by index. */
  readonly judgments: readonly Judgment[];
  readonly disposition: Disposition;
  /** The deciding reading, using the lowest index for equally ranked holds. */
  readonly reading: number | null;
}

function decide(
  judgments: Judgment[],
): Pick<ResolvedSlot, "disposition" | "reading"> {
  for (const disposition of ["policy", "withhold"] as const) {
    const hold = judgments.find((j) => j.verdict === disposition);
    if (hold) return { disposition, reading: hold.reading };
  }
  const primary = judgments[0];
  if (primary?.reading !== 1)
    return { disposition: "missing_primary", reading: null };
  return {
    disposition:
      primary.verdict === "error" ? "grading_error" : primary.verdict,
    reading: 1,
  };
}

export function resolveJudgments(cohort: Cohort) {
  const slots = cohort.slots.map(({ execution, ...slot }): ResolvedSlot => {
    const base = {
      ...slot,
      execution_id: execution?.execution_id ?? null,
      response_sha256: null,
      reading: null,
      judgments: [],
    };
    if (!execution) return { ...base, disposition: "missing_execution" };
    const at = "evidence.rows." + execution.execution_id;
    if (execution.status === "error") {
      const payload = closed(execution.payload, at, ["reason"]);
      nonblank(payload.reason, at + ".reason");
      return { ...base, disposition: "execution_error" };
    }
    const { response, response_sha256, judgments } = closed(
      execution.payload,
      at,
      ["response", "response_sha256", "judgments"],
    );
    if (typeof response !== "string")
      throw new QualityError(at + ".response: expected string");
    if (response_sha256 !== sha256(response))
      throw new QualityError(at + ".response_sha256: mismatch");
    if (!Array.isArray(judgments))
      throw new QualityError(at + ".judgments: expected array");
    const readings = readJudgments(judgments, response, cohort.readings, at);
    return {
      ...base,
      response_sha256,
      judgments: readings,
      ...decide(readings),
    };
  });
  return { ...cohort, slots };
}

export type ResolvedCohort = ReturnType<typeof resolveJudgments>;
