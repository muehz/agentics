import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { canonicalTmpdir } from "../../compare/testing/tmp.ts";
import { RUBRIC_FILE } from "../../packet/target.ts";
import test from "node:test";
import {
  fixtureCases,
  prepareFixtureCase,
  normalizeRoots,
} from "../../packet/fixtures/fixture-repo.ts";
import {
  child,
  depthConfigurations,
  golden,
  goldenTree,
  tree,
} from "./testing/packet.ts";

for (const configuration of depthConfigurations.slice(0, 2))
  test(`child positive depth bridge and depth one reach real ${configuration || "legacy"} builder`, async (t) => {
    const base = fs.mkdtempSync(
      path.join(canonicalTmpdir(), "agentics-cli-depth-"),
    );
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const row = fixtureCases.find(
      (row) =>
        row.name ===
        (configuration
          ? `controlled-${configuration}`
          : "legacy-docs-happy-d2"),
    )!;
    const roots = prepareFixtureCase(base, row);
    const result = await child([
      ...roots.argv,
      "--depth",
      "9223372036854775807",
    ]);
    assert.equal(result.exitCode, 0, result.stderr.toString());
    assert.equal(result.stderr.length, 0);
    let expected = fs.readFileSync(path.join(golden, row.name, "stdout.txt"));
    const expectedTree = goldenTree(row.name);
    if (!configuration) {
      expected = Buffer.from(
        expected
          .toString("latin1")
          .replace(
            /^prompt\.md\n/,
            "prompt.md\n_eval/bank.md\n_eval/rubric.md\n",
          )
          .replace(
            /\((\d+) files\)\n$/,
            (_, count) => `(${Number(count) + 2} files)\n`,
          ),
        "latin1",
      );
      expectedTree["_eval/bank.md"] =
        expectedTree[`evals/skills/${row.skill}.md`]!;
      expectedTree["_eval/rubric.md"] = expectedTree[RUBRIC_FILE]!;
    }
    assert.deepEqual(normalizeRoots(result.stdout, roots), expected);
    assert.deepEqual(tree(roots.out), expectedTree);
    const shallow = path.join(base, "shallow");
    const depthOne = await child([
      ...roots.argv,
      "--out",
      shallow,
      "--depth",
      "1",
    ]);
    assert.equal(depthOne.exitCode, 0, depthOne.stderr.toString());
    assert.equal(depthOne.stderr.length, 0);
    assert.equal(
      fs.existsSync(path.join(shallow, "skills/docs/references/second.md")),
      false,
    );
    if (configuration !== "without_skill")
      assert.equal(
        fs.existsSync(path.join(shallow, "skills/docs/references/first.md")),
        true,
      );
  });
