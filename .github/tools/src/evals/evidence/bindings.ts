import { fields, int64 } from "../encoding/json-write.ts";

export const ErrQuoteAbsent = new Error(
  "observation citation quote absent from assistant output",
);

export class InventoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InventoryError";
  }
}

export interface Assertion {
  id: string;
  text: string;
}
export interface Case {
  artifacts?: ArtifactDeclaration[] | null;
  version: number | bigint;
  asset: string;
  scenario: string;
  bank_sha256: string;
  files: string[] | null;
  turns: string[] | null;
  assertions: Assertion[] | null;
}
export interface Turn {
  artifacts?: Artifact[] | null;
  user: string;
  assistant: string;
  raw_output: string;
  duration_ms: number | bigint;
  redactions?: Redaction[] | null;
}
export interface Transcript {
  inputs_sha256: string;
  version: number | bigint;
  provider: string;
  requested_model: string;
  configuration: string;
  asset: string;
  scenario: string;
  case_sha256: string;
  bank_sha256: string;
  turns: Turn[] | null;
}
export interface Binding {
  rubric_sha256: string;
  inputs_sha256: string;
  case_sha256: string;
  transcript_sha256: string;
  bank_sha256: string;
}
export interface Redaction {
  name: string;
  count: number | bigint;
}
export interface ArtifactDeclaration {
  turn: number | bigint;
  source: string;
  path: string;
  assertion_id: string;
}
export interface Artifact {
  file: string;
  source: string;
  path: string;
  assertion_id: string;
  present: boolean | null;
  bytes: number | bigint;
  sha256: string;
  matches: boolean | null;
}

interface Shapes {
  Assertion: Assertion;
  Case: Case;
  Turn: Turn;
  Transcript: Transcript;
  Binding: Binding;
  Redaction: Redaction;
  ArtifactDeclaration: ArtifactDeclaration;
  Artifact: Artifact;
}
type Shape = keyof Shapes;
type Field = readonly [name: string, child?: Shape, omitEmpty?: boolean];
const wireFields: Record<Shape, readonly Field[]> = {
  Assertion: [["id"], ["text"]],
  Case: [
    ["artifacts", "ArtifactDeclaration", true],
    ["version"],
    ["asset"],
    ["scenario"],
    ["bank_sha256"],
    ["files"],
    ["turns"],
    ["assertions", "Assertion"],
  ],
  Turn: [
    ["artifacts", "Artifact", true],
    ["user"],
    ["assistant"],
    ["raw_output"],
    ["duration_ms"],
    ["redactions", "Redaction", true],
  ],
  Transcript: [
    ["inputs_sha256"],
    ["version"],
    ["provider"],
    ["requested_model"],
    ["configuration"],
    ["asset"],
    ["scenario"],
    ["case_sha256"],
    ["bank_sha256"],
    ["turns", "Turn"],
  ],
  Binding: [
    ["rubric_sha256"],
    ["inputs_sha256"],
    ["case_sha256"],
    ["transcript_sha256"],
    ["bank_sha256"],
  ],
  Redaction: [["name"], ["count"]],
  ArtifactDeclaration: [["turn"], ["source"], ["path"], ["assertion_id"]],
  Artifact: [
    ["file"],
    ["source"],
    ["path"],
    ["assertion_id"],
    ["present"],
    ["bytes"],
    ["sha256"],
    ["matches"],
  ],
};

/** Prepare the wire record in its defined field order, including nested fields. */
export function toWire<S extends Shape>(
  shape: S,
  value: Shapes[S],
): ReturnType<typeof fields> {
  const source = value as unknown as Record<string, unknown>;
  const entries: [string, unknown][] = [];
  for (const [name, child, omitEmpty] of wireFields[shape]) {
    let field = source[name];
    if (
      omitEmpty &&
      (field == null || (Array.isArray(field) && field.length === 0))
    )
      continue;
    if (child && Array.isArray(field))
      field = field.map((item) => toWire(child, item as Shapes[typeof child]));
    if (typeof field === "bigint") field = int64(field);
    entries.push([name, field]);
  }
  return fields(entries);
}
