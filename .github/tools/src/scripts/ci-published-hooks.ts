// Validate's published compatibility check. The immutable Git tree supplies the
// trusted digests. GitHub supplies comparison evidence only, never a replacement.
import { cpSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  CHECKSUMS_NAME,
  checksumAssetNames,
  expectedAssetNames,
  HOOK_BINARIES,
  parseChecksumLine,
} from "../release/assets.ts";
import {
  addPublishedTag,
  API_TIMEOUT_MS,
  describeExit,
  DOWNLOAD_TIMEOUT_MS,
  git,
  GithubClient,
  runCommand,
  succeeded,
  writeOutputs,
} from "../release/github.ts";
import { releaseFilesAt, SHIPPED_RECORD } from "../release/runtime-record.ts";
import { FULL_SHA, readSnapshotAt } from "../release/version.ts";
import {
  stageHooks,
  type HookFixture,
  type HookStage,
} from "./ci-hook-stage.ts";

const repository = "muehz/agentics";
const workflow = ".github/workflows/validate.yml";
const dispatchEvent = "workflow_dispatch";

type PublishedHooksClient = Pick<
  GithubClient,
  "baseUrl" | "downloadTimeoutMs" | "readEvidence"
>;

/** The immutable candidate and original Validate event. Only recovery supplies an expected tag. */
export interface PublishedHooksInput {
  root: string;
  sha: string;
  client: PublishedHooksClient;
  event: string;
  ref: string;
  runId: string;
  expectedTag: string;
}

/** Data available to the cold install after every digest and dispatch check succeeds. */
export interface PublishedHooks {
  root: string;
  sha: string;
  version: string;
  tag: string;
  shipped: Buffer;
  assets: ReadonlyMap<string, { id: number; digest: string }>;
  publishedAt: string;
  recovery?: { releaseSha: string; runId: string; createdAt: string };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

// GitHub emits UTC timestamps to the second. Round-trip them because Date.parse
// silently normalizes impossible dates such as February 30.
function timestamp(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value.slice(0, -1) + ".000Z"
  )
    throw new Error(`missing or invalid ${field} timestamp`);
  return value;
}

async function evidence(
  client: PublishedHooksClient,
  route: string,
  category: string,
) {
  try {
    return await client.readEvidence(`${repository}/${route}`);
  } catch {
    throw new Error(`${category} evidence unavailable`);
  }
}

async function publishedRelease(client: PublishedHooksClient, tag: string) {
  const release = await evidence(client, `releases/tags/${tag}`, "release");
  if (release.tag_name !== tag) throw new Error("wrong release tag");
  if (release.draft !== false)
    throw new Error("draft or missing release draft state");
  if (!isId(release.id) || typeof release.prerelease !== "boolean")
    throw new Error("malformed release identity");
  const publishedAt = timestamp(release.published_at, "published_at");
  const expected = new Set(expectedAssetNames(tag));
  const ids = new Set<number>();
  const assets = new Map<string, number>();
  if (!Array.isArray(release.assets))
    throw new Error("missing release asset roster");
  for (const asset of release.assets) {
    if (
      !isObject(asset) ||
      typeof asset.name !== "string" ||
      !expected.delete(asset.name) ||
      !isId(asset.id) ||
      ids.has(asset.id) ||
      (asset.state !== undefined && asset.state !== "uploaded")
    )
      throw new Error(
        "malformed, duplicate or unexpected release asset in roster",
      );
    ids.add(asset.id);
    assets.set(asset.name, asset.id);
  }
  if (expected.size)
    throw new Error(
      `missing release asset in roster: ${[...expected].join(", ")}`,
    );
  return { publishedAt, assets };
}

// The public asset API returns either the bytes or a signed URL. Keep both
// requests anonymous and check the final status and headers before reading
// bytes. GithubClient.downloadReleaseAsset also accepts partial 2xx responses.
async function download(client: PublishedHooksClient, id: number) {
  const url = new URL(
    `repos/${repository}/releases/assets/${id}`,
    client.baseUrl,
  );
  const options = {
    headers: { Accept: "application/octet-stream" },
    redirect: "manual" as const,
    signal: AbortSignal.timeout(client.downloadTimeoutMs),
  };
  let response = await fetch(url, options);
  if (response.status === 302) {
    const location = response.headers.get("location");
    if (!location) throw new Error("missing release asset location");
    const target = new URL(location, url);
    if (
      target.username ||
      target.password ||
      ![
        "https://release-assets.githubusercontent.com",
        "https://objects.githubusercontent.com",
        "https://github-releases.githubusercontent.com",
      ].includes(target.origin)
    )
      throw new Error("unexpected release asset location");
    response = await fetch(target, options);
  }
  if (response.status !== 200 || response.headers.has("content-range"))
    throw new Error("incomplete release asset");
  return Buffer.from(await response.arrayBuffer());
}

