// Exercise the compiled steps up to the artifact boundary. The two composite
// actions hand the recorder a private four-field file, never a run identity.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { parseFailureRecord, failureArtifactName } from "./failure-record.ts";
import { fileDigest, HOOK_BINARIES } from "./assets.ts";
import {
  STAGE_REPO,
  STAGE_SHA,
  STAGE_TAG,
  writeSyntheticBundle,
} from "./testing/release-fake.ts";
import { readRepoText, repoRoot } from "./testing/repo.ts";
import { posix, readOutputs, scratchDir } from "./testing/support.ts";
import { jobKeySection } from "./testing/workflow.ts";

const lock = readRepoText(".github/workflows/release.lock.yml");
const workflow = ".github/workflows/release.lock.yml";
const digest = {
  asset: HOOK_BINARIES[0]!,
  expected: "a".repeat(64),
  observed: "b".repeat(64),
};
const source = { kind: "source-digest", ...digest };
const producers = [
  ["prepare", "conformance", "Validate Agentics", source.kind],
  ["prepare", "bundle", "Build exact release bundle", "runtime-digest"],
  [
    "stage",
    "bundle",
    "Independently rebuild the release bundle",
    "runtime-digest",
  ],
  [
    "stage",
    "compare",
    "Compare release candidate with the independent bundle",
    "bundle-bytes",
  ],
] as const;

function runner(job: string, step: string, name: string) {
  const root = scratchDir("agentics-failure-");
  const toolDir = ".github/tools/src/release";
  for (const file of [
    "failure-record.ts",
    "assets.ts",
    "files.ts",
    "github.ts",
  ]) {
    const path = join(toolDir, file);
    cpSync(join(repoRoot, path), join(root, path));
  }
  const { steps } = parse(jobKeySection(lock, job));
  const index = steps.findIndex((s: { name: string }) => s.name === name);
  const producer = steps[index];
  assert.equal(producer?.id, step, name + " needs its own failure gate");
  const start = steps[index - 1];
  const capture = steps[index + 1];
  const upload = steps[index + 2];
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    RUNNER_TEMP: root,
    GITHUB_OUTPUT: join(root, "output"),
    GITHUB_REPOSITORY: STAGE_REPO,
    GITHUB_WORKFLOW_REF: STAGE_REPO + "/" + workflow + "@refs/heads/main",
    GITHUB_JOB: job,
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ID: "321",
    GITHUB_RUN_ATTEMPT: "2",
    GITHUB_SHA: "d".repeat(40),
    TARGET_SHA: STAGE_SHA,
    TAG: STAGE_TAG,
  };
  const fields: Record<string, string> = {
    "steps.target.outputs.sha": STAGE_SHA,
    "needs.prepare.outputs.target_sha": STAGE_SHA,
    "needs.release.outputs.tag": STAGE_TAG,
    "needs.prepare.outputs.tag": STAGE_TAG,
    ["steps." + step + ".outcome"]: "failure",
  };
  const resolve = (value: string) =>
    value.replace(/\${{ ([\w.-]+) }}/g, (_, key) => fields[key] ?? "");
  function run(
    s: { run: string; env?: Record<string, string> },
    overrides: NodeJS.ProcessEnv = {},
  ) {
    writeFileSync(env.GITHUB_OUTPUT!, "");
    const resolved = Object.fromEntries(
      Object.entries(s.env ?? {}).map(([k, v]) => [k, resolve(v)]),
    );
    const result = spawnSync("bash", ["-eo", "pipefail", "-c", s.run], {
      encoding: "utf8",
      cwd: root,
      env: { ...env, ...resolved, ...overrides },
    });
    assert.ifError(result.error);
    return { ...result, outputs: readOutputs(env.GITHUB_OUTPUT!) };
  }
  function allocate() {
    const result = run(start);
    assert.equal(result.status, 0, result.stderr);
    for (const [key, value] of Object.entries(result.outputs))
      fields["steps." + start.id + ".outputs." + key] = value;
    const path = resolve(
      producer.with?.["mismatch-path"] ?? producer.env?.MISMATCH_PATH,
    );
    assert.ok(isAbsolute(path));
    assert.equal(dirname(dirname(path)), root);
    assert.equal(lstatSync(dirname(path)).mode & 0o777, 0o700);
    assert.ok(!existsSync(path));
    return path;
  }
  function record(overrides: NodeJS.ProcessEnv = {}) {
    const result = run(capture, overrides);
    for (const [key, value] of Object.entries(result.outputs))
      fields["steps." + capture.id + ".outputs." + key] = value;
    return result;
  }
  return {
    root,
    allocate,
    record,
    compare: () => run(producer),
    upload,
    resolve,
  };
}

