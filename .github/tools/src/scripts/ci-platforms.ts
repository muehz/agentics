/**
 * CI receipt contracts and the inventory check that compares receipts with a roster.
 *
 * The weekly platform receipt, its validator and its roster are the defaults.
 * The native eval-engine receipt is a second contract: its type and validator
 * live here, and its roster, writer and engine-only checks live in
 * `ci-evals-native.ts`, which passes them to the shared inventory and download
 * checks. This module and its local dependencies run without npm packages before
 * `npm ci`.
 */

import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { weeklyFuzzPassed } from "./ci-fuzz.ts";

/** Decimal strings preserve GitHub run identities without numeric conversion. */
export interface PlatformRun {
  run: string;
  attempt: string;
}

/** Matrix coordinates use the workflow labels and empty strings for unused fields. */
export interface PlatformIdentity {
  suite: string;
  os: string;
  check: string;
  workspace: string;
  shard: string;
}

/** Flat JSON record written once per completed matrix leg or native job. */
export interface PlatformReceipt extends PlatformRun, PlatformIdentity {
  conclusion: string;
}

/** Named errors that prevent the current run's platform inventory from passing. */
export interface PlatformInventoryIssue {
  kind:
    | "missing"
    | "unexpected"
    | "wrong-run"
    | "wrong-attempt"
    | "failed"
    | "skipped"
    | "duplicate"
    | "malformed";
  identity: string;
  message: string;
}

/** Test counts for one test file, as the test launcher's summary document records them. */
export interface EngineFileCounts {
  passed: number;
  failed: number;
  skipped: number;
}

/**
 * Flat JSON record written once per native eval-engine leg. `runnerOs` and
 * `runnerArch` are what the runner reported, `files` is keyed as the test
 * launcher's summary document keys it, and `error` is empty unless the writer
 * could not trust the summary document.
 */
export interface EngineReceipt extends PlatformReceipt {
  commit: string;
  event: string;
  runnerOs: string;
  runnerArch: string;
  executed: number;
  passed: number;
  failed: number;
  skipped: number;
  todo: number;
  skipReasons: Record<string, number>;
  files: Record<string, EngineFileCounts>;
  error: string;
}

/** Words that name a roster's legs, receipts and artifacts in inventory errors. */
export interface RosterWording {
  /** Names one receipt, as in "Malformed platform receipt for ...". */
  receipt: string;
  /** Names one leg, as in "Missing weekly platform receipt for ...". */
  leg: string;
  /** Names one downloaded artifact, as in "Wrong platform artifact name for ...". */
  artifact: string;
  /** Prefixes the `-download` and `-directory` error codes. */
  code: string;
}

/** The identities, receipt contract and artifact naming that one inventory checks. */
export interface ReceiptRoster {
  identities: readonly PlatformIdentity[];
  isReceipt(value: unknown): value is PlatformReceipt;
  artifactName(receipt: PlatformReceipt): string;
  wording: RosterWording;
}

/** Required filename for the single regular file in each unmerged platform artifact. */
export const PLATFORM_RECEIPT_FILE = "receipt.json";

const WEEKLY_IDENTITIES: readonly PlatformIdentity[] = [
  {
    suite: "go",
    os: "ubuntu-latest",
    check: "tests",
    workspace: "",
    shard: "",
  },
  { suite: "go", os: "ubuntu-latest", check: "race", workspace: "", shard: "" },
  { suite: "go", os: "ubuntu-latest", check: "fuzz", workspace: "", shard: "" },
  { suite: "go", os: "xcode-27", check: "tests", workspace: "", shard: "" },
  {
    suite: "go",
    os: "windows-latest",
    check: "tests",
    workspace: "",
    shard: "",
  },
  {
    suite: "ts",
    os: "ubuntu-latest",
    check: "",
    workspace: "ts-tools",
    shard: "1",
  },
  {
    suite: "ts",
    os: "ubuntu-latest",
    check: "",
    workspace: "ts-tools",
    shard: "2",
  },
  {
    suite: "ts",
    os: "ubuntu-latest",
    check: "",
    workspace: "ts-tools",
    shard: "3",
  },
  {
    suite: "ts",
    os: "xcode-27",
    check: "",
    workspace: "ts-tools",
    shard: "1",
  },
  {
    suite: "ts",
    os: "xcode-27",
    check: "",
    workspace: "ts-tools",
    shard: "2",
  },
  {
    suite: "ts",
    os: "xcode-27",
    check: "",
    workspace: "ts-tools",
    shard: "3",
  },
  {
    suite: "ts",
    os: "windows-latest",
    check: "",
    workspace: "ts-tools",
    shard: "1",
  },
  {
    suite: "ts",
    os: "windows-latest",
    check: "",
    workspace: "ts-tools",
    shard: "2",
  },
  {
    suite: "ts",
    os: "windows-latest",
    check: "",
    workspace: "ts-tools",
    shard: "3",
  },
  {
    suite: "dispatch",
    os: "windows-latest",
    check: "",
    workspace: "",
    shard: "",
  },
  { suite: "smoke", os: "macos-15-intel", check: "", workspace: "", shard: "" },
  { suite: "smoke", os: "windows-11-arm", check: "", workspace: "", shard: "" },
];