async function checksums(
  client: PublishedHooksClient,
  tag: string,
  ids: Map<string, number>,
) {
  let bytes: Buffer;
  try {
    bytes = await download(client, ids.get(CHECKSUMS_NAME)!);
  } catch {
    // A transport error can contain the signed download URL.
    throw new Error(`${CHECKSUMS_NAME} asset unavailable`);
  }
  const lines = bytes.toString("latin1").split("\n");
  const names = checksumAssetNames(tag);
  if (lines.pop() !== "" || lines.length !== names.length)
    throw new Error(`malformed ${CHECKSUMS_NAME} asset roster`);
  const assets = new Map<string, { id: number; digest: string }>();
  for (const [i, name] of names.entries()) {
    const entry = parseChecksumLine(lines[i]!);
    if (entry?.name !== name)
      throw new Error(
        `malformed ${CHECKSUMS_NAME} roster at line ${i + 1}, expected ${name}`,
      );
    assets.set(name, { id: ids.get(name)!, digest: entry.digest });
  }
  return assets;
}

async function shippedAt(root: string, sha: string) {
  const [record] = await releaseFilesAt(root, sha, [SHIPPED_RECORD]);
  return record!.data;
}

async function originalDispatch(
  input: PublishedHooksInput,
  publishedAt: string,
) {
  const { client, runId, event, ref, sha } = input;
  if (event !== dispatchEvent || ref !== "refs/heads/main")
    throw new Error("recovery requires workflow_dispatch at refs/heads/main");
  if (!/^[1-9]\d*$/.test(runId) || !isId(Number(runId)))
    throw new Error("invalid Validate run ID");
  const run = await evidence(client, `actions/runs/${runId}`, "Validate run");
  if (run.id !== Number(runId)) throw new Error("wrong Validate run ID");
  const repo = run.repository;
  const head = run.head_repository;
  if (
    !isObject(repo) ||
    !isObject(head) ||
    repo.full_name !== repository ||
    head.full_name !== repository ||
    !isId(repo.id) ||
    repo.id !== head.id
  )
    throw new Error("wrong Validate run repository");
  const canonical = await evidence(
    client,
    "actions/workflows/validate.yml",
    "Validate workflow",
  );
  if (
    canonical.path !== workflow ||
    run.path !== workflow ||
    !isId(canonical.id) ||
    run.workflow_id !== canonical.id
  )
    throw new Error("wrong Validate workflow identity");
  if (run.event !== dispatchEvent) throw new Error("wrong Validate event");
  if (run.head_branch !== "main")
    throw new Error("Validate head_branch must be main");
  if (run.head_sha !== sha) throw new Error("wrong Validate dispatch SHA");
  // A rerun changes run_started_at but preserves the original created_at.
  const createdAt = timestamp(run.created_at, "created_at");
  if (createdAt <= publishedAt)
    throw new Error(
      "Validate created_at must be strictly after release published_at",
    );
  return createdAt;
}

async function taggedCommit(client: PublishedHooksClient, tag: string) {
  const ref = await evidence(client, `git/ref/tags/${tag}`, "release tag");
  if (ref.ref !== `refs/tags/${tag}`) throw new Error("wrong release tag ref");
  let object = ref.object;
  if (
    isObject(object) &&
    object.type === "tag" &&
    typeof object.sha === "string" &&
    FULL_SHA.test(object.sha)
  ) {
    const annotated = await evidence(
      client,
      `git/tags/${object.sha}`,
      "annotated tag",
    );
    if (annotated.sha !== object.sha || annotated.tag !== tag)
      throw new Error("wrong annotated release tag identity");
    object = annotated.object;
  }
  if (
    !isObject(object) ||
    object.type !== "commit" ||
    typeof object.sha !== "string" ||
    !FULL_SHA.test(object.sha)
  )
    throw new Error("invalid release tag commit");
  return object.sha;
}

