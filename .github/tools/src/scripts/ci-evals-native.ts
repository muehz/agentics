/**
 * Receipts for the native eval-engine CI legs: the roster of four legs, the
 * receipt writer each leg runs after its tests, and the inventory a final job
 * runs over the downloaded receipts.
 *
 * The receipt type and validator, and the inventory logic shared with the
 * weekly platform receipts, live in `ci-platforms.ts`. This module adds the
 * checks only the engine needs: the commit, the runner's actual OS and
 * architecture, a non-zero test count, and the required native test files.
 *
 * Usage:
 *   ci-evals-native.ts write --summary <path> --runner <label> --run <id>
 *     --attempt <n> --commit <sha> --event <name> --conclusion <outcome>
 *     --output <directory> [--shard <index>/<total>]
 *   ci-evals-native.ts check --directory <path> --run <id> --attempt <n>
 *     --commit <sha> --download-outcome <outcome>
 */

import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import {
  checkPlatformInventory,
  isEngineReceipt,
  PLATFORM_RECEIPT_FILE,
  platformIdentityKey,
  platformIdentityLabel,
  readReceiptDownload,
  type EngineFileCounts,
  type EngineReceipt,
  type PlatformIdentity,
  type PlatformInventoryIssue,
  type PlatformRun,
  type ReceiptRoster,
} from "./ci-platforms.ts";

/** Suite field of every engine receipt. */
export const ENGINE_SUITE = "evals";

/** Every sharded engine leg splits the suite into this many shards. */
export const ENGINE_SHARD_TOTAL = 3;

/** Prefix of every engine receipt artifact; platform artifacts start with `ci-platform-`. */
export const ENGINE_ARTIFACT_PREFIX = "evals-native-";

/** Runner label of the only leg that runs unsharded and must run on arm64. */
const MAC_LABEL = "xcode-27";

/** The value `RUNNER_OS` reports for each runner label in the roster. */
const RUNNER_OS_BY_LABEL: Readonly<Record<string, string>> = {
  "windows-latest": "Windows",
  [MAC_LABEL]: "macOS",
};

function engineIdentity(os: string, shard: string): PlatformIdentity {
  return { suite: ENGINE_SUITE, os, check: "", workspace: "", shard };
}

/** The four native legs: three Windows shards and one unsharded macOS leg. */
export const ENGINE_IDENTITIES: readonly PlatformIdentity[] = [
  engineIdentity("windows-latest", "1"),
  engineIdentity("windows-latest", "2"),
  engineIdentity("windows-latest", "3"),
  engineIdentity(MAC_LABEL, ""),
];

/**
 * Test files that must pass at least one test on each OS, keyed by runner
 * label and spelled as the test launcher's summary document keys them. Every
 * test in these files skips off its OS, so a pass proves the native code ran.
 * Each list holds at least one process file and one storage file.
 */
export const REQUIRED_NATIVE_FILES: Readonly<
  Record<string, readonly string[]>
> = {
  "windows-latest": [
    "src/evals/process/windows-handle-isolation.test.ts",
    "src/evals/storage/publication-windows-close.test.ts",
  ],
  [MAC_LABEL]: [
    "src/evals/process/darwin-native-lifecycle.test.ts",
    "src/evals/storage/posix-descriptor-alias.test.ts",
  ],
};

/** Name the artifact for one engine leg and attempt. */
export function engineArtifactName({
  run,
  attempt,
  os,
  shard,
}: PlatformRun & PlatformIdentity): string {
  return `${ENGINE_ARTIFACT_PREFIX}${run}-${attempt}-${os}${shard ? `-${shard}` : ""}`;
}

/** The engine roster passed to the shared inventory and download checks. */
export const ENGINE_ROSTER: ReceiptRoster = {
  identities: ENGINE_IDENTITIES,
  isReceipt: isEngineReceipt,
  artifactName: engineArtifactName,
  wording: {
    receipt: "native eval engine receipt",
    leg: "native eval engine",
    artifact: "native eval engine artifact",
    code: "evals-native",
  },
};

/** The run, attempt and commit every receipt must come from. */
export interface EngineContext extends PlatformRun {
  commit: string;
}

