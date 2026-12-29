// A Git install keeps the last publication even when the checkout contains
// newer native builds. Only the release transport is local to this test.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix, relative } from "node:path";
import { test, type TestContext } from "node:test";
import { fixtureGitEnv, git } from "../conformance/testing/git-checkout.ts";
import {
  CHECKSUMS_NAME,
  checksumAssetNames,
  expectedAssetNames,
  fileDigest,
  HOOK_BINARIES,
  pluginTarballName,
} from "../release/assets.ts";
import {
  failureArtifactName,
  failureProducers,
  type FailureRecord,
} from "../release/failure-record.ts";
import { GithubClient, runCommand } from "../release/github.ts";
import { BUILD_RECORD, SHIPPED_RECORD } from "../release/runtime-record.ts";
import {
  commitFiles,
  initRepo,
  MANIFEST_PATHS,
  manifestFiles,
  repoRoot,
  runtimeSums,
  scratchDir,
  startServer,
} from "../release/testing/support.ts";
import { readSnapshotAt } from "../release/version.ts";
import { JOB_ORDER } from "./ci-areas.ts";
import type { HookStage } from "./ci-hook-stage.ts";
import { withStagedHooks } from "./ci-published-hooks.ts";
import {
  lookupWorkflowStep,
  runWorkflowStep,
  workflowShellSkip,
} from "./testing/workflow-steps.ts";

const windows = process.platform === "win32";
const matrix = windows ? "windows" : "linux";
const fields = windows ? 4 : 8;
const arch = process.arch === "x64" ? "amd64" : process.arch;
const host = `agx-${windows ? "windows" : process.platform}-${arch}${windows ? ".exe" : ""}`;
const nonHost = windows ? "agx-darwin-arm64" : "agx-windows-arm64.exe";
const copilot = "hooks/hooks.copilot.json";
const source = "hooks/go/cmd/hook/main.go";
const hostTest = "TestBuildHostMatchesManifest";

function build(root: string, program: string, ...args: string[]) {
  return execFileSync(program, args, {
    cwd: root,
    env: { ...fixtureGitEnv(), AGX_REPO_ROOT: root, GOPROXY: "off" },
    encoding: "utf8",
  });
}

function commit(root: string, message: string, ...paths: string[]) {
  git(root, "add", "--", ...paths);
  git(root, "commit", "-qm", message);
  return git(root, "rev-parse", "HEAD").trim();
}

function repoFiles(dir: string, predicate: (rel: string) => boolean): string[] {
  // Inside a Stryker sandbox (.stryker-tmp/sandbox-*), repoRoot has no .git
  // entry and sits under a gitignored directory, so `git ls-files` returns
  // nothing; walk the copied tree directly in that case.
  if (existsSync(join(repoRoot, ".git"))) {
    return git(repoRoot, "ls-files", "-z", "--", dir)
      .split("\0")
      .filter((rel) => rel !== "" && predicate(rel));
  }
  const base = join(repoRoot, dir);
  return readdirSync(base, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      posix.join(
        dir,
        relative(base, join(entry.parentPath, entry.name)).replaceAll(
          "\\",
          "/",
        ),
      ),
    )
    .filter(predicate)
    .sort();
}

function baseline(root: string) {
  initRepo(root);
  const sources = repoFiles(
    "hooks/go",
    (path) =>
      path.endsWith(".go") &&
      (!path.endsWith("_test.go") ||
        path.startsWith("hooks/go/internal/hookbuild/")),
  );
  for (const path of [
    ...sources,
    "hooks/go/go.mod",
    "hooks/go/digest-exclude",
    "hooks/go/Makefile",
    ...MANIFEST_PATHS,
    "hooks.json",
    "hooks/hooks.claude.json",
    "hooks/hooks.codex.json",
    copilot,
    "hooks/fetch-hook.ps1",
    "hooks/run-hook.cmd",
    "bin/agx",
  ]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    copyFileSync(join(repoRoot, path), join(root, path));
  }
  git(root, "add", ".");
  git(root, "update-index", "--chmod=+x", "bin/agx", "hooks/run-hook.cmd");
  build(root, "make", "-C", "hooks/go", "build-all");
  // Promote only inside the disposable repository. The real checkout may
  // already have a release record that differs from its source build.
  copyFileSync(join(root, BUILD_RECORD), join(root, SHIPPED_RECORD));
  return commit(root, "published baseline", BUILD_RECORD, SHIPPED_RECORD);
}

