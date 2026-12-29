// Read-only recovery gate shared by release and PR validation. Run both halves
// in the trusted checkout, with no candidate step between them. Only the
// pinned downloader may populate the fresh directory returned by discovery.
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { run as checkCommit } from "./commands/check-commit.ts";
import { run as resumeCheck } from "./commands/resume-check.ts";
import {
  failureArtifactName,
  failureProducers,
  parseFailureRecord,
} from "./failure-record.ts";
import { readEvidenceText } from "./files.ts";
import { addPublishedTag, git, GithubClient, writeOutputs } from "./github.ts";
import {
  BUILD_RECORD,
  SHIPPED_RECORD,
  releaseFilesAt,
} from "./runtime-record.ts";
import { FULL_SHA, readSnapshotAt } from "./version.ts";

const repository = "muehz/agentics";
const workflow = ".github/workflows/release.lock.yml";
const workflowRoute = repository + "/actions/workflows/release.lock.yml";
type Row = Record<string, unknown>;

/** Inputs from the trusted main history and release App configuration, never the repair PR. */
export interface RecoveryTarget {
  root: string;
  baseSha: string;
  targetSha: string;
  tag: string;
  author: string;
  runnerTemp: string;
  /** Set only by the canonical release workflow checking its own dispatch. */
  checkingRun?: { runId: string; attempt: string };
}

function row(value: unknown): Row {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("invalid GitHub evidence object");
  return value as Row;
}

function id(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)
    throw new Error("invalid GitHub evidence id");
  return value;
}

// The live ref must name this exact release. Merely seeing a ref does not
// establish protection. Require an enforced tag ruleset covering all three
// operations in the release runbook, without inferring arbitrary glob semantics.
async function requireProtectedTag(
  client: GithubClient,
  { tag, targetSha }: RecoveryTarget,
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
    if (annotated.sha !== object.sha)
      throw new Error("invalid annotated tag identity");
    object = row(annotated.object);
  }
  if (
    ref.ref !== "refs/tags/" + tag ||
    object.type !== "commit" ||
    object.sha !== targetSha
  )
    throw new Error("protected tag does not name the release target");
  const sets = await client.listEvidence(
    repository + "/rulesets?targets=tag",
    "rulesets",
  );
  for (const set of sets) {
    if (set.enforcement !== "active" || set.target !== "tag") continue;
    const detail = await client.readEvidence(
      repository + "/rulesets/" + id(set.id),
    );
    if (
      detail.id !== set.id ||
      detail.enforcement !== "active" ||
      detail.target !== "tag"
    )
      continue;
    const { include, exclude } = row(row(detail.conditions).ref_name);
    if (
      !Array.isArray(include) ||
      !include.some((pattern) =>
        ["~ALL", "refs/tags/*", "refs/tags/v*", ref.ref].includes(pattern),
      ) ||
      !Array.isArray(exclude) ||
      exclude.length !== 0 ||
      !Array.isArray(detail.rules)
    )
      continue;
    const rules = detail.rules.map((r) => row(r).type);
    if (
      ["creation", "update", "deletion"].every((type) => rules.includes(type))
    )
      return;
  }
  throw new Error("cannot prove release tag protection");
}

