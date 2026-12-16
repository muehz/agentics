/**
 * The queue files and the scenario shape the queue comparisons share.
 *
 * Every scenario runs one `queue` call per side on a copy of the provider
 * fixture, with the queue file committed at the sandbox root so the work tree
 * is as clean as in the cycle comparisons.
 */
import { fileURLToPath } from "node:url";
import type { Sandbox } from "../fixture.ts";
import { normalizeBytes } from "../normalize.ts";
import { fixtureDate, providerFixture } from "../provider/fixture.ts";
import {
  shimServices,
  stageDirectoryMask,
  type ShimServicesOptions,
} from "../provider/shim-services.ts";
import type { Scenario, ScenarioContext } from "../scenario.ts";

/** The `--out` value of every queue scenario, relative to the sandbox root. */
export const queueOutputDir = "out";

/** The queue file every scenario writes, relative to the sandbox root. */
export const queueFileName = "queue.txt";

const queueResponder = fileURLToPath(
  new URL("./responder.ts", import.meta.url),
);

const windows = process.platform === "win32";

// One handoff cycle takes about ten minutes a side on Windows, where every
// storage operation of the TypeScript engine starts a helper process, so a
// side's limit scales with the cycles it runs; the limit leaves room for a
// loaded host. Elsewhere a cycle takes seconds.
const windowsCycleMs = 1_800_000;
const otherSideMs = 600_000;

/** The limit of a side that runs `cycles` cycles, which is also the scenario's service limit. */
export function queueTimeoutMs(cycles: number): number {
  return windows ? windowsCycleMs * cycles : otherSideMs;
}

/**
 * Write a queue file at `rel` in the sandbox and commit it. `bom` puts the
 * three UTF-8 byte-order-mark bytes first and `crlf` ends every line with a
 * carriage return and line feed; the lines are written one per physical line,
 * so blank and comment lines count. Returns the arguments that name the file.
 */
export function writeQueueFile(
  sandbox: Sandbox,
  rel: string,
  lines: readonly string[],
  options: { bom?: boolean; crlf?: boolean } = {},
): string[] {
  const eol = options.crlf ? "\r\n" : "\n";
  const bytes = Buffer.concat([
    options.bom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0),
    Buffer.from(lines.map((line) => line + eol).join(""), "utf8"),
  ]);
  sandbox.write(rel, bytes);
  sandbox.commitAll("queue file", fixtureDate);
  return ["--file", rel];
}

/** One queue comparison. */
export interface QueueCase {
  name: string;
  /** The physical lines of the queue file. */
  lines: readonly string[];
  /** The value of `--jobs`. */
  jobs: number;
  /** The cycles the queue runs, which sizes the side limit. */
  cycles: number;
  bom?: boolean;
  crlf?: boolean;
  /** Extra arguments after `--jobs`. */
  extraArgs?: readonly string[];
  /** The responder, mode and environment; the queue responder when no responder is named. */
  services?: Omit<ShimServicesOptions, "scenarioTimeoutMs">;
  /** Runs after the queue file was written and committed. */
  setup?(sandbox: Sandbox): void;
  normalize?: Scenario["normalize"];
  /** False for a scenario that launches nothing; the short comparison keeps it. */
  slow?: boolean;
}

/**
 * The scenario of one queue case: the committed provider fixture, a queue
 * file, and shim services whose survivor deadline equals the side limit.
 */
export function queueScenario(item: QueueCase): Scenario {
  const timeoutMs = queueTimeoutMs(item.cycles);
  return {
    name: item.name,
    setup: (ctx: ScenarioContext) => {
      providerFixture(ctx);
      writeQueueFile(ctx.sandbox, queueFileName, item.lines, {
        bom: item.bom,
        crlf: item.crlf,
      });
      item.setup?.(ctx.sandbox);
    },
    args: () => [
      "queue",
      "--file",
      queueFileName,
      "--out",
      queueOutputDir,
      "--jobs",
      String(item.jobs),
      ...(item.extraArgs ?? []),
    ],
    services: shimServices({
      responder: queueResponder,
      // Reader paths under the queue's output read <OUT> in recorded argv.
      output: queueOutputDir,
      ...item.services,
      scenarioTimeoutMs: timeoutMs,
    }),
    // A cycle's retained streams can name the directory a call was staged in.
    masks: [stageDirectoryMask],
    ...(item.slow === false ? {} : { slow: true }),
    timeoutMs,
    ...(item.normalize ? { normalize: item.normalize } : {}),
  };
}

/** The lines of `bytes` in bytewise order, each keeping its terminator. */
function sortedLines(bytes: Buffer): Buffer {
  const lines: Buffer[] = [];
  let start = 0;
  for (;;) {
    const end = bytes.indexOf(0x0a, start);
    if (end < 0) {
      if (start < bytes.length) lines.push(bytes.subarray(start));
      break;
    }
    lines.push(bytes.subarray(start, end + 1));
    start = end + 1;
  }
  return Buffer.concat(lines.sort(Buffer.compare));
}

const queueLog = `${queueOutputDir}/queue.jsonl`;

/**
 * The `normalize` of a queue that runs entries at once, whose `end` events
 * may be written and printed in either order. It replaces the default
 * masking, so it first applies that masking to everything, then sorts the
 * lines of stdout and of the queue log; the per-entry attempt trees keep
 * their exact bytes.
 */
export const sortedQueueLines: NonNullable<Scenario["normalize"]> = (
  observation,
  ctx,
) => {
  const mask = (bytes: Buffer) =>
    normalizeBytes(bytes, {
      root: ctx.sandbox.root,
      extra: [stageDirectoryMask],
    });
  observation.stdout = sortedLines(mask(observation.stdout));
  observation.stderr = mask(observation.stderr);
  for (const [name, entry] of observation.files) {
    const bytes = mask(entry.bytes);
    observation.files.set(name, {
      kind: entry.kind,
      bytes: name === queueLog ? sortedLines(bytes) : bytes,
    });
  }
  if (observation.records)
    for (const [name, bytes] of observation.records)
      observation.records.set(name, mask(bytes));
  if (observation.exactRecords)
    for (const [name, bytes] of observation.exactRecords)
      observation.exactRecords.set(name, mask(bytes));
};