/** A shared inventory issue or one of the checks only the engine makes. */
export interface EngineInventoryIssue {
  kind:
    | PlatformInventoryIssue["kind"]
    | "download"
    | "wrong-commit"
    | "wrong-os"
    | "wrong-arch"
    | "no-tests"
    | "error"
    | "required-file"
    | "skipped-capability";
  identity: string;
  message: string;
}

const COMMIT = /^[0-9a-f]{40}$/u;
const SHARD = /^([1-9][0-9]*)\/([1-9][0-9]*)$/u;
const STEP_OUTCOMES = new Set(["success", "failure", "cancelled", "skipped"]);

function sameLeg(receipt: PlatformIdentity, identity: PlatformIdentity) {
  return platformIdentityKey(receipt) === platformIdentityKey(identity);
}

function legChecks(
  context: EngineContext,
  receipt: EngineReceipt,
): EngineInventoryIssue[] {
  const identity = platformIdentityLabel(receipt);
  const issues: EngineInventoryIssue[] = [];
  if (receipt.commit !== context.commit) {
    issues.push({
      kind: "wrong-commit",
      identity,
      message: `${identity} tested commit ${receipt.commit}, expected ${context.commit}`,
    });
  }
  const expectedOs = RUNNER_OS_BY_LABEL[receipt.os];
  if (receipt.runnerOs !== expectedOs) {
    issues.push({
      kind: "wrong-os",
      identity,
      message: `${identity} ran on ${receipt.runnerOs}, expected ${expectedOs}`,
    });
  }
  if (receipt.os === MAC_LABEL && receipt.runnerArch !== "arm64") {
    issues.push({
      kind: "wrong-arch",
      identity,
      message: `${identity} ran on ${receipt.runnerArch}, expected arm64`,
    });
  }
  if (receipt.executed === 0) {
    issues.push({
      kind: "no-tests",
      identity,
      message: `${identity} executed no tests`,
    });
  }
  if (receipt.error !== "") {
    issues.push({
      kind: "error",
      identity,
      message: `${identity} reported an error: ${receipt.error}`,
    });
  }
  return issues;
}

/**
 * Judge each OS's required files across all of its shards: one passing test
 * on any shard is enough, a file every shard skipped entirely is a skipped
 * native capability, and a file no shard passed is a failure. An OS with no
 * accepted receipt is already reported as missing and is not judged again.
 */
function requiredFileChecks(
  accepted: readonly EngineReceipt[],
): EngineInventoryIssue[] {
  const issues: EngineInventoryIssue[] = [];
  for (const [os, files] of Object.entries(REQUIRED_NATIVE_FILES)) {
    const legs = accepted.filter((receipt) => receipt.os === os);
    if (legs.length === 0) continue;
    const identity = `${ENGINE_SUITE}/${os}`;
    for (const file of files) {
      const total: EngineFileCounts = { passed: 0, failed: 0, skipped: 0 };
      let seen = false;
      for (const leg of legs) {
        const counts = leg.files[file];
        if (!counts) continue;
        seen = true;
        total.passed += counts.passed;
        total.failed += counts.failed;
        total.skipped += counts.skipped;
      }
      if (total.passed > 0) continue;
      if (!seen) {
        issues.push({
          kind: "required-file",
          identity,
          message: `${identity} did not run required native test file ${file} on any shard`,
        });
      } else if (total.failed === 0 && total.skipped > 0) {
        issues.push({
          kind: "skipped-capability",
          identity,
          message: `${identity} skipped native capability: every test in ${file} skipped`,
        });
      } else {
        issues.push({
          kind: "required-file",
          identity,
          message: `${identity} passed no test in required native test file ${file}`,
        });
      }
    }
  }
  return issues;
}

/**
 * Check decoded receipts against the four-leg engine roster for one run,
 * attempt and commit. The shared inventory reports missing, duplicate,
 * unexpected, stale and unsuccessful legs; the engine checks then apply to
 * every well-formed receipt of the current run and attempt.
 */
