#!/usr/bin/env node

import fs from "node:fs";

import {
  JOB_ORDER,
  SUMMARY_JOBS,
  assessJobs,
  expectedJobResult,
  isSelectionEvent,
  type DispatchContext,
  type Job,
  type JobId,
  type Selection,
} from "./ci-areas.ts";
import { checkPlatformDownload } from "./ci-platforms.ts";

type Needs = Record<string, unknown> & Record<JobId, Job>;
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const LEVELS = new Set(["none", "patch", "minor", "major"]);
const RESULTS = new Set(["success", "failure", "cancelled", "skipped"]);
const FULL_SHA = /^[0-9a-f]{40}$/u;
const DECIMAL = /^[1-9][0-9]*$/u;
const PR_REF = /^refs\/pull\/([1-9][0-9]*)\/merge$/u;
const MAIN_REF = "refs/heads/main";
const HOST_JOBS = [
  ["published-hooks-linux", "linux", "8"],
  ["published-hooks-windows", "windows", "4"],
] as const;

type CompatMode = "ordinary" | "recovery" | "repair";
interface HostSummary {
  actual: string;
  fields: string;
  result: string;
  tag: string;
  releaseSha: string;
  createdAt: string;
  publishedAt: string;
  rehearsed: string;
  repairTag: string;
  baselineTag: string;
  baselineSha: string;
}
interface PublishedHooksReport {
  mode: CompatMode;
  event: string;
  run: string;
  attempt: string;
  ref: string;
  sha: string;
  expectedTag: string;
  tag: string;
  releaseSha: string;
  createdAt: string;
  publishedAt: string;
  repairTag: string;
  baselineTag: string;
  baselineSha: string;
  rehearsed: string;
  approvalOutcome: string;
  linux: HostSummary;
  windows: HostSummary;
}

function strField(source: Record<string, unknown> | null, key: string): string {
  const value = source ? source[key] : undefined;
  return typeof value === "string" ? value : "";
}

function isCanonicalTag(value: string): boolean {
  return (
    /^v(?:0|[1-9]\d{0,19})(?:\.(?:0|[1-9]\d{0,19})){2}$/u.test(value) &&
    value
      .slice(1)
      .split(".")
      .every((part) => BigInt(part) <= (1n << 64n) - 1n)
  );
}

// GitHub emits UTC timestamps to the second. Round-trip them because Date.parse
// silently normalizes impossible dates such as February 30.
function isUtcTimestamp(value: string): boolean {
  return (
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value.slice(0, -1) + ".000Z"
  );
}

function error(code: string): Error {
  return new Error(code);
}

function parseArgs(argv: string[]): {
  needsEnv: string;
  eventEnv: string;
  summaryEnv: string;
} {
  const values: Record<string, string | undefined> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (
      flag !== "--needs-env" &&
      flag !== "--event-name-env" &&
      flag !== "--summary-env"
    )
      throw error("cli-input");
    if (values[flag] !== undefined || index + 1 >= argv.length)
      throw error("cli-input");
    const value = argv[++index];
    if (typeof value !== "string" || value.length === 0)
      throw error("cli-input");
    values[flag] = value;
  }
  if (
    values["--needs-env"] === undefined ||
    values["--event-name-env"] === undefined ||
    values["--summary-env"] === undefined
  )
    throw error("cli-input");
  return {
    needsEnv: values["--needs-env"],
    eventEnv: values["--event-name-env"],
    summaryEnv: values["--summary-env"],
  };
}

function readNeeds(
  name: string,
  env: NodeJS.ProcessEnv,
): Record<string, unknown> {
  const raw = env[name];
  if (typeof raw !== "string" || raw.length === 0) throw error("needs-input");
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw error("invalid-json");
  }
  if (!record(value)) throw error("invalid-needs");
  return value;
}

