import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export interface FixtureOptions {
  controlledSafe?: boolean;
  crlfBank?: boolean;
  missingEdge?: boolean;
  snapshot?: boolean;
}

const wildcard = "[wildcard](references/*.md)\n";
const docs = `# Docs fixture

[relative](references/first.md)
\`references/backtick.md\`
\`\`\`md
[fenced](references/fenced.md)
\`\`\`
[template](references/<name>.md)
[nonbreaking](references/non\u00a0breaking.md)
[outside](../../outside.md)
[cross-skill](../git/references/shared.md)
${wildcard}[dangling](references/dangling.md)
[directory](references/directory)
[leaf](references/leaf.bin)
`;
const docsBank = `# Docs bank

## happy
Lead scenario.
### First
First scenario.
###
Untitled scenario.
\`\`\`md
### Not a slot
\`\`\`
### Third
Third scenario.

## edge
Assertions:

- **E-1:** Preserve this assertion identity.

## adversarial
Read the bytes literally.
`;
const gitBank = `# Git bank

## happy
Assertions:

- **H-1:** Copies the original.

Artifacts:

- **H-1:** turn 1, source \`inputs/source.txt\`, output \`outputs/result.txt\`

## edge
Inspect an empty history.

## adversarial
Refuse invented evidence.
`;

/** Writes fixed bytes; the safe variant removes only the wildcard guidance reference. */
export function writeFixture(dir: string, options: FixtureOptions = {}): void {
  let skill = options.controlledSafe ? docs.replace(wildcard, "") : docs;
  if (options.snapshot)
    skill = skill.replace("# Docs fixture\n", "# Old docs fixture\n");
  let bank = options.missingEdge
    ? docsBank.replace("## edge\n", "## removed-edge\n")
    : docsBank;
  if (options.crlfBank) bank = bank.replaceAll("\n", "\r\n");
  const files: Record<string, string | Buffer> = {
    ".claude-plugin/plugin.json": `${JSON.stringify({ name: "fixture", skills: ["./skills/docs", "./skills/git", "./skills/gh"] })}\n`,
    ".claude/workflows/fleet-eval-skills.js":
      "// Fixture workflow; never executed.\n",
    "skills/docs/SKILL.md": skill,
    "skills/git/SKILL.md": "# Git fixture\n",
    "skills/gh/SKILL.md": "# GH fixture\n",
    "skills/docs/references/first.md": "# First hop\n\n[second](second.md)\n",
    "skills/docs/references/second.md": "# Second hop\n",
    "skills/docs/references/backtick.md": "# Backticked reference\n",
    "skills/docs/references/fenced.md":
      "# Fenced reference must not be copied\n",
    "skills/docs/references/template.md": "# Template decoy\n",
    "skills/docs/references/non\u00a0breaking.md": "# NBSP reference\n",
    "skills/docs/references/directory/child.md":
      "# Directory links are not recursive\n",
    "skills/docs/references/leaf.bin": Buffer.from([0, 13, 10, 255, 128, 10]),
    "skills/git/references/shared.md": "# Shared Git guidance\n",
    "outside.md": "# In-repository path outside the skill directory\n",
    ".github/evals/skills/docs.md": bank,
    ".github/evals/skills/git.md": gitBank,
    ".github/evals/skills/gh.md":
      "# GH bank\n\n## happy\nRead the issue.\n\n## routing_boundary\nLeave the local commit to git.\n",
    "skills/forge/references/evals/skill-eval-criteria.md":
      "# Current rubric\nScore the observed behavior.\n",
    "skills/forge/references/evals/skill-eval-runner-prompt.md":
      "# Current runner\nReport observed evidence.\n",
    "evals/fixtures/git/inputs/source.txt": "original artifact\n",
  };
  for (const [name, bytes] of Object.entries(files)) {
    const file = join(dir, name);
    mkdirSync(resolve(file, ".."), { recursive: true });
    writeFileSync(file, bytes);
  }
}

