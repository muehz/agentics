// Only a trusted Validate reader may select a baseline for an unavailable release.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { withStagedHooks } from "./ci-published-hooks.ts";
import {
  CHECKSUMS_NAME,
  derivableAssetNames,
  HOOK_BINARIES,
  verifyChecksums,
  verifyLocalAssets,
} from "../release/assets.ts";
import { run as resumeCheck } from "../release/commands/resume-check.ts";
import {
  BUILD_RECORD,
  releaseFilesAt,
  SHIPPED_RECORD,
} from "../release/runtime-record.ts";
import {
  formatVersion,
  FULL_SHA,
  MANIFESTS,
  parseVersion,
  readSnapshotAt,
} from "../release/version.ts";
import {
  discoverRecovery,
  verifyRecovery,
  type RecoveryTarget,
} from "../release/recovery-evidence.ts";
import {
  describeExit,
  git,
  gitBuffer,
  GithubClient,
  runCommand,
  succeeded,
  writeOutputs,
} from "../release/github.ts";

const repository = "muehz/agentics";
interface RepairPull {
  event: string;
  repository: string;
  number: number;
  title: string;
  baseSha: string;
  headSha: string;
  mergeSha: string;
}

type Row = Record<string, unknown>;
function row(value: unknown): Row {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("invalid PR evidence");
  return value as Row;
}
function validId(id: unknown): id is number {
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0;
}

function requirePull(pr: RepairPull, tag: string) {
  if (
    pr.event !== "pull_request" ||
    pr.repository !== repository ||
    !validId(pr.number) ||
    ![pr.baseSha, pr.headSha, pr.mergeSha].every((sha) => FULL_SHA.test(sha))
  )
    throw new Error("expected canonical pull request");
  const prefix = "fix(release): recover " + tag + " ";
  if (
    !pr.title.startsWith(prefix) ||
    !pr.title.slice(prefix.length).trim() ||
    /[\r\n]/.test(pr.title)
  )
    throw new Error("expected repair subject for " + tag);
}

/** Read current approval again at Summary. Never persist a boolean from selection. */
export async function checkRepairApproval(
  client: GithubClient,
  pr: RepairPull,
  tag: string,
) {
  requirePull(pr, tag);
  if (
    client.baseUrl !== "https://api.github.com/" &&
    !/^http:\/\/127\.0\.0\.1:\d{1,5}\/$/.test(client.baseUrl)
  )
    throw new Error("expected canonical PR transport");
  const route = repository + "/pulls/" + pr.number;
  const live = await client.readEvidence(route);
  const base = row(live.base),
    author = row(live.user);
  if (
    live.number !== pr.number ||
    live.state !== "open" ||
    live.title !== pr.title ||
    !validId(author.id) ||
    base.ref !== "main" ||
    row(base.repo).full_name !== repository ||
    base.sha !== pr.baseSha ||
    row(live.head).sha !== pr.headSha ||
    live.merge_commit_sha !== pr.mergeSha
  )
    throw new Error("live PR differs from tested merge");

  // "rulesets" selects the client's bare-array pagination checks, shared by PR reviews.
  const reviews = await client.listEvidence(route + "/reviews", "rulesets");
  // GitHub lists reviews chronologically. Only a subsequent decision from
  // the same account can supersede a request for changes.
  const current = new Map<number, Row>();
  for (const review of reviews) {
    if (review.state === "COMMENTED" || review.state === "PENDING") continue;
    const { id } = row(review.user);
    if (
      !validId(id) ||
      !["APPROVED", "DISMISSED", "CHANGES_REQUESTED"].some(
        (state) => state === review.state,
      )
    )
      throw new Error("invalid review decision");
    current.set(id, review);
  }
  let approved = false;
  for (const [id, review] of current) {
    if (review.state === "CHANGES_REQUESTED")
      throw new Error("unresolved changes requested");
    const { login, type } = row(review.user);
    if (
      review.state !== "APPROVED" ||
      review.commit_id !== pr.headSha ||
      id === author.id ||
      type !== "User" ||
      typeof login !== "string" ||
      !/^[a-zA-Z0-9-]+$/.test(login)
    )
      continue;
    const access = await client.readEvidence(
      repository + "/collaborators/" + login + "/permission",
    );
    const user = row(access.user);
    if (
      user.id === id &&
      user.login === login &&
      ["write", "maintain", "admin"].some((role) => role === access.permission)
    )
      approved = true;
  }
  if (!approved)
    throw new Error("repair requires current approval on the tested head");
}