function checkJobs(
  needs: Record<string, unknown>,
  errors: string[],
): asserts needs is Needs {
  for (const id of Object.keys(needs)) {
    if (!Object.hasOwn(SUMMARY_JOBS, id)) {
      // Only workflow identifiers can appear verbatim in the log and Markdown.
      const name = /^[A-Za-z_][A-Za-z0-9_-]*$/u.test(id) ? id : "invalid-name";
      errors.push(`unknown-job:${name}`);
    }
  }
  for (const id of JOB_ORDER) {
    const value = needs[id];
    if (
      !Object.hasOwn(needs, id) ||
      !record(value) ||
      typeof value.result !== "string" ||
      !RESULTS.has(value.result)
    ) {
      // Keep rendering the other jobs and inventory when a result is absent.
      const result = Object.hasOwn(needs, id) ? "invalid" : "missing";
      errors.push(`${result}-job:${id}`);
      needs[id] = { result };
    }
  }
}

function markdownCell(value: unknown): string {
  return String(value)
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replaceAll("`", "\\`");
}

// The release level the PR metadata job previews. It is shown only when it is
// one of the four levels, so a forged output cannot inject markdown.
function releaseLevel(needs: Needs): string | undefined {
  const outputs = needs["pr-metadata"].outputs;
  const level = record(outputs) ? outputs.level : undefined;
  return typeof level === "string" && LEVELS.has(level) ? level : undefined;
}

function readHostSummary(job: Job): {
  raw: Record<string, unknown> | null;
  summary: HostSummary;
} {
  const raw = record(job.outputs) ? job.outputs : null;
  return {
    raw,
    summary: {
      actual: job.result,
      fields: strField(raw, "fields"),
      result: strField(raw, "result"),
      tag: strField(raw, "tag"),
      releaseSha: strField(raw, "release_sha"),
      createdAt: strField(raw, "created_at"),
      publishedAt: strField(raw, "published_at"),
      rehearsed: strField(raw, "rehearsed"),
      repairTag: strField(raw, "repair_tag"),
      baselineTag: strField(raw, "baseline_tag"),
      baselineSha: strField(raw, "baseline_sha"),
    },
  };
}

