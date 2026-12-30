import { randomUUID } from "node:crypto";
import { join, sep } from "node:path";
import { subjectInputPacketPath } from "../bank/subject-input.ts";
import { message } from "../platform/error-message.ts";
import { own } from "../encoding/record.ts";
import { sortBytes, trimSpace } from "../encoding/text.ts";
import { maxRawOutputBytes } from "../provider/redaction.ts";
import {
  identifyConfiguration,
  type ConfigurationIdentity,
  type ConfigurationInput,
} from "../packet/identity.ts";
import type { CostStat, Lane } from "../results/aggregate.ts";
import {
  classifyLanes,
  comparisonEligible,
} from "../results/classification.ts";
import { loadAggregateLeaf, type AggregateLeaf } from "../runs/aggregate.ts";
import { readInputBounded } from "../runs/reader.ts";
import type { CycleRecord } from "../runs/schema.ts";
import {
  engineIdentity,
  None,
  TerminalFile,
  Unknown,
  writeTerminal,
  type EngineIdentity,
  type TerminalEvidence,
  type TerminalLaneRequest,
  type TerminalMetadata,
} from "../runs/terminal.ts";
import { mkdirAll } from "../storage/directories.ts";
import {
  openRoot,
  type ReadDirOptions,
  type Root,
  type RootedFile,
} from "../storage/root.ts";
import { artifactLanes, artifactPlan, type RootOpener } from "./artifacts.ts";
import { readBundledFixture } from "./bundled-fixtures.ts";
import {
  cyclePaired,
  cycleScenarios,
  effectiveGraderModel,
  effectiveGraderEffort,
  effectiveScenarioConcurrency,
  effectiveSubScenarioChunkSize,
  packetDir,
  providerNames,
  RecordFile,
  resultDir,
  Status,
  subject,
  type Config,
  type ConfigurationRecord,
  type CycleMilestone,
  type Dependencies,
  type Failure,
  type Outcome,
  type Source,
  type Warning,
} from "./config.ts";
import { publishRecord, verifyPackets } from "./digest.ts";
import { preflightCycleHooks } from "./hook-preflight.ts";
import { abandonPackets, preparePackets } from "./packets.ts";
import { preflight } from "./preflight.ts";
import { unsuppliedReadWarnings } from "../run/unsupplied-read-warnings.ts";
import { SymlinkError, sourceFor, worktreeProvenance } from "./source.ts";
import { workspaceSupportError } from "../provider/argv.ts";
import { workspacePlan } from "./workspace.ts";

const asError = (cause: unknown): Error =>
  cause instanceof Error ? cause : new Error(String(cause));

const wrap = (prefix: string, cause: unknown): Error =>
  new Error(`${prefix}: ${message(cause)}`, { cause });

const zeroCost = (): CostStat => ({
  N: 0,
  Mean: 0,
  Min: 0n,
  Max: 0n,
  Spread: 0n,
});

/**
 * The lane of a provider whose cards could not be aggregated. Its verdict is
 * empty rather than the "error" an aggregated empty lane carries, so the
 * classifier reports the lane as incomplete.
 */
function unreadLane(provider: string): Lane {
  return {
    Provider: provider,
    RequestedModel: "",
    ReportedModels: null,
    N: 0,
    Overall: 0,
    MinScenario: 0,
    Verdict: "",
    ByCriterion: {},
    ScenarioOveralls: null,
    Recommendations: null,
    TopFixes: null,
    Missing: null,
    Diagnostics: null,
    Assertions: { Passed: 0, Total: 0 },
    ScenarioAssertions: null,
    AdjudicatedAssertions: { Passed: 0, Total: 0 },
    DurationMS: zeroCost(),
    Tokens: zeroCost(),
  };
}

/**
 * Identifies a packet built without controlled roles. The paths take the
 * controlled packet's names, so an unchanged bank, rubric or skill has the same
 * digest in both. The harness and shared digests differ, because the two
 * builders stage different files for those roles, so the identities do too.
 * The roster and category exist only inside the rendered prompt, so there is no
 * fixture to identify and the prompt digest binds them.
 */
