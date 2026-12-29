import { graderLabel } from "../results/scorecard.ts";
import { strictJSON } from "../evidence/validate.ts";
import { message } from "../platform/error-message.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { encodeByteString } from "../encoding/byte-string.ts";
import { marshal } from "../encoding/json-write.ts";
import { own } from "../encoding/record.ts";
import { quoteDiagnostic, simpleFoldKey } from "../encoding/text.ts";
import { EVALS_SKILLS_DIR } from "../repo/eval-paths.ts";
import { cachedReadRoot } from "../packet/batch-write.ts";
import { join } from "../packet/slash-path.ts";
import { evidenceText } from "../results/scorecard-parse.ts";
import { MixedConfigurations } from "../results/aggregate.ts";
import type { Scorecard } from "../results/scorecard.ts";
import type { AggregateLeaf, ExcludedScorecard } from "../runs/aggregate.ts";
import { configurationRoot } from "../runs/assessment.ts";
import { readRetainedManifest } from "../runs/assessment-run.ts";
import {
  cycleRecordFile,
  loadAggregateRunForReport,
  loadAggregateRunForReportWithRoot,
  readCycleSelection,
  type AggregateRunHooks,
  type CycleSelection,
  type RunLoaderEnvironment,
} from "../runs/configuration-reader.ts";
import type { ConfigurationRecord } from "../runs/manifest.ts";
import { readWorkspaceSmoke } from "../runs/workspace-smoke.ts";
import {
  MaxEvidenceBytes,
  readInputBounded,
  validateAggregateSelection,
} from "../runs/reader.ts";
import {
  interpretRetainedPacket,
  type RetainedPacket,
} from "../runs/retained-packet.ts";
import { openRoot, type Root } from "../storage/root.ts";
import { discoverReportCards } from "./discover.ts";
import {
  captureWorkspaceLane,
  prepareWorkspacePacket,
  validateWorkspaceCards,
  workspaceReader,
} from "./workspace-materials.ts";
import { retainedSubScenarioCoverage } from "../runs/coverage.ts";
import {
  emptyAggregateRun,
  type Configuration,
  type Data,
  type Observation,
} from "./types.ts";

/** The run loader `prepare` calls; a test substitutes it to serve crafted runs. */
export type RunLoader = typeof loadAggregateRunForReport;

/**
 * Records the status and the corrected assertion rows of an excluded card's
 * adjudication. The receipt is absent when the review left none, and the
 * observation then says so unless the loader already gave a reason.
 */
export function attachAssertionAdjudication(
  o: Observation,
  excluded: ExcludedScorecard,
): void {
  o.AdjudicationStatus = excluded.AdjudicationDiagnostic;
  o.Adjudication = excluded.Adjudication;
  if (o.Adjudication === null) {
    if (o.AdjudicationStatus === "")
      o.AdjudicationStatus = "adjudication receipt unavailable";
    return;
  }
  const originals = new Map<string, Scorecard["assertions"][number]>();
  for (const a of o.Card!.assertions) originals.set(a.id, a);
  for (const a of o.Adjudication.assertions ?? []) {
    const original = originals.get(a.id);
    (o.AdjudicatedRows ??= []).push({
      ID: a.id,
      Text: original?.text ?? "",
      OriginalPassed: original?.passed ?? false,
      FinalPassed: a.passed === true,
      Reason: a.reason,
      Evidence: evidenceText(a.evidence),
    });
    o.AdjudicatedAssertions.Total++;
    if (a.passed === true) o.AdjudicatedAssertions.Passed++;
  }
}

/**
 * Pins a manifest-less run to the one configuration its observed cards name. A
 * second, different name cannot share the section, so its observation is
 * refused.
 */
export function selectObservedConfiguration(
  config: Configuration,
  selected: { name: string },
  observed: string,
  scenario: string,
  provider: string,
): void {
  if (selected.name !== "" && selected.name !== observed)
    throw new Error(
      `${scenario}/${provider}: mixed observed configurations: ${observed} excluded from the ${selected.name} section`,
    );
  selected.name = observed;
  config.Name = observed;
}

const hostRoots = { checkRoot: configurationRoot, openRoot };

/**
 * Validates a retained run selection and gathers its passive evidence for the
 * renderers. `reader` carries the command's packet, asset and output hooks.
 *
 * The result never throws for a run problem: every refusal becomes a
 * diagnostic and clears `Complete`. Without a paired manifest, a cycle or
 * workspace smoke record supplies the intended lanes. Only historical runs
 * lacking both records infer missing selections from the cards that exist.
 * `environment` replaces the host-root operations of the
 * path check, the root open and the run load, and `loadRun` replaces the run
 * loader itself; both exist so tests avoid the cost of a real root.
 */
