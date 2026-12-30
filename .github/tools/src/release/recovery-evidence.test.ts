// Drive the trusted composites and recorder locally. Only the read-only GitHub
// responses and the downloader's delivery of the exact report bytes are fixtures.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fixtureGitEnv } from "../conformance/testing/git-checkout.ts";
import {
  ACTION_JOB,
  lookupWorkflowStep,
  runWorkflowStep,
} from "../scripts/testing/workflow-steps.ts";
import { HOOK_BINARIES, tarballName } from "./assets.ts";
import {
  failureArtifactName,
  failureProducers,
  type FailureRecord,
} from "./failure-record.ts";
import { GithubClient, runCommand } from "./github.ts";
import { discoverRecovery, verifyRecovery } from "./recovery-evidence.ts";
import { BUILD_RECORD, SHIPPED_RECORD } from "./runtime-record.ts";
import { createHookFixture } from "./testing/hooks-fixture.ts";
import { readRepoText, repoRoot } from "./testing/repo.ts";
import {
  commitFiles,
  manifestFiles,
  posix,
  readOutputs,
  runtimeSums,
  scratchDir,
  sh,
  startServer,
} from "./testing/support.ts";

const repository = "muehz/agentics";
const workflow = ".github/workflows/release.lock.yml";
const tag = "v1.2.4";
const expected = runtimeSums("b").slice(0, 64);
const digest = "sha256:" + "c".repeat(64);
const runs = "actions/workflows/release.lock.yml/runs";
const jobs = "actions/runs/321/attempts/2/jobs";
const artifacts = "actions/runs/321/artifacts";

function release() {
  const { repo: root } = createHookFixture();
  const main =
    'package main\n\nvar sourceDigest = "dev"\nvar stamp = []byte(sourceDigest)\n\nfunc main() {}\n';
  const parent = commitFiles(
    root,
    {
      ...manifestFiles("1.2.3"),
      [BUILD_RECORD]: runtimeSums("b"),
      "hooks/go/go.mod": readRepoText("hooks/go/go.mod"),
      "hooks/go/cmd/hook/main.go": main,
      "hooks/go/cmd/launcher/main.go": main,
      ...Object.fromEntries(
        [
          "hooks.json",
          "hooks/hooks.claude.json",
          "hooks/hooks.copilot.json",
          "hooks/hooks.codex.json",
          "bin/agx",
        ].map((file) => [file, readRepoText(file)]),
      ),
    },
    "reviewed source",
  );
  const targetSha = commitFiles(
    root,
    { ...manifestFiles("1.2.4"), [SHIPPED_RECORD]: runtimeSums("b") },
    "chore(release): v1.2.4 [skip ci]",
  );
  sh(root, "git", "tag", tag, targetSha);
  const baseSha = commitFiles(
    root,
    { [BUILD_RECORD]: runtimeSums("d") },
    "later work",
  );
  return {
    root,
    parent,
    targetSha,
    baseSha,
    tag,
    author: "Agentics Test",
    runnerTemp: scratchDir("recovery-"),
  };
}

type Target = ReturnType<typeof release>;
type Producer = (typeof failureProducers)[number];

function evidence(target: Target, producer: Producer = failureProducers[0]) {
  const { job, step, kind, name } = producer;
  const record: FailureRecord = {
    repository,
    workflow,
    runId: "321",
    attempt: "2",
    targetSha: target.targetSha,
    tag,
    job,
    step,
    kind,
    asset: kind === "bundle-bytes" ? tarballName(tag) : HOOK_BINARIES[0]!,
    expected,
    observed: "a".repeat(64),
  };
  const run = {
    id: 321,
    run_number: 8,
    run_attempt: 2,
    workflow_id: 29,
    path: workflow,
    event: "workflow_dispatch",
    head_branch: "main",
    head_sha: target.baseSha,
    status: "completed",
    conclusion: "failure",
    repository: { id: 42, full_name: repository },
    head_repository: { id: 42, full_name: repository },
  };
  const failed = {
    id: 55,
    run_id: 321,
    run_attempt: 2,
    head_sha: run.head_sha,
    name: job as string,
    status: "completed",
    conclusion: "failure",
    steps: [
      { name: name as string, status: "completed", conclusion: "failure" },
      {
        name: "Record " + step + " mismatch",
        status: "completed",
        conclusion: "success",
      },
      {
        name: "Upload " + step + " mismatch",
        status: "completed",
        conclusion: "success",
      },
    ],
  };
  const artifact = {
    id: 99,
    name: failureArtifactName(record),
    digest,
    expired: false,
    expires_at: "2099-01-01T00:00:00Z",
    workflow_run: {
      id: 321,
      repository_id: 42,
      head_repository_id: 42,
      head_branch: "main",
      head_sha: run.head_sha,
    },
  };
  const ruleset = {
    id: 14,
    target: "tag",
    enforcement: "active",
    conditions: {
      ref_name: { include: ["refs/tags/v*"], exclude: [] as string[] },
    },
    rules: ["creation", "update", "deletion"].map((type) => ({ type })),
  };
  const ref = {
    ref: "refs/tags/" + tag,
    object: { type: "commit", sha: target.targetSha },
  };
  const draft = {
    id: 27,
    tag_name: tag,
    draft: true,
    prerelease: true,
    assets: [],
  };
  const pages: Record<string, unknown> = {
    "actions/workflows/release.lock.yml": { id: 29, path: workflow },
    [runs]: { total_count: 1, workflow_runs: [run] },
    "actions/runs/321": run,
    [jobs]: { total_count: 1, jobs: [failed] },
    [artifacts]: { total_count: 1, artifacts: [artifact] },
    ["git/ref/tags/" + tag]: ref,
    rulesets: [ruleset],
    "rulesets/14": ruleset,
    releases: [draft],
  };
  return {
    pages,
    run,
    failed,
    artifact,
    ref,
    ruleset,
    draft,
    record,
    links: {} as Record<string, string>,
  };
}
type Evidence = ReturnType<typeof evidence>;

