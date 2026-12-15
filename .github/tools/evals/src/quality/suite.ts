import { isJSONNumber, type JSONValue } from "../encoding/json-read.ts";
import { compareBytes } from "../encoding/text.ts";
import { readSuiteFiles, sha256 } from "./input.ts";

const stages = ["development", "local", "policy"] as const;
const protocols = [
  "text",
  "service",
  "tools",
  "question",
  "approval",
  "dispatch",
] as const;

export interface Group {
  readonly group: string;
  readonly skill: string;
  readonly mode: string;
  readonly stage: (typeof stages)[number];
  readonly protocol: (typeof protocols)[number];
  readonly disposition: Group["stage"] | "unsupported";
  readonly case_ids: readonly [string, string];
}

interface Task {
  readonly id: string;
  readonly request: string;
  readonly facts: string;
}

export interface SuiteCase extends Task {
  readonly group: Group;
}

export interface Suite {
  readonly sha256: string;
  readonly groups: readonly Group[];
  readonly cases: ReadonlyMap<string, SuiteCase>;
  readonly counts: ReturnType<typeof countGroups>;
}

export class QualityError extends Error {}

type Field = JSONValue | undefined;

export function object(value: Field, at: string): Record<string, JSONValue> {
  if (
    typeof value !== "object" ||
    value === null ||
    isJSONNumber(value) ||
    Array.isArray(value)
  )
    throw new QualityError(at + ": expected object");
  return value;
}

export function closed(value: Field, at: string, keys: readonly string[]) {
  const row = object(value, at);
  for (const key of keys)
    if (!Object.hasOwn(row, key))
      throw new QualityError(at + "." + key + ": missing field");
  if (Object.keys(row).length !== keys.length)
    throw new QualityError(at + ": unknown field");
  return row;
}

export function version1(value: Field, at: string) {
  if (!isJSONNumber(value) || value.text !== "1")
    throw new QualityError(at + ": expected version 1");
}

export function identifier(value: Field, at: string): string {
  if (typeof value !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value))
    throw new QualityError(at + ": invalid identifier");
  return value;
}

export function nonblank(value: Field, at: string): string {
  if (typeof value !== "string" || !/\P{White_Space}/u.test(value))
    throw new QualityError(at + ": expected nonblank string");
  return value;
}

export function oneOf<const T extends string>(
  value: Field,
  at: string,
  choices: readonly T[],
): T {
  const match = choices.find((choice) => choice === value);
  if (match === undefined) throw new QualityError(at + ": unknown value");
  return match;
}

function records(value: Field, at: string): JSONValue[] {
  if (!Array.isArray(value) || !value.length)
    throw new QualityError(at + ": expected nonempty array");
  return value;
}

function readModes(value: JSONValue) {
  const taxonomy = closed(value, "taxonomy", ["version", "revision", "modes"]);
  version1(taxonomy.version, "taxonomy.version");
  nonblank(taxonomy.revision, "taxonomy.revision");
  const modes = new Set<string>();
  const fields = [
    "name",
    "applies",
    "pass",
    "fail",
    "exclude",
    "evidence",
    "distinguish",
  ];
  for (const [i, item] of records(taxonomy.modes, "taxonomy.modes").entries()) {
    const at = "taxonomy.modes[" + i + "]";
    const row = closed(item, at, ["id", ...fields]);
    const id = identifier(row.id, at + ".id");
    if (modes.has(id)) throw new QualityError(at + ": duplicate mode " + id);
    modes.add(id);
    for (const field of fields)
      nonblank(row[field], "taxonomy.modes." + id + "." + field);
  }
  return modes;
}

function readTasks(value: JSONValue) {
  const tasks = new Map<string, Task>();
  for (const [i, item] of records(value, "inputs").entries()) {
    const at = "inputs[" + i + "]";
    const row = closed(item, at, ["id", "request", "facts"]);
    const id = identifier(row.id, at + ".id");
    if (tasks.has(id)) throw new QualityError(at + ": duplicate input " + id);
    tasks.set(id, {
      id,
      request: nonblank(row.request, "inputs." + id + ".request"),
      facts: nonblank(row.facts, "inputs." + id + ".facts"),
    });
  }
  return tasks;
}

// Scan from each end so a long interior run of spaces is never rescanned.
function trimmed(text: string) {
  const space = /\p{White_Space}/u;
  let start = 0,
    end = text.length;
  while (start < end && space.test(text[start]!)) start++;
  while (end > start && space.test(text[end - 1]!)) end--;
  return text.slice(start, end);
}

