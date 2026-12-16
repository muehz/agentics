import { closeSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { message } from "../platform/error-message.ts";
import { fromNodeError } from "../platform/fs-error.ts";
import type { AttemptFunc } from "./attempt.ts";
import {
  joinErrors,
  openExclusive,
  reserveTriggerOutput,
  runFleetAttempts,
  type AttemptProgress,
} from "./execute.ts";
import { renderFleetHtml, renderFleetMarkdown } from "./fleet-report.ts";
import {
  aggregateFleet,
  encodeFleetResults,
  type FleetResults,
} from "./fleet-results.ts";
import type { FleetPlan } from "./preflight.ts";

interface FleetWriter {
  write(fd: number, text: string): void;
  close(fd: number): void;
}

const outputs = [
  ["trigger-fleet.json", encodeFleetResults],
  ["trigger-fleet.md", renderFleetMarkdown],
  ["trigger-fleet.html", renderFleetHtml],
] as const;

const asError = (cause: unknown) =>
  cause instanceof Error ? cause : new Error(message(cause));

/** Reserve every output before launch, then publish the same aggregate independently to each. */
export async function executeFleet(
  signal: AbortSignal,
  plan: FleetPlan,
  attemptFn: AttemptFunc,
  progress?: AttemptProgress,
  writer: FleetWriter = { write: writeFileSync, close: closeSync },
): Promise<{ report: FleetResults | null; error: Error | null }> {
  const output = plan.config.outputDir;
  const files: {
    path: string;
    fd: number;
    render: (report: FleetResults) => string;
  }[] = [];
  const errors: Error[] = [];
  let report: FleetResults | null = null;
  try {
    await reserveTriggerOutput(output);
    for (const [name, render] of outputs) {
      const path = join(output, name);
      files.push({ path, fd: openExclusive(path), render });
    }
    const run = await runFleetAttempts(signal, plan, attemptFn, progress);
    if (run.error) errors.push(run.error);
    report = aggregateFleet(plan, run);
    for (const { path, fd, render } of files) {
      try {
        writer.write(fd, render(report));
      } catch (cause) {
        errors.push(fromNodeError("write", path, asError(cause)));
      }
    }
  } catch (cause) {
    errors.push(asError(cause));
  } finally {
    for (const { path, fd } of files) {
      try {
        writer.close(fd);
      } catch (cause) {
        errors.push(fromNodeError("close", path, asError(cause)));
      }
    }
  }
  return { report, error: joinErrors(errors) };
}
