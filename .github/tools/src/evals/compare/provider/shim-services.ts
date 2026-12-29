/**
 * The scenario service the provider-verb comparisons share: it puts recording
 * shims in place of the vendor CLIs, observes what they leave running, and
 * returns their records.
 *
 * Reachability. The environment it returns is built from the runner's clean
 * environment plus the caller's `env`, never from the host environment, and
 * its `PATH` holds only the shim directory and the `node`, `git` and (on
 * Windows) system directories. A lane left out of `lanes` is therefore a
 * missing executable on both sides. If one of those directories holds a
 * vendor CLI of an unselected lane, the install fails and so does the
 * service; there is no fallback to the host `PATH`.
 *
 * Survivors. The observation reads the native identity of the recorded shim
 * and descendant pids only. A process started after the records were read is
 * not in that list and is not observed, and a recorded pid that another
 * process has taken over is reported instead of being assumed gone.
 *
 * Records. `shims` is the canonical record document with the sandbox root and
 * this service's own directories masked, so two sides that made the same
 * calls return equal bytes; the random name of the directory the engines
 * stage a provider call in is masked too. Any other path outside the sandbox
 * is left as it is, and a scenario that has one adds its own mask. `responder.log` is
 * what responders appended under `AGENTICS_EVAL_RESPONDER_DIR`, with its lines
 * in byte order because lanes that run at once append in any order.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { RegexMask } from "../normalize.ts";
import type {
  Scenario,
  ScenarioContext,
  ScenarioService,
} from "../scenario.ts";
import { cleanEnv } from "../spawn.ts";
import { installShims, mergeShimEnv, type ShimLane } from "../shims/install.ts";
import { WINDOWS_PID_REGISTRATION_ENV } from "../shims/windows-pid-registration.ts";
import {
  readShimRecords,
  shimRecordsArtifact,
  type RawShimRecord,
  type RecordsOptions,
} from "../shims/records.ts";
import {
  killRecorded,
  survivorProblems,
  type C4Observation,
  type SurvivorInstance,
} from "../shims/survivors.ts";
import { canonicalTmpdir } from "../testing/tmp.ts";
import { recordedPidCensus } from "./census.ts";
import {
  createWindowsPidRetainer,
  type WindowsPidRetainer,
} from "./windows-pid-retainer.ts";

export interface ShimServicesOptions {
  /** The lanes that get a shim. The default comparison set excludes agy. */
  lanes?: readonly ShimLane[];
  /** The responder mode of every lane without an entry in `modes`. */
  mode?: string;
  modes?: Partial<Record<ShimLane, string>>;
  /** Absolute path of the responder module; `responders.ts` when omitted. */
  responder?: string;
  /** Laid over the clean base environment; the only way a credential gets in. */
  env?: NodeJS.ProcessEnv;
  /** The scenario's own timeout when it is not the runner's default. */
  scenarioTimeoutMs?: number;
  /**
   * The engine's `--output` directory relative to the sandbox root. Reader
   * log and config paths under it read `<OUT>` in recorded argv; the sandbox
   * root itself is masked that way when it is omitted.
   */
  output?: string;
}

/**
 * Time allowed for the observation once the scenario's command has ended: the
 * survivor check samples the recorded pids three times around its two second
 * grace period, and on Windows each sample starts one process.
 */
export const observationBudgetMs = 60_000;
/** Time allowed after the observation deadline for release, records and removal. */
const cleanupBudgetMs = 60_000;
// Shims and descendants poll the release leaf every 100 ms.
const releaseWaitMs = 10_000;
const defaultScenarioTimeoutMs = 120_000;

/**
 * The engines stage each provider call, and each subject conversation, in a
 * temporary directory with a random name. The `shims` record already has it masked; a scenario whose streams
 * or files name the directory adds this mask to its own.
 */
export const stageDirectoryMask: RegexMask = {
  pattern: /(agentics-evals-stage|workdir)-[A-Z2-7]{26}/g,
  replacement: "$1-<ID>",
};
/**
 * The `normalize` of a scenario whose provider leaves a descendant running.
 * On Windows, compare the survivor verdict and side errors independently
 * of how the recorded lane reported cleanup. Elsewhere, compare the full
 * result.
 */
export const survivorsOnly: Scenario["normalize"] =
  process.platform === "win32"
    ? (observation) => {
        observation.exitCode = 0;
        observation.stdout = Buffer.alloc(0);
        observation.stderr = Buffer.alloc(0);
        observation.files.clear();
        observation.records?.clear();
      }
    : undefined;

const defaultResponder = fileURLToPath(
  new URL("./responders.ts", import.meta.url),
);
const readerScript = fileURLToPath(
  new URL("../../reader/server.ts", import.meta.url),
);

type Row = { value: RawShimRecord };

