import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const root = resolve(import.meta.dirname, "../../../..");
const script = ".github/tools/src/scripts/advisory-report.ts";
const sha = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: root,
  encoding: "utf8",
}).trim();
const revision = "2026-12-01T00:00:00Z";
// Exercise the consumer's contract only. No real report or CI environment is inherited.
const clean = {
  context: "maintainer",
  invocation: "actual",
  tool: "govulncheck",
  module: "golang.org/x/vuln",
  version: "v1.8.0",
  sha,
  dataRevision: revision,
  outcome: "clean",
};

function run(report: unknown, overrides: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, [script], {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      // Keep the runner's Git worktree ownership configuration.
      ...Object.fromEntries(
        Object.entries(process.env).filter(([key]) =>
          key.startsWith("GIT_CONFIG_"),
        ),
      ),
      AGX_ADVISORY_REPORT: JSON.stringify(report),
      AGX_ADVISORY_DATA_REVISION: revision,
      ...overrides,
    },
  });
  assert.ifError(result.error);
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

test("check:advisories accepts a complete maintainer report for this checkout", () => {
  const manifest = JSON.parse(
    readFileSync(resolve(root, "package.json"), "utf8"),
  );
  assert.equal(manifest.scripts["check:advisories"], `node ${script}`);
  assert.deepEqual(run(clean), {
    status: 0,
    stdout: `advisories: clean (govulncheck v1.8.0, data ${revision})\n`,
    stderr: "",
  });
});

test("confirmed findings and service failure have distinct nonzero summaries", () => {
  assert.deepEqual(run({ ...clean, outcome: "confirmed" }), {
    status: 1,
    stdout: "",
    stderr: `advisories: confirmed findings (govulncheck v1.8.0, data ${revision}). Review the maintainer report.\n`,
  });
  assert.deepEqual(run({ ...clean, outcome: "unavailable" }), {
    status: 2,
    stdout: "",
    stderr: `advisories: service unavailable (govulncheck v1.8.0, data ${revision}). Retry after service recovery.\n`,
  });
});

const invalid = {
  status: 2,
  stdout: "",
  stderr:
    "advisories: evidence unavailable. Verify the report, invocation, checkout and data revision.\n",
};

test("missing, malformed or contradictory evidence cannot produce a result or leak input", () => {
  for (const report of [
    undefined,
    null,
    [],
    true,
    "clean",
    {},
    { ...clean, outcome: "unknown" },
    { ...clean, simulated: true },
    { ...clean, outcome: "confirmed", error: "private diagnostic" },
  ])
    assert.deepEqual(run(report), invalid);
  assert.deepEqual(
    run(clean, { AGX_ADVISORY_REPORT: "{private diagnostic" }),
    invalid,
  );
});

test("only an actual invocation of the pinned tool for HEAD and the independent revision qualifies", () => {
  for (const changes of [
    { invocation: "synthetic" },
    { invocation: undefined },
    { tool: "other" },
    { module: "other" },
    { version: "v1.7.0" },
    { sha: "a".repeat(40) },
    { dataRevision: "2026-12-02T00:00:00Z" },
  ])
    assert.deepEqual(
      run({ ...clean, ...changes }),
      invalid,
      JSON.stringify(changes),
    );
  assert.deepEqual(
    run(clean, { AGX_ADVISORY_DATA_REVISION: undefined }),
    invalid,
  );
  for (const dataRevision of [
    "",
    "private diagnostic\n::error::injected",
    "2026-13-01T00:00:00Z",
  ]) {
    assert.deepEqual(
      run(
        { ...clean, dataRevision },
        { AGX_ADVISORY_DATA_REVISION: dataRevision },
      ),
      invalid,
    );
  }
});

test("only scheduled Actions at the checked-out SHA can consume scheduled evidence", () => {
  const scheduled = { ...clean, context: "schedule" };
  const actions = {
    CI: "true",
    GITHUB_ACTIONS: "true",
    GITHUB_EVENT_NAME: "schedule",
    GITHUB_SHA: sha,
  };
  assert.deepEqual(run(scheduled, actions), run(clean));
  assert.deepEqual(run(clean, actions), invalid);
  assert.deepEqual(run(clean, { CI: "true" }), invalid);
  assert.deepEqual(run(clean, { GITHUB_EVENT_NAME: "pull_request" }), invalid);
  assert.deepEqual(run(scheduled), invalid);
  for (const changes of [
    { GITHUB_EVENT_NAME: "pull_request" },
    { GITHUB_ACTIONS: undefined },
    { GITHUB_SHA: undefined },
    { GITHUB_SHA: "a".repeat(40) },
  ])
    assert.deepEqual(run(scheduled, { ...actions, ...changes }), invalid);
});

test("duplicate fields cannot obscure a contradictory outcome", () => {
  const duplicate = `{"outcome":"confirmed",${JSON.stringify(clean).slice(1)}`;
  assert.deepEqual(run(clean, { AGX_ADVISORY_REPORT: duplicate }), invalid);
});