async function transport(t: TestContext, target: Target) {
  let data = evidence(target);
  const server = await startServer((req, _, res) => {
    const url = new URL(req.url!, "http://localhost");
    const key = url.pathname.slice(("/repos/" + repository + "/").length);
    if (
      !url.pathname.startsWith("/repos/" + repository + "/") ||
      req.method !== "GET" ||
      req.headers.authorization !== "Bearer fixture"
    )
      throw new Error("unexpected GitHub request");
    if (key === runs) {
      assert.equal(url.searchParams.get("branch"), "main");
      assert.equal(url.searchParams.get("event"), "workflow_dispatch");
    }
    const page = Number(url.searchParams.get("page") ?? 1);
    const id = page > 1 ? key + ":" + page : key;
    if (data.links[id]) res.setHeader("link", data.links[id]);
    const body = data.pages[id];
    if (!body) res.statusCode = 403;
    res.end(JSON.stringify(body ?? { message: "denied" }));
  });
  t.after(server.close);
  const client = new GithubClient({ token: "fixture", apiUrl: server.url });
  return {
    client,
    url: server.url,
    reset: (producer?: Producer) => (data = evidence(target, producer)),
    discover: () => discoverRecovery(client, target),
    verify: (path: string, outcome = "success") =>
      verifyRecovery(client, target, path, outcome),
  };
}

test("a failed main dispatch alone cannot authorize a repair", async (t) => {
  const h = await transport(t, release());
  h.reset().pages[artifacts] = { total_count: 0, artifacts: [] };
  await assert.rejects(h.discover(), /one failure artifact/);
});

test("only the latest relevant canonical attempt can supply one current failure", async (t) => {
  const target = release();
  const h = await transport(t, target);
  const cases: [string, (d: Evidence) => void, RegExp][] = [
    ["denied", (d) => delete d.pages[runs], /403/],
    [
      "fork",
      (d) => (d.run.head_repository.full_name = "fork/agentics"),
      /canonical release run/,
    ],
    [
      "repository",
      (d) => (d.run.repository.full_name = "fork/agentics"),
      /canonical release run/,
    ],
    [
      "workflow",
      (d) => (d.run.path = ".github/workflows/other.yml"),
      /canonical release run/,
    ],
    ["workflow id", (d) => d.run.workflow_id++, /canonical release run/],
    ["event", (d) => (d.run.event = "pull_request"), /canonical release run/],
    ["branch", (d) => (d.run.head_branch = "other"), /canonical release run/],
    [
      "unrelated head",
      (d) => (d.run.head_sha = "d".repeat(40)),
      /dispatch history/,
    ],
    ["unfinished", (d) => (d.run.status = "in_progress"), /completed failure/],
    ["timeout", (d) => (d.run.conclusion = "timed_out"), /completed failure/],
    [
      "rerun",
      (d) => (d.pages["actions/runs/321"] = { ...d.run, run_attempt: 3 }),
      /current attempt/,
    ],
    ["job run", (d) => d.failed.run_id++, /job identity/],
    ["job attempt", (d) => d.failed.run_attempt++, /job identity/],
    ["job", (d) => (d.failed.name = "other"), /failed producer/],
    [
      "generic failure",
      (d) => (d.failed.steps[0]!.name = "Unrelated"),
      /failed producer/,
    ],
    [
      "skipped",
      (d) => (d.failed.steps[0]!.conclusion = "skipped"),
      /failed producer/,
    ],
    [
      "missing recorder",
      (d) => (d.failed.steps[1]!.conclusion = "skipped"),
      /mismatch handoff/,
    ],
    [
      "ambiguous failure",
      (d) => d.failed.steps.push({ ...d.failed.steps[0]! }),
      /failed producer/,
    ],
    ["missing upload", (d) => d.failed.steps.pop(), /mismatch handoff/],
    ["artifact run", (d) => d.artifact.workflow_run.id++, /artifact identity/],
    [
      "artifact fork",
      (d) => d.artifact.workflow_run.head_repository_id++,
      /artifact identity/,
    ],
    ["expired", (d) => (d.artifact.expired = true), /expired/],
    [
      "past expiry",
      (d) => (d.artifact.expires_at = "2020-01-01T00:00:00Z"),
      /expired/,
    ],
    ["digest", (d) => (d.artifact.digest = "sha256:bad"), /artifact digest/],
    [
      "wrong target",
      (d) =>
        (d.artifact.name = d.artifact.name.replace(
          target.targetSha,
          target.baseSha,
        )),
      /one failure artifact/,
    ],
    [
      "other attempt",
      (d) => (d.artifact.name = d.artifact.name.replace("-2-", "-1-")),
      /one failure artifact/,
    ],
    [
      "conflict",
      (d) =>
        (d.pages[artifacts] = {
          total_count: 2,
          artifacts: [
            d.artifact,
            {
              ...d.artifact,
              id: 100,
              name: d.artifact.name.replace("conformance", "bundle"),
            },
          ],
        }),
      /one failure artifact/,
    ],
    ["missing tag", (d) => delete d.pages["git/ref/tags/" + tag], /403/],
    ["tag moved", (d) => (d.ref.object.sha = target.baseSha), /protected tag/],
    [
      "inactive",
      (d) =>
        (d.pages["rulesets/14"] = { ...d.ruleset, enforcement: "evaluate" }),
      /tag protection/,
    ],
    [
      "wrong pattern",
      (d) => (d.ruleset.conditions.ref_name.include = ["refs/tags/test*"]),
      /tag protection/,
    ],
    [
      "excluded",
      (d) => d.ruleset.conditions.ref_name.exclude.push("refs/tags/" + tag),
      /tag protection/,
    ],
    ["deletable", (d) => d.ruleset.rules.pop(), /tag protection/],
    ["damaged prerelease", (d) => (d.draft.draft = false), /already published/],
    [
      "truncated",
      (d) => (d.pages[jobs] = { total_count: 2, jobs: [d.failed] }),
      /incomplete.*pagination/,
    ],
    [
      "invalid next",
      (d) => {
        d.pages[artifacts] = { total_count: 2, artifacts: [d.artifact] };
        d.links[artifacts] = '<?page=3>; rel="next"';
        d.pages[artifacts + ":3"] = {
          total_count: 2,
          artifacts: [{ id: 100, name: "release-baseline" }],
        };
      },
      /nonconsecutive next release page/,
    ],
    [
      "missing last",
      (d) => (d.links[runs] = '<?page=2>; rel="last"'),
      /pagination/,
    ],
    [
      "newer missing proof",
      (d) =>
        (d.pages[runs] = {
          total_count: 2,
          workflow_runs: [d.run, { ...d.run, id: 322, run_number: 9 }],
        }),
      /322/,
    ],
  ];
  for (const [label, mutate, error] of cases) {
    mutate(h.reset());
    await assert.rejects(h.discover(), error, label);
  }
});