export async function prepare(
  reader: AggregateRunHooks,
  runRoot: string,
  scenarios: readonly string[] | null,
  providers: readonly string[] | null,
  explicitScenarios: boolean,
  explicitProviders: boolean,
  environment?: RunLoaderEnvironment,
  loadRun: RunLoader = loadAggregateRunForReport,
): Promise<Data> {
  const d: Data = {
    Results: runRoot,
    Coverage: "selected matrix",
    Complete: true,
    Run: emptyAggregateRun(),
    Diagnostics: null,
    Configurations: null,
    Previous: null,
  };
  const fail = (cause: unknown) => {
    d.Complete = false;
    (d.Diagnostics ??= []).push(message(cause));
  };
  const roots = environment ?? hostRoots;
  let rawRoot: Root;
  try {
    roots.checkRoot(runRoot);
    rawRoot = await roots.openRoot(runRoot);
  } catch (cause) {
    fail(cause);
    return d;
  }
  const root = cachedReadRoot(rawRoot);
  try {
    await prepareInto(
      d,
      fail,
      root,
      reader,
      scenarios,
      providers,
      explicitScenarios,
      explicitProviders,
      environment,
      loadRun,
    );
  } finally {
    try {
      await rawRoot.close();
    } catch {
      // A close failure on a read-only root does not affect the result.
    }
  }
  return d;
}

async function prepareInto(
  d: Data,
  fail: (cause: unknown) => void,
  root: Root,
  reader: AggregateRunHooks,
  scenarios: readonly string[] | null,
  providers: readonly string[] | null,
  explicitScenarios: boolean,
  explicitProviders: boolean,
  environment: RunLoaderEnvironment | undefined,
  loadRun: RunLoader,
): Promise<void> {
  const manifest = await readRetainedManifest(root);
  if (manifest.kind === "error") {
    const cause = manifest.error;
    fail(new Error(`configuration manifest: ${message(cause)}`, { cause }));
    return;
  }
  const legacy = manifest.kind === "legacy";
  if (legacy) {
    let cycle: CycleSelection | null = null;
    try {
      let standalone: boolean;
      if (explicitScenarios && explicitProviders) {
        // Leave cycle decoding to the loader as before, even on malformed roots.
        standalone = !(await root.readDir(".")).some(
          ({ name }) => simpleFoldKey(name) === simpleFoldKey(cycleRecordFile),
        );
      } else {
        cycle = await readCycleSelection(root);
        standalone = cycle === null;
      }
      if (standalone) {
        const smoke = await readWorkspaceSmoke(root);
        if (smoke) d.WorkspaceSmoke = smoke;
      }
    } catch (cause) {
      fail(cause);
      return;
    }
    if (cycle !== null) {
      if (cycle.providers && cycle.scenarios) manifest.cycle = cycle;
      if (!explicitScenarios && cycle.scenarios !== null) {
        scenarios = cycle.scenarios;
        explicitScenarios = true;
      }
      if (!explicitProviders && cycle.providers !== null) {
        providers = cycle.providers;
        explicitProviders = true;
      }
    } else if (d.WorkspaceSmoke) {
      const smoke = d.WorkspaceSmoke;
      d.Coverage = `Workspace smoke - ${smoke.bank} (SHA-256 ${smoke.bank_sha256})`;
      try {
        if (explicitScenarios)
          validateAggregateSelection(scenarios, [smoke.scenario]);
        else scenarios = [smoke.scenario];
        if (explicitProviders)
          validateAggregateSelection(providers, smoke.providers);
        else providers = smoke.providers;
      } catch (cause) {
        d.SelectionRefused = true;
        fail(cause);
        return;
      }
      explicitScenarios = true;
      explicitProviders = true;
    }
  }
  if (legacy && (!explicitScenarios || !explicitProviders)) {
    d.Coverage = "inferred observed coverage; intended matrix unavailable";
    d.Complete = false;
    const found = await discoverReportCards(
      reader,
      root,
      scenarios ?? [],
      providers ?? [],
      explicitScenarios,
      explicitProviders,
    );
    if (found.diagnostics.length > 0)
      (d.Diagnostics ??= []).push(...found.diagnostics);
    if (!explicitScenarios) scenarios = found.scenarios;
    if (!explicitProviders) providers = found.providers;
  }
  if (
    legacy &&
    ((scenarios ?? []).length === 0 || (providers ?? []).length === 0)
  ) {
    fail(new Error("no discoverable scorecard matrix"));
    return;
  }
  const effectiveReader = d.WorkspaceSmoke
    ? workspaceReader(reader, d.WorkspaceSmoke)
    : reader;
  const loaded =
    environment === undefined && loadRun === loadAggregateRunForReport
      ? await loadAggregateRunForReportWithRoot(
          effectiveReader,
          d.Results,
          scenarios,
          providers,
          explicitScenarios,
          explicitProviders,
          root,
          manifest,
        )
      : await loadRun(
          effectiveReader,
          d.Results,
          scenarios,
          providers,
          explicitScenarios,
          explicitProviders,
          environment,
          manifest,
        );
  d.Run = loaded.run;
  if (loaded.error !== null) {
    fail(loaded.error);
    if (
      !d.Run.CardLoadingStarted ||
      loaded.error instanceof MixedConfigurations
    )
      return;
  }
  let records: ConfigurationRecord[] = [
    {
      name: d.Run.Current.Configuration ?? "with_skill",
      root: ".",
      snapshot: "",
      packets: null,
    },
  ];
  if (d.Run.Manifest !== null) {
    records = d.Run.Manifest.configurations ?? [];
    d.Coverage = "manifest-selected matrix";
  }
  for (const record of records)
    (d.Configurations ??= []).push(
      await prepareConfiguration(d, fail, root, record),
    );
  for (const c of d.Run.Comparisons ?? []) if (!c.Complete) d.Complete = false;
}

