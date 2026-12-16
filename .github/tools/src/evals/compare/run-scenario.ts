import path from "node:path";
import type { C4Observation } from "./shims/survivors.ts";
import { createSandbox } from "./fixture.ts";
import { normalizeBytes } from "./normalize.ts";
import { compareObservations, type Observation } from "./diff.ts";
import {
  captureServiceLifecycle,
  copyC4,
  type ServiceLifecycleHandle,
} from "./provider/shim-lifecycle.ts";
import { snapshotTree } from "./snapshot.ts";
import { runCli, type Cli } from "./spawn.ts";
import type { Scenario, ScenarioContext, ScenarioService } from "./scenario.ts";

export type SideObservation = Observation & {
  signal: NodeJS.Signals | null;
  error?: string;
};
export type Verdict =
  | { status: "match" }
  | { status: "diff"; differences: string[] }
  | { status: "inconclusive"; reason: string };

/** Prepare, run and tear down one isolated side, even when setup or execution fails. */
export async function runSide(
  scenario: Scenario,
  cli: Cli,
  options: { repoRoot: string },
): Promise<SideObservation> {
  const result: SideObservation = {
    exitCode: -1,
    signal: null,
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
    files: new Map(),
    records: new Map(),
  };
  let sandbox: ReturnType<typeof createSandbox> | undefined;
  let ctx: ScenarioContext | undefined;
  let service: ScenarioService | undefined;
  let lifecycle: ServiceLifecycleHandle | undefined;
  let observedService = false;
  let c4: C4Observation | undefined;
  const observationErrors: string[] = [];
  const exactRecords = new Map<string, Buffer>();
  try {
    sandbox = createSandbox();
    ctx = {
      sandbox,
      repoRoot: options.repoRoot,
    };
    await scenario.setup(ctx);
    service = await scenario.services?.(ctx);
    if (service) {
      lifecycle = captureServiceLifecycle(service);
      observedService = lifecycle.observedService;
    }
    const args = await scenario.args(ctx);
    const env =
      typeof scenario.env === "function" ? scenario.env(ctx) : scenario.env;
    const resolved: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries({ ...env, ...service?.env })) {
      if (value !== undefined)
        resolved[key] = value.includes("${sandbox}")
          ? value
              .replaceAll("${sandbox}", sandbox.root)
              .replaceAll("/", path.sep)
          : value;
    }
    const cwd =
      typeof scenario.cwd === "function" ? scenario.cwd(ctx) : scenario.cwd;
    const run = await runCli(cli, args, {
      cwd: cwd ? path.resolve(sandbox.root, cwd) : sandbox.root,
      env: resolved,
      timeoutMs: scenario.timeoutMs ?? 120000,
    });
    result.exitCode = run.exitCode;
    result.signal = run.signal;
    result.stdout = run.stdout;
    result.stderr = run.stderr;
    if (run.timedOut)
      result.error = `timed out after ${scenario.timeoutMs ?? 120000}ms`;
    if (!run.timedOut && !run.signal)
      result.files = snapshotTree(sandbox.root, {
        exclude: scenario.snapshotExclude,
      });
  } catch (error) {
    result.error ??= error instanceof Error ? error.message : String(error);
  } finally {
    if (lifecycle) {
      const completed = await lifecycle.complete();
      c4 = completed.c4;
      observationErrors.push(...completed.observationErrors);
      for (const [name, bytes] of completed.records)
        result.records!.set(name, bytes);
      for (const [name, bytes] of completed.exactRecords)
        exactRecords.set(name, bytes);
      if (completed.finishError !== undefined) {
        result.error ??=
          completed.finishError instanceof Error
            ? completed.finishError.message
            : String(completed.finishError);
      }
    }
    if (sandbox) {
      try {
        if (scenario.normalize) scenario.normalize(result, ctx!);
        else {
          const root = sandbox.root;
          const mask = (bytes: Buffer) =>
            normalizeBytes(bytes, { root, extra: scenario.masks });
          result.stdout = mask(result.stdout);
          result.stderr = mask(result.stderr);
          for (const [name, entry] of result.files)
            result.files.set(name, {
              kind: entry.kind,
              bytes: mask(entry.bytes),
            });
          for (const [name, bytes] of result.records!)
            result.records!.set(name, mask(bytes));
        }
      } catch (error) {
        result.error ??= error instanceof Error ? error.message : String(error);
        if (observedService) observationErrors.push("C4 normalization failed");
      } finally {
        try {
          sandbox.dispose();
        } catch (error) {
          result.error ??=
            error instanceof Error ? error.message : String(error);
          if (observedService)
            observationErrors.push("C4 sandbox disposal failed");
        }
      }
    }
  }
  // Neither custom normalization nor sandbox disposal can reach retained evidence.
  delete result.c4;
  delete result.exactRecords;
  if (observedService)
    result.c4 = copyC4({
      survivors: c4?.survivors ?? [],
      problems: c4?.problems ?? [],
      observationErrors: [
        ...(c4?.observationErrors ?? []),
        ...observationErrors,
      ],
    });
  if (exactRecords.size)
    result.exactRecords = new Map(
      [...exactRecords].map(([name, bytes]) => [name, Buffer.from(bytes)]),
    );
  return result;
}

/** Positive C4 evidence wins over equality and ordinary execution errors. */
export function judge(left: SideObservation, right: SideObservation): Verdict {
  const positives: string[] = [],
    diagnostics: string[] = [];
  for (const [name, side] of [
    ["left", left],
    ["right", right],
  ] as const) {
    const c4 = side.c4;
    for (const problem of c4?.problems ?? [])
      positives.push(name + ": " + problem);
    if (!c4?.problems.length)
      for (const survivor of c4?.survivors ?? [])
        positives.push(
          name +
            ": survivor " +
            survivor.role +
            " of " +
            survivor.lane +
            ": pid " +
            survivor.pid,
        );
    if (side.error) diagnostics.push(name + ": " + side.error);
    if (side.signal)
      diagnostics.push(name + ": terminated by signal " + side.signal);
    for (const error of c4?.observationErrors ?? [])
      diagnostics.push(name + ": " + error);
  }
  if (positives.length)
    return { status: "diff", differences: [...positives, ...diagnostics] };
  if (diagnostics.length)
    return { status: "inconclusive", reason: diagnostics[0]! };
  const differences = compareObservations(left, right, {
    alreadyNormalized: true,
  });
  return differences.length
    ? { status: "diff", differences }
    : { status: "match" };
}
