import { rename } from "node:fs/promises";
import { join } from "node:path";
import type { Writer } from "../cli/io.ts";
import {
  artifactName,
  declarationsForTurn,
  maxArtifactBytes,
} from "../evidence/artifacts.ts";
import {
  ErrQuoteAbsent,
  InventoryError,
  toWire,
  type Case,
  type Transcript,
  type Turn,
} from "../evidence/bindings.ts";
import {
  bankAssertionTiers,
  digest,
  scenarioBankAssertionEntries,
} from "../evidence/validate.ts";
import { message } from "../platform/error-message.ts";
import { fromNodeError } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { indentJson } from "../encoding/json-indent.ts";
import { fields, marshal } from "../encoding/json-write.ts";
import { maxRawOutputBytes } from "../provider/redaction.ts";
import { extractProviderOutput } from "../provider/response.ts";
import { withInventoryText, withInventoryTiers } from "../results/inventory.ts";
import { validateObservationCard } from "../results/observation.ts";
import { parseScorecardForAsset } from "../results/provider-output.ts";
import { fitObservedUsage, type Scorecard } from "../results/scorecard.ts";
import {
  combinedUsage,
  observedUsage,
  type UsageCounts,
} from "../results/usage.ts";
import { publishMetadata } from "../storage/publication.ts";
import type { ArtifactStage } from "./artifacts.ts";
import { resolveObservationRoleCapabilities } from "./capabilities.ts";
import {
  conversation,
  graderPrompt,
  subjectGuidance,
  subjectPrompt,
} from "./prompt.ts";
import {
  contextError,
  readBounded,
  readStageOutcome,
  stage,
  type Selection,
  type StageDependencies,
} from "./stage.ts";

const graderSchemaPath = "_eval/grader-schema.json";

/** Outcome metadata reported when an observation run completes cleanly. */
export interface ObservationOutcome {
  readonly resolvedModel?: string;
}

/** Structured attribution attached to an observation run failure. */
export interface ObservationFailureAttribution {
  readonly stage: "subject" | "grader";
  readonly failureKind: string;
  readonly resolvedModel?: string;
}

const observationFailures = new WeakMap<Error, ObservationFailureAttribution>();

function attachObservationFailure(
  error: unknown,
  attribution: ObservationFailureAttribution,
): unknown {
  if (error instanceof Error) observationFailures.set(error, attribution);
  return error;
}

function attributeStageFailure(
  signal: AbortSignal,
  phase: "subject" | "grader",
  cause: unknown,
): ObservationFailureAttribution {
  const stageMeta = readStageOutcome(cause);
  const cancelled = signal.aborted || stageMeta?.cancelled === true;
  const failureKind = cancelled
    ? "cancelled"
    : (stageMeta?.failure ?? (phase === "grader" ? "scorecard" : "process"));
  return {
    stage: phase,
    failureKind,
    ...(stageMeta?.resolvedModel !== undefined && {
      resolvedModel: stageMeta.resolvedModel,
    }),
  };
}

/** Reads structured failure attribution recorded by `observation/run.ts`. */
export function readObservationFailure(
  error: unknown,
  signal: AbortSignal,
): ObservationFailureAttribution {
  const recorded =
    error instanceof Error ? observationFailures.get(error) : undefined;
  if (recorded !== undefined) {
    if (signal.aborted && recorded.failureKind !== "cancelled") {
      return { ...recorded, failureKind: "cancelled" };
    }
    return recorded;
  }
  return {
    stage: "subject",
    failureKind: signal.aborted ? "cancelled" : "process",
  };
}

/**
 * Executes the subject turns, grades the retained transcript, and publishes a
 * validated card. Any failure throws.
 *
 * Each turn of `c` is one provider process (stage `<provider>.turn-NNN`) over
 * a fresh tree holding exactly `files`. Earlier turns reach a later one only
 * as the JSON message array in its prompt. A version-2 case gives each turn
 * its declared outputs to capture, all drawing on one byte budget.
 *
 * The transcript is published as `<provider>.transcript.json` before the
 * grader runs. The grader is one more process (stage `<provider>`) over its
 * own fresh tree: `files` plus `_eval/case.json`, `_eval/conversation.json`,
 * `_eval/rubric.md`, `_eval/bank.md`, each present capture under
 * `_eval/artifacts/`, and for Codex `_eval/grader-schema.json`.
 *
 * A card refused for an absent quote or an inventory mismatch is graded once
 * more on the same transcript, after a warning on `warn` and after the first
 * grade's files are set aside. Every other refusal, a second refusal, and a
 * card that does not parse are final.
 *
 * The published card carries no capture records from the grader, the
 * observation binding, the summed duration of every stage that ran, and
 * complete usage metrics by role, including refused grades, when they fit.
 * Stage durations are summed in fractional milliseconds and
 * truncated once.
 *
 * `timeout` is each stage's own budget in nanoseconds.
 */