test("paginated runs, jobs and artifacts bind the newest run number and exact producer", async (t) => {
  const target = release();
  const h = await transport(t, target);
  for (const producer of failureProducers) {
    const d = h.reset(producer);
    for (const [key, field, first, second] of [
      [runs, "workflow_runs", { ...d.run, id: 999, run_number: 7 }, d.run],
      [
        jobs,
        "jobs",
        {
          ...d.failed,
          id: 56,
          name: "level",
          conclusion: "success",
          steps: [],
        },
        d.failed,
      ],
      [
        artifacts,
        "artifacts",
        { ...d.artifact, id: 100, name: d.artifact.name.replace("-2-", "-1-") },
        d.artifact,
      ],
    ] as const) {
      d.pages[key] = { total_count: 2, [field]: [first] };
      d.pages[key + ":2"] = { total_count: 2, [field]: [second] };
      d.links[key] = '<?page=2>; rel="next", <?page=2>; rel="last"';
    }
    const request = await h.discover();
    assert.deepEqual(request, {
      repository,
      runId: "321",
      attempt: "2",
      artifactId: "99",
      digest,
      path: request.path,
    });
    assert.deepEqual(readdirSync(request.path), []);
    if (posix) assert.equal(lstatSync(request.path).mode & 0o777, 0o700);
    writeFileSync(join(request.path, "failure.json"), JSON.stringify(d.record));
    assert.deepEqual(await h.verify(request.path), d.record);
  }
});

test("recovery stores only the binding digest and rejects a changed snapshot", async (t) => {
  const h = await transport(t, release());
  const d = h.reset();
  const { path } = await h.discover();
  const snapshot = join(path, "..", "identity.sha256");
  const saved = readFileSync(snapshot, "utf8");
  assert.match(saved, /^[0-9a-f]{64}$/u);
  writeFileSync(join(path, "failure.json"), JSON.stringify(d.record));
  writeFileSync(snapshot, (saved[0] === "0" ? "1" : "0") + saved.slice(1));
  await assert.rejects(h.verify(path), /identity changed/);
});

test("a new run, changed digest, publication or moved tag invalidates a download", async (t) => {
  const target = release();
  const h = await transport(t, target);
  const d = h.reset();
  const { path } = await h.discover();
  writeFileSync(join(path, "failure.json"), JSON.stringify(d.record));
  await assert.rejects(h.verify(path, "failure"), /download did not succeed/);
  h.reset().artifact.digest = "sha256:" + "a".repeat(64);
  await assert.rejects(h.verify(path), /identity changed/);
  h.reset().artifact.id++;
  await assert.rejects(h.verify(path), /identity changed/);
  h.reset().draft.draft = false;
  await assert.rejects(h.verify(path), /already published/);
  h.reset().ref.object.sha = target.parent;
  await assert.rejects(h.verify(path), /protected tag/);
  h.reset().pages[runs] = {
    total_count: 2,
    workflow_runs: [d.run, { ...d.run, id: 322, run_number: 9 }],
  };
  await assert.rejects(h.verify(path), /322/);
});