async function legacyIdentity(
  packet: string,
  files: readonly string[] | undefined,
  target: ReturnType<typeof subject>,
  scenario: string,
): Promise<ConfigurationIdentity | typeof Unknown> {
  if (files === undefined || files.length === 0) return Unknown;
  let root: Root | undefined;
  try {
    root = await openRoot(packet);
    const data = new Map<string, Uint8Array>();
    const inputs: ConfigurationInput[] = [];
    for (const file of files) {
      // The grader's aliases under `_eval/` hold the same bytes.
      if (file === target.bank || file === target.rubric) continue;
      const path = file === target.runner ? "_eval/runner.md" : file;
      const role =
        path === "_eval/bank.md" || path === subjectInputPacketPath
          ? "bank"
          : path === "_eval/rubric.md"
            ? "rubric"
            : path === "_eval/runner.md"
              ? "harness"
              : target.owns(path)
                ? "skill"
                : "shared";
      data.set(path, await readInputBounded(root, file, maxRawOutputBytes));
      inputs.push({ path, role });
    }
    return {
      ...identifyConfiguration(data, inputs, scenario),
      fixture: None,
    };
  } catch {
    return Unknown;
  } finally {
    await root?.close();
  }
}

/** Composes what the terminal record says about the cycle beside its files. */
function terminalMetadata(
  cycle: Config,
  record: CycleRecord,
  configurations: readonly ConfigurationRecord[],
  identities: ReadonlyMap<string, ConfigurationIdentity | typeof Unknown>,
  chunkSize: number,
  engine: EngineIdentity,
  evidence: TerminalEvidence,
  versions: TerminalMetadata["cliVersions"],
): TerminalMetadata {
  const scenarios = cycleScenarios(cycle);
  const source = record.source ?? {};
  const known = (value: unknown): string =>
    typeof value === "string" && value !== "" ? value : Unknown;
  const digests = new Map(
    evidence.files.map((file) => [file.path, file.digest]),
  );
  return {
    skill: {
      name: record.name,
      asset: record.asset,
      digest: known(record.digest),
      source: {
        kind: known(source["kind"]),
        ref: source["kind"] === "ref" ? known(source["ref"]) : None,
        commit: known(source["commit"]),
        // A ref is exported from its commit, so nothing uncommitted reaches it.
        dirty:
          source["kind"] === "ref"
            ? false
            : typeof source["dirty"] === "boolean"
              ? source["dirty"]
              : Unknown,
      },
    },
    control:
      record.control === null
        ? None
        : {
            configuration: record.control.configuration,
            digest:
              record.control.configuration === "without_skill"
                ? None
                : known(record.control.digest),
          },
    scenarios: [...scenarios],
    scenarioSubset: record.scenarioSubset === true,
    controlsSkipped: record.controlsSkipped === true,
    providers: cycle.providers.map((p) => {
      const { subject, grader } = evidence.stages[p.name]!;
      return {
        lane: p.name,
        subject: {
          provider: p.name,
          requestedModel: p.model || Unknown,
          requestedEffort: p.effort ?? None,
          ...subject,
        },
        grader: {
          provider: p.graderProvider ?? p.name,
          requestedModel: effectiveGraderModel(p) || Unknown,
          requestedEffort: effectiveGraderEffort(p) ?? None,
          ...grader,
        },
      };
    }),
    packets: scenarios.flatMap((scenario) =>
      configurations.map((configuration) => {
        const packet = rootPath(configuration, `packets/${scenario}`);
        const promptDigest = digests.get(`${packet}/prompt.md`);
        return {
          configuration: configuration.name,
          scenario,
          identity: identities.get(packet) ?? Unknown,
          // An absent file in a present packet means the bank declares none.
          subjectInputDigest:
            digests.get(`${packet}/${subjectInputPacketPath}`) ??
            (promptDigest === undefined ? Unknown : None),
          promptDigest: promptDigest ?? Unknown,
        };
      }),
    ),
    subScenarioChunkSize: chunkSize,
    imageDigest: None,
    agxDigest: None,
    fixtureDigest: None,
    platform: process.platform,
    architecture: process.arch,
    nodeVersion: process.version,
    cliVersions: versions,
    engine,
  };
}

/** A path inside a configuration, relative to the cycle's output root. */
const rootPath = (configuration: ConfigurationRecord, path: string) =>
  configuration.root === "." ? path : `${configuration.root}/${path}`;

