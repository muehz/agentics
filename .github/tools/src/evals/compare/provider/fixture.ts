/**
 * The repository the provider-verb comparisons run against.
 *
 * On top of the tiny checkout (skills `alpha` and `beta` with their banks, the
 * repository marker) it holds two skills copied from the enclosing Agentics
 * checkout: `handoff`, which declares no assertions and no artifacts,
 * and `forge`, an artifact skill with its bank. The engine's bundled fixtures
 * supply forge's artifact sources, so the repository holds none.
 *
 * It also copies `handoff`'s tolerated file while one exists. That bank has
 * known violations listed there, and without the file every handoff cycle
 * would stop at preflight. The file is deleted once the bank is swept clean,
 * so a missing file is skipped rather than refused.
 *
 * Only `handoff` and `forge` are listed in the plugin manifest, so only they
 * can be packaged, run and cycled. The packet builder needs a catalog
 * description for every listed skill and has none for `alpha` and `beta`;
 * those two stay subjects of `check` and of digests.
 */
import { cpSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  copyRepositoryInputs,
  createSandbox,
  tinyCheckout,
  type Sandbox,
} from "../fixture.ts";
import { requireAgenticsCheckout } from "../../testing/agentics.ts";

/** The author and committer date of every fixture commit. */
export const fixtureDate = "2026-01-01T00:00:00Z";

const copies = [
  "skills/handoff/SKILL.md",
  ".github/evals/skills/handoff.md",
  ".github/evals/skills/subjects/handoff.md",
  "skills/forge",
  ".github/evals/skills/forge.md",
  ".github/evals/skills/subjects/forge.md",
  "skills/gate/SKILL.md",
];
const handoffTolerated = ".github/evals/skills/handoff.tolerated.tsv";
const wildcardReference =
  "skills/forge/references/governance/compliance-audit-procedures.md";
const wildcard = "skills/*/SKILL.md";

let templateCache: { sourceRoot: string; sandbox: Sandbox } | undefined;
let templateCleanupRegistered = false;

function buildProviderFixture(
  sandbox: Sandbox,
  repoRoot: string,
  sourceRoot: string,
): void {
  tinyCheckout(sandbox, { repoRoot });
  for (const rel of copies)
    if (!existsSync(path.join(sourceRoot, rel)))
      throw new Error(`provider fixture source missing: ${rel}`);
  // The tolerated file is not checked above: copyRepositoryInputs skips a
  // missing source, and the file goes away once the bank is clean.
  copyRepositoryInputs(sandbox, sourceRoot, [...copies, handoffTolerated]);
  // The packet builder refuses a referenced path with a "*" component, so
  // the copy names one literal skill; latin1 keeps every other byte.
  const reference = sandbox.read(wildcardReference).toString("latin1");
  if (!reference.includes(wildcard))
    throw new Error(
      `provider fixture: ${wildcardReference} no longer holds ${wildcard}`,
    );
  sandbox.write(
    wildcardReference,
    Buffer.from(
      reference.replaceAll(wildcard, "skills/forge/SKILL.md"),
      "latin1",
    ),
  );
  sandbox.write(
    ".claude-plugin/plugin.json",
    '{"skills":["./skills/handoff","./skills/forge"]}\n',
  );
  sandbox.write(
    ".github/evals/skills.yaml",
    sandbox.read(".github/evals/skills.yaml").toString() +
      ["handoff", "forge"]
        .map(
          (skill) =>
            `  ${skill}:\n    last-evaluated: never\n    eval-status: not-run\n`,
        )
        .join(""),
  );
  sandbox.initGit();
  sandbox.commitAll("provider fixture", fixtureDate);
}

function getProviderFixtureTemplate(
  repoRoot: string,
  sourceRoot: string,
): string {
  if (
    templateCache !== undefined &&
    templateCache.sourceRoot === sourceRoot &&
    existsSync(templateCache.sandbox.root)
  ) {
    return templateCache.sandbox.root;
  }
  const template = createSandbox();
  try {
    buildProviderFixture(template, repoRoot, sourceRoot);
  } catch (cause) {
    template.dispose();
    throw cause;
  }
  templateCache?.sandbox.dispose();
  templateCache = { sourceRoot, sandbox: template };
  if (!templateCleanupRegistered) {
    templateCleanupRegistered = true;
    process.once("exit", () => {
      templateCache?.sandbox.dispose();
      templateCache = undefined;
    });
  }
  return template.root;
}

/**
 * Write the fixture repository into the sandbox and commit it. Every copied
 * file keeps its bytes except the one forge reference named below.
 */