test("a valid shape cannot replace immutable release identity and expected bytes", async (t) => {
  const target = release();
  const h = await transport(t, target);
  const d = h.reset();
  const { path } = await h.discover();
  const file = join(path, "failure.json");
  for (const change of [
    { attempt: "1" },
    { runId: "320" },
    { tag: "v1.2.5" },
    { targetSha: target.baseSha },
    { step: "bundle", kind: "runtime-digest" },
  ]) {
    writeFileSync(file, JSON.stringify({ ...d.record, ...change }));
    await assert.rejects(h.verify(path), /report identity/);
  }
  for (const producer of failureProducers) {
    const { record } = h.reset(producer);
    const fresh = await h.discover();
    const bad =
      producer.kind === "bundle-bytes"
        ? { asset: tarballName("v1.2.3") }
        : { expected: runtimeSums("d").slice(0, 64) };
    writeFileSync(
      join(fresh.path, "failure.json"),
      JSON.stringify({ ...record, ...bad }),
    );
    await assert.rejects(
      h.verify(fresh.path),
      producer.kind === "bundle-bytes"
        ? /invalid release mismatch/
        : producer.kind === "source-digest"
          ? /BUILD-SHA256SUMS/
          : /hooks\/SHA256SUMS/,
    );
  }
  h.reset();
  target.author = "Someone else";
  await assert.rejects(h.discover(), /release commit author/);
  target.author = "Agentics Test";
  target.baseSha = commitFiles(
    target.root,
    { [SHIPPED_RECORD]: runtimeSums("c") },
    "changed pair",
  );
  await assert.rejects(h.discover(), /dispatch blob differs/);
});

test("only one regular report from a fresh private download is eligible", async (t) => {
  const target = release();
  const h = await transport(t, target);
  const bytes = JSON.stringify(h.reset().record);
  writeFileSync(join(target.root, "failure.json"), bytes);
  await assert.rejects(h.verify(target.root), /private download/);
  const { path } = await h.discover();
  await assert.rejects(h.verify(path), /one regular/);
  writeFileSync(join(path, "failure.json"), bytes);
  writeFileSync(join(path, "second.json"), bytes);
  await assert.rejects(h.verify(path), /one regular/);
  if (posix) {
    const other = await h.discover();
    symlinkSync(
      join(target.root, "failure.json"),
      join(other.path, "failure.json"),
    );
    await assert.rejects(h.verify(other.path), /one regular/);
  }
});

function produce(target: Target, producer: Producer, connected: boolean) {
  const { root, runnerTemp, targetSha } = target;
  const source = producer.kind === "source-digest";
  const runner = scratchDir("runner-");
  const output = join(runner, "outputs");
  const env = fixtureGitEnv({
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    GOCACHE: process.env.GOCACHE,
    GOTOOLCHAIN: "local",
    RUNNER_TEMP: runner,
    GITHUB_OUTPUT: output,
  });
  function recorder(command: string, raw = "") {
    writeFileSync(output, "");
    const result = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "failure-record.ts"), command, producer.step],
      {
        cwd: runner,
        encoding: "utf8",
        env: {
          ...env,
          GITHUB_EVENT_NAME: "workflow_dispatch",
          GITHUB_REF: "refs/heads/main",
          GITHUB_REPOSITORY: repository,
          GITHUB_WORKFLOW_REF: repository + "/" + workflow + "@refs/heads/main",
          GITHUB_JOB: producer.job,
          GITHUB_RUN_ID: "321",
          GITHUB_RUN_ATTEMPT: "2",
          TARGET_SHA: targetSha,
          TAG: tag,
          MISMATCH_PATH: raw,
          OUTCOME: "failure",
        },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    return readOutputs(output);
  }
  const raw = recorder("start").path!;
  const out = join(runnerTemp, producer.step + String(connected));
  mkdirSync(out);
  const inputs: Record<string, string> = {
    repo: root,
    auditor: repoRoot,
    checkout: repoRoot,
    domain: "hooks",
    "skip-module-tests": "false",
    "allow-stale-review": "false",
    command: "bundle",
    sha: targetSha,
    tag,
    "main-ref": "HEAD",
    out,
    "mismatch-path": connected ? raw : "",
  };
  const file =
    ".github/actions/" + (source ? "conformance" : "release") + "/action.yml";
  function action(name: string, status: number) {
    const checked = lookupWorkflowStep(
      readRepoText(file),
      file,
      ACTION_JOB,
      name,
    );
    const mapped = { ...env };
    for (const [key, value] of Object.entries(checked.step.env ?? {})) {
      const match = /^\$\{\{ inputs\.([\w-]+) \}\}$/.exec(value);
      assert.ok(match, value);
      mapped[key] = inputs[match[1]!] ?? "";
    }
    const result = runWorkflowStep(checked, {
      cwd: root,
      env: mapped,
      timeout: 180000,
    });
    const log = result.stdout + result.stderr;
    assert.equal(result.status, status, log);
    return log;
  }
  if (!source) action("Build the hook verifier", 0);
  const log = action(source ? "Run conformance" : "Run", 1);
  const diagnostic = (
    source
      ? /module-rebuild-manifest\] hooks\/BUILD-SHA256SUMS: this source builds agx-darwin-amd64 as sha256 ([0-9a-f]{64})/
      : /hookbuild: agx-darwin-amd64 built as sha256 ([0-9a-f]{64})/
  ).exec(log);
  assert.ok(diagnostic, log);
  const report = recorder("record", raw);
  if (!connected) {
    assert.equal(existsSync(raw), false);
    assert.deepEqual(report, {});
    return;
  }
  assert.ok(report.path, "missing " + producer.kind + " bridge");
  return {
    bytes: readFileSync(report.path),
    name: report.name,
    observed: diagnostic[1],
  };
}

