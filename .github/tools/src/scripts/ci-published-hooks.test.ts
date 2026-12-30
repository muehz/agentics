// Exercise the admission decision at the callback that can first select a
// runtime. Only GitHub's HTTP responses and the callback itself are fixtures.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fixtureGitEnv, git } from "../conformance/testing/git-checkout.ts";
import { HOOK_BINARIES } from "../release/assets.ts";
import { GithubClient } from "../release/github.ts";
import { SHIPPED_RECORD } from "../release/runtime-record.ts";
import {
  ASSET_FIXTURES,
  ASSET_TAG as tag,
  assetDigest,
  validChecksumLines,
} from "../release/testing/assets.ts";
import {
  commitFiles,
  MANIFEST_PATHS,
  manifestFiles,
  promotionRepo,
  startServer,
} from "../release/testing/support.ts";

const repository = "muehz/agentics";
const api = `/repos/${repository}/`;
const exact = `releases/tags/${tag}`;
const checksum = "releases/assets/38";
const runPath = "actions/runs/713";
const refPath = `git/ref/tags/${tag}`;
const validate = ".github/workflows/validate.yml";
const published = "2026-05-10T10:00:00Z";
const created = "2026-05-10T10:00:01Z";
const lines = validChecksumLines();
const shipped = HOOK_BINARIES.map(
  (name) => `${assetDigest(name)}  bin/${name}\n`,
).join("");
const nonHost =
  process.platform === "win32" ? "agx-darwin-arm64" : "agx-windows-arm64.exe";

function drift(name: string) {
  const hash = assetDigest(name);
  return shipped.replace(
    hash,
    (hash.startsWith("0") ? "1" : "0") + hash.slice(1),
  );
}

function snapshot(sums = shipped) {
  const root = promotionRepo(sums);
  const sha = git(root, "rev-parse", "HEAD").trim();
  return { root, sha, releaseSha: sha };
}
type Snapshot = ReturnType<typeof snapshot>;

function evidence({ root, sha, releaseSha }: Snapshot, recovery = false) {
  const input = {
    root,
    sha,
    event: recovery ? "workflow_dispatch" : "push",
    ref: "refs/heads/main",
    runId: "713",
    expectedTag: recovery ? tag : "",
  };
  const release = {
    id: 27,
    name: tag,
    tag_name: tag,
    target_commitish: releaseSha,
    draft: false,
    prerelease: true,
    published_at: published,
    assets: [
      ...Object.keys(ASSET_FIXTURES).map((name, i) => ({ name, id: 100 + i })),
      { name: "SHA256SUMS", id: 38 },
    ],
  };
  const run = {
    id: 713,
    workflow_id: 41,
    name: "Validate",
    path: validate,
    repository: { id: 22, full_name: repository },
    head_repository: { id: 22, full_name: repository },
    event: "workflow_dispatch",
    head_branch: "main",
    head_sha: sha,
    run_attempt: 1,
    created_at: created,
    run_started_at: "2026-05-10T10:05:00Z",
  };
  const ref = {
    ref: `refs/tags/${tag}`,
    object: { type: "commit", sha: releaseSha },
  };
  const responses: Record<string, unknown> = {
    [exact]: release,
    [checksum]: lines.join("\n") + "\n",
    [refPath]: ref,
    [runPath]: run,
    "actions/workflows/validate.yml": {
      id: 41,
      path: validate,
      name: "Validate",
    },
    "releases/latest": {
      ...release,
      id: 26,
      tag_name: "v1.2.2",
      name: "v1.2.2",
      prerelease: false,
    },
  };
  return {
    input,
    release,
    run,
    ref,
    responses,
    statuses: {} as Record<string, number>,
  };
}
type Evidence = ReturnType<typeof evidence>;

// The PR guard is the only existing barrier. Insert the published comparison
// between a successful guard and its continuation when it is available.
const comparison = new URL("./ci-published-hooks.ts", import.meta.url);
const publishedHooks = existsSync(comparison)
  ? await import(comparison.href)
  : undefined;

async function exercise(t: TestContext, fx: Evidence) {
  const unexpected: string[] = [];
  const server = await startServer((req, _, res) => {
    const path = req.url!.slice(api.length);
    if (
      req.method !== "GET" ||
      !req.url!.startsWith(api) ||
      !Object.hasOwn(fx.responses, path)
    ) {
      unexpected.push(`${req.method} ${req.url}`);
      res.writeHead(404).end();
      return;
    }
    res.statusCode = fx.statuses[path] ?? 200;
    if (res.statusCode >= 400) {
      res.end(JSON.stringify({ message: "fixture response" }));
      return;
    }
    res.setHeader(
      "content-type",
      path === checksum ? "application/octet-stream" : "application/json",
    );
    const body = fx.responses[path];
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  });
  t.after(server.close);
  const client = new GithubClient({ token: "fixture", apiUrl: server.url });
  let executions = 0;
  const execute = async () => {
    executions++;
  };
  let failure: unknown;
  try {
    if (publishedHooks)
      await publishedHooks.withPublishedHooks({ ...fx.input, client }, execute);
    else await execute();
  } catch (error) {
    failure = error;
  }
  assert.deepEqual(unexpected, []);
  const requests = server.requests.map(({ url }) => url.slice(api.length));
  assert.ok(!requests.includes("releases/latest"), "Latest is mutable");
  return { executions, failure, requests };
}

async function rejects(
  t: TestContext,
  fx: Evidence,
  reason: RegExp,
  target?: string,
) {
  const { executions, failure } = await exercise(t, fx);
  assert.equal(
    executions,
    0,
    `${tag} ${target ?? t.name} reached the runtime execution callback`,
  );
  assert.ok(
    failure instanceof Error,
    "expected a diagnostic before runtime selection",
  );
  assert.ok(failure.message.includes(tag.slice(1)), failure.message);
  assert.match(failure.message, reason);
  if (target) assert.ok(failure.message.includes(target), failure.message);
}

async function accepts(t: TestContext, fx: Evidence) {
  const { executions, failure, requests } = await exercise(t, fx);
  assert.ifError(failure);
  assert.equal(executions, 1);
  for (const route of [
    exact,
    checksum,
    ...(fx.input.expectedTag ? [refPath, runPath] : []),
  ])
    assert.ok(requests.includes(route), `missing GET ${api}${route}`);
}

const mismatch = /mismatch|drift|differs|does not match/i;