// The trusted checkout must have the full tagged base history and the PR merge
// object. Pass the pinned download result from discoverRecovery in this job.
// Keep credentials in the read-only client alone, outside the Git environment.
interface RepairInput {
  client: GithubClient;
  pr: RepairPull;
  target: Omit<RecoveryTarget, "checkingRun">;
  path: string;
  outcome: string;
}

// Match the complete publication list to peeled local tags, then walk main
// in history order. A missing tag could hide a newer eligible baseline.
async function previousRelease(
  client: GithubClient,
  { root, targetSha, tag: failed }: RecoveryTarget,
) {
  const published = await client.publishedTags(repository);
  if (published.includes(failed))
    throw new Error(failed + " was published during repair selection");
  const refs = await sourceGit(root, [
    "for-each-ref",
    "--format=%(refname:strip=2) %(objectname) %(*objectname)",
    "refs/tags",
  ]);
  const tags = new Map<string, string>();
  for (const line of refs.trimEnd().split("\n")) {
    const [name, oid, peeled] = line.split(" ");
    if (name && oid) tags.set(name, peeled || oid);
  }
  const commits = new Map<string, string[]>();
  for (const tag of published) {
    const sha = tags.get(tag);
    if (!sha) throw new Error("missing published tag " + tag);
    commits.set(sha, [...(commits.get(sha) ?? []), tag]);
  }
  const history = await sourceGit(root, [
    "rev-list",
    "--first-parent",
    targetSha + "^",
    "--",
  ]);
  for (const sha of history.trim().split("\n")) {
    const matches = commits.get(sha);
    if (!matches) continue;
    if (matches.length !== 1)
      throw new Error("ambiguous published tags at " + sha);
    const tag = matches[0]!;
    if ("v" + (await readSnapshotAt(root, sha)).raw !== tag)
      throw new Error("published tag differs from tagged version");
    await checkPublishedRef(client, tag, sha);
    await releaseFilesAt(root, sha, pair);
    return { tag, sha };
  }
  throw new Error("no earlier published first-parent release");
}

/** Select a compatibility baseline only. This does not certify the repaired source. */
export async function selectHookRepair({
  client,
  pr,
  target,
  path,
  outcome,
}: RepairInput) {
  await checkRepairApproval(client, pr, target.tag);
  await checkMerge(target, pr);
  await verifyRecovery(
    client,
    { ...target, checkingRun: undefined },
    path,
    outcome,
  );
  return previousRelease(client, target);
}

async function checkPublishedRef(
  client: GithubClient,
  tag: string,
  sha: string,
) {
  const ref = await client.readEvidence(repository + "/git/ref/tags/" + tag);
  let object = row(ref.object);
  if (
    object.type === "tag" &&
    typeof object.sha === "string" &&
    FULL_SHA.test(object.sha)
  ) {
    const annotated = await client.readEvidence(
      repository + "/git/tags/" + object.sha,
    );
    if (annotated.sha !== object.sha || annotated.tag !== tag)
      throw new Error("invalid annotated published ref");
    object = row(annotated.object);
  }
  if (
    ref.ref !== "refs/tags/" + tag ||
    object.type !== "commit" ||
    object.sha !== sha
  )
    throw new Error("published ref differs from local tag " + tag);
}

const pair = [...MANIFESTS.map(({ path }) => path), SHIPPED_RECORD];
const executables = ["hooks/run-hook.cmd", "bin/agx"];
const dispatch = [
  "hooks.json",
  "hooks/hooks.claude.json",
  "hooks/hooks.copilot.json",
  "hooks/hooks.codex.json",
  "hooks/fetch-hook.ps1",
  ...executables,
];

// Git environment overrides take precedence over -C. Keep both source
// discovery and private writes independent of the caller's checkout.
function snapshotGitEnvironment(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.WINDIR,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TEMPLATE_DIR: "",
    GIT_NO_LAZY_FETCH: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
  };
}

