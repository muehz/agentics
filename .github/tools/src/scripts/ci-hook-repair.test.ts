// Exercise the trusted repair path with disposable Git histories and loopback GitHub responses.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fixtureGitEnv, git } from "../conformance/testing/git-checkout.ts";
import {
  CHECKSUMS_NAME,
  checksumAssetNames,
  expectedAssetNames,
  pluginTarballName,
  HOOK_BINARIES,
} from "../release/assets.ts";
import {
  failureArtifactName,
  failureProducers,
  type FailureRecord,
} from "../release/failure-record.ts";
import { GithubClient } from "../release/github.ts";
import { discoverRecovery } from "../release/recovery-evidence.ts";
import { BUILD_RECORD, SHIPPED_RECORD } from "../release/runtime-record.ts";
import { sha256 } from "../release/testing/hooks-fixture.ts";
import { readRepoText, repoRoot } from "../release/testing/repo.ts";
import {
  commitFiles,
  initRepo,
  manifestFiles,
  MANIFEST_PATHS,
  platformSkip,
  runtimeSums,
  scratchDir,
  startServer,
} from "../release/testing/support.ts";
import {
  checkRepairApproval,
  selectHookRepair,
  runRepairMatrix,
  verifyHookRepair,
} from "./ci-hook-repair.ts";

const repository = "muehz/agentics";
const tag = "v1.2.4";
const title = "fix(release): recover v1.2.4 correct the build";
const author = { id: 8, login: "submitter", type: "User" };
const reviewer = { id: 9, login: "reviewer", type: "User" };
const pull = {
  event: "pull_request",
  repository,
  number: 17,
  title,
  baseSha: "b".repeat(40),
  headSha: "c".repeat(40),
  mergeSha: "d".repeat(40),
};
const reviews = "pulls/17/reviews";
const permission = "collaborators/reviewer/permission";
type Pages = Record<string, unknown>;

function metadata(pr = pull) {
  const live = {
    number: pr.number,
    title: pr.title,
    state: "open",
    user: author,
    base: { ref: "main", sha: pr.baseSha, repo: { full_name: repository } },
    head: { sha: pr.headSha },
    merge_commit_sha: pr.mergeSha,
  };
  const approval = {
    id: 1,
    user: reviewer,
    state: "APPROVED",
    commit_id: pr.headSha,
  };
  const access = { user: reviewer, permission: "write" };
  const pages: Pages = {
    "pulls/17": live,
    [reviews]: [approval],
    [permission]: access,
  };
  return { live, approval, access, pages, links: {} as Record<string, string> };
}

async function transport(t: TestContext, data: ReturnType<typeof metadata>) {
  const server = await startServer((req, _, res) => {
    const url = new URL(req.url!, "http://localhost");
    const prefix = "/repos/" + repository + "/";
    assert.equal(req.method, "GET");
    if (url.pathname.startsWith("/" + prior + "/")) {
      assert.equal(req.headers.authorization, undefined);
      const file = data.pages[url.pathname];
      if (!Buffer.isBuffer(file)) return void res.writeHead(404).end();
      return void res.end(file);
    }
    assert.ok(url.pathname.startsWith(prefix));
    const page = url.searchParams.get("page");
    const key =
      url.pathname.slice(prefix.length) +
      (page && page !== "1" ? ":" + page : "");
    if (data.links[key]) res.setHeader("Link", data.links[key]);
    const body = data.pages[key];
    if (body === undefined) res.statusCode = 403;
    if (Buffer.isBuffer(body)) return void res.end(body);
    res.end(JSON.stringify(body ?? { message: "denied" }));
  });
  t.after(server.close);
  const client = new GithubClient({ token: "fixture", apiUrl: server.url });
  return { server, client };
}

test("approval can be granted on a rerun of the unchanged head and withdrawn before Summary", async (t) => {
  const data = metadata();
  const { client } = await transport(t, data);
  data.pages[reviews] = [];
  await assert.rejects(
    checkRepairApproval(client, pull, tag),
    /current approval/,
  );
  data.pages[reviews] = [data.approval];
  await checkRepairApproval(client, pull, tag);
  data.approval.state = "DISMISSED";
  await assert.rejects(
    checkRepairApproval(client, pull, tag),
    /current approval/,
  );
});

