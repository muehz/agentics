// Discover, schedule and account for Go fuzz searches in the validate workflow.
// The Go job has no npm install. Keep discovery independent of the scheduler and runner.
import {
  spawnSync,
  type SpawnSyncOptionsWithStringEncoding,
  type SpawnSyncReturns,
} from "node:child_process";
import { appendFileSync } from "node:fs";
import { captureCorpus, collectCrashers } from "./ci-crashers.ts";

/** A Go fuzz function and its slash-separated directory relative to hooks/go. */
export interface FuzzTarget {
  readonly packagePath: string;
  readonly name: string;
}

/** Configured active search time, excluding compilation and startup. */
export interface FuzzShare extends FuzzTarget {
  readonly milliseconds: number;
}

const modulePath = "github.com/muehz/agentics/hooks/go";
const secretMarker = "AGX_SYNTH_SECRET_MARKER_7F3A9C";
// This floor detects deleted or moved targets. Newly listed targets also participate.
const required = [
  "cmd/hook/FuzzGroupedPreTool",
  "internal/argv/FuzzReadGit",
  "internal/argv/FuzzScan",
  "internal/contract/FuzzJSONCodecParity",
  "internal/flow/FuzzFlowRows",
  "internal/pathshape/FuzzPathShape",
  "internal/provider/FuzzNormalize",
  "internal/settings/FuzzSettings",
  "internal/shellwords/FuzzParse",
  "internal/toolcall/FuzzCall",
];

/** Stable package-qualified identity used across listing, scheduling and results. */
export function fuzzKey({ packagePath, name }: FuzzTarget): string {
  return packagePath + "/" + name;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function ordered(targets: readonly FuzzTarget[]): FuzzTarget[] {
  if (!targets.length) throw new Error("Empty fuzz inventory");
  const seen = new Set<string>();
  for (const target of targets) {
    if (
      typeof target.packagePath !== "string" ||
      typeof target.name !== "string" ||
      fuzzKey(target).includes(secretMarker) ||
      !/^(?:\.|[\w-][\w.-]*(?:\/[\w-][\w.-]*)*)$/.test(target.packagePath) ||
      !/^Fuzz(?!\p{Ll})[\p{L}\p{Nd}_]*$/u.test(target.name)
    )
      throw new Error("Invalid Go fuzz identity");
    const key = fuzzKey(target);
    if (seen.has(key)) throw new Error("Duplicate fuzz target: " + key);
    seen.add(key);
  }
  return targets.toSorted(
    (a, b) => compare(a.packagePath, b.packagePath) || compare(a.name, b.name),
  );
}

/** Parse Go's package-tagged JSON lines without copying raw process output into errors. */
export function parseFuzzListing(stdout: string): FuzzTarget[] {
  const targets: FuzzTarget[] = [];
  const passed = new Set<string>();
  for (const line of stdout.split(/\r?\n/)) {
    if (!line) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      throw new Error("Malformed Go fuzz listing");
    }
    const pkg = event?.Package;
    if (
      typeof pkg !== "string" ||
      !(pkg === modulePath || pkg.startsWith(modulePath + "/")) ||
      event.Test !== undefined
    )
      throw new Error("Unexpected Go fuzz listing event");
    if (event.Action === "pass") passed.add(pkg);
    else if (event.Action === "output" && typeof event.Output === "string") {
      if (event.Output.startsWith("Fuzz")) {
        targets.push({
          packagePath:
            pkg === modulePath ? "." : pkg.slice(modulePath.length + 1),
          name: event.Output.replace(/\r?\n$/, ""),
        });
      }
    } else if (event.Action !== "start" && event.Action !== "skip")
      throw new Error("Unexpected Go fuzz listing event");
  }
  const inventory = ordered(targets);
  for (const { packagePath } of inventory) {
    if (
      !passed.has(
        packagePath === "." ? modulePath : modulePath + "/" + packagePath,
      )
    )
      throw new Error("Incomplete Go fuzz listing");
  }
  checkRequiredTargets(inventory);
  return inventory;
}