export const fixtureCases = [
  { name: "legacy-docs-happy-d2", skill: "docs", scenario: "happy", exit: 0 },
  {
    name: "legacy-docs-happy-d1",
    skill: "docs",
    scenario: "happy",
    depth: 1,
    exit: 0,
  },
  { name: "legacy-docs-edge", skill: "docs", scenario: "edge", exit: 0 },
  {
    name: "legacy-docs-adversarial-crlf",
    skill: "docs",
    scenario: "adversarial",
    crlfBank: true,
    exit: 0,
  },
  { name: "legacy-git-artifacts", skill: "git", scenario: "happy", exit: 0 },
  {
    name: "legacy-gh-routing-boundary",
    skill: "gh",
    scenario: "routing_boundary",
    exit: 0,
  },
  {
    name: "controlled-with_skill",
    skill: "docs",
    scenario: "happy",
    configuration: "with_skill",
    exit: 0,
  },
  {
    name: "controlled-without_skill",
    skill: "docs",
    scenario: "happy",
    configuration: "without_skill",
    exit: 0,
  },
  {
    name: "controlled-old_skill",
    skill: "docs",
    scenario: "happy",
    configuration: "old_skill",
    exit: 0,
  },
  { name: "err-scenario-unknown", skill: "docs", scenario: "unknown", exit: 1 },
  {
    name: "err-heading-missing",
    skill: "docs",
    scenario: "edge",
    missingEdge: true,
    exit: 1,
  },
  {
    name: "err-out-not-empty",
    skill: "docs",
    scenario: "happy",
    nonempty: true,
    exit: 1,
  },
] as const;

export type FixtureCase = (typeof fixtureCases)[number];

/** Gives both engines identical roots, setup, and argv for the complete golden matrix. */
export function prepareFixtureCase(scratch: string, fixtureCase: FixtureCase) {
  const base = resolve(scratch, fixtureCase.name);
  const repo = join(base, "repo");
  const snapshot = join(base, "snapshot");
  const out = join(base, "out");
  const configuration =
    "configuration" in fixtureCase ? fixtureCase.configuration : undefined;
  writeFixture(repo, {
    controlledSafe: configuration !== undefined,
    crlfBank: "crlfBank" in fixtureCase,
    missingEdge: "missingEdge" in fixtureCase,
  });
  if (configuration === "old_skill")
    writeFixture(snapshot, { controlledSafe: true, snapshot: true });
  if ("nonempty" in fixtureCase) {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "sentinel.txt"), "preexisting output\r\n");
  }
  const argv = [
    "packet",
    "--repo",
    repo,
    "--skill",
    fixtureCase.skill,
    "--scenario",
    fixtureCase.scenario,
    "--out",
    out,
  ];
  if ("depth" in fixtureCase) argv.push("--depth", String(fixtureCase.depth));
  if (configuration) argv.push("--configuration", configuration);
  if (configuration === "old_skill") argv.push("--snapshot", snapshot);
  return { argv, repo, snapshot, out };
}

/** Substitutes only literal root bytes; it never decodes or rewrites captured output. */
export function normalizeRoots(
  bytes: Buffer,
  roots: { out: string; repo: string; snapshot: string },
): Buffer {
  let result = bytes;
  for (const [key, token] of [
    ["out", "<OUT>"],
    ["repo", "<REPO>"],
    ["snapshot", "<SNAPSHOT>"],
  ] as const) {
    const needle = Buffer.from(roots[key]);
    const parts: Buffer[] = [];
    let start = 0;
    for (
      let offset = result.indexOf(needle);
      offset !== -1;
      offset = result.indexOf(needle, start)
    ) {
      parts.push(result.subarray(start, offset), Buffer.from(token));
      start = offset + needle.length;
    }
    parts.push(result.subarray(start));
    result = Buffer.concat(parts);
  }
  return result;
}
