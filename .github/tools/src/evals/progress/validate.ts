type FieldType =
  "string" | "integer" | "strings" | "lanes" | "outcome" | "class";

/** Required fields of one event; the executable form of the stream's event table. */
export interface EventShape {
  readonly required: Readonly<Record<string, FieldType>>;
}

const OUTCOMES = ["ok", "process", "timeout", "transport", "grader"];
const CLASSES = OUTCOMES.slice(1);

const laneFields = {
  scenario: "string",
  configuration: "string",
  lane: "string",
  model: "string",
} as const;

export const PROGRESS_EVENTS: Readonly<Record<string, EventShape>> = {
  "run.start": {
    required: {
      scenarios: "strings",
      configurations: "strings",
      lanes: "lanes",
    },
  },
  "run.end": { required: { outcome: "outcome", durationMs: "integer" } },
  "queue.entry.start": { required: { entry: "string", attempt: "integer" } },
  "queue.entry.end": {
    required: { entry: "string", attempt: "integer", outcome: "outcome" },
  },
  "lane.start": { required: { ...laneFields } },
  "lane.end": {
    required: { ...laneFields, outcome: "outcome", durationMs: "integer" },
  },
  warning: { required: { message: "string" } },
  retry: {
    required: { entry: "string", attempt: "integer", reason: "class" },
  },
};

/** Additive keys: type-checked when present, never required. */
const OPTIONAL_FIELDS: Readonly<Record<string, FieldType>> = {
  skill: "string",
  resolvedModel: "string",
  failureKind: "string",
  exit: "integer",
  attempt: "integer",
};

/** Fields that count whole units and so must be positive rather than non-negative. */
const POSITIVE = new Set(["attempt"]);

const TS_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

const TYPE_TEXT: Record<FieldType, string> = {
  string: "string",
  integer: "integer",
  strings: "array of strings",
  lanes: "array of {lane, model}",
  outcome: "string",
  class: "string",
};

const INTEGER_TEXT = /^-?(?:0|[1-9][0-9]*)$/;

/**
 * Keeps a number beyond 2^53 exact. A double there cannot tell neighbouring
 * integers or a fraction apart, so the literal decides: an integer literal
 * becomes a bigint, and any other spelling is not an integer.
 */
function exactNumber(
  _key: string,
  value: unknown,
  context?: { source?: string },
): unknown {
  if (typeof value !== "number" || Math.abs(value) <= Number.MAX_SAFE_INTEGER)
    return value;
  const source = context?.source;
  if (source === undefined) return value;
  return INTEGER_TEXT.test(source) ? BigInt(source) : Number.NaN;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasType(field: string, type: FieldType, value: unknown): boolean {
  switch (type) {
    case "string":
    case "outcome":
    case "class":
      return typeof value === "string";
    case "integer": {
      const floor = POSITIVE.has(field) ? 1 : 0;
      if (typeof value === "bigint") return value >= BigInt(floor);
      return (
        typeof value === "number" && Number.isInteger(value) && value >= floor
      );
    }
    case "strings":
      return (
        Array.isArray(value) && value.every((item) => typeof item === "string")
      );
    case "lanes":
      return (
        Array.isArray(value) &&
        value.every(
          (item) =>
            isObject(item) &&
            typeof item["lane"] === "string" &&
            typeof item["model"] === "string",
        )
      );
  }
}

function checkField(
  event: string,
  field: string,
  type: FieldType,
  value: unknown,
  problems: string[],
): void {
  if (!hasType(field, type, value)) {
    problems.push(`${event} ${field} must be ${TYPE_TEXT[type]}`);
    return;
  }
  if (type === "outcome" && !OUTCOMES.includes(value as string)) {
    problems.push(
      `${event} ${field} ${String(value)} is not one of ${OUTCOMES.join(", ")}`,
    );
  }
  if (type === "class" && !CLASSES.includes(value as string)) {
    problems.push(`${event} ${field} ${String(value)} is not a failure class`);
  }
}

/**
 * Checks one stream line against the event table and returns every problem
 * found; an empty list means the line is valid. It never throws.
 */
export function validateProgressLine(text: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text, exactNumber);
  } catch {
    return ["not one JSON object"];
  }
  if (!isObject(parsed)) return ["not one JSON object"];

  const problems: string[] = [];
  if (parsed["v"] !== 1) problems.push("v must be 1");
  const ts = parsed["ts"];
  if (
    typeof ts !== "string" ||
    !TS_PATTERN.test(ts) ||
    Number.isNaN(Date.parse(ts))
  ) {
    problems.push("ts must be UTC RFC 3339 with second precision");
  }
  const run = parsed["run"];
  if (typeof run !== "string" || run === "") {
    problems.push("run must be a non-empty string");
  }

  const name = parsed["event"];
  const shape =
    typeof name === "string" && Object.hasOwn(PROGRESS_EVENTS, name)
      ? PROGRESS_EVENTS[name]
      : undefined;
  if (shape === undefined) {
    problems.push(
      `unknown event ${typeof name === "string" ? name : "(missing)"}`,
    );
    return problems;
  }
  const event = name as string;

  for (const [field, type] of Object.entries(shape.required)) {
    if (!Object.hasOwn(parsed, field)) {
      problems.push(`${event} missing ${field}`);
      continue;
    }
    checkField(event, field, type, parsed[field], problems);
  }
  for (const [field, type] of Object.entries(OPTIONAL_FIELDS)) {
    if (Object.hasOwn(parsed, field) && !(field in shape.required)) {
      checkField(event, field, type, parsed[field], problems);
    }
  }
  return problems;
}