function sourceGit(root: string, args: string[]) {
  return git(root, args, { env: snapshotGitEnvironment() });
}

async function entries(root: string, sha: string, paths: string[]) {
  const listing = await sourceGit(root, ["ls-tree", "-z", sha, "--", ...paths]);
  const lines = listing.split("\0");
  return paths.map((path) => {
    const line = lines.find((entry) => entry.endsWith("\t" + path));
    const match = line && /^(100644|100755) blob ([0-9a-f]{40})\t/.exec(line);
    if (!match) throw new Error(path + ": missing regular blob in " + sha);
    return { path, mode: match[1]!, oid: match[2]! };
  });
}

async function checkMerge({ root, baseSha }: RecoveryTarget, pr: RepairPull) {
  if (baseSha !== pr.baseSha)
    throw new Error("repair evidence base differs from PR");
  const parents = await sourceGit(root, [
    "rev-list",
    "--parents",
    "-1",
    pr.mergeSha,
  ]);
  if (parents.trim() !== [pr.mergeSha, baseSha, pr.headSha].join(" "))
    throw new Error("unexpected repair merge parents");
  const protectedPaths = [...pair, ...dispatch];
  const base = await entries(root, baseSha, protectedPaths);
  const merge = await entries(root, pr.mergeSha, protectedPaths);
  for (const [i, { path, mode, oid }] of base.entries()) {
    if (mode !== (executables.includes(path) ? "100755" : "100644"))
      throw new Error(path + ": invalid base mode");
    if (merge[i]!.mode !== mode)
      throw new Error(path + ": protected mode differs from base");
    if (merge[i]!.oid !== oid)
      throw new Error(path + ": protected blob differs from base");
  }
}

// git archive can rewrite blobs. Build only the inputs the native runner
// needs in a disposable object store, without checking out any PR files.
async function privateSnapshot(
  root: string,
  input: RepairInput,
  previous: string,
) {
  const source = input.target.root;
  const files = [
    ...(await entries(source, previous, pair)),
    ...(await entries(source, input.pr.mergeSha, dispatch)),
  ];
  const env = {
    ...snapshotGitEnvironment(),
    GIT_DIR: root,
    GIT_INDEX_FILE: join(root, "index"),
  };
  const local = (args: string[], input?: string) =>
    git(root, args, { env, input });
  await local(["init", "--bare", "--quiet"]);
  const objects = await sourceGit(source, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "objects",
  ]);
  writeFileSync(join(root, "objects/info/alternates"), objects);
  await local(
    ["update-index", "-z", "--index-info"],
    files
      .map(({ path, mode, oid }) => mode + " blob " + oid + "\t" + path + "\0")
      .join(""),
  );
  const tree = (await local(["write-tree"])).trim();
  return (
    await local([
      "-c",
      "user.name=Validate",
      "-c",
      "user.email=validate@example.invalid",
      "commit-tree",
      tree,
      "-m",
      "Private hook compatibility snapshot",
    ])
  ).trim();
}

// withStagedHooks also checks against the synthetic repository. Check the
// original checkout here before replacing its root with the private copy.
function outside(source: string, path: string, name: string) {
  if (!isAbsolute(path)) throw new Error(name + " must be an absolute path");
  const resolved = realpathSync(path);
  const rel = relative(realpathSync(source), resolved);
  if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep))
    throw new Error(name + " must be outside the candidate checkout");
  return resolved;
}

interface RepairJob extends RepairInput {
  compatibility: { hooktool: string; fixtures: string };
}

