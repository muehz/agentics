/**
 * Captures a historical baseline of the chain skills and compares a fresh run
 * against a stored one. Both operations report a baseline failure in their
 * result rather than by rejecting, because the caller presents the cycles
 * that ran before the failure.
 */
import { mkdtemp, stat, writeFile } from "node:fs/promises";
import { join, posix, resolve, sep } from "node:path";
import {
  defaultScenarios,
  distinctGraderEffort,
  distinctGraderModel,
  effectiveGraderEffort,
  Status,
  type Config as CycleConfig,
  type Outcome,
} from "../cycle/config.ts";
import { message } from "../platform/error-message.ts";
import { fromNodeError, isNotExist } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { quoteDiagnostic } from "../encoding/text.ts";
import { skillTarget } from "../packet/target.ts";
import { tempDirectory } from "../provider/temp-directory.ts";
import type { EffortLevel } from "../provider/types.ts";
import {
  EffortMismatch,
  findEffortMismatches,
  GradingMethodMismatch,
  normalizeEffort,
} from "../results/comparison.ts";
import { mkdirAll } from "../storage/directories.ts";
import { openRoot, type Root } from "../storage/root.ts";
import {
  BASELINE_PROVIDER,
  readHistoricalFile,
  validateCardGrading,
} from "./card.ts";
import {
  BASELINE_LANE_PATTERN,
  cardPath,
  compareSkills,
  filePresent,
  GraderProviderMismatch,
  GraderModelMismatch,
  RubricEvidenceMismatch,
  verdictPath,
} from "./compare.ts";
import { serializeVerdict } from "./verdict.ts";

/** The chain a baseline covers, in run order. */
export const baselineSkills: readonly string[] = Object.freeze([
  "intent",
  "spec",
  "decompose",
  "execute",
]);

/** The fixed timeout of each baseline cycle: 15 minutes in nanoseconds. */
const baselineTimeout = 900_000_000_000n;

/** Selects the baseline campaign. */
export interface Config {
  repoRoot: string;
  model: string;
  /** Optional distinct grader model for the Copilot lane. */
  graderProvider?: import("../provider/types.ts").Lane;
  graderModel?: string;
  /** Optional subject reasoning/effort level for the Copilot lane. */
  effort?: EffortLevel;
  /** Optional distinct grader reasoning/effort level for the Copilot lane. */
  graderEffort?: EffortLevel;
  /** Skills whose bank was re-authored; they meet an absolute bar instead. */
  rebanked: ReadonlySet<string>;
}

/** Executes one skill's cycle. A rejection is a caller defect and propagates. */
export type CycleRunner = (
  signal: AbortSignal,
  config: CycleConfig,
) => Promise<Outcome>;

/** Supplies the cycle operation from the command adapter. */
export interface Dependencies {
  runCycle: CycleRunner;
}

/** The cycles that ran and the comparison findings, for the caller to present. */
export interface Result {
  root: string;
  cycles: Outcome[];
  findings: string[];
  captured: boolean;
  failed: boolean;
}

/** Identifies a baseline failure without assigning a process exit value. */
export type BaselineErrorKind = "capture" | "preflight" | "compare-run";

/** A baseline failure with the message the caller prints. */
export class BaselineError extends Error {
  readonly kind: BaselineErrorKind;
  /** The run root to keep for diagnosis, or "" when there is none. */
  readonly preserveRoot: string;

  constructor(kind: BaselineErrorKind, text: string, preserveRoot = "") {
    super(text);
    this.name = "BaselineError";
    this.kind = kind;
    this.preserveRoot = preserveRoot;
  }
}

const retiredSkills = ["ideation", "planning"] as const;
const baselineMethod = "separate-provider-v1";

function emptyResult(): Result {
  return { root: "", cycles: [], findings: [], captured: false, failed: false };
}

// Runs one skill and keeps its report in the historical verdict format. The
// verdict is written before the status is judged, so a failed cycle still
// leaves its report beside its cards.
async function runOne(
  signal: AbortSignal,
  config: Config,
  skill: string,
  root: string,
  deps: Dependencies,
): Promise<{ outcome: Outcome; error: Error | null }> {
  const graderModel = distinctGraderModel(config.model, config.graderModel);
  const graderEffort = distinctGraderEffort(config.effort, config.graderEffort);
  const outcome = await deps.runCycle(signal, {
    repoRoot: config.repoRoot,
    skill,
    providers: [
      {
        name: BASELINE_PROVIDER,
        ...(config.graderProvider && { graderProvider: config.graderProvider }),
        model: config.model,
        ...(graderModel !== undefined && { graderModel }),
        ...(config.effort !== undefined && { effort: config.effort }),
        ...(graderEffort !== undefined && { graderEffort }),
      },
    ],
    outputDir: join(root, skill),
    timeout: baselineTimeout,
    baseline: "",
    baselineSet: false,
    ref: "",
    outputDefaulted: false,
  });
  const path = verdictPath(root, skill);
  try {
    await writeFile(nodeFsPath(path), await serializeVerdict(outcome), {
      mode: 0o600,
    });
  } catch (cause) {
    return {
      outcome,
      error: fromNodeError("open", path, cause as NodeJS.ErrnoException),
    };
  }
  // A runner that reports no status is not judged a failure.
  if (outcome.status !== Status.Complete && (outcome.status as string) !== "")
    return { outcome, error: new Error(`cycle failed: ${skill}`) };
  return { outcome, error: null };
}

