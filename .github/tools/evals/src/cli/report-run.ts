import type { FlagSet } from "../flags/flagset.ts";
import { encodeByteString } from "../encoding/byte-string.ts";
import { trimSpace } from "../encoding/text.ts";
import type { prepare } from "../report/prepare.ts";
import type { attachPrevious } from "../report/previous.ts";
import type { Data } from "../report/types.ts";
import type {
  AggregateRunHooks,
  RunLoaderEnvironment,
} from "../runs/configuration-reader.ts";
import { validateAggregateSelection, type Reader } from "../runs/reader.ts";
import type { Io, Writer } from "./io.ts";

/** The retained-run reader that the report and view verbs prepare runs with and compare them by. */
export type ReportReader = AggregateRunHooks & Pick<Reader, "kindForAsset">;

/** The retained-run reader, loaded on first use. */
export async function wiredReader(): Promise<ReportReader> {
  const { retainedRunReader } = await import("./retained-reader.ts");
  return retainedRunReader;
}

/** Masks the credentials of `env` in a rendered page (the redaction default of `renderRedacted`). */
export async function wiredRedact(
  rendered: Uint8Array,
  env: NodeJS.ProcessEnv,
): Promise<Uint8Array> {
  const [{ renderSecrets }, { redactSecrets }] = await Promise.all([
    import("../provider/environment.ts"),
    import("../provider/redaction.ts"),
  ]);
  return redactSecrets(rendered, renderSecrets(env)).data;
}

/** Names of the flags the command line assigned, even when set to the default. */
export function explicitFlags(flags: FlagSet): Set<string> {
  const explicit = new Set<string>();
  for (const flag of flags.flags())
    if (flags.isSet(flag.name)) explicit.add(flag.name);
  return explicit;
}

/** Writes each preparation diagnostic on its own line, prefixed with the command. */
export function printDiagnostics(
  stderr: Writer,
  command: string,
  diagnostics: readonly string[],
): void {
  for (const diagnostic of diagnostics)
    stderr.write(encodeByteString(`${command}: ${diagnostic}\n`));
}

/**
 * Splits a comma list, trims Unicode whitespace and drops
 * the empty parts.
 */
export function splitList(value: string): string[] {
  const out: string[] = [];
  for (const part of value.split(",")) {
    const trimmed = trimSpace(part);
    if (trimmed !== "") out.push(trimmed);
  }
  return out;
}

export type ReportSelection =
  { ok: true; scenarios: string[]; providers: string[] } | { ok: false };

/**
 * Parses the scenario and provider selections and validates only the ones the
 * command line gave explicitly. Report the first refusal on stderr, checking
 * scenarios before providers.
 */
export function reportSelectors(
  stderr: Writer,
  command: string,
  explicit: ReadonlySet<string>,
  scenarios: string,
  providers: string,
): ReportSelection {
  const selections: [string, string[]][] = [
    ["scenarios", splitList(scenarios)],
    ["providers", splitList(providers)],
  ];
  for (const [name, selection] of selections) {
    if (!explicit.has(name)) continue;
    try {
      validateAggregateSelection(selection, null);
    } catch (cause) {
      stderr.write(
        encodeByteString(
          `${command}: ${cause instanceof Error ? cause.message : String(cause)}\n`,
        ),
      );
      return { ok: false };
    }
  }
  return {
    ok: true,
    scenarios: selections[0]![1],
    providers: selections[1]![1],
  };
}

/**
 * Writes the whole body and returns the write failure, if any. A sink that
 * reports a byte count lower than the body length without failing is a
 * short write; a sink that reports no count (a Node stream) is trusted.
 */
export function writeAll(w: Writer, body: Uint8Array): Error | null {
  let written: unknown;
  try {
    written = w.write(body);
  } catch (cause) {
    return cause instanceof Error ? cause : new Error(String(cause));
  }
  if (typeof written === "number" && written !== body.length)
    return new Error("short write");
  return null;
}

/** What a verb asks the owner to prepare: the run roots and the raw selections. */
export interface RunRequest {
  /** The verb name that prefixes every refusal written on stderr. */
  command: string;
  results: string;
  /** The previous run root; empty when there is none. */
  previous: string;
  /** Names of the flags the command line assigned. */
  explicit: ReadonlySet<string>;
  scenarios: string;
  providers: string;
}

/**
 * A run ready to render, or a refusal whose diagnostics are already on stderr.
 * The caller picks the exit status.
 */
export type PreparedRun =
  { status: "refused" } | { status: "prepared"; data: Data };

/** What preparation and redaction take from the caller, so any of it can be substituted. */
export interface RunPreparationDependencies {
  /**
   * Supplies the reader on first use, so an invocation refused before it reads
   * a run never loads the packet and provider modules.
   */
  reader?: () => Promise<ReportReader>;
  /** The host operations of a load; the file system when omitted. */
  environment?: RunLoaderEnvironment;
  /** Substitutes run preparation. */
  prepare?: typeof prepare;
  /** Substitutes the previous-run comparison. */
  attachPrevious?: typeof attachPrevious;
  /** Substitutes the redactor; the default masks the credentials of `env`. */
  redact?: (
    rendered: Uint8Array,
    env: NodeJS.ProcessEnv,
  ) => Uint8Array | Promise<Uint8Array>;
}

/**
 * Validates the explicit selections, prepares the run (and the previous run,
 * which is attached before the refusal check) and refuses unknown smoke
 * selections or a manifest whose card loading never started. A refusal has already
 * written its diagnostics on stderr; errors of the reader, preparation or
 * comparison propagate.
 */
export async function prepareSelectedRun(
  io: Io,
  request: RunRequest,
  deps: RunPreparationDependencies,
): Promise<PreparedRun> {
  const selection = reportSelectors(
    io.stderr,
    request.command,
    request.explicit,
    request.scenarios,
    request.providers,
  );
  if (!selection.ok) return { status: "refused" };
  const reader = await (deps.reader ?? wiredReader)();
  const prepareRun =
    deps.prepare ?? (await import("../report/prepare.ts")).prepare;
  const data = await prepareRun(
    reader,
    request.results,
    selection.scenarios,
    selection.providers,
    request.explicit.has("scenarios"),
    request.explicit.has("providers"),
    deps.environment,
  );
  if (request.previous !== "") {
    const attach =
      deps.attachPrevious ??
      (await import("../report/previous.ts")).attachPrevious;
    attach(
      reader,
      data,
      await prepareRun(
        reader,
        request.previous,
        null,
        null,
        false,
        false,
        deps.environment,
      ),
    );
  }
  if (
    data.SelectionRefused ||
    (data.Run.Manifest !== null && !data.Run.CardLoadingStarted)
  ) {
    printDiagnostics(io.stderr, request.command, data.Diagnostics ?? []);
    return { status: "refused" };
  }
  return { status: "prepared", data };
}

/**
 * Renders the run and masks the credentials of `env` in the result, so no
 * caller writes or publishes unredacted bytes. A render or redactor error
 * propagates, including one thrown synchronously.
 */
export async function renderRedacted(
  data: Data,
  render: (data: Data) => Uint8Array,
  env: NodeJS.ProcessEnv,
  redact: RunPreparationDependencies["redact"] = wiredRedact,
): Promise<Uint8Array> {
  return await redact(render(data), env);
}
