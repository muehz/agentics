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
  renderRedacted,
  writeAll,
  type RunPreparationDependencies,
} from "../report-run.ts";

/** What a run of the verb takes from its owner, so a caller can substitute any of it. */
export interface ReportDependencies extends RunPreparationDependencies {
  /** Substitutes the Markdown renderer. */
  render?: (data: Data) => Uint8Array;
}

export async function run(argv: string[], io: Io): Promise<number> {
  return runReport(argv, io, {});
}

/** Prepares a retained run and writes it to stdout as Markdown. */
export async function runReport(
  argv: string[],
  io: Io,
  deps: ReportDependencies = {},
): Promise<number> {
  const flags = new FlagSet("evals report");
  const results = flags.string("results", "", "captured run root");
  const previous = flags.string("previous", "", "previous captured run root");
  const scenarios = flags.string("scenarios", "", "selected scenario names");
  const providers = flags.string("providers", "", "selected provider names");
  const parsed = parseVerbFlags(flags, argv, io);
  if (parsed.status !== "ok") return parsed.status === "help" ? 0 : 2;
  const stderr: Writer = {
    write: (chunk) =>
      io.stderr.write(
        typeof chunk === "string" ? encodeByteString(chunk) : chunk,
      ),
  };
  const explicit = explicitFlags(flags);
  if (
    flags.args().length !== 0 ||
    results.value === "" ||
    (explicit.has("previous") && previous.value === "")
  ) {
    stderr.write(
      "evals report: --results is required and positional arguments are unsupported\n",
    );
    return 2;
  }
  try {
    resolveRepoPaths(
      "",
      [
        { name: "results", value: results },
        { name: "previous", value: previous },
      ],
      io.cwd,
    );
  } catch (cause) {
    stderr.write(`evals report: ${message(cause)}\n`);
    return 2;
  }
  const prepared = await prepareSelectedRun(
    io,
    {
      command: "evals report",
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
      (await import("../../report/markdown/render.ts")).renderMarkdown;
    body = await renderRedacted(data, render, io.env, deps.redact);
  } catch (cause) {
    stderr.write(`evals report: render: ${message(cause)}\n`);
    return 1;
  }
  const failure = writeAll(io.stdout, body);
  if (failure !== null) {
    stderr.write(`evals report: render: ${failure.message}\n`);
    return 1;
  }
  return data.Complete ? 0 : 1;
}
