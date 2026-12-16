import { encodeByteString } from "../../encoding/byte-string.ts";
import { terminalLiteral } from "../../encoding/text.ts";
import { message } from "../../platform/error-message.ts";
import { executionOutcome, type Outcome } from "../../progress/events.ts";
import { startProgressSession } from "../../progress/session.ts";
import { openOutputs } from "../../run/outputs.ts";
import { Failure, launch, type Dependencies } from "../../run/run.ts";
import type { Io } from "../io.ts";
import {
  prepareWorkspace,
  type WorkspacePreparationDependencies,
} from "../workspace-preparation.ts";

/** Production uses the real provider, clock, resolver, platform and staging. */
export type WorkspaceDependencies = Dependencies &
  WorkspacePreparationDependencies;

/** Launch one prepared workspace heading and retain each lane independently. */
export async function run(
  argv: string[],
  io: Io,
  deps: WorkspaceDependencies = {},
): Promise<number> {
  const prepared = await prepareWorkspace(argv, io, deps);
  if (typeof prepared === "number") return prepared;
  const {
    smoke,
    fixture,
    hostRepoRoot,
    outputRoot,
    laneDir,
    packetDir,
    timeout,
    selections,
  } = prepared;
  const configuration = "with_skill";
  const stdout = (line: string) =>
    io.stdout.write(encodeByteString(line + "\n"));
  stdout(
    `Workspace smoke ${smoke.bank} ## ${smoke.scenario} -> ${terminalLiteral(outputRoot)}`,
  );
  for (const selection of selections) {
    selection.workspaceSmoke = smoke;
    selection.workspace = fixture;
    selection.hostRepoRoot = hostRepoRoot;
    selection.cycleOutputDir = outputRoot;
    selection.configuration = configuration;
    selection.subScenarioChunkSize = 0;
  }
  try {
    openOutputs(laneDir, selections);
  } catch (cause) {
    io.stderr.write(
      encodeByteString(
        "evals workspace: prepare outputs: " + message(cause) + "\n",
      ),
    );
    return 1;
  }
  const { scenario, skill } = smoke;
  const session = prepared.progress
    ? startProgressSession({
        target: prepared.progress,
        context: { verb: "workspace", cwd: io.cwd, stderr: io.stderr },
        directories: [outputRoot],
        start: {
          skill,
          scenarios: [scenario],
          configurations: [configuration],
          lanes: selections.map(({ name, model }) => ({ lane: name, model })),
        },
      })
    : undefined;
  let exit = 1;
  let outcome: Outcome = "process";
  const failures: string[] = [];
  try {
    // The lane reads its prompt from the frozen packet.
    const results = await launch(
      io.signal,
      selections,
      packetDir,
      new Uint8Array(),
      timeout,
      deps,
      session && { scenario, configuration, emit: session.emit },
    );
    for (const { name, err, warnings } of results) {
      if (err !== null) {
        failures.push(err instanceof Failure ? err.kind : "");
        stdout(`${name}: failed: ${message(err)}`);
      } else if (warnings.length)
        stdout(
          `${name}: ok (warning: ${terminalLiteral(warnings.join("; "))})`,
        );
      else stdout(`${name}: ok`);
    }
    exit = failures.length ? 1 : 0;
    outcome = executionOutcome(failures, "", exit);
    return exit;
  } finally {
    session?.end({
      outcome,
      exit,
      ...(failures.length > 0 && { failureKind: failures[0] }),
    });
  }
}