const IDENTITY_FIELDS = ["suite", "os", "check", "workspace", "shard"] as const;
const RECEIPT_FIELDS = [
  "run",
  "attempt",
  ...IDENTITY_FIELDS,
  "conclusion",
] as const;
const DECIMAL = /^[1-9][0-9]*$/u;
const LABEL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const CONCLUSIONS = new Set(["success", "failure", "cancelled", "skipped"]);

const ENGINE_FIELDS = [
  ...RECEIPT_FIELDS,
  "commit",
  "event",
  "runnerOs",
  "runnerArch",
  "executed",
  "passed",
  "failed",
  "skipped",
  "todo",
  "skipReasons",
  "files",
  "error",
] as const;
const FILE_COUNT_FIELDS = ["passed", "failed", "skipped"] as const;
const COMMIT = /^[0-9a-f]{40}$/u;
const EVENT = /^[a-z]+(?:_[a-z]+)*$/u;
const RUNNER_OS = /^[A-Za-z0-9]+$/u;
const RUNNER_ARCH = /^[a-z0-9]+$/u;

/** Key that distinguishes every identity field, including empty ones. */
export function platformIdentityKey(identity: PlatformIdentity): string {
  return IDENTITY_FIELDS.map((field) => identity[field]).join("/");
}

/** Readable leg name made of the identity's non-empty fields. */
export function platformIdentityLabel(identity: PlatformIdentity): string {
  return IDENTITY_FIELDS.map((field) => identity[field])
    .filter(Boolean)
    .join("/");
}

function expectedLegs(roster: ReceiptRoster): Map<string, string> {
  return new Map(
    roster.identities.map((identity) => [
      platformIdentityKey(identity),
      platformIdentityLabel(identity),
    ]),
  );
}

/** Name the artifact for a workflow identity and attempt using shell-friendly fields. */
export function platformArtifactName({
  run,
  attempt,
  suite,
  os,
  check,
  workspace,
  shard,
}: PlatformRun & PlatformIdentity): string {
  return `ci-platform-${run}-${attempt}-${suite}-${os}-${check || workspace || "run"}${shard ? `-${shard}` : ""}`;
}

function isDecimal(value: unknown): value is string {
  return typeof value === "string" && DECIMAL.test(value);
}

function isLabel(value: unknown): value is string {
  return typeof value === "string" && LABEL.test(value);
}