function checkPublishedHooks(
  needs: Needs,
  event: string,
  selection: Selection | null,
  env: NodeJS.ProcessEnv,
): { errors: string[]; report: PublishedHooksReport | null } {
  const errors: string[] = [];
  const expectedTag = env.AGX_EXPECTED_RELEASE_TAG ?? "";
  if (event !== "workflow_dispatch" && expectedTag !== "") {
    errors.push("unexpected-recovery-tag");
  }
  const required =
    event === "pull_request" ||
    event === "push" ||
    (event === "workflow_dispatch" && expectedTag !== "");
  if (!required) return { errors, report: null };

  const run = env.GITHUB_RUN_ID ?? "";
  const attempt = env.GITHUB_RUN_ATTEMPT ?? "";
  const ref = env.GITHUB_REF ?? "";
  const sha = env.GITHUB_SHA ?? "";
  const approvalOutcome = env.AGX_REPAIR_APPROVAL_OUTCOME ?? "";
  const approvalRaw = env.AGX_REPAIR_APPROVAL_JSON ?? "";

  if (!DECIMAL.test(run) || !DECIMAL.test(attempt)) {
    errors.push("published-hooks-invalid-run");
  }
  if (event === "workflow_dispatch") {
    if (ref !== MAIN_REF) errors.push("recovery-invalid-ref");
    if (!isCanonicalTag(expectedTag)) errors.push("recovery-invalid-tag");
  } else if (event === "push") {
    if (ref !== MAIN_REF) errors.push("published-hooks-invalid-ref");
  } else if (event === "pull_request") {
    if (!PR_REF.test(ref)) errors.push("published-hooks-invalid-ref");
  }
  if (!FULL_SHA.test(sha)) {
    errors.push("published-hooks-invalid-sha");
  }

  let expectedMode: CompatMode =
    event === "workflow_dispatch" ? "recovery" : "ordinary";
  let repairTag = "";
  let baselineTag = "";
  let baselineSha = "";

  if (event === "push") {
    if (selection?.head && selection.head !== sha) {
      errors.push("published-hooks-sha-mismatch");
    }
  } else if (event === "pull_request") {
    const selectJob = needs["published-hooks-select"];
    if (selectJob.result === "success") {
      const select = record(selectJob.outputs) ? selectJob.outputs : null;
      const selectMode = strField(select, "mode");
      const tooling = strField(select, "tooling");
      if (selectMode === "repair") {
        expectedMode = "repair";
        if (tooling !== "base") errors.push("repair-untrusted-tooling");
        repairTag = strField(select, "repair_tag");
        const targetSha = strField(select, "target_sha");
        baselineTag = strField(select, "baseline_tag");
        baselineSha = strField(select, "baseline_sha");
        const prNumber = strField(select, "pr_number");
        const baseSha = strField(select, "base_sha");
        const headSha = strField(select, "head_sha");
        const mergeSha = strField(select, "merge_sha");
        if (
          !isCanonicalTag(repairTag) ||
          !isCanonicalTag(baselineTag) ||
          baselineTag === repairTag ||
          !FULL_SHA.test(targetSha) ||
          !FULL_SHA.test(baselineSha) ||
          baselineSha === targetSha ||
          !DECIMAL.test(prNumber) ||
          !FULL_SHA.test(baseSha) ||
          !FULL_SHA.test(headSha) ||
          !FULL_SHA.test(mergeSha)
        ) {
          errors.push("repair-select-invalid");
        }
        if (ref !== `refs/pull/${prNumber}/merge`) {
          errors.push("repair-pr-mismatch");
        }
        if (
          mergeSha !== sha ||
          (selection?.merge &&
            (selection.base !== baseSha ||
              selection.head !== headSha ||
              selection.merge !== mergeSha))
        ) {
          errors.push("repair-sha-mismatch");
        }
        if (approvalOutcome !== "success") {
          errors.push("repair-approval-failed");
        } else {
          let approval: unknown;
          try {
            approval = JSON.parse(approvalRaw);
          } catch {
            approval = null;
          }
          const approved = record(approval) ? approval : null;
          if (
            strField(approved, "verified") !== "true" ||
            strField(approved, "unpublished") !== "true" ||
            strField(approved, "tag") !== repairTag ||
            strField(approved, "pr_number") !== prNumber ||
            strField(approved, "base_sha") !== baseSha ||
            strField(approved, "head_sha") !== headSha ||
            strField(approved, "merge_sha") !== mergeSha ||
            strField(approved, "run") !== run ||
            strField(approved, "attempt") !== attempt
          ) {
            errors.push("repair-approval-mismatch");
          }
        }
      } else if (selectMode === "ordinary") {
        if (tooling !== "base" && tooling !== "first-rollout") {
          errors.push("published-hooks-select-invalid");
        }
        if (selection?.merge && selection.merge !== sha) {
          errors.push("published-hooks-sha-mismatch");
        }
      } else {
        errors.push("published-hooks-select-invalid");
      }
    }
  }

  const parsed: Record<
    "linux" | "windows",
    ReturnType<typeof readHostSummary>
  > = {
    linux: readHostSummary(needs["published-hooks-linux"]),
    windows: readHostSummary(needs["published-hooks-windows"]),
  };

  for (const [jobId, platform, expectedFields] of HOST_JOBS) {
    if (needs[jobId].result !== "success") continue;
    const { raw, summary } = parsed[platform];
    if (!raw) {
      errors.push(`published-hooks-invalid-output:${platform}`);
      continue;
    }
    if (strField(raw, "mode") !== expectedMode) {
      errors.push(`published-hooks-mode-mismatch:${platform}`);
    }
    if (strField(raw, "platform") !== platform) {
      errors.push(`published-hooks-platform-mismatch:${platform}`);
    }
    if (strField(raw, "event") !== event) {
      errors.push(`published-hooks-event-mismatch:${platform}`);
    }
    if (strField(raw, "ref") !== ref) {
      errors.push(`published-hooks-ref-mismatch:${platform}`);
    }
    if (strField(raw, "run") !== run) {
      errors.push(`published-hooks-run-mismatch:${platform}`);
    }
    // GitHub Actions "Re-run failed jobs" increments GITHUB_RUN_ATTEMPT while
    // reusing passing host outputs from an earlier attempt of the same run.
    const hostAttempt = strField(raw, "attempt");
    if (
      !DECIMAL.test(hostAttempt) ||
      (DECIMAL.test(attempt) && BigInt(hostAttempt) > BigInt(attempt))
    ) {
      errors.push(`published-hooks-attempt-mismatch:${platform}`);
    }
    if (strField(raw, "dispatch_sha") !== sha) {
      errors.push(`published-hooks-sha-mismatch:${platform}`);
    }
    if (summary.fields !== expectedFields) {
      errors.push(`published-hooks-fields-mismatch:${platform}`);
    }
    if (strField(raw, "digests") !== "6") {
      errors.push(`published-hooks-digests-mismatch:${platform}`);
    }
    if (expectedMode === "ordinary") {
      if (strField(raw, "expected_tag") !== "") {
        errors.push(`published-hooks-unexpected-tag:${platform}`);
      }
      if (!isCanonicalTag(summary.tag)) {
        errors.push(`published-hooks-invalid-tag:${platform}`);
      }
      if (!isUtcTimestamp(summary.publishedAt)) {
        errors.push(`published-hooks-invalid-timestamp:${platform}`);
      }
      if (summary.rehearsed !== "false") {
        errors.push(`published-hooks-invalid-output:${platform}`);
      }
      if (summary.result !== "published") {
        errors.push(`published-hooks-result-mismatch:${platform}`);
      }
    } else if (expectedMode === "recovery") {
      if (
        strField(raw, "expected_tag") !== expectedTag ||
        summary.tag !== expectedTag
      ) {
        errors.push(`recovery-tag-mismatch:${platform}`);
      }
      if (!FULL_SHA.test(summary.releaseSha)) {
        errors.push(`recovery-invalid-release-sha:${platform}`);
      }
      const validCreated = isUtcTimestamp(summary.createdAt);
      const validPublished = isUtcTimestamp(summary.publishedAt);
      if (!validCreated) {
        errors.push(`recovery-invalid-created-at:${platform}`);
      }
      if (!validPublished) {
        errors.push(`recovery-invalid-published-at:${platform}`);
      }
      if (
        validCreated &&
        validPublished &&
        summary.createdAt <= summary.publishedAt
      ) {
        errors.push(`recovery-stale-run:${platform}`);
      }
      if (summary.rehearsed !== "false") {
        errors.push(`published-hooks-invalid-output:${platform}`);
      }
      if (summary.result !== "recovery verified") {
        errors.push(`published-hooks-result-mismatch:${platform}`);
      }
    } else {
      if (strField(raw, "expected_tag") !== "") {
        errors.push(`published-hooks-unexpected-tag:${platform}`);
      }
      if (summary.repairTag !== repairTag) {
        errors.push(`repair-tag-mismatch:${platform}`);
      }
      if (
        summary.baselineTag !== baselineTag ||
        summary.tag !== baselineTag ||
        summary.baselineSha !== baselineSha
      ) {
        errors.push(`repair-baseline-mismatch:${platform}`);
      }
      if (platform === "linux") {
        if (summary.rehearsed !== "true") {
          errors.push("repair-rehearsal-missing");
        }
        if (
          summary.result !== `repair verified, ${repairTag} still unavailable`
        ) {
          errors.push("published-hooks-result-mismatch:linux");
        }
      } else {
        if (summary.rehearsed !== "false") {
          errors.push("published-hooks-invalid-output:windows");
        }
        if (summary.result !== "repair matrix verified") {
          errors.push("published-hooks-result-mismatch:windows");
        }
      }
    }
  }

  if (
    needs["published-hooks-linux"].result === "success" &&
    needs["published-hooks-windows"].result === "success" &&
    parsed.linux.raw &&
    parsed.windows.raw
  ) {
    const linux = parsed.linux.summary;
    const windows = parsed.windows.summary;
    if (linux.tag !== windows.tag) {
      errors.push("published-hooks-host-mismatch:tag");
    }
    if (expectedMode === "ordinary") {
      if (linux.publishedAt !== windows.publishedAt) {
        errors.push("published-hooks-host-mismatch:published_at");
      }
    } else if (expectedMode === "recovery") {
      if (linux.releaseSha !== windows.releaseSha) {
        errors.push("recovery-host-mismatch:release_sha");
      }
      if (linux.createdAt !== windows.createdAt) {
        errors.push("recovery-host-mismatch:created_at");
      }
      if (linux.publishedAt !== windows.publishedAt) {
        errors.push("recovery-host-mismatch:published_at");
      }
    } else {
      if (linux.repairTag !== windows.repairTag) {
        errors.push("repair-host-mismatch:repair_tag");
      }
      if (linux.baselineTag !== windows.baselineTag) {
        errors.push("repair-host-mismatch:baseline_tag");
      }
      if (linux.baselineSha !== windows.baselineSha) {
        errors.push("repair-host-mismatch:baseline_sha");
      }
    }
  }

  return {
    errors,
    report: {
      mode: expectedMode,
      event,
      run,
      attempt,
      ref,
      sha,
      expectedTag,
      tag: parsed.linux.summary.tag || parsed.windows.summary.tag,
      releaseSha:
        parsed.linux.summary.releaseSha || parsed.windows.summary.releaseSha,
      createdAt:
        parsed.linux.summary.createdAt || parsed.windows.summary.createdAt,
      publishedAt:
        parsed.linux.summary.publishedAt || parsed.windows.summary.publishedAt,
      repairTag:
        repairTag ||
        parsed.linux.summary.repairTag ||
        parsed.windows.summary.repairTag,
      baselineTag:
        baselineTag ||
        parsed.linux.summary.baselineTag ||
        parsed.windows.summary.baselineTag,
      baselineSha:
        baselineSha ||
        parsed.linux.summary.baselineSha ||
        parsed.windows.summary.baselineSha,
      rehearsed: parsed.linux.summary.rehearsed,
      approvalOutcome,
      linux: parsed.linux.summary,
      windows: parsed.windows.summary,
    },
  };
}