test("a PR inheriting a stale non-host digest passes the version guard but must stop before execution", async (t) => {
  const base = snapshot(drift(nonHost));
  const { root } = base;
  git(root, "checkout", "-qb", "pr");
  commitFiles(root, { "notes.txt": "docs only\n" }, "ordinary change");
  git(root, "checkout", "-q", "main");
  git(root, "merge", "-q", "--no-ff", "-m", "test merge", "pr");
  const sha = git(root, "rev-parse", "HEAD").trim();
  assert.equal(git(root, "diff", "--name-only", base.sha, sha), "notes.txt\n");
  const guard = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "ci-version-fields.ts")],
    {
      cwd: root,
      env: { ...fixtureGitEnv(), BASE_SHA: base.sha },
      encoding: "utf8",
    },
  );
  assert.ifError(guard.error);
  assert.equal(guard.status, 0, guard.stderr + guard.stdout);
  assert.match(guard.stdout, /Version fields: unchanged/);
  t.diagnostic(
    `PR guard exited ${guard.status} with "${guard.stdout.trim()}" despite inherited drift for ${nonHost}`,
  );
  const fx = evidence({ ...base, sha });
  fx.input.event = "pull_request";
  fx.input.ref = "refs/pull/73/merge";
  await rejects(t, fx, mismatch, nonHost);
});

test("a published prerelease passes by exact tag despite older Latest and a different checkout", async (t) => {
  const base = snapshot();
  commitFiles(
    base.root,
    { ...manifestFiles("2.0.0"), [SHIPPED_RECORD]: drift(nonHost) },
    "later release",
  );
  await accepts(t, evidence(base));
});

for (const name of HOOK_BINARIES) {
  test(`published digest drift identifies ${name}`, async (t) => {
    const fx = evidence(snapshot());
    fx.responses[checksum] =
      lines.join("\n").replace(assetDigest(name), "a".repeat(64)) + "\n";
    await rejects(t, fx, mismatch, name);
  });
}

for (const path of MANIFEST_PATHS) {
  test(`the immutable snapshot checks the version in ${path}`, async (t) => {
    const base = snapshot();
    const sha = commitFiles(
      base.root,
      { [path]: manifestFiles("1.2.4")[path]! },
      "one conflicting field",
    );
    commitFiles(base.root, manifestFiles("1.2.3"), "restore checkout");
    await rejects(
      t,
      evidence({ ...base, sha }),
      /version mismatch|conflict|disagree/i,
      path,
    );
  });
}

const malformed =
  /malformed|invalid|roster|exactly|unexpected|duplicate|sorted/i;
for (const [label, bad] of [
  ["missing notices", lines.slice(1)],
  ["missing plugin archive", lines.filter((_, i) => i !== 1)],
  [
    "duplicate archive with unchanged count",
    [lines[0], lines[1], lines[1], ...lines.slice(3)],
  ],
  ["extra Windows launcher", [...lines, "a".repeat(64) + "  agx.exe"]],
  ["wrong archive version", lines.map((line) => line.replace(tag, "v1.2.2"))],
  ["unsorted archives", [lines[0], lines[2], lines[1], ...lines.slice(3)]],
  ["malformed notices digest", ["g" + lines[0]!.slice(1), ...lines.slice(1)]],
  ["single space", lines.map((line) => line.replace("  ", " "))],
  ["bin prefix", lines.map((line) => line.replace("  agx-", "  bin/agx-"))],
  ["truncated last line", [...lines.slice(0, -1), lines.at(-1)!.slice(0, 40)]],
] as const) {
  test(`published checksum roster rejects ${label}`, async (t) => {
    const fx = evidence(snapshot());
    fx.responses[checksum] = bad.join("\n") + "\n";
    await rejects(t, fx, malformed);
  });
}

for (const [name, mutate, reason] of [
  [
    "release missing",
    (fx) => (fx.statuses[exact] = 404),
    /unavailable.*release|release.*unavailable/i,
  ],
  [
    "release unreadable",
    (fx) => (fx.statuses[exact] = 503),
    /unavailable.*release|release.*unavailable/i,
  ],
  [
    "partial release response",
    (fx) => (fx.statuses[exact] = 206),
    /partial|unavailable/i,
  ],
  [
    "malformed release JSON",
    (fx) => (fx.responses[exact] = '{"draft":false,'),
    /malformed|invalid|unavailable/i,
  ],
  ["draft", (fx) => (fx.release.draft = true), /draft/i],
  [
    "missing draft state",
    (fx) => Reflect.deleteProperty(fx.release, "draft"),
    /draft|malformed/i,
  ],
  [
    "wrong release tag",
    (fx) => (fx.release.tag_name = "v1.2.2"),
    /tag|identity/i,
  ],
  [
    "missing checksum asset",
    (fx) => fx.release.assets.pop(),
    /missing|unavailable|roster/i,
  ],
  [
    "duplicate checksum asset",
    (fx) => fx.release.assets.push({ id: 87, name: "SHA256SUMS" }),
    /duplicate|roster/i,
  ],
  [
    "missing runtime asset",
    (fx) =>
      fx.release.assets.splice(
        fx.release.assets.findIndex((a) => a.name === nonHost),
        1,
      ),
    /missing|roster/i,
  ],
  [
    "extra asset",
    (fx) => fx.release.assets.push({ id: 87, name: "agx.exe" }),
    /unexpected|roster/i,
  ],
  [
    "checksum download unavailable",
    (fx) => (fx.statuses[checksum] = 404),
    /unavailable.*SHA256SUMS|SHA256SUMS.*unavailable/i,
  ],
] satisfies [string, (fx: Evidence) => void, RegExp][]) {
  test(`exact release rejects ${name}`, async (t) => {
    const fx = evidence(snapshot());
    mutate(fx);
    await rejects(t, fx, reason);
  });
}

for (const [label, data] of [
  ["missing LF", shipped.trimEnd()],
  ["BOM", "\uFEFF" + shipped],
  ["CRLF", shipped.replaceAll("\n", "\r\n")],
  ["duplicate runtime", shipped.replace(HOOK_BINARIES[1]!, HOOK_BINARIES[0]!)],
  ["extra launcher", shipped + "a".repeat(64) + "  bin/agx.exe\n"],
  ["bare names", shipped.replaceAll("bin/", "")],
  ["changed order", shipped.trimEnd().split("\n").reverse().join("\n") + "\n"],
  ["uppercase digest", shipped.slice(0, 64).toUpperCase() + shipped.slice(64)],
] as const) {
  test(`shipped roster rejects ${label}`, async (t) => {
    await rejects(t, evidence(snapshot(data)), malformed, SHIPPED_RECORD);
  });
}