for (const [job, step, name, kind] of producers) {
  test(
    job + " " + step + " retains one mismatch before downstream skips",
    { skip: !posix },
    () => {
      const h = runner(job, step, name);
      const raw = h.allocate();
      let mismatch = { kind, ...digest };
      if (step === "compare") {
        const rebuilt = join(h.root, "rebuilt");
        const candidate = join(h.root, "release-assets");
        writeSyntheticBundle(rebuilt, STAGE_TAG);
        cpSync(rebuilt, candidate, { recursive: true });
        assert.equal(h.compare().status, 0);
        assert.ok(!existsSync(raw));
        for (const asset of [...HOOK_BINARIES].reverse())
          writeFileSync(join(candidate, asset), "changed " + asset);
        const result = h.compare();
        assert.equal(result.status, 1, result.stderr);
        for (const asset of HOOK_BINARIES)
          assert.ok(result.stdout.includes(asset), result.stdout);
        mismatch = {
          kind,
          asset: digest.asset,
          expected: fileDigest(join(rebuilt, digest.asset)),
          observed: fileDigest(join(candidate, digest.asset)),
        };
        assert.deepEqual(JSON.parse(readFileSync(raw, "utf8")), mismatch);
      } else writeFileSync(raw, JSON.stringify(mismatch), { mode: 0o600 });
      const result = h.record();
      assert.equal(result.status, 0, result.stderr);
      assert.equal(
        h.resolve(h.upload.with.name),
        ["release-failure", STAGE_SHA, "321", "2", job, step].join("-"),
      );
      const report = h.resolve(h.upload.with.path);
      assert.equal(report, join(dirname(raw), "failure.json"));
      const parsed = parseFailureRecord(readFileSync(report, "utf8"));
      assert.equal(failureArtifactName(parsed), h.resolve(h.upload.with.name));
      assert.deepEqual(parsed, {
        ...mismatch,
        repository: STAGE_REPO,
        workflow,
        runId: "321",
        attempt: "2",
        targetSha: STAGE_SHA,
        tag: STAGE_TAG,
        job,
        step,
      });
      assert.equal(lstatSync(report).mode & 0o777, 0o600);
    },
  );
}

test(
  "generic failures, stale reports and non-failure outcomes cannot upload",
  { skip: !posix },
  () => {
    const h = runner("prepare", "conformance", "Validate Agentics");
    const old = h.allocate();
    writeFileSync(old, JSON.stringify(source), { mode: 0o600 });
    const raw = h.allocate();
    assert.notEqual(raw, old);
    writeFileSync(join(h.root, "mismatch.json"), JSON.stringify(source));
    const missing = h.record();
    assert.equal(missing.status, 0, missing.stderr);
    assert.deepEqual(missing.outputs, {});
    writeFileSync(raw, JSON.stringify(source), { mode: 0o600 });
    for (const OUTCOME of ["timed_out", "skipped", "cancelled", "success"]) {
      const retry = h.record({ OUTCOME });
      assert.deepEqual(retry.outputs, {});
      assert.ok(!existsSync(join(dirname(raw), "failure.json")));
    }
    for (const overrides of [
      { GITHUB_RUN_ATTEMPT: "3" },
      { GITHUB_RUN_ID: "322" },
      { GITHUB_REPOSITORY: "other/agentics" },
      { GITHUB_WORKFLOW_REF: STAGE_REPO + "/other@refs/heads/main" },
      { GITHUB_EVENT_NAME: "pull_request" },
      { GITHUB_REF: "refs/heads/topic" },
      { TARGET_SHA: "short" },
      { TAG: "v01.2.3" },
      { GITHUB_JOB: "stage" },
      { MISMATCH_PATH: join(h.root, "mismatch.json") },
    ]) {
      const bad = h.record(overrides);
      assert.match(bad.stderr, /invalid release|canonical published tag/);
      assert.deepEqual(bad.outputs, {});
    }
  },
);

