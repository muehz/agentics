// Discover Go fuzz targets and divide the active-search budget for the validate workflow.
// The Go job has no npm install. Keep discovery independent of the scheduler and runner.
import { spawnSync } from "node:child_process";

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
  const keys = new Set(inventory.map(fuzzKey));
  for (const key of required)
    if (!keys.has(key)) throw new Error("Missing required fuzz target: " + key);
  return inventory;
}

/** List all hooks packages without running seed tests or starting active search. */
export function discoverFuzzTargets(repoRoot: string): FuzzTarget[] {
  const result = spawnSync(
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