async function prepareConfiguration(
  d: Data,
  fail: (cause: unknown) => void,
  root: Root,
  record: ConfigurationRecord,
): Promise<Configuration> {
  const run = d.Run;
  const leaf: AggregateLeaf =
    run.Manifest === null || record.name === "with_skill"
      ? run.Current
      : (own(run.Controls, record.name) ?? {
          Lanes: [],
          Cards: {},
          ExcludedCards: {},
        });
  const config: Configuration = {
    Name: record.name,
    Leaf: leaf,
    Observations: null,
    SubScenarioCoverage: null,
  };
  const runScenarios = run.Scenarios ?? [];
  const runProviders = run.Providers ?? [];
  // Historical coverage follows the bank path written in the prompt.
  if (d.WorkspaceSmoke)
    validateWorkspaceCards(d.WorkspaceSmoke, leaf, runProviders);
  else
    config.SubScenarioCoverage = await retainedSubScenarioCoverage({
      root,
      configurationRoot: record.root,
      scenarios: runScenarios,
      providers: runProviders,
      cards: leaf.Cards,
    });
  const observed = { name: "" };
  for (const l of leaf.Lanes)
    if (
      (l.Missing ?? []).length > 0 ||
      (l.Diagnostics ?? []).length > 0 ||
      l.Verdict === "error"
    )
      d.Complete = false;
  type CaptureRead = { ok: true; data: Buffer } | { ok: false; error: unknown };
  const sharedReadCache = new Map<string, Promise<CaptureRead>>();
  const readCached = (rel: string): Promise<CaptureRead> => {
    let pending = sharedReadCache.get(rel);
    if (pending === undefined) {
      pending = (async (): Promise<CaptureRead> => {
        try {
          return {
            ok: true,
            data: await readInputBounded(root, rel, MaxEvidenceBytes),
          };
        } catch (error) {
          return { ok: false, error };
        }
      })();
      sharedReadCache.set(rel, pending);
    }
    return pending;
  };

  type ObservationTask =
    | { skipped: true; cause: unknown }
    | { skipped: false; observation: Observation; failures: unknown[] };
  const tasks: ObservationTask[] = [];
  for (const s of runScenarios) {
    for (const p of runProviders) {
      const o: Observation = {
        Adjudication: null,
        AdjudicationStatus: "",
        AdjudicatedAssertions: { Passed: 0, Total: 0 },
        AdjudicatedRows: null,
        Excluded: false,
        SemanticStatus: "",
        Scenario: s,
        Provider: p,
        RequestedModel: "",
        FeedbackKey: "",
        PreviousStatus: "",
        PreviousCard: null,
        PreviousCriteria: null,
        Card: own(own(leaf.Cards, p) ?? {}, s) ?? null,
        Materials: null,
      };
      const excluded = own(own(leaf.ExcludedCards, p) ?? {}, s);
      if (excluded !== undefined) {
        o.Card = excluded.Card;
        o.Excluded = true;
        o.SemanticStatus = excluded.Diagnostic;
        attachAssertionAdjudication(o, excluded);
      }
      if (o.Card !== null) {
        o.RequestedModel = o.Card.requestedModel;
        const judge = o.Card.grading?.grader;
        const grader =
          judge && judge.provider !== o.Provider
            ? graderLabel(judge.provider, judge.requested_model)
            : o.Card.graderModel;
        if (grader !== undefined) o.GraderModel = grader;
      }
      for (const lane of leaf.Lanes)
        if (lane.Provider === p && lane.RequestedModel !== "")
          o.RequestedModel = lane.RequestedModel;
      for (const provider of run.Manifest?.providers ?? [])
        if (provider.name === p) {
          o.RequestedModel = provider.requestedModel;
          if (o.GraderModel === undefined && provider.graderProvider)
            o.GraderModel = graderLabel(
              provider.graderProvider,
              provider.graderModel ?? provider.requestedModel,
            );
          if (
            o.GraderModel === undefined &&
            provider.graderModel !== undefined &&
            provider.graderModel !== "" &&
            provider.graderModel !== provider.requestedModel
          )
            o.GraderModel = provider.graderModel;
        }
      let feedbackConfiguration = record.name;
      if (
        run.Manifest === null &&
        o.Card !== null &&
        o.Card.observation !== null
      ) {
        feedbackConfiguration = o.Card.configuration;
        try {
          selectObservedConfiguration(
            config,
            observed,
            feedbackConfiguration,
            s,
            p,
          );
        } catch (cause) {
          tasks.push({ skipped: true, cause });
          continue;
        }
      }
      o.FeedbackKey = marshal([s, feedbackConfiguration, p, o.RequestedModel]);
      tasks.push({ skipped: false, observation: o, failures: [] });
    }
  }

  const activeTasks = tasks.filter(
    (task): task is Extract<ObservationTask, { skipped: false }> =>
      !task.skipped,
  );
  if (activeTasks.length > 0) {
    const limit = Math.min(16, activeTasks.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: limit }, async () => {
        while (next < activeTasks.length) {
          const task = activeTasks[next++]!;
          await captureEvidence(
            d,
            (cause) => {
              task.failures.push(cause);
            },
            root,
            record,
            task.observation,
            readCached,
          );
        }
      }),
    );
  }

  for (const task of tasks) {
    if (task.skipped) {
      fail(task.cause);
      continue;
    }
    for (const cause of task.failures) fail(cause);
    (config.Observations ??= []).push(task.observation);
  }
  if (d.WorkspaceSmoke) {
    try {
      await prepareWorkspacePacket(root, d.WorkspaceSmoke, config);
    } catch (cause) {
      fail(cause);
    }
  }
  return config;
}

