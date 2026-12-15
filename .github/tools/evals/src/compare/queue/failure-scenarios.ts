/**
 * The queue comparisons whose run goes wrong or is refused: a retried
 * transport failure, a scorecard failure that is not retried, a held lock,
 * refused queue files and arguments, and the login probe.
 *
 * Each scenario makes one `queue` call per side, with one lane and one entry
 * where it runs a cycle. The retry fixture fails the first happy subject call
 * on each side, regardless of scheduling.
 */
import { fileURLToPath } from "node:url";
import type { RegexMask } from "../normalize.ts";
import { shimServices, stageDirectoryMask } from "../provider/shim-services.ts";
import type { Scenario } from "../scenario.ts";
import {
  queueOutputDir,
  queueScenario,
  queueTimeoutMs,
  type QueueCase,
} from "./fixtures.ts";

const queueResponder = fileURLToPath(
  new URL("./responder.ts", import.meta.url),
);

// A distinct model keeps the lane visible in every record.
const claudeLine = "--skill handoff --claude claude-model-a";

// The probe works in a directory named `agentics-evals-probe-` and a random
// suffix outside the
// sandbox; the shim records its working directory.
const probeDirectoryMask: RegexMask = {
  pattern: /agentics-evals-probe-[A-Za-z0-9]+/g,
  replacement: "agentics-evals-probe-<ID>",
};

/** A queue case with the limit it runs under and the arguments it replaces. */
export interface FailureCase extends QueueCase {
  /**
   * One side's limit and the service's survivor deadline. Undefined for a
   * scenario that launches nothing, which keeps the default limit.
   */
  limitMs?: number;
  /** The whole argument list, when the queue arguments themselves are the case. */
  argv?: readonly string[];
  masks?: readonly RegexMask[];
}

const lockText = "999999 deadbeef\n";

/** The nine failure cases, in scenario order. */
export const failureCases: readonly FailureCase[] = [
  {
    // One cycle fails with a transport error on its first happy subject call and
    // is retried: two cycles, eight launches.
    name: "queue:retry-transport",
    lines: [claudeLine],
    jobs: 1,
    cycles: 2,
    limitMs: queueTimeoutMs(2),
    services: { mode: "fail-first-transport" },
  },
  {
    // A scorecard failure is not retryable: one cycle, four launches.
    name: "queue:no-retry-scorecard",
    lines: [claudeLine],
    jobs: 1,
    cycles: 1,
    limitMs: queueTimeoutMs(1),
    services: { mode: "bad-card" },
  },
  {
    // Another process holds the root; refused before any provider starts.
    name: "queue:lock-held",
    lines: [claudeLine],
    jobs: 1,
    cycles: 1,
    slow: false,
    setup: (sandbox) => sandbox.write(`${queueOutputDir}/queue.lock`, lockText),
  },
  {
    // A quote is refused at parse time, before any provider starts.
    name: "queue:invalid-line",
    lines: ['--skill handoff --claude "claude-model-a"'],
    jobs: 1,
    cycles: 1,
    slow: false,
  },
  {
    // The asset preflight refuses an unknown skill before the root exists.
    name: "queue:missing-asset",
    lines: ["--skill missing --claude claude-model-a"],
    jobs: 1,
    cycles: 1,
    slow: false,
  },
  {
    // The probe answers, then one cycle runs: one probe and four launches.
    name: "queue:probe-ok",
    lines: [claudeLine],
    jobs: 1,
    cycles: 1,
    limitMs: queueTimeoutMs(1),
    extraArgs: ["--probe"],
    masks: [probeDirectoryMask],
  },
  {
    // The probe answers "no" and nothing else starts: one launch.
    name: "queue:probe-fail",
    lines: [claudeLine],
    jobs: 1,
    cycles: 1,
    limitMs: 600_000,
    extraArgs: ["--probe"],
    services: { mode: "probe-no" },
    masks: [probeDirectoryMask],
  },
  {
    name: "queue:jobs-zero",
    lines: [claudeLine],
    jobs: 0,
    cycles: 1,
    slow: false,
  },
  {
    // No --file: the queue file is still written, and never named.
    name: "queue:missing-file",
    lines: [claudeLine],
    jobs: 1,
    cycles: 1,
    slow: false,
    argv: ["queue", "--out", queueOutputDir, "--jobs", "1"],
  },
];

function scenarioOf(item: FailureCase): Scenario {
  const base = queueScenario(item);
  const { limitMs } = item;
  const launches = limitMs !== undefined;
  const { timeoutMs: _timeoutMs, ...rest } = base;
  return {
    ...rest,
    ...(item.argv ? { args: () => [...(item.argv ?? [])] } : {}),
    services: shimServices({
      responder: queueResponder,
      // Reader paths under the queue's output read <OUT> in recorded argv.
      output: queueOutputDir,
      ...item.services,
      ...(launches ? { scenarioTimeoutMs: limitMs } : {}),
    }),
    masks: [stageDirectoryMask, ...(item.masks ?? [])],
    ...(launches ? { timeoutMs: limitMs } : {}),
  };
}

/** The failure-path queue scenarios. */
export function failureScenarios(_options: { repoRoot: string }): Scenario[] {
  return failureCases.map(scenarioOf);
}
