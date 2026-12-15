import type { Case } from "../evidence/bindings.ts";
import type { AssetKind } from "./kind.ts";
import { Recommendations } from "./scorecard.ts";
import {
  constantSchema,
  marshalSchema,
  objectSchema,
  scoreProperties,
  strictLiteral,
  type SchemaNode,
} from "./schema.ts";

/** Constrains observed assertion inventory and citation structure. */
export function observationGraderSchema(
  c: Case,
  provider: string,
  configuration: string,
  kind: AssetKind,
): Buffer {
  const text: SchemaNode = { type: "string" };
  const turns = c.turns ?? [];
  const turn: SchemaNode = {
    type: "integer",
    minimum: 1,
    maximum: turns.length,
  };
  const nonblank: SchemaNode = { type: "string", minLength: 1, pattern: "\\S" };
  const action = objectSchema(
    { turn, event: { type: "integer", minimum: 1 } },
    ["turn", "event"],
  );
  const citation = objectSchema(
    {
      turn,
      quote: nonblank,
      reason: nonblank,
      actions: { type: "array", items: action },
    },
    ["turn", "quote", "reason", "actions"],
  );
  const { properties: scoreProps, criteria } = scoreProperties(kind);
  const assertions = c.assertions ?? [];
  const alternatives = assertions.map((assertion) =>
    objectSchema(
      {
        id: constantSchema(assertion.id),
        // Strict structured output refuses some literals;
        // for a matching id the engine takes the bank's text.
        text: strictLiteral(assertion.text)
          ? constantSchema(assertion.text)
          : nonblank,
        passed: { type: "boolean" },
        evidence: citation,
      },
      ["id", "text", "passed", "evidence"],
    ),
  );
  const properties: SchemaNode = {
    bank_feedback: objectSchema(
      {
        could_pass_wrong_output: { type: "array", items: text },
        uncovered_outcomes: { type: "array", items: text },
        unverifiable_assertions: { type: "array", items: text },
      },
      [
        "could_pass_wrong_output",
        "uncovered_outcomes",
        "unverifiable_assertions",
      ],
    ),
    provider: constantSchema(provider),
    model: text,
    asset: constantSchema(c.asset),
    scenario: constantSchema(c.scenario),
    configuration: constantSchema(configuration),
    scores: objectSchema(scoreProps, criteria),
    evidence: text,
    highest_risk: text,
    top_fix: text,
    recommendation: { type: "string", enum: [...Recommendations] },
    assertions: {
      type: "array",
      minItems: assertions.length,
      maxItems: assertions.length,
      items: { anyOf: alternatives },
    },
    claims: {
      type: "array",
      items: objectSchema(
        { text, verified: { type: "boolean" }, evidence: citation },
        ["text", "verified", "evidence"],
      ),
    },
  };
  return marshalSchema(
    objectSchema(properties, [
      "provider",
      "model",
      "asset",
      "scenario",
      "configuration",
      "scores",
      "evidence",
      "highest_risk",
      "top_fix",
      "recommendation",
      "assertions",
      "claims",
      "bank_feedback",
    ]),
  );
}