async function recoveryEvidence(
  input: PublishedHooksInput,
  tag: string,
  shipped: Buffer,
  publishedAt: string,
) {
  const { root, sha, client, runId } = input;
  const createdAt = await originalDispatch(input, publishedAt);
  const releaseSha = await taggedCommit(client, tag);
  if (releaseSha !== sha) {
    const history = await git(root, ["rev-list", "--first-parent", sha, "--"]);
    if (!history.split("\n").includes(releaseSha))
      throw new Error(
        "release tag is outside the dispatch first-parent history",
      );
    const version = (await readSnapshotAt(root, releaseSha)).raw;
    if ("v" + version !== tag)
      throw new Error(`tagged version ${version} differs from dispatch`);
    if (!(await shippedAt(root, releaseSha)).equals(shipped))
      throw new Error(`${SHIPPED_RECORD} blob differs from tagged release`);
  }
  return { releaseSha, runId, createdAt };
}

async function verify(input: PublishedHooksInput): Promise<PublishedHooks> {
  const { root, sha, client, expectedTag } = input;
  let tag: string | undefined;
  try {
    const version = (await readSnapshotAt(root, sha)).raw;
    tag = "v" + version;
    if ((await git(root, ["cat-file", "-t", sha])).trim() !== "commit")
      throw new Error("snapshot SHA must identify a commit");
    if (expectedTag) {
      addPublishedTag(new Set(), expectedTag);
      if (tag !== expectedTag)
        throw new Error(
          `dispatch version differs from expected tag ${expectedTag}`,
        );
    }
    const shipped = await shippedAt(root, sha);
    const { publishedAt, assets: ids } = await publishedRelease(client, tag);
    const recovery = expectedTag
      ? await recoveryEvidence(input, tag, shipped, publishedAt)
      : undefined;
    const assets = await checksums(client, tag, ids);
    // releaseFilesAt already checked the bin/ names, order, mode and exact bytes.
    const lines = shipped.toString("latin1").split("\n");
    for (const [i, name] of HOOK_BINARIES.entries()) {
      if (lines[i]!.slice(0, 64) !== assets.get(name)!.digest)
        throw new Error(`published digest mismatch for ${name}`);
    }
    return { root, sha, version, tag, shipped, assets, publishedAt, recovery };
  } catch (error) {
    if (!tag) {
      if (!expectedTag) throw error;
      addPublishedTag(new Set(), expectedTag);
      tag = expectedTag;
    }
    throw new Error(
      `${tag}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Admit runtime selection only after checking the immutable pair against the exact publication. */
export async function withPublishedHooks<T>(
  input: PublishedHooksInput,
  execute: (verified: PublishedHooks) => Promise<T>,
): Promise<T> {
  return execute(await verify(input));
}

interface Compatibility {
  hooktool: string;
  fixtures: string;
}

// The calling job supplies a separately built verifier and its trusted checkout.
// Resolve links before comparing paths so neither can point into the candidate.
function trustedRunner(root: string, runner: Compatibility): Compatibility {
  const candidate = realpathSync(root);
  function trusted(path: string, name: string) {
    if (!isAbsolute(path)) throw new Error(`${name} must be an absolute path`);
    const resolved = realpathSync(path);
    const rel = relative(candidate, resolved);
    if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep))
      throw new Error(`${name} must be outside the candidate checkout`);
    return resolved;
  }
  return {
    hooktool: trusted(runner.hooktool, "hooktool"),
    fixtures: trusted(runner.fixtures, "fixtures"),
  };
}

async function exercise(
  { hooktool, fixtures }: Compatibility,
  { root, env, phase }: HookStage,
) {
  const windows = process.platform === "win32";
  const matrix = windows ? "windows" : "linux";
  const result = await runCommand(
    hooktool,
    [
      "compatibility",
      "--repo",
      root,
      "--os",
      matrix,
      "--fixtures",
      fixtures,
      "--phase",
      phase,
    ],
    { cwd: root, env, name: "hooktool compatibility" },
  );
  if (!succeeded(result))
    throw new Error(
      `${phase}: ${describeExit(result)}: ${result.stderr.toString().trim()}`,
    );
  // Inventory-only mode also exits zero. Require the entire native matrix,
  // with exactly one report for this phase and no other output.
  const report = `exercised ${windows ? 4 : 8} ${matrix} compatibility fields (${phase})`;
  if (result.stderr.length || !result.stdout.equals(Buffer.from(report + "\n")))
    throw new Error(`${phase}: expected hooktool report "${report}"`);
  return report;
}

type StageObserver = (stage: HookStage, report?: string) => Promise<void>;

/** Validate a Git installation with trusted tooling and return both native phase reports. */
export function withStagedHooks(
  input: PublishedHooksInput & { compatibility: Compatibility },
): Promise<PublishedHooks & { reports: readonly string[] }>;
/** Loopback harness for staging alone or for observing each successful compatibility phase. */
export function withStagedHooks(
  input: PublishedHooksInput & { compatibility?: Compatibility },
  observe: StageObserver,
  fixture?: HookFixture,
): Promise<PublishedHooks>;
export async function withStagedHooks(
  input: PublishedHooksInput & { compatibility?: Compatibility },
  observe?: StageObserver,
  fixture?: HookFixture,
): Promise<PublishedHooks> {
  const { compatibility, client } = input;
  if (observe === undefined) {
    if (!compatibility)
      throw new Error("trusted hooktool and fixtures required");
    if (fixture !== undefined || client.baseUrl !== "https://api.github.com/")
      throw new Error("Validate requires the canonical release transport");
  } else if (
    typeof observe !== "function" ||
    !/^http:\/\/127\.0\.0\.1:\d{1,5}\/$/.test(client.baseUrl)
  ) {
    throw new Error("staging callbacks require a loopback fixture");
  } else if (compatibility && (!fixture || fixture.windowsX64)) {
    throw new Error("compatibility fixtures require native loopback dispatch");
  }
  return withPublishedHooks(input, async (verified) => {
    const runner = compatibility && trustedRunner(verified.root, compatibility);
    const phases = ["cold", "offline"];
    const reports: string[] = [];
    await stageHooks(
      verified,
      (id) => download(client, id),
      async (stage) => {
        if (!runner) return observe?.(stage);
        if (stage.phase !== phases[reports.length])
          throw new Error(`unexpected compatibility phase ${stage.phase}`);
        const report = await exercise(runner, stage);
        reports.push(report);
        await observe?.(stage, report);
      },
      fixture,
    );
    if (runner && reports.length !== phases.length)
      throw new Error(
        `${verified.tag}: missing ${phases[reports.length]} compatibility report`,
      );
    return observe === undefined ? { ...verified, reports } : verified;
  });
}

function cleanGoEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { ...env };
  delete clean.GH_TOKEN;
  delete clean.GITHUB_TOKEN;
  clean.GOTOOLCHAIN = "local";
  clean.CGO_ENABLED = "0";
  clean.GOPROXY = "off";
  clean.GOSUMDB = "off";
  clean.GOVCS = "*:off";
  return clean;
}

// Credential-free reader used only during first rollout before main carries
// this script. Only public release-tag metadata is readable without a token.
function anonymousReleaseClient(): PublishedHooksClient {
  const baseUrl = "https://api.github.com/";
  const allowed =
    /^muehz\/agentics\/releases\/tags\/v(?:0|[1-9]\d{0,19})(?:\.(?:0|[1-9]\d{0,19})){2}$/u;
  return {
    baseUrl,
    downloadTimeoutMs: DOWNLOAD_TIMEOUT_MS,
    async readEvidence(route: string) {
      if (!allowed.test(route))
        throw new Error("anonymous transport allows only public release tags");
      const response = await fetch(new URL(`repos/${route}`, baseUrl), {
        method: "GET",
        headers: {
          Accept: "application/vnd.github.v3+json",
          "User-Agent": "agentics-release",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        redirect: "manual",
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      });
      if (
        response.status !== 200 ||
        response.headers.has("content-range") ||
        response.headers.get("link") !== null
      )
        throw new Error(
          `release evidence unavailable (HTTP ${response.status})`,
        );
      const body: unknown = await response.json();
      if (!isObject(body)) throw new Error("malformed release evidence");
      return body;
    },
  };
}

async function buildTool(source: string, env: NodeJS.ProcessEnv) {
  if (source !== "base" && source !== "first-rollout")
    throw new Error("expected build-tool source: base or first-rollout");
  if (
    source === "first-rollout" &&
    (env.EVENT_NAME !== "pull_request" || env.COMPAT_MODE !== "ordinary")
  )
    throw new Error("first-rollout tooling is permitted only on ordinary PRs");
  const runnerTemp = env.RUNNER_TEMP ?? "";
  if (!isAbsolute(runnerTemp))
    throw new Error("RUNNER_TEMP must be an absolute path");
  const toolDir = mkdtempSync(join(runnerTemp, "hooktool-"));
  const hooktool = join(
    toolDir,
    process.platform === "win32" ? "hooktool.exe" : "hooktool",
  );
  const goDir = resolve(
    source === "base" ? "base/hooks/go" : "candidate/hooks/go",
  );
  const built = await runCommand(
    "go",
    ["build", "-C", goDir, "-trimpath", "-o", hooktool, "./cmd/hooktool"],
    { env: cleanGoEnv(env), name: "go" },
  );
  if (!succeeded(built))
    throw new Error(
      `build hooktool: ${describeExit(built)}: ${built.stderr.toString().trim()}`,
    );
  let fixtures: string;
  if (source === "base") {
    fixtures = resolve("base");
  } else {
    fixtures = mkdtempSync(join(runnerTemp, "fixtures-"));
    const target = join(fixtures, "hooks", "go", "surfaces");
    mkdirSync(join(fixtures, "hooks", "go"), { recursive: true });
    cpSync(resolve("candidate/hooks/go/surfaces"), target, { recursive: true });
  }
  writeOutputs({ source, hooktool, fixtures }, env);
}

async function runCheck(env: NodeJS.ProcessEnv) {
  if (env.GITHUB_REPOSITORY !== repository)
    throw new Error("expected the canonical repository");
  const source = env.TOOLING_SOURCE ?? "";
  if (source !== "base" && source !== "first-rollout")
    throw new Error("expected TOOLING_SOURCE base or first-rollout");
  const event = env.GITHUB_EVENT_NAME ?? "";
  const ref = env.GITHUB_REF ?? "";
  const sha = env.GITHUB_SHA ?? "";
  const runId = env.GITHUB_RUN_ID ?? "";
  const attempt = env.GITHUB_RUN_ATTEMPT ?? "";
  const expectedTag = env.EXPECTED_RELEASE_TAG ?? "";
  let client: PublishedHooksClient;
  if (source === "first-rollout") {
    if (event !== "pull_request" || expectedTag !== "")
      throw new Error("first-rollout supports only ordinary pull requests");
    if (env.GH_TOKEN || env.GITHUB_TOKEN)
      throw new Error("first-rollout step must not receive GitHub credentials");
    client = anonymousReleaseClient();
  } else {
    client = GithubClient.fromEnv(env);
    delete env.GH_TOKEN;
    delete env.GITHUB_TOKEN;
  }
  const verified = await withStagedHooks({
    root: resolve(env.CANDIDATE_REPO || "candidate"),
    sha,
    client,
    event,
    ref,
    runId,
    expectedTag,
    compatibility: {
      hooktool: env.HOOKTOOL ?? "",
      fixtures: env.FIXTURES ?? "",
    },
  });
  const windows = process.platform === "win32";
  const recovery = expectedTag !== "";
  writeOutputs(
    {
      mode: recovery ? "recovery" : "ordinary",
      platform: windows ? "windows" : "linux",
      event,
      ref,
      run: runId,
      attempt,
      dispatch_sha: verified.sha,
      expected_tag: recovery ? expectedTag : "",
      tag: verified.tag,
      release_sha: verified.recovery?.releaseSha ?? "",
      created_at: verified.recovery?.createdAt ?? "",
      published_at: verified.publishedAt,
      fields: windows ? "4" : "8",
      digests: String(HOOK_BINARIES.length),
      rehearsed: "false",
      result: recovery ? "recovery verified" : "published",
    },
    env,
  );
}

async function main() {
  switch (process.argv[2]) {
    case "build-tool":
      return buildTool(process.argv[3] ?? "", process.env);
    case "check":
      return runCheck(process.env);
    default:
      throw new Error("expected build-tool or check");
  }
}

if (import.meta.main)
  main().catch((error: Error) => {
    process.stderr.write("ci-published-hooks: " + error.message + "\n");
    process.exitCode = 1;
  });