for (const producer of [failureProducers[0], failureProducers[1]]) {
  test(
    "real pinned " +
      producer.kind +
      " reaches recovery only through its action and recorder",
    { skip: !posix },
    async (t) => {
      const target = release();
      const h = await transport(t, target);
      sh(target.root, "git", "checkout", "--detach", target.targetSha);
      const d = h.reset(producer);
      const report = produce(target, producer, true)!;
      assert.equal(report.name, d.artifact.name);
      const { path } = await h.discover();
      writeFileSync(join(path, "failure.json"), report.bytes);
      assert.deepEqual(await h.verify(path), {
        ...d.record,
        observed: report.observed,
      });
      const absent = produce(target, producer, false);
      assert.equal(absent, undefined);
      d.pages[artifacts] = { total_count: 0, artifacts: [] };
      await assert.rejects(h.discover(), /one failure artifact/);
    },
  );
}

test("a later version cannot use its own parent as a recovery target", async (t) => {
  const target = release();
  sh(target.root, "git", "checkout", "--detach", target.targetSha);
  target.baseSha = commitFiles(
    target.root,
    { ...manifestFiles("1.2.5") },
    "chore(release): v1.2.5 [skip ci]",
  );
  const h = await transport(t, target);
  await assert.rejects(h.discover(), /differs from resume selection/);
});

// Run 321 always has a usable report. It must never rescue a failed
// attempt of the newer checking run, even though that run is still active.
async function selfDispatch(t: TestContext, attempt: number) {
  const target = release();
  const h = await transport(t, target);
  const d = h.reset();
  const active = {
    ...d.run,
    id: 322,
    run_number: 9,
    run_attempt: attempt,
    status: "in_progress",
    conclusion: null,
  };
  const listing = { total_count: 2, workflow_runs: [d.run, active] };
  d.pages[runs] = listing;
  d.pages["actions/runs/322"] = active;
  const output = join(target.runnerTemp, "output");
  async function reader(phase: string, path = "") {
    writeFileSync(output, "");
    const result = await runCommand(
      process.execPath,
      [join(import.meta.dirname, "recovery-evidence.ts"), phase],
      {
        cwd: target.root,
        env: {
          PATH: process.env.PATH,
          GITHUB_TOKEN: "fixture",
          GITHUB_API_URL: h.url,
          GITHUB_OUTPUT: output,
          GITHUB_REPOSITORY: repository,
          GITHUB_EVENT_NAME: "workflow_dispatch",
          GITHUB_REF: "refs/heads/main",
          GITHUB_WORKFLOW_REF: repository + "/" + workflow + "@refs/heads/main",
          GITHUB_RUN_ID: "322",
          GITHUB_RUN_ATTEMPT: String(attempt),
          RUNNER_TEMP: target.runnerTemp,
          BASE_SHA: target.baseSha,
          TARGET_SHA: target.targetSha,
          TAG: tag,
          RELEASE_AUTHOR: target.author,
          RECOVERY_PATH: path,
          DOWNLOAD_OUTCOME: "success",
        },
      },
    );
    if (result.status !== 0) {
      assert.deepEqual(readOutputs(output), {});
      throw new Error(result.stderr.toString());
    }
    return readOutputs(output);
  }
  return { d, h, reader, active };
}

test("the trusted release reader excludes only the first active self dispatch", async (t) => {
  const { d, h, reader } = await selfDispatch(t, 1);
  await assert.rejects(h.discover(), /completed failure/);
  const request = await reader("discover");
  assert.equal(request.runId, "321");
  assert.equal(request.artifactId, "99");
  writeFileSync(join(request.path!, "failure.json"), JSON.stringify(d.record));
  const result = await reader("verify", request.path);
  assert.deepEqual(result, d.record);
});

async function rerun(t: TestContext, attempt = 2) {
  const { d, reader, active } = await selfDispatch(t, attempt);
  const previous = attempt - 1;
  const route = "actions/runs/322/attempts/" + previous;
  const prior = { ...d.run, id: 322, run_number: 9, run_attempt: previous };
  const record = { ...d.record, runId: "322", attempt: String(previous) };
  const job = { ...d.failed, id: 56, run_id: 322, run_attempt: previous };
  const artifact = {
    ...d.artifact,
    id: 100,
    name: failureArtifactName(record),
    workflow_run: { ...d.artifact.workflow_run, id: 322 },
  };
  const listing = { total_count: 1, artifacts: [artifact] };
  d.pages[route] = prior;
  d.pages[route + "/jobs"] = { total_count: 1, jobs: [job] };
  d.pages["actions/runs/322/artifacts"] = listing;
  return { d, reader, active, route, prior, record, job, listing };
}

test("an active rerun cannot fall back to run 321 when run 322 failed without a report", async (t) => {
  const { reader, listing } = await rerun(t);
  listing.total_count = 0;
  listing.artifacts = [];
  await assert.rejects(reader("discover"), /one failure artifact/);
});

