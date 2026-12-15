import assert from "node:assert/strict";
import test from "node:test";
import { compareObservations, type Observation } from "./diff.ts";
import { normalizeText } from "./normalize.ts";

const roots = [
  String.raw`C:\Users\runner.test\[agentics](s2)+\go-root`,
  String.raw`C:\Users\runner.test\[agentics](s2)+\ts-root`,
] as const;

function errorLine(root: string, leaf = "missing"): string {
  return `${JSON.stringify({ error: `open ${root}\\${leaf}\\skills: path not found` })}\n`;
}

function observation(root: string, stdout: string): Observation {
  return {
    root,
    exitCode: 2,
    stdout: Buffer.from(stdout),
    stderr: Buffer.alloc(0),
    files: new Map(),
  };
}

test("negative: JSON-escaped Windows sandbox roots are masked literally", () => {
  const expected = errorLine("<ROOT>");
  for (const root of roots) {
    assert.equal(
      normalizeText(errorLine(root), { root }),
      expected,
      "JSON-escaped Windows sandbox root leaked",
    );
  }
});

test("negative: observations ignore only their JSON-escaped sandbox root", () => {
  assert.deepEqual(
    compareObservations(
      observation(roots[0], errorLine(roots[0])),
      observation(roots[1], errorLine(roots[1])),
    ),
    [],
    "JSON-escaped sandbox roots produced a false DIFF",
  );
});

test("JSON root normalization preserves spacing and unrelated path bytes", () => {
  const root = roots[0];
  const original = observation(root, errorLine(root));
  const spaced = observation(root, errorLine(root).replace(':"', ': "'));
  assert.match(
    compareObservations(original, spaced).join("\n"),
    /stdout differs at byte/,
  );
  assert.match(
    compareObservations(
      original,
      observation(root, errorLine(root, "different")),
    ).join("\n"),
    /stdout differs at byte/,
  );
  const similarPath = root.replace("[agentics](s2)+", "agentics-s2");
  const unrelated = errorLine(similarPath);
  assert.equal(normalizeText(unrelated, { root }), unrelated);
});