function recordedPids(rows: readonly Row[]): number[] {
  return [...new Set(rows.map(({ value }) => value.pid))];
}
function recordedShimPid(rows: readonly Row[], pid: number): boolean {
  return rows.some(({ value }) => value.role === "shim" && value.pid === pid);
}
function failedObservation(cause: unknown): C4Observation {
  return {
    survivors: [],
    problems: [],
    observationErrors: [
      cause instanceof Error &&
      /^shim records [A-Z_]+: \d+$/.test(cause.message)
        ? cause.message
        : "shim records observation failed",
    ],
  };
}

async function observe(
  recordDir: string,
  scope: string,
  deadlineMs: number,
): Promise<C4Observation> {
  let rows: Row[];
  try {
    rows = readShimRecords(recordDir);
  } catch (cause) {
    return failedObservation(cause);
  }
  const pids = recordedPids(rows);
  const census = () => recordedPidCensus(pids, { scope, deadlineMs });
  const initial = await census();
  const instances: SurvivorInstance[] = [];
  for (const member of initial.members) {
    if (member.state !== "live") continue;
    for (const { value } of rows) {
      if (value.pid !== member.pid) continue;
      instances.push({
        lane: value.lane,
        role: value.role,
        pid: member.pid,
        creationTime: member.creationTime,
        // A descendant left by a wrapper has no recorded shim as its parent;
        // naming that parent would make the record cross-check refuse it.
        ...(value.role === "descendant" &&
        recordedShimPid(rows, value.parentPid)
          ? { parentPid: value.parentPid }
          : {}),
      });
    }
  }
  // Dead recorded PIDs cannot resurrect with the same birth identity, and an
  // empty record set has no workload to settle. Keep the full 2 s grace period
  // whenever any recorded process is live or the initial census is incomplete.
  const settled =
    pids.length === 0 ||
    (initial.complete &&
      initial.errors.length === 0 &&
      initial.members.every((member) => member.state !== "live"));
  return survivorProblems(recordDir, {
    scope,
    baseline: [],
    instances,
    deadlineMs,
    ...(settled ? { graceMs: 0 } : {}),
    observe: census,
  });
}

/**
 * Ask every recorded process to stop and wait until none is live. Release is
 * cooperative: nothing here signals a pid, so a process that ignores the
 * release leaf is reported, not ended.
 */
async function release(
  recordDir: string,
  scope: string,
  deadlineMs: number,
): Promise<void> {
  let pids: number[] = [];
  try {
    pids = recordedPids(readShimRecords(recordDir));
  } catch {
    // The release must still go out; reading the records again for the
    // record document reports what is wrong with them.
  }
  await killRecorded(recordDir);
  if (!pids.length) return;
  for (;;) {
    const census = await recordedPidCensus(pids, { scope, deadlineMs });
    const live = census.members.filter((member) => member.state === "live");
    if (census.complete && !live.length) return;
    if (performance.now() >= deadlineMs)
      throw new Error(
        live.length
          ? `shim cleanup incomplete: recorded pid ${live.map(({ pid }) => pid).join(", ")} still live`
          : "shim cleanup incomplete: the recorded pids could not be read",
      );
    await delay(100);
  }
}

/**
 * The canonical record document. A descendant whose parent is not a recorded
 * shim (what a seeded wrapper leaves) would make the canonical reader refuse
 * the whole directory, so it is taken out of a private copy and named on a
 * line of its own after the document.
 */
function shimsRecord(
  recordDir: string,
  view: string,
  masks: { from: string; to: string }[],
  options: RecordsOptions,
): string {
  const rows = readShimRecords(recordDir);
  const unparented = rows.flatMap(({ value }) =>
    value.role === "descendant" && !recordedShimPid(rows, value.parentPid)
      ? [value]
      : [],
  );
  let source = recordDir;
  if (unparented.length) {
    cpSync(recordDir, view, { recursive: true });
    for (const { pid } of unparented)
      for (const suffix of ["record.json", "hb", "pid"])
        rmSync(join(view, `descendant-${pid}.${suffix}`), { force: true });
    source = view;
  }
  return (
    shimRecordsArtifact(source, masks, options) +
    unparented
      .map(
        ({ lane }) =>
          JSON.stringify({ role: "descendant", lane, parent: "unrecorded" }) +
          "\n",
      )
      .sort()
      .join("")
  );
}

/**
 * Build the `services` function of a provider-verb scenario. Each call
 * installs its own shims in a new directory outside the sandbox and removes
 * that directory at the end of `finish`, or at once when the start fails.
 */
