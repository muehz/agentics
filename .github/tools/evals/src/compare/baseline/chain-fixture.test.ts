import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkBank } from "../../rules/banks.ts";
import { createSandbox, type Sandbox } from "../fixture.ts";
import { chainSkills, writeChainFixture } from "./chain-fixture.ts";

/*
Mutation proof (each change made, the named test seen red, then restored):
file | mutation | test that fails | distinctive message
chain-fixture.ts | the intent tolerated file is not written | the written chain banks pass the bank check that runs before every cycle | eval-bank-inventory-partial
chain-fixture.ts | the edge criterion line dropped | the written chain banks pass the bank check that runs before every cycle | eval-bank-scenario-criterion
*/

// Every cycle the baseline runs checks its bank first and launches nothing
// when the check fails, so a fixture bank a rule refuses would only show up
// later as a run that never started.

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const tolerated = ".github/evals/skills/intent.tolerated.tsv";
let sandbox: Sandbox;

before(() => {
  sandbox = createSandbox();
  writeChainFixture({ sandbox, repoRoot });
});
after(() => sandbox?.dispose());

test("the written chain banks pass the bank check that runs before every cycle", () => {
  for (const skill of chainSkills)
    assert.deepEqual(checkBank(sandbox.root, skill), [], skill);
});

test("negative: without its tolerated file the intent bank reports the partial inventory", () => {
  const kept = sandbox.read(tolerated);
  sandbox.remove(tolerated);
  try {
    assert.deepEqual(checkBank(sandbox.root, "intent"), [
      {
        rule: "eval-bank-inventory-partial",
        path: ".github/evals/skills/intent.md",
        message:
          "category 'happy' sub-scenario '(lead)' has no assertion, but the category declares an inventory",
      },
      {
        rule: "eval-bank-inventory-partial",
        path: ".github/evals/skills/intent.md",
        message:
          "category 'happy' sub-scenario 'Second case' has no assertion, but the category declares an inventory",
      },
    ]);
  } finally {
    sandbox.write(tolerated, kept);
  }
});

test("negative: a sub-scenario without its criterion line is refused", () => {
  const rel = ".github/evals/skills/spec.md";
  const kept = sandbox.read(rel);
  const text = kept.toString();
  const bank = text.replace(
    "\nCorrect behavior: handles the edge request.\n",
    "",
  );
  assert.notEqual(bank, text, "the edge criterion line is not in the bank");
  sandbox.write(rel, bank);
  try {
    assert.deepEqual(checkBank(sandbox.root, "spec"), [
      {
        rule: "eval-bank-scenario-criterion",
        path: rel,
        message:
          "category 'edge' sub-scenario '(lead)' states no expected behaviour",
      },
    ]);
  } finally {
    sandbox.write(rel, kept);
  }
});
