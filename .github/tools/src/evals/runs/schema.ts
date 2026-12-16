import {
  entriesInSourceOrder,
  isJSONNumber,
  parseStrict,
  rejectDuplicateProperties,
  type JSONValue,
} from "../encoding/json-read.ts";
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
export interface CycleControlRecord {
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

type Node = JSONValue;
type JsonObject = { [key: string]: JSONValue };

function kindOf(node: Node): string {
  if (node === null) return "null";
  if (typeof node === "boolean") return "bool";
  if (typeof node === "string") return "string";
  if (isJSONNumber(node)) return "number";
  return Array.isArray(node) ? "array" : "object";
}

const isObject = (node: Node): node is JsonObject => kindOf(node) === "object";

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

/** Matches a JSON name to a field tag exactly or by simple case folding. */
function fieldTag(tags: readonly string[], name: string): string | undefined {
  const folded = simpleFoldKey(name);
  return tags.find((tag) => tag === name || simpleFoldKey(tag) === folded);
}

/** Walks an object's members in encoded order, so the first error in the document wins. */
function members(
  node: JsonObject,
  tags: readonly string[],
  path: string,
  apply: (tag: string, value: Node, path: string) => void,
): void {
  for (const [name, value] of entriesInSourceOrder(node)) {
    const tag = fieldTag(tags, name);
    if (tag === undefined) throw unknownField(name);
    apply(tag, value, path === "" ? name : `${path}.${name}`);
  }
}

/** A null value leaves a string field as it was. */
function stringField(node: Node, current: string, path: string): string {
  if (node === null) return current;
  if (typeof node === "string") return node;
  throw typeError(kindOf(node), "string", path);
}

/** A null value clears a pointer field. */
function nullableString(node: Node, path: string): string | null {
  if (node === null || typeof node === "string") return node;
  throw typeError(kindOf(node), "string", path);
}

const int64Pattern = /^-?(?:0|[1-9][0-9]*)$/;

function intField(node: Node, current: bigint, path: string): bigint {
  if (node === null) return current;
  if (!isJSONNumber(node)) throw typeError(kindOf(node), "int", path);
  const value = int64Pattern.test(node.text) ? BigInt(node.text) : null;
  if (value === null || value < -(1n << 63n) || value >= 1n << 63n)
    throw typeError(`number ${node.text}`, "int", path);
  return value;
}

function sourceValue(node: Node, path: string): CycleSourceValue {
  if (node === null || typeof node === "boolean" || typeof node === "string")
    return node;
  if (isJSONNumber(node)) {
    const value = Number(node.text);
    if (!Number.isFinite(value))
      throw typeError(`number ${node.text}`, "float64", path);
    return value;
  }
  if (Array.isArray(node))
    return node.map((item, index) => sourceValue(item, `${path}.${index}`));
  return sourceObject(node, path);
}

function sourceObject(
  node: JsonObject,
  path: string,
): { [key: string]: CycleSourceValue } {
  const result: { [key: string]: CycleSourceValue } = {};
  for (const [key, value] of entriesInSourceOrder(node))
    // A key such as __proto__ must stay an own data property.
    Object.defineProperty(result, key, {
      value: sourceValue(value, `${path}.${key}`),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  return result;
}

function list<T>(
  node: Node,
  path: string,
  sliceType: string,
  element: (item: Node, path: string) => T,
): T[] | null {
  if (node === null) return null;
  if (!Array.isArray(node)) throw typeError(kindOf(node), sliceType, path);
  return node.map((item, index) => element(item, `${path}.${index}`));
}

function provider(node: Node, path: string): ConfigurationProvider {
  const result: ConfigurationProvider = { name: "", requestedModel: "" };
  if (node === null) return result;
  if (!isObject(node))
    throw typeError(kindOf(node), "runs.ConfigurationProvider", path);
  members(
    node,
    [
      "name",
      "requested_model",
      "grader_provider",
      "grader_model",
      "effort",
      "grader_effort",
    ],
    path,
    (tag, value, field) => {
      if (tag === "name") result.name = stringField(value, result.name, field);
      else if (tag === "requested_model")
        result.requestedModel = stringField(
          value,
          result.requestedModel,
          field,
        );
      else if (tag === "grader_provider")
        result.graderProvider = stringField(value, "", field);
      else if (tag === "grader_model") {
        const grader = stringField(value, result.graderModel ?? "", field);
        if (grader !== "") result.graderModel = grader;
      } else if (tag === "effort") {
        const effort = stringField(value, result.effort ?? "", field);
        if (effort !== "") result.effort = effort;
      } else {
        const graderEffort = stringField(
          value,
          result.graderEffort ?? "",
          field,
        );
        if (graderEffort !== "") result.graderEffort = graderEffort;
      }
    },
  );
  return result;
}

function control(node: Node, path: string): CycleControlRecord | null {
  if (node === null) return null;
  if (!isObject(node))
    throw typeError(kindOf(node), "runs.CycleControlRecord", path);
  const result: CycleControlRecord = { configuration: "", digest: null };
  members(node, ["configuration", "digest"], path, (tag, value, field) => {
    if (tag === "configuration")
      result.configuration = stringField(value, result.configuration, field);
    else result.digest = nullableString(value, field);
  });
  return result;
}

function boolField(node: Node, current: boolean, path: string): boolean {
  if (node === null) return current;
  if (typeof node === "boolean") return node;
  throw typeError(kindOf(node), "bool", path);
}

const recordTags = [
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
] as const;

/**
 * Strictly decodes a version 1 cycle record. Duplicate properties, trailing
 * data, unknown fields and values of the wrong type are refused. The first
 * unknown-field or type error in the document wins. The version is judged last. Readers validate identities separately.
 */
export function decodeCycleRecord(data: Uint8Array): CycleRecord {
  const duplicate = rejectDuplicateProperties(data);
  if (duplicate !== null) throw new Error(duplicate);
  // The pass above owns the case-folded duplicate and syntax diagnostics; this
  // parse of input it accepted only builds the tree.
  const root = parseStrict(data, { foldCase: false });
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
  if (root !== null && !isObject(root))
    throw typeError(kindOf(root), "runs.CycleRecord", "");
  if (root !== null)
    members(root, recordTags, "", (tag, value, path) => {
      switch (tag as (typeof recordTags)[number]) {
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
          if (value !== null && !isObject(value))
            throw typeError(kindOf(value), "map[string]interface {}", path);
          record.source = value === null ? null : sourceObject(value, path);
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