function isIdentity(
  value: Record<string, unknown>,
): value is PlatformIdentity & Record<string, unknown> {
  return (
    IDENTITY_FIELDS.every((field) => Object.hasOwn(value, field)) &&
    isLabel(value.suite) &&
    isLabel(value.os) &&
    (value.check === "" || isLabel(value.check)) &&
    (value.workspace === "" || isLabel(value.workspace)) &&
    (value.shard === "" || isDecimal(value.shard))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Validate decoded JSON before a receipt can count toward the weekly inventory. */
export function isPlatformReceipt(value: unknown): value is PlatformReceipt {
  return (
    isRecord(value) &&
    Object.keys(value).length === RECEIPT_FIELDS.length &&
    RECEIPT_FIELDS.every((field) => Object.hasOwn(value, field)) &&
    isIdentity(value) &&
    isDecimal(value.run) &&
    isDecimal(value.attempt) &&
    typeof value.conclusion === "string" &&
    CONCLUSIONS.has(value.conclusion)
  );
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isCountRecord(value: unknown): value is Record<string, number> {
  return (
    isRecord(value) &&
    Object.entries(value).every(([key, count]) => key !== "" && isCount(count))
  );
}

function isFileCounts(value: unknown): value is EngineFileCounts {
  return (
    isRecord(value) &&
    Object.keys(value).length === FILE_COUNT_FIELDS.length &&
    FILE_COUNT_FIELDS.every(
      (field) => Object.hasOwn(value, field) && isCount(value[field]),
    )
  );
}

function matches(pattern: RegExp, value: unknown): value is string {
  return typeof value === "string" && pattern.test(value);
}

/**
 * Validate decoded JSON before a native eval-engine receipt can count toward
 * its inventory. A commit that is not 40 lowercase hex characters makes the
 * receipt malformed, and the totals must agree: executed is passed plus failed.
 */
export function isEngineReceipt(value: unknown): value is EngineReceipt {
  return (
    isRecord(value) &&
    Object.keys(value).length === ENGINE_FIELDS.length &&
    ENGINE_FIELDS.every((field) => Object.hasOwn(value, field)) &&
    isIdentity(value) &&
    isDecimal(value.run) &&
    isDecimal(value.attempt) &&
    typeof value.conclusion === "string" &&
    CONCLUSIONS.has(value.conclusion) &&
    matches(COMMIT, value.commit) &&
    matches(EVENT, value.event) &&
    matches(RUNNER_OS, value.runnerOs) &&
    matches(RUNNER_ARCH, value.runnerArch) &&
    isCount(value.executed) &&
    isCount(value.passed) &&
    isCount(value.failed) &&
    isCount(value.skipped) &&
    isCount(value.todo) &&
    value.executed === value.passed + value.failed &&
    isCountRecord(value.skipReasons) &&
    isRecord(value.files) &&
    Object.entries(value.files).every(
      ([file, counts]) => file !== "" && isFileCounts(counts),
    ) &&
    typeof value.error === "string"
  );
}

/** The 13-leg weekly platform roster, which the inventory checks by default. */
export const WEEKLY_PLATFORM_ROSTER: ReceiptRoster = {
  identities: WEEKLY_IDENTITIES,
  isReceipt: isPlatformReceipt,
  artifactName: platformArtifactName,
  wording: {
    receipt: "platform receipt",
    leg: "weekly platform",
    artifact: "platform artifact",
    code: "platform",
  },
};

const SUITE_RUNNER_OS: Readonly<Record<string, string>> = {
  "ubuntu-latest": "Linux",
  "xcode-27": "macOS",
  "windows-latest": "Windows",
};

function suiteConclusion(
  identity: PlatformIdentity,
  env: NodeJS.ProcessEnv,
): string {
  const runnerOs = env.RUNNER_OS ?? "";
  if (SUITE_RUNNER_OS[identity.os] !== runnerOs) return "failure";
  const linux = runnerOs === "Linux";
  const goCounts: Readonly<Record<string, number>> = {
    tests: linux ? 3 : 2,
    race: 1,
    fuzz: 1,
  };
  // Only the first Linux TypeScript shard also typechecks and checks the area boundaries.
  const required =
    identity.suite === "ts"
      ? linux && identity.shard === "1"
        ? 3
        : 1
      : goCounts[identity.check];
  const steps = (env.AGX_PLATFORM_OUTCOMES ?? "").split("|");
  if (steps.includes("failure")) return "failure";
  if (steps.includes("cancelled")) return "cancelled";
  if (
    steps.length !== required ||
    steps.some((outcome) => outcome !== "success")
  )
    return "skipped";
  if (
    identity.suite === "go" &&
    identity.check === "fuzz" &&
    !weeklyFuzzPassed(env.AGX_FUZZ_INVENTORY ?? "", env.AGX_FUZZ_RESULTS ?? "")
  )
    return "failure";
  return "success";
}

function writeReceipt(env: NodeJS.ProcessEnv): void {
  const identity: PlatformIdentity = {
    suite: env.AGX_PLATFORM_SUITE ?? "",
    os: env.AGX_PLATFORM_OS ?? "",
    check: env.AGX_PLATFORM_CHECK ?? "",
    workspace: env.AGX_PLATFORM_WORKSPACE ?? "",
    shard: env.AGX_PLATFORM_SHARD ?? "",
  };
  const receipt: PlatformReceipt = {
    run: env.GITHUB_RUN_ID ?? "",
    attempt: env.GITHUB_RUN_ATTEMPT ?? "",
    ...identity,
    conclusion: suiteConclusion(identity, env),
  };
  if (!isPlatformReceipt(receipt) || !env.RUNNER_TEMP || !env.GITHUB_OUTPUT) {
    throw new Error("Invalid platform receipt or missing runner output paths");
  }
  const directory = join(env.RUNNER_TEMP, "ci-platform");
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, PLATFORM_RECEIPT_FILE),
    JSON.stringify(receipt) + "\n",
  );
  appendFileSync(
    env.GITHUB_OUTPUT,
    `artifact=${platformArtifactName(receipt)}\n`,
  );
}

/**
 * Check decoded receipts against an independent roster for one run and
 * attempt. The roster supplies the expected identities, the receipt validator
 * and the words in each message; the weekly platform roster is the default.
 */
export function checkPlatformInventory(
  run: PlatformRun,
  receipts: readonly unknown[],
  roster: ReceiptRoster = WEEKLY_PLATFORM_ROSTER,
): PlatformInventoryIssue[] {
  if (!isDecimal(run.run) || !isDecimal(run.attempt)) {
    return [
      {
        kind: "malformed",
        identity: "run context",
        message:
          "The expected run and attempt must be positive decimal strings",
      },
    ];
  }

  const { wording } = roster;
  const legs = expectedLegs(roster);
  const issues: PlatformInventoryIssue[] = [];
  const seen = new Set<string>();
  for (const [index, receipt] of receipts.entries()) {
    if (!roster.isReceipt(receipt)) {
      const position = `receipt ${index + 1}`;
      const identity =
        isRecord(receipt) && isIdentity(receipt)
          ? platformIdentityLabel(receipt)
          : position;
      issues.push({
        kind: "malformed",
        identity,
        message: `Malformed ${wording.receipt} for ${identity} (entry ${index + 1})`,
      });
      continue;
    }

    const key = platformIdentityKey(receipt);
    const identity = platformIdentityLabel(receipt);
    const expected = legs.has(key);
    const sameRun = receipt.run === run.run;
    const sameAttempt = receipt.attempt === run.attempt;
    if (!expected) {
      issues.push({
        kind: "unexpected",
        identity,
        message: `Unexpected ${wording.leg} ${identity}`,
      });
    }
    if (!sameRun) {
      issues.push({
        kind: "wrong-run",
        identity,
        message: `${identity} belongs to run ${receipt.run}, expected ${run.run}`,
      });
    }
    if (!sameAttempt) {
      issues.push({
        kind: "wrong-attempt",
        identity,
        message: `${identity} belongs to attempt ${receipt.attempt}, expected ${run.attempt}`,
      });
    }
    if (!expected || !sameRun || !sameAttempt) continue;

    if (seen.has(key)) {
      issues.push({
        kind: "duplicate",
        identity,
        message: `Duplicate ${wording.leg} receipt for ${identity}`,
      });
    }
    seen.add(key);
    if (receipt.conclusion !== "success") {
      const kind = receipt.conclusion === "skipped" ? "skipped" : "failed";
      issues.push({
        kind,
        identity,
        message: `${identity} concluded ${receipt.conclusion}`,
      });
    }
  }

  for (const [key, identity] of legs) {
    if (!seen.has(key)) {
      issues.push({
        kind: "missing",
        identity,
        message: `Missing ${wording.leg} receipt for ${identity}`,
      });
    }
  }
  return issues;
}

/**
 * Read one unmerged download directory per receipt. Errors name artifacts that
 * hold anything but a single receipt file, valid receipts stored under another
 * leg's artifact name, and an unreadable directory. Every decoded receipt is
 * returned, so the inventory can still name a duplicate or a stale attempt.
 */
export function readReceiptDownload(
  directory: string,
  roster: ReceiptRoster = WEEKLY_PLATFORM_ROSTER,
): { errors: string[]; receipts: unknown[] } {
  const { wording } = roster;
  const errors: string[] = [];
  const receipts: unknown[] = [];
  try {
    const artifacts = readdirSync(directory, { withFileTypes: true });
    for (const [index, artifact] of artifacts.entries()) {
      const folder = join(directory, artifact.name);
      let receipt: unknown;
      try {
        if (!artifact.isDirectory()) throw new Error();
        const files = readdirSync(folder, { withFileTypes: true });
        if (
          files.length !== 1 ||
          files[0]?.name !== PLATFORM_RECEIPT_FILE ||
          !files[0].isFile()
        )
          throw new Error();
        receipt = JSON.parse(
          readFileSync(join(folder, PLATFORM_RECEIPT_FILE), "utf8"),
        );
      } catch {
        errors.push(`Malformed ${wording.artifact} (entry ${index + 1})`);
        continue;
      }
      if (
        roster.isReceipt(receipt) &&
        artifact.name !== roster.artifactName(receipt)
      ) {
        errors.push(
          `Wrong ${wording.artifact} name for ${platformIdentityLabel(receipt)}`,
        );
      }
      // Even a misnamed receipt can explain a duplicate or stale attempt.
      receipts.push(receipt);
    }
  } catch {
    errors.push(`${wording.code}-directory`);
  }
  return { errors, receipts };
}

/** Verify one unmerged download directory per receipt, including partial downloads. */
export function checkPlatformDownload(
  run: PlatformRun,
  directory: string,
  outcome: string | undefined,
  roster: ReceiptRoster = WEEKLY_PLATFORM_ROSTER,
): { errors: string[]; verified: string[] } {
  const errors: string[] = [];
  if (outcome !== "success") errors.push(`${roster.wording.code}-download`);
  const download = readReceiptDownload(directory, roster);
  errors.push(...download.errors);
  for (const issue of checkPlatformInventory(run, download.receipts, roster))
    errors.push(issue.message);
  return {
    errors,
    verified: errors.length ? [] : [...expectedLegs(roster).values()],
  };
}

if (import.meta.main) {
  if (process.argv[2] === "write") writeReceipt(process.env);
  else {
    console.error("Usage: ci-platforms.ts write");
    process.exitCode = 2;
  }
}
