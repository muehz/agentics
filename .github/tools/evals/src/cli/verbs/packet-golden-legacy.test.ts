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
import { child, golden, goldenTree, tree } from "./testing/packet.ts";

for (const row of fixtureCases.slice(0, 3))
  test(`${row.exit ? "negative: " : ""}child packet golden ${row.name}`, async (t) => {
    const base = fs.mkdtempSync(
      path.join(canonicalTmpdir(), "agentics-cli-packet-"),
    );
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const roots = prepareFixtureCase(base, row);
    const result = await child(roots.argv);
    assert.equal(result.exitCode, row.exit, result.stderr.toString());
    let expected = fs.readFileSync(path.join(golden, row.name, "stdout.txt"));
    const expectedTree = goldenTree(row.name);
    if (!row.exit && !("configuration" in row)) {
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
    const actual = row.exit
      ? Buffer.concat([
          result.stdout,
          Buffer.from("\n--- stderr ---\n"),
          result.stderr,
        ])
      : result.stdout;
    assert.deepEqual(normalizeRoots(actual, roots), expected);
    if (!row.exit) assert.equal(result.stderr.length, 0);
    assert.deepEqual(tree(roots.out), expectedTree);
  });
