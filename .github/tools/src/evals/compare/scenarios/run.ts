import type { Sandbox } from "../fixture.ts";
import { writeRunPacket } from "../provider/fixture.ts";
import {
  shimServices,
  stageDirectoryMask,
  survivorsOnly,
  type ShimServicesOptions,
} from "../provider/shim-services.ts";
import type { Scenario } from "../scenario.ts";

/** The `--output` value of every scenario, relative to the sandbox root. */
const outputDir = "out";

/** The `--packet` value of every scenario, relative to the sandbox root. */
const packetDir = "packet";

/** The model every selected lane is given. */
const model = "claude-haiku-5-5";

const windows = process.platform === "win32";

// On Windows every storage operation of the TypeScript engine starts a helper
// process of about half a second, and one provider launch makes over a
// hundred of them. A side that starts one provider took 54 to 68 seconds on a
// fast host, three lanes took 144, and several suites running at once have
// pushed one launch past the runner's default limit. The limits are about
// four times those times.
const oneLaunchMs = 300_000;
const threeLaunchesMs = 600_000;

// The lane's deadline starts before the packet is staged. On Windows the
// TypeScript engine needed 28 to 32 seconds on a fast host to stage the
// packet, start the provider and have it write its record, so a deadline
// below that expires before any provider exists and the two engines no longer
// fail the same way. Elsewhere two seconds are enough.
const laneDeadline = windows ? "60s" : "2s";

// The scenario has an assertion, so a card whose assertion ids do not match
// the bank would be refused if the run checked the inventory.
const bank = `# demo scenario bank

## happy

\`\`\`text
Happy request.
\`\`\`

Assertions:

- **D-H01:** Does the first thing.
`;

/**
 * Both engines resolve `--packet` and `--output` against the repository root
 * found from the working directory, so the sandbox holds the marker. The
 * packet holds only packet files, because it is staged as the provider's
 * working directory and the shim records every file there.
 */
function writeRepository(sandbox: Sandbox): void {
  sandbox.write(".claude-plugin/plugin.json", "{}\n");
  sandbox.write(".github/evals/skills/demo.md", bank);
  sandbox.write(
    ".github/evals/skills/subjects/demo.md",
    "%% scenario happy\n%% case\nHappy request.\n",
  );
  writeRunPacket(sandbox, { skill: "demo", scenario: "happy", rel: packetDir });
}

const base = ["--packet", packetDir, "--output", outputDir];

interface Case {
  name: string;
  args: readonly string[];
  /** Runs after the repository and packet were written. */
  setup?(sandbox: Sandbox): void;
  services?: ShimServicesOptions;
  /** Long-running by construction, so the short comparison leaves it out. */
  slow?: boolean;
  /**
   * The limit of one side on Windows, for a scenario that starts a provider.
   * It is separate from `slow`, which would drop the scenario from the short
   * comparison on every platform.
   */
  windowsLimitMs?: number;
  normalize?: Scenario["normalize"];
}

function entry(item: Case): Scenario {
  const timeoutMs = windows ? item.windowsLimitMs : undefined;
  return {
    name: item.name,
    setup: ({ sandbox }) => {
      writeRepository(sandbox);
      item.setup?.(sandbox);
    },
    args: () => [...item.args],
    services: shimServices({
      // Reader paths under --output read <OUT> in recorded argv.
      output: outputDir,
      ...item.services,
      ...(timeoutMs === undefined ? {} : { scenarioTimeoutMs: timeoutMs }),
    }),
    // The staged root inside each lane's MCP config has a random name.
    masks: [stageDirectoryMask],
    ...(item.slow ? { slow: true } : {}),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(item.normalize ? { normalize: item.normalize } : {}),
  };
}

export function scenarios(_options: { repoRoot: string }): Scenario[] {
  const cases: Case[] = [
    {
      name: "run:ok-claude",
      windowsLimitMs: oneLaunchMs,
      args: ["run", ...base, "--claude", model],
    },
    {
      name: "run:ok-three-lanes",
      windowsLimitMs: threeLaunchesMs,
      slow: true,
      args: [
        "run",
        ...base,
        "--claude",
        model,
        "--codex",
        model,
        "--copilot",
        model,
      ],
    },
    {
      name: "run:exit-process",
      windowsLimitMs: oneLaunchMs,
      args: ["run", ...base, "--claude", model],
      services: { mode: "exit" },
    },
    {
      name: "run:timeout",
      windowsLimitMs: oneLaunchMs,
      slow: true,
      args: ["run", ...base, "--claude", model, "--timeout", laneDeadline],
      services: { mode: "hang" },
    },
    {
      name: "run:transport",
      windowsLimitMs: oneLaunchMs,
      args: ["run", ...base, "--claude", model],
      services: { mode: "garbage" },
    },
    {
      // The run verb selects lanes without the bank inventory, so a card whose
      // assertion ids do not match the bank is published.
      name: "run:grader",
      windowsLimitMs: oneLaunchMs,
      args: ["run", ...base, "--claude", model],
      services: { mode: "bad-assertions" },
    },
    {
      name: "run:scorecard",
      windowsLimitMs: oneLaunchMs,
      args: ["run", ...base, "--claude", model],
      services: { mode: "bad-card" },
    },
    {
      name: "run:descendant",
      windowsLimitMs: oneLaunchMs,
      slow: true,
      args: ["run", ...base, "--claude", model],
      services: { mode: "descendant" },
      normalize: survivorsOnly,
    },
    {
      name: "run:existing-card",
      args: ["run", ...base, "--claude", model],
      setup: (sandbox) =>
        sandbox.write(`${outputDir}/claude.scorecard.json`, "{}\n"),
    },
    {
      name: "run:missing-prompt",
      args: ["run", ...base, "--claude", model],
      setup: (sandbox) => sandbox.remove(`${packetDir}/prompt.md`),
    },
    {
      // The timeout is checked first, so no output directory is created.
      name: "run:bad-timeout",
      args: ["run", ...base, "--claude", model, "--timeout", "0s"],
    },
    {
      name: "run:no-provider",
      args: ["run", ...base],
    },
    {
      // Only the claude shim is installed, so codex is missing on both sides.
      name: "run:missing-executable",
      args: ["run", ...base, "--codex", model],
      services: { lanes: ["claude"] },
    },
    {
      // A leading flag routes to the run verb.
      name: "run:verbless-flag",
      windowsLimitMs: oneLaunchMs,
      args: [...base, "--claude", model],
    },
  ];
  return cases.map(entry);
}