function hostLine(
  label: string,
  host: HostSummary,
  passed: boolean,
  trailing: boolean,
): string {
  const suffix = trailing ? "  " : "";
  const detail = host.fields
    ? passed && host.result
      ? ` (\`${markdownCell(host.fields)}\` fields, \`${markdownCell(host.result)}\`)`
      : ` (\`${markdownCell(host.fields)}\` fields)`
    : "";
  return `${label}: \`${markdownCell(host.actual)}\`${detail}${suffix}`;
}

function renderPublishedHooks(
  report: PublishedHooksReport,
  passed: boolean,
): string[] {
  const lines = [
    `Mode: \`${markdownCell(report.mode)}\`  `,
    `Event: \`${markdownCell(report.event)}\`  `,
    `Run: \`${markdownCell(report.run)}\`  `,
    `Attempt: \`${markdownCell(report.attempt)}\`  `,
    `Ref: \`${markdownCell(report.ref)}\`  `,
    `Dispatch SHA: \`${markdownCell(report.sha)}\`  `,
  ];
  if (report.mode === "recovery") {
    lines.push(
      `Expected tag: \`${markdownCell(report.expectedTag)}\`  `,
      `Release SHA: \`${markdownCell(report.releaseSha)}\`  `,
      `Created at: \`${markdownCell(report.createdAt)}\`  `,
      `Published at: \`${markdownCell(report.publishedAt)}\`  `,
    );
  } else if (report.mode === "repair") {
    lines.push(
      `Repair tag: \`${markdownCell(report.repairTag)}\`  `,
      `Baseline tag: \`${markdownCell(report.baselineTag)}\`  `,
      `Baseline SHA: \`${markdownCell(report.baselineSha)}\`  `,
      `Rehearsed: \`${markdownCell(report.rehearsed)}\`  `,
      `Live approval: \`${markdownCell(report.approvalOutcome)}\`  `,
    );
  } else {
    lines.push(
      `Tag: \`${markdownCell(report.tag)}\`  `,
      `Published at: \`${markdownCell(report.publishedAt)}\`  `,
    );
  }
  lines.push(
    hostLine("Linux x64", report.linux, passed, true),
    hostLine("Windows x64", report.windows, passed, false),
  );
  return [
    "<details><summary>Published hooks</summary>",
    "",
    ...lines,
    "",
    "</details>",
    "",
  ];
}

