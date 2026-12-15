import { FlagSet } from "../../flags/flagset.ts";
import { parseVerbFlags } from "../../flags/usage.ts";
import { quoteDiagnostic } from "../../encoding/text.ts";
import { isDateOnly } from "../../encoding/time.ts";
import {
  listOpenQualityIssues,
  type ListOpenQualityIssuesOptions,
} from "../../metadata/issues.ts";
import {
  proofAssetFiles,
  proveAssets,
  summaryLine,
  type ProofIssue,
} from "../../metadata/proof.ts";
import { repoRoot } from "../../repo/root.ts";
import type { Io } from "../io.ts";

export interface ProofDependencies {
  listOpenQualityIssues?: (
    options: ListOpenQualityIssuesOptions,
  ) => Promise<readonly ProofIssue[]>;
}

export async function run(argv: string[], io: Io): Promise<number> {
  return runProof(argv, io);
}

export async function runProof(
  argv: string[],
  io: Io,
  deps: ProofDependencies = {},
): Promise<number> {
  const flags = new FlagSet("evals proof");
  const since = flags.string(
    "since",
    "",
    "earliest accepted last-evaluated date, YYYY-MM-DD (default: no date check)",
  );
  const repo = flags.string("repo", "", "agentics checkout root");
  const githubRepo = flags.string(
    "github-repo",
    "muehz/agentics",
    "repository holding the skill-quality issues, OWNER/REPO",
  );
  const parsed = parseVerbFlags(flags, argv, io);
  if (parsed.status !== "ok") return parsed.status === "help" ? 0 : 2;
  const fail = (code: number, message: string) => {
    io.stderr.write(`evals proof: ${message}\n`);
    return code;
  };
  if (flags.args().length !== 0) return fail(2, "unexpected arguments");
  if (since.value !== "" && !isDateOnly(since.value))
    return fail(
      2,
      `--since must be YYYY-MM-DD, not ${quoteDiagnostic(since.value)}`,
    );
  const slash = githubRepo.value.indexOf("/");
  const owner = githubRepo.value.slice(0, slash);
  const name = githubRepo.value.slice(slash + 1);
  if (slash < 0 || owner === "" || name === "" || name.includes("/"))
    return fail(
      2,
      `--github-repo must be OWNER/REPO, not ${quoteDiagnostic(githubRepo.value)}`,
    );
  const root = repo.value || repoRoot(io.cwd);
  if (root === "") return fail(2, "no checkout found; pass --repo");
  try {
    proofAssetFiles(root, "skill");
  } catch (error) {
    return fail(2, error instanceof Error ? error.message : String(error));
  }
  let open: readonly ProofIssue[];
  try {
    open = await (deps.listOpenQualityIssues ?? listOpenQualityIssues)({
      owner,
      name,
      env: io.env,
      signal: io.signal,
    });
  } catch (error) {
    return fail(
      1,
      `listing open skill-quality issues: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    const { mismatches, summaries } = proveAssets(
      root,
      { since: since.value, kinds: ["skill"] },
      open,
    );
    for (const mismatch of mismatches) io.stdout.write(`${mismatch}\n`);
    for (const summary of summaries)
      io.stdout.write(`${summaryLine(summary)}\n`);
    return mismatches.length > 0 ? 1 : 0;
  } catch (error) {
    return fail(1, error instanceof Error ? error.message : String(error));
  }
}
