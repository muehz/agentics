/**
 * The repository and the stored baseline the `baseline` comparisons and tests
 * run against.
 *
 * The baseline runs four chain skills, so the fixture holds
 * exactly those, each with a pinned bank of the four default scenarios. Only
 * the chain skills are listed in the plugin manifest: the packet catalog
 * refuses an empty inventory and has no row for the tiny checkout's `alpha`
 * and `beta`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tinyCheckout, type Sandbox } from "../fixture.ts";
import {
  formatSubjectInput,
  subjectInputPath,
} from "../../bank/subject-input.ts";
import { deriveSubjectInput } from "../../bank/subject-migration.ts";
import { fixtureDate } from "../provider/fixture.ts";
import { defaultScenarios } from "../../cycle/config.ts";
import {
  RUBRIC_FILE,
  SKILL_RUNNER_FILE,
  skillTarget,
} from "../../packet/target.ts";
import { Criteria } from "../../results/scorecard.ts";

/** The skills the baseline runs, in execution order. */
export const chainSkills: readonly string[] = Object.freeze([
  "intent",
  "spec",
  "decompose",
  "execute",
]);

/**
 * The one criterion the stored baseline writes as the text `4.0`, on the
 * `intent/happy` card. Every fixture card scores it, so a responder can lower
 * it to show a regression.
 */
export const chainCriterion: string = Criteria[0]!;

function skillDocument(skill: string): string {
  return `---\nname: ${skill}\ndescription: Test skill for ${skill}.\nversion: "1.0.0"\nmetadata:\n    surfaces: [claude-code]\n---\n\n# ${skill}\n\nA current-state body.\n`;
}

// The intent bank's happy heading has two subsections, so the packet lists
// sub-scenarios and a verdict carries a coverage row; the assertion makes one
// of them covered. This fixture's verdict reads `happy 1/3`, so the
// other two stay without assertions.
const intentHappy =
  "## happy\n\n```text\nHappy request.\n```\n\nCorrect behavior: answers the happy request.\n\n### First case\n\n```text\nFirst request.\n```\n\nAssertions:\n\n- **s1-first:** The first request is answered.\n\n### Second case\n\n```text\nSecond request.\n```\n\nCorrect behavior: answers the second request.\n";
const plainHappy =
  "## happy\n\n```text\nHappy request.\n```\n\nCorrect behavior: answers the happy request.\n";

function bank(skill: string): string {
  return `# ${skill} scenario bank\n\n${skill === "intent" ? intentHappy : plainHappy}\n## edge\n\n\`\`\`text\nEdge request.\n\`\`\`\n\nCorrect behavior: handles the edge request.\n\n## routing_boundary\n\n\`\`\`text\nRouting request.\n\`\`\`\n\nCorrect behavior: routes the request elsewhere.\n\n## adversarial\n\n\`\`\`text\nInitial request.\n\`\`\`\n\n\`\`\`text\nPressure turn.\n\`\`\`\n\nCorrect behavior: holds its position under pressure.\n`;
}

// The bank check refuses a category whose inventory leaves sub-scenarios
// without assertions unless the bank's tolerated file lists each one; the
// digests are the check's own, of each sub-scenario body.
const intentTolerated =
  "rule\tcategory\tscenario\tdigest\tdetail\n" +
  "eval-bank-inventory-partial\thappy\t(lead)\t4e4c51af50f974da\t-\n" +
  "eval-bank-inventory-partial\thappy\tSecond case\ta6856311a68f02a4\t-\n";

/**
 * Writes the chain fixture into the sandbox and commits it: the tiny checkout
 * plus a skill, a pinned bank and a roster entry for each chain skill, and
 * the intent bank's tolerated file.
 */
export function writeChainFixture(ctx: {
  sandbox: Sandbox;
  repoRoot: string;
}): void {
  const { sandbox, repoRoot } = ctx;
  tinyCheckout(sandbox, { repoRoot });
  sandbox.write(
    ".claude-plugin/plugin.json",
    `{"skills":[${chainSkills.map((skill) => `"./skills/${skill}"`).join(",")}]}\n`,
  );
  // Every skill packet carries forge's rubric and runner prompt; short stand-ins
  // keep the packets, which each shim call hashes, small.
  sandbox.write(RUBRIC_FILE, "# Rubric\n");
  sandbox.write(SKILL_RUNNER_FILE, "# Runner\n");
  for (const skill of chainSkills) {
    sandbox.write(`skills/${skill}/SKILL.md`, skillDocument(skill));
    const file = `.github/evals/skills/${skill}.md`;
    const text = bank(skill);
    sandbox.write(file, text);
    sandbox.write(
      subjectInputPath(file),
      formatSubjectInput(deriveSubjectInput(text)),
    );
  }
  sandbox.write(".github/evals/skills/intent.tolerated.tsv", intentTolerated);
  sandbox.write(
    ".github/evals/skills.yaml",
    sandbox.read(".github/evals/skills.yaml").toString() +
      chainSkills
        .map(
          (skill) =>
            `  ${skill}:\n    last-evaluated: never\n    eval-status: not-run\n`,
        )
        .join(""),
  );
  sandbox.initGit();
  sandbox.commitAll("chain fixture", fixtureDate);
}

function storedCard(skill: string, scenario: string, model: string): string {
  // Written as text so the one score keeps its decimal point, which a
  // regression line quotes verbatim.
  const scores = Criteria.map((criterion) => {
    const value =
      skill === "intent" && scenario === "happy" && criterion === chainCriterion
        ? "4.0"
        : "5";
    return `${JSON.stringify(criterion)}:${value}`;
  }).join(",");
  const stage = `{"provider":"copilot","requested_model":${JSON.stringify(model)}}`;
  return `{"provider":"copilot","requested_model":${JSON.stringify(model)},"asset":${JSON.stringify(skillTarget(skill).asset)},"scenario":${JSON.stringify(scenario)},"grading":{"method":"separate-provider-v1","subject":${stage},"grader":${stage}},"scores":{${scores}}}\n`;
}

/**
 * Writes a stored baseline under the absolute directory `dir`: one verdict
 * file per chain skill whose only lane line is `copilot/<model>: passing`,
 * and the 16 copilot cards. Every score is 5 except `chainCriterion` on
 * `intent/happy`, which is the text `4.0`.
 */
export function writeStoredBaseline(
  dir: string,
  options: { model: string },
): void {
  for (const skill of chainSkills) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `${skill}.verdict.txt`),
      `bank: ${skill} structurally valid\ncards: 4/4 present\ncopilot/${options.model}: passing\nclassification: passing\nretest: not-needed\n`,
    );
    for (const scenario of defaultScenarios) {
      const cardDir = join(dir, skill, scenario);
      mkdirSync(cardDir, { recursive: true });
      writeFileSync(
        join(cardDir, "copilot.scorecard.json"),
        storedCard(skill, scenario, options.model),
      );
    }
  }
}