async function freezeRelease(t: TestContext, root: string, sha: string) {
  const tag = "v" + (await readSnapshotAt(root, sha)).raw;
  git(root, "tag", tag, sha);
  const shipped = readFileSync(join(root, SHIPPED_RECORD));
  const digests = new Map(
    HOOK_BINARIES.map((name) => [
      name,
      fileDigest(join(root, "hooks/bin", name)),
    ]),
  );
  const runtime = readFileSync(join(root, "hooks/bin", host));
  const archivePath = join(scratchDir("agentics-archive-"), "plugin.tar.gz");
  // Include the built Windows launcher without tracking native outputs.
  git(
    root,
    "archive",
    "--format=tar.gz",
    `--output=${archivePath}`,
    `--prefix=agentics-plugin-${tag}/bin/`,
    "--add-file=bin/agx.exe",
    `${sha}:bin`,
  );
  const archive = readFileSync(archivePath);
  const plugin = pluginTarballName(tag);
  digests.set(plugin, fileDigest(archivePath));
  // The source archive and notices aren't downloaded by compatibility checks.
  const sums = checksumAssetNames(tag)
    .map((name) => `${digests.get(name) ?? "0".repeat(64)}  ${name}\n`)
    .join("");
  const assets = expectedAssetNames(tag).map((name, i) => ({
    name,
    id: i + 1,
  }));
  const api = "/repos/muehz/agentics/releases";
  const release = JSON.stringify({
    id: 42,
    tag_name: tag,
    target_commitish: sha,
    draft: false,
    prerelease: false,
    published_at: "2026-06-01T00:00:00Z",
    assets,
  });
  const asset = (name: string) =>
    `${api}/assets/${assets.find((a) => a.name === name)!.id}`;
  const metadata = [`${api}/tags/${tag}`, asset(CHECKSUMS_NAME)];
  const manifest = `/${tag}/${CHECKSUMS_NAME}`;
  const download = `/${tag}/${host}`;
  const responses = new Map<string, string | Buffer>([
    [metadata[0]!, release],
    [metadata[1]!, sums],
    [asset(plugin), archive],
    [manifest, sums],
    [download, runtime],
  ]);
  const server = await startServer((req, _, res) => {
    const body = responses.get(req.url!);
    if (req.method !== "GET" || !body) res.writeHead(404).end();
    else res.end(body);
  });
  t.after(server.close);
  return {
    shipped,
    digests,
    metadata,
    download,
    requests: server.requests,
    cleanRequests: [
      ...metadata,
      ...(windows ? [asset(plugin)] : []),
      manifest,
      download,
    ],
    fixture: { releaseUrl: server.url },
    input: {
      root,
      sha,
      event: "push",
      ref: "refs/heads/main",
      expectedTag: "",
      runId: "713",
      client: new GithubClient({ token: "fixture", apiUrl: server.url }),
    },
  };
}

function rebuild(
  t: TestContext,
  root: string,
  release: Awaited<ReturnType<typeof freezeRelease>>,
) {
  appendFileSync(join(root, source), "\n// A change after publication.\n");
  build(root, "make", "-C", "hooks/go", "build-all");
  assert.deepEqual(readFileSync(join(root, SHIPPED_RECORD)), release.shipped);
  const sha = commit(
    root,
    "change hook source and regenerate build record",
    source,
    BUILD_RECORD,
  );
  assert.equal(
    git(root, "diff", "--name-only", release.input.sha, sha),
    `${BUILD_RECORD}\n${source}\n`,
  );
  for (const name of HOOK_BINARIES) {
    const next = fileDigest(join(root, "hooks/bin", name));
    assert.notEqual(next, release.digests.get(name), name);
    if (name === host)
      t.diagnostic(
        `${name} released ${release.digests.get(name)}, rebuilt ${next}`,
      );
  }
  const verification = build(root, "make", "-C", "hooks/go", "verify");
  assert.match(verification, /Runtime builds match hooks\/BUILD-SHA256SUMS/);
  const result = build(
    root,
    "go",
    "-C",
    "hooks/go",
    "test",
    "-json",
    "-count=1",
    "-run",
    `^${hostTest}$`,
    "./internal/hookbuild",
  );
  const actions = result
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter(
      (event) =>
        event.Package ===
          "github.com/muehz/agentics/hooks/go/internal/hookbuild" &&
        event.Test === hostTest &&
        ["pass", "fail", "skip"].includes(event.Action),
    )
    .map((event) => event.Action);
  assert.deepEqual(actions, ["pass"], result);
  t.diagnostic(
    `make verify passed with six divergent runtimes. ${hostTest}: ${actions[0]}`,
  );
  return sha;
}

// A fixed invocation independently checks the provider response after Validate.
// Even a candidate with a changed registration cannot supply shell syntax.
async function checkCopilot({ root, env }: HookStage) {
  for (const dangerous of [false, true]) {
    const payload = dangerous
      ? "pre-tool-use-dangerous.json"
      : "pre-tool-use.json";
    const input = readFileSync(
      join(repoRoot, "hooks/go/surfaces/copilot/payloads", payload),
    );
    const result = await runCommand(
      windows ? "cmd.exe" : "/bin/bash",
      [
        ...(windows
          ? ["/d", "/c", "hooks\\run-hook.cmd"]
          : ["hooks/run-hook.cmd"]),
        "copilot",
        "pre-tool",
      ],
      { cwd: root, env, input },
    );
    assert.ifError(result.spawnError);
    assert.equal(result.status, 0, result.output.toString());
    assert.equal(result.stderr.length, 0);
    if (!dangerous)
      assert.equal(
        result.stdout.length,
        0,
        "Copilot must allow the benign call",
      );
    else {
      const denial = JSON.parse(result.stdout.toString());
      assert.equal(denial.permissionDecision, "deny");
      assert.match(
        denial.permissionDecisionReason,
        /^\[commands\] 1 blocking threat\(s\) detected: destructive_file_ops - /,
      );
    }
  }
}

