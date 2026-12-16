import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { writeCalibrationFixture } from "../../quality/testing/calibration-fixture.ts";
import { prepareOfflineProbe } from "../../quality/testing/offline-probe.ts";

const cli = fileURLToPath(new URL("../main.ts", import.meta.url));
const suiteFiles = ["inputs.json", "rubrics.json", "taxonomy.json"].map(
  (name) => path.join("suite", name),
);

async function fixture(t: TestContext) {
  // Match the child's expanded cwd even when Windows TEMP uses an 8.3 alias.
  const cwd = realpathSync.native(
    mkdtempSync(path.join(tmpdir(), "quality-offline-")),
  );
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const { suite_sha256, always } = await writeCalibrationFixture(cwd);
  const run = prepareOfflineProbe(cwd);
  return { cwd, run, suite_sha256, always };
}

for (const [violation, script, diagnostic] of [
  [
    "provider launch",
    'require("node:child_process").spawnSync("offline-test-provider")',
    /launch: offline-test-provider/,
  ],
  [
    "history read",
    'require("node:fs").readFileSync("home/.codex/history.jsonl")',
    /read: .*history\.jsonl/,
  ],
  [
    "scorecard discovery",
    'require("node:fs/promises").readdir("results")',
    /listing: .*results/,
  ],
  [
    "undeclared evidence read",
    'import("node:fs/promises").then(({open}) => open("strict.json", "r"))',
    /read: .*strict\.json/,
  ],
] as const) {
  test(`offline probe detects a simulated ${violation}`, async (t) => {
    const { run } = await fixture(t);
    const result = run(["--eval", script], []);
    assert.equal(result.status, 91, result.stderr);
    assert.match(result.stderr, diagnostic);
    assert.equal(result.stdout, "");
  });
}

test("offline probe detects a changed fixture and allows the restored bytes", async (t) => {
  const { cwd, run } = await fixture(t);
  const file = path.join(cwd, "suite", "sentinel");
  writeFileSync(file, "original");
  try {
    assert.throws(
      () =>
        run(
          [
            "--eval",
            'require("node:fs").writeFileSync("suite/sentinel", "modified")',
          ],
          [],
        ),
      /caller or suite changed/,
    );
  } finally {
    writeFileSync(file, "original");
  }
  assert.equal(run(["--eval", ""], []).status, 0);
});

for (const operation of ["check", "preview", "report", "calibrate"]) {
  test(`quality ${operation} only uses declared inputs and leaves caller and suite intact`, async (t) => {
    const { run, suite_sha256, always, cwd } = await fixture(t);
    const args = [cli, "quality", operation, "--suite", "suite"];
    const inputs = [...suiteFiles];
    if (operation === "preview") args.push("--case", "A");
    if (operation === "report" || operation === "calibrate") {
      args.push("--evidence", path.basename(always.evidence));
      inputs.push(always.evidence);
    }
    if (operation === "calibrate") {
      args.push("--labels", path.basename(always.labels));
      inputs.push(always.labels);
    }
    const result = run(args, inputs);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    const data = JSON.parse(result.stdout);
    assert.equal(result.stdout, JSON.stringify(data) + "\n");
    if (operation === "preview") {
      assert.deepEqual(data, {
        request: "Is the flight on time?",
        facts: "Arrival matches the schedule.",
      });
    } else {
      assert.equal(data.operation, operation);
      assert.equal(data.suite_sha256, suite_sha256);
    }

    const invalid = inputs.at(-1)!;
    writeFileSync(path.resolve(cwd, invalid), "{");
    const failure = run(args, inputs);
    assert.equal(failure.status, 1, failure.stderr);
    assert.equal(failure.stdout, "");
    const label =
      operation === "calibrate"
        ? "labels"
        : operation === "report"
          ? "evidence"
          : "taxonomy.json";
    assert.equal(failure.stderr, `evals: ${label}: invalid JSON\n`);
  });
}
