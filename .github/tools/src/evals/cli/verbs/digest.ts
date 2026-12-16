import { computeRootDigest } from "../../digest/digest.ts";
import { FlagSet } from "../../flags/flagset.ts";
import { parseVerbFlags } from "../../flags/usage.ts";
import { repoRoot } from "../../repo/root.ts";
import type { Io } from "../io.ts";

export async function run(argv: string[], io: Io): Promise<number> {
  const flags = new FlagSet("evals digest");
  const skill = flags.string("skill", "", "skill name");
  const repo = flags.string("repo", "", "agentics checkout root");
  const parsed = parseVerbFlags(flags, argv, io);
  if (parsed.status !== "ok") return parsed.status === "help" ? 0 : 2;
  if (flags.args().length !== 0 || skill.value === "") {
    io.stderr.write("evals digest: --skill is required\n");
    return 2;
  }
  const root = repo.value || repoRoot(io.cwd);
  if (root === "") {
    io.stderr.write("evals digest: no checkout found; pass --repo\n");
    return 2;
  }
  try {
    io.stdout.write(`${computeRootDigest(root, skill.value)}\n`);
    return 0;
  } catch (error) {
    io.stderr.write(
      `evals digest: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
}