test("an active rerun binds and rechecks the exact prior attempt, job, artifact and report", async (t) => {
  const { reader, d, record, prior, active } = await rerun(t);
  const request = await reader("discover");
  assert.equal(request.runId, "322");
  assert.equal(request.attempt, "1");
  assert.equal(request.artifactId, "100");
  const file = join(request.path!, "failure.json");
  writeFileSync(file, JSON.stringify(d.record));
  await assert.rejects(
    reader("verify", request.path),
    /wrong failure report identity/,
  );
  writeFileSync(file, JSON.stringify(record));
  assert.deepEqual(await reader("verify", request.path), record);
  prior.conclusion = "cancelled";
  await assert.rejects(reader("verify", request.path), /completed failure/);
  prior.conclusion = "failure";
  d.pages["actions/runs/322"] = { ...active, run_attempt: 3 };
  await assert.rejects(reader("verify", request.path), /current attempt/);
});

test("an active rerun rejects missing or conflicting attempt evidence without searching further", async (t) => {
  const { d, reader, route, prior, job, listing, record } = await rerun(t, 3);
  delete d.pages[route];
  await assert.rejects(reader("discover"), /403/);
  for (const change of [
    { id: 321 },
    { run_number: 8 },
    { run_attempt: 1 },
    { head_sha: "f".repeat(40) },
    {
      repository: { id: 43, full_name: repository },
      head_repository: { id: 43, full_name: repository },
    },
  ]) {
    d.pages[route] = { ...prior, ...change };
    await assert.rejects(reader("discover"), /previous attempt identity/);
  }
  d.pages[route] = { ...prior, workflow_id: 30 };
  await assert.rejects(reader("discover"), /canonical release run/);
  for (const change of [{ status: "queued" }, { conclusion: "success" }]) {
    d.pages[route] = { ...prior, ...change };
    await assert.rejects(reader("discover"), /completed failure/);
  }
  d.pages[route] = prior;
  job.steps[0]!.conclusion = "skipped";
  await assert.rejects(reader("discover"), /failed producer/);
  job.steps[0]!.conclusion = "failure";
  job.run_attempt = 1;
  await assert.rejects(reader("discover"), /job identity/);
  job.run_attempt = 2;
  listing.artifacts[0]!.name = failureArtifactName({ ...record, attempt: "1" });
  await assert.rejects(reader("discover"), /one failure artifact/);
  d.pages[runs] = { total_count: 1, workflow_runs: [d.run] };
  await assert.rejects(reader("discover"), /checking release run/);
});

test("the original dispatch built a child and a newer failed attempt with no artifact blocks it", async (t) => {
  const target = release();
  const h = await transport(t, target);
  const d = h.reset();
  d.run.head_sha =
    d.failed.head_sha =
    d.artifact.workflow_run.head_sha =
      target.parent;
  const request = await h.discover();
  writeFileSync(join(request.path, "failure.json"), JSON.stringify(d.record));
  assert.deepEqual(await h.verify(request.path), d.record);

  const newer = { ...d.run, id: 322, run_number: 9, head_sha: target.baseSha };
  d.pages[runs] = { total_count: 2, workflow_runs: [d.run, newer] };
  d.pages["actions/runs/322"] = newer;
  d.pages[jobs.replace("321", "322")] = {
    total_count: 1,
    jobs: [{ ...d.failed, run_id: 322, head_sha: target.baseSha }],
  };
  d.pages[artifacts.replace("321", "322")] = { total_count: 0, artifacts: [] };
  await assert.rejects(h.discover(), /one failure artifact/);
});

test("the producer job and ordered recorder handoff must be unambiguous", async (t) => {
  const h = await transport(t, release());
  const d = h.reset();
  d.pages[jobs] = {
    total_count: 2,
    jobs: [d.failed, { ...d.failed, id: 56, conclusion: "success" }],
  };
  await assert.rejects(h.discover(), /ambiguous producer job/);
  h.reset().failed.steps.reverse();
  await assert.rejects(h.discover(), /mismatch handoff/);
});