export function checkEngineInventory(
  context: EngineContext,
  receipts: readonly unknown[],
): EngineInventoryIssue[] {
  if (!COMMIT.test(context.commit)) {
    return [
      {
        kind: "malformed",
        identity: "run context",
        message: "The expected commit must be 40 lowercase hex characters",
      },
    ];
  }
  const issues: EngineInventoryIssue[] = checkPlatformInventory(
    context,
    receipts,
    ENGINE_ROSTER,
  );
  if (issues.some((issue) => issue.identity === "run context")) return issues;

  const current = receipts.filter(
    (receipt): receipt is EngineReceipt =>
      isEngineReceipt(receipt) &&
      receipt.run === context.run &&
      receipt.attempt === context.attempt &&
      ENGINE_IDENTITIES.some((identity) => sameLeg(receipt, identity)),
  );
  for (const receipt of current) issues.push(...legChecks(context, receipt));
  issues.push(
    ...requiredFileChecks(
      current.filter((receipt) => receipt.commit === context.commit),
    ),
  );
  return issues;
}

/** Read a download directory and check it, reporting a failed download too. */
export function checkEngineDownload(
  context: EngineContext,
  directory: string,
  outcome: string | undefined,
): { issues: EngineInventoryIssue[]; receipts: EngineReceipt[] } {
  const issues: EngineInventoryIssue[] = [];
  if (outcome !== "success") {
    issues.push({
      kind: "download",
      identity: "download",
      message: `The receipt download concluded ${outcome || "without an outcome"}`,
    });
  }
  const download = readReceiptDownload(directory, ENGINE_ROSTER);
  for (const message of download.errors)
    issues.push({ kind: "download", identity: "download", message });
  issues.push(...checkEngineInventory(context, download.receipts));
  return { issues, receipts: download.receipts.filter(isEngineReceipt) };
}

function cell(text: string): string {
  return text.replaceAll(/\s+/gu, " ").replaceAll("|", "\\|");
}