test("a source rebuild preserves published Copilot dispatch across fresh Git installations", async (t) => {
  const root = realpathSync(scratchDir("agentics-transition-"));
  const hooktool = join(
    scratchDir("agentics-trusted-"),
    windows ? "hooktool.exe" : "hooktool",
  );
  build(
    repoRoot,
    "go",
    "-C",
    "hooks/go",
    "build",
    "-o",
    hooktool,
    "./cmd/hooktool",
  );
  const release = await freezeRelease(t, root, baseline(root));
  const expected = ["cold", "offline"].map(
    (phase) => `exercised ${fields} ${matrix} compatibility fields (${phase})`,
  );

  // Establish that the frozen publication works before changing the source.
  const control: string[] = [];
  await withStagedHooks(
    release.input,
    async (stage) => {
      const result = await runCommand(
        hooktool,
        [
          "compatibility",
          "--repo",
          stage.root,
          "--os",
          matrix,
          "--fixtures",
          repoRoot,
          "--phase",
          stage.phase,
        ],
        { env: stage.env, cwd: stage.root },
      );
      assert.ifError(result.spawnError);
      assert.equal(result.status, 0, result.output.toString());
      control.push(result.stdout.toString().trim());
      await checkCopilot(stage);
    },
    release.fixture,
  );
  assert.deepEqual(control, expected);
  assert.deepEqual(
    release.requests.map((r) => r.url),
    release.cleanRequests,
  );
  t.diagnostic(
    `Frozen publication: ${control.join(", ")}. Copilot allowed benign input and denied destructive_file_ops.`,
  );

  const clean = rebuild(t, root, release);
  function negative(path: string, change: (text: string) => string) {
    const file = join(root, path);
    writeFileSync(file, change(readFileSync(file, "utf8")));
    const sha = commit(root, "change only " + path, path);
    assert.equal(git(root, "rev-parse", sha + "^").trim(), clean);
    assert.equal(git(root, "diff", "--name-only", clean, sha), path + "\n");
    git(root, "checkout", "-q", "--detach", clean);
    return sha;
  }
  const stale = negative(SHIPPED_RECORD, (text) => {
    const hash = release.digests.get(nonHost)!;
    return text.replace(hash, (hash[0] === "0" ? "1" : "0") + hash.slice(1));
  });
  const field = windows ? "powershell" : "bash";
  const unsupported = negative(copilot, (text) =>
    text.replace(new RegExp(`("${field}"[^\\n]*copilot pre-tool)"`), '$1-v2"'),
  );

  function unchanged() {
    assert.equal(git(root, "rev-parse", "HEAD").trim(), clean);
    assert.equal(
      git(root, "status", "--porcelain", "--untracked-files=no"),
      "",
    );
    assert.deepEqual(readFileSync(join(root, SHIPPED_RECORD)), release.shipped);
  }
  unchanged();
  const stages = new Set<string>();
  function trial(sha: string) {
    const start = release.requests.length;
    const requests = () => release.requests.slice(start).map((r) => r.url);
    const reports: string[] = [];
    const fetched: boolean[] = [];
    const input = {
      ...release.input,
      sha,
      compatibility: { hooktool, fixtures: repoRoot },
    };
    // The independent probe can itself cause a cold download. Take the
    // observation first so it can't supply missing dispatch evidence.
    const validation = withStagedHooks(
      input,
      async (stage, report?: string) => {
        if (stage.phase === "cold") stages.add(stage.root);
        fetched.push(requests().includes(release.download));
        reports.push(report?.trim() ?? "");
        await checkCopilot(stage);
      },
      release.fixture,
    ).finally(unchanged);
    return { validation, requests, reports, fetched };
  }

  await t.test(
    "Validate exercises the released matrix twice, cold then offline",
    async () => {
      const runs = [];
      for (let i = 0; i < 2; i++) {
        const run = trial(clean);
        const verified = await run.validation;
        assert.equal(verified.sha, clean);
        assert.deepEqual(verified.shipped, release.shipped);
        assert.deepEqual(run.requests(), release.cleanRequests);
        runs.push({ fetched: run.fetched, reports: run.reports });
      }
      assert.equal(stages.size, 2);
      for (const stage of stages) assert.ok(!existsSync(stage));
      assert.deepEqual(runs[0], runs[1]);
      assert.deepEqual(
        runs[0]!.fetched,
        [true, true],
        "Validate must dispatch before the independent Copilot probe",
      );
      assert.deepEqual(runs[0]!.reports, expected);
    },
  );

  await t.test(
    "a stale non-host digit stops validation before dispatch",
    async () => {
      const run = trial(stale);
      await assert.rejects(run.validation, (error: Error) =>
        error.message.includes(`published digest mismatch for ${nonHost}`),
      );
      assert.deepEqual(run.requests(), release.metadata);
      assert.deepEqual(run.fetched, []);
    },
  );

  await t.test("an unsupported Copilot invocation fails by event", async () => {
    const run = trial(unsupported);
    await assert.rejects(
      run.validation,
      new RegExp(`copilot preToolUse ${field}: unsupported hook "pre-tool-v2"`),
    );
    assert.deepEqual(run.fetched, []);
    assert.ok(!run.requests().includes(release.download));
  });
});

function parseGithubOutputs(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line) continue;
    const heredoc = /^([^=<]+)<<(.+)$/.exec(line);
    if (heredoc) {
      const value: string[] = [];
      for (i += 1; i < lines.length && lines[i] !== heredoc[2]; i++) {
        value.push(lines[i]!);
      }
      out[heredoc[1]!] = value.join("\n");
      continue;
    }
    const eq = line.indexOf("=");
    if (eq > 0) out[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return out;
}

