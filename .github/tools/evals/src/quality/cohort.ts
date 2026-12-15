import { isJSONNumber, type JSONValue } from "../encoding/json-read.ts";
import { compareBytes } from "../encoding/text.ts";
import { sha256, type QualityInput } from "./input.ts";
import { publicView } from "./preview.ts";
import {
  closed,
  eligible,
  identifier,
  nonblank,
  object,
  oneOf,
  QualityError,
  version1,
  type Suite,
  type Group,
} from "./suite.ts";

export function positiveInteger(value: JSONValue | undefined, at: string) {
  if (isJSONNumber(value) && /^[1-9][0-9]*$/.test(value.text)) {
    const n = Number(value.text);
    if (Number.isSafeInteger(n)) return n;
  }
  throw new QualityError(at + ": expected positive safe integer");
}

function selection(value: JSONValue | undefined, at: string) {
  const actor = closed(value, at, ["provider", "model", "effort"]);
  return {
    provider: nonblank(actor.provider, at + ".provider"),
    model: nonblank(actor.model, at + ".model"),
    effort:
      actor.effort === null ? null : nonblank(actor.effort, at + ".effort"),
  };
}

const names = ["old_skill", "with_skill", "without_skill"] as const;
export type Configuration = (typeof names)[number];
export type Configurations = { with_skill: string } & (
  | { old_skill?: string; without_skill?: never }
  | { without_skill: null; old_skill?: never }
);

function snapshot(value: JSONValue | undefined, at: string) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value))
    throw new QualityError(at + ": expected lowercase SHA-256");
  return value;
}

function readConfigurations(value: JSONValue | undefined): Configurations {
  const at = "evidence.configurations";
  const row = object(value, at);
  const with_skill = snapshot(row.with_skill, at + ".with_skill");
  if (Object.keys(row).length === 1) return { with_skill };
  if (Object.keys(row).length === 2) {
    if (Object.hasOwn(row, "old_skill"))
      return {
        with_skill,
        old_skill: snapshot(row.old_skill, at + ".old_skill"),
      };
    if (row.without_skill === null) return { with_skill, without_skill: null };
  }
  throw new QualityError(
    at + ": expected at most one control, old_skill hash or without_skill null",
  );
}

/** Only the envelope is bound here. The judgment reader must close and validate payload by status. */
export interface Execution {
  readonly execution_id: string;
  readonly status: "ok" | "error";
  readonly payload: Record<string, JSONValue>;
}

export interface Slot {
  readonly case_id: string;
  readonly group: Group;
  readonly configuration: Configuration;
  readonly attempt: number;
  readonly execution: Execution | null;
}

function slotKey(id: string, configuration: Configuration, attempt: number) {
  return [id, configuration, attempt].join("/");
}

function readExecutions(
  suite: Suite,
  rows: JSONValue[],
  skill: string,
  declared: Configuration[],
  attempts: number,
) {
  const observations = new Map<string, Execution>();
  const ids = new Set<string>();
  const views = new Map<string, string>();
  for (const [index, item] of rows.entries()) {
    const source = "evidence.rows[" + index + "]";
    const {
      case_id,
      configuration,
      attempt,
      execution_id,
      view_sha256,
      status,
      ...payload
    } = object(item, source);
    const id = identifier(case_id, source + ".case_id");
    const at = source + "." + id;
    const task = suite.cases.get(id);
    if (!task) throw new QualityError(at + ".case_id: unknown case");
    if (task.group.skill !== skill)
      throw new QualityError(at + ".case_id: wrong skill");
    if (!eligible(task.group))
      throw new QualityError(at + ".case_id: ineligible case");
    const name = oneOf(configuration, at + ".configuration", declared);
    const n = positiveInteger(attempt, at + ".attempt");
    if (n > attempts) throw new QualityError(at + ".attempt: out of range");
    if (!views.has(id)) views.set(id, sha256(publicView(task)));
    if (view_sha256 !== views.get(id))
      throw new QualityError(at + ".view_sha256: mismatch");
    const key = slotKey(id, name, n);
    if (observations.has(key)) throw new QualityError(at + ": duplicate slot");
    const execution = identifier(execution_id, at + ".execution_id");
    if (ids.has(execution))
      throw new QualityError(at + ".execution_id: duplicate " + execution);
    ids.add(execution);
    observations.set(key, {
      execution_id: execution,
      status: oneOf(status, at + ".status", ["ok", "error"]),
      payload,
    });
  }
  return observations;
}

export function bindCohort(suite: Suite, evidence: QualityInput) {
  const row = closed(evidence.value, "evidence", [
    "version",
    "suite_sha256",
    "skill",
    "engine",
    "environment",
    "method",
    "subject",
    "grader",
    "configurations",
    "attempts",
    "readings",
    "rows",
  ]);
  version1(row.version, "evidence.version");
  if (row.suite_sha256 !== suite.sha256)
    throw new QualityError("evidence.suite_sha256: mismatch");
  if (!Array.isArray(row.rows))
    throw new QualityError("evidence.rows: expected array");
  const skill = identifier(row.skill, "evidence.skill");
  const groups = suite.groups.filter((group) => group.skill === skill);
  if (!groups.length)
    throw new QualityError("evidence.skill: unknown skill " + skill);
  const configurations = readConfigurations(row.configurations);
  const declared = names.filter((name) => Object.hasOwn(configurations, name));
  const attempts = positiveInteger(row.attempts, "evidence.attempts");
  const readings = positiveInteger(row.readings, "evidence.readings");
  const identity = {
    suite_sha256: suite.sha256,
    evidence_sha256: evidence.sha256,
    skill,
    engine: nonblank(row.engine, "evidence.engine"),
    environment: nonblank(row.environment, "evidence.environment"),
    method: nonblank(row.method, "evidence.method"),
    subject: selection(row.subject, "evidence.subject"),
    grader: selection(row.grader, "evidence.grader"),
    configurations,
    attempts,
    readings,
  };
  const included = groups.filter(eligible);
  const caseCount = included.reduce(
    (count, group) => count + group.case_ids.length,
    0,
  );
  const cells =
    BigInt(caseCount) *
    BigInt(declared.length) *
    BigInt(attempts) *
    BigInt(readings);
  if (cells > 100_000n)
    throw new QualityError("evidence: planned judgments exceed 100000 cells");
  const observations = readExecutions(
    suite,
    row.rows,
    skill,
    declared,
    attempts,
  );
  const cases = included
    .flatMap((group) => group.case_ids.map((id) => ({ id, group })))
    .sort((a, b) => compareBytes(a.id, b.id));
  const slots: Slot[] = [];
  for (const { id, group } of cases) {
    for (const configuration of declared) {
      for (let attempt = 1; attempt <= attempts; attempt++) {
        const execution =
          observations.get(slotKey(id, configuration, attempt)) ?? null;
        slots.push({ case_id: id, group, configuration, attempt, execution });
      }
    }
  }
  return { ...identity, slots, groups };
}

export type Cohort = ReturnType<typeof bindCohort>;
