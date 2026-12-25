import { subjectInputPacketPath } from "../bank/subject-input.ts";
import { decodeValues, type JsonValue } from "../evidence/json-stream.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { parseStrictSpanned, type StrictNode } from "../encoding/json-read.ts";
import { quoteDiagnostic, simpleFoldKey } from "../encoding/text.ts";
import { artifactPrompt } from "../packet/artifact-prompt.ts";
import { bankHasLeadText, bankSubScenarios } from "../packet/bank.ts";
import {
  configurationRoster,
  identifyConfiguration,
  type ConfigurationIdentity,
  type ConfigurationInput,
} from "../packet/identity.ts";
import {
  crossSkillNote,
  renderConfigurationPrompt,
  type Category,
} from "../packet/prompt.ts";
import { skillTarget } from "../packet/target.ts";
import type { PacketInventory, PacketSelection } from "./reader.ts";

export type { PacketInventory, PacketSelection };

/**
 * A captured input as decoded. Its role is any string until validation proves
 * it is one of the roles the identity owner accepts.
 */
interface RetainedPacketInput {
  path: string;
  role: string;
}

/** The decoded wire shape of a captured packet. */
export interface RetainedPacket {
  identity: ConfigurationIdentity;
  inputs: RetainedPacketInput[] | null;
}

const PACKET_TYPE = "packet.ConfigurationPacket";
const CONTEXT_TYPE = "struct { Roster string; Category packet.Category }";
const identityFields = [
  "skill",
  "shared",
  "harness",
  "bank",
  "rubric",
  "scenario",
  "fixture",
] as const;

interface FieldLookup<T extends string> {
  readonly exact: ReadonlySet<T>;
  readonly folded: ReadonlyMap<string, T>;
}

function compileFieldLookup<T extends string>(
  fields: readonly T[],
): FieldLookup<T> {
  const exact = new Set<T>(fields);
  const folded = new Map<string, T>();
  for (const field of fields) folded.set(simpleFoldKey(field), field);
  return { exact, folded };
}

function lookupField<T extends string>(
  table: FieldLookup<T>,
  name: string,
): T | undefined {
  return table.exact.has(name as T)
    ? (name as T)
    : table.folded.get(simpleFoldKey(name));
}

const packetFieldTable = compileFieldLookup(["identity", "inputs"] as const);
const identityFieldTable = compileFieldLookup(identityFields);
const inputFieldTable = compileFieldLookup(["path", "role"] as const);
const contextFieldTable = compileFieldLookup(["Roster", "Category"] as const);
const categoryFieldTable = compileFieldLookup(["Key", "Desc"] as const);

function kindName(kind: string): string {
  return kind === "boolean" ? "bool" : kind;
}

function typeErrorKind(
  kind: string,
  owner: string,
  path: string,
  type: string,
): Error {
  if (path === "")
    return new Error(
      `json: cannot unmarshal ${kindName(kind)} into Go value of type ${type}`,
    );
  // The type diagnostic omits "Go struct field" when the path ends in a numeric index.
  const last = path.slice(path.lastIndexOf(".") + 1);
  const into = /^[0-9]+$/.test(last) ? "" : "Go struct field ";
  return new Error(
    `json: cannot unmarshal ${kindName(kind)} into ${into}${owner}.${path} of type ${type}`,
  );
}

function skipAsciiWs(text: string, pos: number): number {
  while (pos < text.length) {
    const c = text.charCodeAt(pos);
    if (c === 32 || c === 13 || c === 10 || c === 9) pos++;
    else break;
  }
  return pos;
}

/** Reads exactly one value with json.Unmarshal's syntax diagnostics. */
function unmarshalValue(data: Uint8Array): JsonValue {
  const text = decodeByteString(data);
  try {
    const first = decodeValues(text).next();
    if (first.done) throw new SyntaxError("unexpected end of JSON input");
    let pos = skipAsciiWs(text, 0) + first.value.raw.length;
    pos = skipAsciiWs(text, pos);
    if (pos < text.length) {
      const character = String.fromCodePoint(text.codePointAt(pos)!);
      const quoted =
        character === "'"
          ? "\\'"
          : character === '"'
            ? '"'
            : quoteDiagnostic(character).slice(1, -1);
      throw new SyntaxError(
        `invalid character '${quoted}' after top-level value`,
      );
    }
    return first.value;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(
      message === "unexpected EOF" ? "unexpected end of JSON input" : message,
      { cause },
    );
  }
}

/** Assigns a string field; null leaves the previous value in place. */
function assignString(
  value: JsonValue,
  current: string,
  fail: () => Error,
): string {
  if (value.kind === "null") return current;
  if (value.kind !== "string") throw fail();
  return value.value as string;
}

