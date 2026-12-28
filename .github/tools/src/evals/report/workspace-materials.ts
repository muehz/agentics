import { own } from "../encoding/record.ts";
import { join } from "../packet/slash-path.ts";
import { aggregateLane } from "../results/aggregate.ts";
import { AssetKind } from "../results/kind.ts";
import { promptIdentity } from "../results/schema.ts";
import type { AggregateLeaf } from "../runs/aggregate.ts";
import type { AggregateRunHooks } from "../runs/configuration-reader.ts";
import { subScenarioCoverageFrom } from "../runs/coverage.ts";
import { MaxEvidenceBytes, readInputBounded } from "../runs/reader.ts";
import {
  workspaceSha256,
  type WorkspaceSmoke,
} from "../runs/workspace-smoke.ts";
import type { Root } from "../storage/root.ts";
import type { Configuration, Material } from "./types.ts";

const bankPin = "_eval/bank.md";

/** Check only the retained container type. The checks are evidence, not a new grading decision. */
export async function captureWorkspaceLane(
  prefix: string,
  capture: (label: string, path: string) => Promise<Buffer | null>,
  fail: (cause: unknown) => void,
): Promise<void> {
  for (const [label, suffix, shape] of [
    ["Workspace summary", ".json", "object"],
    ["Workspace checks", ".checks.json", "array"],
  ] as const) {
    const path = prefix + suffix;
    const bytes = await capture(label, path);
    if (bytes === null) continue;
    let value: unknown;
    try {
      value = JSON.parse(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          bytes,
        ),
      );
    } catch {
      value = null;
    }
    if (
      value === null ||
      typeof value !== "object" ||
      Array.isArray(value) !== (shape === "array")
    )
      fail(new Error(`${path}: expected JSON ${shape}`));
  }
  await capture("Workspace diff", prefix + ".diff");
  await capture("Workspace working tree diff", prefix + ".working-tree.diff");
  await capture("Workspace staged diff", prefix + ".staged.diff");
}

/** Reject drift before the legacy loader can pin later siblings to the first card's asset. */
export function workspaceReader(
  reader: AggregateRunHooks,
  smoke: WorkspaceSmoke,
): AggregateRunHooks {
  const expected = `skills/${smoke.skill}/SKILL.md`;
  return {
    ...reader,
    workspaceSmokeScenario: smoke.scenario,
    kindForAsset(asset) {
      if (asset !== expected)
        throw new Error(`workspace asset mismatch: expected ${expected}`);
      return reader.kindForAsset(asset);
    },
  };
}

/** Mixed grading methods can leave cards without summaries. Validate the selection itself. */
export function validateWorkspaceCards(
  smoke: WorkspaceSmoke,
  leaf: AggregateLeaf,
  providers: readonly string[],
): void {
  const { scenario, skill } = smoke;
  const invalid = new Set<string>();
  for (const provider of providers) {
    const cards = [
      own(leaf.Cards[provider] ?? {}, scenario),
      own(leaf.ExcludedCards[provider] ?? {}, scenario)?.Card,
    ];
    if (
      cards.every(
        (card) =>
          !card ||
          (card.asset === `skills/${skill}/SKILL.md` &&
            card.configuration === "with_skill" &&
            card.scenario === scenario &&
            card.provider === provider),
      )
    )
      continue;
    invalid.add(provider);
    delete leaf.Cards[provider];
    delete leaf.ExcludedCards[provider];
  }
  if (!invalid.size) return;
  // A smoke run has one scenario and at most two providers. After exclusion,
  // at most one valid sibling needs a previously withheld summary.
  leaf.Lanes = providers.map((provider) => {
    if (!invalid.has(provider)) {
      const existing = leaf.Lanes.find((lane) => lane.Provider === provider);
      if (existing) return existing;
      const card = own(leaf.Cards[provider] ?? {}, scenario);
      return aggregateLane(
        provider,
        card ? [card] : [],
        AssetKind.Skill,
        leaf.Validity?.[provider],
      );
    }
    return {
      ...aggregateLane(provider, [], AssetKind.Skill),
      Missing: [scenario],
      Diagnostics: [
        `${scenario}/${provider}.scorecard.json: workspace identity mismatch`,
      ],
    };
  });
}

/** Capture one packet for all selected lanes. Coverage never opens a path from the prompt. */
export async function prepareWorkspacePacket(
  root: Root,
  smoke: WorkspaceSmoke,
  config: Configuration,
): Promise<void> {
  const directory = join("packets", smoke.scenario);
  const promptPath = join(directory, "prompt.md");
  const bankPath = join(directory, bankPin);
  const prompt = await readInputBounded(root, promptPath, MaxEvidenceBytes);
  const bank = await readInputBounded(root, bankPath, MaxEvidenceBytes);
  if (workspaceSha256(prompt) !== smoke.prompt_sha256)
    throw new Error(`${promptPath}: hash mismatch`);
  if (workspaceSha256(bank) !== smoke.bank_sha256)
    throw new Error(`${bankPath}: hash mismatch`);
  const identity = promptIdentity(prompt);
  // Legacy prompts can default to with_skill. Controlled smoke prompts declare it explicitly.
  const lines = prompt.toString("latin1").split(/\r?\n/);
  const configurations = lines.filter((line) =>
    line.startsWith("Configuration:"),
  );
  if (
    !identity.ok ||
    identity.asset !== `skills/${smoke.skill}/SKILL.md` ||
    identity.scenario !== smoke.scenario ||
    identity.configuration !== "with_skill" ||
    configurations.length !== 1 ||
    configurations[0] !==
      "Configuration: with_skill. Report this exact configuration."
  )
    throw new Error(`${promptPath}: identity mismatch`);
  const pins = lines.filter((line) => line.startsWith("Pinned scenario bank:"));
  if (pins.length !== 1 || pins[0] !== `Pinned scenario bank: ${bankPin}`)
    throw new Error(`${promptPath}: expected one exact bank pin to ${bankPin}`);
  const packet: Material[] = [
    {
      Label: "Captured prompt",
      Path: promptPath,
      Text: prompt,
      Available: true,
    },
    {
      Label: "Captured scenario bank",
      Path: bankPath,
      Text: bank,
      Available: true,
    },
  ];
  const providers: string[] = [];
  for (const o of config.Observations ?? []) {
    (o.Materials ??= []).push(...packet);
    providers.push(o.Provider);
  }
  config.SubScenarioCoverage = await subScenarioCoverageFrom(
    [smoke.scenario],
    providers,
    config.Leaf.Cards,
    async (key) => (key === smoke.scenario ? prompt : null),
    async (key, path) =>
      key === smoke.scenario && path === bankPin ? bank : null,
  );
}
