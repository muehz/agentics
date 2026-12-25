import { parseStrictSpanned, type StrictNode } from "../encoding/json-read.ts";
import { quoteDiagnostic, simpleFoldKey } from "../encoding/text.ts";
import type { ConfigurationProvider } from "./manifest.ts";

/** Marks a results directory with no cycle.json; readers attach it as a cause. */
export const ErrNoCycleRecord: Readonly<Error> = Object.freeze(
  new Error("no cycle.json"),
);

/** Bounds the read of a retained cycle record, in bytes. */
export const MaxCycleRecordBytes = 1 << 20;

/** The retained cycle record version. */
export const CycleRecordVersion = 1n;

/** A decoded `source` value. JSON numbers become doubles. */
export type CycleSourceValue =
  | null
  | boolean
  | number
  | string
  | CycleSourceValue[]
  | { [key: string]: CycleSourceValue };

/** Names the comparison lane and its digest. */
interface CycleControlRecord {
  configuration: string;
  digest: string | null;
}

/**
 * The cycle.json schema. `providers` and `scenarios` name the expected lanes,
 * so a current-only run, which publishes no configurations.json, can still be
 * judged complete from the record alone. A null list or object is absent on
 * the wire, which differs from an empty one.
 */
export interface CycleRecord {
  version: bigint;
  kind: string;
  name: string;
  asset: string;
  digest: string | null;
  source: { [key: string]: CycleSourceValue } | null;
  control: CycleControlRecord | null;
  /** True when the cycle ran with `--skip-controls`; absent on full cycles. */
  controlsSkipped?: boolean;
  /** True when the cycle ran a strict subset of canonical scenarios; absent on 4/4 cycles. */
  scenarioSubset?: boolean;
  providers: ConfigurationProvider[] | null;
  scenarios: string[] | null;
  startedAt: string;
}

type Node = StrictNode;
type JsonObject = Extract<StrictNode, { kind: "object" }>;

interface TagTable<T extends string> {
  readonly exact: ReadonlySet<T>;
  readonly folded: ReadonlyMap<string, T>;
}

function compileTags<T extends string>(tags: readonly T[]): TagTable<T> {
  const exact = new Set<T>(tags);
  const folded = new Map<string, T>();
  for (const tag of tags) folded.set(simpleFoldKey(tag), tag);
  return { exact, folded };
}

function typeError(value: string, type: string, path: string): Error {
  if (path === "")
    return new Error(
      `json: cannot unmarshal ${value} into Go value of type ${type}`,
    );
  // The type diagnostic omits "Go struct field" when the path ends in a numeric index.
  const last = path.slice(path.lastIndexOf(".") + 1);
  const into = /^[0-9]+$/.test(last) ? "" : "Go struct field ";
  return new Error(
    `json: cannot unmarshal ${value} into ${into}CycleRecord.${path} of type ${type}`,
  );
}

const unknownField = (name: string) =>
  new Error(`json: unknown field ${quoteDiagnostic(name)}`);

/** Walks an object's members in encoded order, so the first error in the document wins. */
function members<T extends string>(
  node: JsonObject,
  table: TagTable<T>,
  path: string,
  apply: (tag: T, value: Node, path: string) => void,
): void {
  const entries = node.entries;
  for (let i = 0; i < entries.length; i++) {
    const [name, value] = entries[i]!;
    const tag = table.exact.has(name as T)
      ? (name as T)
      : table.folded.get(simpleFoldKey(name));
    if (tag === undefined) throw unknownField(name);
    apply(tag, value, path === "" ? name : `${path}.${name}`);
  }
}

/** A null value leaves a string field as it was. */
function stringField(node: Node, current: string, path: string): string {
  if (node.kind === "null") return current;
  if (node.kind === "string") return node.value;
  throw typeError(node.kind, "string", path);
}

/** A null value clears a pointer field. */
function nullableString(node: Node, path: string): string | null {
  if (node.kind === "null") return null;
  if (node.kind === "string") return node.value;
  throw typeError(node.kind, "string", path);
}

const int64Pattern = /^-?(?:0|[1-9][0-9]*)$/;

function intField(node: Node, current: bigint, path: string): bigint {
  if (node.kind === "null") return current;
  if (node.kind !== "number") throw typeError(node.kind, "int", path);
  const value = int64Pattern.test(node.text) ? BigInt(node.text) : null;
  if (value === null || value < -(1n << 63n) || value >= 1n << 63n)
    throw typeError(`number ${node.text}`, "int", path);
  return value;
}

function sourceValue(node: Node, path: string): CycleSourceValue {
  if (node.kind === "null") return null;
  if (node.kind === "bool" || node.kind === "string") return node.value;
  if (node.kind === "number") {
    const value = Number(node.text);
    if (!Number.isFinite(value))
      throw typeError(`number ${node.text}`, "float64", path);
    return value;
  }
  if (node.kind === "array") {
    const items = node.items;
    const out: CycleSourceValue[] = [];
    for (let i = 0; i < items.length; i++)
      out.push(sourceValue(items[i]!, `${path}.${i}`));
    return out;
  }
  return sourceObject(node, path);
}

