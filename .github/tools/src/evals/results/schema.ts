import { decodeByteString } from "../encoding/byte-string.ts";
import { indentJson } from "../encoding/json-indent.ts";
import { marshal } from "../encoding/json-write.ts";
import { sortBytes, trimSpace } from "../encoding/text.ts";
import { CriterionBases, maxRules, RuleKinds } from "./criterion-evidence.ts";
import type { AssetKind } from "./kind.ts";
import { Recommendations, criteriaForAsset } from "./scorecard.ts";

/** Names the identity values a packet prompt pins. ok is false without an asset and a scenario. */
export interface PromptIdentity {
  asset: string;
  scenario: string;
  configuration: string;
  ok: boolean;
}

const assetMarker = 'asset must be exactly "';
const scenarioPrefix = "Scenario heading: ";
const configurationSuffix = " Report this exact configuration.";
const configurationPrefix = "Configuration: ";

/** Reads pinned asset, scenario, and configuration values from a packet prompt. */
export function promptIdentity(prompt: Uint8Array | string): PromptIdentity {
  let asset = "";
  let scenario = "";
  let configuration = "with_skill";
  const text = typeof prompt === "string" ? prompt : decodeByteString(prompt);
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r+$/, "");
    const marker = line.indexOf(assetMarker);
    if (marker >= 0 && asset === "") {
      const rest = line.slice(marker + assetMarker.length);
      const quote = rest.indexOf('"');
      asset = quote >= 0 ? rest.slice(0, quote) : rest;
    } else if (line.startsWith(scenarioPrefix) && scenario === "") {
      scenario = trimSpace(line.slice(scenarioPrefix.length));
    } else if (line.endsWith(configurationSuffix)) {
      const rest = line.slice(0, line.length - configurationSuffix.length);
      if (rest.startsWith(configurationPrefix)) {
        let name = rest.slice(configurationPrefix.length);
        if (name.endsWith(".")) name = name.slice(0, -1);
        if (
          name === "with_skill" ||
          name === "without_skill" ||
          name === "old_skill"
        )
          configuration = name;
      }
    }
  }
  return {
    asset,
    scenario,
    configuration,
    ok: asset !== "" && scenario !== "",
  };
}

/** A schema node whose keys are sorted when written. */
export type SchemaNode = { [key: string]: unknown };

/** Builds a closed object schema. */
export function objectSchema(
  properties: SchemaNode,
  required: readonly string[],
): SchemaNode {
  return {
    type: "object",
    properties,
    required: [...required],
    additionalProperties: false,
  };
}

/** Builds a string schema that admits exactly one value. */
export function constantSchema(value: string): SchemaNode {
  return { type: "string", enum: [value] };
}

/**
 * Reports whether OpenAI strict structured output accepts `value` as a string
 * literal. It refuses a literal that contains a double quote or a newline
 * (`invalid_json_schema`), which fails the whole Codex turn.
 */
export function strictLiteral(value: string): boolean {
  return !/["\n\r]/.test(value);
}

/** Builds the integer schema shared by every rubric criterion. */
export function scoreProperties(kind: AssetKind): {
  properties: SchemaNode;
  criteria: readonly string[];
} {
  const criteria = criteriaForAsset(kind);
  const properties: SchemaNode = {};
  for (const criterion of criteria)
    properties[criterion] = { type: "integer", minimum: 0, maximum: 5 };
  return { properties, criteria };
}

/**
 * Prints a schema with two-space indentation, one space
 * after each colon, empty objects and arrays on one line, no trailing newline.
 */
export function marshalSchema(schema: SchemaNode): Buffer {
  return Buffer.from(indentJson(marshal(schema)), "utf8");
}

function criterionEvidenceSchema(
  criteria: readonly string[],
  nonblank: SchemaNode,
): SchemaNode {
  const observation = objectSchema(
    {
      case: nonblank,
      turn: { type: "integer", minimum: 1 },
      source: nonblank,
      quote: nonblank,
    },
    ["case", "turn", "source", "quote"],
  );
  const rule = objectSchema(
    {
      kind: { type: "string", enum: RuleKinds },
      source: nonblank,
      quote: nonblank,
    },
    ["kind", "source", "quote"],
  );
  const entry = objectSchema(
    {
      basis: { type: "string", enum: CriterionBases },
      reason: nonblank,
      observation,
      rules: { type: "array", minItems: 1, maxItems: maxRules, items: rule },
    },
    ["basis", "reason", "observation", "rules"],
  );
  return objectSchema(
    Object.fromEntries(criteria.map((name) => [name, entry])),
    criteria,
  );
}

/**
 * Constrains scorecard structure and pinned identity values. Only callers
 * requesting criterion evidence require the new live reply field. A null inventory
 * leaves assertions open; a map pins each id to its text, and an empty map
 * admits no assertions. A text that strict structured output cannot hold as a
 * literal is left a free nonblank string, so bank wording never decides whether
 * the Codex lane runs. The strict card validator still enforces that each id
 * occurs exactly once, and for a matching id the engine takes the bank's text instead of comparing it.
 */
export function runScorecardSchema(
  provider: string,
  asset: string,
  scenario: string,
  configuration: string,
  kind: AssetKind,
  inventory: ReadonlyMap<string, string> | null,
  requireCriterionEvidence = false,
): Buffer {
  const nonblank: SchemaNode = { type: "string", minLength: 1, pattern: "\\S" };
  const strs: SchemaNode = { type: "array", items: nonblank };
  const { properties: scoreProps, criteria } = scoreProperties(kind);
  const assertion = (id: SchemaNode, text: SchemaNode): SchemaNode =>
    objectSchema(
      {
        id,
        text,
        passed: { type: "boolean" },
        evidence: nonblank,
      },
      ["id", "text", "passed", "evidence"],
    );
  const assertions: SchemaNode = {
    type: "array",
    items: assertion(nonblank, nonblank),
  };
  if (inventory !== null) {
    const ids = sortBytes([...inventory.keys()]);
    assertions["minItems"] = ids.length;
    assertions["maxItems"] = ids.length;
    if (ids.length > 0)
      assertions["items"] = {
        anyOf: ids.map((id) => {
          const text = inventory.get(id)!;
          return assertion(
            constantSchema(id),
            strictLiteral(text) ? constantSchema(text) : nonblank,
          );
        }),
      };
  }
  const properties: SchemaNode = {
    provider: constantSchema(provider),
    model: nonblank,
    asset: constantSchema(asset),
    scenario: constantSchema(scenario),
    configuration: constantSchema(configuration),
    scores: objectSchema(scoreProps, criteria),
    evidence: nonblank,
    highest_risk: nonblank,
    top_fix: nonblank,
    recommendation: { type: "string", enum: [...Recommendations] },
    assertions,
    claims: {
      type: "array",
      items: objectSchema(
        {
          text: nonblank,
          verified: { type: "boolean" },
          evidence: nonblank,
        },
        ["text", "verified", "evidence"],
      ),
    },
    bank_feedback: objectSchema(
      {
        could_pass_wrong_output: strs,
        uncovered_outcomes: strs,
        unverifiable_assertions: strs,
      },
      [
        "could_pass_wrong_output",
        "uncovered_outcomes",
        "unverifiable_assertions",
      ],
    ),
  };
  if (requireCriterionEvidence)
    properties.criterion_evidence = criterionEvidenceSchema(criteria, nonblank);
  return marshalSchema(
    objectSchema(properties, sortBytes(Object.keys(properties))),
  );
}