function checkRequiredTargets(inventory: readonly FuzzTarget[]) {
  const keys = new Set(inventory.map(fuzzKey));
  for (const key of required)
    if (!keys.has(key)) throw new Error("Missing required fuzz target: " + key);
}

/** List all hooks packages without running seed tests or starting active search. */
export function discoverFuzzTargets(
  repoRoot: string,
  launch: Launch = spawnSync,
): FuzzTarget[] {
  const result = launch(
    "go",
    ["test", "-C", "hooks/go", "-json", "-count=1", "-list", "^Fuzz", "./..."],
    {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (result.error || result.status !== 0)
    throw new Error("Go fuzz listing failed");
  return parseFuzzListing(result.stdout);
}

/** Only the weekly GitHub schedule gets the longer search budget. */
export function fuzzBudgetMs(eventName: string): number {
  return eventName === "schedule" ? 600_000 : 60_000;
}

/** Give leftover whole milliseconds to the first targets in package and function order. */
export function allocateFuzzShares(
  targets: readonly FuzzTarget[],
  budgetMs: number,
): FuzzShare[] {
  const inventory = ordered(targets);
  if (!Number.isSafeInteger(budgetMs) || budgetMs < inventory.length)
    throw new Error("Expected at least one whole millisecond per fuzz target");
  const share = Math.floor(budgetMs / inventory.length);
  const remainder = budgetMs % inventory.length;
  return inventory.map(({ packagePath, name }, index) => ({
    packagePath,
    name,
    milliseconds: share + (index < remainder ? 1 : 0),
  }));
}

/** Check an actual schedule against independent discovery before launching any searches. */
export function verifyFuzzSchedule(
  discovered: readonly FuzzTarget[],
  scheduled: readonly FuzzShare[],
  budgetMs: number,
): void {
  const expected = allocateFuzzShares(discovered, budgetMs);
  if (scheduled.length !== expected.length)
    throw new Error("Fuzz schedule count differs from discovery");
  for (const [index, target] of expected.entries()) {
    const actual = scheduled[index];
    if (
      !actual ||
      actual.packagePath !== target.packagePath ||
      actual.name !== target.name
    )
      throw new Error("Expected scheduled fuzz target: " + fuzzKey(target));
    if (actual.milliseconds !== target.milliseconds)
      throw new Error("Incorrect fuzz share: " + fuzzKey(target));
  }
}

interface FuzzOutcome extends FuzzShare {
  readonly outcome: "success" | "failure" | "skipped" | "incomplete";
  readonly exitCode: number | null;
  /** Withhold publication for the entire run if any process exposed the synthetic marker. */
  readonly unsafeLog: boolean;
}

type Launch = (
  command: string,
  args: string[],
  options: SpawnSyncOptionsWithStringEncoding & { cwd: string },
) => Pick<SpawnSyncReturns<string>, "status" | "stdout" | "stderr" | "error">;

/** Process timings in milliseconds. Build includes Go command setup through package start. */
export interface FuzzResult extends FuzzOutcome {
  readonly buildMs: number | null;
  /** Package start to the named target's run event. */
  readonly startupMs: number | null;
  readonly elapsedMs: number;
  /** Go's reported ID is a candidate only. Collection must check the file independently. */
  readonly corpusId: string | null;
  /** Replay the reported crash, or the target's seeds when there is no crash ID. */
  readonly replay: string;
}

const progressLine =
  /^fuzz: elapsed: (?:\d+h)?(?:\d+m)?\d+s, execs: [1-9]\d* \(\d+\/sec\)(?:, new interesting: \d+ \(total: \d+\))?\r?\n?$/;
const crashLine =
  /^[ \t]*Failing input written to testdata\/fuzz\/([^/]+)\/([a-f0-9]{16})\r?\n?$/;

// Go exits zero when the selector matched nothing. A run/pass pair alone could
// also describe a seed-only run, so require the coordinator's execution count.
function readSearch(
  { packagePath, name }: FuzzShare,
  stdout: string,
  started: number,
) {
  const pkg = packagePath === "." ? modulePath : modulePath + "/" + packagePath;
  let phase: "start" | "run" | "running" | "finished" | "done" = "start";
  let packageStart: number | null = null;
  let startupMs: number | null = null;
  let crash: string | null = null;
  // test2json can split long output across events in the middle of a marker.
  let output = "";
  let searched = false;
  let outcome: FuzzResult["outcome"] = "incomplete";
  for (const line of stdout.replace(/\r?\n$/, "").split(/\r?\n/)) {
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line);
    } catch {
      phase = "start";
      break;
    }
    if (event?.Package !== pkg || phase === "done") {
      phase = "start";
      break;
    }
    const { Action, Test, Time, Output, OutputType } = event;
    if (Action === "output") {
      if (
        phase === "start" ||
        Test !== (phase === "running" ? name : undefined) ||
        typeof Output !== "string"
      )
        break;
      output += Output;
      if (phase !== "running" || OutputType !== undefined) continue;
      if (Output.includes("Failing input written to")) {
        const match = crashLine.exec(Output.replaceAll("\\", "/"));
        if (crash !== null || match?.[1] !== name) break;
        crash = match[2]!;
      }
      if (progressLine.test(Output)) searched = true;
      continue;
    }
    const time = typeof Time === "string" ? Date.parse(Time) : NaN;
    if (
      Output !== undefined ||
      OutputType !== undefined ||
      !Number.isFinite(time)
    )
      break;
    if (phase === "start" && Action === "start" && Test === undefined) {
      packageStart = time;
      phase = "run";
    } else if (phase === "run" && Action === "run" && Test === name) {
      startupMs = Math.max(0, time - packageStart!);
      phase = "running";
    } else if (phase === "running" && Test === name) {
      if (Action === "pass" && searched && crash === null) outcome = "success";
      else if (Action === "skip") outcome = "skipped";
      else if (Action === "fail") outcome = "failure";
      else break;
      phase = "finished";
    } else if (
      phase === "finished" &&
      Test === undefined &&
      Action === (outcome === "failure" ? "fail" : "pass")
    ) {
      phase = "done";
    } else break;
  }
  if (phase !== "done") outcome = "incomplete";
  return {
    outcome,
    buildMs: packageStart === null ? null : Math.max(0, packageStart - started),
    startupMs,
    corpusId: outcome === "failure" ? crash : null,
    unsafeLog: stdout.includes(secretMarker) || output.includes(secretMarker),
  };
}