function normalized(text: string) {
  return trimmed(text).replace(/\p{White_Space}+/gu, " ");
}

// Compare both private answers against both public tasks, then discard the key.
function pair(
  value: Field,
  at: string,
  tasks: ReadonlyMap<string, Task>,
): [Task, Task] {
  const expected = object(value, at + ".expected");
  const ids = Object.keys(expected);
  if (ids.length !== 2)
    throw new QualityError(at + ".expected: need two cases");
  function lookup(key: string) {
    const id = identifier(key, at + ".expected");
    const task = tasks.get(id);
    if (!task) throw new QualityError(at + ".expected: unknown input " + id);
    return task;
  }
  const a = lookup(ids[0]!);
  const b = lookup(ids[1]!);
  if (a.request !== b.request)
    throw new QualityError(at + ".request: must be identical");
  if (trimmed(a.facts) === trimmed(b.facts))
    throw new QualityError(at + ".facts: must be distinct");
  const answers = ids.map((id) =>
    trimmed(nonblank(expected[id], at + ".expected." + id)),
  );
  if (answers[0] === answers[1])
    throw new QualityError(at + ".expected: must be distinct");
  const keys = answers.map(normalized);
  for (const task of [a, b]) {
    for (const field of ["request", "facts"] as const) {
      const text = normalized(task[field]);
      if (keys.some((answer) => text.includes(answer)))
        throw new QualityError(
          "inputs." + task.id + "." + field + ": contains a private answer",
        );
    }
  }
  return compareBytes(a.id, b.id) < 0 ? [a, b] : [b, a];
}

export function eligible(group: Group) {
  return group.disposition === "development" || group.disposition === "local";
}

function countGroups(groups: readonly Group[]) {
  const by_stage = { development: 0, local: 0, policy: 0 };
  const by_protocol = {
    text: 0,
    service: 0,
    tools: 0,
    question: 0,
    approval: 0,
    dispatch: 0,
  };
  const by_disposition = { ...by_stage, unsupported: 0 };
  let eligible_cases = 0;
  for (const group of groups) {
    by_stage[group.stage]++;
    by_protocol[group.protocol]++;
    by_disposition[group.disposition]++;
    if (eligible(group)) eligible_cases += group.case_ids.length;
  }
  return {
    groups: groups.length,
    cases: groups.length * 2,
    eligible_cases,
    by_stage,
    by_protocol,
    by_disposition,
  };
}

export async function readSuite(
  cwd: string,
  directory: string,
): Promise<Suite> {
  const { inputs, rubrics, taxonomy } = await readSuiteFiles(cwd, directory);
  const modes = readModes(taxonomy.value);
  const tasks = readTasks(inputs.value);
  const cases = new Map<string, SuiteCase>();
  const groups = new Map<string, Group>();
  for (const [i, item] of records(rubrics.value, "rubrics").entries()) {
    const source = "rubrics[" + i + "]";
    const row = closed(item, source, [
      "group",
      "skill",
      "mode",
      "stage",
      "protocol",
      "expected",
      "check",
    ]);
    const group = identifier(row.group, source + ".group");
    if (groups.has(group))
      throw new QualityError(source + ": duplicate group " + group);
    const at = "rubrics." + group;
    const skill = identifier(row.skill, at + ".skill");
    const mode = identifier(row.mode, at + ".mode");
    if (!modes.has(mode))
      throw new QualityError(at + ".mode: unknown mode " + mode);
    const stage = oneOf(row.stage, at + ".stage", stages);
    const protocol = oneOf(row.protocol, at + ".protocol", protocols);
    nonblank(row.check, at + ".check");
    const [a, b] = pair(row.expected, at, tasks);
    const entry: Group = {
      group,
      skill,
      mode,
      stage,
      protocol,
      disposition:
        stage === "policy" || protocol === "text" ? stage : "unsupported",
      case_ids: [a.id, b.id],
    };
    groups.set(group, entry);
    for (const task of [a, b]) {
      if (cases.has(task.id))
        throw new QualityError(
          at + ".expected: input " + task.id + " in multiple groups",
        );
      cases.set(task.id, { ...task, group: entry });
    }
  }
  for (const id of tasks.keys())
    if (!cases.has(id)) throw new QualityError("inputs." + id + ": no group");
  const sorted = [...groups.values()].sort((a, b) =>
    compareBytes(a.group, b.group),
  );
  return {
    sha256: sha256([inputs.sha256, rubrics.sha256, taxonomy.sha256].join("\n")),
    cases,
    groups: sorted,
    counts: countGroups(sorted),
  };
}