/** Asks each provider without a retained version once, and never fails. */
async function providerVersions(
  cycle: Config,
  retained: TerminalEvidence["cliVersions"],
  probe: Dependencies["providerVersion"],
  signal: AbortSignal,
): Promise<TerminalMetadata["cliVersions"]> {
  const used = new Set(
    cycle.providers.flatMap((p) => [p.name, p.graderProvider ?? p.name]),
  );
  return Promise.all(
    sortBytes([...used]).map(async (provider) => {
      if (retained[provider] !== undefined)
        return { provider, versions: retained[provider] };
      let version: string | undefined;
      try {
        if (!signal.aborted) version = await probe?.(provider, signal);
      } catch {
        // The version stays unknown.
      }
      return { provider, versions: version ? [version] : Unknown };
    }),
  );
}

/**
 * Reports whether every lane of one configuration kept a readable card, and the
 * grade that binds it to its delivery. A card still counts when it awaits
 * review, has an invalid or unproven assertion, or cannot be combined with
 * another: those make it ineligible, not missing. A card that could not be read
 * is in neither list.
 */
function keptEvidence(
  leaf: AggregateLeaf,
  scenarios: readonly string[],
  providers: readonly string[],
  directoryOf: (scenario: string) => string,
  files: ReadonlySet<string>,
): boolean {
  const graded = (provider: string, scenario: string) => {
    const stem = `${directoryOf(scenario)}/${provider}.attempt-`;
    const suffix = ".delivery-grade.json";
    return [...files].some(
      (file) =>
        file.startsWith(stem) &&
        file.endsWith(suffix) &&
        files.has(`${file.slice(0, -suffix.length)}.delivery.json`),
    );
  };
  return providers.every((provider) => {
    const accepted = own(leaf.Cards, provider) ?? {};
    const excluded = own(leaf.ExcludedCards, provider) ?? {};
    const validity = own(leaf.Validity ?? {}, provider) ?? {};
    const kept = scenarios.flatMap((scenario) => {
      const card = own(accepted, scenario) ?? own(excluded, scenario)?.Card;
      return card ? [{ scenario, card }] : [];
    });
    // An injected loader may summarize its lanes without returning the cards.
    const scored = leaf.Lanes.find((lane) => lane.Provider === provider)?.N;
    return (
      Math.max(kept.length, scored ?? 0) >= scenarios.length &&
      kept.every(
        ({ scenario, card }) =>
          // Only a card with a recorded delivery has a grade binding.
          !(card.deliveryVersion || own(validity, scenario)) ||
          graded(provider, scenario),
      )
    );
  });
}

/** Use the same role bindings for fresh current and control leaves. */
export function loadCycleLeaf(
  reader: Dependencies["reader"],
  output: string,
  scenarios: readonly string[],
  providers: readonly string[],
  asset: string,
  lanes: Config["providers"],
) {
  const cross = lanes.filter((p) => p.graderProvider !== undefined);
  return loadAggregateLeaf(
    reader,
    output,
    scenarios,
    providers,
    asset,
    "",
    Object.fromEntries(cross.map((p) => [p.name, p.model])),
    null,
    "",
    false,
    Object.fromEntries(cross.map((p) => [p.name, effectiveGraderModel(p)])),
    Object.fromEntries(
      cross.map((p) => [
        p.name,
        { subject: p.effort, grader: effectiveGraderEffort(p) },
      ]),
    ),
    Object.fromEntries(lanes.map((p) => [p.name, p.graderProvider ?? p.name])),
  );
}

/**
 * Runs one cycle and returns its domain disposition and evidence. `env` is
 * supplies the concurrency override and the provider executable search path
 * when no preflight hook is supplied.
 *
 * The record is published only after every packet is proven to hold the
 * digested bytes, and before the first provider starts, so a retained card
 * always has the identity it was produced under beside it.
 *
 * A missing `launch` hook is a caller defect, not a cycle outcome: the call
 * rejects when the first launch is reached.
 */