function decodeStrictPacket(value: StrictNode): RetainedPacket {
  const packet: RetainedPacket = {
    identity: {
      skill: "",
      shared: "",
      harness: "",
      bank: "",
      rubric: "",
      scenario: "",
      fixture: "",
    },
    inputs: null,
  };
  if (value.kind === "null") return packet;
  if (value.kind !== "object")
    throw typeErrorKind(value.kind, "", "", PACKET_TYPE);
  const unknown = (name: string) =>
    new Error(`json: unknown field ${quoteDiagnostic(name)}`);
  let backing: RetainedPacketInput[] = [];
  for (let i = 0; i < value.entries.length; i++) {
    const [name, member] = value.entries[i]!;
    const field = lookupField(packetFieldTable, name);
    if (field === undefined) throw unknown(name);
    if (field === "identity") {
      if (member.kind === "null") continue;
      if (member.kind !== "object")
        throw typeErrorKind(
          member.kind,
          "ConfigurationPacket",
          name,
          "packet.ConfigurationIdentity",
        );
      for (let j = 0; j < member.entries.length; j++) {
        const [key, item] = member.entries[j]!;
        const target = lookupField(identityFieldTable, key);
        if (target === undefined) throw unknown(key);
        if (item.kind === "null") continue;
        if (item.kind !== "string")
          throw typeErrorKind(
            item.kind,
            "ConfigurationPacket",
            `${name}.${key}`,
            "string",
          );
        packet.identity[target] = item.value;
      }
      continue;
    }
    if (member.kind === "null") {
      backing = [];
      packet.inputs = null;
      continue;
    }
    if (member.kind !== "array")
      throw typeErrorKind(
        member.kind,
        "ConfigurationPacket",
        name,
        "[]packet.ConfigurationInput",
      );
    const items = member.items;
    if (items.length === 0) backing = [];
    for (let index = 0; index < items.length; index++) {
      const element = items[index]!;
      const input = backing[index] ?? { path: "", role: "" };
      backing[index] = input;
      if (element.kind === "null") continue;
      if (element.kind !== "object")
        throw typeErrorKind(
          element.kind,
          "ConfigurationPacket",
          `${name}.${index}`,
          "packet.ConfigurationInput",
        );
      for (let j = 0; j < element.entries.length; j++) {
        const [key, item] = element.entries[j]!;
        const target = lookupField(inputFieldTable, key);
        if (target === undefined) throw unknown(key);
        if (item.kind === "null") continue;
        if (item.kind !== "string")
          throw typeErrorKind(
            item.kind,
            "ConfigurationPacket",
            `${name}.${index}.${key}`,
            "string",
          );
        input[target] = item.value;
      }
    }
    packet.inputs = backing
      .slice(0, items.length)
      .map((input) => ({ ...input }));
  }
  return packet;
}

/**
 * Decodes a packet value and reports the first error in encoded order. A
 * repeated `inputs` field reuses elements from earlier occurrences. Only
 * `null` or `[]` releases them. `strict` also rejects unknown fields.
 */
function decodePacket(value: JsonValue, strict: boolean): RetainedPacket {
  const packet: RetainedPacket = {
    identity: {
      skill: "",
      shared: "",
      harness: "",
      bank: "",
      rubric: "",
      scenario: "",
      fixture: "",
    },
    inputs: null,
  };
  if (value.kind === "null") return packet;
  if (value.kind !== "object")
    throw typeErrorKind(value.kind, "", "", PACKET_TYPE);
  const unknown = (name: string) =>
    new Error(`json: unknown field ${quoteDiagnostic(name)}`);
  let backing: RetainedPacketInput[] = [];
  for (const [name, member] of value.members!) {
    const field = lookupField(packetFieldTable, name);
    if (field === undefined) {
      if (strict) throw unknown(name);
      continue;
    }
    if (field === "identity") {
      if (member.kind === "null") continue;
      if (member.kind !== "object")
        throw typeErrorKind(
          member.kind,
          "ConfigurationPacket",
          name,
          "packet.ConfigurationIdentity",
        );
      for (const [key, item] of member.members!) {
        const target = lookupField(identityFieldTable, key);
        if (target === undefined) {
          if (strict) throw unknown(key);
          continue;
        }
        packet.identity[target] = assignString(
          item,
          packet.identity[target],
          () =>
            typeErrorKind(
              item.kind,
              "ConfigurationPacket",
              `${name}.${key}`,
              "string",
            ),
        );
      }
      continue;
    }
    if (member.kind === "null") {
      backing = [];
      packet.inputs = null;
      continue;
    }
    if (member.kind !== "array")
      throw typeErrorKind(
        member.kind,
        "ConfigurationPacket",
        name,
        "[]packet.ConfigurationInput",
      );
    const elements = member.elements!;
    if (elements.length === 0) backing = [];
    for (let index = 0; index < elements.length; index++) {
      const element = elements[index]!;
      const input = backing[index] ?? { path: "", role: "" };
      backing[index] = input;
      if (element.kind === "null") continue;
      if (element.kind !== "object")
        throw typeErrorKind(
          element.kind,
          "ConfigurationPacket",
          `${name}.${index}`,
          "packet.ConfigurationInput",
        );
      for (const [key, item] of element.members!) {
        const target = lookupField(inputFieldTable, key);
        if (target === undefined) {
          if (strict) throw unknown(key);
          continue;
        }
        input[target] = assignString(item, input[target], () =>
          typeErrorKind(
            item.kind,
            "ConfigurationPacket",
            `${name}.${index}.${key}`,
            "string",
          ),
        );
      }
    }
    packet.inputs = backing
      .slice(0, elements.length)
      .map((input) => ({ ...input }));
  }
  return packet;
}