/** Runs the chain into `dir` and requires every verdict and card it keeps. */
export async function capture(
  signal: AbortSignal,
  config: Config,
  dir: string,
  deps: Dependencies,
): Promise<{ result: Result; error: BaselineError | null }> {
  const result = emptyResult();
  try {
    await mkdirAll(dir, 0o755);
  } catch (cause) {
    return {
      result,
      error: new BaselineError(
        "capture",
        `create baseline directory: ${message(cause)}`,
      ),
    };
  }
  const root = resolve(dir);
  result.root = root;
  for (const skill of baselineSkills) {
    const { outcome, error } = await runOne(signal, config, skill, root, deps);
    result.cycles.push(outcome);
    if (error !== null)
      return { result, error: new BaselineError("capture", error.message) };
  }
  // Presence is checked only after every cycle ran, so a missing lane of an
  // earlier skill is reported before a missing card of a later one.
  for (const skill of baselineSkills) {
    if (!filePresent(verdictPath(root, skill)))
      return {
        result,
        error: new BaselineError("capture", `missing lane: ${skill}`),
      };
    for (const scenario of defaultScenarios)
      if (!filePresent(cardPath(root, skill, scenario)))
        return {
          result,
          error: new BaselineError(
            "capture",
            `missing card: ${skill}/${scenario}`,
          ),
        };
  }
  result.captured = true;
  return { result, error: null };
}

/**
 * Checks the stored baseline, runs the chain in a new temporary root and
 * compares each skill against the baseline. Findings fail the comparison
 * without an error; the root is never removed, because the comparison record
 * cites it and on failure it holds the provider streams.
 */
export async function compare(
  signal: AbortSignal,
  config: Config,
  base: string,
  deps: Dependencies,
): Promise<{ result: Result; error: BaselineError | null }> {
  const result = emptyResult();
  for (const retired of retiredSkills) {
    let directory = false;
    try {
      directory = (await stat(nodeFsPath(join(base, retired)))).isDirectory();
    } catch {
      // Anything that cannot be inspected is not a retired skill directory.
    }
    if (directory)
      return {
        result,
        error: new BaselineError(
          "preflight",
          "evals baseline: baseline uses retired skill names; capture a fresh baseline for intent and decompose",
        ),
      };
  }
  const invalid = await validateComparison(config, base);
  if (invalid !== null)
    return { result, error: new BaselineError("preflight", invalid.message) };
  let root: string;
  try {
    root = await runDirectory();
  } catch (cause) {
    return {
      result,
      error: new BaselineError(
        "compare-run",
        `create run directory: ${message(cause)}`,
      ),
    };
  }
  result.root = root;
  for (const skill of baselineSkills) {
    const { outcome, error } = await runOne(signal, config, skill, root, deps);
    result.cycles.push(outcome);
    if (error !== null) {
      result.failed = true;
      return {
        result,
        error: new BaselineError("compare-run", error.message, root),
      };
    }
  }
  try {
    const { findings, passed } = compareSkills(
      config.rebanked,
      baselineSkills,
      base,
      root,
      baselineMethod,
    );
    result.findings = findings;
    result.failed = !passed;
  } catch (cause) {
    if (!(
      cause instanceof GradingMethodMismatch ||
      cause instanceof GraderProviderMismatch ||
      cause instanceof GraderModelMismatch ||
      cause instanceof RubricEvidenceMismatch ||
      cause instanceof EffortMismatch
    ))
      throw cause;
    result.failed = true;
    return {
      result,
      error: new BaselineError("compare-run", cause.message, root),
    };
  }
  return { result, error: null };
}