function modeCommit(root: string, mode: string) {
  const blob = git(root, "rev-parse", `HEAD:${SHIPPED_RECORD}`).trim();
  git(root, "update-index", "--cacheinfo", `${mode},${blob},${SHIPPED_RECORD}`);
  git(root, "commit", "-qm", "change only the mode");
  return git(root, "rev-parse", "HEAD").trim();
}
for (const mode of ["100755", "120000"]) {
  test(`shipped mode ${mode} fails despite unchanged bytes`, async (t) => {
    const base = snapshot();
    const sha = modeCommit(base.root, mode);
    await rejects(
      t,
      evidence({ ...base, sha }),
      /100644|regular|mode/i,
      SHIPPED_RECORD,
    );
  });
}

test("the shipped record must exist at the immutable SHA", async (t) => {
  const base = snapshot();
  git(base.root, "rm", "--cached", SHIPPED_RECORD);
  git(base.root, "commit", "-qm", "remove shipped record");
  const sha = git(base.root, "rev-parse", "HEAD").trim();
  await rejects(
    t,
    evidence({ ...base, sha }),
    /missing|absent|unavailable/i,
    SHIPPED_RECORD,
  );
});

test("fresh Validate at the canonical tagged commit admits the runtime", async (t) => {
  await accepts(t, evidence(snapshot(), true));
});

test("recovery names the requested release when a manifest is unreadable", async (t) => {
  const base = snapshot();
  const path = ".codex-plugin/plugin.json";
  const sha = commitFiles(base.root, { [path]: "{" }, "invalid JSON");
  await rejects(t, evidence({ ...base, sha }, true), /not valid JSON/, path);
});

test("fresh Validate permits a compatible later first-parent commit", async (t) => {
  const base = snapshot();
  const sha = commitFiles(base.root, { "notes.txt": "later\n" }, "docs");
  commitFiles(base.root, manifestFiles("1.2.4"), "move HEAD after dispatch");
  await accepts(t, evidence({ ...base, sha }, true));
});

test("a rerun cannot refresh a dispatch created before publication", async (t) => {
  const fx = evidence(snapshot(), true);
  fx.run.run_attempt = 2;
  fx.run.created_at = "2026-05-10T09:59:59Z";
  await rejects(
    t,
    fx,
    /after publication|after .*published_at|predates|before publication/i,
  );
});

for (const [name, mutate, reason] of [
  [
    "PR rerun",
    (fx) => (fx.input.event = "pull_request"),
    /workflow_dispatch|event/i,
  ],
  [
    "tag named main",
    (fx) => (fx.input.ref = "refs/tags/main"),
    /refs\/heads\/main|dispatch ref/i,
  ],
  [
    "noncanonical tag",
    (fx) => (fx.input.expectedTag = "v01.2.3"),
    /canonical|invalid.*tag/i,
  ],
  [
    "unavailable release",
    (fx) => (fx.statuses[exact] = 404),
    /release.*unavailable|unavailable.*release/i,
  ],
  [
    "unavailable tag",
    (fx) => (fx.statuses[refPath] = 404),
    /tag.*(missing|unavailable)|unavailable.*tag/i,
  ],
  [
    "unavailable original run",
    (fx) => (fx.statuses[runPath] = 404),
    /run.*unavailable|unavailable.*run/i,
  ],
  ["another run ID", (fx) => fx.run.id++, /run.?id|run identity/i],
  [
    "another repository",
    (fx) => (fx.run.repository.full_name = "other/agentics"),
    /repository/i,
  ],
  [
    "another head repository",
    (fx) => (fx.run.head_repository.full_name = "other/agentics"),
    /repository/i,
  ],
  [
    "another workflow",
    (fx) => (fx.run.path = ".github/workflows/other.yml"),
    /workflow|validate\.yml/i,
  ],
  ["another workflow ID", (fx) => fx.run.workflow_id++, /workflow/i],
  [
    "another event",
    (fx) => (fx.run.event = "push"),
    /event|workflow_dispatch/i,
  ],
  [
    "another branch",
    (fx) => (fx.run.head_branch = "other"),
    /head_branch|main branch|branch.*main/i,
  ],
  [
    "another dispatch SHA",
    (fx) => (fx.run.head_sha = "b".repeat(40)),
    /head_sha|dispatch SHA/i,
  ],
  [
    "missing creation time",
    (fx) => Reflect.deleteProperty(fx.run, "created_at"),
    /created_at/i,
  ],
  [
    "missing publication time",
    (fx) => Reflect.deleteProperty(fx.release, "published_at"),
    /published_at/i,
  ],
  [
    "malformed creation time",
    (fx) => (fx.run.created_at = "not a time"),
    /created_at/i,
  ],
  [
    "malformed publication time",
    (fx) => (fx.release.published_at = "not a time"),
    /published_at/i,
  ],
  [
    "impossible creation date",
    (fx) => (fx.run.created_at = "2026-06-31T10:01:00Z"),
    /created_at/i,
  ],
  [
    "impossible publication date",
    (fx) => (fx.release.published_at = "2026-02-30T10:01:00Z"),
    /published_at/i,
  ],
  [
    "equal timestamps",
    (fx) => (fx.run.created_at = published),
    /after publication|after .*published_at|strictly later/i,
  ],
] satisfies [string, (fx: Evidence) => void, RegExp][]) {
  test(`recovery rejects ${name}`, async (t) => {
    const fx = evidence(snapshot(), true);
    mutate(fx);
    await rejects(t, fx, reason);
  });
}

test("a canonical tag reachable only through the merge's second parent fails", async (t) => {
  const { root } = snapshot();
  git(root, "checkout", "-qb", "side");
  const releaseSha = commitFiles(
    root,
    { "side.txt": "side" },
    "tagged side commit",
  );
  git(root, "checkout", "-q", "main");
  git(root, "merge", "--no-ff", "-qm", "merge side", "side");
  const sha = git(root, "rev-parse", "HEAD").trim();
  git(root, "tag", tag, sha);
  await rejects(t, evidence({ root, sha, releaseSha }, true), /first.parent/i);
});

test("recovery rejects a superseded version even with identical checksums", async (t) => {
  const base = snapshot();
  const sha = commitFiles(base.root, manifestFiles("1.2.4"), "next release");
  await rejects(
    t,
    evidence({ ...base, sha }, true),
    /version|expected tag/i,
    "1.2.4",
  );
});