function render(
  needs: Needs,
  event: string,
  context: DispatchContext,
  selection: Selection | null,
  errors: string[],
  platforms: readonly string[],
  hooks: PublishedHooksReport | null,
): string {
  const rows = JOB_ORDER.map((id) => {
    const expected = expectedJobResult(id, event, selection, context);
    const actual = needs[id].result;
    let icon = "❌";
    if (actual === expected) icon = actual === "success" ? "✅" : "➖";
    return `| ${icon} | ${SUMMARY_JOBS[id][0]} | ${expected} | ${actual} |`;
  });
  const level = event === "pull_request" ? releaseLevel(needs) : undefined;
  let heading = errors.length
    ? "## ❌ Validation failed"
    : "## ✅ Validation passed";
  let verdict: string | undefined;
  if (errors.length === 0 && hooks?.mode === "repair") {
    const label = `repair verified, ${markdownCell(hooks.repairTag)} still unavailable`;
    heading = `## ✅ Validation passed: ${label}`;
    verdict = `Published hooks: **${label}**`;
  } else if (errors.length === 0 && hooks?.mode === "recovery") {
    const label = `recovery verified (${markdownCell(hooks.expectedTag)})`;
    heading = `## ✅ Validation passed: ${label}`;
    verdict = `Published hooks: **${label}**`;
  }
  return [
    heading,
    "",
    ...(errors.length
      ? [
          "Problems: " +
            errors.map((code) => `\`${markdownCell(code)}\``).join(", "),
          "",
        ]
      : []),
    ...(level ? [`Release level: **${level}**`, ""] : []),
    ...(verdict ? [verdict, ""] : []),
    "| | Check | Expected | Actual |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
    ...(platforms.length
      ? [`Weekly platforms: ${platforms.join(", ")}`, ""]
      : []),
    ...(hooks ? renderPublishedHooks(hooks, errors.length === 0) : []),
    "<details><summary>Change selection</summary>",
    "",
    `Event: \`${markdownCell(event)}\`  `,
    `Mode: \`${markdownCell(selection?.mode || "invalid")}\`  `,
    `Reason: \`${markdownCell(selection?.reason || "invalid")}\`  `,
    `Areas: \`${markdownCell(selection?.areas ?? "")}\`  `,
    `Base: \`${markdownCell(selection?.base ?? "")}\`  `,
    `Head: \`${markdownCell(selection?.head ?? "")}\`  `,
    `Merge: \`${markdownCell(selection?.merge ?? "")}\``,
    "",
    "</details>",
    "",
  ].join("\n");
}