test("recovery evidence validates row/id types, annotated tags, rulesets, run boundaries, artifacts, and in-process checkingRun", async (t) => {
  const target = release();
  const h = await transport(t, target);

  // Target validation before API calls.
  await assert.rejects(
    discoverRecovery(h.client, { ...target, baseSha: "short" }),
    /invalid recovery target/,
  );
  await assert.rejects(
    discoverRecovery(h.client, { ...target, targetSha: "short" }),
    /invalid recovery target/,
  );
  await assert.rejects(
    discoverRecovery(h.client, { ...target, runnerTemp: "relative/tmp" }),
    /invalid recovery target/,
  );
  await assert.rejects(
    discoverRecovery(h.client, { ...target, tag: "bad-tag" }),
    /canonical published tag/,
  );

  // row() and id() guards + workflow path + 1000-run cap + duplicate run_number.
  for (const [label, mutate, expected] of [
    [
      "ref.object null",
      (d: ReturnType<typeof h.reset>) =>
        ((d.ref as Record<string, unknown>).object = null),
      /invalid GitHub evidence object/,
    ],
    [
      "ref.object array",
      (d: ReturnType<typeof h.reset>) =>
        ((d.ref as Record<string, unknown>).object = []),
      /invalid GitHub evidence object/,
    ],
    [
      "ref.object primitive",
      (d: ReturnType<typeof h.reset>) =>
        ((d.ref as Record<string, unknown>).object = "x"),
      /invalid GitHub evidence object/,
    ],
    [
      "workflow id zero",
      (d: ReturnType<typeof h.reset>) =>
        ((
          d.pages["actions/workflows/release.lock.yml"] as Record<
            string,
            unknown
          >
        ).id = 0),
      /invalid GitHub evidence id/,
    ],
    [
      "workflow id float",
      (d: ReturnType<typeof h.reset>) =>
        ((
          d.pages["actions/workflows/release.lock.yml"] as Record<
            string,
            unknown
          >
        ).id = 1.5),
      /invalid GitHub evidence id/,
    ],
    [
      "workflow id string",
      (d: ReturnType<typeof h.reset>) =>
        ((
          d.pages["actions/workflows/release.lock.yml"] as Record<
            string,
            unknown
          >
        ).id = "29"),
      /invalid GitHub evidence id/,
    ],
    [
      "wrong workflow path",
      (d: ReturnType<typeof h.reset>) =>
        ((
          d.pages["actions/workflows/release.lock.yml"] as Record<
            string,
            unknown
          >
        ).path = ".github/workflows/other.yml"),
      /not the canonical release workflow/,
    ],
    [
      "wrong ref name",
      (d: ReturnType<typeof h.reset>) => (d.ref.ref = "refs/tags/v0.0.0"),
      /protected tag does not name/,
    ],
    [
      "wrong ref object type",
      (d: ReturnType<typeof h.reset>) => (d.ref.object.type = "blob"),
      /protected tag does not name/,
    ],
    [
      "head_repository id mismatch",
      (d: ReturnType<typeof h.reset>) =>
        (d.run.head_repository = { id: 99, full_name: repository }),
      /not a canonical release run/,
    ],
    [
      "non-string head_sha",
      (d: ReturnType<typeof h.reset>) =>
        ((d.run as Record<string, unknown>).head_sha = 42),
      /not a canonical release run/,
    ],
    [
      "duplicate run_number",
      (d: ReturnType<typeof h.reset>) =>
        (d.pages[runs] = {
          total_count: 2,
          workflow_runs: [d.run, { ...d.run, id: 399 }],
        }),
      /ambiguous release run order/,
    ],
    [
      "job head_sha mismatch",
      (d: ReturnType<typeof h.reset>) => (d.failed.head_sha = target.parent),
      /wrong release job identity/,
    ],
    [
      "missing job steps array",
      (d: ReturnType<typeof h.reset>) =>
        ((d.failed as Record<string, unknown>).steps = "none"),
      /missing release steps/,
    ],
    [
      "producer step still in progress",
      (d: ReturnType<typeof h.reset>) =>
        (d.failed.steps[0]!.status = "in_progress"),
      /expected one failed producer/,
    ],
    [
      "handoff step still in progress",
      (d: ReturnType<typeof h.reset>) =>
        (d.failed.steps[1]!.status = "in_progress"),
      /missing successful mismatch handoff/,
    ],
    [
      "duplicate handoff step",
      (d: ReturnType<typeof h.reset>) =>
        d.failed.steps.push({ ...d.failed.steps[1]! }),
      /missing successful mismatch handoff/,
    ],
    [
      "artifact name non-string",
      (d: ReturnType<typeof h.reset>) =>
        ((d.artifact as Record<string, unknown>).name = 7),
      /invalid artifact name/,
    ],
    [
      "artifact wrong repository_id",
      (d: ReturnType<typeof h.reset>) =>
        (d.artifact.workflow_run.repository_id = 999),
      /wrong artifact identity/,
    ],
    [
      "artifact wrong head_branch",
      (d: ReturnType<typeof h.reset>) =>
        (d.artifact.workflow_run.head_branch = "other"),
      /wrong artifact identity/,
    ],
    [
      "artifact wrong head_sha",
      (d: ReturnType<typeof h.reset>) =>
        (d.artifact.workflow_run.head_sha = target.parent),
      /wrong artifact identity/,
    ],
    [
      "artifact non-string expires_at",
      (d: ReturnType<typeof h.reset>) =>
        ((d.artifact as Record<string, unknown>).expires_at = 123),
      /expired release failure artifact/,
    ],
    [
      "artifact digest leading text",
      (d: ReturnType<typeof h.reset>) =>
        (d.artifact.digest = "x" + d.artifact.digest),
      /invalid artifact digest/,
    ],
    [
      "artifact digest trailing text",
      (d: ReturnType<typeof h.reset>) =>
        (d.artifact.digest = d.artifact.digest + "x"),
      /invalid artifact digest/,
    ],
    [
      "artifact digest non-string",
      (d: ReturnType<typeof h.reset>) =>
        ((d.artifact as Record<string, unknown>).digest = 123),
      /invalid artifact digest/,
    ],
  ] as [string, (d: ReturnType<typeof h.reset>) => void, RegExp][]) {
    const d = h.reset();
    mutate(d);
    await assert.rejects(h.discover(), expected, label);
  }

  // Annotated tag resolution + bad annotated sha.
  {
    const d = h.reset();
    const tagObj = "e".repeat(40);
    d.ref.object = { type: "tag", sha: tagObj };
    d.pages["git/tags/" + tagObj] = {
      sha: tagObj,
      object: { type: "commit", sha: target.targetSha },
    };
    await h.discover();

    d.pages["git/tags/" + tagObj] = {
      sha: "f".repeat(40),
      object: { type: "commit", sha: target.targetSha },
    };
    await assert.rejects(h.discover(), /invalid annotated tag identity/);
  }

  // Rulesets: skip inactive/branch/mismatched-detail rulesets, accept ~ALL and refs/tags/* and mixed include list.
  for (const include of [
    ["~ALL"],
    ["refs/tags/*"],
    ["refs/tags/other", "refs/tags/v*"],
  ]) {
    const d = h.reset();
    const inactive = { id: 10, target: "tag", enforcement: "evaluate" };
    const branch = { id: 11, target: "branch", enforcement: "active" };
    const mismatchId = { id: 12, target: "tag", enforcement: "active" };
    const mismatchTarget = { id: 13, target: "tag", enforcement: "active" };
    const good = {
      id: 14,
      target: "tag",
      enforcement: "active",
      conditions: { ref_name: { include, exclude: [] } },
      rules: [{ type: "creation" }, { type: "update" }, { type: "deletion" }],
    };
    d.pages.rulesets = [inactive, branch, mismatchId, mismatchTarget, good];
    d.pages["rulesets/12"] = { ...good, id: 999 };
    d.pages["rulesets/13"] = { ...good, id: 13, target: "branch" };
    d.pages["rulesets/14"] = good;
    await h.discover();
  }

  // Non-producer job, non-failing producer job, unrelated artifact, and earlier-attempt artifact of same run are skipped cleanly.
  {
    const d = h.reset();
    d.pages[jobs] = {
      total_count: 3,
      jobs: [
        { ...d.failed, id: 50, name: "summary", conclusion: "success" },
        {
          ...d.failed,
          id: 51,
          name: failureProducers[3]!.job,
          status: "in_progress",
          conclusion: null,
        },
        d.failed,
      ],
    };
    const earlierAttemptArtifact = {
      ...d.artifact,
      id: 98,
      name: failureArtifactName({ ...d.record, attempt: "1" }),
    };
    const unrelatedArtifact = { ...d.artifact, id: 97, name: "other-logs" };
    d.pages[artifacts] = {
      total_count: 3,
      artifacts: [unrelatedArtifact, earlierAttemptArtifact, d.artifact],
    };
    await h.discover();

    // Artifact from an earlier attempt of a DIFFERENT runId is NOT ignored and triggers conflict.
    d.pages[artifacts] = {
      total_count: 2,
      artifacts: [
        {
          ...d.artifact,
          id: 96,
          name: failureArtifactName({
            ...d.record,
            runId: "999",
            attempt: "1",
          }),
        },
        d.artifact,
      ],
    };
    await assert.rejects(h.discover(), /expected one failure artifact/);
  }

  // In-process checkingRun (attempt 1 skipped, attempt 2 inspects previous attempt, conflicting checkingRun rejected).
  {
    const d = h.reset();
    const self1 = {
      ...d.run,
      id: 322,
      run_number: 9,
      run_attempt: 1,
      status: "in_progress",
      conclusion: null,
    };
    d.pages[runs] = { total_count: 2, workflow_runs: [d.run, self1] };
    d.pages["actions/runs/322"] = self1;
    const found = await discoverRecovery(h.client, {
      ...target,
      checkingRun: { runId: "322", attempt: "1" },
    });
    assert.equal(found.runId, "321");

    // Attempt 2 checks previous attempt 1 of run 322 in-process.
    const self2 = { ...self1, run_attempt: 2 };
    const prev1 = { ...d.run, id: 322, run_number: 9, run_attempt: 1 };
    const prevRecord = { ...d.record, runId: "322", attempt: "1" };
    d.pages[runs] = { total_count: 2, workflow_runs: [d.run, self2] };
    d.pages["actions/runs/322"] = self2;
    d.pages["actions/runs/322/attempts/1"] = prev1;
    d.pages["actions/runs/322/attempts/1/jobs"] = {
      total_count: 1,
      jobs: [{ ...d.failed, id: 56, run_id: 322, run_attempt: 1 }],
    };
    d.pages["actions/runs/322/artifacts"] = {
      total_count: 1,
      artifacts: [
        {
          ...d.artifact,
          id: 100,
          name: failureArtifactName(prevRecord),
          workflow_run: { ...d.artifact.workflow_run, id: 322 },
        },
      ],
    };
    const rerunFound = await discoverRecovery(h.client, {
      ...target,
      checkingRun: { runId: "322", attempt: "2" },
    });
    assert.equal(rerunFound.runId, "322");
    assert.equal(rerunFound.attempt, "1");

    // Conflicting checkingRun status fails.
    d.pages[runs] = {
      total_count: 2,
      workflow_runs: [
        d.run,
        { ...self2, status: "completed", conclusion: "failure" },
      ],
    };
    await assert.rejects(
      discoverRecovery(h.client, {
        ...target,
        checkingRun: { runId: "322", attempt: "2" },
      }),
      /missing or conflicting checking release run/,
    );
  }

  // verifyRecovery path anchor checks and record.job mismatch (same step & kind, different job).
  {
    const d = h.reset(failureProducers[1]!);
    const { path } = await h.discover();
    writeFileSync(
      join(path, "failure.json"),
      JSON.stringify({ ...d.record, job: failureProducers[2]!.job }),
    );
    await assert.rejects(h.verify(path), /wrong failure report identity/);

    for (const badDir of ["xrecovery-123456", "recovery-123456x"]) {
      const badPath = join(target.runnerTemp, badDir, "download");
      mkdirSync(badPath, { recursive: true });
      await assert.rejects(
        h.verify(badPath),
        /expected private download directory/,
      );
    }
  }
});
