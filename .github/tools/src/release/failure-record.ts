// The reviewed workspace owns both this recorder and the step-to-kind
// mapping. The only input from a comparison is a private four-field file.
import { lstatSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import {
  expectedAssetNames,
  fileDigest,
  HOOK_BINARIES,
  verifyLocalAssets,
} from "./assets.ts";
import { addPublishedTag, writeOutputs } from "./github.ts";

/** Release job and step IDs, with the exact step names exposed by the jobs API. */
export const failureProducers = [
  {
    job: "prepare",
    step: "conformance",
    name: "Validate Agentics",
    kind: "source-digest",
  },
  {
    job: "prepare",
    step: "bundle",
    name: "Build exact release bundle",
    kind: "runtime-digest",
  },
  {
    job: "stage",
    step: "bundle",
    name: "Independently rebuild the release bundle",
    kind: "runtime-digest",
  },
  {
    job: "stage",
    step: "compare",
    name: "Compare release candidate with the independent bundle",
    kind: "bundle-bytes",
  },
] as const;

const repository = "muehz/agentics";
const workflow = ".github/workflows/release.lock.yml";

type Producer = (typeof failureProducers)[number];
type Identity = {
  repository: typeof repository;
  workflow: typeof workflow;
  runId: string;
  attempt: string;
  targetSha: string;
  tag: string;
  job: Producer["job"];
  step: Producer["step"];
};

type Mismatch = {
  kind: Producer["kind"];
  asset: string;
  expected: string;
  observed: string;
};

/** A single failed comparison in one canonical release attempt. IDs are decimal strings. */
export type FailureRecord = Identity & Mismatch;

/** Exact artifact name for one verified release step, including reruns of the same run. */
export function failureArtifactName({
  targetSha,
  runId,
  attempt,
  job,
  step,
}: Pick<Identity, "targetSha" | "runId" | "attempt" | "job" | "step">): string {
  return ["release-failure", targetSha, runId, attempt, job, step].join("-");
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

function identity(fields: Record<string, unknown>): Identity {
  const { runId, attempt, targetSha, tag } = fields;
  const producer = failureProducers.find(
    (p) => p.job === fields.job && p.step === fields.step,
  );
  if (
    !producer ||
    fields.repository !== repository ||
    fields.workflow !== workflow ||
    !matches(runId, /^[1-9]\d*$/) ||
    !matches(attempt, /^[1-9]\d*$/) ||
    !matches(targetSha, /^[a-f0-9]{40}$/) ||
    typeof tag !== "string"
  )
    throw new Error("invalid release failure identity");
  addPublishedTag(new Set(), tag);
  return {
    repository,
    workflow,
    runId,
    attempt,
    targetSha,
    tag,
    job: producer.job,
    step: producer.step,
  };
}

function mismatch(value: Record<string, unknown>, context: Identity): Mismatch {
  if (Object.keys(value).length !== 4)
    throw new Error("invalid release mismatch fields");
  const { kind, asset, expected, observed } = value;
  const producer = failureProducers.find(
    (p) => p.job === context.job && p.step === context.step,
  )!;
  const names =
    kind === "bundle-bytes" ? expectedAssetNames(context.tag) : HOOK_BINARIES;
  if (
    kind !== producer.kind ||
    typeof asset !== "string" ||
    !names.includes(asset) ||
    !matches(expected, /^[0-9a-f]{64}$/) ||
    !matches(observed, /^[0-9a-f]{64}$/) ||
    observed === expected
  )
    throw new Error("invalid release mismatch");
  return { kind: producer.kind, asset, expected, observed };
}

// All trusted writers use compact JSON. Require a lossless round trip so
// JSON.parse cannot silently choose the last of two conflicting fields.
function readFields(text: string): Record<string, unknown> {
  const fields: unknown = JSON.parse(text);
  if (
    !fields ||
    typeof fields !== "object" ||
    Array.isArray(fields) ||
    JSON.stringify(fields) !== text.trimEnd()
  )
    throw new Error("invalid release mismatch encoding");
  return fields as Record<string, unknown>;
}

/** Validate the exact report shape before reconciling it with GitHub and the verified target. */
export function parseFailureRecord(text: string): FailureRecord {
  const fields = readFields(text);
  const context = identity(fields);
  for (const key of Object.keys(context)) delete fields[key];
  return { ...context, ...mismatch(fields, context) };
}

// diff has already rejected the trees and printed all diagnostics. A missing,
// linked or unreadable asset is not a byte comparison. Finish reading both
// rosters before committing the first mismatch in bytewise order.
function compare(path: string, tag: string) {
  if (!isAbsolute(path)) throw new Error("invalid release mismatch path");
  addPublishedTag(new Set(), tag);
  for (const dir of ["rebuilt", "release-assets"]) {
    if (!lstatSync(dir).isDirectory())
      throw new Error("invalid release bundle directory");
    verifyLocalAssets(dir, tag);
  }
  let first: Mismatch | undefined;
  for (const asset of expectedAssetNames(tag)) {
    const trusted = join("rebuilt", asset);
    const candidate = join("release-assets", asset);
    if (!lstatSync(trusted).isFile() || !lstatSync(candidate).isFile())
      throw new Error("invalid release bundle file");
    const expected = fileDigest(trusted);
    const observed = fileDigest(candidate);
    if (expected !== observed)
      first ??= { kind: "bundle-bytes", asset, expected, observed };
  }
  if (first)
    writeFileSync(path, JSON.stringify(first) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
}

function main() {
  const env = process.env;
  const [command, step] = process.argv.slice(2);
  const path = env.MISMATCH_PATH ?? "";
  if (command === "compare") return compare(path, env.TAG ?? "");
  if (command === "record" && env.OUTCOME !== "failure") return;
  if (
    env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
    env.GITHUB_REF !== "refs/heads/main" ||
    env.GITHUB_WORKFLOW_REF !==
      repository + "/" + workflow + "@refs/heads/main" ||
    !env.RUNNER_TEMP ||
    !isAbsolute(env.RUNNER_TEMP)
  )
    throw new Error("invalid release workflow context");
  const context = identity({
    repository: env.GITHUB_REPOSITORY,
    workflow,
    runId: env.GITHUB_RUN_ID,
    attempt: env.GITHUB_RUN_ATTEMPT,
    targetSha: env.TARGET_SHA,
    tag: env.TAG,
    job: env.GITHUB_JOB,
    step,
  });
  const name = failureArtifactName(context);
  const prefix = join(env.RUNNER_TEMP, name + "-");
  if (command === "start") {
    writeOutputs({ path: join(mkdtempSync(prefix), "mismatch.json") }, env);
    return;
  }
  const dir = dirname(path);
  if (
    command !== "record" ||
    !dir.startsWith(prefix) ||
    !/^[a-zA-Z0-9]{6}$/.test(dir.slice(prefix.length)) ||
    path !== join(dir, "mismatch.json") ||
    !lstatSync(dir).isDirectory()
  )
    throw new Error("invalid release mismatch path");
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) return;
  if (!file.isFile() || file.nlink !== 1 || file.size > 1024)
    throw new Error("invalid release mismatch file");
  const proof = mismatch(readFields(readFileSync(path, "utf8")), context);
  const report = join(dir, "failure.json");
  writeFileSync(report, JSON.stringify({ ...context, ...proof }) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  writeOutputs({ name, path: report }, env);
}

if (import.meta.main) main();