export async function run(
  signal: AbortSignal,
  config: Config,
  deps: Dependencies,
  env: Readonly<Record<string, string | undefined>>,
): Promise<Outcome> {
  const outcome: Outcome = {
    classification: { Status: "", Reason: "", RetestRecommended: false },
    // Every return below assigns the status.
    status: Status.Incomplete,
    err: null,
    diagnostics: null,
    report: null,
    failures: null,
    record: null,
    comparison: "",
  };
  const diagnose = (errors: readonly Error[] | null) => {
    if (errors !== null && errors.length !== 0)
      (outcome.diagnostics ??= []).push(...errors);
  };
  const fail = (status: Status, err: Error): Outcome => {
    outcome.status = status;
    outcome.err = err;
    diagnose([err]);
    return outcome;
  };

  let scenarioConcurrency: number;
  let chunkSize: number;
  try {
    scenarioConcurrency = effectiveScenarioConcurrency(config, env);
    chunkSize = effectiveSubScenarioChunkSize(config, env);
  } catch (cause) {
    return fail(Status.ArgumentRejected, asError(cause));
  }
  let source: Source;
  try {
    source = await sourceFor(signal, config, deps.exportSymlink);
  } catch (cause) {
    // No rerun on this host can recreate the link, so it is the request
    // that is refused, not the environment.
    return fail(
      cause instanceof SymlinkError
        ? Status.ArgumentRejected
        : Status.PreflightRejected,
      asError(cause),
    );
  }
  let removed = false;
  const removeSource = async () => {
    if (removed) return;
    removed = true;
    try {
      await source.remove();
    } catch (cause) {
      diagnose([
        wrap(`warning: could not remove ref export ${source.root}`, cause),
      ]);
    }
  };

  try {
    // Preflight and every packet read the source; with a ref that is the
    // export, never the live checkout. The caller's config stays as it was.
    const cycle: Config = { ...config, repoRoot: source.root };
    try {
      if (deps.preflight) await deps.preflight(cycle);
      else preflight(cycle, env);
    } catch (cause) {
      return fail(Status.PreflightRejected, asError(cause));
    }

    // Read before any work, so an engine edited during a long cycle is not
    // recorded as the one that ran.
    const engine = engineIdentity();
    const scenarios = cycleScenarios(cycle);
    const paired = cyclePaired(cycle);
    const cycleSubject = subject(cycle);

    // Share one confined Root and cached bank bytes across artifactPlan and
    // workspacePlan so the scenario bank is read and walked once per cycle.
    let sharedRepoRoot: Root | undefined;
    let cachedBank:
      | { bytes: Buffer; stat: Awaited<ReturnType<RootedFile["stat"]>> }
      | undefined;
    const dirCache = new Map<
      string,
      Promise<readonly { name: string; isDirectory: boolean }[]>
    >();
    const lstatCache = new Map<string, ReturnType<Root["lstat"]>>();
    const statCache = new Map<string, ReturnType<Root["stat"]>>();
    const readlinkCache = new Map<string, ReturnType<Root["readlink"]>>();
    const openBankRoot: RootOpener = async (dir) => {
      if (dir !== cycle.repoRoot || cycleSubject.kind !== "skill")
        return openRoot(dir);
      sharedRepoRoot ??= await openRoot(dir);
      const real = sharedRepoRoot;
      return {
        async open(name, flags) {
          const normalized =
            process.platform === "win32" ? name.replaceAll("\\", "/") : name;
          if (normalized !== cycleSubject.bank) return real.open(name, flags);
          if (cachedBank !== undefined) {
            const { bytes, stat } = cachedBank;
            let offset = 0;
            return {
              name,
              fd: -1,
              stat: (async () => stat) as RootedFile["stat"],
              async read(buffer, destOffset, length) {
                const remaining = bytes.length - offset;
                if (remaining <= 0) return { bytesRead: 0 };
                const count = Math.min(length, remaining);
                bytes.copy(buffer, destOffset, offset, offset + count);
                offset += count;
                return { bytesRead: count };
              },
              async close() {},
            };
          }
          const handle = await real.open(name, flags);
          const chunks: Buffer[] = [];
          let fileStat: Awaited<ReturnType<RootedFile["stat"]>> | undefined;
          return {
            name: handle.name,
            get fd() {
              return handle.fd;
            },
            stat: (async (...args: Parameters<RootedFile["stat"]>) => {
              const info = await handle.stat(...args);
              if (args.length === 0) fileStat = info;
              return info;
            }) as RootedFile["stat"],
            async read(buffer, destOffset, length, position) {
              const res = await handle.read(
                buffer,
                destOffset,
                length,
                position,
              );
              if (res.bytesRead > 0) {
                chunks.push(
                  Buffer.from(
                    buffer.subarray(destOffset, destOffset + res.bytesRead),
                  ),
                );
              } else if (fileStat !== undefined && cachedBank === undefined) {
                cachedBank = { bytes: Buffer.concat(chunks), stat: fileStat };
              }
              return res;
            },
            close: () => handle.close(),
          };
        },
        lstat(name) {
          let pending = lstatCache.get(name);
          if (pending === undefined) {
            pending = real.lstat(name);
            lstatCache.set(name, pending);
          }
          return pending;
        },
        stat(name) {
          let pending = statCache.get(name);
          if (pending === undefined) {
            pending = real.stat(name);
            statCache.set(name, pending);
          }
          return pending;
        },
        readDir(name, options?: ReadDirOptions) {
          if (options?.limit !== undefined) return real.readDir(name, options);
          let pending = dirCache.get(name);
          if (pending === undefined) {
            pending = real.readDir(name);
            dirCache.set(name, pending);
          }
          return pending;
        },
        readlink(name) {
          let pending = readlinkCache.get(name);
          if (pending === undefined) {
            pending = real.readlink(name);
            readlinkCache.set(name, pending);
          }
          return pending;
        },
        async close() {
          // Owned by the cycle planning scope below so both plans share one root.
        },
      };
    };

    // A ref export is removed before launch, so its fixture bytes are
    // retained now.
    let plan: Awaited<ReturnType<typeof artifactPlan>>;
    let wsPlan: Awaited<ReturnType<typeof workspacePlan>>;
    try {
      try {
        plan = await artifactPlan(
          cycle.repoRoot,
          cycleSubject,
          scenarios,
          openBankRoot,
          deps.fixtureRoot,
        );
      } catch (cause) {
        return fail(Status.PreflightRejected, asError(cause));
      }
      try {
        wsPlan = await workspacePlan(
          cycle.repoRoot,
          cycleSubject,
          scenarios,
          openBankRoot,
          deps.fixtureRoot,
        );
      } catch (cause) {
        return fail(Status.PreflightRejected, asError(cause));
      }
    } finally {
      await sharedRepoRoot?.close();
    }
    for (const scenario of scenarios) {
      if (plan.has(scenario) && wsPlan.has(scenario)) {
        return fail(
          Status.PreflightRejected,
          new Error(
            `scenario ${scenario} declares both Artifacts: and Workspace:; choose one execution mode`,
          ),
        );
      }
    }
    const hostPlatform = deps.platform ?? process.platform;
    for (const provider of cycle.providers) {
      for (const scenario of scenarios) {
        if (
          (provider.name === "copilot" || provider.name === "agy") &&
          plan.has(scenario)
        )
          return fail(
            Status.ArgumentRejected,
            new Error(
              `${provider.name} cannot confine writes to declared outputs; artifact scenario ${scenario} refused`,
            ),
          );
        const workspace = wsPlan.get(scenario)?.fixture;
        if (workspace !== undefined) {
          // Only the injected offline adapter can supply a probe later.
          // Ordinary workspace policy (including Windows opt-in) applies now.
          const canProbe =
            deps.hookAdapter &&
            provider.name === "codex" &&
            hostPlatform === process.platform &&
            (hostPlatform === "win32" || hostPlatform === "darwin");
          const supportErr = workspaceSupportError(
            provider.name,
            hostPlatform,
            {
              env,
              ...(workspace.spec.hooks !== undefined &&
                !canProbe && {
                  workspaceHooks: true,
                }),
            },
          );
          if (supportErr !== null)
            return fail(
              Status.ArgumentRejected,
              new Error(
                `${supportErr}; workspace scenario ${scenario} refused`,
              ),
            );
        }
      }
    }

    const configurations: ConfigurationRecord[] = [
      { name: "with_skill", root: ".", snapshot: "", packets: null },
    ];
    if (paired) {
      if (trimSpace(cycle.baseline) === "")
        return fail(Status.PreflightRejected, new Error("blank baseline"));
      configurations.push(
        cycle.baseline === "none"
          ? {
              name: "without_skill",
              root: "controls/without_skill",
              snapshot: "",
              packets: null,
            }
          : {
              name: "old_skill",
              root: "controls/old_skill",
              snapshot: cycle.baseline,
              packets: null,
            },
      );
    }

    const emitMilestone = (milestone: CycleMilestone): void => {
      try {
        deps.onMilestone?.(milestone);
      } catch {
        // Milestone reporting is observational only.
      }
    };

    const stageStart = performance.now();
    try {
      await preparePackets(cycle, configurations, deps);
    } catch (cause) {
      diagnose(await abandonPackets(cycle, configurations));
      return fail(Status.PreflightRejected, wrap("prepare packets", cause));
    }
    let record: CycleRecord;
    let hookFactories: Awaited<ReturnType<typeof preflightCycleHooks>>;
    try {
      record = await verifyPackets(
        cycle,
        configurations,
        source,
        plan,
        deps.fixtureRoot === undefined
          ? undefined
          : (skill, name) => readBundledFixture(skill, name, deps.fixtureRoot),
      );
      hookFactories = await preflightCycleHooks(
        cycle,
        configurations,
        wsPlan,
        config.repoRoot,
        deps,
        env,
      );
    } catch (cause) {
      diagnose(await abandonPackets(cycle, configurations));
      return fail(Status.PreflightRejected, asError(cause));
    }
    if (cycle.ref === "")
      // Read from the verified digest, not before the build, so a commit made
      // meanwhile cannot leave the record naming an older commit.
      record.source = await worktreeProvenance(
        signal,
        source.root,
        subject(cycle),
        record.digest!,
      );
    await removeSource();
    let published: CycleRecord;
    try {
      published = await publishRecord(cycle.outputDir, record);
    } catch (cause) {
      diagnose(await abandonPackets(cycle, configurations));
      return fail(
        Status.PreflightRejected,
        wrap(`publish ${RecordFile}`, cause),
      );
    }
    emitMilestone({
      kind: "packets-staged",
      scenarios: scenarios.length,
      configurations: configurations.length,
      packets: scenarios.length * configurations.length,
      durationMs: Math.max(0, Math.round(performance.now() - stageStart)),
    });
    // A lane can alter its packet, so identities come from the verified bytes.
    const identities = new Map<
      string,
      ConfigurationIdentity | typeof Unknown
    >();
    for (const configuration of configurations)
      for (const scenario of scenarios)
        identities.set(
          rootPath(configuration, `packets/${scenario}`),
          configuration.packets?.get(scenario)?.identity ??
            (await legacyIdentity(
              packetDir(join(cycle.outputDir, configuration.root), scenario),
              configuration.legacyInputs?.get(scenario),
              cycleSubject,
              scenario,
            )),
        );
    const failures: Failure[] = [];
    let warnings: Warning[] | null = null;
    const outputOf = (configuration: ConfigurationRecord) =>
      join(cycle.outputDir, configuration.root.replaceAll("/", sep));

    // Every configuration serves the same bank, so the first one speaks for all.
    // Workspace scenarios read from their own disposable repository, so skip them.
    const perScenarioUnsupplied = await Promise.all(
      scenarios.map((scenario) =>
        wsPlan.has(scenario)
          ? Promise.resolve<string[]>([])
          : unsuppliedReadWarnings(
              packetDir(outputOf(configurations[0]!), scenario),
            ),
      ),
    );
    const unsupplied = perScenarioUnsupplied.flat();
    if (unsupplied.length > 0)
      emitMilestone({ kind: "unsupplied-reads", warnings: unsupplied });

    interface WorkUnit {
      index: number;
      scenario: string;
      configuration: ConfigurationRecord;
    }
    interface UnitOutcome {
      engineError: Error | null;
      failures: Failure[];
      warnings: Warning[];
    }
    const units: WorkUnit[] = [];
    for (const scenario of scenarios) {
      for (const configuration of configurations) {
        units.push({ index: units.length, scenario, configuration });
      }
    }
    const unitOutcomes: Array<UnitOutcome | undefined> = Array.from({
      length: units.length,
    });
    const concurrency = Math.max(
      1,
      Math.min(scenarioConcurrency, units.length),
    );
    const providerSemaphores = new Map<
      string,
      { active: number; waiters: Array<() => void> }
    >();
    const acquireProviderSlot = (provider: string): Promise<() => void> => {
      let state = providerSemaphores.get(provider);
      if (state === undefined) {
        state = { active: 0, waiters: [] };
        providerSemaphores.set(provider, state);
      }
      const makeRelease = (): (() => void) => {
        let released = false;
        return () => {
          if (released) return;
          released = true;
          const nextWaiter = state!.waiters.shift();
          if (nextWaiter !== undefined) nextWaiter();
          else state!.active--;
        };
      };
      if (state.active < scenarioConcurrency) {
        state.active++;
        return Promise.resolve(makeRelease());
      }
      return new Promise<() => void>((resolve) => {
        state!.waiters.push(() => resolve(makeRelease()));
      });
    };
    let nextUnit = 0;
    let completedUnits = 0;

    if (!signal.aborted && units.length > 0) {
      if (deps.launch === undefined)
        throw new Error("cycle dependencies have no launch hook");
      const launch = deps.launch;
      const runWorker = async () => {
        while (nextUnit < units.length) {
          // Honoured between units. In-flight launches hold the same signal.
          if (signal.aborted) return;
          const unit = units[nextUnit++]!;
          const { scenario, configuration } = unit;
          const capture = plan.get(scenario);
          const workspace = wsPlan.get(scenario)?.fixture;
          const configurationOutput = outputOf(configuration);
          const packet = packetDir(configurationOutput, scenario);
          const workspaceHookFactory = hookFactories.get(packet);
          const resultsDir = resultDir(configurationOutput, scenario);
          const slot: UnitOutcome = {
            engineError: null,
            failures: [],
            warnings: [],
          };
          unitOutcomes[unit.index] = slot;
          const unitStart = performance.now();
          try {
            try {
              await mkdirAll(resultsDir, 0o755);
            } catch (cause) {
              slot.engineError = wrap(`create ${scenario} results`, cause);
              continue;
            }
            let attempts;
            try {
              attempts = await launch(signal, {
                config: workspaceHookFactory ? config : cycle,
                configuration: configuration.name,
                scenario,
                packet,
                resultsDir,
                expectedArtifactDeclarations: capture?.declarations ?? [],
                captures: artifactLanes(
                  resultsDir,
                  cycle.providers,
                  capture,
                  env,
                ),
                ...(workspace !== undefined && {
                  workspace,
                  hostRepoRoot:
                    workspaceHookFactory?.inputs.sourceRoot ?? config.repoRoot,
                }),
                ...(workspaceHookFactory && { workspaceHookFactory }),
                chunkConcurrency: scenarioConcurrency,
                acquireProviderSlot,
              });
            } catch (cause) {
              slot.engineError = wrap(`prepare ${scenario} results`, cause);
              continue;
            }
            for (const attempt of attempts) {
              if (attempt.err !== null)
                slot.failures.push({
                  scenario,
                  configuration: configuration.name,
                  provider: attempt.provider,
                  kind: attempt.kind,
                  err: attempt.err,
                });
              if (attempt.warnings !== null && attempt.warnings.length > 0)
                slot.warnings.push({
                  scenario,
                  provider: attempt.provider,
                  message: attempt.warnings.join("; "),
                });
            }
          } finally {
            completedUnits++;
            emitMilestone({
              kind: "unit-complete",
              completed: completedUnits,
              total: units.length,
              scenario,
              configuration: configuration.name,
              failed: slot.engineError !== null || slot.failures.length > 0,
              durationMs: Math.max(
                0,
                Math.round(performance.now() - unitStart),
              ),
            });
          }
        }
      };
      await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
    }

    // Assemble diagnostics, failures, and warnings in canonical scenario and
    // configuration order regardless of completion order.
    const engineErrors: Error[] = [];
    for (const slot of unitOutcomes) {
      if (slot === undefined) continue;
      if (slot.engineError !== null) engineErrors.push(slot.engineError);
      failures.push(...slot.failures);
      if (slot.warnings.length > 0) (warnings ??= []).push(...slot.warnings);
    }
    if (engineErrors.length > 0) {
      outcome.err = engineErrors[0]!;
      diagnose(engineErrors);
    }

    const expectedAsset = subject(cycle).asset;
    const providers = providerNames(cycle.providers);
    const loadStrict = (output: string) =>
      loadCycleLeaf(
        deps.reader,
        output,
        scenarios,
        providers,
        expectedAsset,
        cycle.providers,
      );
    const loaded = deps.aggregateLoader
      ? await deps.aggregateLoader(
          cycle.outputDir,
          scenarios,
          providers,
          expectedAsset,
        )
      : await loadStrict(cycle.outputDir);
    // A read failure prevents aggregation. An incomplete shape still goes
    // through the lane classifier, so this phase has one classification
    // authority. The cards go too: a partial load may have stopped before
    // every cell was read, and coverage printed from it would undercount by
    // omission.
    const lanes =
      loaded.error === null ? loaded.leaf.Lanes : providers.map(unreadLane);
    const classification = classifyLanes(lanes, scenarios.length);
    outcome.report = {
      config: cycle,
      lanes,
      aggregateErr: loaded.error,
      warnings,
      cards: loaded.error === null ? loaded.leaf.Cards : null,
    };

    let comparisonIncomplete = false;
    const leaves = [loaded.leaf];
    for (const control of configurations.slice(1)) {
      const result = await loadStrict(outputOf(control));
      leaves.push(result.leaf);
      if (
        result.error !== null ||
        !comparisonEligible(lanes, result.leaf.Lanes, scenarios.length)
      )
        comparisonIncomplete = true;
    }

    const failed = engineErrors.length !== 0 || failures.length !== 0;
    // The status also needs evidence that can be scored and compared. The
    // record only says whether the cycle finished with its evidence kept, so
    // a finished cycle with an ineligible grade stays visible as the newest one.
    const ineligible =
      comparisonIncomplete || classification.Status === "incomplete";
    // Everything the cycle retains is final here. The record must stay the last
    // write, because any later file would fail its inventory.
    const lanesOf = (scenario: string, configuration: ConfigurationRecord) =>
      cycle.providers.map((p): TerminalLaneRequest => ({
        scenario,
        configuration: configuration.name,
        lane: p.name,
        grader: p.graderProvider ?? p.name,
        directory: rootPath(configuration, scenario),
      }));
    let evidenceKept = false;
    let finished = false;
    try {
      const { record: terminal } = await writeTerminal(cycle.outputDir, {
        kind: "cycle",
        attempt: `cycle-${randomUUID()}`,
        lanes: units.flatMap((unit) =>
          lanesOf(unit.scenario, unit.configuration),
        ),
        metadata: async (evidence) => {
          const files = new Set(evidence.files.map((file) => file.path));
          evidenceKept = configurations.every((configuration, index) =>
            keptEvidence(
              leaves[index]!,
              scenarios,
              providers,
              (scenario) => rootPath(configuration, scenario),
              files,
            ),
          );
          return terminalMetadata(
            cycle,
            published,
            configurations,
            identities,
            chunkSize,
            engine,
            evidence,
            await providerVersions(
              cycle,
              evidence.cliVersions,
              deps.providerVersion,
              signal,
            ),
          );
        },
        // The loader can report passing lanes for a cycle that was cut short,
        // so an abort decides before its classification. Nothing else ends the
        // unit loop early. It is read last, to include an abort that arrived
        // while the evidence was hashed or a version was probed.
        outcome: () =>
          signal.aborted
            ? "interrupted"
            : failed || !evidenceKept
              ? "incomplete"
              : "complete",
        now: deps.now,
        publication: deps.terminalPublication,
      });
      // The stored outcome includes an abort the evidence cannot show, so the
      // returned status must never claim more than the record does.
      finished = terminal.outcome === "complete" && !ineligible;
    } catch (cause) {
      const error = wrap(`publish ${TerminalFile}`, cause);
      outcome.err ??= error;
      diagnose([error]);
    }
    outcome.classification = classification;
    outcome.failures = failures;
    outcome.record = published;
    if (paired) outcome.comparison = finished ? "complete" : "incomplete";
    outcome.status = finished ? Status.Complete : Status.Incomplete;
    return outcome;
  } finally {
    // Reached with the export still present only on a return or rejection
    // before publication.
    await removeSource();
  }
}