/**
 * Strictly decodes a captured packet: duplicate properties (case-folded for
 * the packet's own fields, exact within `identity` and each input), unknown
 * fields, wrong types and any second value are refused. The duplicate guard
 * rejects a second value before field validation.
 */
export function decodeRetainedPacket(raw: Uint8Array): RetainedPacket {
  // Single pass: top-level folds struct keys while identity and inputs are
  // outside structChildren and enforce exact duplicate detection automatically.
  const { root } = parseStrictSpanned(raw, { foldCase: true });
  return decodeStrictPacket(root);
}

/**
 * The identity digests two runs must share to be compared. The skill digest is
 * left out on purpose: a changed skill is what a comparison between runs
 * measures, so it never makes a pair incompatible.
 */
export type ComparableIdentity = Pick<
  ConfigurationIdentity,
  "shared" | "harness" | "bank" | "rubric" | "scenario" | "fixture"
>;

export const comparableIdentityFields: readonly (keyof ComparableIdentity)[] = [
  "shared",
  "harness",
  "bank",
  "rubric",
  "scenario",
  "fixture",
];

/** Reports whether two identities agree on every comparable field. */
export function sameComparableIdentity(
  a: ComparableIdentity,
  b: ComparableIdentity,
): boolean {
  return comparableIdentityFields.every((field) => a[field] === b[field]);
}

type Interpretation =
  { ok: true; packet: RetainedPacket } | { ok: false; error: unknown };

const interpretations = new WeakMap<Uint8Array, Interpretation>();

/**
 * Interprets a captured packet that the manifest decode already validated. A
 * missing or empty payload is a fresh empty packet, not an error. Any other
 * buffer is decoded once: the result, or the error it threw, is shared by
 * every later call with the same buffer object, so callers must not mutate the
 * returned packet or the buffer.
 */
export function interpretRetainedPacket(
  raw: Uint8Array | null | undefined,
): RetainedPacket {
  if (raw === null || raw === undefined || raw.length === 0)
    return {
      identity: {
        skill: "",
        shared: "",
        harness: "",
        bank: "",
        rubric: "",
        scenario: "",
        fixture: "",
      },
      inputs: null,
    };
  let interpretation = interpretations.get(raw);
  if (interpretation === undefined) {
    try {
      interpretation = { ok: true, packet: decodeRetainedPacket(raw) };
    } catch (error) {
      interpretation = { ok: false, error };
    }
    interpretations.set(raw, interpretation);
  }
  if (!interpretation.ok) throw interpretation.error;
  return interpretation.packet;
}

/** Strictly decodes the captured packet inventory. */
export function inspectRetainedPacket(raw: Uint8Array): PacketInventory {
  const packet = decodeRetainedPacket(raw);
  const paths = (packet.inputs ?? []).map((input) => input.path);
  return {
    skill: packet.identity.skill,
    bank: packet.identity.bank,
    rubric: packet.identity.rubric,
    harness: packet.identity.harness,
    shared: packet.identity.shared,
    scenario: packet.identity.scenario,
    fixture: packet.identity.fixture,
    paths: paths.length === 0 ? null : paths,
  };
}

/**
 * Decodes the saved fixture context as json.Unmarshal does: unknown fields
 * are ignored, a repeated field takes its last value, and the first type
 * error in encoded order is reported even when a later value would fit.
 */
