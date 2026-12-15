import { mkdir } from "node:fs/promises";
import { posix } from "node:path";
import { performance } from "node:perf_hooks";
import { preflightArtifacts } from "../../evidence/artifacts.ts";
import type { Case } from "../../evidence/bindings.ts";
import { decodeCase, strictJSON } from "../../evidence/validate.ts";
import { FlagSet } from "../../flags/flagset.ts";
import { parseVerbFlags } from "../../flags/usage.ts";
import { message } from "../../platform/error-message.ts";
import { fromNodeError, isNotExist } from "../../platform/fs-error.ts";
import { nodeFsPath } from "../../platform/fs-path.ts";
import { encodeByteString } from "../../encoding/byte-string.ts";
import { marshal, sortedMap } from "../../encoding/json-write.ts";
import {
  validateObserveCliCapabilities,
  type ObservationCapabilities,
} from "../../observation/capabilities.ts";
import {
  readObservationFailure,
  run as observeProvider,
} from "../../observation/run.ts";
import { readBounded, type Selection } from "../../observation/stage.ts";
import { readConfigurationInputBounded } from "../../packet/controlled-input.ts";
import {
  selectObservationInputs,
  validObservationAsset,
} from "../../packet/observation.ts";
import {
  RUBRIC_FILE,
  targetForAsset,
  type PacketTarget,
} from "../../packet/target.ts";
import {
  classFromKind,
  executionOutcome,
  laneEnd,
  laneStart,
} from "../../progress/events.ts";
import { addProgressFlag } from "../../progress/flag.ts";
import { startProgressSession } from "../../progress/session.ts";
import type { openProgress as openSink } from "../../progress/sink.ts";
import { providerSecrets } from "../../provider/environment.ts";
import { maxRawOutputBytes } from "../../provider/redaction.ts";
import type { Lane } from "../../provider/types.ts";
import { lookPath } from "../../process/resolve.ts";
import { resolveRepoPaths } from "../../repo/paths.ts";
import { MaxNormalizedScorecardBytes } from "../../results/kind.ts";
import { observationGraderSchema } from "../../results/observation-schema.ts";
import { assetKind, request, type Transport } from "../../run/run.ts";
import { validateStoredObservationRoot } from "../../runs/observation.ts";
import { publishMetadata } from "../../storage/publication.ts";
import { openRoot, type Root } from "../../storage/root.ts";
import { defaultCycleTimeout } from "../cycle-flags.ts";
import type { Io } from "../io.ts";
import { publishScorecard } from "../publish-scorecard.ts";
import { retainedRunReader } from "../retained-reader.ts";

// The process cleanup budget of each provider, one second in nanoseconds.
const cleanupTimeout = 1_000_000_000n;
// A credential below this many bytes is forwarded but never redacted.
const redactionFloor = 8;

interface Runner {
  name: Lane;
  model: string;
  executable: string;
}

/** The collaborators of the verb; the registered verb supplies the real ones. */
export interface ObserveDependencies {
  lookup: (name: Lane) => string;
  /** Replaces the provider launch of every stage. */
  transport?: Transport;
  /** A monotonic clock in milliseconds, for the progress durations. */
  now?: () => number;
  /** Replaces the progress sink, so a test can watch it close. */
  openProgress?: typeof openSink;
}

async function fallback<T>(
  first: () => Promise<T>,
  next: () => Promise<T>,
): Promise<T> {
  try {
    return await first();
  } catch (cause) {
    // Only absence falls through; an unreadable or oversized file is final.
    if (!isNotExist(cause)) throw cause;
    return next();
  }
}

/**
 * The scenario bank: the packet's captured `_eval/bank.md`, else the bank of
 * the asset the case names, else that asset's legacy bank location.
 */
function readBank(root: Root, header: Case): Promise<Uint8Array> {
  const read = (rel: string) =>
    readConfigurationInputBounded(root, rel, maxRawOutputBytes);
  return fallback(
    () => read("_eval/bank.md"),
    () => {
      let subject: PacketTarget;
      try {
        subject = targetForAsset(header.asset);
      } catch {
        throw new Error("invalid standalone observation asset");
      }
      return fallback(
        () => read(subject.bank),
        () =>
          fallback(
            () => read(posix.join("evals/skills", subject.name + ".md")),
            () =>
              read(posix.join(".claude/evals/skills", subject.name + ".md")),
          ),
      );
    },
  );
}

function observationSelection(
  runner: Runner,
  configuration: string,
  c: Case,
  env: NodeJS.ProcessEnv,
  capabilities: ObservationCapabilities,
): Selection {
  const kind = assetKind(c.asset);
  return {
    readInput: readConfigurationInputBounded,
    name: runner.name,
    model: runner.model,
    configuration,
    ...capabilities,
    kind,
    schema: observationGraderSchema(c, runner.name, configuration, kind),
    artifacts: null,
    // Each stage gets its own request, so one turn's declared outputs never
    // reach another turn or the grader.
    transport: (artifacts) =>
      request({ ...runner, cleanupTimeout, env, artifacts }),
    validateRetained: (output, card) =>
      validateStoredObservationRoot(retainedRunReader, output, card),
    publishCard: publishScorecard,
    env,
  };
}