test("the tagged version must match even if the dispatch version is correct", async (t) => {
  const { root } = snapshot();
  const releaseSha = commitFiles(root, manifestFiles("1.2.2"), "older version");
  const sha = commitFiles(root, manifestFiles("1.2.3"), "newer version");
  await rejects(
    t,
    evidence({ root, sha, releaseSha }, true),
    /version|expected tag/i,
    "1.2.2",
  );
});

test("recovery rejects a changed shipped blob even when the dispatch matches the assets", async (t) => {
  const base = snapshot(drift(nonHost));
  const sha = commitFiles(
    base.root,
    { [SHIPPED_RECORD]: shipped },
    "replace shipped checksums",
  );
  await rejects(
    t,
    evidence({ ...base, sha }, true),
    /blob|tagged|differs/i,
    SHIPPED_RECORD,
  );
});

for (const side of ["tag", "dispatch"]) {
  test(`recovery rejects executable mode at the ${side} with the same blob`, async (t) => {
    const base = snapshot();
    const executable = modeCommit(base.root, "100755");
    const fx =
      side === "tag"
        ? {
            root: base.root,
            releaseSha: executable,
            sha: modeCommit(base.root, "100644"),
          }
        : { ...base, sha: executable };
    await rejects(
      t,
      evidence(fx, true),
      /100644|regular|mode/i,
      SHIPPED_RECORD,
    );
  });
}

test("recovery still compares the tagged pair against all published digests", async (t) => {
  await rejects(t, evidence(snapshot(drift(nonHost)), true), mismatch, nonHost);
});

