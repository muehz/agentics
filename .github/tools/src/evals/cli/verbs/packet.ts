import { encodeByteString } from "../../encoding/byte-string.ts";
import type { Io } from "../io.ts";
import { FlagSet } from "../../flags/flagset.ts";
import { parseVerbFlags } from "../../flags/usage.ts";
import { trimSpace } from "../../encoding/text.ts";
import { marker, repoRoot } from "../../repo/root.ts";
import { resolveRepoPaths } from "../../repo/paths.ts";
import {
  artifactPrompt,
  buildConfiguration,
  buildLegacy,
  validConfiguration,
} from "../../packet/index.ts";

export async function run(argv: string[], io: Io): Promise<number> {
  const flags = new FlagSet("evals packet");
  const skill = flags.string(
    "skill",
    "",
    "skill name (skills/<name>/SKILL.md)",
  );
  const scenario = flags.string(
    "scenario",
    "",
    "scenario heading in the pinned bank (happy, edge, routing_boundary, adversarial)",
  );
  const out = flags.string("out", "", "packet directory to create");
  const depth = flags.int(
    "depth",
    2n,
    "how many link hops to follow from the target (1 = only files the target names)",
  );
  const repo = flags.string(
    "repo",
    "",
    "agentics checkout root (default: the checkout enclosing the working directory)",
  );
  const configuration = flags.string(
    "configuration",
    "",
    "explicit controlled packet: with_skill, old_skill, or without_skill",
  );
  const snapshot = flags.string(
    "snapshot",
    "",
    "repository-shaped snapshot required for old_skill",
  );
  const parsed = parseVerbFlags(flags, argv, io);
  if (parsed.status !== "ok") return parsed.status === "help" ? 0 : 2;
  const fail = (message: string, code = 2) => {
    io.stderr.write(encodeByteString(`evals packet: ${message}\n`));
    return code;
  };
  if (flags.isSet("configuration") && !validConfiguration(configuration.value))
    return fail(
      "--configuration must be with_skill, old_skill, or without_skill",
    );
  if (configuration.value === "old_skill" && trimSpace(snapshot.value) === "")
    return fail("--snapshot is required for old_skill");
  if (flags.isSet("snapshot") && configuration.value !== "old_skill")
    return fail("--snapshot is only valid with --configuration old_skill");
  if (flags.args().length || !skill.value || !scenario.value || !out.value)
    return fail("--skill, --scenario, and --out are required");
  if (depth.value < 1n) return fail("--depth must be at least 1");
  const root = repo.value || repoRoot(io.cwd);
  if (!root)
    return fail(
      `no agentics checkout found above the working directory (missing ${marker}); pass --repo`,
    );
  try {
    resolveRepoPaths(
      root,
      [
        { name: "out", value: out },
        { name: "snapshot", value: snapshot },
      ],
      io.cwd,
    );
  } catch (cause) {
    return fail(cause instanceof Error ? cause.message : String(cause));
  }
  let files: string[];
  try {
    // A positive int64 beyond the safe integer range is still large enough for
    // the traversal bound.
    const hops = Number(depth.value);
    files =
      configuration.value === ""
        ? await buildLegacy(
            root,
            skill.value,
            scenario.value,
            out.value,
            hops,
            artifactPrompt,
          )
        : (
            await buildConfiguration({
              repoRoot: root,
              snapshotRoot: snapshot.value,
              skill: skill.value,
              scenario: scenario.value,
              configuration: configuration.value,
              outputDir: out.value,
              depth: hops,
              artifactPrompt,
            })
          ).files;
  } catch (cause) {
    return fail(cause instanceof Error ? cause.message : String(cause), 1);
  }
  for (const file of files) io.stdout.write(encodeByteString(`${file}\n`));
  io.stdout.write(
    encodeByteString(`packet: ${out.value} (${files.length} files)\n`),
  );
  return 0;
}
