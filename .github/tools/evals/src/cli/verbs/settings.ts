import { FlagSet } from "../../flags/flagset.ts";
import { parseVerbFlags } from "../../flags/usage.ts";
import { isNotExist } from "../../platform/fs-error.ts";
import { terminalLiteral } from "../../encoding/text.ts";
import {
  readRecord,
  recordPath,
  settingsLines,
} from "../../record/evalrecord.ts";
import type { Io } from "../io.ts";

export async function run(argv: string[], io: Io): Promise<number> {
  const flags = new FlagSet("evals settings");
  const repo = flags.string(
    "repo",
    "",
    `agentics checkout whose ${recordPath} is read (required)`,
  );
  const parsed = parseVerbFlags(flags, argv, io);
  if (parsed.status !== "ok") return parsed.status === "help" ? 0 : 2;
  if (flags.args().length !== 0 || repo.value === "") {
    io.stderr.write(
      "evals settings: --repo is required; positional arguments are not accepted\n",
    );
    return 2;
  }
  try {
    const record = readRecord(repo.value);
    io.stdout.write(settingsLines(record.settings));
    return 0;
  } catch (error) {
    if (isNotExist(error))
      io.stderr.write(
        `evals settings: ${recordPath} is missing in ${repo.value}\n`,
      );
    else
      io.stderr.write(
        `evals settings: ${terminalLiteral(error instanceof Error ? error.message : String(error))}\n`,
      );
    return 1;
  }
}