/** Render the inventory as a Markdown section for a GitHub Actions job summary. */
export function renderEngineInventory(
  receipts: readonly EngineReceipt[],
  issues: readonly EngineInventoryIssue[],
): string {
  const ordered = [...receipts].sort((a, b) => {
    const left = platformIdentityLabel(a);
    const right = platformIdentityLabel(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const lines = ["### Native eval engine", ""];
  if (ordered.length === 0) lines.push("No receipts were read.", "");
  else {
    lines.push(
      "| Leg | Run | Conclusion | OS | Arch | Executed | Passed | Failed | Skipped | Todo |",
      "| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: |",
    );
    for (const r of ordered) {
      lines.push(
        `| ${platformIdentityLabel(r)} | ${r.run}/${r.attempt} | ${r.conclusion} | ${cell(r.runnerOs)} | ${r.runnerArch} | ${r.executed} | ${r.passed} | ${r.failed} | ${r.skipped} | ${r.todo} |`,
      );
    }
    lines.push("");
  }
  const reasons = ordered.flatMap((r) =>
    Object.entries(r.skipReasons).map(
      ([reason, count]) =>
        `| ${platformIdentityLabel(r)} | ${cell(reason)} | ${count} |`,
    ),
  );
  if (reasons.length > 0) {
    lines.push("| Leg | Skip reason | Tests |", "| --- | --- | ---: |");
    lines.push(...reasons, "");
  }
  const errors = ordered.filter((r) => r.error !== "");
  if (errors.length > 0) {
    lines.push("| Leg | Error |", "| --- | --- |");
    for (const r of errors)
      lines.push(`| ${platformIdentityLabel(r)} | ${cell(r.error)} |`);
    lines.push("");
  }
  if (issues.length === 0) lines.push("All native eval engine legs passed.");
  else {
    lines.push("Failures:", "");
    for (const issue of issues) lines.push(`- ${cell(issue.message)}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Inputs the workflow gives the receipt writer. */
export interface EngineWriteOptions {
  summary: string;
  runner: string;
  run: string;
  attempt: string;
  commit: string;
  event: string;
  conclusion: string;
  output: string;
  /** The matrix shard as `<index>/<total>`, used only when the summary document is unreadable. */
  shard?: string;
}

interface SummaryDocument {
  ok: boolean;
  exitCode: number;
  shard: string | null;
  groups: { name: string; reported: boolean }[];
  executed: unknown;
  passed: unknown;
  failed: unknown;
  skipped: unknown;
  todo: unknown;
  skipReasons: unknown;
  files: unknown;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readSummary(
  file: string,
): { document: SummaryDocument } | { error: string } {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
    return { error: `the test summary document could not be read (${code})` };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { error: "the test summary document is not valid JSON" };
  }
  if (
    !isObject(value) ||
    value.schemaVersion !== 1 ||
    typeof value.ok !== "boolean" ||
    typeof value.exitCode !== "number" ||
    !(value.shard === null || typeof value.shard === "string") ||
    !Array.isArray(value.groups) ||
    !value.groups.every(
      (group) =>
        isObject(group) &&
        typeof group.name === "string" &&
        typeof group.reported === "boolean",
    )
  ) {
    return {
      error: "the test summary document does not match schema version 1",
    };
  }
  return { document: value as unknown as SummaryDocument };
}

/** Turn `<index>/3` into the receipt's decimal shard; any other total is rejected. */
function parseShard(value: string): string {
  const match = SHARD.exec(value);
  const index = Number(match?.[1]);
  if (
    !match ||
    Number(match[2]) !== ENGINE_SHARD_TOTAL ||
    index > ENGINE_SHARD_TOTAL
  ) {
    throw new Error(
      `shard ${value} is not <index>/${ENGINE_SHARD_TOTAL} with an index from 1 to ${ENGINE_SHARD_TOTAL}`,
    );
  }
  return match[1] ?? "";
}

function documentShard(runner: string, shard: string | null): string {
  if (shard !== null) return parseShard(shard);
  if (runner !== MAC_LABEL)
    throw new Error(`an unsharded summary is valid only for ${MAC_LABEL}`);
  return "";
}

/**
 * Build the receipt for one leg from its summary document. A missing or
 * unreadable document, a document that is not `ok`, and a group that left no
 * readable counts each make a failed receipt whose `error` says why, whatever
 * the test step concluded. Throws when the inputs cannot form a valid receipt.
 */
export function buildEngineReceipt(
  options: EngineWriteOptions,
  env: NodeJS.ProcessEnv,
): EngineReceipt {
  if (!STEP_OUTCOMES.has(options.conclusion)) {
    throw new Error(
      `Invalid native eval engine receipt: conclusion ${options.conclusion} is not a step outcome`,
    );
  }
  const read = readSummary(options.summary);
  const base = {
    run: options.run,
    attempt: options.attempt,
    suite: ENGINE_SUITE,
    os: options.runner,
    check: "",
    workspace: "",
    commit: options.commit,
    event: options.event,
    runnerOs: env.RUNNER_OS ?? "",
    runnerArch: (env.RUNNER_ARCH ?? "").toLowerCase(),
  };
  const empty = {
    executed: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    todo: 0,
    skipReasons: {},
    files: {},
  };

  if ("error" in read) {
    const shard = options.shard === undefined ? "" : parseShard(options.shard);
    return finish({
      ...base,
      shard,
      conclusion: "failure",
      ...empty,
      error: read.error,
    });
  }

  const { document } = read;
  const shard = documentShard(options.runner, document.shard);
  const problems: string[] = [];
  if (!document.ok)
    problems.push(`the test summary is not ok (exit ${document.exitCode})`);
  for (const group of document.groups) {
    if (!group.reported)
      problems.push(`the ${group.name} group left no readable counts`);
  }
  if (options.shard !== undefined && parseShard(options.shard) !== shard)
    problems.push(
      `the test summary reports shard ${document.shard}, expected ${options.shard}`,
    );
  const conclusion =
    problems.length > 0 && options.conclusion === "success"
      ? "failure"
      : options.conclusion;
  const receipt = {
    ...base,
    shard,
    conclusion,
    executed: document.executed,
    passed: document.passed,
    failed: document.failed,
    skipped: document.skipped,
    todo: document.todo,
    skipReasons: document.skipReasons,
    files: document.files,
    error: problems.join("; "),
  };
  if (isEngineReceipt(receipt)) return receipt;
  // Reject bad inputs first, so that only counts the validator rejects are
  // blamed on the summary.
  finish({ ...base, shard, conclusion, ...empty, error: "" });
  return finish({
    ...base,
    shard,
    conclusion: "failure",
    ...empty,
    error: "the test summary document has malformed counts",
  });
}

function finish(receipt: EngineReceipt): EngineReceipt {
  if (!isEngineReceipt(receipt)) {
    throw new Error(
      "Invalid native eval engine receipt: check the run, attempt, commit, event, conclusion, runner label, RUNNER_OS and RUNNER_ARCH",
    );
  }
  return receipt;
}

/** Write the receipt to `<output>/receipt.json` and the artifact name to GITHUB_OUTPUT. */
export function writeEngineReceipt(
  options: EngineWriteOptions,
  env: NodeJS.ProcessEnv,
): string {
  if (!env.GITHUB_OUTPUT) throw new Error("GITHUB_OUTPUT is not set");
  const receipt = buildEngineReceipt(options, env);
  const name = engineArtifactName(receipt);
  mkdirSync(options.output, { recursive: true });
  writeFileSync(
    join(options.output, PLATFORM_RECEIPT_FILE),
    `${JSON.stringify(receipt)}\n`,
  );
  appendFileSync(env.GITHUB_OUTPUT, `artifact=${name}\n`);
  return name;
}

const USAGE = `Usage:
  ci-evals-native.ts write --summary <path> --runner <label> --run <id> --attempt <n> --commit <sha> --event <name> --conclusion <outcome> --output <directory> [--shard <index>/<total>]
  ci-evals-native.ts check --directory <path> --run <id> --attempt <n> --commit <sha> --download-outcome <outcome>`;

const WRITE_REQUIRED = [
  "summary",
  "runner",
  "run",
  "attempt",
  "commit",
  "event",
  "conclusion",
  "output",
] as const;
const CHECK_REQUIRED = [
  "directory",
  "run",
  "attempt",
  "commit",
  "download-outcome",
] as const;

function options(
  argv: readonly string[],
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, string> {
  const { values } = parseArgs({
    args: [...argv],
    options: Object.fromEntries(
      [...required, ...optional].map((name) => [name, { type: "string" }]),
    ),
    strict: true,
    allowPositionals: false,
  });
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(values)) {
    if (typeof value === "string") result[name] = value;
  }
  const missing = required.filter((name) => result[name] === undefined);
  if (missing.length > 0)
    throw new Error(`missing ${missing.map((name) => `--${name}`).join(", ")}`);
  return result;
}

/** Run the `write` or `check` command and return the process exit code. */
export function main(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): number {
  const [command, ...rest] = argv;
  let values: Record<string, string>;
  try {
    if (command === "write") values = options(rest, WRITE_REQUIRED, ["shard"]);
    else if (command === "check") values = options(rest, CHECK_REQUIRED);
    else throw new Error(`unknown command ${command ?? "(none)"}`);
  } catch (error) {
    console.error(`ci-evals-native: ${(error as Error).message}\n${USAGE}`);
    return 2;
  }

  if (command === "write") {
    try {
      const name = writeEngineReceipt(
        {
          summary: values.summary ?? "",
          runner: values.runner ?? "",
          run: values.run ?? "",
          attempt: values.attempt ?? "",
          commit: values.commit ?? "",
          event: values.event ?? "",
          conclusion: values.conclusion ?? "",
          output: values.output ?? "",
          shard: values.shard,
        },
        env,
      );
      process.stdout.write(`ci-evals-native: wrote ${name}\n`);
      return 0;
    } catch (error) {
      console.error(`ci-evals-native: ${(error as Error).message}`);
      return 1;
    }
  }

  const { issues, receipts } = checkEngineDownload(
    {
      run: values.run ?? "",
      attempt: values.attempt ?? "",
      commit: values.commit ?? "",
    },
    values.directory ?? "",
    values["download-outcome"],
  );
  const markdown = renderEngineInventory(receipts, issues);
  process.stdout.write(markdown);
  if (env.GITHUB_STEP_SUMMARY)
    appendFileSync(env.GITHUB_STEP_SUMMARY, markdown);
  for (const issue of issues)
    console.error(`ci-evals-native: ${issue.message}`);
  return issues.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