test("only the exact trusted mismatch fields qualify", { skip: !posix }, () => {
  const h = runner("prepare", "conformance", "Validate Agentics");
  const raw = h.allocate();
  for (const change of [
    { kind: "runtime-digest" },
    { kind: "bundle-bytes" },
    { asset: "SHA256SUMS" },
    { asset: "bin/" + digest.asset },
    { expected: digest.observed },
    { expected: digest.expected.toUpperCase() },
    { observed: "123" },
    { observed: [digest.observed] },
    { targetSha: STAGE_SHA },
    { job: "prepare" },
  ]) {
    writeFileSync(raw, JSON.stringify({ ...source, ...change }), {
      mode: 0o600,
    });
    const bad = h.record();
    assert.match(bad.stderr, /invalid release mismatch/);
    assert.deepEqual(bad.outputs, {});
  }
  rmSync(raw);
  const candidate = join(h.root, "candidate.json");
  writeFileSync(candidate, JSON.stringify(source), { mode: 0o600 });
  symlinkSync(candidate, raw);
  assert.match(h.record().stderr, /invalid release mismatch file/);
});

test(
  "an incomplete or linked roster is not an independent byte mismatch",
  { skip: !posix },
  () => {
    const h = runner(
      "stage",
      "compare",
      "Compare release candidate with the independent bundle",
    );
    const raw = h.allocate();
    const rebuilt = join(h.root, "rebuilt");
    const candidate = join(h.root, "release-assets");
    writeSyntheticBundle(rebuilt, STAGE_TAG);
    cpSync(rebuilt, candidate, { recursive: true });
    writeFileSync(join(candidate, "SHA256SUMS"), "changed");
    const asset = join(candidate, digest.asset);
    rmSync(asset);
    assert.equal(h.compare().status, 1);
    assert.ok(!existsSync(raw));
    symlinkSync(join(rebuilt, digest.asset), asset);
    assert.equal(h.compare().status, 1);
    assert.ok(!existsSync(raw));
  },
);

test("a downloaded report must bind one unambiguous attempt and producer", () => {
  const report = {
    repository: STAGE_REPO,
    workflow,
    runId: "321",
    attempt: "2",
    targetSha: STAGE_SHA,
    tag: STAGE_TAG,
    job: "prepare",
    step: "conformance",
    ...source,
  };
  const text = JSON.stringify(report);
  assert.deepEqual(parseFailureRecord(text), report);
  for (const change of [
    { workflow: "release.yml" },
    { repository: "fork/agentics" },
    { attempt: 2 },
    { runId: "0321" },
    { targetSha: "A".repeat(40) },
    { job: "stage" },
    { step: "bundle" },
    { dispatchSha: STAGE_SHA },
    {
      job: "stage",
      step: "compare",
      kind: "bundle-bytes",
      asset: "agentics-v1.2.2.tar.gz",
    },
  ]) {
    assert.throws(
      () => parseFailureRecord(JSON.stringify({ ...report, ...change })),
      /invalid release/,
    );
  }
  assert.throws(
    () => parseFailureRecord('{"attempt":"1",' + text.slice(1)),
    /invalid release/,
  );
});