type Metadata = ReturnType<typeof metadata>;
const stale = "1".repeat(40);
for (const [name, change, error] of [
  ["push", (p) => (p.event = "push"), /canonical pull request/],
  [
    "manual dispatch",
    (p) => (p.event = "workflow_dispatch"),
    /canonical pull request/,
  ],
  [
    "another repository",
    (p) => (p.repository = "other/repo"),
    /canonical pull request/,
  ],
  [
    "ordinary title",
    (p, d) => (p.title = d.live.title = "fix: repair"),
    /repair subject/,
  ],
  [
    "different version",
    (p, d) => (p.title = d.live.title = title.replace(tag, tag + "0")),
    /repair subject/,
  ],
  [
    "blank description",
    (p, d) => (p.title = d.live.title = "fix(release): recover " + tag + "  "),
    /repair subject/,
  ],
  [
    "missing literal separator",
    (p, d) => (p.title = d.live.title = title.replace(tag + " ", tag + "\t")),
    /repair subject/,
  ],
  ["stale edit event", (_, d) => (d.live.title = title + " again"), /live PR/],
  ["closed PR", (_, d) => (d.live.state = "closed"), /live PR/],
  ["wrong number", (_, d) => d.live.number++, /live PR/],
  [
    "wrong base repository",
    (_, d) => (d.live.base.repo.full_name = "other/repo"),
    /live PR/,
  ],
  ["wrong branch", (_, d) => (d.live.base.ref = "other"), /live PR/],
  ["advanced base", (_, d) => (d.live.base.sha = stale), /live PR/],
  ["advanced head", (_, d) => (d.live.head.sha = stale), /live PR/],
  ["different merge", (_, d) => (d.live.merge_commit_sha = stale), /live PR/],
  [
    "prior-head approval",
    (_, d) => (d.approval.commit_id = stale),
    /current approval/,
  ],
  ["author approval", (_, d) => (d.live.user = reviewer), /current approval/],
  [
    "bot approval",
    (_, d) => (d.access.user = d.approval.user = { ...reviewer, type: "Bot" }),
    /current approval/,
  ],
  [
    "read permission",
    (_, d) => (d.access.permission = "read"),
    /current approval/,
  ],
  [
    "unknown permission",
    (_, d) => (d.access.permission = "custom"),
    /current approval/,
  ],
  [
    "different collaborator ID",
    (_, d) => (d.access.user = { ...reviewer, id: 88 }),
    /current approval/,
  ],
  [
    "different collaborator login",
    (_, d) => (d.access.user = { ...reviewer, login: "another" }),
    /current approval/,
  ],
  ["denied permission lookup", (_, d) => delete d.pages[permission], /403/],
  ["denied review lookup", (_, d) => delete d.pages[reviews], /403/],
  [
    "truncated listing",
    (_, d) =>
      (d.pages[reviews] = Array.from({ length: 100 }, (_, i) => ({
        ...d.approval,
        id: i + 1,
      }))),
    /incomplete evidence pagination/,
  ],
  [
    "superseded approval",
    (_, d) =>
      (d.pages[reviews] = [
        d.approval,
        { ...d.approval, id: 2, commit_id: stale },
      ]),
    /current approval/,
  ],
  [
    "unresolved changes",
    (_, d) =>
      (d.pages[reviews] = [
        d.approval,
        {
          ...d.approval,
          id: 2,
          user: { ...reviewer, id: 10, login: "other" },
          state: "CHANGES_REQUESTED",
        },
      ]),
    /unresolved changes/,
  ],
] satisfies [string, (p: typeof pull, d: Metadata) => unknown, RegExp][]) {
  test("live repair review rejects " + name, async (t) => {
    const pr = { ...pull };
    const data = metadata(pr);
    change(pr, data);
    const { client } = await transport(t, data);
    await assert.rejects(checkRepairApproval(client, pr, tag), error);
  });
}

test("later pages can resolve changes or supersede an approval even after a comment", async (t) => {
  const data = metadata();
  const { client, server } = await transport(t, data);
  data.links[reviews] =
    `<${server.url}/repos/${repository}/${reviews}?page=2>; rel="next", <${server.url}/repos/${repository}/${reviews}?page=2>; rel="last"`;
  const request = { ...data.approval, id: 2, state: "CHANGES_REQUESTED" };
  data.pages[reviews] = [data.approval];
  data.pages[reviews + ":2"] = [request];
  await assert.rejects(
    checkRepairApproval(client, pull, tag),
    /unresolved changes/,
  );
  data.pages[reviews] = [request];
  data.pages[reviews + ":2"] = [
    data.approval,
    { ...request, id: 3, state: "COMMENTED" },
  ];
  for (const role of ["maintain", "admin"]) {
    data.access.permission = role;
    await checkRepairApproval(client, pull, tag);
  }
});

const prior = "v1.2.2";
const earlier = "v1.2.0";
const unrelated = "v1.2.3";
const scripts = [
  "hooks.json",
  "hooks/hooks.claude.json",
  "hooks/hooks.copilot.json",
  "hooks/hooks.codex.json",
  "hooks/fetch-hook.ps1",
  "hooks/run-hook.cmd",
  "bin/agx",
];
const failedSums = runtimeSums("b");
function history(shipped = runtimeSums("a"), oldest = runtimeSums("c")) {
  const root = scratchDir("repair-");
  initRepo(root);
  git(root, "config", "core.filemode", "false");
  const older = commitFiles(
    root,
    { ...manifestFiles(earlier.slice(1)), [SHIPPED_RECORD]: oldest },
    "older",
  );
  git(root, "tag", earlier);
  const previousSha = commitFiles(
    root,
    { ...manifestFiles(prior.slice(1)), [SHIPPED_RECORD]: shipped },
    "published",
  );
  git(root, "tag", "-a", prior, "-m", "annotated");
  git(root, "switch", "-qc", "side");
  const side = commitFiles(
    root,
    manifestFiles(unrelated.slice(1)),
    "published off main",
  );
  git(root, "tag", unrelated);
  git(root, "switch", "-q", "main");
  git(root, "merge", "--no-ff", "-s", "ours", side, "-m", "merge side");
  commitFiles(
    root,
    {
      [BUILD_RECORD]: failedSums,
      ...Object.fromEntries(scripts.map((path) => [path, readRepoText(path)])),
    },
    "reviewed changes",
  );
  git(root, "update-index", "--chmod=+x", "bin/agx", "hooks/run-hook.cmd");
  git(root, "commit", "--quiet", "--allow-empty", "-m", "launcher modes");
  const targetSha = commitFiles(
    root,
    { ...manifestFiles(tag.slice(1)), [SHIPPED_RECORD]: failedSums },
    "chore(release): " + tag + " [skip ci]",
  );
  git(root, "tag", tag);
  const baseSha = commitFiles(root, { notes: "later work" }, "docs");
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
  const target = {
    root,
    baseSha,
    targetSha,
    tag,
    author: "Agentics Test",
    runnerTemp: scratchDir("repair-reader-"),
  };
  return {
    target,
    pr: { ...pull, headSha, baseSha, mergeSha },
    previousSha,
    older,
    side,
  };
}

