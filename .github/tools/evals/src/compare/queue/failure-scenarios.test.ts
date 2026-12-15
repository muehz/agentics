import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createSandbox } from "../fixture.ts";
import { stageDirectoryMask } from "../provider/shim-services.ts";
import { failureCases, failureScenarios } from "./failure-scenarios.ts";

/*
Mutation proof (each change made, the named test seen red, then restored):
mutation | test that fails | distinctive message
the retry scenario runs the responder in mode ok | the retry, scorecard and probe scenarios choose their responder mode | retry-transport mode
the probe scenarios drop the probe directory mask | the probe scenarios mask the random probe directory | probe directory mask
queue:missing-file passes --file | the refusal scenarios each have one cause | missing-file arguments
queue:lock-held writes another lock text | the lock scenario writes the foreign lock before the run | lock bytes
the retries wrapper appends nothing | negative: the retry is compared | a retry-free run reported MATCH
queue:lock-held with a changed exit code | negative: queue:lock-held with a changed exit code is a DIFF | changed exit reported MATCH
*/

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const windows = process.platform === "win32";

const names = [
  "queue:retry-transport",
  "queue:no-retry-scorecard",
  "queue:lock-held",
  "queue:invalid-line",
  "queue:missing-asset",
  "queue:probe-ok",
  "queue:probe-fail",
  "queue:jobs-zero",
  "queue:missing-file",
];

const nonLaunching = [
  "queue:lock-held",
  "queue:invalid-line",
  "queue:missing-asset",
  "queue:jobs-zero",
  "queue:missing-file",
];

// One side's limit by launch count: a handoff cycle is four sequential
// provider calls, about ten minutes on Windows. A probe that is refused
// launches once.
const limits: Record<string, number | undefined> = {
  "queue:retry-transport": windows ? 3_600_000 : 600_000,
  "queue:no-retry-scorecard": windows ? 1_800_000 : 600_000,
  "queue:probe-ok": windows ? 1_800_000 : 600_000,
  "queue:probe-fail": 600_000,
};

const scenarioList = () => failureScenarios({ repoRoot: repo });

test("the failure list holds the nine scenarios in order, with shim services, slow only where a provider launches", () => {
  const list = scenarioList();
  assert.deepEqual(
    list.map(({ name }) => name),
    names,
  );
  for (const scenario of list) {
    assert.ok(scenario.name.startsWith("queue:"), scenario.name);
    assert.equal(typeof scenario.services, "function", scenario.name);
    assert.ok(
      scenario.masks?.includes(stageDirectoryMask),
      `${scenario.name}: stage directory mask`,
    );
    const limit = limits[scenario.name];
    assert.equal(scenario.slow ?? false, limit !== undefined, scenario.name);
    assert.equal(scenario.timeoutMs, limit, `${scenario.name}: timeout`);
  }
});

test("the retry, scorecard and probe scenarios choose their responder mode", () => {
  const modeOf = (name: string) =>
    failureCases.find((item) => item.name === name)?.services?.mode;
  assert.equal(
    modeOf("queue:retry-transport"),
    "fail-first-transport",
    "retry-transport mode",
  );
  assert.equal(
    modeOf("queue:no-retry-scorecard"),
    "bad-card",
    "no-retry-scorecard mode",
  );
  assert.equal(modeOf("queue:probe-fail"), "probe-no", "probe-fail mode");
  for (const name of ["queue:probe-ok", ...nonLaunching])
    assert.equal(modeOf(name), undefined, `${name}: default mode`);
});

test("the probe scenarios mask the random probe directory", () => {
  for (const name of ["queue:probe-ok", "queue:probe-fail"]) {
    const scenario = scenarioList().find((item) => item.name === name);
    assert.ok(scenario, name);
    let text = "cwd /tmp/agentics-evals-probe-8472910/work";
    let other = "cwd /tmp/agentics-evals-probe-aB3xY9/work";
    for (const mask of scenario.masks ?? []) {
      text = text.replace(mask.pattern, mask.replacement);
      other = other.replace(mask.pattern, mask.replacement);
    }
    assert.equal(
      text,
      "cwd /tmp/agentics-evals-probe-<ID>/work",
      `${name}: probe directory mask`,
    );
    assert.equal(other, text, `${name}: probe directory mask`);
  }
  for (const name of ["queue:retry-transport", "queue:lock-held"])
    assert.equal(
      scenarioList().find((item) => item.name === name)?.masks?.length,
      1,
      name,
    );
});

test("the refusal scenarios each have one cause", async () => {
  const args = async (name: string) =>
    (await scenarioList()
      .find((item) => item.name === name)
      ?.args(undefined as never)) ?? [];
  const plain = ["queue", "--file", "queue.txt", "--out", "out", "--jobs", "1"];
  assert.deepEqual(
    await args("queue:missing-file"),
    ["queue", "--out", "out", "--jobs", "1"],
    "missing-file arguments",
  );
  assert.deepEqual(
    await args("queue:jobs-zero"),
    ["queue", "--file", "queue.txt", "--out", "out", "--jobs", "0"],
    "jobs-zero arguments",
  );
  for (const name of [
    "queue:invalid-line",
    "queue:missing-asset",
    "queue:lock-held",
    "queue:retry-transport",
    "queue:no-retry-scorecard",
  ])
    assert.deepEqual(await args(name), plain, `${name} arguments`);
  for (const name of ["queue:probe-ok", "queue:probe-fail"])
    assert.deepEqual(
      await args(name),
      [...plain, "--probe"],
      `${name} arguments`,
    );
});

test("the queue lines are single-cause", () => {
  const lines = (name: string) =>
    failureCases.find((item) => item.name === name)?.lines;
  assert.deepEqual(lines("queue:invalid-line"), [
    '--skill handoff --claude "claude-model-a"',
  ]);
  assert.deepEqual(lines("queue:missing-asset"), [
    "--skill missing --claude claude-model-a",
  ]);
  for (const name of names.filter(
    (item) => item !== "queue:invalid-line" && item !== "queue:missing-asset",
  ))
    assert.deepEqual(
      lines(name),
      ["--skill handoff --claude claude-model-a"],
      `${name}: one valid line, one lane`,
    );
});

test("the lock scenario writes the foreign lock before the run", () => {
  const sandbox = createSandbox();
  try {
    sandbox.initGit();
    const item = failureCases.find((entry) => entry.name === "queue:lock-held");
    assert.ok(item?.setup);
    item.setup(sandbox);
    assert.equal(
      sandbox.read("out/queue.lock").toString("utf8"),
      "999999 deadbeef\n",
      "lock bytes",
    );
  } finally {
    sandbox.dispose();
  }
});