/** Verify one host's earlier-release compatibility. Rehearsal and the other host remain required. */
export async function runRepairMatrix(
  input: RepairJob,
  fixture?: { releaseUrl: string },
) {
  const { client, target, pr, compatibility } = input;
  if (fixture !== undefined) {
    if (
      !/^http:\/\/127\.0\.0\.1:\d{1,5}\/$/.test(client.baseUrl) ||
      client.baseUrl !== fixture.releaseUrl + "/"
    )
      throw new Error("expected matching loopback fixture");
  } else if (client.baseUrl !== "https://api.github.com/")
    throw new Error("expected canonical release transport");
  const runner = {
    hooktool: outside(target.root, compatibility.hooktool, "hooktool"),
    fixtures: outside(target.root, compatibility.fixtures, "fixtures"),
  };
  const temp = outside(target.root, target.runnerTemp, "runner temp");
  const previous = await selectHookRepair(input);
  const root = mkdtempSync(join(temp, "repair-"));
  try {
    const sha = await privateSnapshot(root, input, previous.sha);
    const stage = {
      root,
      sha,
      client,
      event: pr.event,
      ref: "refs/pull/" + pr.number + "/merge",
      runId: "",
      expectedTag: "",
      compatibility: runner,
    };
    const reports: string[] = [];
    if (fixture) {
      await withStagedHooks(
        stage,
        async (_, report) => {
          if (!report) throw new Error("missing native phase report");
          reports.push(report);
        },
        fixture,
      );
    } else {
      reports.push(...(await withStagedHooks(stage)).reports);
    }
    await checkRepairApproval(client, pr, target.tag);
    return { ...previous, reports };
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

// The writer and verifier also launch Git using their ambient environment.
// Run the trusted CLI in a fresh process so those calls inherit the same limits.
function rehearsalEnvironment(
  root: string,
  home: string,
  verifier: string,
): NodeJS.ProcessEnv {
  // Ignore relative, missing and candidate-local PATH entries, including
  // symlinks to the checkout. Only the runner supplies Git and Go.
  const paths: string[] = [];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    try {
      paths.push(outside(root, dir, "tool directory"));
    } catch {
      continue;
    }
  }
  if (!paths.length)
    throw new Error("repair rehearsal: no trusted tool directories");
  return {
    PATH: paths.join(delimiter),
    SystemRoot: process.env.SystemRoot,
    HOME: home,
    USERPROFILE: home,
    TMPDIR: home,
    TMP: home,
    TEMP: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TEMPLATE_DIR: "",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_NO_LAZY_FETCH: "1",
    GIT_ALLOW_PROTOCOL: "",
    GIT_TERMINAL_PROMPT: "0",
    GOENV: "off",
    GOWORK: "off",
    GOTOOLCHAIN: "local",
    GOPROXY: "off",
    GOSUMDB: "off",
    GOVCS: "*:off",
    AGX_HOOK_VERIFIER: verifier,
  };
}

async function rehearse(input: RepairJob, home: string) {
  const { root, tag } = input.target;
  const { mergeSha } = input.pr;
  const repo = join(home, "repo");
  mkdirSync(repo);
  const env = rehearsalEnvironment(
    root,
    home,
    outside(root, input.compatibility.hooktool, "hooktool"),
  );
  const local = (...args: string[]) => git(repo, args, { env });
  const release = async (
    command: "set-version" | "check-commit" | "bundle",
    flags: Record<string, string>,
  ) => {
    const cli = join(import.meta.dirname, "../release/cli.ts");
    const args = Object.entries(flags).flatMap(([key, value]) => [
      "--" + key,
      value,
    ]);
    const result = await runCommand(process.execPath, [cli, command, ...args], {
      cwd: repo,
      env:
        command === "bundle" ? { ...env, GOCACHE: flags.out + "-cache" } : env,
      name: "node",
    });
    if (!succeeded(result))
      throw new Error(
        `repair rehearsal: ${describeExit(result)}: ${result.stderr.toString().trim()}`,
      );
  };

  // Borrow immutable objects only. No checkout, hooks, remotes or refs from
  // the source repository participate in the synthetic commit.
  await local("init", "--quiet", "-b", "main");
  const objects = await git(
    root,
    ["rev-parse", "--path-format=absolute", "--git-path", "objects"],
    { env },
  );
  writeFileSync(join(repo, ".git/objects/info/alternates"), objects);
  await local("update-ref", "HEAD", mergeSha);
  await local("read-tree", mergeSha);
  for (const path of [...pair, BUILD_RECORD]) {
    const bytes = await gitBuffer(
      repo,
      ["cat-file", "blob", mergeSha + ":" + path],
      { env },
    );
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), bytes, { flag: "wx" });
  }
  const version = parseVersion(tag.slice(1));
  const next = formatVersion({ ...version, patch: version.patch + 1n });
  await release("set-version", { repo, version: next });
  const synthetic = "v" + next;
  await local("add", "--", ...pair);
  await local(
    "-c",
    "user.name=Validate",
    "-c",
    "user.email=validate@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "chore(release): " + synthetic + " [skip ci]",
  );
  const sha = (await local("rev-parse", "HEAD")).trim();
  await local("tag", synthetic, sha);
  await release("check-commit", {
    checkout: repo,
    sha,
    parent: mergeSha,
    tag: synthetic,
    author: "Validate",
  });

  const candidate = join(home, "release-assets");
  const rebuilt = join(home, "rebuilt");
  for (const out of [candidate, rebuilt]) {
    mkdirSync(out);
    await release("bundle", {
      repo,
      sha,
      "main-ref": "refs/heads/main",
      tag: synthetic,
      out,
    });
  }
  verifyRepairBundles(synthetic, candidate, rebuilt);
}