function runSummaryFor(
  event: string,
  needs: Record<string, unknown>,
  env: Record<string, string>,
) {
  const dir = scratchDir("agentics-transition-summary-");
  const summaryFile = join(dir, "summary.md");
  const result = spawnSync(
    process.execPath,
    [
      join(import.meta.dirname, "ci-summary.ts"),
      "--needs-env",
      "AGX_CI_NEEDS_JSON",
      "--event-name-env",
      "GITHUB_EVENT_NAME",
      "--summary-env",
      "GITHUB_STEP_SUMMARY",
    ],
    {
      cwd: repoRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        AGX_CI_NEEDS_JSON: JSON.stringify(needs),
        GITHUB_EVENT_NAME: event,
        GITHUB_STEP_SUMMARY: summaryFile,
        AGX_PLATFORM_DIR: dir,
        AGX_PLATFORM_DOWNLOAD: "skipped",
        ...env,
      },
    },
  );
  const summary = existsSync(summaryFile)
    ? readFileSync(summaryFile, "utf8")
    : "";
  return { ...result, summary };
}

test("recovery transition enforces fresh timestamps end-to-end from published-hooks into Summary", async (t) => {
  const root = realpathSync(scratchDir("agentics-recovery-e2e-"));
  const hooktool = join(
    scratchDir("agentics-recovery-trusted-"),
    windows ? "hooktool.exe" : "hooktool",
  );
  build(
    repoRoot,
    "go",
    "-C",
    "hooks/go",
    "build",
    "-o",
    hooktool,
    "./cmd/hooktool",
  );
  const releaseSha = baseline(root);
  const tag = "v" + (await readSnapshotAt(root, releaseSha)).raw;
  const laterSha = commitFiles(root, { "notes.txt": "later docs\n" }, "docs");

  const digests = new Map(
    HOOK_BINARIES.map((name) => [
      name,
      fileDigest(join(root, "hooks/bin", name)),
    ]),
  );
  const runtime = readFileSync(join(root, "hooks/bin", host));
  const archivePath = join(
    scratchDir("agentics-rec-archive-"),
    "plugin.tar.gz",
  );
  git(
    root,
    "archive",
    "--format=tar.gz",
    `--output=${archivePath}`,
    `--prefix=agentics-plugin-${tag}/bin/`,
    "--add-file=bin/agx.exe",
    `${releaseSha}:bin`,
  );
  const archive = readFileSync(archivePath);
  const plugin = pluginTarballName(tag);
  digests.set(plugin, fileDigest(archivePath));
  const sums = checksumAssetNames(tag)
    .map((name) => `${digests.get(name) ?? "0".repeat(64)}  ${name}\n`)
    .join("");
  const assets = expectedAssetNames(tag).map((name, i) => ({
    name,
    id: i + 1,
  }));
  const publishedAt = "2026-06-01T10:00:00Z";
  let runCreatedAt = "2026-06-01T10:00:05Z";
  let runAttempt = 1;
  let dispatchSha = releaseSha;
  let denyRunRead = false;
  const api = "/repos/muehz/agentics/";
  const assetRoute = (name: string) =>
    `${api}releases/assets/${assets.find((a) => a.name === name)!.id}`;
  const server = await startServer((req, _, res) => {
    if (req.url === `${api}releases/tags/${tag}`) {
      return void res.end(
        JSON.stringify({
          id: 42,
          tag_name: tag,
          target_commitish: releaseSha,
          draft: false,
          prerelease: false,
          published_at: publishedAt,
          assets,
        }),
      );
    }
    if (
      req.url === assetRoute(CHECKSUMS_NAME) ||
      req.url === `/${tag}/${CHECKSUMS_NAME}`
    )
      return void res.end(sums);
    if (req.url === assetRoute(plugin)) return void res.end(archive);
    if (req.url === `/${tag}/${host}`) return void res.end(runtime);
    if (req.url === `${api}git/ref/tags/${tag}`) {
      return void res.end(
        JSON.stringify({
          ref: `refs/tags/${tag}`,
          object: { type: "commit", sha: releaseSha },
        }),
      );
    }
    if (req.url === `${api}actions/workflows/validate.yml`) {
      if (denyRunRead) return void res.writeHead(403).end("{}");
      return void res.end(
        JSON.stringify({ id: 41, path: ".github/workflows/validate.yml" }),
      );
    }
    if (req.url === `${api}actions/runs/713`) {
      if (denyRunRead) return void res.writeHead(403).end("{}");
      return void res.end(
        JSON.stringify({
          id: 713,
          workflow_id: 41,
          path: ".github/workflows/validate.yml",
          repository: { id: 22, full_name: "muehz/agentics" },
          head_repository: { id: 22, full_name: "muehz/agentics" },
          event: "workflow_dispatch",
          head_branch: "main",
          head_sha: dispatchSha,
          run_attempt: runAttempt,
          created_at: runCreatedAt,
          run_started_at: "2026-06-01T10:05:00Z",
        }),
      );
    }
    res.writeHead(404).end();
  });
  t.after(server.close);
  const client = new GithubClient({ token: "fixture", apiUrl: server.url });

  const makeDispatchNeeds = (verified: {
    sha: string;
    tag: string;
    publishedAt: string;
    recovery: { releaseSha: string; runId: string; createdAt: string };
  }) => {
    const scopeOutputs = {
      mode: "full",
      complete: "false",
      base: "",
      head: "",
      merge: "",
      reason: "event-full",
      areas: "",
      shards: '["hooks"]',
      ts_shards: '["ts-tools"]',
      race: "true",
      effective_selection:
        'full|false||||event-full||["hooks"]|["ts-tools"]|true',
    };
    const hostRecord = (platform: "linux" | "windows") => ({
      mode: "recovery",
      platform,
      event: "workflow_dispatch",
      ref: "refs/heads/main",
      run: verified.recovery.runId,
      attempt: String(runAttempt),
      dispatch_sha: verified.sha,
      expected_tag: tag,
      tag: verified.tag,
      release_sha: verified.recovery.releaseSha,
      created_at: verified.recovery.createdAt,
      published_at: verified.publishedAt,
      fields: platform === "linux" ? "8" : "4",
      digests: "6",
      rehearsed: "false",
      repair_tag: "",
      baseline_tag: "",
      baseline_sha: "",
      result: "recovery verified",
    });
    const needs: Record<string, unknown> = {};
    for (const id of JOB_ORDER) {
      if (id === "scope")
        needs[id] = { result: "success", outputs: scopeOutputs };
      else if (
        id === "pr-metadata" ||
        id === "pr-version-fields" ||
        id === "published-hooks-select"
      )
        needs[id] = { result: "skipped" };
      else if (id === "published-hooks-linux")
        needs[id] = { result: "success", outputs: hostRecord("linux") };
      else if (id === "published-hooks-windows")
        needs[id] = { result: "success", outputs: hostRecord("windows") };
      else needs[id] = { result: "success" };
    }
    return needs;
  };

  for (const [label, sha] of [
    ["resumed release commit", releaseSha],
    ["compatible later main commit", laterSha],
  ] as const) {
    dispatchSha = sha;
    const verified = await withStagedHooks(
      {
        root,
        sha,
        client,
        event: "workflow_dispatch",
        ref: "refs/heads/main",
        runId: "713",
        expectedTag: tag,
        compatibility: { hooktool, fixtures: repoRoot },
      },
      async () => {},
      { releaseUrl: server.url },
    );
    assert.ok(verified.recovery, label);
    const summary = runSummaryFor(
      "workflow_dispatch",
      makeDispatchNeeds({
        sha: verified.sha,
        tag: verified.tag,
        publishedAt: verified.publishedAt,
        recovery: verified.recovery,
      }),
      {
        GITHUB_RUN_ID: "713",
        GITHUB_RUN_ATTEMPT: String(runAttempt),
        GITHUB_REF: "refs/heads/main",
        GITHUB_SHA: sha,
        AGX_EXPECTED_RELEASE_TAG: tag,
        AGX_REPAIR_APPROVAL_OUTCOME: "skipped",
        AGX_REPAIR_APPROVAL_JSON: "{}",
      },
    );
    assert.equal(summary.status, 0, `${label}: ${summary.stderr}`);
    assert.match(summary.summary, new RegExp(`recovery verified \\(${tag}\\)`));
  }

  // A run created before publication that reruns after publication is rejected by both hook verification and Summary.
  runAttempt = 2;
  runCreatedAt = "2026-06-01T09:59:59Z";
  await assert.rejects(
    withStagedHooks(
      {
        root,
        sha: laterSha,
        client,
        event: "workflow_dispatch",
        ref: "refs/heads/main",
        runId: "713",
        expectedTag: tag,
        compatibility: { hooktool, fixtures: repoRoot },
      },
      async () => {},
      { releaseUrl: server.url },
    ),
    /created_at must be strictly after release published_at/,
  );
  const staleSummary = runSummaryFor(
    "workflow_dispatch",
    makeDispatchNeeds({
      sha: laterSha,
      tag,
      publishedAt,
      recovery: { releaseSha, runId: "713", createdAt: runCreatedAt },
    }),
    {
      GITHUB_RUN_ID: "713",
      GITHUB_RUN_ATTEMPT: "2",
      GITHUB_REF: "refs/heads/main",
      GITHUB_SHA: laterSha,
      AGX_EXPECTED_RELEASE_TAG: tag,
      AGX_REPAIR_APPROVAL_OUTCOME: "skipped",
      AGX_REPAIR_APPROVAL_JSON: "{}",
    },
  );
  assert.equal(staleSummary.status, 1);
  assert.match(staleSummary.stderr, /recovery-stale-run/);

  // Denying Actions run reads stops recovery before execution.
  runCreatedAt = "2026-06-01T10:00:05Z";
  denyRunRead = true;
  await assert.rejects(
    withStagedHooks(
      {
        root,
        sha: laterSha,
        client,
        event: "workflow_dispatch",
        ref: "refs/heads/main",
        runId: "713",
        expectedTag: tag,
        compatibility: { hooktool, fixtures: repoRoot },
      },
      async () => {},
      { releaseUrl: server.url },
    ),
    /Validate run evidence unavailable/,
  );
});

