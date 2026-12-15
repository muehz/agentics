import { FlagSet } from "../../flags/flagset.ts";
import { parseVerbFlags } from "../../flags/usage.ts";
import { message } from "../../platform/error-message.ts";
import { encodeByteString } from "../../encoding/byte-string.ts";
import { resolveRepoPaths } from "../../repo/paths.ts";
import type { Data } from "../../report/types.ts";
import type { Io, Writer } from "../io.ts";
import {
  explicitFlags,
  prepareSelectedRun,
  printDiagnostics,
  renderRedacted,
  writeAll,
  type RunPreparationDependencies,
} from "../report-run.ts";

/** What a run of the verb takes from its owner, so a caller can substitute any of it. */
export interface ViewDependencies extends RunPreparationDependencies {
  /** Substitutes the HTML renderer. */
  render?: (data: Data) => Uint8Array;
  /** Substitutes the exclusive creation of the output file. */
  publish?: (output: string, body: Uint8Array) => Promise<void>;
}

export async function run(argv: string[], io: Io): Promise<number> {
  return runView(argv, io, {});
}

/**
 * Summarizes the distinct prior-run statuses that stop an observation from
 * being compared, in the order they are first seen.
 */
export function previousComparisonDiagnostics(data: Data): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const configuration of data.Configurations ?? [])
    for (const observation of configuration.Observations ?? []) {
      const status = observation.PreviousStatus;
      if (status === "" || status === "compatible" || seen.has(status))
        continue;
      seen.add(status);
      out.push(`previous comparison: ${status}`);
    }
  return out;
}

/** Prepares a retained run and presents it as one self-contained HTML page. */
export async function runView(
  argv: string[],
  io: Io,
  deps: ViewDependencies = {},
): Promise<number> {
  const flags = new FlagSet("evals view");
  const results = flags.string("results", "", "captured run root");
  const previous = flags.string("previous", "", "previous captured run root");
  const scenarios = flags.string("scenarios", "", "selected scenario names");
  const providers = flags.string("providers", "", "selected provider names");
  const output = flags.string(
    "out",
    "",
    "new offline HTML file (default: stdout)",
  );
  const stderr: Writer = {
    write: (chunk) =>
      io.stderr.write(
        typeof chunk === "string" ? encodeByteString(chunk) : chunk,
      ),
  };
  const parsed = parseVerbFlags(flags, argv, io);
  if (parsed.status === "help") return 0;
  if (parsed.status === "error") {
    stderr.write(`evals view: ${parsed.message}\n`);
    return 2;
  }
  const explicit = explicitFlags(flags);
  const explicitOutput = explicit.has("out");
  if (
    flags.args().length !== 0 ||
    results.value === "" ||
    (explicitOutput && output.value === "") ||
    (explicit.has("previous") && previous.value === "")
  ) {
    stderr.write(
      "evals view: --results is required; --out must name a new file; positional arguments are unsupported\n",
    );
    return 2;
  }
  try {
    resolveRepoPaths(
      "",
      [
        { name: "results", value: results },
        { name: "previous", value: previous },
        { name: "out", value: output },
      ],
      io.cwd,
    );
  } catch (cause) {
    stderr.write(`evals view: ${message(cause)}\n`);
    return 2;
  }
  const prepared = await prepareSelectedRun(
    io,
    {
      command: "evals view",
      results: results.value,
      previous: previous.value,
      explicit,
      scenarios: scenarios.value,
      providers: providers.value,
    },
    deps,
  );
  if (prepared.status === "refused") return 2;
  const data = prepared.data;
  let body: Uint8Array;
  try {
    const render =
      deps.render ??
      (await import("../../report/html/render.ts")).renderViewHtml;
    body = await renderRedacted(data, render, io.env, deps.redact);
  } catch (cause) {
    stderr.write(`evals view: render: ${message(cause)}\n`);
    return 1;
  }
  let failure: Error | null = null;
  if (explicitOutput) {
    const publish =
      deps.publish ??
      (await import("../../storage/view-publication.ts")).publishViewFile;
    try {
      await publish(output.value, body);
    } catch (cause) {
      failure = cause instanceof Error ? cause : new Error(String(cause));
    }
  } else failure = writeAll(io.stdout, body);
  if (failure !== null) {
    stderr.write(`evals view: write: ${failure.message}\n`);
    return 1;
  }
  if (!data.Complete) {
    stderr.write(`evals view: incomplete evidence (${data.Coverage})\n`);
    printDiagnostics(stderr, "evals view", data.Diagnostics ?? []);
    if (data.Previous !== null) {
      if (!data.Previous.Complete) {
        stderr.write(
          `evals view: previous run incomplete (${data.Previous.Coverage})\n`,
        );
        printDiagnostics(stderr, "evals view", data.Previous.Diagnostics ?? []);
      }
      printDiagnostics(
        stderr,
        "evals view",
        previousComparisonDiagnostics(data),
      );
    }
    return 1;
  }
  return 0;
}