/** Compare each derived file before the checksum asset so diagnostics name the changed payload. */
export function verifyRepairBundles(
  tag: string,
  candidate: string,
  rebuilt: string,
) {
  for (const dir of [candidate, rebuilt]) {
    verifyLocalAssets(dir, tag);
    verifyChecksums(dir, tag);
  }
  for (const name of [...derivableAssetNames(tag), CHECKSUMS_NAME]) {
    if (
      !readFileSync(join(candidate, name)).equals(
        readFileSync(join(rebuilt, name)),
      )
    )
      throw new Error(
        "repair rehearsal: independent bundle differs at " + name,
      );
  }
}

/** Run the earlier-release matrix and rehearse the reviewed merge on this host. */
export async function verifyHookRepair(
  input: RepairJob,
  fixture?: { releaseUrl: string },
) {
  const matrix = await runRepairMatrix(input, fixture);
  const { root, runnerTemp } = input.target;
  const home = mkdtempSync(
    join(outside(root, runnerTemp, "runner temp"), "rehearsal-"),
  );
  try {
    await rehearse(input, home);
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
  const {
    client,
    pr,
    target: { tag },
  } = input;
  if ((await client.publishedTags(repository)).includes(tag))
    throw new Error(tag + " was published during repair rehearsal");
  await checkRepairApproval(client, pr, tag);
  return { ...matrix, result: `repair verified, ${tag} still unavailable` };
}

function parseOutputLines(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.split(/\r?\n/);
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

function readPullEnv(
  env: NodeJS.ProcessEnv,
  titleOverride?: string,
): RepairPull {
  const rawNumber = env.PR_NUMBER ?? "";
  if (!/^[1-9]\d*$/.test(rawNumber))
    throw new Error("PR_NUMBER must be a positive integer");
  return {
    event: env.GITHUB_EVENT_NAME ?? "",
    repository: env.GITHUB_REPOSITORY ?? "",
    number: Number(rawNumber),
    title: titleOverride ?? env.PR_TITLE ?? "",
    baseSha: env.BASE_SHA ?? "",
    headSha: env.HEAD_SHA ?? "",
    mergeSha: env.MERGE_SHA ?? "",
  };
}

function readTargetEnv(
  env: NodeJS.ProcessEnv,
): Omit<RecoveryTarget, "checkingRun"> {
  return {
    root: resolve(env.CANDIDATE_REPO || "candidate"),
    baseSha: env.BASE_SHA ?? "",
    targetSha: env.TARGET_SHA ?? "",
    tag: env.TAG ?? "",
    author: env.RELEASE_AUTHOR || "agx-release[bot]",
    runnerTemp: env.RUNNER_TEMP ?? "",
  };
}

function requireCanonicalClient(env: NodeJS.ProcessEnv): GithubClient {
  if (env.GITHUB_REPOSITORY !== repository)
    throw new Error("expected the canonical repository");
  const client = GithubClient.fromEnv(env);
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  return client;
}

async function resolveFailedTarget(
  root: string,
  baseSha: string,
  tag: string,
  publishedTags: readonly string[],
  runnerTemp: string,
): Promise<string> {
  if (!isAbsolute(runnerTemp))
    throw new Error("RUNNER_TEMP must be an absolute path");
  const temp = mkdtempSync(join(runnerTemp, "repair-resume-"));
  let message = "";
  const io = {
    stdout: { write() {} },
    stderr: {
      write(text: string) {
        message += text;
      },
    },
  };
  try {
    const published = join(temp, "published.json");
    const decision = join(temp, "decision");
    writeFileSync(published, JSON.stringify({ complete: true, publishedTags }));
    writeFileSync(decision, "");
    if (
      await resumeCheck(
        ["--checkout", root, "--sha", baseSha, "--published", published],
        io,
        { GITHUB_OUTPUT: decision },
      )
    )
      throw new Error(message.trim() || "failed to resolve unpublished target");
    const outputs = parseOutputLines(readFileSync(decision, "utf8"));
    if (outputs.resume_tag !== tag || !FULL_SHA.test(outputs.resume_sha ?? ""))
      throw new Error("release target differs from resume selection");
    return outputs.resume_sha!;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

async function runProbe(env: NodeJS.ProcessEnv) {
  const client = requireCanonicalClient(env);
  const prNumber = env.PR_NUMBER ?? "";
  if (
    env.GITHUB_EVENT_NAME !== "pull_request" ||
    !/^[1-9]\d*$/.test(prNumber) ||
    !FULL_SHA.test(env.BASE_SHA ?? "") ||
    !FULL_SHA.test(env.HEAD_SHA ?? "") ||
    !FULL_SHA.test(env.MERGE_SHA ?? "")
  )
    throw new Error("expected canonical pull request inputs");
  const live = await client.readEvidence(repository + "/pulls/" + prNumber);
  if (typeof live.title !== "string") throw new Error("invalid live PR title");
  if (!live.title.startsWith("fix(release): recover ")) {
    writeOutputs({ mode: "ordinary", tooling: "base" }, env);
    return;
  }
  if (live.title.includes("_GitHubActionsFileCommandDelimeter_"))
    throw new Error("invalid repair PR title");
  const root = resolve(env.CANDIDATE_REPO || "candidate");
  const baseSha = env.BASE_SHA!;
  const tag = "v" + (await readSnapshotAt(root, baseSha)).raw;
  const pr = readPullEnv(env, live.title);
  await checkRepairApproval(client, pr, tag);
  const publishedTags = await client.publishedTags(repository);
  if (publishedTags.includes(tag))
    throw new Error(tag + " is already published");
  const runnerTemp = env.RUNNER_TEMP ?? "";
  const targetSha = await resolveFailedTarget(
    root,
    baseSha,
    tag,
    publishedTags,
    runnerTemp,
  );
  const discovered = await discoverRecovery(client, {
    root,
    baseSha,
    targetSha,
    tag,
    author: env.RELEASE_AUTHOR || "agx-release[bot]",
    runnerTemp,
  });
  writeOutputs(
    {
      mode: "repair",
      tooling: "base",
      repair_tag: tag,
      target_sha: targetSha,
      repository: discovered.repository,
      run_id: discovered.runId,
      attempt: discovered.attempt,
      artifact_id: discovered.artifactId,
      digest: discovered.digest,
      path: discovered.path,
      pr_number: String(pr.number),
      pr_title: pr.title,
      base_sha: pr.baseSha,
      head_sha: pr.headSha,
      merge_sha: pr.mergeSha,
    },
    env,
  );
}

async function runHostRepair(
  kind: "verify" | "matrix",
  env: NodeJS.ProcessEnv,
) {
  const client = requireCanonicalClient(env);
  const pr = readPullEnv(env);
  const target = readTargetEnv(env);
  const ref = env.GITHUB_REF ?? "";
  const sha = env.GITHUB_SHA ?? "";
  const runId = env.GITHUB_RUN_ID ?? "";
  const attempt = env.GITHUB_RUN_ATTEMPT ?? "";
  if (
    ref !== "refs/pull/" + pr.number + "/merge" ||
    sha !== pr.mergeSha ||
    !/^[1-9]\d*$/.test(runId) ||
    !/^[1-9]\d*$/.test(attempt)
  )
    throw new Error("repair host run identity mismatch");
  const windows = process.platform === "win32";
  if ((kind === "verify") === windows)
    throw new Error(`repair ${kind} ran on wrong host platform`);
  const job: RepairJob = {
    client,
    pr,
    target,
    path: env.RECOVERY_PATH ?? "",
    outcome: env.DOWNLOAD_OUTCOME ?? "",
    compatibility: {
      hooktool: env.HOOKTOOL ?? "",
      fixtures: env.FIXTURES ?? "",
    },
  };
  if (kind === "verify") {
    const out = await verifyHookRepair(job);
    writeOutputs(
      {
        mode: "repair",
        platform: "linux",
        event: "pull_request",
        ref,
        run: runId,
        attempt,
        dispatch_sha: pr.mergeSha,
        tag: out.tag,
        fields: "8",
        digests: String(HOOK_BINARIES.length),
        rehearsed: "true",
        repair_tag: target.tag,
        baseline_tag: out.tag,
        baseline_sha: out.sha,
        result: out.result,
      },
      env,
    );
    return;
  }
  const out = await runRepairMatrix(job);
  writeOutputs(
    {
      mode: "repair",
      platform: "windows",
      event: "pull_request",
      ref,
      run: runId,
      attempt,
      dispatch_sha: pr.mergeSha,
      tag: out.tag,
      fields: "4",
      digests: String(HOOK_BINARIES.length),
      rehearsed: "false",
      repair_tag: target.tag,
      baseline_tag: out.tag,
      baseline_sha: out.sha,
      result: "repair matrix verified",
    },
    env,
  );
}

async function main() {
  const env = process.env;
  switch (process.argv[2]) {
    case "probe":
      return runProbe(env);
    case "select": {
      const client = requireCanonicalClient(env);
      const previous = await selectHookRepair({
        client,
        pr: readPullEnv(env),
        target: readTargetEnv(env),
        path: env.RECOVERY_PATH ?? "",
        outcome: env.DOWNLOAD_OUTCOME ?? "",
      });
      return writeOutputs(
        { baseline_tag: previous.tag, baseline_sha: previous.sha },
        env,
      );
    }
    case "discover": {
      const client = requireCanonicalClient(env);
      const discovered = await discoverRecovery(client, readTargetEnv(env));
      return writeOutputs(
        {
          repository: discovered.repository,
          run_id: discovered.runId,
          attempt: discovered.attempt,
          artifact_id: discovered.artifactId,
          digest: discovered.digest,
          path: discovered.path,
        },
        env,
      );
    }
    case "verify":
      return runHostRepair("verify", env);
    case "matrix":
      return runHostRepair("matrix", env);
    case "check-approval": {
      const client = requireCanonicalClient(env);
      const pr = readPullEnv(env);
      const tag = env.TAG ?? "";
      const ref = env.GITHUB_REF ?? "";
      const sha = env.GITHUB_SHA ?? "";
      const runId = env.GITHUB_RUN_ID ?? "";
      const attempt = env.GITHUB_RUN_ATTEMPT ?? "";
      if (
        ref !== "refs/pull/" + pr.number + "/merge" ||
        sha !== pr.mergeSha ||
        !/^[1-9]\d*$/.test(runId) ||
        !/^[1-9]\d*$/.test(attempt)
      )
        throw new Error("live approval identity mismatch");
      await checkRepairApproval(client, pr, tag);
      if ((await client.publishedTags(repository)).includes(tag))
        throw new Error(tag + " is already published");
      return writeOutputs(
        {
          verified: "true",
          unpublished: "true",
          tag,
          pr_number: String(pr.number),
          base_sha: pr.baseSha,
          head_sha: pr.headSha,
          merge_sha: pr.mergeSha,
          run: runId,
          attempt,
        },
        env,
      );
    }
    default:
      throw new Error(
        "expected probe, select, discover, verify, matrix or check-approval",
      );
  }
}

if (import.meta.main)
  main().catch((error: Error) => {
    process.stderr.write("ci-hook-repair: " + error.message + "\n");
    process.exitCode = 1;
  });
