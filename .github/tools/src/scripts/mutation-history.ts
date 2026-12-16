// Scheduled mutation records are independent of other jobs in validate.yml.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  baselineEvent,
  comparable,
  parseWeeklyRecord,
  recordName,
  type RecordOptions,
  type WeeklyRecord,
} from "./mutation-record.ts";
import { defaultRoster, type Roster } from "./mutation-weekly.ts";

/** Either a complete earlier measurement or a reason to leave counts unclassified. */
export type MutationHistory = { baseline: WeeklyRecord } | { reason: string };

type Gh = (args: string[]) => string;
function github(env: NodeJS.ProcessEnv): Gh {
  return (args) => {
    if (!env.GH_TOKEN) throw new Error("missing Actions token");
    return execFileSync("gh", args, {
      env: { ...env, GH_HOST: "github.com" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
      maxBuffer: 32 * 1024 * 1024,
    });
  };
}

function actions(gh: Gh, repository: string) {
  function read(endpoint: string, ...flags: string[]) {
    return JSON.parse(
      gh([
        "api",
        "--hostname",
        "github.com",
        ...flags,
        `repos/${repository}/actions/${endpoint}`,
      ]),
    );
  }
  function list<T>(endpoint: string, key: string): T[] {
    const pages = read(endpoint, "--paginate", "--slurp");
    if (!Array.isArray(pages) || !pages.length)
      throw new Error("missing pages");
    const rows = pages.flatMap((page) => {
      if (!Array.isArray(page[key])) throw new Error("unreadable page");
      return page[key];
    });
    if (pages.some((page) => page.total_count !== rows.length))
      throw new Error("incomplete pagination");
    return rows;
  }
  return { read, list };
}
type Actions = ReturnType<typeof actions>;

interface Run {
  id: number;
  run_number: number;
  run_attempt: number;
  status: string;
  head_sha: string;
  head_branch: string;
  repository: { full_name: string };
  head_repository: { full_name: string };
  path: string;
  event: string;
}

interface Artifact {
  name: string;
  expired: boolean;
  workflow_run: Pick<Run, "id" | "head_sha" | "head_branch">;
}

interface Job {
  name: string;
  run_id: number;
  run_attempt: number;
  head_sha: string;
  status: string;
  conclusion: string;
  steps: { name: string; conclusion: string }[];
}

function latestRuns(runs: Run[]) {
  const byNumber = new Map<number, Run>();
  const numbers = new Map<number, number>();
  const attempts = new Set<string>();
  for (const r of runs) {
    const previous = byNumber.get(r.run_number);
    const key = r.id + "/" + r.run_attempt;
    if (
      ![r.id, r.run_number, r.run_attempt].every(
        (n) => Number.isSafeInteger(n) && n > 0,
      ) ||
      ![
        r.path,
        r.event,
        r.head_branch,
        r.repository.full_name,
        r.head_repository.full_name,
      ].every((value) => typeof value === "string" && value.trim()) ||
      !/^[0-9a-f]{40}$/.test(r.head_sha) ||
      (previous && previous.id !== r.id) ||
      (numbers.has(r.id) && numbers.get(r.id) !== r.run_number) ||
      attempts.has(key)
    )
      throw new Error("ambiguous run history");
    attempts.add(key);
    numbers.set(r.id, r.run_number);
    if (!previous || previous.run_attempt < r.run_attempt)
      byNumber.set(r.run_number, r);
  }
  return [...byNumber.values()].sort((a, b) => b.run_number - a.run_number);
}

function unique<T>(matches: T[]) {
  if (matches.length > 1) throw new Error("ambiguous publication");
  return matches[0];
}

// The workflow listing exposes the newest attempt, including an active rerun.
// A rerun can start only after its predecessor finished.
function completedAttempt(api: Actions, r: Run): Run | undefined {
  if (r.status === "completed") return r;
  if (
    !["queued", "waiting", "pending", "requested", "in_progress"].includes(
      r.status,
    )
  )
    throw new Error("unknown workflow status");
  if (r.run_attempt === 1) return;
  const previous: Run = api.read(`runs/${r.id}/attempts/${r.run_attempt - 1}`);
  if (
    previous.status !== "completed" ||
    previous.id !== r.id ||
    previous.run_number !== r.run_number ||
    previous.run_attempt !== r.run_attempt - 1 ||
    previous.head_sha !== r.head_sha ||
    previous.repository.full_name !== r.repository.full_name ||
    previous.head_repository.full_name !== r.head_repository.full_name ||
    previous.path !== r.path ||
    previous.head_branch !== r.head_branch ||
    previous.event !== r.event
  )
    throw new Error("inconsistent completed attempt");
  return previous;
}

function published(
  { list }: Actions,
  r: Run,
  name: string,
  { job: evidence, publishStep }: Roster,
) {
  const artifacts = list<Artifact>(
    `runs/${r.id}/artifacts?name=${name}&per_page=100`,
    "artifacts",
  );
  const artifact = unique(artifacts.filter((a) => a.name === name));
  if (
    !artifact ||
    artifact.expired !== false ||
    artifact.workflow_run?.id !== r.id ||
    artifact.workflow_run.head_sha !== r.head_sha ||
    artifact.workflow_run.head_branch !== r.head_branch
  )
    return false;
  const jobs = list<Job>(
    `runs/${r.id}/attempts/${r.run_attempt}/jobs?per_page=100`,
    "jobs",
  );
  const job = unique(
    jobs.filter((j) => j.name.split(" / ").at(-1) === evidence),
  );
  return (
    job?.run_id === r.id &&
    job.run_attempt === r.run_attempt &&
    job.head_sha === r.head_sha &&
    job.status === "completed" &&
    job.conclusion === "success" &&
    unique(job.steps.filter((s) => s.name === publishStep))?.conclusion ===
      "success"
  );
}

function download(
  gh: Gh,
  repository: string,
  run: string,
  name: string,
  roster: Roster,
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-history-"));
  try {
    gh([
      "run",
      "download",
      run,
      "--repo",
      repository,
      "--name",
      name,
      "--dir",
      dir,
    ]);
    const raw = fs.readFileSync(path.join(dir, "record.json"), "utf8");
    try {
      // A downloaded record is never a rehearsal, so a dispatched run cannot become a baseline.
      return parseWeeklyRecord(JSON.parse(raw), { roster });
    } catch {
      return undefined;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Select the latest compatible published record of the current record's roster from read-only Actions history. Only
 * scheduled runs are candidates, including for a dispatched rehearsal.
 */
export function lookupHistory(
  current: WeeklyRecord,
  env: NodeJS.ProcessEnv = process.env,
  gh: Gh = github(env),
  options: RecordOptions = {},
): MutationHistory {
  try {
    const roster = options.roster ?? defaultRoster;
    parseWeeklyRecord(current, options);
    const { repository, branch } = current;
    if (
      !current.complete ||
      current.run !== env.GITHUB_RUN_ID ||
      current.attempt !== env.GITHUB_RUN_ATTEMPT ||
      String(current.runNumber) !== env.GITHUB_RUN_NUMBER ||
      current.sha !== env.GITHUB_SHA ||
      current.event !== env.GITHUB_EVENT_NAME ||
      repository !== env.GITHUB_REPOSITORY ||
      branch !== env.DEFAULT_BRANCH ||
      env.GITHUB_REF !== "refs/heads/" + branch ||
      env.GITHUB_WORKFLOW_REF !==
        repository + "/" + current.workflow + "@" + env.GITHUB_REF ||
      (roster.tools.includes("gremlins") &&
        current.tools.gremlins !== env.GREMLINS_VERSION)
    )
      return { reason: "current weekly metadata mismatch" };
    const api = actions(gh, repository);
    const runs = api.list<Run>(
      `workflows/validate.yml/runs?event=schedule&branch=${encodeURIComponent(branch)}&per_page=100`,
      "workflow_runs",
    );
    let reason = "no earlier completed weekly run";
    for (const latest of latestRuns(runs)) {
      const run = String(latest.id);
      if (
        latest.run_number >= current.runNumber ||
        run === current.run ||
        latest.repository.full_name !== repository ||
        latest.head_repository.full_name !== repository ||
        latest.path !== current.workflow ||
        latest.head_branch !== branch ||
        latest.event !== baselineEvent(current)
      )
        continue;
      const r = completedAttempt(api, latest);
      if (!r) continue;
      reason = "no comparable earlier weekly record";
      const attempt = String(r.run_attempt);
      const name = recordName({ run, attempt }, roster);
      if (!published(api, r, name, roster)) continue;
      const prior = download(gh, repository, run, name, roster);
      if (
        prior &&
        prior.run === run &&
        prior.attempt === attempt &&
        prior.runNumber === r.run_number &&
        prior.sha === r.head_sha &&
        comparable(current, prior)
      )
        return { baseline: prior };
    }
    return { reason };
  } catch {
    return { reason: "weekly history unavailable" };
  }
}