function failure(fx: ReturnType<typeof history>, pages: Pages) {
  const { baseSha, targetSha } = fx.target;
  const workflow = ".github/workflows/release.lock.yml";
  const { name, ...producer } = failureProducers[0];
  const record: FailureRecord = {
    repository,
    workflow,
    runId: "321",
    attempt: "2",
    targetSha,
    tag,
    ...producer,
    asset: HOOK_BINARIES[0]!,
    expected: failedSums.slice(0, 64),
    observed: "a".repeat(64),
  };
  const repo = { id: 42, full_name: repository };
  const run = {
    id: 321,
    run_number: 8,
    run_attempt: 2,
    workflow_id: 29,
    path: workflow,
    event: "workflow_dispatch",
    head_branch: "main",
    head_sha: baseSha,
    status: "completed",
    conclusion: "failure",
    repository: repo,
    head_repository: repo,
  };
  const job = {
    id: 55,
    run_id: 321,
    run_attempt: 2,
    head_sha: baseSha,
    name: producer.job,
    status: "completed",
    conclusion: "failure",
    steps: [
      { name, status: "completed", conclusion: "failure" },
      ...["Record", "Upload"].map((action) => ({
        name: action + " conformance mismatch",
        status: "completed",
        conclusion: "success",
      })),
    ],
  };
  const artifact = {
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
  const rules = {
    id: 14,
    target: "tag",
    enforcement: "active",
    conditions: {
      ref_name: { include: ["refs/tags/v*"], exclude: [] as string[] },
    },
    rules: ["creation", "update", "deletion"].map((type) => ({ type })),
  };
  const ref = (tag: string, sha: string) => ({
    ref: "refs/tags/" + tag,
    object: { type: "commit", sha },
  });
  Object.assign(pages, {
    "actions/workflows/release.lock.yml": { id: 29, path: workflow },
    "actions/workflows/release.lock.yml/runs": {
      total_count: 1,
      workflow_runs: [run],
    },
    "actions/runs/321": run,
    "actions/runs/321/attempts/2/jobs": { total_count: 1, jobs: [job] },
    "actions/runs/321/artifacts": { total_count: 1, artifacts: [artifact] },
    ["git/ref/tags/" + tag]: ref(tag, targetSha),
    rulesets: [rules],
    "rulesets/14": rules,
    ["git/ref/tags/" + prior]: ref(prior, fx.previousSha),
    ["git/ref/tags/" + unrelated]: ref(unrelated, fx.side),
    ["git/ref/tags/" + earlier]: ref(earlier, fx.older),
    releases: [unrelated, earlier, prior].map((tag_name, i) => ({
      id: i + 1,
      tag_name,
      draft: false,
      prerelease: true,
    })),
  });
  return record;
}

async function eligible(t: TestContext, fx = history()) {
  const data = metadata(fx.pr);
  const record = failure(fx, data.pages);
  const { client, server } = await transport(t, data);
  const { path } = await discoverRecovery(client, fx.target);
  const file = join(path, "failure.json");
  writeFileSync(file, JSON.stringify(record));
  const input = {
    client,
    target: fx.target,
    pr: fx.pr,
    path,
    outcome: "success",
  };
  return { input, data, record, file, server };
}

test("verified mismatch selects the latest earlier published first-parent tag, excluding a merged side release", async (t) => {
  const fx = history();
  const { input } = await eligible(t, fx);
  assert.deepEqual(await selectHookRepair(input), {
    tag: prior,
    sha: fx.previousSha,
  });
});

test("a reserved subject cannot replace review, pinned evidence or unpublished status", async (t) => {
  const { input, data, record, file } = await eligible(t);
  const missing = await discoverRecovery(input.client, input.target);
  await assert.rejects(
    selectHookRepair({ ...input, path: missing.path }),
    /one regular failure.json/,
  );
  await assert.rejects(
    selectHookRepair({ ...input, outcome: "skipped" }),
    /download did not succeed/,
  );
  writeFileSync(file, JSON.stringify({ ...record, attempt: "1" }));
  await assert.rejects(
    selectHookRepair(input),
    /wrong failure report identity/,
  );
  writeFileSync(file, JSON.stringify(record));
  data.approval.state = "DISMISSED";
  await assert.rejects(selectHookRepair(input), /current approval/);
  data.approval.state = "APPROVED";
  (data.pages.releases as unknown[]).push({
    id: 4,
    tag_name: tag,
    draft: false,
    prerelease: false,
  });
  await assert.rejects(selectHookRepair(input), {
    message: tag + " is already published",
  });
});

test("publication during selection cannot grant a repair exception", async (t) => {
  const { input, data } = await eligible(t);
  const releases = data.pages.releases as unknown[];
  let listings = 0;
  Object.defineProperty(data.pages, "releases", {
    get() {
      if (++listings === 2)
        releases.push({
          id: 4,
          tag_name: tag,
          draft: false,
          prerelease: false,
        });
      return releases;
    },
  });
  await assert.rejects(
    selectHookRepair(input),
    /published during repair selection/,
  );
});

test("the merge must bind the reviewed head to the release evidence base", async (t) => {
  const { input, data } = await eligible(t);
  const pr = { ...input.pr, baseSha: stale };
  data.live.base.sha = stale;
  await assert.rejects(selectHookRepair({ ...input, pr }), /evidence base/);
  data.live.base.sha = input.pr.baseSha;
  data.live.head.sha = data.approval.commit_id = stale;
  await assert.rejects(
    selectHookRepair({ ...input, pr: { ...input.pr, headSha: stale } }),
    /merge parents/,
  );
});

test("a moved published ref cannot supply an earlier pair", async (t) => {
  const { input, data } = await eligible(t);
  data.pages["git/ref/tags/" + prior] = {
    ref: "refs/tags/" + prior,
    object: { type: "commit", sha: stale },
  };
  await assert.rejects(selectHookRepair(input), /published ref/);
  const annotated = git(
    input.target.root,
    "rev-parse",
    "refs/tags/" + prior,
  ).trim();
  data.pages["git/ref/tags/" + prior] = {
    ref: "refs/tags/" + prior,
    object: { type: "tag", sha: annotated },
  };
  const sha = git(input.target.root, "rev-parse", prior + "^{}").trim();
  const object = {
    sha: annotated,
    tag: prior,
    object: { type: "commit", sha },
  };
  data.pages["git/tags/" + annotated] = object;
  assert.deepEqual(await selectHookRepair(input), { sha, tag: prior });
  object.tag = earlier;
  await assert.rejects(
    selectHookRepair(input),
    /invalid annotated published ref/,
  );
});

test("a published side tag alone supplies no baseline", async (t) => {
  const { input, data } = await eligible(t);
  data.pages.releases = [
    { id: 1, tag_name: unrelated, draft: false, prerelease: false },
  ];
  await assert.rejects(
    selectHookRepair(input),
    /no earlier published first-parent release/,
  );
});

test("repair compares each protected blob and Git mode even when the checkout ignores modes", async (t) => {
  const { input, data } = await eligible(t);
  const { root } = input.target;
  for (const path of [...scripts, ...MANIFEST_PATHS, SHIPPED_RECORD]) {
    for (const change of ["mode", "blob"]) {
      await t.test(path + " " + change, async () => {
        git(root, "read-tree", input.pr.headSha);
        const [mode, oid] = git(root, "ls-files", "--stage", path).split(" ");
        const nextMode =
          change === "blob" ? mode! : mode === "100644" ? "100755" : "100644";
        const nextOid =
          change === "mode"
            ? oid!
            : git(root, "rev-parse", "HEAD:notes").trim();
        git(root, "update-index", "--cacheinfo", nextMode, nextOid, path);
        const tree = git(root, "write-tree").trim();
        const headSha = git(
          root,
          "commit-tree",
          tree,
          "-p",
          input.pr.baseSha,
          "-m",
          "change " + path,
        ).trim();
        const mergeSha = git(
          root,
          "commit-tree",
          tree,
          "-p",
          input.pr.baseSha,
          "-p",
          headSha,
          "-m",
          "merge",
        ).trim();
        data.live.merge_commit_sha = mergeSha;
        data.live.head.sha = data.approval.commit_id = headSha;
        await assert.rejects(
          selectHookRepair({
            ...input,
            pr: { ...input.pr, headSha, mergeSha },
          }),
          { message: path + ": protected " + change + " differs from base" },
        );
      });
    }
  }
});

const windows = process.platform === "win32";
const host = `agx-${windows ? "windows" : process.platform}-${process.arch === "x64" ? "amd64" : process.arch}${windows ? ".exe" : ""}`;

async function nativeFixture(t: TestContext) {
  const trusted = scratchDir("trusted-");
  function build(command: string, output: string) {
    const file = join(trusted, output);
    execFileSync(
      "go",
      ["-C", "hooks/go", "build", "-o", file, "./cmd/" + command],
      {
        cwd: repoRoot,
        env: { ...fixtureGitEnv(), GOPROXY: "off" },
      },
    );
    return file;
  }
  const hooktool = build("hooktool", windows ? "hooktool.exe" : "hooktool");
  const runtime = readFileSync(build("hook", host));
  const digests = new Map(
    HOOK_BINARIES.map((name) => [name, sha256(name === host ? runtime : name)]),
  );
  const shipped = HOOK_BINARIES.map(
    (name) => digests.get(name) + "  bin/" + name + "\n",
  ).join("");
  const fx = history(shipped);
  const { input, data, server } = await eligible(t, fx);
  const assets = expectedAssetNames(prior).map((name, i) => ({
    name,
    id: i + 1,
  }));
  const asset = (name: string) =>
    "releases/assets/" + assets.find((a) => a.name === name)!.id;
  const download = "/" + prior + "/" + host;
  data.pages[download] = runtime;
  data.pages["releases/tags/" + prior] = {
    id: 3,
    tag_name: prior,
    draft: false,
    prerelease: true,
    published_at: "2026-01-01T00:00:00Z",
    assets,
  };
  if (windows) {
    const plugin = pluginTarballName(prior);
    const file = join(trusted, plugin);
    const launcher = build("launcher", "agx.exe");
    git(
      fx.target.root,
      "archive",
      "--format=tar.gz",
      "--output=" + file,
      "--prefix=agentics-plugin-" + prior + "/bin/",
      "--add-file=" + launcher,
      "HEAD:bin",
    );
    const archive = readFileSync(file);
    digests.set(plugin, sha256(archive));
    data.pages[asset(plugin)] = archive;
  }
  const sums = checksumAssetNames(prior)
    .map((name) => (digests.get(name) ?? "0".repeat(64)) + "  " + name + "\n")
    .join("");
  const checksums = asset(CHECKSUMS_NAME);
  data.pages[checksums] = Buffer.from(sums);
  data.pages[`/${prior}/${CHECKSUMS_NAME}`] = Buffer.from(sums);
  const options = { ...input, compatibility: { hooktool, fixtures: repoRoot } };
  return { options, fx, data, download, checksums, sums, server };
}

for (const rejectDigest of [false, true]) {
  const outcome = rejectDigest ? "non-host digest rejection" : "success";
  test("an inherited source index stays intact on " + outcome, async (t) => {
    const { options, data, checksums, sums, server } = await nativeFixture(t);
    const { root } = options.target;
    const nonHost = HOOK_BINARIES.find((name) => name !== host)!;
    if (rejectDigest)
      data.pages[checksums] = Buffer.from(
        sums.replace(sha256(nonHost), "0".repeat(64)),
      );

    writeFileSync(join(root, "notes"), "already staged");
    git(root, "add", "--", "notes");
    const snapshot = () => ({
      entries: git(root, "ls-files", "--stage"),
      status: git(root, "status", "--porcelain"),
    });
    const before = snapshot();
    const inherited = process.env.GIT_INDEX_FILE;
    try {
      process.env.GIT_INDEX_FILE = join(root, ".git", "index");
      const matrix = runRepairMatrix(options, { releaseUrl: server.url });
      if (rejectDigest)
        await assert.rejects(
          matrix,
          new RegExp("published digest mismatch for " + nonHost),
        );
      else assert.equal((await matrix).tag, prior);
    } finally {
      if (inherited === undefined) delete process.env.GIT_INDEX_FILE;
      else process.env.GIT_INDEX_FILE = inherited;
    }
    assert.deepEqual(snapshot(), before);
  });
}

test("private pair runs both native phases with reviewed dispatchers, then rechecks live approval", async (t) => {
  const { options, fx, data, download, checksums, sums, server } =
    await nativeFixture(t);
  const { root, runnerTemp } = fx.target;
  const snapshot = () => ({
    refs: git(root, "show-ref"),
    status: git(root, "status", "--porcelain"),
    shipped: readFileSync(join(root, SHIPPED_RECORD)),
    temp: readdirSync(runnerTemp),
  });
  const before = snapshot();
  const fixture = { releaseUrl: server.url };
  const result = await runRepairMatrix(options, fixture);
  assert.deepEqual(result, {
    tag: prior,
    sha: fx.previousSha,
    reports: ["cold", "offline"].map(
      (phase) =>
        `exercised ${windows ? "4 windows" : "8 linux"} compatibility fields (${phase})`,
    ),
  });
  assert.equal(server.requests.filter((r) => r.url === download).length, 1);
  assert.deepEqual(snapshot(), before);

  const nonHost = HOOK_BINARIES.find((name) => name !== host)!;
  data.pages[checksums] = Buffer.from(
    sums.replace(sha256(nonHost), "0".repeat(64)),
  );
  await assert.rejects(
    runRepairMatrix(options, fixture),
    new RegExp("published digest mismatch for " + nonHost),
  );
  assert.equal(server.requests.filter((r) => r.url === download).length, 1);
  data.pages[checksums] = Buffer.from(sums);
  const runtime = data.pages[download];
  Object.defineProperty(data.pages, download, {
    get() {
      data.approval.state = "DISMISSED";
      return runtime;
    },
  });
  await assert.rejects(runRepairMatrix(options, fixture), /current approval/);
  assert.equal(server.requests.filter((r) => r.url === download).length, 2);
  assert.deepEqual(snapshot(), before);
});

test("private staging never makes candidate tools trusted or allows mixed release transports", async (t) => {
  const { input, server } = await eligible(t);
  const compatibility = { fixtures: repoRoot, hooktool: process.execPath };
  const fixture = { releaseUrl: server.url };
  const requests = server.requests.length;
  for (const name of ["hooktool", "fixtures"]) {
    const untrusted = {
      ...compatibility,
      [name]: join(input.target.root, "bin/agx"),
    };
    await assert.rejects(
      runRepairMatrix({ ...input, compatibility: untrusted }, fixture),
      new RegExp(name + " must be outside"),
    );
  }
  await assert.rejects(
    runRepairMatrix({ ...input, compatibility }),
    /canonical release transport/,
  );
  assert.equal(
    server.requests.length,
    requests,
    "transport and tooling must be checked before API access",
  );
  await assert.rejects(
    runRepairMatrix(
      { ...input, compatibility },
      { releaseUrl: server.url + "/other" },
    ),
    /loopback/,
  );
});

test("an invalid earlier shipped roster cannot be selected for substitution", async (t) => {
  const { input, data } = await eligible(
    t,
    history(undefined, runtimeSums("c").replace("bin/", "bad/")),
  );
  data.pages.releases = [
    { id: 2, tag_name: earlier, draft: false, prerelease: true },
  ];
  await assert.rejects(
    selectHookRepair(input),
    /canonical runtime checksum roster/,
  );
});

async function rehearsalFixture(t: TestContext) {
  const { options, data, server, download, checksums, sums } =
    await nativeFixture(t);
  const { root, runnerTemp } = options.target;
  const fixture = { releaseUrl: server.url };
  const snapshot = () => ({
    refs: git(root, "show-ref"),
    head: git(root, "rev-parse", "HEAD"),
    index: git(root, "ls-files", "--stage"),
    status: git(root, "status", "--porcelain", "-uall"),
    diff: git(root, "diff", "--binary", "HEAD"),
    failedTree: git(root, "ls-tree", "-r", tag),
    failure: readFileSync(join(options.path, "failure.json")),
    temp: readdirSync(runnerTemp, { recursive: true }).sort(),
  });
  function propose(files: Record<string, string>) {
    const { baseSha, headSha } = options.pr;
    const tree = commitFiles(root, files, "proposed tree");
    options.pr.mergeSha = data.live.merge_commit_sha = git(
      root,
      "commit-tree",
      tree + "^{tree}",
      "-p",
      baseSha,
      "-p",
      headSha,
      "-m",
      "proposed merge",
    ).trim();
    // Neither the checkout nor the PR head supplies the merge's build record.
    writeFileSync(join(root, BUILD_RECORD), runtimeSums("e"));
  }
  return {
    options,
    data,
    server,
    download,
    fixture,
    snapshot,
    propose,
    checksums,
    sums,
  };
}

const needsShell = platformSkip(
  "POSIX verifier fixture",
  !windows,
  "requires /bin/sh",
);

// Delegate both compatibility phases to the real runner. Stand in for its
// cross-compiler, keeping the real Git, release CLI, go version and archives.
async function buildFixture(
  t: TestContext,
  fault?: "record" | "runtime" | "archive",
) {
  const fx = await rehearsalFixture(t);
  const { compatibility } = fx.options;
  const tools = dirname(compatibility.hooktool);
  const builds = join(tools, "builds");
  const first = HOOK_BINARIES[0]!;
  const sums = HOOK_BINARIES.map(
    (name) =>
      sha256(name === first ? readFileSync(join(tools, host)) : name) +
      "  bin/" +
      name +
      "\n",
  ).join("");
  fx.propose({
    [BUILD_RECORD]: fault === "record" ? sums.replace("  bin/", " bin/") : sums,
    "hooks/go/go.mod": readRepoText("hooks/go/go.mod"),
    "hooks/go/cmd/hook/main.go": "// repaired source\n",
    ".agents/plugins/marketplace.json": "{}",
    LICENSE: "fixture license",
    "THIRD_PARTY_NOTICES.md": "fixture notices",
    "skills/example/SKILL.md": "fixture skill",
    ".github/tools/src/release/cli.ts":
      "throw new Error('ran the candidate release code')",
  });
  compatibility.hooktool = join(tools, "runner");
  writeFileSync(
    compatibility.hooktool,
    `#!/bin/sh
set -eu
tools=$(dirname "$0")
if [ "$1" = compatibility ]; then exec "$tools/hooktool" "$@"; fi
test "$1" = build
test -z "\${REPAIR_TEST_CREDENTIAL-}"
test "$GOTOOLCHAIN:$GOPROXY:$GOSUMDB:$GOVCS:$GOENV:$GOWORK" = "local:off:off:*:off:off:off"
test "$GIT_CONFIG_NOSYSTEM:$GIT_ATTR_NOSYSTEM:$GIT_NO_REPLACE_OBJECTS:$GIT_NO_LAZY_FETCH:$GIT_TERMINAL_PROMPT" = "1:1:1:1:0"
test -z "$GIT_TEMPLATE_DIR"
test -z "$GIT_ALLOW_PROTOCOL"
mkdir -p "$GOCACHE"
mkdir "$GOCACHE/first-use" || { echo "shared build cache" >&2; exit 69; }
test "$(cat "$3/cmd/hook/main.go")" = "// repaired source"
cmp "$5" hooks/SHA256SUMS
git rev-parse HEAD^ refs/heads/main refs/tags/v1.2.5 >> "$tools/builds"
for name in ${HOOK_BINARIES.join(" ")}; do printf %s "$name" > "$7/$name"; done
cp "$tools/${host}" "$7/${first}"
mkdir "$7/bin"
printf launcher > "$7/bin/agx.exe"
if [ "${fault}" = runtime ]; then printf wrong > "$7/agx-linux-amd64"; fi
if [ "${fault}" = archive ] && [ "$(wc -l < "$tools/builds")" -gt 3 ]; then
  printf different > "$7/bin/agx.exe"
fi
`,
    { mode: 0o700 },
  );
  return { ...fx, builds };
}

test(
  "rehearsal cannot replace a failed earlier-release matrix",
  { skip: needsShell },
  async (t) => {
    const { options, data, checksums, sums, fixture, snapshot, builds } =
      await buildFixture(t);
    const before = snapshot();
    const other = HOOK_BINARIES.find((name) => name !== host)!;
    data.pages[checksums] = Buffer.from(
      sums.replace(sha256(other), "0".repeat(64)),
    );
    await assert.rejects(
      verifyHookRepair(options, fixture),
      new RegExp("published digest mismatch for " + other),
    );
    assert.equal(existsSync(builds), false);
    assert.deepEqual(snapshot(), before);
  },
);

test(
  "a passing earlier matrix cannot certify a malformed merge build record",
  { skip: needsShell },
  async (t) => {
    const { options, server, download, fixture, snapshot } = await buildFixture(
      t,
      "record",
    );
    const before = snapshot();
    await assert.rejects(
      verifyHookRepair(options, fixture),
      /release: set-version: hooks\/BUILD-SHA256SUMS: expected the canonical runtime checksum roster/,
    );
    assert.equal(server.requests.filter((r) => r.url === download).length, 1);
    assert.deepEqual(snapshot(), before);
  },
);

test(
  "rehearsal refuses a runtime that differs from the promoted merge digest",
  { skip: needsShell },
  async (t) => {
    const { options, fixture, snapshot } = await buildFixture(t, "runtime");
    const before = snapshot();
    await assert.rejects(
      verifyHookRepair(options, fixture),
      new RegExp(
        "release: bundle: agx-linux-amd64 built as sha256 " +
          sha256("wrong") +
          ", but hooks/SHA256SUMS records " +
          sha256("agx-linux-amd64"),
      ),
    );
    assert.deepEqual(snapshot(), before);
  },
);

test(
  "rehearsal compares independently checksummed plugin archives",
  { skip: needsShell },
  async (t) => {
    const { options, fixture, snapshot } = await buildFixture(t, "archive");
    const before = snapshot();
    await assert.rejects(verifyHookRepair(options, fixture), {
      message:
        "repair rehearsal: independent bundle differs at " +
        pluginTarballName("v1.2.5"),
    });
    assert.deepEqual(snapshot(), before);
  },
);

test(
  "repair approval must still be current after rehearsal",
  { skip: needsShell },
  async (t) => {
    const { options, fixture, snapshot, data, builds } = await buildFixture(t);
    const before = snapshot();
    Object.defineProperty(data.pages, reviews, {
      get: () => (existsSync(builds) ? [] : [data.approval]),
    });
    await assert.rejects(
      verifyHookRepair(options, fixture),
      /current approval on the tested head/,
    );
    assert.deepEqual(snapshot(), before);
  },
);

test(
  "publication during rehearsal rules out the repair verdict",
  { skip: needsShell },
  async (t) => {
    const { options, fixture, snapshot, data, builds } = await buildFixture(t);
    const before = snapshot();
    const original = data.pages.releases as unknown[];
    Object.defineProperty(data.pages, "releases", {
      get: () =>
        existsSync(builds)
          ? [
              ...original,
              { id: 4, tag_name: tag, draft: false, prerelease: false },
            ]
          : original,
    });
    await assert.rejects(verifyHookRepair(options, fixture), {
      message: tag + " was published during repair rehearsal",
    });
    assert.deepEqual(snapshot(), before);
  },
);

test(
  "a reproducible rehearsal certifies the repair only and keeps credentials out of child processes",
  { skip: needsShell },
  async (t) => {
    const { options, fixture, snapshot, builds, server, download } =
      await buildFixture(t);
    const bin = scratchDir("observe-");
    const untrusted = join(options.target.root, "bin");
    writeFileSync(join(untrusted, "go"), "#!/bin/sh\nexit 68\n", {
      mode: 0o700,
    });
    const before = snapshot();
    const log = join(bin, "git-calls");
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh
case "$2" in
  */rehearsal-*/repo)
    test -z "\${REPAIR_TEST_CREDENTIAL-}" || exit 67
    printf '%s\\n' "$3" >> "$(dirname "$0")/git-calls" ;;
esac
PATH=\${PATH#*:}
exec git "$@"
`,
      { mode: 0o700 },
    );
    const path = process.env.PATH!;
    const saved = process.env.REPAIR_TEST_CREDENTIAL;
    t.after(() => {
      process.env.PATH = path;
      if (saved === undefined) delete process.env.REPAIR_TEST_CREDENTIAL;
      else process.env.REPAIR_TEST_CREDENTIAL = saved;
    });
    process.env.PATH = [bin, untrusted, path].join(delimiter);
    process.env.REPAIR_TEST_CREDENTIAL = "fixture-only";
    const outcome = await verifyHookRepair(options, fixture);
    assert.equal(server.requests.filter((r) => r.url === download).length, 1);
    assert.deepEqual(snapshot(), before);
    const gitCalls = readFileSync(log, "utf8").split("\n");
    for (const command of ["init", "diff-index", "diff-tree", "archive"])
      assert.ok(gitCalls.includes(command), command);
    const commits = readFileSync(builds, "utf8").trim().split("\n");
    const sha = commits[1]!;
    assert.match(sha, /^[0-9a-f]{40}$/);
    const build = [options.pr.mergeSha, sha, sha];
    assert.deepEqual(commits, [...build, ...build]);
    assert.deepEqual(outcome, {
      tag: prior,
      sha: git(options.target.root, "rev-parse", prior + "^{}").trim(),
      reports: ["cold", "offline"].map(
        (phase) => `exercised 8 linux compatibility fields (${phase})`,
      ),
      result: "repair verified, v1.2.4 still unavailable",
    });

    // When PATH contains only relative/nonexistent/inside-checkout entries, rehearsal refuses with no trusted tool directories.
    writeFileSync(
      join(untrusted, "git"),
      `#!/bin/sh\nPATH=${JSON.stringify(path)} exec git "$@"\n`,
      { mode: 0o700 },
    );
    const wrappedTool = join(bin, "wrapped-hooktool");
    writeFileSync(
      wrappedTool,
      `#!/bin/sh\nPATH=${JSON.stringify(path)} exec ${JSON.stringify(options.compatibility.hooktool)} "$@"\n`,
      { mode: 0o700 },
    );
    process.env.PATH = [
      "relative-bin",
      untrusted,
      join(options.target.root, "does-not-exist"),
    ].join(delimiter);
    await assert.rejects(
      verifyHookRepair(
        {
          ...options,
          compatibility: { ...options.compatibility, hooktool: wrappedTool },
        },
        fixture,
      ),
      /repair rehearsal: no trusted tool directories/,
    );
  },
);

