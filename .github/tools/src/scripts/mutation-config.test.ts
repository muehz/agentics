import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import config, {
  EXCLUDED_TEST_FILES,
  MUTATION_CONFIG_FILE,
  testFiles,
} from "./mutation-config.ts";
import { ENGINE_TARGETS } from "./mutation-source.ts";

test("the default mutator targets exclude the moved configuration but retain source files", () => {
  const selected = (file: string) => {
    let included = false;
    for (const pattern of config.mutate) {
      const negative = pattern.startsWith("!");
      if (path.posix.matchesGlob(file, negative ? pattern.slice(1) : pattern))
        included = !negative;
    }
    return included;
  };
  assert.equal(selected(MUTATION_CONFIG_FILE), false);
  assert.equal(selected(".github/tools/src/scripts/mutation-scope.ts"), true);
  assert.equal(
    selected(".github/tools/src/scripts/mutation-scope.test.ts"),
    false,
  );
  assert.equal(selected(".github/tools/src/coverage/scope.ts"), true);
  // The eval engine has dedicated test:evals and evals CI workflows, so tools mutation skips it.
  assert.equal(selected(".github/tools/src/evals/cli/main.ts"), false);
  assert.equal(selected(".github/tools/src/evals-extra/a.ts"), true);
});

test("test discovery still applies exclusion, explicit selection, and cost filtering", () => {
  const one = ".github/tools/src/scripts/mutation-config.test.ts";
  const evalTest = ".github/tools/src/evals/cli/main.test.ts";
  assert.deepEqual(testFiles(JSON.stringify([one]), []), [one]);
  assert.deepEqual(testFiles(JSON.stringify([one]), [one]), []);
  assert.deepEqual(testFiles("[]", []), []);
  assert.deepEqual(testFiles(JSON.stringify([evalTest]), []), []);
  assert.equal(
    testFiles("", []).some((file) =>
      file.startsWith(".github/tools/src/evals/"),
    ),
    false,
  );
  const excluded = Object.keys(EXCLUDED_TEST_FILES)[0]!;
  assert.deepEqual(testFiles(JSON.stringify([excluded]), []), []);
});

test("an explicit selection reaches an engine target's listed tests and no other engine test", () => {
  for (const { id, tests } of ENGINE_TARGETS) {
    assert.deepEqual(testFiles(JSON.stringify(tests), []), [...tests], id);
    assert.deepEqual(
      testFiles(JSON.stringify(tests), [tests[0]]),
      tests.slice(1),
      id,
    );
  }
  const unlisted = ".github/tools/src/evals/bank/subject.test.ts";
  const listed = ENGINE_TARGETS[0]!.tests[0]!;
  assert.deepEqual(testFiles(JSON.stringify([unlisted, listed]), []), [listed]);
});
