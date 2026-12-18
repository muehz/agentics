import { terminalLiteral } from "../encoding/text.ts";
import type { ProgressEvent } from "./events.ts";

/**
 * Formats one atomic status line for an interactive TTY stderr during parallel
 * `cycle` or `trigger` execution. Returns null for non-lane events.
 */
export function formatTtyStatusLine(
  event: ProgressEvent,
  multiConfig: boolean,
): string | null {
  if (event.event !== "lane.start" && event.event !== "lane.end") return null;
  const prefix =
    event.attempt !== undefined
      ? `[${event.scenario} #${event.attempt}]`
      : multiConfig
        ? `[${event.configuration}/${event.scenario}]`
        : `[${event.scenario}]`;
  const model = terminalLiteral(event.model);
  if (event.event === "lane.start") {
    return `${prefix} ${event.lane}/${model}: started\n`;
  }
  const seconds = (event.durationMs / 1000).toFixed(1);
  const status =
    event.outcome === "ok"
      ? "ok"
      : event.failureKind !== undefined && event.failureKind !== event.outcome
        ? `${event.outcome} (${event.failureKind})`
        : event.outcome;
  return `${prefix} ${event.lane}/${model}: ${status} (${seconds}s)\n`;
}

/** Structural milestone payload emitted by `evals cycle`. */
export type CycleMilestoneLine =
  | { kind: "unsupplied-reads"; warnings: readonly string[] }
  | {
      kind: "packets-staged";
      scenarios: number;
      configurations: number;
      packets: number;
      durationMs: number;
    }
  | {
      kind: "unit-complete";
      completed: number;
      total: number;
      scenario: string;
      configuration: string;
      failed: boolean;
      durationMs: number;
    };

function utcClock(now: Date): string {
  const hh = String(now.getUTCHours()).padStart(2, "0");
  const mm = String(now.getUTCMinutes()).padStart(2, "0");
  const ss = String(now.getUTCSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}Z`;
}

/**
 * Formats one concise UTC-timestamped phase milestone line for `evals cycle`
 * stderr output (written in both TTY and non-TTY modes unless `--progress -`
 * claims stderr for JSONL).
 */
export function formatCycleMilestone(
  milestone: CycleMilestoneLine,
  multiConfig: boolean,
  now: Date = new Date(),
): string {
  const stamp = `[${utcClock(now)}]`;
  if (milestone.kind === "unsupplied-reads")
    return milestone.warnings
      .map((warning) => `${stamp} warning: ${terminalLiteral(warning)}\n`)
      .join("");
  const seconds = (milestone.durationMs / 1000).toFixed(1);
  if (milestone.kind === "packets-staged") {
    const packetWord = milestone.packets === 1 ? "packet" : "packets";
    const configDetail =
      milestone.configurations > 1
        ? `, ${milestone.configurations} configs`
        : "";
    return `${stamp} packets staged: ${milestone.packets} ${packetWord} (${milestone.scenarios} scenarios${configDetail}, ${seconds}s)\n`;
  }
  const label = multiConfig
    ? `${milestone.configuration}/${milestone.scenario}`
    : milestone.scenario;
  const status = milestone.failed ? "failed" : "ok";
  return `${stamp} completed ${label} (${milestone.completed}/${milestone.total}, ${status}, ${seconds}s)\n`;
}
