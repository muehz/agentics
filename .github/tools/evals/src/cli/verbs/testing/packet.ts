import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCli } from "../../../testing/run-cli.ts";
import { withAgenticsPrompt } from "../../../packet/testing/recorded-prompt.ts";

export const cli = fileURLToPath(new URL("../../main.ts", import.meta.url));
export const golden = fileURLToPath(
  new URL("../../../packet/fixtures/golden/", import.meta.url),
);
export const usage = `Usage of evals packet:
  -configuration string
    \texplicit controlled packet: with_skill, old_skill, or without_skill
  -depth int
    \thow many link hops to follow from the target (1 = only files the target names) (default 2)
  -out string
    \tpacket directory to create
  -repo string
    \tagentics checkout root (default: the checkout enclosing the working directory)
  -scenario string
    \tscenario heading in the pinned bank (happy, edge, routing_boundary, adversarial)
  -skill string
    \tskill name (skills/<name>/SKILL.md)
  -snapshot string
    \trepository-shaped snapshot required for old_skill
`;
export const required = [
  "--skill",
  "docs",
  "--scenario",
  "happy",
  "--out",
  "out",
];
export const missing = "--skill, --scenario, and --out are required";
export const invalidConfiguration =
  "--configuration must be with_skill, old_skill, or without_skill";
export const snapshotOnly =
  "--snapshot is only valid with --configuration old_skill";
export const cases: [string, string[], string][] = [
  [
    "invalid configuration precedes required flags",
    ["--configuration", "bad"],
    invalidConfiguration,
  ],
  [
    "explicit empty configuration",
    ["--configuration", ""],
    invalidConfiguration,
  ],
  [
    "last empty configuration wins",
    ["--configuration", "with_skill", "--configuration="],
    invalidConfiguration,
  ],
  [
    "missing old snapshot",
    ["--configuration", "old_skill"],
    "--snapshot is required for old_skill",
  ],
  [
    "Go whitespace old snapshot",
    ["--configuration", "old_skill", "--snapshot", "\u0085\u00a0"],
    "--snapshot is required for old_skill",
  ],
  ["snapshot with legacy", ["--snapshot", "S"], snapshotOnly],
  [
    "snapshot with with_skill",
    ["--configuration", "with_skill", "--snapshot", "S"],
    snapshotOnly,
  ],
  [
    "snapshot with without_skill",
    ["--configuration", "without_skill", "--snapshot", "S"],
    snapshotOnly,
  ],
  ["explicit empty snapshot", ["--snapshot="], snapshotOnly],
  ["missing skill", ["--scenario", "happy", "--out", "out"], missing],
  ["missing scenario", ["--skill", "docs", "--out", "out"], missing],
  ["missing out", ["--skill", "docs", "--scenario", "happy"], missing],
  ["last empty skill wins", [...required, "--skill="], missing],
  [
    "Go nonblank BOM snapshot reaches requirements",
    ["--configuration", "old_skill", "--snapshot", "\ufeff"],
    missing,
  ],
  ["positional stops flags", ["stray", "--configuration", "bad"], missing],
  ["extra positional", [...required, "stray"], missing],
  ["double dash positional", [...required, "--", "--help"], missing],
  ["requirements precede depth", ["--depth", "0"], missing],
  ["zero depth", [...required, "--depth", "0"], "--depth must be at least 1"],
  [
    "negative depth",
    [...required, "--depth", "-0x1"],
    "--depth must be at least 1",
  ],
  [
    "last depth wins",
    [...required, "--depth", "2", "--depth", "0"],
    "--depth must be at least 1",
  ],
];
/** Configurations of the depth-bridge tests, in run order; "" is the legacy packet. */
export const depthConfigurations = [
  "",
  "with_skill",
  "old_skill",
  "without_skill",
];

export function tree(root: string): Record<string, Buffer> {
  const entries: Record<string, Buffer> = {};
  function walk(dir: string, relative: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), name);
      else entries[name] = fs.readFileSync(path.join(dir, entry.name));
    }
  }
  if (fs.existsSync(root)) walk(root, "");
  return entries;
}
export function goldenTree(name: string): Record<string, Buffer> {
  const raw = tree(path.join(golden, name, "tree"));
  const entries: Record<string, Buffer> = {};
  for (const [key, value] of Object.entries(raw)) {
    const moved = key.startsWith("evals/skills/") ? `.github/${key}` : key;
    entries[moved] =
      moved === "prompt.md"
        ? Buffer.from(
            withAgenticsPrompt(value)
              .toString("latin1")
              .replaceAll("evals/skills/", ".github/evals/skills/"),
            "latin1",
          )
        : value;
  }
  return entries;
}
export function goldenStdout(name: string, legacy: boolean): Buffer {
  const raw = fs.readFileSync(path.join(golden, name, "stdout.txt"), "latin1");
  const moved = raw.replaceAll("evals/skills/", ".github/evals/skills/");
  if (!legacy) return Buffer.from(moved, "latin1");
  const lines = moved.split("\n");
  // Format: prompt.md, sorted copied files..., "packet: <OUT> (<N> files)", ""
  const summary = lines
    .at(-2)!
    .replace(/\((\d+) files\)$/, (_, count) => `(${Number(count) + 2} files)`);
  const listed = [
    "_eval/bank.md",
    "_eval/rubric.md",
    ...lines.slice(1, -2),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return Buffer.from([lines[0]!, ...listed, summary, ""].join("\n"), "latin1");
}
export async function child(argv: string[], cwd = process.cwd()) {
  const result = await runCli(
    { command: process.execPath, args: [cli] },
    argv,
    {
      cwd,
      timeoutMs: process.platform === "win32" ? 180000 : 120000,
    },
  );
  assert.equal(
    result.timedOut,
    false,
    "packet child exceeded its offline budget",
  );
  return result;
}
