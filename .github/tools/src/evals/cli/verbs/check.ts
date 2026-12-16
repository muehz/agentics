import type { Io } from "../io.ts";
import { FlagSet } from "../../flags/flagset.ts";
import { parseVerbFlags } from "../../flags/usage.ts";
import { encodeLine, fields, sortedMap } from "../../encoding/json-write.ts";
import { repoRoot } from "../../repo/root.ts";
import { runRules } from "../../rules/run.ts";

export async function run(argv: string[], io: Io): Promise<number> {
  const flags = new FlagSet("evals check");
  const repo = flags.string("repo", "", "agentics checkout root");
  const asJSON = flags.bool(
    "json",
    false,
    "print one JSON object per failure, then a closing line",
  );
  const parsed = parseVerbFlags(flags, argv, io);
  if (parsed.status !== "ok") return parsed.status === "help" ? 0 : 2;

  function auditError(cause: string): number {
    if (asJSON.value) io.stdout.write(encodeLine(sortedMap({ error: cause })));
    else io.stderr.write(`evals check: ${cause}\n`);
    return 2;
  }

  if (flags.args().length !== 0) return auditError("unexpected arguments");
  const root = repo.value || repoRoot(io.cwd);
  if (!root) return auditError("no checkout found; pass --repo");
  const { failures, error } = runRules(root);
  if (error !== null)
    return auditError(error instanceof Error ? error.message : String(error));

  for (const failure of failures) {
    if (asJSON.value) {
      io.stdout.write(
        encodeLine(
          fields([
            ["rule", failure.rule],
            ["path", failure.path],
            ["message", failure.message],
          ]),
        ),
      );
    } else {
      io.stdout.write(
        `[${failure.rule}] ${failure.path ? `${failure.path}: ` : ""}${failure.message}\n`,
      );
    }
  }
  if (asJSON.value)
    io.stdout.write(
      encodeLine(sortedMap({ done: true, failures: failures.length })),
    );
  return failures.length > 0 ? 1 : 0;
}