test("checkRepairApproval validates row/id types, PR SHAs, transport URLs, review states, and collaborator logins", async (t) => {
  // Invalid PR numbers and SHAs rejected before HTTP.
  const dummyClient = new GithubClient({
    token: "fixture",
    apiUrl: "http://127.0.0.1:9",
  });
  for (const bad of [
    { ...pull, number: 0 },
    { ...pull, number: -1 },
    { ...pull, number: 1.5 },
    { ...pull, number: Number.MAX_SAFE_INTEGER + 1 },
    { ...pull, baseSha: "short" },
    { ...pull, headSha: "short" },
    { ...pull, mergeSha: "short" },
    { ...pull, title: `${title}\ninjected` },
  ]) {
    await assert.rejects(
      checkRepairApproval(dummyClient, bad, tag),
      /canonical pull request|repair subject/,
    );
  }

  // Non-canonical transport URLs rejected (including loopback anchor bypasses).
  for (const badUrl of [
    "https://evil.example/",
    "https://evil.example/http://127.0.0.1:80/",
    "http://127.0.0.1:80/extra",
  ]) {
    const fakeClient = Object.assign(Object.create(GithubClient.prototype), {
      baseUrl: badUrl,
    }) as GithubClient;
    await assert.rejects(
      checkRepairApproval(fakeClient, pull, tag),
      /expected canonical PR transport/,
      badUrl,
    );
  }

  // Malformed row shapes (null, array, primitive), invalid author/review IDs, PENDING vs unknown review states, and bad logins.
  for (const [label, mutate, reason] of [
    [
      "live.base null",
      (d: Metadata) => ((d.live as Record<string, unknown>).base = null),
      /invalid PR evidence/,
    ],
    [
      "live.base array",
      (d: Metadata) => ((d.live as Record<string, unknown>).base = []),
      /invalid PR evidence/,
    ],
    [
      "live.user primitive",
      (d: Metadata) => ((d.live as Record<string, unknown>).user = "x"),
      /invalid PR evidence/,
    ],
    [
      "author id zero",
      (d: Metadata) => (d.live.user = { ...author, id: 0 }),
      /live PR differs/,
    ],
    [
      "review user id zero",
      (d: Metadata) => (d.approval.user = { ...reviewer, id: 0 }),
      /invalid review decision/,
    ],
    [
      "unknown review state",
      (d: Metadata) => (d.approval.state = "UNKNOWN"),
      /invalid review decision/,
    ],
    [
      "non-string login",
      (d: Metadata) =>
        (d.approval.user = { ...reviewer, login: 42 as unknown as string }),
      /current approval/,
    ],
    [
      "login leading slash",
      (d: Metadata) => (d.approval.user = { ...reviewer, login: "/reviewer" }),
      /current approval/,
    ],
    [
      "login trailing slash",
      (d: Metadata) => (d.approval.user = { ...reviewer, login: "reviewer/x" }),
      /current approval/,
    ],
  ] as [string, (d: Metadata) => void, RegExp][]) {
    const data = metadata();
    mutate(data);
    const { client } = await transport(t, data);
    await assert.rejects(checkRepairApproval(client, pull, tag), reason, label);
  }

  // PENDING reviews are ignored rather than failing as invalid decision.
  {
    const data = metadata();
    data.pages[reviews] = [
      data.approval,
      {
        id: 2,
        user: { id: 0, login: "draft", type: "User" },
        state: "PENDING",
        commit_id: pull.headSha,
      },
    ];
    const { client } = await transport(t, data);
    await checkRepairApproval(client, pull, tag);
  }
});