function sourceObject(
  node: JsonObject,
  path: string,
): { [key: string]: CycleSourceValue } {
  const result: { [key: string]: CycleSourceValue } = {};
  const entries = node.entries;
  for (let i = 0; i < entries.length; i++) {
    const [key, value] = entries[i]!;
    const decoded = sourceValue(value, `${path}.${key}`);
    if (key === "__proto__") {
      // A key such as __proto__ must stay an own data property.
      Object.defineProperty(result, key, {
        value: decoded,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else {
      result[key] = decoded;
    }
  }
  return result;
}

function list<T>(
  node: Node,
  path: string,
  sliceType: string,
  element: (item: Node, path: string) => T,
): T[] | null {
  if (node.kind === "null") return null;
  if (node.kind !== "array") throw typeError(node.kind, sliceType, path);
  const items = node.items;
  const out: T[] = [];
  for (let i = 0; i < items.length; i++)
    out.push(element(items[i]!, `${path}.${i}`));
  return out;
}

const providerTags = compileTags([
  "name",
  "requested_model",
  "grader_provider",
  "grader_model",
  "effort",
  "grader_effort",
] as const);

function provider(node: Node, path: string): ConfigurationProvider {
  const result: ConfigurationProvider = { name: "", requestedModel: "" };
  if (node.kind === "null") return result;
  if (node.kind !== "object")
    throw typeError(node.kind, "runs.ConfigurationProvider", path);
  members(node, providerTags, path, (tag, value, field) => {
    if (tag === "name") result.name = stringField(value, result.name, field);
    else if (tag === "requested_model")
      result.requestedModel = stringField(value, result.requestedModel, field);
    else if (tag === "grader_provider")
      result.graderProvider = stringField(value, "", field);
    else if (tag === "grader_model") {
      const grader = stringField(value, result.graderModel ?? "", field);
      if (grader !== "") result.graderModel = grader;
    } else if (tag === "effort") {
      const effort = stringField(value, result.effort ?? "", field);
      if (effort !== "") result.effort = effort;
    } else {
      const graderEffort = stringField(value, result.graderEffort ?? "", field);
      if (graderEffort !== "") result.graderEffort = graderEffort;
    }
  });
  return result;
}

const controlTags = compileTags(["configuration", "digest"] as const);

function control(node: Node, path: string): CycleControlRecord | null {
  if (node.kind === "null") return null;
  if (node.kind !== "object")
    throw typeError(node.kind, "runs.CycleControlRecord", path);
  const result: CycleControlRecord = { configuration: "", digest: null };
  members(node, controlTags, path, (tag, value, field) => {
    if (tag === "configuration")
      result.configuration = stringField(value, result.configuration, field);
    else result.digest = nullableString(value, field);
  });
  return result;
}

function boolField(node: Node, current: boolean, path: string): boolean {
  if (node.kind === "null") return current;
  if (node.kind === "bool") return node.value;
  throw typeError(node.kind, "bool", path);
}

const recordTags = compileTags([
  "version",
  "kind",
  "name",
  "asset",
  "digest",
  "source",
  "control",
  "controls_skipped",
  "scenario_subset",
  "providers",
  "scenarios",
  "started_at",
] as const);

/**
 * Strictly decodes a version 1 cycle record. Duplicate properties, trailing
 * data, unknown fields and values of the wrong type are refused. The first
 * unknown-field or type error in the document wins. The version is judged last. Readers validate identities separately.
 */
export function decodeCycleRecord(data: Uint8Array): CycleRecord {
  // Single pass: top-level folds struct keys while control/providers/source
  // are outside structChildren and use exact-key matching automatically.
  const { root } = parseStrictSpanned(data, { foldCase: true });
  const record: CycleRecord = {
    version: 0n,
    kind: "",
    name: "",
    asset: "",
    digest: null,
    source: null,
    control: null,
    providers: null,
    scenarios: null,
    startedAt: "",
  };
  if (root.kind !== "null" && root.kind !== "object")
    throw typeError(root.kind, "runs.CycleRecord", "");
  if (root.kind === "object")
    members(root, recordTags, "", (tag, value, path) => {
      switch (tag) {
        case "version":
          record.version = intField(value, record.version, path);
          break;
        case "kind":
          record.kind = stringField(value, record.kind, path);
          break;
        case "name":
          record.name = stringField(value, record.name, path);
          break;
        case "asset":
          record.asset = stringField(value, record.asset, path);
          break;
        case "digest":
          record.digest = nullableString(value, path);
          break;
        case "source":
          if (value.kind !== "null" && value.kind !== "object")
            throw typeError(value.kind, "map[string]interface {}", path);
          record.source =
            value.kind === "null" ? null : sourceObject(value, path);
          break;
        case "control":
          record.control = control(value, path);
          break;
        case "controls_skipped": {
          const skipped = boolField(value, false, path);
          if (skipped) record.controlsSkipped = true;
          else delete record.controlsSkipped;
          break;
        }
        case "scenario_subset": {
          const subset = boolField(value, false, path);
          if (subset) record.scenarioSubset = true;
          else delete record.scenarioSubset;
          break;
        }
        case "providers":
          record.providers = list(
            value,
            path,
            "[]runs.ConfigurationProvider",
            provider,
          );
          break;
        case "scenarios":
          record.scenarios = list(value, path, "[]string", (item, at) =>
            stringField(item, "", at),
          );
          break;
        case "started_at":
          record.startedAt = stringField(value, record.startedAt, path);
          break;
      }
    });
  if (record.version !== CycleRecordVersion)
    throw new Error(`version ${record.version}, want ${CycleRecordVersion}`);
  return record;
}