/**
 * Observes one case on every provider given a model, in claude, codex,
 * copilot order: each subject turn and the grader run as separate provider
 * processes, and the retained evidence lands in a new `--output` directory.
 *
 * A flag error, a missing requirement and every refusal before the first
 * provider starts exit 2. A provider that fails prints `<provider>: <error>`,
 * leaves `<provider>.observation-failure.txt`, and makes the exit 1; the
 * providers after it still run unless the signal has ended. Execution stays
 * opt-in, so older scorecards remain readable without being recertified as
 * observed behavior.
 */
export async function run(argv: string[], io: Io): Promise<number> {
  return runObserve(argv, io, {
    lookup: (name) =>
      lookPath(name, {
        env: io.env,
        platform: process.platform,
        cwd: io.cwd,
      }),
  });
}

/** `run` with its collaborators supplied by the caller. */
export async function runObserve(
  argv: string[],
  io: Io,
  deps: ObserveDependencies,
): Promise<number> {
  const now = deps.now ?? (() => performance.now());
  const flags = new FlagSet("evals observe");
  const packet = flags.string("packet", "", "captured configuration packet");
  const casePath = flags.string(
    "case",
    "",
    "independently authored case JSON (version 1 or 2)",
  );
  const output = flags.string("output", "", "new scenario result directory");
  const configuration = flags.string(
    "configuration",
    "with_skill",
    "with_skill, old_skill, or without_skill",
  );
  const timeout = flags.duration(
    "timeout",
    defaultCycleTimeout,
    "timeout per subject turn and grader",
  );
  const claude = flags.string("claude", "", "Claude model");
  const codex = flags.string("codex", "", "Codex model");
  const codexToolFree = flags.bool(
    "codex-tool-free",
    false,
    "disable Codex tools and supply case files inline",
  );
  const codexPlanTool = flags.bool(
    "codex-plan-tool",
    false,
    "give Codex subject turns the update_plan todo-list tool and record its lists",
  );
  const claudeTaskTools = flags.bool(
    "claude-task-tools",
    false,
    "give Claude subject turns read and task tools only and record their task lists",
  );
  const copilot = flags.string("copilot", "", "Copilot model");
  const agy = flags.string("agy", "", "Antigravity (agy) model");
  const progress = addProgressFlag(flags);
  const parsed = parseVerbFlags(flags, argv, io);
  if (parsed.status !== "ok") return parsed.status === "help" ? 0 : 2;
  const stdout = (text: string) => void io.stdout.write(encodeByteString(text));
  const stderr = (text: string) => void io.stderr.write(encodeByteString(text));
  if (
    flags.args().length !== 0 ||
    packet.value === "" ||
    casePath.value === "" ||
    output.value === "" ||
    timeout.value <= 0n ||
    !["with_skill", "old_skill", "without_skill"].includes(configuration.value)
  ) {
    stderr(
      "evals observe: require --packet, --case, --output, valid configuration and positive timeout\n",
    );
    return 2;
  }
  const fail = (cause: unknown) => {
    stderr(`evals observe: ${message(cause)}\n`);
    return 2;
  };

  let root: Root | undefined;
  try {
    resolveRepoPaths(
      "",
      [
        { name: "packet", value: packet },
        { name: "case", value: casePath },
        { name: "output", value: output },
      ],
      io.cwd,
    );
    root = await openRoot(packet.value);
    const caseBytes = await readBounded(
      casePath.value,
      MaxNormalizedScorecardBytes,
    );
    // Only the asset is needed before the bank; the case is validated against
    // the bank once both are read.
    const header = strictJSON(caseBytes, "Case");
    const bank = await readBank(root, header);
    const packetRoot = root;
    const readRubric = (rel: string) =>
      readConfigurationInputBounded(
        packetRoot,
        rel,
        MaxNormalizedScorecardBytes,
      );
    const rubric = await fallback(
      () => readRubric("_eval/rubric.md"),
      () => readRubric(RUBRIC_FILE),
    );
    const c = decodeCase(caseBytes, bank, validObservationAsset);
    const capabilities: ObservationCapabilities = {
      codexToolFree: codexToolFree.value,
      codexPlanTool: codexPlanTool.value,
      claudeTaskTools: claudeTaskTools.value,
    };
    validateObserveCliCapabilities({
      claude: claude.value,
      codex: codex.value,
      copilot: copilot.value,
      caseVersion: c.version,
      hasArtifacts: Boolean(c.artifacts?.length),
      capabilities,
    });
    const { files } = await selectObservationInputs(root, {
      asset: c.asset,
      configuration: configuration.value,
      files: c.files ?? [],
      maxBytes: maxRawOutputBytes,
    });
    preflightArtifacts(c, files);

    const runners: Runner[] = [];
    for (const [name, model] of [
      ["claude", claude.value],
      ["codex", codex.value],
      ["copilot", copilot.value],
      ["agy", agy.value],
    ] as const) {
      if (model === "") continue;
      const executable = deps.lookup(name);
      runners.push({ name, model, executable });
    }
    if (runners.length === 0) throw new Error("select at least one provider");
    // Replacing a tiny value would destroy evidence, so such a credential
    // stays in what is retained. Say so up front, by name only, so the
    // operator knows before sharing.
    for (const runner of runners) {
      const { short } = providerSecrets(runner.name, io.env);
      if (short.length > 0)
        stderr(
          `evals observe: ${runner.name}: ${short.join(", ")} shorter than ${redactionFloor} bytes; forwarded and not redacted from retained evidence\n`,
        );
    }
    const encoded: Record<string, unknown> = {};
    for (const [name, data] of files)
      Object.defineProperty(encoded, name, {
        value: Buffer.from(data).toString("base64"),
        enumerable: true,
      });
    const inputs = encodeByteString(marshal(sortedMap(encoded)));
    if (inputs.byteLength > maxRawOutputBytes)
      throw new Error("observation inputs exceed retained evidence limit");
    // Exclusive directory creation makes every retained run immutable to reruns.
    try {
      await mkdir(nodeFsPath(output.value), { mode: 0o700 });
    } catch (cause) {
      throw fromNodeError(
        "mkdir",
        output.value,
        cause as NodeJS.ErrnoException,
      );
    }
    for (const [name, data] of [
      ["observation.case.json", caseBytes],
      ["observation.bank.md", bank],
      ["observation.rubric.md", rubric],
      ["observation.inputs.json", inputs],
    ] as const)
      await publishMetadata(output.value, name, data);

    // Every refusal above exits before the stream opens, so a refused run
    // leaves no progress file. The observation writes its evidence into
    // --output, and --packet is its input, so a target that shares either
    // path is never opened.
    let skill: string | undefined;
    try {
      skill = targetForAsset(c.asset).name;
    } catch {
      // An asset that names no skill leaves the key out.
    }
    // A failing start reading leaves before the loop, so it never ends the
    // session and exits 2 through the refusal path below.
    const session = startProgressSession({
      target: progress(),
      context: { verb: "observe", cwd: io.cwd, stderr: io.stderr },
      directories: [output.value, packet.value],
      start: {
        ...(skill === undefined ? {} : { skill }),
        scenarios: [c.scenario],
        configurations: [configuration.value],
        lanes: runners.map(({ name, model }) => ({ lane: name, model })),
      },
      ...(deps.openProgress === undefined ? {} : { open: deps.openProgress }),
      now,
    });
    let exit = 0;
    let completed = false;
    const failures: string[] = [];
    try {
      for (const runner of runners) {
        const stages = deps.transport
          ? { transport: deps.transport }
          : undefined;
        const laneStarted = now();
        session.emit(
          laneStart({
            scenario: c.scenario,
            configuration: configuration.value,
            lane: runner.name,
            model: runner.model,
          }),
        );
        let failure: string | undefined;
        let resolvedModel: string | undefined;
        try {
          const outcome = await observeProvider(
            io.signal,
            observationSelection(
              runner,
              configuration.value,
              c,
              io.env,
              capabilities,
            ),
            c,
            caseBytes,
            bank,
            rubric,
            inputs,
            files,
            output.value,
            timeout.value,
            io.stderr,
            stages,
          );
          resolvedModel = outcome.resolvedModel;
          stdout(
            `${runner.name}: observed evidence complete (quality requires review)\n`,
          );
        } catch (cause) {
          const text = message(cause);
          stderr(`${runner.name}: ${text}\n`);
          try {
            await publishMetadata(
              output.value,
              `${runner.name}.observation-failure.txt`,
              encodeByteString(text + "\n"),
            );
          } catch {
            // The failure is already on stderr; its file is best effort.
          }
          exit = 1;
          const attribution = readObservationFailure(cause, io.signal);
          failure = attribution.failureKind;
          resolvedModel = attribution.resolvedModel;
          failures.push(failure);
        }
        session.emit(
          laneEnd({
            scenario: c.scenario,
            configuration: configuration.value,
            lane: runner.name,
            model: runner.model,
            ...(resolvedModel === undefined ? {} : { resolvedModel }),
            outcome: failure === undefined ? "ok" : classFromKind(failure),
            durationMs: Math.trunc(now() - laneStarted),
            ...(failure === undefined ? {} : { failureKind: failure }),
          }),
        );
        if (io.signal.aborted) break;
      }
      completed = true;
    } finally {
      // A rejection leaves through the refusal path below, which exits 2.
      const code = completed ? exit : 2;
      const first = completed ? failures[0] : "process";
      session.end({
        outcome: completed ? executionOutcome(failures, "", code) : "process",
        exit: code,
        ...(first === undefined ? {} : { failureKind: first }),
      });
    }
    return exit;
  } catch (cause) {
    return fail(cause);
  } finally {
    try {
      await root?.close();
    } catch {
      // Nothing is read from the packet after this point.
    }
  }
}