export function providerFixture(ctx: {
  sandbox: Sandbox;
  repoRoot: string;
}): void {
  const { sandbox, repoRoot } = ctx;
  const sourceRoot = requireAgenticsCheckout();
  if (readdirSync(sandbox.root).length === 0) {
    const templateRoot = getProviderFixtureTemplate(repoRoot, sourceRoot);
    cpSync(templateRoot, sandbox.root, {
      recursive: true,
      verbatimSymlinks: true,
    });
    return;
  }
  buildProviderFixture(sandbox, repoRoot, sourceRoot);
}

function files(sandbox: Sandbox, rel: string): string[] {
  if (!existsSync(path.join(sandbox.root, rel)))
    throw new Error(`provider fixture: no ${rel}`);
  return readdirSync(path.join(sandbox.root, rel), { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? files(sandbox, `${rel}/${entry.name}`)
        : [`${rel}/${entry.name}`],
    )
    .sort();
}

/**
 * Write a repository-shaped snapshot holding an earlier revision of one
 * skill, commit it, and return its root. The snapshot lies inside the
 * sandbox so that both sides name it by the same masked path, and it is
 * committed so that the work tree stays clean. The earlier revision is the
 * current skill with one more line in `SKILL.md`.
 */
export function writeOldSkillSnapshot(
  sandbox: Sandbox,
  skill: string,
  rel = "old-skill",
): string {
  const source = `skills/${skill}`;
  for (const file of files(sandbox, source)) {
    const bytes = sandbox.read(file);
    sandbox.write(
      `${rel}/${file}`,
      file === `${source}/SKILL.md`
        ? Buffer.concat([bytes, Buffer.from("\nAn earlier revision.\n")])
        : bytes,
    );
  }
  sandbox.commitAll(`old ${skill} snapshot`, fixtureDate);
  return path.join(sandbox.root, ...rel.split("/"));
}

/** The rubric a run packet names, the one legacy packets name. */
const runPacketRubric = "skills/forge/references/evals/skill-eval-criteria.md";

/**
 * Write a legacy-layout packet for the `run` verb: `prompt.md` carrying the
 * identity lines the engines read and the target, bank and rubric lines a
 * reader lane must read in full, and the three files those lines name. The
 * bank is copied from the sandbox; the target and rubric are copied when the
 * sandbox holds them and are one line of text otherwise. It is left
 * uncommitted, as a packet built by the `packet` verb is.
 */
export function writeRunPacket(
  sandbox: Sandbox,
  options: {
    skill: string;
    scenario: string;
    configuration?: "with_skill" | "without_skill" | "old_skill";
    rel?: string;
    separateGrading?: boolean;
  },
): string {
  const rel = options.rel ?? "packet";
  const bank = `.github/evals/skills/${options.skill}.md`;
  if (!existsSync(path.join(sandbox.root, bank)))
    throw new Error(`provider fixture: no ${bank}`);
  sandbox.write(`${rel}/${bank}`, sandbox.read(bank));
  const target = `skills/${options.skill}/SKILL.md`;
  for (const [file, fallback] of [
    [target, `# ${options.skill}\n`],
    [runPacketRubric, "# Rubric\n"],
  ] as const)
    sandbox.write(
      `${rel}/${file}`,
      existsSync(path.join(sandbox.root, file)) ? sandbox.read(file) : fallback,
    );
  if (options.separateGrading) {
    sandbox.write(`${rel}/_eval/bank.md`, sandbox.read(`${rel}/${bank}`));
    sandbox.write(
      `${rel}/_eval/subject-input.md`,
      sandbox.read(`.github/evals/skills/subjects/${options.skill}.md`),
    );
    sandbox.write(
      `${rel}/_eval/rubric.md`,
      sandbox.read(`${rel}/${runPacketRubric}`),
    );
  }
  sandbox.write(
    `${rel}/prompt.md`,
    [
      "# Evaluation packet",
      "",
      `Target: ${target} - read it in full first, plus any referenced files it tells you to load`,
      `Pinned scenario bank: ${bank}`,
      `Rubric: ${runPacketRubric}`,
      "",
      `Scenario heading: ${options.scenario}`,
      "",
      `- asset (identity only): asset must be exactly "skills/${options.skill}/SKILL.md"`,
      `- scenario (identity only): scenario must be exactly "${options.scenario}"`,
      ...(options.configuration === undefined
        ? []
        : [
            "",
            `Configuration: ${options.configuration}. Report this exact configuration.`,
          ]),
      "",
    ].join("\n"),
  );
  return path.join(sandbox.root, ...rel.split("/"));
}
