import { graderLabel } from "../../results/scorecard.ts";
import { FlagSet } from "../../flags/flagset.ts";
import { parseVerbFlags } from "../../flags/usage.ts";
import { message } from "../../platform/error-message.ts";
import { encodeByteString } from "../../encoding/byte-string.ts";
import { terminalLiteral } from "../../encoding/text.ts";
import type { StampDeps } from "../../metadata/stamp.ts";
import { skillTarget, validateName } from "../../packet/target.ts";
import { recordPath } from "../../record/evalrecord.ts";
import { resolveRepoPaths } from "../../repo/paths.ts";
import { repoRoot } from "../../repo/root.ts";
import type { EvalRun } from "../../runs/evalrun.ts";
import type { Io } from "../io.ts";

/**
 * Rejects a skill name that could escape its asset directory. The model-calling
 * verbs share this rule with stamp, so one pattern and one message serve both.
 */
export { validateName as validateCycleSkill };

/** The one retained-run read stamp performs. */
export interface StampReader {
  loadEvalRun(dir: string): Promise<EvalRun>;
}

export interface StampVerbDependencies {
  /** Supplies the reader on first use, so a refused invocation never loads it. */
  reader?: () => Promise<StampReader>;
  digest?: StampDeps["digest"];
  rewrite?: StampDeps["rewrite"];
  publish?: StampDeps["publish"];
}

/**
 * Binds the retained-run reader on first use. The reader pulls in the packet,
 * provider, and storage modules, which an argument error never needs.
 */
async function wiredReader(): Promise<StampReader> {
  const [{ retainedRunReader }, evalrun] = await Promise.all([
    import("../retained-reader.ts"),
    import("../../runs/evalrun.ts"),
  ]);
  return { loadEvalRun: (dir) => evalrun.loadEvalRun(retainedRunReader, dir) };
}

export async function run(argv: string[], io: Io): Promise<number> {
  return runStamp(argv, io);
}

/** Validates retained cycle evidence and records it in the skill's entry of the evaluation record. */
export async function runStamp(
  argv: string[],
  io: Io,
  deps: StampVerbDependencies = {},
): Promise<number> {
  const flags = new FlagSet("evals stamp");
  const resultsDir = flags.string(
    "results",
    "",
    "retained evals cycle run directory",
  );
  const skill = flags.string("skill", "", "skill name");
  const repo = flags.string("repo", "", "agentics checkout root");
  const parsed = parseVerbFlags(flags, argv, io);
  if (parsed.status !== "ok") return parsed.status === "help" ? 0 : 2;
  const stdout = (text: string) => void io.stdout.write(encodeByteString(text));
  const stderr = (text: string) => void io.stderr.write(encodeByteString(text));
  const fail = (code: number, text: string) => {
    stderr(`evals stamp: ${text}\n`);
    return code;
  };
  if (
    flags.args().length !== 0 ||
    resultsDir.value === "" ||
    skill.value === ""
  )
    return fail(2, "--results and --skill are required");
  try {
    validateName(skill.value);
  } catch (cause) {
    return fail(2, message(cause));
  }
  const root = repo.value || repoRoot(io.cwd);
  if (root === "") return fail(2, "no checkout found; pass --repo");
  try {
    resolveRepoPaths(root, [{ name: "results", value: resultsDir }], io.cwd);
  } catch (cause) {
    return fail(2, message(cause));
  }
  const reader = await (deps.reader ?? wiredReader)();
  // Loaded after the arguments are accepted: the stamp policy brings in the
  // storage owner, which a refused invocation never needs.
  const { stamp } = await import("../../metadata/stamp.ts");
  const stampDeps: StampDeps = {
    reader,
    assetPath: (_kind, name) => skillTarget(name).asset,
  };
  if (deps.digest !== undefined) stampDeps.digest = deps.digest;
  if (deps.rewrite !== undefined) stampDeps.rewrite = deps.rewrite;
  if (deps.publish !== undefined) stampDeps.publish = deps.publish;
  const { outcome, error } = await stamp(
    { root, results: resultsDir.value, kind: "skill", name: skill.value },
    stampDeps,
  );
  // Warnings come first so a publication that landed but failed to close is
  // reported whether or not the stamp then refuses.
  for (const warning of outcome.warnings)
    stderr(`evals stamp: warning: ${message(warning)}\n`);
  if (error !== null) return fail(1, error.message);
  const evaluated = outcome.run!;
  const lanes = (evaluated.Record.providers ?? []).map((provider, i) => {
    const verdict = evaluated.Current[i]?.Verdict ?? "incomplete";
    const model = provider.graderModel ?? provider.requestedModel;
    const grader =
      provider.graderProvider || model !== provider.requestedModel
        ? " [grader: " +
          terminalLiteral(graderLabel(provider.graderProvider, model)) +
          "]"
        : "";
    return `${provider.name}/${terminalLiteral(provider.requestedModel)}${grader}: ${verdict}`;
  });
  const { status, lastEvaluated, digest } = outcome.values;
  stdout(
    `stamped: ${skill.value} in ${recordPath}: ${status} ${lastEvaluated} digest ${digest.slice(0, 12)} from ${terminalLiteral(resultsDir.value)} (${lanes.join("; ")})\n`,
  );
  return 0;
}