export function shimServices(
  options: ShimServicesOptions = {},
): (ctx: ScenarioContext) => Promise<ScenarioService> {
  return async (ctx) => {
    const responder = options.responder ?? defaultResponder;
    if (!isAbsolute(responder))
      throw new Error("shim services: responder must be an absolute path");
    const started = performance.now();
    const home = mkdtempSync(join(canonicalTmpdir(), "agentics-eval-shims-"));
    const remove = () =>
      rmSync(home, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    let retainer: WindowsPidRetainer | undefined;
    const closeRetainer = () => {
      try {
        retainer?.close();
      } finally {
        retainer = undefined;
      }
    };
    try {
      const recordDir = join(home, "records");
      // The record directory holds shim files only, so responder state has its own.
      const responderDir = join(home, "responder");
      mkdirSync(responderDir);
      const selectedLanes =
        options.lanes ?? (["claude", "codex", "copilot"] as const);
      if (process.platform === "win32" && selectedLanes.length > 0)
        retainer = await createWindowsPidRetainer({ lanes: selectedLanes });
      const mode = [
        options.mode ?? "ok",
        ...Object.entries(options.modes ?? {}).map(
          ([lane, name]) => `${lane}=${name}`,
        ),
      ].join(",");
      // installShims returns its whole base environment, so the base must be
      // the clean one: with the host environment as the base, host credentials
      // would pass through the provider allowlist into the shim.
      const installed = await installShims(join(home, "install"), {
        lanes: options.lanes,
        env: mergeShimEnv(cleanEnv(), {
          ...options.env,
          AGENTICS_EVAL_SHIM_DIR: recordDir,
          AGENTICS_EVAL_SHIM_RESPONDER: responder,
          AGENTICS_EVAL_SHIM_MODE: mode,
          AGENTICS_EVAL_RESPONDER_DIR: responderDir,
          ...(retainer !== undefined
            ? { [WINDOWS_PID_REGISTRATION_ENV]: retainer.envValue }
            : {}),
        }),
      });
      const scope = `shim-services:${home}`;
      // The command may run to its timeout before the observation can start.
      const observationDeadlineMs =
        started +
        (options.scenarioTimeoutMs ?? defaultScenarioTimeoutMs) +
        observationBudgetMs;
      const ownershipDeadlineMs = observationDeadlineMs + cleanupBudgetMs;
      // Paths the canonical reader does not mask appear JSON-escaped in the
      // document and raw in the log.
      const mask = (text: string) =>
        text
          .replaceAll(JSON.stringify(home).slice(1, -1), "<SHIMS>")
          .replaceAll(home, "<SHIMS>")
          .replace(stageDirectoryMask.pattern, stageDirectoryMask.replacement)
          // A multi-turn subject names its own session.
          .replace(
            /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g,
            "<SESSION>",
          );
      return {
        env: installed.env,
        observationDeadlineMs,
        ownershipDeadlineMs,
        observeSurvivors: (deadlineMs) => observe(recordDir, scope, deadlineMs),
        async finish() {
          const cleanup = (): { failed: boolean; error: unknown } => {
            let failed = false;
            let error: unknown;
            try {
              closeRetainer();
            } catch (cause) {
              failed = true;
              error = cause;
            }
            try {
              remove();
            } catch (cause) {
              if (!failed) {
                failed = true;
                error = cause;
              }
            }
            return { failed, error };
          };
          let result: {
            records: { shims: string; "responder.log": string };
          };
          try {
            await release(
              recordDir,
              scope,
              Math.min(performance.now() + releaseWaitMs, ownershipDeadlineMs),
            );
            let log = "";
            try {
              log = readFileSync(join(responderDir, "responder.log"), "utf8");
            } catch (cause) {
              if ((cause as NodeJS.ErrnoException).code !== "ENOENT")
                throw cause;
            }
            const lines = log
              .split("\n")
              .filter(Boolean)
              .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
            result = {
              records: {
                shims: mask(
                  shimsRecord(
                    recordDir,
                    join(home, "records-view"),
                    [
                      { from: ctx.sandbox.root, to: "<ROOT>" },
                      { from: home, to: "<SHIMS>" },
                    ],
                    {
                      // The packet reader's paths, wherever argv carries them.
                      argvMasks: [
                        { from: process.execPath, to: "<NODE>" },
                        { from: readerScript, to: "<READER>" },
                        {
                          from: resolve(ctx.sandbox.root, options.output ?? ""),
                          to: "<OUT>",
                        },
                      ],
                      argvCwdMask: "<STAGED>",
                    },
                  ),
                ),
                "responder.log": mask(
                  lines.map((line) => line + "\n").join(""),
                ),
              },
            };
          } catch (cause) {
            cleanup();
            throw cause;
          }
          const cleaned = cleanup();
          if (cleaned.failed) throw cleaned.error;
          return result;
        },
      };
    } catch (cause) {
      try {
        closeRetainer();
      } catch {
        // Preserve the original startup failure.
      }
      remove();
      throw cause;
    }
  };
}