// Asked for on every comparison: the temporary directory follows the
// environment, which can change between two runs in one process.
async function runDirectory(): Promise<string> {
  const parent = await tempDirectory();
  const prefix =
    parent + (/[\\/]$/.test(parent) ? "" : sep) + "agentics-eval-baseline-";
  try {
    return await mkdtemp(prefix);
  } catch (cause) {
    const failure = cause as NodeJS.ErrnoException;
    // Report the missing temporary directory as the cause when it prevents
    // creation of the new directory.
    if (failure.code === "ENOENT") {
      try {
        await stat(nodeFsPath(parent));
      } catch (parentCause) {
        if ((parentCause as NodeJS.ErrnoException).code === "ENOENT")
          throw fromNodeError(
            "stat",
            parent,
            parentCause as NodeJS.ErrnoException,
          );
      }
    }
    throw fromNodeError("mkdir", prefix, failure);
  }
}

// Returns the first reason the stored baseline cannot be compared against,
// joined with any error from closing the root.
async function validateComparison(
  config: Config,
  base: string,
): Promise<Error | null> {
  let root: Root;
  try {
    root = await openRoot(base);
  } catch (cause) {
    return new Error(`baseline preflight: open root: ${message(cause)}`);
  }
  let failure: Error | null = null;
  try {
    failure = await validateStored(root, config);
  } finally {
    try {
      await root.close();
    } catch (cause) {
      failure = new Error(
        failure === null
          ? message(cause)
          : `${failure.message}\n${message(cause)}`,
      );
    }
  }
  return failure;
}

async function validateStored(
  root: Root,
  config: Config,
): Promise<Error | null> {
  const prefix = `${BASELINE_PROVIDER}/${config.model}: `;
  for (const skill of baselineSkills) {
    let verdict: Buffer;
    try {
      verdict = await readHistoricalFile(root, `${skill}.verdict.txt`);
    } catch (cause) {
      return new Error(
        `baseline preflight: unreadable verdict ${skill}: ${message(cause)}`,
      );
    }
    const lanes = decodeByteString(verdict)
      .split("\n")
      .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line))
      .filter((line) => BASELINE_LANE_PATTERN.test(line));
    if (lanes.length !== 1 || !lanes[0]!.startsWith(prefix))
      return new Error(`baseline preflight: ineligible lane ${skill}`);
    const status = lanes[0]!.slice(prefix.length);
    if (status !== "passing" && status !== "needs-revision")
      return new Error(`baseline preflight: incomplete lane ${skill}`);
    const target = skillTarget(skill);
    for (const scenario of defaultScenarios) {
      const rel = posix.join(
        skill,
        scenario,
        `${BASELINE_PROVIDER}.scorecard.json`,
      );
      let data: Buffer;
      try {
        data = await readHistoricalFile(root, rel);
      } catch (cause) {
        return new Error(
          isNotExist(cause)
            ? `baseline preflight: missing baseline card: ${skill}/${scenario}: ${message(cause)}`
            : `baseline preflight: unreadable baseline card: ${skill}/${scenario}: ${message(cause)}`,
        );
      }
      let retained: ReturnType<typeof validateCardGrading>;
      try {
        retained = validateCardGrading(data, config, target, scenario);
      } catch (cause) {
        return new Error(
          `baseline preflight: unreadable baseline card: ${skill}/${scenario}: ${message(cause)}`,
        );
      }
      if (!config.rebanked.has(skill)) {
        if (retained.rubricGap)
          return new Error(
            `baseline preflight: incomplete rubric evidence for ${skill}/${scenario}`,
          );
        const {
          method,
          graderProvider,
          graderModel,
          subjectEffort,
          graderEffort,
        } = retained;
        if (method !== baselineMethod) {
          const mismatch = new GradingMethodMismatch(method, baselineMethod);
          return new Error(
            `baseline preflight: ${mismatch.message} for ${skill}/${scenario}`,
          );
        }
        if (
          graderProvider !== undefined &&
          graderProvider !== (config.graderProvider ?? BASELINE_PROVIDER)
        )
          return new Error(
            "baseline preflight: incompatible grader providers for " +
              skill +
              "/" +
              scenario,
          );
        const expectedGrader =
          config.graderModel !== undefined && config.graderModel !== ""
            ? config.graderModel
            : config.model;
        if (graderModel !== undefined && graderModel !== expectedGrader)
          return new Error(
            `baseline preflight: incompatible grader models: ${quoteDiagnostic(graderModel)} and ${quoteDiagnostic(expectedGrader)} for ${skill}/${scenario}`,
          );
        const effortMismatches = findEffortMismatches(
          BASELINE_PROVIDER,
          { subject: subjectEffort, grader: graderEffort },
          {
            subject: normalizeEffort(config.effort),
            grader: normalizeEffort(effectiveGraderEffort(config)),
          },
        );
        if (effortMismatches.length > 0) {
          const mismatch = new EffortMismatch(
            effortMismatches,
            `${skill}/${scenario}`,
          );
          return new Error(`baseline preflight: ${mismatch.message}`);
        }
      }
    }
  }
  return null;
}