import { createHash } from "node:crypto";
import {
  chmodSync,
  symlinkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { gzipSync } from "node:zlib";
import { pluginTarballName } from "../release/assets.ts";
import { runCommand } from "../release/github.ts";
import { repoRoot, scratchDir } from "../release/testing/support.ts";
import { withStagedHooks } from "./ci-published-hooks.ts";

const windows = process.platform === "win32";
const host = `agx-${windows ? "windows" : process.platform}-${process.arch === "x64" ? "amd64" : process.arch}${windows ? ".exe" : ""}`;
const scripts = [
  "hooks.json",
  "hooks/hooks.claude.json",
  "hooks/hooks.copilot.json",
  "hooks/hooks.codex.json",
  "hooks/fetch-hook.ps1",
  "hooks/run-hook.cmd",
  "bin/agx",
];

function sha256(data: Buffer | string) {
  return createHash("sha256").update(data).digest("hex");
}

async function coldFixture(t: TestContext, bytes = ASSET_FIXTURES[host]!) {
  const base = snapshot();
  const { root } = base;
  const inputs = Object.fromEntries(
    scripts.map((path) => [path, readFileSync(join(repoRoot, path))]),
  );
  commitFiles(
    root,
    {
      ...inputs,
      [`hooks/bin/${host}`]: ASSET_FIXTURES[host]!,
      "bin/agx.exe": "checkout launcher",
      ".agentics/hooks.json": "outer overlay",
    },
    "candidate with local artifacts",
  );
  git(root, "update-index", "--chmod=+x", "bin/agx", "hooks/run-hook.cmd");
  git(root, "commit", "-q", "--allow-empty", "-m", "executable scripts");
  const sha = git(root, "rev-parse", "HEAD").trim();
  const fx = evidence({ ...base, sha });
  // The published archive also contains a runtime. Neither source may seed the stage.
  commitFiles(root, { "bin/agx.exe": "release launcher" }, "package");
  const tarPath = join(scratchDir("agentics-plugin-"), "plugin.tar");
  git(
    root,
    "archive",
    "--format=tar",
    `--prefix=agentics-plugin-${tag}/`,
    `--output=${tarPath}`,
    "HEAD",
  );
  const archive = gzipSync(readFileSync(tarPath));
  const plugin = pluginTarballName(tag);
  const archivePath =
    api +
    "releases/assets/" +
    fx.release.assets.find((a) => a.name === plugin)!.id;
  const sums =
    lines.join("\n").replace(assetDigest(plugin), sha256(archive)) + "\n";
  const runtimePath = `/${tag}/${host}`;
  const server = await startServer((req, _, res) => {
    switch (req.url) {
      case api + exact:
        return void res.end(JSON.stringify(fx.release));
      case api + checksum:
        return void res.end(sums);
      case archivePath:
        return void res.end(archive);
      case runtimePath:
        return void res.end(bytes);
      case `/${tag}/SHA256SUMS`:
        return void res.end(sums.replace(assetDigest(host), sha256(bytes)));
      default:
        res.writeHead(404).end();
    }
  });
  t.after(server.close);
  commitFiles(
    root,
    {
      ...manifestFiles("2.0.0"),
      [SHIPPED_RECORD]: drift(host),
      ...Object.fromEntries(
        scripts.map((path) => [path, "different checkout"]),
      ),
    },
    "later checkout",
  );
  const client = new GithubClient({ token: "fixture", apiUrl: server.url });
  return {
    input: { ...fx.input, client },
    inputs,
    server,
    runtimePath,
    archivePath,
    archive,
    fixture: { releaseUrl: server.url },
  };
}

function cachePath(env: NodeJS.ProcessEnv) {
  const root = windows
    ? env.LOCALAPPDATA!
    : process.platform === "darwin"
      ? join(env.HOME!, "Library/Caches")
      : env.XDG_CACHE_HOME!;
  return join(root, "agentics", "1.2.3", assetDigest(host), host);
}

function contaminate(t: TestContext, root: string) {
  const outer = scratchDir("agentics-outer-");
  const seed = {
    GH_TOKEN: "fixture",
    GITHUB_TOKEN: "fixture",
    ACTIONS_RUNTIME_TOKEN: "fixture",
    GITHUB_API_URL: "https://example.invalid",
    AGX_RELEASE_URL: "https://example.invalid",
    AGX_NO_FETCH: "1",
    AGX_REPO_ROOT: root,
    HOME: outer,
    USERPROFILE: outer,
    LOCALAPPDATA: outer,
    APPDATA: outer,
    XDG_CACHE_HOME: outer,
    XDG_DATA_HOME: outer,
    PLUGIN_ROOT: root,
    COPILOT_PLUGIN_ROOT: root,
    CLAUDE_PLUGIN_ROOT: root,
    PLUGIN_DATA: outer,
    COPILOT_PLUGIN_DATA: outer,
    CLAUDE_PLUGIN_DATA: outer,
  };
  for (const [key, value] of Object.entries(seed)) {
    const original = process.env[key];
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
    process.env[key] = value;
  }
  const cache = cachePath(seed);
  mkdirSync(dirname(cache), { recursive: true });
  writeFileSync(cache, ASSET_FIXTURES[host]!, { mode: 0o700 });
  chmodSync(join(root, "hooks/bin", host), 0o700);
  return cache;
}

async function provision(root: string, env: NodeJS.ProcessEnv) {
  return windows
    ? runCommand(
        "cmd.exe",
        ["/d", "/c", "hooks\\run-hook.cmd", "--provision-only"],
        { cwd: root, env },
      )
    : runCommand(
        "/bin/bash",
        [join(root, "hooks/run-hook.cmd"), "--provision-only"],
        {
          cwd: root,
          env,
        },
      );
}

test("cold dispatch ignores workspace and user runtimes, then selects the same private bytes offline", async (t) => {
  const { input, inputs, server, runtimePath, fixture } = await coldFixture(t);
  const outer = contaminate(t, input.root);
  const phases: string[] = [];
  let stage = "";
  await withStagedHooks(
    input,
    async ({ root, env, phase }) => {
      phases.push(phase);
      stage = dirname(root);
      for (const [path, bytes] of Object.entries({
        ...inputs,
        ...manifestFiles("1.2.3"),
        [SHIPPED_RECORD]: shipped,
      }))
        assert.deepEqual(
          readFileSync(join(root, path)),
          Buffer.from(bytes),
          path,
        );
      for (const path of [
        "hooks/bin/" + host,
        "hooks/BUILD-SHA256SUMS",
        ".agentics",
        ".git",
      ])
        assert.ok(!existsSync(join(root, path)), path);
      for (const key of [
        "PLUGIN_ROOT",
        "CLAUDE_PLUGIN_ROOT",
        "COPILOT_PLUGIN_ROOT",
      ])
        assert.equal(env[key], root);
      for (const key of [
        "HOME",
        "USERPROFILE",
        "LOCALAPPDATA",
        "APPDATA",
        "XDG_CACHE_HOME",
        "XDG_DATA_HOME",
        "PLUGIN_DATA",
        "CLAUDE_PLUGIN_DATA",
        "COPILOT_PLUGIN_DATA",
        "TEMP",
        "TMPDIR",
      ])
        assert.equal(dirname(env[key]!), stage, key);
      for (const key of [
        "GH_TOKEN",
        "GITHUB_TOKEN",
        "ACTIONS_RUNTIME_TOKEN",
        "GITHUB_API_URL",
        "AGX_REPO_ROOT",
      ])
        assert.equal(env[key], undefined, key);
      assert.equal(env.AGX_NO_FETCH, phase === "cold" ? undefined : "1");
      const cache = cachePath(env);
      assert.equal(existsSync(cache), phase === "offline");
      assert.equal(
        server.requests.filter((r) => r.url === runtimePath).length,
        phase === "cold" ? 0 : 1,
      );
      const result = await provision(root, env);
      assert.equal(result.status, 0, result.stderr.toString());
      assert.equal(result.stdout.toString().trim(), cache);
      assert.equal(readFileSync(cache, "utf8"), ASSET_FIXTURES[host]);
    },
    fixture,
  );
  assert.deepEqual(phases, ["cold", "offline"]);
  assert.equal(server.requests.filter((r) => r.url === runtimePath).length, 1);
  assert.equal(
    server.requests.filter((r) => r.url === `/${tag}/SHA256SUMS`).length,
    1,
  );
  assert.equal(readFileSync(outer, "utf8"), ASSET_FIXTURES[host]);
  assert.ok(!existsSync(stage));
});

test("cold dispatch rejects a server offering different checksums before requesting the runtime", async (t) => {
  const { input, server, runtimePath, fixture } = await coldFixture(
    t,
    "other bytes",
  );
  contaminate(t, input.root);
  let stage = "";
  await assert.rejects(
    withStagedHooks(
      input,
      async ({ root, phase, env }) => {
        stage = dirname(root);
        assert.equal(phase, "cold");
        const result = await provision(root, env);
        assert.equal(result.status, 1);
        assert.match(
          result.stderr.toString(),
          /v1\.2\.3 SHA256SUMS does not match hooks\/SHA256SUMS/,
        );
        assert.deepEqual(readdirSync(dirname(cachePath(env))), []);
        assert.ok(!existsSync(join(root, "hooks/bin", host)));
      },
      fixture,
    ),
    /cold.*missing.*cache/i,
  );
  assert.equal(server.requests.filter((r) => r.url === runtimePath).length, 0);
  assert.equal(
    server.requests.filter((r) => r.url === `/${tag}/SHA256SUMS`).length,
    1,
  );
  assert.ok(stage && !existsSync(stage));
});

test("Windows adds only the verified release launcher to the candidate before dispatch", async (t) => {
  const { input, server, fixture, archivePath } = await coldFixture(t);
  const phases: string[] = [];
  await withStagedHooks(
    input,
    async ({ root, env, phase }) => {
      phases.push(phase);
      assert.equal(
        readFileSync(join(root, "bin/agx.exe"), "utf8"),
        "release launcher",
      );
      assert.ok(!existsSync(join(root, "hooks/bin")));
      assert.ok(!existsSync(join(root, ".agentics")));
      assert.ok(!existsSync(join(root, "hooks/BUILD-SHA256SUMS")));
      const name = "agx-windows-amd64.exe";
      const cache = join(
        env.LOCALAPPDATA!,
        "agentics",
        "1.2.3",
        assetDigest(name),
        name,
      );
      if (phase === "cold") {
        mkdirSync(dirname(cache), { recursive: true });
        writeFileSync(cache, ASSET_FIXTURES[name]!, {
          flag: "wx",
          mode: 0o700,
        });
      } else {
        assert.equal(readFileSync(cache, "utf8"), ASSET_FIXTURES[name]);
      }
    },
    { ...fixture, windowsX64: true },
  );
  assert.deepEqual(phases, ["cold", "offline"]);
  assert.deepEqual(
    server.requests
      .filter((r) => r.url === archivePath)
      .map((r) => r.headers.authorization),
    [undefined],
  );
});

test("live dispatch drops release overrides and cleans up a failed callback", async (t) => {
  const { input } = await coldFixture(t);
  contaminate(t, input.root);
  let stage = "";
  await assert.rejects(
    withStagedHooks(input, async ({ root, env }) => {
      stage = dirname(root);
      assert.equal(env.AGX_RELEASE_URL, undefined);
      assert.equal(env.AGX_NO_FETCH, undefined);
      assert.equal(env.GITHUB_TOKEN, undefined);
      throw new Error("fixture callback failed");
    }),
    /fixture callback failed/,
  );
  assert.ok(stage && !existsSync(stage));
});

test("fixture release overrides cannot leave loopback", async (t) => {
  const { input } = await coldFixture(t);
  await assert.rejects(
    withStagedHooks(input, async () => assert.fail("dispatch"), {
      releaseUrl: "http://127.0.0.1:1234@example.invalid",
    }),
    /loopback/,
  );
});

for (const changed of ["cold", "offline"] as const) {
  test(`the ${changed} cache digest is verified against the installed bytes`, async (t) => {
    const { input, fixture } = await coldFixture(t);
    const phases: string[] = [];
    let stage = "";
    await assert.rejects(
      withStagedHooks(
        input,
        async ({ root, env, phase }) => {
          phases.push(phase);
          stage = dirname(root);
          if (phase === "cold") {
            const result = await provision(root, env);
            assert.equal(result.status, 0, result.stderr.toString());
          }
          if (phase === changed)
            writeFileSync(cachePath(env), "replaced after dispatch");
        },
        fixture,
      ),
      new RegExp(`${tag}.*${host}.*${changed}.*cache digest mismatch`),
    );
    assert.deepEqual(
      phases,
      changed === "cold" ? ["cold"] : ["cold", "offline"],
    );
    assert.ok(stage && !existsSync(stage));
  });
}

test("a linked Git dispatcher is rejected before staging", async (t) => {
  const { input, fixture } = await coldFixture(t);
  git(input.root, "checkout", "-q", input.sha);
  const path = "hooks/run-hook.cmd";
  const oid = git(input.root, "rev-parse", `HEAD:${path}`).trim();
  git(input.root, "update-index", "--cacheinfo", `120000,${oid},${path}`);
  git(input.root, "commit", "-qm", "link dispatcher");
  input.sha = git(input.root, "rev-parse", "HEAD").trim();
  await assert.rejects(
    withStagedHooks(input, async () => assert.fail("dispatch"), fixture),
    /hooks\/run-hook.cmd.*100755/,
  );
});

test("Windows rejects a valid launcher archive with a different published digest before dispatch", async (t) => {
  const { input, fixture, archive } = await coldFixture(t);
  // Change only the gzip timestamp. The decompressed archive is still valid.
  archive[4] = archive[4]! ^ 1;
  await assert.rejects(
    withStagedHooks(input, async () => assert.fail("dispatch"), {
      ...fixture,
      windowsX64: true,
    }),
    /plugin archive digest mismatch/,
  );
});

test("offline dispatch refuses a link from the private cache to a populated outer cache", async (t) => {
  const { input, fixture } = await coldFixture(t);
  const outer = contaminate(t, input.root);
  await assert.rejects(
    withStagedHooks(
      input,
      async ({ env, phase }) => {
        assert.equal(phase, "cold");
        const dir = dirname(cachePath(env));
        mkdirSync(dirname(dir), { recursive: true });
        symlinkSync(dirname(outer), dir, "junction");
      },
      fixture,
    ),
    /cold.*linked cache/,
  );
});

test("offline dispatch refuses to run if the cold phase installed a runtime in the plugin", async (t) => {
  const { input, fixture } = await coldFixture(t);
  await assert.rejects(
    withStagedHooks(
      input,
      async ({ root, env, phase }) => {
        assert.equal(phase, "cold");
        const result = await provision(root, env);
        assert.equal(result.status, 0, result.stderr.toString());
        mkdirSync(join(root, "hooks/bin"), { recursive: true });
        writeFileSync(join(root, "hooks/bin", host), ASSET_FIXTURES[host]!, {
          mode: 0o700,
        });
      },
      fixture,
    ),
    /cold.*unexpected installed runtime/,
  );
});

test("release identity, asset roster, timestamp, and checksum line diagnostics reject malformed evidence", async (t) => {
  const base = snapshot();

  // isId, prerelease boolean, and timestamp anchors/types.
  for (const [label, mutate, reason] of [
    [
      "release id zero",
      (fx: Evidence) => ((fx.release as Record<string, unknown>).id = 0),
      /malformed release identity/,
    ],
    [
      "release id float",
      (fx: Evidence) => ((fx.release as Record<string, unknown>).id = 1.5),
      /malformed release identity/,
    ],
    [
      "release id string",
      (fx: Evidence) => ((fx.release as Record<string, unknown>).id = "27"),
      /malformed release identity/,
    ],
    [
      "release id unsafe int",
      (fx: Evidence) =>
        ((fx.release as Record<string, unknown>).id =
          Number.MAX_SAFE_INTEGER + 1),
      /malformed release identity/,
    ],
    [
      "prerelease non-boolean",
      (fx: Evidence) =>
        ((fx.release as Record<string, unknown>).prerelease = "false"),
      /malformed release identity/,
    ],
    [
      "published_at non-string",
      (fx: Evidence) =>
        ((fx.release as Record<string, unknown>).published_at = 123),
      /invalid published_at timestamp/,
    ],
    [
      "published_at leading garbage",
      (fx: Evidence) => (fx.release.published_at = `x${published}`),
      /invalid published_at timestamp/,
    ],
    [
      "published_at trailing garbage",
      (fx: Evidence) => (fx.release.published_at = `${published}x`),
      /invalid published_at timestamp/,
    ],
    [
      "published_at impossible date",
      (fx: Evidence) => (fx.release.published_at = "2026-02-30T10:00:00Z"),
      /invalid published_at timestamp/,
    ],
    [
      "assets not an array",
      (fx: Evidence) => ((fx.release as Record<string, unknown>).assets = {}),
      /missing release asset roster/,
    ],
    [
      "asset null entry",
      (fx: Evidence) => ((fx.release.assets as unknown[])[0] = null),
      /malformed, duplicate or unexpected/,
    ],
    [
      "asset array entry",
      (fx: Evidence) => ((fx.release.assets as unknown[])[0] = []),
      /malformed, duplicate or unexpected/,
    ],
    [
      "asset non-string name",
      (fx: Evidence) =>
        (((fx.release.assets as unknown[])[0] as Record<string, unknown>).name =
          99),
      /malformed, duplicate or unexpected/,
    ],
    [
      "asset non-uploaded state",
      (fx: Evidence) =>
        ((
          (fx.release.assets as unknown[])[0] as Record<string, unknown>
        ).state = "starter"),
      /malformed, duplicate or unexpected/,
    ],
    [
      "duplicate asset id across distinct names",
      (fx: Evidence) => (fx.release.assets[1]!.id = fx.release.assets[0]!.id),
      /malformed, duplicate or unexpected/,
    ],
    [
      "missing multiple release assets names both",
      (fx: Evidence) => {
        const dropped = fx.release.assets.splice(0, 2).map((a) => a.name);
        void dropped;
      },
      new RegExp(`missing release asset in roster: [^,]+, [^,]+`),
    ],
    [
      "checksum mismatch on second line reports line 2",
      (fx: Evidence) => {
        const bad = [...lines];
        bad[1] = "not-a-checksum-line";
        fx.responses[checksum] = bad.join("\n") + "\n";
      },
      /malformed SHA256SUMS roster at line 2, expected/,
    ],
  ] as [string, (fx: Evidence) => void, RegExp][]) {
    const fx = evidence(base);
    mutate(fx);
    await rejects(
      t,
      fx,
      reason,
      label.includes("line 2") ? "line 2" : undefined,
    );
  }

  // Explicit state: "uploaded" is accepted.
  const uploaded = evidence(base);
  for (const a of uploaded.release.assets)
    (a as Record<string, unknown>).state = "uploaded";
  await accepts(t, uploaded);

  // Passing a non-commit tree SHA fails the commit type check; bad expectedTag before tag resolution fails addPublishedTag.
  const treeSha = git(base.root, "rev-parse", "HEAD^{tree}").trim();
  const treeFx = evidence({ ...base, sha: treeSha });
  await rejects(t, treeFx, /snapshot SHA must identify a commit/);

  const badExpected = evidence({ ...base, sha: "0".repeat(40) }, true);
  badExpected.input.expectedTag = "not-a-tag";
  const server = await startServer(
    (_, __, res) => void res.writeHead(404).end(),
  );
  t.after(server.close);
  await assert.rejects(
    publishedHooks!.withPublishedHooks(
      {
        ...badExpected.input,
        client: new GithubClient({ token: "fixture", apiUrl: server.url }),
      },
      async () => {},
    ),
    /vMAJOR\.MINOR\.PATCH|tag/i,
  );
});

test("download enforces octet-stream Accept header, 302 redirect guards, and rejects content-range", async (t) => {
  const base = snapshot();
  const fx = evidence(base);
  const seenAccept: (string | undefined)[] = [];
  let mode: "ok" | "no-loc" | "bad-origin" | "creds" | "range" = "ok";
  const server = await startServer((req, _, res) => {
    const p = req.url!.slice(api.length);
    if (p === exact) return void res.end(JSON.stringify(fx.release));
    if (p === checksum) {
      seenAccept.push(req.headers.accept);
      if (mode === "no-loc") return void res.writeHead(302).end();
      if (mode === "bad-origin")
        return void res
          .writeHead(302, { Location: "https://evil.example/file" })
          .end();
      if (mode === "creds")
        return void res
          .writeHead(302, {
            Location: "https://u:p@objects.githubusercontent.com/file",
          })
          .end();
      if (mode === "range") {
        res.writeHead(200, { "Content-Range": "bytes 0-1/2" });
        return void res.end(lines.join("\n") + "\n");
      }
      return void res.end(lines.join("\n") + "\n");
    }
    res.writeHead(404).end();
  });
  t.after(server.close);
  const client = new GithubClient({ token: "fixture", apiUrl: server.url });
  await publishedHooks!.withPublishedHooks(
    { ...fx.input, client },
    async () => {},
  );
  assert.deepEqual(seenAccept, ["application/octet-stream"]);

  for (const next of ["no-loc", "bad-origin", "creds", "range"] as const) {
    mode = next;
    await assert.rejects(
      publishedHooks!.withPublishedHooks(
        { ...fx.input, client },
        async () => {},
      ),
      /SHA256SUMS asset unavailable/,
      next,
    );
  }
});

test("recovery validates runId anchors, repository/workflow objects, tag refs, annotated tags, and returns exact recovery metadata", async (t) => {
  const base = snapshot();
  for (const [label, mutate, reason] of [
    [
      "runId leading text",
      (fx: Evidence) => (fx.input.runId = "x713"),
      /invalid Validate run ID/,
    ],
    [
      "runId trailing text",
      (fx: Evidence) => (fx.input.runId = "713x"),
      /invalid Validate run ID/,
    ],
    [
      "runId zero",
      (fx: Evidence) => (fx.input.runId = "0"),
      /invalid Validate run ID/,
    ],
    [
      "runId unsafe integer",
      (fx: Evidence) => (fx.input.runId = "9007199254740993"),
      /invalid Validate run ID/,
    ],
    [
      "repository null",
      (fx: Evidence) => ((fx.run as Record<string, unknown>).repository = null),
      /wrong Validate run repository/,
    ],
    [
      "head_repository array",
      (fx: Evidence) =>
        ((fx.run as Record<string, unknown>).head_repository = []),
      /wrong Validate run repository/,
    ],
    [
      "repo id differs from head_repository id",
      (fx: Evidence) =>
        (fx.run.head_repository = { id: 99, full_name: repository }),
      /wrong Validate run repository/,
    ],
    [
      "workflow evidence unavailable",
      (fx: Evidence) => (fx.statuses["actions/workflows/validate.yml"] = 500),
      /Validate workflow evidence unavailable/,
    ],
    [
      "canonical workflow path mismatch",
      (fx: Evidence) =>
        ((
          fx.responses["actions/workflows/validate.yml"] as Record<
            string,
            unknown
          >
        ).path = ".github/workflows/other.yml"),
      /wrong Validate workflow identity/,
    ],
    [
      "wrong release tag ref",
      (fx: Evidence) => (fx.ref.ref = "refs/tags/v9.9.9"),
      /wrong release tag ref/,
    ],
    [
      "ref object null",
      (fx: Evidence) => ((fx.ref as Record<string, unknown>).object = null),
      /invalid release tag commit/,
    ],
    [
      "ref object non-commit type",
      (fx: Evidence) => (fx.ref.object = { type: "blob", sha: base.sha }),
      /invalid release tag commit/,
    ],
    [
      "ref object non-string sha",
      (fx: Evidence) => ((fx.ref.object as Record<string, unknown>).sha = 123),
      /invalid release tag commit/,
    ],
    [
      "ref object short sha",
      (fx: Evidence) => (fx.ref.object = { type: "commit", sha: "abc" }),
      /invalid release tag commit/,
    ],
  ] as [string, (fx: Evidence) => void, RegExp][]) {
    const fx = evidence(base, true);
    mutate(fx);
    await rejects(t, fx, reason, undefined);
    void label;
  }

  // Annotated tag resolution and exact recovery payload assertion.
  const fx = evidence(base, true);
  const tagOid = "f".repeat(40);
  fx.ref.object = { type: "tag", sha: tagOid };
  fx.responses[`git/tags/${tagOid}`] = {
    sha: tagOid,
    tag,
    object: { type: "commit", sha: base.sha },
  };
  const server = await startServer((req, _, res) => {
    const p = req.url!.slice(api.length);
    const body = fx.responses[p];
    if (body === undefined) return void res.writeHead(404).end();
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  });
  t.after(server.close);
  let observedRecovery: unknown;
  await publishedHooks!.withPublishedHooks(
    {
      ...fx.input,
      client: new GithubClient({ token: "fixture", apiUrl: server.url }),
    },
    async (verified: { recovery?: unknown }) => {
      observedRecovery = verified.recovery;
    },
  );
  assert.deepEqual(observedRecovery, {
    releaseSha: base.sha,
    runId: "713",
    createdAt: created,
  });
});

test("withStagedHooks enforces transport guards, trustedRunner paths, and native hooktool reports", async (t) => {
  const { input, fixture } = await coldFixture(t);
  const fakeOutside = scratchDir("agentics-trusted-runner-");

  // observe === undefined checks.
  await assert.rejects(
    (withStagedHooks as (i: unknown) => Promise<unknown>)(input),
    /trusted hooktool and fixtures required/,
  );
  await assert.rejects(
    withStagedHooks({
      ...input,
      compatibility: { hooktool: fakeOutside, fixtures: fakeOutside },
    }),
    /Validate requires the canonical release transport/,
  );

  // observe validation and loopback URL regex anchors.
  await assert.rejects(
    withStagedHooks(
      input,
      "not-a-fn" as unknown as () => Promise<void>,
      fixture,
    ),
    /staging callbacks require a loopback fixture/,
  );
  for (const badUrl of [
    "https://example.invalid/http://127.0.0.1:80/",
    "http://127.0.0.1:80/extra",
  ]) {
    await assert.rejects(
      withStagedHooks(
        {
          ...input,
          client: Object.assign(Object.create(GithubClient.prototype), {
            baseUrl: badUrl,
          }) as GithubClient,
        },
        async () => {},
        fixture,
      ),
      /staging callbacks require a loopback fixture/,
      badUrl,
    );
  }
  await assert.rejects(
    withStagedHooks(
      {
        ...input,
        compatibility: { hooktool: fakeOutside, fixtures: fakeOutside },
      },
      async () => {},
    ),
    /compatibility fixtures require native loopback dispatch/,
  );
  await assert.rejects(
    withStagedHooks(
      {
        ...input,
        compatibility: { hooktool: fakeOutside, fixtures: fakeOutside },
      },
      async () => {},
      { ...fixture, windowsX64: true },
    ),
    /compatibility fixtures require native loopback dispatch/,
  );

  // trustedRunner relative path and inside-candidate rejections.
  await assert.rejects(
    withStagedHooks(
      {
        ...input,
        compatibility: { hooktool: "relative/tool", fixtures: fakeOutside },
      },
      async () => {},
      fixture,
    ),
    /hooktool must be an absolute path/,
  );
  await assert.rejects(
    withStagedHooks(
      {
        ...input,
        compatibility: { hooktool: fakeOutside, fixtures: "relative/fixtures" },
      },
      async () => {},
      fixture,
    ),
    /fixtures must be an absolute path/,
  );
  await assert.rejects(
    withStagedHooks(
      {
        ...input,
        compatibility: { hooktool: input.root, fixtures: fakeOutside },
      },
      async () => {},
      fixture,
    ),
    /hooktool must be outside the candidate checkout/,
  );
  await assert.rejects(
    withStagedHooks(
      {
        ...input,
        compatibility: {
          hooktool: fakeOutside,
          fixtures: join(input.root, "hooks"),
        },
      },
      async () => {},
      fixture,
    ),
    /fixtures must be outside the candidate checkout/,
  );

  // POSIX fake hooktool exercising parent-dir ("..") acceptance, stderr rejection, nonzero exit, and success.
  if (!windows) {
    const tool = join(fakeOutside, "hooktool");
    const parentOfRoot = dirname(input.root);
    const writeFake = (body: string) =>
      writeFileSync(tool, `#!/bin/sh\n${body}\n`, { mode: 0o700 });

    writeFake("echo failed >&2; exit 2");
    await assert.rejects(
      withStagedHooks(
        { ...input, compatibility: { hooktool: tool, fixtures: parentOfRoot } },
        async () => {},
        fixture,
      ),
      /cold: .*exited.*failed/,
    );

    writeFake(
      'phase="$9"; echo "exercised 8 linux compatibility fields ($phase)"; echo noise >&2',
    );
    await assert.rejects(
      withStagedHooks(
        { ...input, compatibility: { hooktool: tool, fixtures: parentOfRoot } },
        async () => {},
        fixture,
      ),
      /cold: expected hooktool report/,
    );

    writeFake('echo "wrong report"');
    await assert.rejects(
      withStagedHooks(
        { ...input, compatibility: { hooktool: tool, fixtures: parentOfRoot } },
        async () => {},
        fixture,
      ),
      /cold: expected hooktool report/,
    );

    writeFake(
      'phase="$9"; if [ "$phase" = cold ]; then /bin/bash "$3/hooks/run-hook.cmd" --provision-only >/dev/null; fi; echo "exercised 8 linux compatibility fields ($phase)"',
    );
    const seen: (string | undefined)[] = [];
    const verified = await withStagedHooks(
      { ...input, compatibility: { hooktool: tool, fixtures: parentOfRoot } },
      async (_, report) => {
        seen.push(report);
      },
      fixture,
    );
    assert.deepEqual(seen, [
      "exercised 8 linux compatibility fields (cold)",
      "exercised 8 linux compatibility fields (offline)",
    ]);
    assert.equal("reports" in verified, false);
  }
});