test("repair CLI enforces live approval, run/review read errors and Summary recheck", async (t) => {
  const root = scratchDir("agentics-repair-cli-");
  initRepo(root);
  git(root, "config", "core.filemode", "false");
  const prior = "v1.2.2";
  const failed = "v1.2.4";
  const priorSha = commitFiles(
    root,
    { ...manifestFiles("1.2.2"), [SHIPPED_RECORD]: runtimeSums("a") },
    "published",
  );
  git(root, "tag", prior, priorSha);
  const failedSums = runtimeSums("b");
  const scripts = [
    "hooks.json",
    "hooks/hooks.claude.json",
    "hooks/hooks.copilot.json",
    "hooks/hooks.codex.json",
    "hooks/fetch-hook.ps1",
    "hooks/run-hook.cmd",
    "bin/agx",
  ];
  commitFiles(
    root,
    {
      [BUILD_RECORD]: failedSums,
      ...Object.fromEntries(
        scripts.map((p) => [p, readFileSync(join(repoRoot, p), "utf8")]),
      ),
    },
    "dispatchers",
  );
  git(root, "update-index", "--chmod=+x", "bin/agx", "hooks/run-hook.cmd");
  git(root, "commit", "-q", "--allow-empty", "-m", "modes");
  const targetSha = commitFiles(
    root,
    { ...manifestFiles("1.2.4"), [SHIPPED_RECORD]: failedSums },
    `chore(release): ${failed} [skip ci]`,
  );
  git(root, "tag", failed, targetSha);
  const baseSha = commitFiles(root, { notes: "later\n" }, "docs");
  const headSha = commitFiles(
    root,
    { [BUILD_RECORD]: runtimeSums("d") },
    "fix build",
  );
  const mergeSha = git(
    root,
    "commit-tree",
    "HEAD^{tree}",
    "-p",
    baseSha,
    "-p",
    headSha,
    "-m",
    "test merge",
  ).trim();
  const title = `fix(release): recover ${failed} fix build`;
  const author = { id: 8, login: "submitter", type: "User" };
  const reviewer = { id: 9, login: "reviewer", type: "User" };
  const { name, ...producer } = failureProducers[0];
  const record: FailureRecord = {
    repository: "muehz/agentics",
    workflow: ".github/workflows/release.lock.yml",
    runId: "321",
    attempt: "2",
    targetSha,
    tag: failed,
    ...producer,
    asset: HOOK_BINARIES[0]!,
    expected: failedSums.slice(0, 64),
    observed: "a".repeat(64),
  };
  let approvalState = "APPROVED";
  let denyReviews = false;
  let denyRuns = false;
  const repoObj = { id: 42, full_name: "muehz/agentics" };
  const runObj = {
    id: 321,
    run_number: 8,
    run_attempt: 2,
    workflow_id: 29,
    path: ".github/workflows/release.lock.yml",
    event: "workflow_dispatch",
    head_branch: "main",
    head_sha: baseSha,
    status: "completed",
    conclusion: "failure",
    repository: repoObj,
    head_repository: repoObj,
  };
  const jobObj = {
    id: 55,
    run_id: 321,
    run_attempt: 2,
    head_sha: baseSha,
    name: producer.job,
    status: "completed",
    conclusion: "failure",
    steps: [
      { name, status: "completed", conclusion: "failure" },
      {
        name: "Record conformance mismatch",
        status: "completed",
        conclusion: "success",
      },
      {
        name: "Upload conformance mismatch",
        status: "completed",
        conclusion: "success",
      },
    ],
  };
  const artifactObj = {
    id: 99,
    name: failureArtifactName(record),
    digest: "sha256:" + "c".repeat(64),
    expired: false,
    expires_at: "2099-01-01T00:00:00Z",
    workflow_run: {
      id: 321,
      repository_id: 42,
      head_repository_id: 42,
      head_branch: "main",
      head_sha: baseSha,
    },
  };
  const rulesObj = {
    id: 14,
    target: "tag",
    enforcement: "active",
    conditions: { ref_name: { include: ["refs/tags/v*"], exclude: [] } },
    rules: ["creation", "update", "deletion"].map((type) => ({ type })),
  };
  const server = await startServer((req, _, res) => {
    const url = new URL(req.url!, "http://localhost");
    const prefix = "/repos/muehz/agentics/";
    const key = url.pathname.slice(prefix.length);
    if (key === "pulls/17") {
      return void res.end(
        JSON.stringify({
          number: 17,
          title,
          state: "open",
          user: author,
          base: {
            ref: "main",
            sha: baseSha,
            repo: { full_name: "muehz/agentics" },
          },
          head: { sha: headSha },
          merge_commit_sha: mergeSha,
        }),
      );
    }
    if (key === "pulls/17/reviews") {
      if (denyReviews) return void res.writeHead(403).end("{}");
      return void res.end(
        JSON.stringify([
          { id: 1, user: reviewer, state: approvalState, commit_id: headSha },
        ]),
      );
    }
    if (key === "collaborators/reviewer/permission") {
      return void res.end(
        JSON.stringify({ user: reviewer, permission: "write" }),
      );
    }
    if (key === "releases") {
      return void res.end(
        JSON.stringify([
          { id: 1, tag_name: prior, draft: false, prerelease: false },
        ]),
      );
    }
    if (key === `git/ref/tags/${failed}`) {
      return void res.end(
        JSON.stringify({
          ref: `refs/tags/${failed}`,
          object: { type: "commit", sha: targetSha },
        }),
      );
    }
    if (key === `git/ref/tags/${prior}`) {
      return void res.end(
        JSON.stringify({
          ref: `refs/tags/${prior}`,
          object: { type: "commit", sha: priorSha },
        }),
      );
    }
    if (key === "rulesets") return void res.end(JSON.stringify([rulesObj]));
    if (key === "rulesets/14") return void res.end(JSON.stringify(rulesObj));
    if (key === "actions/workflows/release.lock.yml") {
      if (denyRuns) return void res.writeHead(403).end("{}");
      return void res.end(
        JSON.stringify({ id: 29, path: ".github/workflows/release.lock.yml" }),
      );
    }
    if (key === "actions/workflows/release.lock.yml/runs") {
      if (denyRuns) return void res.writeHead(403).end("{}");
      return void res.end(
        JSON.stringify({ total_count: 1, workflow_runs: [runObj] }),
      );
    }
    if (key === "actions/runs/321") {
      if (denyRuns) return void res.writeHead(403).end("{}");
      return void res.end(JSON.stringify(runObj));
    }
    if (key === "actions/runs/321/attempts/2/jobs") {
      if (denyRuns) return void res.writeHead(403).end("{}");
      return void res.end(JSON.stringify({ total_count: 1, jobs: [jobObj] }));
    }
    if (key === "actions/runs/321/artifacts") {
      if (denyRuns) return void res.writeHead(403).end("{}");
      return void res.end(
        JSON.stringify({ total_count: 1, artifacts: [artifactObj] }),
      );
    }
    res.writeHead(404).end("{}");
  });
  t.after(server.close);

  const cli = join(import.meta.dirname, "ci-hook-repair.ts");
  const runnerTemp = scratchDir("agentics-repair-temp-");
  const runCli = async (subcommand: string, extra: Record<string, string>) => {
    const outFile = join(scratchDir("agentics-gh-out-"), "output");
    writeFileSync(outFile, "");
    const res = await runCommand(process.execPath, [cli, subcommand], {
      cwd: repoRoot,
      env: {
        ...fixtureGitEnv(),
        GITHUB_API_URL: server.url,
        GITHUB_REPOSITORY: "muehz/agentics",
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_REF: "refs/pull/17/merge",
        GITHUB_SHA: mergeSha,
        GITHUB_RUN_ID: "713",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_OUTPUT: outFile,
        GH_TOKEN: "fixture",
        RUNNER_TEMP: runnerTemp,
        CANDIDATE_REPO: root,
        PR_NUMBER: "17",
        PR_TITLE: title,
        BASE_SHA: baseSha,
        HEAD_SHA: headSha,
        MERGE_SHA: mergeSha,
        RELEASE_AUTHOR: "Agentics Test",
        ...extra,
      },
    });
    return {
      status: res.status,
      stdout: res.stdout.toString("utf8"),
      stderr: res.stderr.toString("utf8"),
      outputs: parseGithubOutputs(outFile),
    };
  };

  // Deny PR review reads -> probe cannot select repair.
  denyReviews = true;
  assert.equal((await runCli("probe", {})).status, 1);
  denyReviews = false;

  // Deny Actions run reads -> probe cannot select repair.
  denyRuns = true;
  assert.equal((await runCli("probe", {})).status, 1);
  denyRuns = false;

  // Eligible repair probe + select + check-approval succeeds.
  const probed = await runCli("probe", {});
  assert.equal(probed.status, 0, probed.stderr);
  assert.equal(probed.outputs.mode, "repair");
  assert.equal(probed.outputs.repair_tag, failed);
  writeFileSync(
    join(probed.outputs.path!, "failure.json"),
    JSON.stringify(record),
  );
  const selected = await runCli("select", {
    TARGET_SHA: probed.outputs.target_sha!,
    TAG: probed.outputs.repair_tag!,
    RECOVERY_PATH: probed.outputs.path!,
    DOWNLOAD_OUTCOME: "success",
  });
  assert.equal(selected.status, 0, selected.stderr);
  assert.equal(selected.outputs.baseline_tag, prior);
  assert.equal(selected.outputs.baseline_sha, priorSha);

  const liveApproval = await runCli("check-approval", {
    TAG: failed,
  });
  assert.equal(liveApproval.status, 0, liveApproval.stderr);
  assert.equal(liveApproval.outputs.verified, "true");
  assert.equal(liveApproval.outputs.unpublished, "true");

  // Withdrawn approval before Summary fails check-approval.
  approvalState = "DISMISSED";
  const withdrawn = await runCli("check-approval", { TAG: failed });
  assert.equal(withdrawn.status, 1);
  assert.match(withdrawn.stderr, /current approval/);
});

