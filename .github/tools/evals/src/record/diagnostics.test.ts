import assert from "node:assert/strict";
import test from "node:test";
import { parseRecord } from "./evalrecord.ts";

for (const [opening, kind, closing] of [
  ["[one,", "sequence", "]"],
  ["{one:", "map", "}"],
]) {
  test(`negative: earlier flow ${kind} diagnostic precedes later block-map indentation`, () => {
    assert.throws(
      () =>
        parseRecord(
          `settings: ${opening}\nbad\nskills:\n    alpha: {}\n  beta: {}\n`,
        ),
      {
        message:
          `.github/evals/skills.yaml: yaml: Flow ${kind} in block collection must be sufficiently indented and end with a ${closing} ` +
          "Implicit keys need to be on a single line All mapping items must start at the same column",
      },
    );
  });
}