// resume-check proves the unique introduction and verifies the dispatch pair.
// Requiring the tag locally binds that selection to the same SHA check-commit
// verifies, including on the original dispatch which built its own child.
async function validateRelease(client: GithubClient, target: RecoveryTarget) {
  const { root, baseSha, targetSha, tag, author, runnerTemp } = target;
  const publishedTags = await client.publishedTags(repository);
  if (publishedTags.includes(tag))
    throw new Error(tag + " is already published");
  await requireProtectedTag(client, target);
  if (
    (
      await git(root, [
        "rev-parse",
        "--verify",
        "refs/tags/" + tag + "^{commit}",
      ])
    ).trim() !== targetSha
  )
    throw new Error("local tag differs from protected tag");
  let message = "";
  const io = {
    stdout: { write() {} },
    stderr: {
      write(text: string) {
        message += text;
      },
    },
  };
  const temp = mkdtempSync(join(runnerTemp, "resume-"));
  try {
    const published = join(temp, "published.json");
    writeFileSync(published, JSON.stringify({ complete: true, publishedTags }));
    if (
      await resumeCheck(
        ["--checkout", root, "--sha", baseSha, "--published", published],
        io,
        { GITHUB_OUTPUT: join(temp, "decision") },
      )
    )
      throw new Error(message.trim());
    // A published or different base version cannot make an older tag eligible.
    if ("v" + (await readSnapshotAt(root, baseSha)).raw !== tag)
      throw new Error("release target differs from resume selection");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  if (
    await checkCommit(
      [
        "--checkout",
        root,
        "--sha",
        targetSha,
        "--tag",
        tag,
        "--author",
        author,
      ],
      io,
      {},
    )
  )
    throw new Error(message.trim());
}

function canonicalRun(run: Row, workflowId: number) {
  const repo = row(run.repository),
    head = row(run.head_repository);
  if (
    run.path !== workflow ||
    run.workflow_id !== workflowId ||
    run.event !== "workflow_dispatch" ||
    run.head_branch !== "main" ||
    repo.full_name !== repository ||
    head.full_name !== repository ||
    id(repo.id) !== head.id ||
    typeof run.head_sha !== "string" ||
    !FULL_SHA.test(run.head_sha)
  )
    throw new Error("not a canonical release run");
  return {
    runId: String(id(run.id)),
    attempt: String(id(run.run_attempt)),
    number: id(run.run_number),
    dispatch: run.head_sha,
    repositoryId: repo.id,
    workflowId,
    status: run.status,
    conclusion: run.conclusion,
  };
}
type Attempt = ReturnType<typeof canonicalRun>;

function requireFailure(run: Attempt) {
  if (run.status !== "completed" || run.conclusion !== "failure")
    throw new Error(
      "expected a completed failure of the latest relevant release run",
    );
}

async function latestRun(
  client: GithubClient,
  { root, baseSha, targetSha, checkingRun }: RecoveryTarget,
) {
  const info = await client.readEvidence(workflowRoute);
  if (info.path !== workflow)
    throw new Error("not the canonical release workflow");
  const workflowId = id(info.id);
  const rows = await client.listEvidence(
    workflowRoute + "/runs?branch=main&event=workflow_dispatch",
    "workflow_runs",
  );
  // Filtered GitHub run searches are capped at 1,000 results.
  if (rows.length >= 1000)
    throw new Error("possibly incomplete run pagination");
  const history = (await git(root, ["rev-list", "--first-parent", baseSha]))
    .trim()
    .split("\n");
  const index = history.indexOf(targetSha);
  if (index < 0 || !history[index + 1])
    throw new Error("release target outside dispatch history");
  const runs = rows
    .map((r) => canonicalRun(r, workflowId))
    .sort((a, b) => b.number - a.number);
  if (new Set(runs.map((r) => r.number)).size !== runs.length)
    throw new Error("ambiguous release run order");
  const self = runs.find((run) => run.runId === checkingRun?.runId);
  if (
    checkingRun &&
    (!self ||
      self.attempt !== checkingRun.attempt ||
      self.dispatch !== baseSha ||
      self.status !== "in_progress" ||
      self.conclusion !== null)
  )
    throw new Error("missing or conflicting checking release run");
  for (const run of runs) {
    const position = history.indexOf(run.dispatch);
    if (position < 0) throw new Error("release run outside dispatch history");
    if (position > index + 1) continue;
    // The listing hides older attempts behind an active rerun. Only a
    // first dispatch has no prior attempt to account for at this run number.
    if (run === self && run.attempt === "1") continue;
    if (run !== self) requireFailure(run);
    const route = repository + "/actions/runs/" + run.runId;
    const current = canonicalRun(await client.readEvidence(route), workflowId);
    if (!isDeepStrictEqual(current, run))
      throw new Error("release run differs from current attempt");
    if (run !== self) return run;

    const attempt = String(Number(run.attempt) - 1);
    const previous = canonicalRun(
      await client.readEvidence(route + "/attempts/" + attempt),
      workflowId,
    );
    requireFailure(previous);
    if (
      !isDeepStrictEqual(previous, {
        ...run,
        attempt,
        status: "completed",
        conclusion: "failure",
      })
    )
      throw new Error("conflicting previous attempt identity");
    return previous;
  }
  throw new Error("no relevant failed release attempt");
}

async function failedProducer(client: GithubClient, run: Attempt) {
  const jobs = await client.listEvidence(
    repository +
      "/actions/runs/" +
      run.runId +
      "/attempts/" +
      run.attempt +
      "/jobs",
    "jobs",
  );
  const failed = [];
  for (const job of jobs) {
    if (
      String(id(job.run_id)) !== run.runId ||
      String(id(job.run_attempt)) !== run.attempt ||
      job.head_sha !== run.dispatch
    )
      throw new Error("wrong release job identity");
    if (!failureProducers.some((producer) => producer.job === job.name))
      continue;
    if (jobs.filter((other) => other.name === job.name).length !== 1)
      throw new Error("ambiguous producer job");
    if (job.conclusion !== "failure" || job.status !== "completed") continue;
    if (!Array.isArray(job.steps)) throw new Error("missing release steps");
    const steps = job.steps.map(row);
    for (const producer of failureProducers) {
      if (job.name !== producer.job) continue;
      const matches = steps.filter((s) => s.name === producer.name);
      if (
        matches.length !== 1 ||
        matches[0]!.status !== "completed" ||
        matches[0]!.conclusion !== "failure"
      )
        continue;
      let previous = steps.indexOf(matches[0]!);
      for (const action of ["Record", "Upload"]) {
        const handoff = steps.filter(
          (s) => s.name === action + " " + producer.step + " mismatch",
        );
        if (
          handoff.length !== 1 ||
          steps.indexOf(handoff[0]!) <= previous ||
          handoff[0]!.status !== "completed" ||
          handoff[0]!.conclusion !== "success"
        )
          throw new Error("missing successful mismatch handoff");
        previous = steps.indexOf(handoff[0]!);
      }
      failed.push({ job: producer.job, step: producer.step, jobId: job.id });
    }
  }
  if (failed.length !== 1) throw new Error("expected one failed producer");
  return failed[0]!;
}

async function binding(client: GithubClient, target: RecoveryTarget) {
  const { baseSha, targetSha, tag, runnerTemp } = target;
  if (
    !FULL_SHA.test(baseSha) ||
    !FULL_SHA.test(targetSha) ||
    !isAbsolute(runnerTemp)
  )
    throw new Error("invalid recovery target");
  addPublishedTag(new Set(), tag);
  const run = await latestRun(client, target);
  const producer = await failedProducer(client, run);
  const { runId, attempt } = run;
  const name = failureArtifactName({ targetSha, runId, attempt, ...producer });
  const artifacts = await client.listEvidence(
    repository + "/actions/runs/" + runId + "/artifacts",
    "artifacts",
  );
  // A rerun retains earlier attempts' artifacts. Nothing else in the
  // release-failure namespace may conflict with this attempt.
  const candidates = artifacts.filter((a) => {
    if (typeof a.name !== "string") throw new Error("invalid artifact name");
    if (!a.name.startsWith("release-failure-")) return false;
    const old =
      /^release-failure-[a-f0-9]{40}-([1-9]\d*)-([1-9]\d*)-(?:prepare|stage)-(?:conformance|bundle|compare)$/u.exec(
        a.name,
      );
    return !old || old[1] !== runId || Number(old[2]) >= Number(attempt);
  });
  const artifact = candidates[0];
  if (candidates.length !== 1 || !artifact || artifact.name !== name)
    throw new Error("expected one failure artifact for this attempt");
  const origin = row(artifact.workflow_run);
  if (
    String(id(origin.id)) !== runId ||
    origin.repository_id !== run.repositoryId ||
    origin.head_repository_id !== run.repositoryId ||
    origin.head_branch !== "main" ||
    origin.head_sha !== run.dispatch
  )
    throw new Error("wrong artifact identity");
  if (
    artifact.expired !== false ||
    typeof artifact.expires_at !== "string" ||
    !(Date.parse(artifact.expires_at) > Date.now())
  )
    throw new Error("expired release failure artifact");
  const digest = artifact.digest;
  if (typeof digest !== "string" || !/^sha256:[0-9a-f]{64}$/u.test(digest))
    throw new Error("invalid artifact digest");
  await validateRelease(client, target);
  return {
    repository,
    baseSha,
    targetSha,
    tag,
    ...run,
    ...producer,
    artifactId: String(id(artifact.id)),
    digest,
  };
}

// Verification recomputes the full binding. Only its fingerprint needs to
// survive the download, so no GitHub response fields are persisted here.
function identityDigest(identity: Awaited<ReturnType<typeof binding>>) {
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}

/**
 * Supply repository, runId, artifactId and path to actions/download-artifact
 * @9000827ccba6bdab643e8b6fd33ac0654aef8333 with github-token and
 * digest-mismatch: error. Its digest covers the ZIP, not failure.json.
 */
export async function discoverRecovery(
  client: GithubClient,
  target: RecoveryTarget,
) {
  const identity = await binding(client, target);
  const dir = mkdtempSync(join(target.runnerTemp, "recovery-"));
  const path = join(dir, "download");
  mkdirSync(path, { mode: 0o700 });
  writeFileSync(join(dir, "identity.sha256"), identityDigest(identity), {
    flag: "wx",
    mode: 0o600,
  });
  const { repository, runId, attempt, artifactId, digest } = identity;
  return { repository, runId, attempt, artifactId, digest, path };
}

/** Consume only the successful pinned download and recheck the entire decision before use. */
export async function verifyRecovery(
  client: GithubClient,
  target: RecoveryTarget,
  path: string,
  outcome: string,
) {
  if (outcome !== "success")
    throw new Error("release evidence download did not succeed");
  const dir = dirname(path);
  if (
    !/^recovery-[A-Za-z0-9]{6}$/u.test(basename(dir)) ||
    path !== join(target.runnerTemp, basename(dir), "download") ||
    !lstatSync(dir).isDirectory() ||
    !lstatSync(path).isDirectory()
  )
    throw new Error("expected private download directory");
  const files = readdirSync(path);
  const file = join(path, "failure.json");
  const invalid = "expected one regular failure.json report";
  if (files.length !== 1 || files[0] !== "failure.json")
    throw new Error(invalid);
  const text = readEvidenceText(file, invalid, 2048);
  if (text === undefined) throw new Error(invalid);
  const record = parseFailureRecord(text);
  const current = await binding(client, target);
  const changed = "release evidence identity changed";
  const saved = readEvidenceText(join(dir, "identity.sha256"), changed, 64);
  if (saved !== identityDigest(current)) throw new Error(changed);
  if (
    record.targetSha !== current.targetSha ||
    record.tag !== current.tag ||
    record.runId !== current.runId ||
    record.attempt !== current.attempt ||
    record.job !== current.job ||
    record.step !== current.step
  )
    throw new Error("wrong failure report identity");
  if (record.kind !== "bundle-bytes") {
    const manifest =
      record.kind === "source-digest" ? BUILD_RECORD : SHIPPED_RECORD;
    const [blob] = await releaseFilesAt(target.root, current.targetSha, [
      manifest,
    ]);
    if (
      !blob!.data
        .toString("ascii")
        .split("\n")
        .includes(record.expected + "  bin/" + record.asset)
    )
      throw new Error("expected digest differs from target " + manifest);
  }
  return record;
}

// The caller checks out trusted main with tags and full history. Keep the
// credential in the REST client alone before starting any local Git process.
async function main() {
  const env = process.env;
  if (env.GITHUB_REPOSITORY !== repository)
    throw new Error("expected the canonical repository");
  const client = GithubClient.fromEnv(env);
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  const target: RecoveryTarget = {
    root: process.cwd(),
    baseSha: env.BASE_SHA ?? "",
    targetSha: env.TARGET_SHA ?? "",
    tag: env.TAG ?? "",
    author: env.RELEASE_AUTHOR ?? "",
    runnerTemp: env.RUNNER_TEMP ?? "",
  };
  if (
    env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
    env.GITHUB_REF === "refs/heads/main" &&
    env.GITHUB_WORKFLOW_REF === repository + "/" + workflow + "@refs/heads/main"
  )
    target.checkingRun = {
      runId: env.GITHUB_RUN_ID ?? "",
      attempt: env.GITHUB_RUN_ATTEMPT ?? "",
    };
  switch (process.argv[2]) {
    case "discover":
      return writeOutputs(await discoverRecovery(client, target), env);
    case "verify":
      return writeOutputs(
        await verifyRecovery(
          client,
          target,
          env.RECOVERY_PATH ?? "",
          env.DOWNLOAD_OUTCOME ?? "",
        ),
        env,
      );
    default:
      throw new Error("expected discover or verify");
  }
}

if (import.meta.main)
  main().catch((error: Error) => {
    process.stderr.write("release: recovery evidence: " + error.message + "\n");
    process.exitCode = 1;
  });