test("first-rollout base without repair tooling cannot grant repair exceptions and blocks credentials on candidate steps", async (t) => {
  const validatePath = ".github/workflows/validate.yml";
  const probeStep = lookupWorkflowStep(
    readFileSync(join(repoRoot, validatePath), "utf8"),
    validatePath,
    "published-hooks-select",
    "Probe trusted base repair eligibility",
  );
  await t.test(
    "probe falls back to ordinary first-rollout without executing candidate code",
    { skip: workflowShellSkip(probeStep) },
    () => {
      const workspace = scratchDir("agentics-first-rollout-");
      mkdirSync(join(workspace, "base"), { recursive: true });
      mkdirSync(join(workspace, "candidate/.github/tools/src/scripts"), {
        recursive: true,
      });
      writeFileSync(
        join(
          workspace,
          "candidate/.github/tools/src/scripts/ci-hook-repair.ts",
        ),
        "throw new Error('must never execute candidate repair tooling');\n",
      );
      const output = join(workspace, "github-output");
      writeFileSync(output, "");
      const run = runWorkflowStep(probeStep, {
        cwd: workspace,
        env: {
          ...process.env,
          TRUSTED_BASE: "base",
          CANDIDATE_REPO: "candidate",
          GITHUB_OUTPUT: output,
        },
      });
      assert.equal(run.status, 0, run.stderr);
      assert.deepEqual(parseGithubOutputs(output), {
        mode: "ordinary",
        tooling: "first-rollout",
      });
    },
  );

  const hooksCli = join(import.meta.dirname, "ci-published-hooks.ts");
  const temp = scratchDir("agentics-rollout-guard-");
  for (const [label, env, expected] of [
    [
      "first-rollout build-tool on push",
      {
        EVENT_NAME: "push",
        COMPAT_MODE: "ordinary",
        RUNNER_TEMP: temp,
      },
      /first-rollout tooling is permitted only on ordinary PRs/,
    ],
    [
      "first-rollout build-tool in repair mode",
      {
        EVENT_NAME: "pull_request",
        COMPAT_MODE: "repair",
        RUNNER_TEMP: temp,
      },
      /first-rollout tooling is permitted only on ordinary PRs/,
    ],
    [
      "first-rollout build-tool with empty COMPAT_MODE",
      {
        EVENT_NAME: "pull_request",
        COMPAT_MODE: "",
        RUNNER_TEMP: temp,
      },
      /first-rollout tooling is permitted only on ordinary PRs/,
    ],
    [
      "first-rollout build-tool with unexpected COMPAT_MODE",
      {
        EVENT_NAME: "pull_request",
        COMPAT_MODE: "recovery",
        RUNNER_TEMP: temp,
      },
      /first-rollout tooling is permitted only on ordinary PRs/,
    ],
  ] as const) {
    const res = spawnSync(
      process.execPath,
      [hooksCli, "build-tool", "first-rollout"],
      {
        cwd: repoRoot,
        encoding: "utf8",
        env: { ...process.env, ...env },
      },
    );
    assert.equal(res.status, 1, label);
    assert.match(res.stderr, expected, label);
  }

  const leaked = spawnSync(process.execPath, [hooksCli, "check"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_REPOSITORY: "muehz/agentics",
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_REF: "refs/pull/17/merge",
      GITHUB_SHA: "a".repeat(40),
      GITHUB_RUN_ID: "713",
      GITHUB_RUN_ATTEMPT: "1",
      TOOLING_SOURCE: "first-rollout",
      EXPECTED_RELEASE_TAG: "",
      GH_TOKEN: "must-be-rejected",
    },
  });
  assert.equal(leaked.status, 1);
  assert.match(leaked.stderr, /must not receive GitHub credentials/);

  await t.test(
    "build-tool builds hooktool outside the workspace and emits source, hooktool and fixtures",
    () => {
      const workspace = realpathSync(scratchDir("agentics-build-tool-ws-"));
      const runnerTemp = realpathSync(scratchDir("agentics-build-tool-tmp-"));
      const goFiles = repoFiles(
        "hooks/go",
        (file) =>
          !file.endsWith("_test.go") ||
          file.startsWith("hooks/go/internal/hookbuild/"),
      );
      for (const dir of ["base", "candidate"]) {
        for (const rel of goFiles) {
          const dest = join(workspace, dir, rel);
          mkdirSync(dirname(dest), { recursive: true });
          copyFileSync(join(repoRoot, rel), dest);
        }
      }
      for (const [source, extra] of [
        ["base", { EVENT_NAME: "push", COMPAT_MODE: "" }],
        [
          "first-rollout",
          { EVENT_NAME: "pull_request", COMPAT_MODE: "ordinary" },
        ],
      ] as const) {
        const outFile = join(runnerTemp, `out-${source}`);
        writeFileSync(outFile, "");
        const res = spawnSync(
          process.execPath,
          [hooksCli, "build-tool", source],
          {
            cwd: workspace,
            encoding: "utf8",
            env: {
              ...process.env,
              ...extra,
              RUNNER_TEMP: runnerTemp,
              GITHUB_OUTPUT: outFile,
            },
          },
        );
        assert.equal(res.status, 0, `${source}: ${res.stderr}`);
        const outputs = parseGithubOutputs(outFile);
        assert.equal(outputs.source, source);
        assert.ok(outputs.hooktool && existsSync(outputs.hooktool), source);
        assert.ok(
          !realpathSync(outputs.hooktool).startsWith(workspace),
          `${source}: hooktool must live outside the workspace`,
        );
        assert.ok(outputs.fixtures && existsSync(outputs.fixtures), source);
        if (source === "base") {
          assert.equal(realpathSync(outputs.fixtures), join(workspace, "base"));
        } else {
          assert.ok(
            !realpathSync(outputs.fixtures).startsWith(workspace),
            "first-rollout fixtures must live outside candidate workspace",
          );
          assert.ok(
            existsSync(
              join(
                outputs.fixtures,
                "hooks/go/surfaces/copilot/payloads/pre-tool-use.json",
              ),
            ),
          );
        }
      }
    },
  );
});