function decodeContext(data: Uint8Array): {
  roster: string;
  category: Category;
} {
  const context = { roster: "", category: { key: "", desc: "" } };
  const value = unmarshalValue(data);
  if (value.kind === "null") return context;
  if (value.kind !== "object")
    throw typeErrorKind(value.kind, "", "", CONTEXT_TYPE);
  for (const [name, member] of value.members!) {
    const field = lookupField(contextFieldTable, name);
    if (field === "Roster") {
      context.roster = assignString(member, context.roster, () =>
        typeErrorKind(member.kind, "", name, "string"),
      );
    } else if (field === "Category") {
      if (member.kind === "null") continue;
      if (member.kind !== "object")
        throw typeErrorKind(member.kind, "", name, "packet.Category");
      for (const [key, item] of member.members!) {
        const target = lookupField(categoryFieldTable, key);
        if (target === undefined) continue;
        const property = target === "Key" ? "key" : "desc";
        context.category[property] = assignString(
          item,
          context.category[property],
          () => typeErrorKind(item.kind, "", `${name}.${key}`, "string"),
        );
      }
    }
  }
  return context;
}

function expectedRole(path: string, owns: (path: string) => boolean): string {
  switch (path) {
    case "_eval/bank.md":
    case subjectInputPacketPath:
      return "bank";
    case "_eval/rubric.md":
      return "rubric";
    case "_eval/runner.md":
      return "harness";
    case "_eval/context.json":
      return "fixture";
  }
  if (path.startsWith("_eval/") || path === "prompt.md")
    throw new Error("unexpected packet input");
  return owns(path) ? "skill" : "shared";
}

/**
 * Checks captured ownership and agreement with retained bytes. `incomplete`
 * tolerates missing inputs for reports and skips the identity check, but an
 * available context must still parse. A missing context also ends validation
 * after the identity check.
 */
export function validateRetainedPacket(
  selection: PacketSelection,
  raw: Uint8Array,
  data: ReadonlyMap<string, Uint8Array> | null,
  incomplete: boolean,
): void {
  const packet = decodePacket(unmarshalValue(raw), false);
  const files = data ?? new Map<string, Uint8Array>();
  const target = skillTarget(selection.asset);
  const configuration = selection.configuration;
  const scenario = selection.scenario;
  const inputs = packet.inputs ?? [];
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  for (const input of inputs) {
    seen.add(input.path);
    const role = expectedRole(input.path, (path) => target.owns(path));
    if (
      input.role !== role ||
      (configuration === "without_skill" && input.role === "skill")
    )
      throw new Error("mixed packet input ownership");
    counts.set(input.role, (counts.get(input.role) ?? 0) + 1);
  }
  if (
    (["bank", "rubric", "harness", "fixture"] as const).some(
      (role) =>
        counts.get(role) !==
        (role === "bank" && seen.has(subjectInputPacketPath) ? 2 : 1),
    ) ||
    !seen.has("_eval/bank.md") ||
    (configuration !== "without_skill" && !seen.has(target.asset))
  )
    throw new Error("incomplete packet inventory");

  // Every role is now one the identity owner accepts.
  const owned = inputs as ConfigurationInput[];
  if (!incomplete) {
    const identity = identifyConfiguration(files, owned, scenario);
    if (
      identityFields.some((field) => identity[field] !== packet.identity[field])
    )
      throw new Error("copied input identity mismatch");
  }

  const contextData = files.get("_eval/context.json");
  if (contextData === undefined) return;
  const context = decodeContext(contextData);
  if (incomplete) return;
  if (configurationRoster(context.roster, selection.asset) !== context.roster)
    throw new Error("saved sibling roster contains target guidance");
  if (context.category.key !== scenario)
    throw new Error("scenario context mismatch");
  const prompt = files.get("prompt.md");
  if (prompt === undefined) throw new Error("packet prompt missing");
  const bank = files.get("_eval/bank.md") ?? new Uint8Array(0);
  let expected = renderConfigurationPrompt(
    selection.asset,
    target.asset,
    "_eval/bank.md",
    "_eval/rubric.md",
    "_eval/runner.md",
    configuration,
    context.category,
    context.roster,
    bankSubScenarios(bank, scenario),
    bankHasLeadText(bank, scenario),
  );
  expected = artifactPrompt(expected, bank, scenario);
  expected += crossSkillNote(inputs.map((input) => input.path));
  // Bank titles keep invalid UTF-8 as markers, so compare the encoded bytes.
  const expectedBytes = Buffer.from(encodeByteString(expected));
  if (!expectedBytes.equals(prompt)) throw new Error("packet prompt mismatch");
}