test("selectHookRepair and runRepairMatrix reject missing/ambiguous/mismatched tags, invalid base modes, and relative/inside paths", async (t) => {
  // Missing local published tag.
  {
    const { input, data } = await eligible(t);
    (data.pages.releases as unknown[]).push({
      id: 9,
      tag_name: "v1.0.99",
      draft: false,
      prerelease: false,
    });
    await assert.rejects(
      selectHookRepair(input),
      /missing published tag v1\.0\.99/,
    );
  }

  // Ambiguous published tags on same commit.
  {
    const { input, data } = await eligible(t);
    git(input.target.root, "tag", "v1.2.1", prior);
    (data.pages.releases as unknown[]).push({
      id: 10,
      tag_name: "v1.2.1",
      draft: false,
      prerelease: false,
    });
    await assert.rejects(
      selectHookRepair(input),
      /ambiguous published tags at/,
    );
  }

  // Published tag whose tagged commit carries a different snapshot version.
  {
    const { input, data } = await eligible(t);
    git(input.target.root, "tag", "v1.2.1", prior);
    data.pages.releases = [
      { id: 11, tag_name: "v1.2.1", draft: false, prerelease: false },
    ];
    await assert.rejects(
      selectHookRepair(input),
      /published tag differs from tagged version/,
    );
  }

  // checkPublishedRef: wrong ref name, wrong object type, wrong annotated tag sha.
  {
    const { input, data } = await eligible(t);
    const sha = git(input.target.root, "rev-parse", prior + "^{}").trim();
    data.pages["git/ref/tags/" + prior] = {
      ref: "refs/tags/v0.0.0",
      object: { type: "commit", sha },
    };
    await assert.rejects(
      selectHookRepair(input),
      /published ref differs from local tag/,
    );

    data.pages["git/ref/tags/" + prior] = {
      ref: "refs/tags/" + prior,
      object: { type: "blob", sha },
    };
    await assert.rejects(
      selectHookRepair(input),
      /published ref differs from local tag/,
    );

    const annotated = git(
      input.target.root,
      "rev-parse",
      "refs/tags/" + prior,
    ).trim();
    data.pages["git/ref/tags/" + prior] = {
      ref: "refs/tags/" + prior,
      object: { type: "tag", sha: annotated },
    };
    data.pages["git/tags/" + annotated] = {
      sha: stale,
      tag: prior,
      object: { type: "commit", sha },
    };
    await assert.rejects(
      selectHookRepair(input),
      /invalid annotated published ref/,
    );
  }

  // checkMerge: invalid base executable mode (100644 instead of 100755) and missing regular blob (symlink).
  {
    const { input, data } = await eligible(t);
    const { root } = input.target;
    git(root, "read-tree", input.pr.baseSha);
    const oid = git(
      root,
      "rev-parse",
      `${input.pr.baseSha}:hooks/run-hook.cmd`,
    ).trim();
    git(
      root,
      "update-index",
      "--cacheinfo",
      "100644",
      oid,
      "hooks/run-hook.cmd",
    );
    const badBaseTree = git(root, "write-tree").trim();
    const badBase = git(
      root,
      "commit-tree",
      badBaseTree,
      "-p",
      input.pr.baseSha,
      "-m",
      "bad mode base",
    ).trim();
    const badHead = git(
      root,
      "commit-tree",
      badBaseTree,
      "-p",
      badBase,
      "-m",
      "bad mode head",
    ).trim();
    const badMerge = git(
      root,
      "commit-tree",
      badBaseTree,
      "-p",
      badBase,
      "-p",
      badHead,
      "-m",
      "bad mode merge",
    ).trim();
    data.live.base.sha = badBase;
    data.live.head.sha = data.approval.commit_id = badHead;
    data.live.merge_commit_sha = badMerge;
    await assert.rejects(
      selectHookRepair({
        ...input,
        target: { ...input.target, baseSha: badBase },
        pr: {
          ...input.pr,
          baseSha: badBase,
          headSha: badHead,
          mergeSha: badMerge,
        },
      }),
      /hooks\/run-hook\.cmd: invalid base mode/,
    );

    git(
      root,
      "update-index",
      "--cacheinfo",
      "120000",
      oid,
      "hooks/run-hook.cmd",
    );
    const symTree = git(root, "write-tree").trim();
    const symBase = git(
      root,
      "commit-tree",
      symTree,
      "-p",
      input.pr.baseSha,
      "-m",
      "sym base",
    ).trim();
    const symHead = git(
      root,
      "commit-tree",
      symTree,
      "-p",
      symBase,
      "-m",
      "sym head",
    ).trim();
    const symMerge = git(
      root,
      "commit-tree",
      symTree,
      "-p",
      symBase,
      "-p",
      symHead,
      "-m",
      "sym merge",
    ).trim();
    data.live.base.sha = symBase;
    data.live.head.sha = data.approval.commit_id = symHead;
    data.live.merge_commit_sha = symMerge;
    await assert.rejects(
      selectHookRepair({
        ...input,
        target: { ...input.target, baseSha: symBase },
        pr: {
          ...input.pr,
          baseSha: symBase,
          headSha: symHead,
          mergeSha: symMerge,
        },
      }),
      /hooks\/run-hook\.cmd: missing regular blob/,
    );
  }

  // runRepairMatrix: relative paths, runnerTemp inside candidate, loopback regex anchors.
  {
    const { input, server } = await eligible(t);
    const fixture = { releaseUrl: server.url };
    const compatibility = { fixtures: repoRoot, hooktool: process.execPath };
    await assert.rejects(
      runRepairMatrix(
        { ...input, compatibility: { ...compatibility, hooktool: "rel/tool" } },
        fixture,
      ),
      /hooktool must be an absolute path/,
    );
    await assert.rejects(
      runRepairMatrix(
        { ...input, compatibility: { ...compatibility, fixtures: "rel/fix" } },
        fixture,
      ),
      /fixtures must be an absolute path/,
    );
    await assert.rejects(
      runRepairMatrix(
        {
          ...input,
          target: { ...input.target, runnerTemp: "rel/tmp" },
          compatibility,
        },
        fixture,
      ),
      /runner temp must be an absolute path/,
    );
    await assert.rejects(
      runRepairMatrix(
        {
          ...input,
          target: { ...input.target, runnerTemp: input.target.root },
          compatibility,
        },
        fixture,
      ),
      /runner temp must be outside the candidate checkout/,
    );
    for (const badUrl of [
      "https://evil.example/http://127.0.0.1:80/",
      "http://127.0.0.1:80/extra",
    ]) {
      const fakeClient = Object.assign(Object.create(GithubClient.prototype), {
        baseUrl: badUrl,
      }) as GithubClient;
      await assert.rejects(
        runRepairMatrix(
          { ...input, client: fakeClient, compatibility },
          { releaseUrl: badUrl.slice(0, -1) },
        ),
        /expected matching loopback fixture/,
        badUrl,
      );
    }
  }
});
