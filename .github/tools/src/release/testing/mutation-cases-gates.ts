import {
  contractCase,
  editDecisionStep,
  replaceIn,
  type MutationCase,
} from "./mutation-support.ts";
import { replaceFirst } from "./workflow.ts";

// Where the App token reaches, the job gates and conditions, secrets,
// environments, and the main-only and major-only guards.
export const gateCases: readonly MutationCase[] = [
  contractCase(
    "moving the install after the token mint lets npm code see the token",
    (s) => {
      const install =
        "            - name: Install release tooling\n" +
        "              if: env.MODE == 'analyze'\n" +
        "              run: npm ci --ignore-scripts\n";
      const anchor = "            - name: Upload the baseline notes\n";
      return replaceIn(
        "release",
        "prepare",
        anchor,
        install + anchor,
      )(replaceIn("release", "prepare", install, "")(s));
    },
    "release must install npm packages before it mints the App token",
  ),
  contractCase(
    "handing the App token to the install step lets npm code see it",
    replaceIn(
      "release",
      "prepare",
      "              if: env.MODE == 'analyze'\n              run: npm ci --ignore-scripts\n",
      "              if: env.MODE == 'analyze'\n              run: npm ci --ignore-scripts\n              env:\n                  GITHUB_TOKEN: ${{ steps.app-token.outputs.token }}\n",
    ),
    "the App token may reach only the semantic-release step and the result step",
  ),
  contractCase(
    "moving the App token from the result step to the identity step widens its reach",
    (s) => {
      s = replaceIn(
        "release",
        "prepare",
        "                  GITHUB_TOKEN: ${{ steps.app-token.outputs.token }}\n                  PLAN:",
        "                  PLAN:",
      )(s);
      return replaceIn(
        "release",
        "prepare",
        "                  APP_SLUG:",
        "                  GITHUB_TOKEN: ${{ steps.app-token.outputs.token }}\n                  APP_SLUG:",
      )(s);
    },
    "the result step must receive the App token",
  ),
  contractCase(
    "moving the App token from the semantic-release step to the identity step widens its reach",
    (s) => {
      s = replaceIn(
        "release",
        "prepare",
        "                  GITHUB_TOKEN: ${{ steps.app-token.outputs.token }}\n                  GIT_AUTHOR_NAME:",
        "                  GIT_AUTHOR_NAME:",
      )(s);
      return replaceIn(
        "release",
        "prepare",
        "                  APP_SLUG:",
        "                  GITHUB_TOKEN: ${{ steps.app-token.outputs.token }}\n                  APP_SLUG:",
      )(s);
    },
    "the semantic-release step must receive the App token",
  ),
  contractCase(
    "a job token on the level install step reaches npm code",
    replaceIn(
      "level",
      "release",
      "              if: steps.decision.outputs.mode == 'analyze'\n              run: npm ci --ignore-scripts\n",
      "              if: steps.decision.outputs.mode == 'analyze'\n              run: npm ci --ignore-scripts\n              env:\n                  GH_TOKEN: ${{ github.token }}\n",
    ),
    "level: the npm install step must exist and run with no token in its environment",
  ),
  contractCase(
    "a job token on the release install step reaches npm code",
    replaceIn(
      "release",
      "prepare",
      "              if: env.MODE == 'analyze'\n              run: npm ci --ignore-scripts\n",
      "              if: env.MODE == 'analyze'\n              run: npm ci --ignore-scripts\n              env:\n                  GH_TOKEN: ${{ github.token }}\n",
    ),
    "release: the npm install step must exist and run with no token in its environment",
  ),
  ...(
    [
      ["level", "release", "resume"],
      ["release", "prepare", "confirm"],
    ] as const
  ).flatMap(([job, next, id]) => [
    contractCase(
      job + " needs read access to failure artifacts",
      replaceIn(job, next, "            actions: read\n", ""),
      job + " requires only contents: read and actions: read",
    ),
    ...(
      [
        [
          "Discover failed release evidence",
          "GH_TOKEN: ${{ github.token }}",
          "GH_TOKEN: ''",
        ],
        [
          "Verify failed release evidence",
          "GH_TOKEN: ${{ github.token }}",
          "GH_TOKEN: ''",
        ],
        [
          "Download failed release evidence",
          "github-token: ${{ github.token }}",
          "github-token: ''",
        ],
        [
          "Download failed release evidence",
          "artifact-ids: ${{ steps.discovery.outputs.artifactId }}",
          "artifact-ids: 123",
        ],
        [
          "Download failed release evidence",
          "run-id: ${{ steps.discovery.outputs.runId }}",
          "run-id: 123",
        ],
        [
          "Download failed release evidence",
          "digest-mismatch: error",
          "digest-mismatch: warn",
        ],
        [
          "Verify failed release evidence",
          "DOWNLOAD_OUTCOME: ${{ steps.download.outcome }}",
          "DOWNLOAD_OUTCOME: success",
        ],
        [
          "Bind the release decision",
          "ATTEMPT: ${{ steps.verified.outputs.attempt }}",
          "ATTEMPT: '1'",
        ],
      ] as const
    ).map(([name, old, replacement]) =>
      contractCase(
        job + " rejects " + name + " with " + replacement,
        editDecisionStep(job, name, old, replacement),
        job + " must bind the canonical failed attempt before analysis",
      ),
    ),
    contractCase(
      job + " cannot expose the lookup token during analysis",
      editDecisionStep(
        job,
        job === "level" ? "Compute the level" : "Run semantic-release",
        "              env:\n",
        "              env:\n                  LOOKUP: ${{ github.token }}\n",
      ),
      job + " leaks lookup credentials",
    ),
    ...["gh release list --exclude-drafts --limit 1000", "gh release list"].map(
      (command) =>
        contractCase(
          `${job} rejects ${command.includes("--limit") ? "truncated" : "draft-inclusive"} publication evidence`,
          replaceIn(
            job,
            next,
            "node .github/tools/src/release/github.ts",
            command,
          ),
          `${job} must supply complete authenticated pagination to ${id}`,
        ),
    ),
    contractCase(
      `${job} cannot list releases without the read token`,
      replaceIn(job, next, "GH_TOKEN: ${{ github.token }}", "GH_TOKEN: ''"),
      `${job} must supply complete authenticated pagination to ${id}`,
    ),
    ...[
      "mode",
      "evidence",
      "resume_tag",
      "resume_sha",
      "resume_parent",
    ].flatMap((key, index, keys) =>
      ["", keys[(index + 1) % keys.length]!].map((other) =>
        contractCase(
          `${job} rejects ${other ? "swapped" : "missing"} ${id} output ${key}`,
          editDecisionStep(
            job,
            job === "level"
              ? "Show the level"
              : "Require the approved release decision",
            "${{ steps." +
              (key === "mode" || key === "evidence" ? "decision" : id) +
              ".outputs." +
              key +
              " }}",
            other ? "${{ steps." + id + ".outputs." + other + " }}" : "''",
          ),
          job === "level"
            ? `level must present and pass ${key} for approval`
            : `release must compare confirmed ${key} before minting the token`,
        ),
      ),
    ),
  ]),
  contractCase(
    "contents: write on the release job lets the job token push",
    replaceIn(
      "release",
      "prepare",
      "            contents: read\n",
      "            contents: write\n",
    ),
    "release must not hold contents: write",
  ),
  contractCase(
    "prepare without !cancelled() skips after a skipped ancestor",
    replaceIn("prepare", "stage", "if: ${{ !cancelled() && ", "if: ${{ "),
    "prepare must test its direct upstream",
  ),
  contractCase(
    "stage without !cancelled() skips after a skipped ancestor",
    replaceIn("stage", "agent", "if: ${{ !cancelled() && ", "if: ${{ "),
    "stage must test its direct upstream",
  ),
  contractCase(
    "agent without !cancelled() skips after a skipped ancestor",
    replaceIn("agent", "", "if: ${{ !cancelled() && ", "if: ${{ "),
    "agent must test its direct upstream",
  ),
  ...["AGX_APPROVED_LEVEL", "AGX_SUPERSEDED_TAG"].map((key) =>
    contractCase(
      "release must not drop " + key,
      editDecisionStep("release", "Run semantic-release", key, "UNBOUND"),
      "release must guard the computed level and superseded tag before push",
    ),
  ),
  ...[
    "Install npm 12",
    "Install release tooling",
    "Put the head on a local main branch",
  ].map((step) =>
    contractCase(
      `level setup step ${step} cannot guard on raw resume mode`,
      editDecisionStep(
        "level",
        step,
        "if: steps.decision.outputs.mode == 'analyze'",
        "if: steps.resume.outputs.mode == 'analyze'",
      ),
      `level setup step ${JSON.stringify(step)} must guard on steps.decision.outputs.mode == 'analyze'`,
    ),
  ),
  contractCase(
    "an unconditional major approval releases a major the approver was not shown",
    replaceIn(
      "release",
      "prepare",
      "AGX_MAJOR_APPROVED: ${{ needs.level.outputs.level == 'major' }}",
      "AGX_MAJOR_APPROVED: 'true'",
    ),
    "release must derive AGX_MAJOR_APPROVED from the level the approver saw",
  ),
  contractCase(
    "a fixed release job name hides the level from the approver",
    replaceIn(
      "release",
      "prepare",
      "name: release (${{ needs.level.outputs.level || needs.level.outputs.mode }}${{ needs.level.outputs.evidence && format(' superseding {0}', needs.level.outputs.tag) || '' }})",
      "name: release",
    ),
    "release missing \"name: release (${{ needs.level.outputs.level || needs.level.outputs.mode }}${{ needs.level.outputs.evidence && format(' superseding {0}', needs.level.outputs.tag) || '' }})\"",
  ),
  contractCase(
    "no run summary leaves the level unstated before approval",
    replaceIn("level", "release", ' >> "$GITHUB_STEP_SUMMARY"', ""),
    'level missing ">> \\"$GITHUB_STEP_SUMMARY\\""',
  ),
  contractCase(
    "dropping the level result clause lets release run after a failed level job",
    replaceIn("release", "prepare", "needs.level.result == 'success' && ", ""),
    "release must run only after level succeeded",
  ),
  contractCase(
    "a secret in the level job reaches an unprivileged job",
    replaceIn(
      "level",
      "release",
      "                  command: resume-check\n",
      "                  command: resume-check\n                  token: ${{ secrets.AGX_RELEASE_PRIVATE_KEY }}\n",
    ),
    "secrets reach only the release job",
  ),
  contractCase(
    "an environment on the prepare job would pause every release",
    (s) =>
      replaceFirst(
        s,
        "    prepare:\n",
        "    prepare:\n        environment: release-commit\n",
      ),
    "only the release job may name an environment",
  ),
  contractCase(
    "dropping the release job's environment leaves the App secrets ungated",
    replaceIn(
      "release",
      "prepare",
      "        environment: release-commit\n",
      "",
    ),
    "exactly the release job may name an environment",
  ),
  contractCase(
    "running the release job off main lets a branch dispatch commit a release",
    replaceIn("release", "prepare", "github.ref == 'refs/heads/main' && ", ""),
    `release missing "github.ref == 'refs/heads/main'"`,
  ),
];
