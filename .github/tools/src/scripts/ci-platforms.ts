/** Weekly platform receipt contract shared by the CI producers and inventory check. */

import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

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
  { suite: "ts", os: "xcode-27", check: "", workspace: "ts-tools", shard: "1" },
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

function identityKey(identity: PlatformIdentity): string {
  return IDENTITY_FIELDS.map((field) => identity[field]).join("/");
}

function identityLabel(identity: PlatformIdentity): string {
  return IDENTITY_FIELDS.map((field) => identity[field])
    .filter(Boolean)
    .join("/");
}

const EXPECTED = new Map(
  WEEKLY_IDENTITIES.map((identity) => [
    identityKey(identity),
    identityLabel(identity),
  ]),
);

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

const SUITE_RUNNER_OS: Readonly<Record<string, string>> = {
  "ubuntu-latest": "Linux",
  "xcode-27": "macOS",
  "windows-latest": "Windows",
};

function suiteConclusion(
  identity: PlatformIdentity,
  runnerOs: string,
  outcomes: string,
): string {
  if (SUITE_RUNNER_OS[identity.os] !== runnerOs) return "failure";
  const linux = runnerOs === "Linux";
  const goCounts: Readonly<Record<string, number>> = {
    tests: linux ? 3 : 2,
    race: 1,
    fuzz: 2,
  };
  const required =
    identity.suite === "ts" ? (linux ? 3 : 1) : goCounts[identity.check];
  const steps = outcomes.split("|");
  if (steps.includes("failure")) return "failure";
  if (steps.includes("cancelled")) return "cancelled";
  return steps.length === required &&
    steps.every((outcome) => outcome === "success")
    ? "success"
    : "skipped";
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
    conclusion: suiteConclusion(
      identity,
      env.RUNNER_OS ?? "",
      env.AGX_PLATFORM_OUTCOMES ?? "",
    ),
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

/** Check decoded receipts against the independent weekly roster for one run and attempt. */
export function checkPlatformInventory(
  run: PlatformRun,
  receipts: readonly unknown[],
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

  const issues: PlatformInventoryIssue[] = [];
  const seen = new Set<string>();
  for (const [index, receipt] of receipts.entries()) {
    if (!isPlatformReceipt(receipt)) {
      const position = `receipt ${index + 1}`;
      const identity =
        isRecord(receipt) && isIdentity(receipt)
          ? identityLabel(receipt)
          : position;
      issues.push({
        kind: "malformed",
        identity,
        message: `Malformed platform receipt for ${identity} (entry ${index + 1})`,
      });
      continue;
    }

    const key = identityKey(receipt);
    const identity = identityLabel(receipt);
    const expected = EXPECTED.has(key);
    const sameRun = receipt.run === run.run;
    const sameAttempt = receipt.attempt === run.attempt;
    if (!expected) {
      issues.push({
        kind: "unexpected",
        identity,
        message: `Unexpected weekly platform ${identity}`,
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
        message: `Duplicate weekly platform receipt for ${identity}`,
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

  for (const [key, identity] of EXPECTED) {
    if (!seen.has(key)) {
      issues.push({
        kind: "missing",
        identity,
        message: `Missing weekly platform receipt for ${identity}`,
      });
    }
  }
  return issues;
}

/** Verify one unmerged download directory per receipt, including partial downloads. */
export function checkPlatformDownload(
  run: PlatformRun,
  directory: string,
  outcome: string | undefined,
): { errors: string[]; verified: string[] } {
  const errors: string[] = [];
  if (outcome !== "success") errors.push("platform-download");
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
        errors.push(`Malformed platform artifact (entry ${index + 1})`);
        continue;
      }
      if (
        isPlatformReceipt(receipt) &&
        artifact.name !== platformArtifactName(receipt)
      ) {
        errors.push(
          `Wrong platform artifact name for ${identityLabel(receipt)}`,
        );
      }
      // Even a misnamed receipt can explain a duplicate or stale attempt.
      receipts.push(receipt);
    }
  } catch {
    errors.push("platform-directory");
  }
  for (const issue of checkPlatformInventory(run, receipts))
    errors.push(issue.message);
  return { errors, verified: errors.length ? [] : [...EXPECTED.values()] };
}

if (import.meta.main) {
  if (process.argv[2] === "write") writeReceipt(process.env);
  else {
    console.error("Usage: ci-platforms.ts write");
    process.exitCode = 2;
  }
}