type CaptureReadResult =
  { ok: true; data: Buffer } | { ok: false; error: unknown };

/** Reads one retained input as a material; a failure is a diagnostic when it matters. */
async function capture(
  fail: (cause: unknown) => void,
  root: Root,
  o: Observation,
  label: string,
  rel: string,
  required: boolean,
  readFile: (path: string) => Promise<CaptureReadResult>,
  ...fallbacks: string[]
): Promise<Buffer | null> {
  let result = await readFile(rel);
  for (const fallback of fallbacks) {
    if (fallback === "" || result.ok || !isNotExist(result.error)) break;
    rel = fallback;
    result = await readFile(rel);
  }
  if (result.ok) {
    (o.Materials ??= []).push({
      Label: label,
      Path: rel,
      Text: result.data,
      Available: true,
    });
    return result.data;
  }
  (o.Materials ??= []).push({
    Label: label,
    Path: rel,
    Text: Buffer.from(
      encodeByteString(`unavailable: ${message(result.error)}`),
    ),
    Available: false,
  });
  if (required || !isNotExist(result.error))
    fail(
      new Error(`${rel}: ${message(result.error)}`, { cause: result.error }),
    );
  return null;
}

/** Appends the materials of one observation, in the order the renderers print them. */
async function captureEvidence(
  d: Data,
  fail: (cause: unknown) => void,
  root: Root,
  record: ConfigurationRecord,
  o: Observation,
  readShared: (rel: string) => Promise<CaptureReadResult>,
): Promise<void> {
  const s = o.Scenario;
  const p = o.Provider;
  const readOwn = async (rel: string): Promise<CaptureReadResult> => {
    try {
      return {
        ok: true,
        data: await readInputBounded(root, rel, MaxEvidenceBytes),
      };
    } catch (error) {
      return { ok: false, error };
    }
  };
  const capOwn = (
    label: string,
    rel: string,
    required: boolean,
    ...fallbacks: string[]
  ) => capture(fail, root, o, label, rel, required, readOwn, ...fallbacks);
  const capShared = (
    label: string,
    rel: string,
    required: boolean,
    ...fallbacks: string[]
  ) => capture(fail, root, o, label, rel, required, readShared, ...fallbacks);
  await capOwn("Raw stdout", join(record.root, s, `${p}.stdout`), true);
  await capOwn("Stderr", join(record.root, s, `${p}.stderr`), false);
  const failurePath = join(record.root, s, `${p}.failure.json`);
  let sidecar: Buffer | null = null;
  let sidecarError: unknown = null;
  try {
    sidecar = await readInputBounded(root, failurePath, MaxEvidenceBytes);
  } catch (error) {
    sidecarError = error;
  }
  if (sidecarError === null || !isNotExist(sidecarError)) {
    // A sidecar records failed execution regardless of card validity or JSON shape.
    fail(new Error(`${failurePath}: execution failure sidecar observed`));
    (o.Materials ??= []).push({
      Label: "Launch failure",
      Path: failurePath,
      Text:
        sidecarError === null
          ? sidecar!
          : Buffer.from(
              encodeByteString(`unavailable: ${message(sidecarError)}`),
            ),
      Available: sidecarError === null,
    });
  }
  // Smoke packets have fixed inputs independent of historical card paths.
  if (d.WorkspaceSmoke) {
    await captureWorkspaceLane(
      join(s, `${p}.workspace`),
      (label, path) => capOwn(label, path, true),
      fail,
    );
    return;
  }
  if (o.Card !== null && o.Card.observation !== null) {
    await capOwn(
      "Semantic review",
      join(record.root, s, `${p}.review.json`),
      false,
    );
    const transcript = await capOwn(
      "Observed subject transcript",
      join(record.root, s, `${p}.transcript.json`),
      true,
    );
    if (transcript !== null) {
      try {
        const decoded = strictJSON(transcript, "Transcript");
        for (const turn of decoded.turns ?? [])
          for (const artifact of turn.artifacts ?? [])
            if (artifact.present === true)
              await capOwn(
                `Preserved artifact ${artifact.path}`,
                join(record.root, s, artifact.file),
                true,
              );
      } catch {
        // A transcript that does not decode contributes no preserved artifacts.
      }
    }
    await capOwn(
      "Observed grader prompt",
      join(record.root, s, `${p}.prompt.txt`),
      true,
    );
    await capShared(
      "Captured scenario bank",
      join(record.root, s, "observation.bank.md"),
      true,
    );
    await capShared(
      "Observed case",
      join(record.root, s, "observation.case.json"),
      true,
    );
    await capShared(
      "Observed inputs",
      join(record.root, s, "observation.inputs.json"),
      true,
    );
    return;
  }
  const packetDirectory = join(record.root, "packets", s);
  await capShared("Captured prompt", join(packetDirectory, "prompt.md"), true);
  if (d.Run.Manifest !== null) {
    let captured: RetainedPacket = interpretRetainedPacket(null);
    try {
      captured = interpretRetainedPacket(record.packets?.get(s));
    } catch (cause) {
      fail(
        new Error(
          `configuration packet ${record.name}/${s}: ${message(cause)}`,
          { cause },
        ),
      );
    }
    for (const input of captured.inputs ?? [])
      if (input.role === "bank" || input.role === "fixture")
        await capShared(
          `Captured ${input.role}`,
          join(packetDirectory, input.path),
          true,
        );
  } else if (o.Card !== null) {
    const asset = o.Card.asset;
    const skill = trimHistoricalAsset(asset);
    let valid = asset === `skills/${skill}/SKILL.md`;
    if (valid) {
      try {
        validateAggregateSelection([skill], null);
      } catch {
        valid = false;
      }
    }
    if (!valid)
      fail(
        new Error(
          `historical scenario material unavailable for asset ${quoteDiagnostic(asset)}`,
        ),
      );
    else
      await capShared(
        "Captured scenario bank",
        join(packetDirectory, EVALS_SKILLS_DIR, `${skill}.md`),
        true,
        join(packetDirectory, "evals/skills", `${skill}.md`),
        join(packetDirectory, ".claude/evals/skills", `${skill}.md`),
      );
  } else {
    fail(
      new Error(
        `${s}/${p}: historical scenario material unavailable without valid asset identity`,
      ),
    );
  }
}

/** Drops the `skills/` prefix and `/SKILL.md` suffix when present. */
function trimHistoricalAsset(asset: string): string {
  let skill = asset.startsWith("skills/")
    ? asset.slice("skills/".length)
    : asset;
  if (skill.endsWith("/SKILL.md")) skill = skill.slice(0, -"/SKILL.md".length);
  return skill;
}