function executeSearch(
  repoRoot: string,
  share: FuzzShare,
  launch: Launch,
): FuzzResult {
  const { packagePath, name, milliseconds } = share;
  const path = packagePath === "." ? "." : "./" + packagePath;
  const args = [
    "test",
    "-C",
    "hooks/go",
    "-json",
    "-count=1",
    "-run",
    "^$",
    "-fuzz",
    "^" + name + "$",
    "-fuzztime=" + milliseconds + "ms",
    path,
  ];
  const started = Date.now();
  let child: ReturnType<Launch>;
  try {
    child = launch("go", args, {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch {
    child = { status: null, stdout: "", stderr: "" };
  }
  const elapsedMs = Math.max(0, Date.now() - started);
  const observed = readSearch(share, child.stdout ?? "", started);
  const unsafeLog =
    observed.unsafeLog || (child.stderr ?? "").includes(secretMarker);
  const suffix = observed.corpusId ? "/^" + observed.corpusId + "$" : "";
  const replay =
    "go test -C hooks/go -count=1 -run '^" + name + "$" + suffix + "' " + path;
  return {
    ...share,
    ...observed,
    elapsedMs,
    exitCode: child.status,
    outcome:
      child.error || child.status !== 0 || unsafeLog
        ? "failure"
        : observed.outcome,
    unsafeLog,
    replay,
  };
}

/** Run every search serially so one failed process cannot hide later outcomes. */
export function runFuzzTargets(
  repoRoot: string,
  discovered: readonly FuzzTarget[],
  budgetMs: number,
  launch: Launch = spawnSync,
) {
  const started = Date.now();
  const schedule = allocateFuzzShares(discovered, budgetMs);
  verifyFuzzSchedule(discovered, schedule, budgetMs);
  const results = schedule.map((share) =>
    executeSearch(repoRoot, share, launch),
  );
  let ok = true;
  try {
    verifyFuzzResults(discovered, results, budgetMs);
  } catch {
    ok = false;
  }
  return { ok, results, elapsedMs: Math.max(0, Date.now() - started) };
}

/** Reconcile results against discovery, including the exit status of every process. */
export function verifyFuzzResults(
  discovered: readonly FuzzTarget[],
  results: readonly FuzzOutcome[],
  budgetMs: number,
): void {
  verifyFuzzSchedule(discovered, results, budgetMs);
  for (const result of results) {
    if (
      result.outcome !== "success" ||
      result.exitCode !== 0 ||
      result.unsafeLog !== false
    )
      throw new Error("Unsuccessful fuzz target: " + fuzzKey(result));
  }
}

/** Recheck the scheduled step's separate Go listing and search outcomes before issuing a weekly receipt. */
export function weeklyFuzzPassed(inventory: string, results: string): boolean {
  try {
    const discovered = JSON.parse(inventory);
    const completed = JSON.parse(results);
    if (!Array.isArray(discovered) || !Array.isArray(completed)) return false;
    // A results stream also contains package and name. It must never serve
    // as both sides of the comparison if workflow outputs are miswired.
    if (discovered.some((target) => Object.keys(target).length !== 2))
      return false;
    checkRequiredTargets(discovered);
    verifyFuzzResults(discovered, completed, fuzzBudgetMs("schedule"));
    return true;
  } catch {
    return false;
  }
}

/** Run the selected leg and expose only checked metadata and fresh staging paths to later steps. */
export function main(
  repoRoot: string,
  env: NodeJS.ProcessEnv,
  launch: Launch = spawnSync,
  write: (line: string) => void = console.log,
): number {
  const {
    GITHUB_EVENT_NAME: event,
    GITHUB_OUTPUT: output,
    RUNNER_TEMP: temp,
  } = env;
  if (!event || !output || !temp) {
    write("ci-fuzz: missing workflow context");
    return 1;
  }
  let status = 1;
  try {
    const discovered = discoverFuzzTargets(repoRoot, launch);
    // Save the listing before scheduling. A missing search cannot shrink
    // the receipt's independent expectation, even for a newly added target.
    appendFileSync(output, "inventory=" + JSON.stringify(discovered) + "\n");
    const before = captureCorpus(repoRoot);
    const report = runFuzzTargets(
      repoRoot,
      discovered,
      fuzzBudgetMs(event),
      launch,
    );
    status = report.ok
      ? 0
      : (report.results.find((result) => result.exitCode)?.exitCode ?? 1);
    write(JSON.stringify(report));
    appendFileSync(output, "results=" + JSON.stringify(report.results) + "\n");
    const collection = collectCrashers(before, report.results, temp);
    if (!collection.ok) {
      write("ci-fuzz: " + collection.reason);
      return status || 1;
    }
    if (collection.directory !== null) {
      appendFileSync(output, "crashers=" + collection.directory + "\n");
    }
    return status;
  } catch {
    write("ci-fuzz: discovery, corpus snapshot or output failed");
    return status || 1;
  }
}

if (import.meta.main) process.exitCode = main(process.cwd(), process.env);