export interface SummaryRunResult {
  status: number;
  stdout: string;
  stderr: string;
}

function executeSummary(argv: string[], env: NodeJS.ProcessEnv): string {
  const options = parseArgs(argv);
  const event = env[options.eventEnv];
  if (!isSelectionEvent(event)) throw error("event-input");
  const context: DispatchContext = {
    ref: env.GITHUB_REF ?? "",
    expectedTag: env.AGX_EXPECTED_RELEASE_TAG ?? "",
  };
  const needs = readNeeds(options.needsEnv, env);
  const errors: string[] = [];
  checkJobs(needs, errors);
  const result = assessJobs(needs, event, context);
  const hooks = checkPublishedHooks(needs, event, result.selection, env);
  const platforms =
    event === "schedule"
      ? checkPlatformDownload(
          {
            run: env.GITHUB_RUN_ID ?? "",
            attempt: env.GITHUB_RUN_ATTEMPT ?? "",
          },
          env.AGX_PLATFORM_DIR ?? "",
          env.AGX_PLATFORM_DOWNLOAD,
        )
      : { errors: [], verified: [] };
  errors.push(...result.errors, ...hooks.errors, ...platforms.errors);
  const summary = render(
    needs,
    event,
    context,
    result.selection,
    errors,
    platforms.verified,
    hooks.report,
  );
  try {
    fs.appendFileSync(env[options.summaryEnv] || "", summary, "utf8");
  } catch {
    throw error("summary-write");
  }
  if (errors.length > 0) throw error(errors.join(","));
  if (hooks.report?.mode === "repair") {
    return `ci-summary: repair verified, ${hooks.report.repairTag} still unavailable\n`;
  }
  if (hooks.report?.mode === "recovery") {
    return `ci-summary: recovery verified (${hooks.report.expectedTag})\n`;
  }
  return "ci-summary: success\n";
}

export function runSummary(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): SummaryRunResult {
  try {
    return { status: 0, stdout: executeSummary(argv, env), stderr: "" };
  } catch (failure) {
    return {
      status: 1,
      stdout: "",
      stderr: `ci-summary: ${failure instanceof Error ? failure.message : "failure"}\n`,
    };
  }
}

if (import.meta.main) {
  const result = runSummary(process.argv.slice(2), process.env);
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exitCode = result.status;
}
