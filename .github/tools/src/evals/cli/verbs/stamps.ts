import { FlagSet } from "../../flags/flagset.ts";
import { parseVerbFlags } from "../../flags/usage.ts";
import { stampReportBetween, type StampReport } from "../../metadata/stamps.ts";
import { repoRoot } from "../../repo/root.ts";
import type { Io } from "../io.ts";

export async function run(argv: string[], io: Io): Promise<number> {
  const flags = new FlagSet("evals stamps");
  const base = flags.string(
    "base",
    "",
    "base ref; the report starts at its merge base with --head",
  );
  const head = flags.string("head", "", "head ref");
  const repo = flags.string("repo", "", "agentics checkout root");
  const parsed = parseVerbFlags(flags, argv, io);
  if (parsed.status !== "ok") return parsed.status === "help" ? 0 : 2;
  if (flags.args().length !== 0 || base.value === "" || head.value === "") {
    io.stderr.write("evals stamps: --base and --head are required\n");
    return 2;
  }
  const root = repo.value || repoRoot(io.cwd);
  if (root === "") {
    io.stderr.write("evals stamps: no checkout found; pass --repo\n");
    return 2;
  }
  try {
    const { from, to, report } = stampReportBetween(
      root,
      base.value,
      head.value,
    );
    writeStampReport(io.stdout, from, to, report);
    return 0;
  } catch (error) {
    io.stderr.write(
      `evals stamps: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
}

export function writeStampReport(
  output: Io["stdout"],
  base: string,
  head: string,
  report: StampReport,
): void {
  output.write(
    `## Eval stamp changes\n\nCompared merge base \`${base.slice(0, 12)}\` with \`${head.slice(0, 12)}\`.\n`,
  );
  if (report.notComparable !== "") {
    output.write(`\n${report.notComparable}\n`);
    return;
  }
  output.write("\n### Moved from passing\n\n");
  if (report.reset.length === 0) output.write("none\n");
  for (const change of report.reset) {
    output.write(
      `- \`${change.path}\`: ${change.from ?? ""} -> ${change.to}\n`,
    );
  }
  output.write("\n### Content changed while not-run\n\n");
  if (report.changed.length === 0) output.write("none\n");
  for (const change of report.changed) {
    const suffix = change.note
      ? ` (${change.note})`
      : !change.from
        ? " (new)"
        : "";
    output.write(`- \`${change.path}\`${suffix}\n`);
  }
  if (report.methodChanges.length > 0) {
    output.write(
      "\n### Incomparable grading methods\n\n| Skill | Base method | Head method |\n| --- | --- | --- |\n",
    );
    for (const { skill, base, head } of report.methodChanges)
      output.write(`| ${skill} | ${base} | ${head} |\n`);
  }
}