export async function run(
  signal: AbortSignal,
  selection: Selection,
  c: Case,
  caseBytes: Uint8Array,
  bank: Uint8Array,
  rubric: Uint8Array,
  inputs: Uint8Array,
  files: ReadonlyMap<string, Uint8Array>,
  output: string,
  timeout: bigint,
  warn: Writer,
  deps: StageDependencies = {},
): Promise<ObservationOutcome> {
  const name = selection.name;
  const roles = resolveObservationRoleCapabilities(
    name,
    Boolean(c.artifacts?.length),
    selection,
  );
  const guidance = subjectGuidance(c.asset, selection.configuration);
  const inline = roles.subject.codexToolFree
    ? encodeByteString(
        "\nFrozen case files (path to exact file text):\n" +
          marshal(
            fields(
              [...files].map(([name, data]) => [name, decodeByteString(data)]),
            ),
          ),
      )
    : undefined;
  const withInline = (prompt: Uint8Array) =>
    inline ? Buffer.concat([prompt, inline]) : prompt;
  const turns: Turn[] = [];
  const subjectCalls: (UsageCounts | undefined)[] = [];
  const graderCalls: (UsageCounts | undefined)[] = [];
  let elapsedMs = 0;
  let lastResolvedModel: string | undefined;
  const artifactBytes = { value: 0 };
  const subjectSelection: Selection = { ...selection, ...roles.subject };
  for (const [i, user] of (c.turns ?? []).entries()) {
    const ended = contextError(signal);
    if (ended) {
      throw attachObservationFailure(ended, {
        stage: "subject",
        failureKind: "cancelled",
        ...(lastResolvedModel !== undefined && {
          resolvedModel: lastResolvedModel,
        }),
      });
    }
    const messages: { role: string; content: string }[] = [];
    for (const prior of turns)
      messages.push(
        { role: "user", content: prior.user },
        { role: "assistant", content: prior.assistant },
      );
    messages.push({ role: "user", content: user });
    let turnSelection = subjectSelection;
    let permissions = roles.subjectPermissions;
    if (BigInt(c.version) === 2n) {
      const artifacts: ArtifactStage = {
        declarations: declarationsForTurn(c, i + 1),
        records: [],
        totalBytes: artifactBytes,
      };
      turnSelection = { ...subjectSelection, artifacts };
      if (artifacts.declarations.length > 0)
        permissions =
          "You may write only these declared output files: " +
          marshal(artifacts.declarations.map((a) => a.path)) +
          ". Keep all supplied input files unchanged. External service calls remain forbidden. Outputs will be captured now and are not restored in later turns; subsequent revisions remain simulated.";
    }
    const prompt = subjectPrompt(
      c.version,
      guidance,
      permissions,
      encodeByteString(marshal(messages)),
    );
    let result;
    // Clear prior stage metadata before launching the next stage so a rejecting
    // transport never borrows an earlier stage's resolved model.
    lastResolvedModel = undefined;
    try {
      result = await stage(
        signal,
        turnSelection,
        files,
        output,
        `${name}.turn-${String(i + 1).padStart(3, "0")}`,
        withInline(prompt),
        timeout,
        deps,
      );
    } catch (cause) {
      const wrapped = new Error(`subject turn ${i + 1}: ${message(cause)}`, {
        cause,
      });
      throw attachObservationFailure(
        wrapped,
        attributeStageFailure(signal, "subject", cause),
      );
    }
    lastResolvedModel = result.resolvedModel;
    elapsedMs += result.durationMs;
    subjectCalls.push(result.usage);
    // The card validator re-encodes these strings to compare bytes, so they
    // keep every byte the provider wrote.
    const turn: Turn = {
      user,
      assistant: decodeByteString(result.final),
      raw_output: decodeByteString(result.raw),
      duration_ms: Math.trunc(result.durationMs),
      redactions: result.redactions,
    };
    if (turnSelection.artifacts)
      turn.artifacts = turnSelection.artifacts.records;
    turns.push(turn);
  }
  const t: Transcript = {
    inputs_sha256: digest(inputs),
    version: c.version,
    provider: name,
    requested_model: selection.model,
    configuration: selection.configuration,
    asset: c.asset,
    scenario: c.scenario,
    case_sha256: digest(caseBytes),
    bank_sha256: c.bank_sha256,
    turns: turns.length > 0 ? turns : null,
  };
  const transcript = encodeByteString(
    indentJson(marshal(toWire("Transcript", t))),
  );
  if (transcript.byteLength > maxRawOutputBytes)
    throw new Error("observation transcript exceeds retained evidence limit");
  await publishMetadata(output, `${name}.transcript.json`, transcript);

  // The grader sees completed evidence, never an instruction to play the subject.
  const schema = selection.schema;
  const delivered = conversation(t);
  const prompt = graderPrompt(
    caseBytes,
    rubric,
    delivered,
    bank,
    schema,
    guidance,
    roles.grader.codexToolFree,
    roles.graderToolMode,
  );
  const graderFiles = new Map<string, Uint8Array>([
    ["_eval/case.json", caseBytes],
    ["_eval/conversation.json", delivered],
    ["_eval/rubric.md", rubric],
    ["_eval/bank.md", bank],
  ]);
  for (const [file, data] of files) graderFiles.set(file, data);
  for (const [ti, turn] of turns.entries())
    for (const [ai, artifact] of (turn.artifacts ?? []).entries()) {
      if (artifact.present !== true) continue;
      const file = artifactName(name, ti + 1, ai);
      graderFiles.set(
        `_eval/artifacts/${file}`,
        await readBounded(join(output, file), maxArtifactBytes),
      );
    }
  let grader: Selection = {
    ...selection,
    ...roles.grader,
  };
  if (name === "codex") {
    await publishMetadata(output, `${name}.schema.json`, schema);
    grader = { ...grader, outputSchemaPath: graderSchemaPath };
    graderFiles.set(graderSchemaPath, schema);
  }

  let card: Scorecard;
  for (let grade = 0; ; grade++) {
    let result;
    lastResolvedModel = undefined;
    try {
      result = await stage(
        signal,
        grader,
        graderFiles,
        output,
        name,
        withInline(prompt),
        timeout,
        deps,
      );
    } catch (cause) {
      const wrapped = new Error(`grader: ${message(cause)}`, { cause });
      throw attachObservationFailure(
        wrapped,
        attributeStageFailure(signal, "grader", cause),
      );
    }
    lastResolvedModel = result.resolvedModel;
    elapsedMs += result.durationMs;
    graderCalls.push(result.usage);
    const graderAttribution = (): ObservationFailureAttribution => ({
      stage: "grader",
      failureKind: signal.aborted ? "cancelled" : "scorecard",
      ...(lastResolvedModel !== undefined && {
        resolvedModel: lastResolvedModel,
      }),
    });
    try {
      card = parseScorecardForAsset(
        name,
        selection.model,
        () => selection.kind,
        result.final,
      );
    } catch (error) {
      throw attachObservationFailure(error, graderAttribution());
    }
    // Capture records belong to the launcher, never the grader.
    card.artifacts = [];
    let bankTiers = null;
    try {
      bankTiers = bankAssertionTiers(
        scenarioBankAssertionEntries(bank, c.scenario, false),
      );
    } catch {
      bankTiers = null;
    }
    card.assertions = withInventoryTiers(
      withInventoryText(
        card.assertions,
        new Map((c.assertions ?? []).map((a) => [a.id, a.text])),
      ),
      bankTiers,
    );
    try {
      validateObservationCard(card, c, t, extractProviderOutput);
      break;
    } catch (refusal) {
      if (grade !== 0 || !regradable(refusal))
        throw attachObservationFailure(refusal, graderAttribution());
      warn.write(
        `evals observe: warning: ${name}: grader card refused, re-grading once on the same transcript: ${message(refusal)}\n`,
      );
      try {
        await setAsideRefusedGrade(output, name);
      } catch (error) {
        throw attachObservationFailure(error, graderAttribution());
      }
    }
  }
  card.observation = {
    case_sha256: t.case_sha256,
    transcript_sha256: digest(transcript),
    bank_sha256: c.bank_sha256,
    inputs_sha256: t.inputs_sha256,
    rubric_sha256: digest(rubric),
  };
  card.durationMs = BigInt(Math.trunc(elapsedMs));
  const usage = observedUsage(subjectCalls, graderCalls);
  if (usage) card.observedUsage = usage;
  card.tokens = combinedUsage(usage)?.tokens ?? null;
  try {
    card = fitObservedUsage(card);
    await selection.validateRetained(output, card);
    await selection.publishCard(join(output, `${name}.scorecard.json`), card);
  } catch (error) {
    throw attachObservationFailure(error, {
      stage: "grader",
      failureKind: signal.aborted ? "cancelled" : "scorecard",
      ...(lastResolvedModel !== undefined && {
        resolvedModel: lastResolvedModel,
      }),
    });
  }
  return lastResolvedModel !== undefined
    ? { resolvedModel: lastResolvedModel }
    : {};
}

/**
 * Reports whether a refused card can be graded once more on the same
 * transcript: the refusal is, or was caused by, an absent citation quote or an
 * assertion inventory mismatch. The error's text plays no part.
 */
export function regradable(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (current === ErrQuoteAbsent || current instanceof InventoryError)
      return true;
  }
  return false;
}

/**
 * Retains the first refused grade before the retry by renaming
 * `<provider>.prompt.txt`, `.stdout` and `.stderr` in `output` to
 * `<provider>.grade-1.*`, in that order. The first rename that fails throws
 * `rename <old> <new>: <reason>` and leaves the rest where they were.
 */
export async function setAsideRefusedGrade(
  output: string,
  provider: string,
): Promise<void> {
  for (const suffix of ["prompt.txt", "stdout", "stderr"]) {
    const from = join(output, `${provider}.${suffix}`);
    const to = join(output, `${provider}.grade-1.${suffix}`);
    try {
      await rename(nodeFsPath(from), nodeFsPath(to));
    } catch (cause) {
      throw fromNodeError(
        "rename",
        `${from} ${to}`,
        cause as NodeJS.ErrnoException,
        process.platform,
        from,
      );
    }
  }
}
