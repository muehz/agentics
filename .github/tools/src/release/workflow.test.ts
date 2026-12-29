import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { fixtureGitEnv } from "../conformance/testing/git-checkout.ts";
import { loadReleaseAction } from "./testing/action.ts";
import { installReleaseRun } from "./testing/action-run.ts";
import {
  checksumAssetNames,
  expectedAssetNames,
  fileDigest,
  pluginTarballName,
  verifyChecksums,
} from "./assets.ts";
import {
  commitFiles,
  initRepo,
  manifestFiles,
  readOutputs,
  runtimeSums,
  posix,
  scratchDir,
  sh,
} from "./testing/support.ts";
import { STAGE_TAG, writeSyntheticBundle } from "./testing/release-fake.ts";
import { describe, test } from "node:test";
import { readRepoText, repoRoot } from "./testing/repo.ts";
import {
  compiledReleaseLockViolations,
  detectionBootstrapViolations,
  jobKeySection,
  lockSection,
  lockTriggerViolations,
  orgBillingViolations,
  releaseWorkflowContractViolations,
  replaceFirst,
  replaceOnce,
  stageDerivationViolations,
  stageIdentityViolations,
  withoutYAMLComments,
  workflowJobSection,
  workflowStepBody,
} from "./testing/workflow.ts";

const md = readRepoText(".github/workflows/release.md");
const lock = readRepoText(".github/workflows/release.lock.yml");

test("the compiled conclusion reports a writer failure after successful handoff", () => {
  const conclusion = jobKeySection(lock, "conclusion");
  const line = conclusion.match(/^      GH_AW_JOB_RESULTS: (.+)$/m);
  assert.ok(line);
  const template: string = JSON.parse(line[1]!);
  const results = JSON.parse(
    template.replace(/\$\{\{ needs\.([\w-]+)\.result \}\}/g, (_expr, job) =>
      job === "write-notes" ? "failure" : "success",
    ),
  );
  assert.deepEqual(results.update_release_notes, { result: "success" });
  assert.deepEqual(results["write-notes"], { result: "failure" });
  assert.match(conclusion, /- write-notes\n/);
});

for (const [file, prepare, stage] of [
  [
    "release.md",
    workflowJobSection(md, "prepare", "stage"),
    workflowJobSection(md, "stage", "agent"),
  ],
  [
    "release.lock.yml",
    jobKeySection(lock, "prepare"),
    jobKeySection(lock, "stage"),
  ],
] as const) {
  test(`${file} requires target-bound re-derivation and verification before attestation`, () => {
    assert.deepEqual(stageDerivationViolations(stage), []);
    for (const [old, replacement, want] of [
      [
        "TAG: ${{ needs.prepare.outputs.tag }}",
        "TAG: ${{ inputs.tag }}",
        /prepared target/,
      ],
      [
        "ref: ${{ needs.prepare.outputs.target_sha }}",
        "ref: ${{ github.sha }}",
        /prepared target/,
      ],
      ["node-version: 26.13.1", "node-version: latest", /pin maintainer Node/],
      ["command: verify", "command: context", /bundle verification/],
      ["assets: release-assets", "assets: rebuilt", /bundle verification/],
    ] as const) {
      assert.match(
        stageDerivationViolations(replaceFirst(stage, old, replacement)).join(
          "\n",
        ),
        want,
      );
    }
  });
  test(`${file} binds stage outputs to the verified target and uploaded identity`, () => {
    assert.deepEqual(stageIdentityViolations(prepare, stage), []);
  });
  test(`${file} rejects substituted identity producers and bytes`, () => {
    const out = (expr: string): string =>
      file.endsWith(".lock.yml") ? `"${expr}"` : expr;
    for (const [old, replacement, want] of [
      [
        `target_sha: ${out("${{ needs.prepare.outputs.target_sha }}")}`,
        `target_sha: ${out("${{ inputs.target_sha }}")}`,
        "stage output target_sha must come from needs.prepare.outputs.target_sha",
      ],
      [
        `state_artifact_id: ${out("${{ steps.upload_state.outputs.artifact-id }}")}`,
        `state_artifact_id: ${out("${{ needs.agent.outputs.id }}")}`,
        "stage output state_artifact_id must come from steps.upload_state.outputs.artifact-id",
      ],
      [
        `state_sha256: ${out("${{ steps.record_state.outputs.sha256 }}")}`,
        `state_sha256: ${out("${{ steps.upload_state.outputs.artifact-digest }}")}`,
        "stage output state_sha256 must come from steps.record_state.outputs.sha256",
      ],
      [
        "sha256sum < release-state/state.json",
        "sha256sum < release-context/baseline-notes.md",
        "stage must hash the identity file written after publication",
      ],
      [
        '--arg sha "$TARGET_SHA"',
        '--arg sha "$AGENT_SHA"',
        "stage must hash the identity file written after publication",
      ],
      [
        "path: release-state/state.json",
        "path: release-state/other.json",
        "stage must upload the hashed identity file and fail on upload errors",
      ],
      [
        'test -n "$ARTIFACT_ID"',
        "true",
        "stage must require the identity upload's artifact ID",
      ],
    ] as const) {
      assert.deepEqual(
        stageIdentityViolations(prepare, replaceOnce(stage, old, replacement)),
        [want],
      );
    }
    const upload = stage.slice(stage.indexOf("id: upload_state"));
    assert.deepEqual(
      stageIdentityViolations(
        prepare,
        replaceOnce(
          stage,
          upload,
          replaceOnce(
            upload,
            "if-no-files-found: error",
            "if-no-files-found: warn",
          ),
        ),
      ),
      ["stage must upload the hashed identity file and fail on upload errors"],
    );
    assert.deepEqual(
      stageIdentityViolations(
        replaceOnce(
          prepare,
          `target_sha: ${out("${{ steps.target.outputs.sha }}")}`,
          `target_sha: ${out("${{ steps.shape.outputs.sha }}")}`,
        ),
        stage,
      ),
      ["the recorded SHA must come from the verified prepare target"],
    );
  });
}

describe("only agent and detection bill inference to the organization", () => {
  for (const name of ["release", "backlog-grooming"]) {
    test(name, () => {
      const compiled = readRepoText(`.github/workflows/${name}.lock.yml`);
      assert.deepEqual(orgBillingViolations(compiled), []);
    });
  }
});

// Each mutation breaks one clause of the billing rule and must be named by exactly that clause.
test("a billing change that breaks the organization rule is reported", () => {
  const compiled = readRepoText(".github/workflows/release.lock.yml");
  const agentPermission = "      copilot-requests: write\n";
  const cases: [string, string, string[]][] = [
    [
      "a third job receives the permission",
      replaceOnce(
        compiled,
        "\n  prepare:\n",
        "\n  prepare:\n    permissions:\n" + agentPermission,
      ),
      [
        "only agent and detection must receive organization inference permission",
      ],
    ],
    [
      "the PAT secret returns",
      replaceFirst(
        compiled,
        "          COPILOT_GITHUB_TOKEN: ${{ github.token }}\n",
        "          COPILOT_GITHUB_TOKEN: ${{ secrets.COPILOT_GITHUB_TOKEN }}\n",
      ),
      [
        "workflow still depends on the inference PAT secret",
        "agent does not authenticate inference with the Actions token",
      ],
    ],
  ];
  for (const [label, mutated, want] of cases) {
    assert.notEqual(mutated, compiled, `${label}: the mutation had no effect`);
    assert.deepEqual(orgBillingViolations(mutated), want, label);
  }
  const detection = lockSection(compiled, "\n  detection:\n", "\n  level:\n");
  const withoutPermission = detection.replace(
    /^ {6}copilot-requests: write(?: #.*)?\r?\n/m,
    "",
  );
  assert.notEqual(withoutPermission, detection);
  assert.deepEqual(
    orgBillingViolations(replaceFirst(compiled, detection, withoutPermission)),
    [
      "only agent and detection must receive organization inference permission",
      "detection lacks organization inference permission",
    ],
  );
});

describe("the release workflow contract", () => {
  test("release.md holds its contract", () => {
    assert.deepEqual(releaseWorkflowContractViolations(md), []);
  });

  test("release.lock.yml holds the compiled contract", () => {
    assert.deepEqual(compiledReleaseLockViolations(lock), []);
  });
});

// The prepare job checks the commit again, but that cannot undo a tag push.
// Mutate only the earlier verifier in the release job of each representation.
for (const [file, source, check, indent] of [
  ["release.md", md, releaseWorkflowContractViolations, "            "],
  ["release.lock.yml", lock, compiledReleaseLockViolations, "      "],
] as const) {
  describe(`${file} pre-tag verification`, () => {
    const marker = (name: string) => indent + "- name: " + name + "\n";
    const step = (name: string) => {
      const start = source.indexOf(marker(name));
      const end = source.indexOf(
        indent + "- name: ",
        start + marker(name).length,
      );
      assert.ok(start >= 0 && end > start, name);
      return source.slice(start, end);
    };
    const verifier = step("Verify the interrupted release before tagging");
    const selection = step("Select the reviewed resume verifier");
    const move = (block: string, before: string) =>
      replaceOnce(
        replaceOnce(source, block, ""),
        marker(before),
        block + marker(before),
      );
    const edit = (from: string, to: string) =>
      replaceOnce(source, verifier, replaceOnce(verifier, from, to));
    const condition = "if: env.MODE == 'resume'";
    const inputIndent = verifier.match(/^ +(?=command: check-commit)/m)![0];
    const order =
      "release must check the commit after parent selection and App identity and before the result";
    const cases = [
      [
        "duplicated check",
        replaceOnce(source, verifier, verifier + verifier),
        "release must run exactly one check-commit",
      ],
      [
        "missing check",
        replaceOnce(source, verifier, ""),
        "release must run exactly one check-commit",
      ],
      [
        "wrong command",
        edit("command: check-commit", "command: version"),
        "release must run exactly one check-commit",
      ],
      [
        "wrong action",
        edit(
          "uses: ./.github/actions/release",
          "uses: ./.github/actions/conformance",
        ),
        "pre-tag check must use the reviewed release action",
      ],
      [
        "overridden checkout",
        edit("with:", "with:\n" + inputIndent + "checkout: release-target"),
        "pre-tag check must use the reviewed release action",
      ],
      [
        "skipped parent selection",
        replaceOnce(
          source,
          selection,
          replaceOnce(selection, condition, "if: false"),
        ),
        order,
      ],
      [
        "skipped check",
        edit(condition, "if: false"),
        "pre-tag check must run exactly on resume",
      ],
      [
        "unconditional check",
        edit(condition, ""),
        "pre-tag check must run exactly on resume",
      ],
      [
        "nonfatal failure",
        edit(
          condition,
          condition + "\n" + indent + "  continue-on-error: true",
        ),
        "pre-tag check failure must be fatal",
      ],
      [
        "omitted parent",
        edit("parent: ${{ steps.confirm.outputs.resume_parent }}", ""),
        "pre-tag check must bind parent",
      ],
      [
        "substituted SHA",
        edit("steps.confirm.outputs.resume_sha", "github.sha"),
        "pre-tag check must bind sha",
      ],
      [
        "substituted parent",
        edit(
          "steps.confirm.outputs.resume_parent",
          "steps.confirm.outputs.resume_sha",
        ),
        "pre-tag check must bind parent",
      ],
      [
        "substituted tag",
        edit("steps.confirm.outputs.resume_tag", "needs.level.outputs.tag"),
        "pre-tag check must bind tag",
      ],
      [
        "substituted author",
        edit("steps.identity.outputs.name", "github.actor"),
        "pre-tag check must bind author",
      ],
      [
        "check before parent selection",
        move(selection, "Run semantic-release"),
        order,
      ],
      [
        "check before identity",
        move(verifier, "Resolve the App identity"),
        order,
      ],
      [
        "check after result",
        move(verifier, "Upload the baseline notes"),
        order,
      ],
    ] as const;
    for (const [name, mutated, want] of cases) {
      test(name, () => {
        assert.ok(
          !check(source).includes(want),
          "baseline already fails " + want,
        );
        const violations = check(mutated);
        assert.ok(
          violations.includes(want),
          `expected ${want}, got ${JSON.stringify(violations)}`,
        );
      });
    }
  });
}

// Each case pins one compiled check: removing the check lets its mutation through and fails the case.
test("a compiled lock change that breaks the contract is reported", () => {
  const updateAt = lock.indexOf("\n  update_release_notes:\n");
  const inUpdate = (old: string, replacement: string): string =>
    lock.slice(0, updateAt) +
    replaceFirst(lock.slice(updateAt), old, replacement);
  const cases: [string, string, string][] = [
    [
      "a shorter retention",
      replaceOnce(
        lock,
        "          retention-days: ${{ vars.GH_AW_DEFAULT_ARTIFACT_RETENTION_DAYS || '30' }}\n\n  release:\n",
        "          retention-days: 1\n\n  release:\n",
      ),
      "compiled release-candidate upload must retain the candidate for 30 days",
    ],
    [
      "an optional candidate download",
      replaceOnce(
        lock,
        "      - name: Download release candidate\n",
        "      - name: Download release candidate\n        if: false\n",
      ),
      "compiled release-candidate download must be unconditional",
    ],
    [
      "a candidate download that may fail",
      replaceOnce(
        lock,
        "      - name: Download release candidate\n",
        "      - name: Download release candidate\n        continue-on-error: true\n",
      ),
      "compiled release-candidate download failure must be fatal",
    ],
    [
      "a nested expression marker in the safe-output condition",
      inUpdate("      (!cancelled()) &&", "      (${{ !cancelled() }}) &&"),
      "compiled safe-output condition contains nested expression markers",
    ],
    [
      "no successful detection output required for the handoff",
      inUpdate(
        "needs.detection.outputs.detection_success == 'true'",
        "needs.detection.outputs.detection_success != 'false'",
      ),
      "compiled notes handoff lacks detection gate or safe-output transport",
    ],
    [
      "no safe-output transport",
      lock.slice(0, updateAt) +
        lock
          .slice(updateAt)
          .split("GH_AW_AGENT_OUTPUT:")
          .join("GH_AW_AGENT_OUT:"),
      "compiled notes handoff lacks detection gate or safe-output transport",
    ],
    [
      "a write permission on the agent",
      replaceFirst(
        lock,
        "\n  agent:\n",
        "\n  agent:\n    permissions:\n      contents: write\n",
      ),
      "compiled agent has write permission",
    ],
    [
      "a lost environment",
      replaceOnce(lock, "    environment: release-commit\n", ""),
      "compiled workflow lost an environment",
    ],
  ];
  for (const [label, mutated, want] of cases) {
    assert.notEqual(mutated, lock, `${label}: the mutation had no effect`);
    assert.deepEqual(compiledReleaseLockViolations(mutated), [want], label);
  }
});

test("the compiled lock runs only on workflow_dispatch with the prerelease input", () => {
  assert.deepEqual(lockTriggerViolations(lock), []);
});

test("a compiled trigger change that breaks the dispatch contract is reported", () => {
  const cases: [string, string, RegExp][] = [
    [
      "a push trigger",
      replaceOnce(
        lock,
        "\non:\n  workflow_dispatch:\n",
        "\non:\n  push:\n    branches: [main]\n  workflow_dispatch:\n",
      ),
      /must run only on workflow_dispatch, got 2 triggers/,
    ],
    [
      "a third input",
      replaceOnce(
        lock,
        "    inputs:\n      aw_context:\n",
        "    inputs:\n      target_sha:\n        type: string\n      aw_context:\n",
      ),
      /compiled dispatch inputs = \[aw_context prerelease target_sha\]/,
    ],
    [
      "a string input",
      replaceOnce(lock, "        type: boolean\n", "        type: string\n"),
      /compiled prerelease input is type "string"/,
    ],
    [
      "a true default",
      replaceOnce(lock, "        default: false\n", "        default: true\n"),
      /want a boolean that defaults to false/,
    ],
  ];
  for (const [label, mutated, want] of cases) {
    assert.notEqual(mutated, lock, `${label}: the mutation had no effect`);
    const got = lockTriggerViolations(mutated);
    assert.equal(got.length, 1, label);
    assert.match(got[0] ?? "", want, label);
  }
});

test("the compiled detection job concludes safely on every path", () => {
  assert.deepEqual(detectionBootstrapViolations(lock), []);
});

// The mode check must accept either input order.
describe("the stage mode check accepts either input order", () => {
  const stage = workflowJobSection(md, "stage", "agent");
  const token = "                  token: ${{ github.token }}\n";
  const mode = "                  prerelease: ${{ inputs.prerelease }}\n";
  const cases: { name: string; fields: string; want: string[] }[] = [
    { name: "mode last", fields: token + mode, want: [] },
    { name: "mode before token", fields: mode + token, want: [] },
    {
      name: "mode removed",
      fields: token,
      want: ["the stage step must pass the dispatch input prerelease"],
    },
  ];
  for (const { name, fields, want } of cases) {
    test(name, () => {
      const modifiedStage = replaceOnce(stage, token + mode, fields);
      const modified = replaceOnce(md, stage, modifiedStage);
      assert.deepEqual(releaseWorkflowContractViolations(modified), want);
    });
  }
});

// A comment between steps falls inside the previous step's
// text, so the no-token check on the install steps must read the keys and not the comment.
test("a comment between steps does not trip the install-step token check", () => {
  let source = md;
  const comment =
    "            # The token and secrets. arrive in a later step, never here.\n";
  const edits = [
    {
      job: "level",
      nextJob: "release",
      nextStep: "            - name: Put the head on a local main branch\n",
    },
    {
      job: "release",
      nextJob: "prepare",
      nextStep: "            - name: Mint the release App token\n",
    },
  ];
  for (const edit of edits) {
    const section = workflowJobSection(source, edit.job, edit.nextJob);
    assert.ok(
      section.includes(edit.nextStep),
      `${edit.job} has no step ${JSON.stringify(edit.nextStep)} after its install step; the fixture has drifted`,
    );
    source = replaceFirst(
      source,
      section,
      replaceFirst(section, edit.nextStep, comment + edit.nextStep),
    );
  }
  for (const edit of edits) {
    const step = workflowStepBody(
      workflowJobSection(source, edit.job, edit.nextJob),
      "Install release tooling",
    );
    assert.ok(
      step.includes(comment.trimEnd()),
      `${edit.job} install step does not carry the inserted comment; the check would pass vacuously`,
    );
  }
  assert.deepEqual(releaseWorkflowContractViolations(source), []);
});

// Pins the check itself: the same insertion with a real token key in the install step must still be reported, so the
// comment-stripping did not turn the no-token check into a no-op.
test("a token key in the install step is still reported next to the inserted comment", () => {
  const section = workflowJobSection(md, "release", "prepare");
  const mutated = replaceFirst(
    md,
    section,
    replaceFirst(
      section,
      "              if: env.MODE == 'analyze'\n              run: npm ci --ignore-scripts\n",
      "              if: env.MODE == 'analyze'\n              run: npm ci --ignore-scripts\n              env:\n                  GH_TOKEN: ${{ github.token }}\n",
    ),
  );
  assert.notEqual(mutated, md);
  assert.ok(
    releaseWorkflowContractViolations(mutated).includes(
      "release: the npm install step must exist and run with no token in its environment",
    ),
  );
});

// The job sections each Go setup check reads, in release.md (bounded by the next job) and in the compiled lock.
const GO_JOBS = {
  level: "release",
  release: "prepare",
  prepare: "stage",
  stage: "agent",
} as const;

// Only prepare and stage build Go, so only they set Go up, pinned from hooks/go/go.mod. level and release run the
// TypeScript command on Node alone.
function goSetupViolations(source: string, compiled: string): string[] {
  const violations: string[] = [];
  const md = withoutYAMLComments(source);
  const lockText = withoutYAMLComments(compiled);
  const views = [
    {
      label: "release.md",
      job: (name: keyof typeof GO_JOBS) =>
        workflowJobSection(md, name, GO_JOBS[name]),
    },
    {
      label: "release.lock.yml",
      job: (name: keyof typeof GO_JOBS) => jobKeySection(lockText, name),
    },
  ];
  for (const { label, job } of views) {
    for (const name of ["level", "release"] as const) {
      if (/setup-go@|name: Set up Go/.test(job(name))) {
        violations.push(`${label}: the ${name} job sets up Go`);
      }
    }
    for (const name of ["prepare", "stage"] as const) {
      const body = job(name);
      if (
        !body.includes("uses: ./.github/actions/release") ||
        !body.includes("command: bundle")
      ) {
        violations.push(
          `${label}: the ${name} job must invoke the release bundle action`,
        );
      }
    }
  }
  return violations;
}

test("only prepare and stage build with the release action", () => {
  assert.deepEqual(goSetupViolations(md, lock), []);
});

test("a Go setup change in the release jobs is reported", () => {
  const goStepMd = [
    "            - name: Set up Go",
    "              uses: actions/setup-go@b7ad1dad31e06c5925ef5d2fc7ad053ef454303e # v7.0.0",
    "              with:",
    "                  go-version-file: hooks/go/go.mod",
    "                  cache: false",
    "",
  ].join("\n");
  const goStepLock = [
    "      - name: Set up Go",
    "        uses: actions/setup-go@b7ad1dad31e06c5925ef5d2fc7ad053ef454303e # v7.0.0",
    "        with:",
    "          cache: false",
    "          go-version-file: hooks/go/go.mod",
    "",
  ].join("\n");
  const inJob = (
    text: string,
    section: string,
    from: string,
    to: string,
  ): string => replaceOnce(text, section, replaceOnce(section, from, to));
  const cases: [string, "md" | "lock", string, RegExp][] = [
    [
      "release.md level sets up Go",
      "md",
      replaceOnce(
        md,
        "            - name: Decide resume or analyze\n",
        `${goStepMd}            - name: Decide resume or analyze\n`,
      ),
      /release\.md: the level job sets up Go/,
    ],
    [
      "release.md release sets up Go",
      "md",
      replaceOnce(
        md,
        "            - name: Confirm the mode\n",
        `${goStepMd}            - name: Confirm the mode\n`,
      ),
      /release\.md: the release job sets up Go/,
    ],
    [
      "release.lock.yml level sets up Go",
      "lock",
      replaceOnce(
        lock,
        "      - name: Decide resume or analyze\n",
        `${goStepLock}      - name: Decide resume or analyze\n`,
      ),
      /release\.lock\.yml: the level job sets up Go/,
    ],
    [
      "release.lock.yml release sets up Go",
      "lock",
      replaceOnce(
        lock,
        "      - name: Confirm the mode\n",
        `${goStepLock}      - name: Confirm the mode\n`,
      ),
      /release\.lock\.yml: the release job sets up Go/,
    ],
    [
      "release.md prepare omits the trusted build",
      "md",
      inJob(
        md,
        workflowJobSection(md, "prepare", "stage"),
        "command: bundle",
        "command: verify",
      ),
      /release\.md: the prepare job must invoke the release bundle action/,
    ],
    [
      "release.lock.yml stage omits the trusted build",
      "lock",
      inJob(
        lock,
        jobKeySection(lock, "stage"),
        "command: bundle",
        "command: verify",
      ),
      /release\.lock\.yml: the stage job must invoke the release bundle action/,
    ],
  ];
  for (const [label, which, mutated, expected] of cases) {
    const violations =
      which === "md"
        ? goSetupViolations(mutated, lock)
        : goSetupViolations(md, mutated);
    assert.match(violations.join("\n"), expected, label);
  }
});

// Execute the shell that Actions gets from the compiled workflow. A successful run with
// identical bytes guards against a missing utility or a broken fixture passing a rejection test.
function runReleaseStep(
  job: string,
  name: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
) {
  const section = parse(jobKeySection(lock, job));
  const step = section.steps.find(
    (item: { name: string }) => item.name === name,
  );
  assert.equal(typeof step?.run, "string", name);
  return spawnSync("bash", ["-eo", "pipefail", "-c", step.run], {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
}

test(
  "stage compares every candidate byte with the independent bundle",
  { skip: !posix },
  () => {
    const root = scratchDir("agentics-stage-compare-");
    const rebuilt = join(root, "rebuilt");
    const candidate = join(root, "release-assets");
    writeSyntheticBundle(rebuilt, STAGE_TAG);
    cpSync(rebuilt, candidate, { recursive: true });
    const toolDir = ".github/tools/src/release";
    for (const file of [
      "failure-record.ts",
      "github.ts",
      "assets.ts",
      "files.ts",
    ]) {
      const path = join(toolDir, file);
      cpSync(join(repoRoot, path), join(root, path));
    }
    const raw = join(root, "mismatch.json");
    const compare = () =>
      runReleaseStep(
        "stage",
        "Compare release candidate with the independent bundle",
        root,
        { TAG: STAGE_TAG, MISMATCH_PATH: raw },
      );
    assert.equal(compare().status, 0);
    const archive = pluginTarballName(STAGE_TAG);
    writeFileSync(join(candidate, archive), "substituted package\n");
    const sums = join(candidate, "SHA256SUMS");
    writeFileSync(
      sums,
      checksumAssetNames(STAGE_TAG)
        .map((name) => fileDigest(join(candidate, name)) + "  " + name + "\n")
        .join(""),
    );
    verifyChecksums(candidate, STAGE_TAG);
    const disabled = runReleaseStep(
      "stage",
      "Compare release candidate with the independent bundle",
      root,
      { MISMATCH_PATH: "", TAG: STAGE_TAG },
    );
    assert.equal(disabled.status, 1);
    assert.equal(
      disabled.stderr,
      "",
      "without an evidence path only diff should run",
    );
    assert.equal(compare().status, 1);
    assert.ok(
      existsSync(raw),
      "the first recursive comparison must retain its failure",
    );
    assert.deepEqual(JSON.parse(readFileSync(raw, "utf8")), {
      kind: "bundle-bytes",
      asset: "SHA256SUMS",
      expected: fileDigest(join(rebuilt, "SHA256SUMS")),
      observed: fileDigest(sums),
    });
    rmSync(raw);
    cpSync(rebuilt, candidate, { recursive: true });
    writeFileSync(sums, readFileSync(sums).subarray(0, -1));
    verifyChecksums(candidate, STAGE_TAG);
    assert.equal(compare().status, 1);
    cpSync(rebuilt, candidate, { recursive: true });
    rmSync(join(candidate, archive));
    assert.equal(compare().status, 1);
    cpSync(rebuilt, candidate, { recursive: true });
    writeFileSync(join(candidate, ".extra"), "");
    assert.equal(compare().status, 1);
  },
);

type Fields = Record<string, string>;
interface ReleaseStep {
  id?: string;
  name: string;
  run?: string;
  if?: string | boolean;
  "continue-on-error"?: string | boolean;
  uses?: string;
  with?: Fields;
  env?: Fields;
}

const tag = "v1.3.0";
const bot = "agentics-release[bot]";
const actionRun = loadReleaseAction().action.steps.find(
  (step) => step.id === "run",
)!;
const compiled = (
  job: string,
): { steps: ReleaseStep[]; env: Fields; outputs: Fields } =>
  parse(jobKeySection(lock, job));

// The verifier and release data start in one history. A later feature changes
// the build record, so verifying against the dispatch tree cannot pass by luck.
function history(
  options: {
    author?: string;
    edits?: Fields;
    tip?: boolean;
    existing?: boolean;
  } = {},
) {
  const root = scratchDir("agentics-resume-");
  const repo = join(root, "source");
  const origin = join(root, "origin.git");
  initRepo(repo);
  installReleaseRun(repo);
  const src = ".github/tools/src/";
  for (const path of [
    "plugin-manifests.ts",
    "release/cli.ts",
    "release/io.ts",
    "release/args.ts",
    "release/github.ts",
    "release/assets.ts",
    "release/failure-record.ts",
    "release/files.ts",
    "release/version.ts",
    "release/runtime-record.ts",
    "release/commands/check-commit.ts",
    "release/commands/resume-check.ts",
  ]) {
    cpSync(join(repoRoot, src, path), join(repo, src, path));
  }
  const parent = commitFiles(
    repo,
    {
      ...manifestFiles("1.2.3"),
      "hooks/BUILD-SHA256SUMS": runtimeSums("b"),
      "hooks/SHA256SUMS": runtimeSums("a"),
    },
    "feat: reviewed",
  );
  sh(repo, "git", "tag", "v1.2.3");
  commitFiles(
    repo,
    {
      ...manifestFiles("1.3.0"),
      "hooks/SHA256SUMS": runtimeSums("b"),
      ...options.edits,
    },
    "chore(release): v1.3.0 [skip ci]",
  );
  sh(
    repo,
    "git",
    "-c",
    "author.name=" + (options.author ?? bot),
    "-c",
    "committer.name=" + bot,
    "commit",
    "--amend",
    "--reset-author",
    "--no-edit",
  );
  const target = sh(repo, "git", "rev-parse", "HEAD").trim();
  if (options.existing) sh(repo, "git", "tag", "-a", tag, "-m", tag);
  const later = options.tip
    ? target
    : commitFiles(
        repo,
        {
          "hooks/BUILD-SHA256SUMS": runtimeSums("c"),
          "later.txt": "later feature",
          // A verifier added after the release cannot authorize its tag.
          ".github/tools/src/release/commands/check-commit.ts":
            'throw new Error("used later verifier");\n',
        },
        "feat: wait for next dispatch",
      );
  const dispatch = options.tip ? target : commitFiles(repo, {}, "docs: retry");
  sh(repo, "git", "clone", "--bare", ".", origin);
  sh(repo, "git", "remote", "add", "origin", origin);
  sh(repo, "git", "fetch", "origin");
  const refs = () => sh(origin, "git", "show-ref").trim().split("\n");
  return { root, repo, origin, parent, target, dispatch, later, refs };
}
type History = ReturnType<typeof history>;

// Resolve the actual step inputs and job outputs. Missing Actions outputs
// expand to empty strings, including on the ordinary analysis path.
function replayJob(
  name: string,
  h: History,
  needs: Record<string, Fields> = {},
) {
  const job = compiled(name);
  const { root, repo, dispatch } = h;
  const output = join(root, "output");
  const summary = join(root, "summary");
  const values: Fields = {
    "github.workspace": repo,
    "github.sha": dispatch,
    "runner.temp": root,
    "github.token": "fixture-read",
    "steps.app-token.outputs.token": "fixture-app",
    "steps.identity.outputs.name": bot,
  };
  function provide(prefix: string, fields: Fields) {
    for (const [key, value] of Object.entries(fields))
      values[prefix + "." + key] = value;
  }
  for (const [id, fields] of Object.entries(needs))
    provide("needs." + id + ".outputs", fields);
  function resolve(fields: Fields = {}) {
    return Object.fromEntries(
      Object.entries(fields).map(([k, v]) => [
        k,
        String(v).replace(
          /\${{ ([\w.-]+) }}/g,
          (_, path) => values[path] ?? "",
        ),
      ]),
    );
  }
  const env = resolve(job.env);
  function run(step: ReleaseStep) {
    // The replay runs only fatal steps. An unknown condition must not turn
    // into an unconditional invocation of the verifier.
    assert.equal(
      step["continue-on-error"],
      undefined,
      "nonfatal replay step: " + step.name,
    );
    let condition: string | undefined;
    if (
      name === "release" &&
      (step.with?.command === "check-commit" ||
        step.name === "Select the reviewed resume verifier")
    )
      condition = "env.MODE == 'resume'";
    if (
      name === "prepare" &&
      step.name === "Move the verifier off a resumed release commit"
    )
      condition = "needs.level.outputs.mode != 'analyze'";
    assert.equal(
      step.if,
      condition,
      "unexpected replay condition: " + step.name,
    );
    const action = step.uses === "./.github/actions/release";
    const input = resolve(step.with);
    if (action) {
      assert.ok(["resume-check", "check-commit"].includes(input.command!));
      for (const key of Object.keys(values))
        if (key.startsWith("inputs.")) delete values[key];
      provide("inputs", { checkout: repo, ...input });
    }
    const body = action ? actionRun.run : step.run;
    assert.ok(body, step.name);
    writeFileSync(output, "");
    const result = spawnSync("bash", ["-eo", "pipefail", "-c", body], {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...fixtureGitEnv({ PATH: process.env.PATH }),
        GIT_ALLOW_PROTOCOL: "file",
        GITHUB_SHA: dispatch,
        GITHUB_REPOSITORY: "muehz/agentics",
        GITHUB_WORKFLOW_REF:
          "muehz/agentics/.github/workflows/release.lock.yml@refs/heads/main",
        GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_REF: "refs/heads/main",
        GITHUB_JOB: name,
        GITHUB_RUN_ID: "321",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_WORKSPACE: repo,
        GITHUB_OUTPUT: output,
        GITHUB_ENV: join(root, "env"),
        RUNNER_TEMP: root,
        GITHUB_STEP_SUMMARY: summary,
        ...env,
        ...resolve(action ? actionRun.env : step.env),
      },
    });
    if (result.status !== 0)
      throw new Error(
        step.name + ": " + (result.stderr || result.error?.message || "failed"),
      );
    const fields =
      action || step.id?.startsWith("start_")
        ? readOutputs(output)
        : Object.fromEntries(
            readFileSync(output, "utf8")
              .trim()
              .split("\n")
              .filter(Boolean)
              .map((line) => line.split("=")),
          );
    if (step.id) provide("steps." + step.id + ".outputs", fields);
    return fields;
  }
  function decide(publishedTags: string[]) {
    const decision = job.steps.find((s) => s.with?.command === "resume-check")!;
    const path = resolve(decision.with).published!;
    assert.ok(path.startsWith(root + "/"));
    writeFileSync(path, JSON.stringify({ complete: true, publishedTags }));
    return run(decision);
  }
  return {
    ...job,
    env,
    run,
    decide,
    resolve,
    provide,
    summary,
    result: () => resolve(job.outputs),
  };
}

function approval(h: History, published = ["v1.2.3"]) {
  const level = replayJob("level", h);
  level.decide(published);
  level.run(level.steps.find((step) => step.id === "decision")!);
  level.run(
    level.steps.find((step) => step.run?.includes("GITHUB_STEP_SUMMARY"))!,
  );
  return {
    level: level.result(),
    summary: readFileSync(level.summary, "utf8"),
  };
}

// Simulate only the hosted App lookup and ordinary semantic-release output.
// Run confirmation, pre-tag verification and the remote operations in order.
function record(
  h: History,
  level: Fields,
  published = ["v1.2.3"],
  change: Fields = {},
) {
  const job = replayJob("release", h, { level });
  const decision = job.decide(published);
  job.provide("steps.confirm.outputs", { ...decision, ...change });
  const start = job.steps.findIndex((step) => step.id === "confirm");
  assert.ok(start >= 0, "release must confirm the decision");
  for (const step of job.steps.slice(start + 1)) {
    if (
      step.if === "steps.confirm.outputs.mode == 'repair'" &&
      decision.mode !== "repair"
    )
      continue;
    if (
      step.id === "identity" ||
      step.id === "app-token" ||
      step.uses?.startsWith("actions/setup-node@")
    )
      continue;
    if (
      step.if === "env.MODE == 'analyze'" &&
      /^(npm |node node_modules\/semantic-release\/)/.test(step.run ?? "")
    ) {
      if (
        level.mode === "analyze" &&
        step.run?.includes("semantic-release.js")
      ) {
        const plan = join(h.root, "release-plan");
        mkdirSync(plan);
        writeFileSync(join(plan, "plan.json"), JSON.stringify({ tag }));
        writeFileSync(join(plan, "baseline.md"), "release notes");
        sh(h.repo, "git", "checkout", "--detach", h.target);
      }
      continue;
    }
    if (step.if === "env.MODE == 'resume'" && level.mode !== "resume") continue;
    assert.doesNotMatch(
      step.run ?? "",
      /npm (ci|install)|semantic-release\.js|gh api/,
    );
    job.run(step);
    if (step.id === "result") return job.result();
  }
  assert.fail("release must record a result");
}

function reviewed(h: History) {
  return { mode: "resume", tag, resume_sha: h.target, resume_parent: h.parent };
}
function selected(h: History) {
  return { target_sha: h.target, target_parent: h.parent, author: bot, tag };
}

describe("compiled approval and local tag recovery", { skip: !posix }, () => {
  for (const [name, mutation, reason] of [
    ["unexpected conditions", { if: false }, /unexpected replay condition/],
    ["nonfatal checks", { "continue-on-error": true }, /nonfatal replay step/],
  ] as const) {
    test(`pre-tag replay refuses ${name}`, () => {
      const h = history({ tip: true });
      const job = replayJob("release", h, { level: reviewed(h) });
      const check = job.steps.find(
        (step) => step.with?.command === "check-commit",
      )!;
      job.provide("steps.confirm.outputs", {
        resume_tag: tag,
        resume_sha: h.target,
        resume_parent: h.parent,
      });
      sh(h.repo, "git", "checkout", "--detach", h.parent);
      job.run(check);
      assert.throws(() => job.run({ ...check, ...mutation }), reason);
    });
  }
  test("the approval summary identifies the exact release and reviewed parent", () => {
    const h = history();
    const { level, summary } = approval(h);
    for (const value of [tag, h.target, h.parent])
      assert.ok(summary.includes(value), summary);
    assert.deepEqual(level, { ...reviewed(h), level: "", evidence: "" });
  });
  for (const existing of [false, true]) {
    test(
      existing
        ? "a matching annotated tag stays untouched"
        : "only the absent tag is pushed at the original release, never the later feature",
      () => {
        const h = history({ existing });
        const before = h.refs();
        const { level } = approval(h);
        const result = record(h, level);
        assert.deepEqual(
          h.refs(),
          existing ? before : [...before, h.target + " refs/tags/" + tag],
        );
        assert.deepEqual(result, selected(h));
        const prepared = verifyWorkspace("prepare", h, level, result);
        verifyWorkspace("stage", h, level, prepared);
      },
    );
  }
  test("a newly published version stops confirmation before the missing tag is written", () => {
    const h = history();
    const before = h.refs();
    assert.throws(
      () => record(h, approval(h).level, ["v1.2.3", tag]),
      /mode changed|decision changed/,
    );
    assert.deepEqual(h.refs(), before);
  });
  test("a conflicting remote tag that arrived after checkout cannot be accepted or moved", () => {
    const h = history();
    const { level } = approval(h);
    sh(h.origin, "git", "tag", tag, h.dispatch);
    const before = h.refs();
    assert.throws(
      () => record(h, level),
      /tag .*does not point|tag .*already points|conflicting .*tag|tag .*mismatch/i,
    );
    assert.deepEqual(h.refs(), before);
  });
  test("even matching decisions cannot tag a release outside the dispatch history", () => {
    const h = history({ tip: true });
    h.dispatch = h.parent;
    sh(h.repo, "git", "checkout", "--detach", h.parent);
    const before = h.refs();
    assert.throws(
      () =>
        record(h, reviewed(h), ["v1.2.3"], {
          mode: "resume",
          resume_tag: tag,
          resume_sha: h.target,
          resume_parent: h.parent,
        }),
      /first-parent|not .*ancestor|ancestry/i,
    );
    assert.deepEqual(h.refs(), before);
  });
  for (const side of ["approved", "confirmed"]) {
    for (const key of ["tag", "sha", "parent"]) {
      test(`${side} ${key} substitution cannot redirect the push`, () => {
        const h = history();
        const before = h.refs();
        const value =
          key === "tag" ? "v1.4.0" : key === "sha" ? h.dispatch : h.later;
        const level = reviewed(h);
        const approved =
          side === "approved"
            ? { ...level, [key === "tag" ? key : "resume_" + key]: value }
            : level;
        const confirmed =
          side === "confirmed" ? { ["resume_" + key]: value } : {};
        assert.throws(
          () => record(h, approved, ["v1.2.3"], confirmed),
          /decision changed|identity changed|resume .*changed/i,
        );
        assert.deepEqual(h.refs(), before);
      });
    }
  }
  for (const [problem, options, reason] of [
    [
      "wrong author",
      { author: "Someone else" },
      /release commit author is "Someone else"/,
    ],
    [
      "extra path",
      { edits: { "extra.txt": "invalid" } },
      /release commit adds "extra.txt"/,
    ],
    [
      "tagged extra path",
      { existing: true, edits: { "extra.txt": "invalid" } },
      /release commit adds "extra.txt"/,
    ],
    [
      "non-version manifest edit",
      {
        edits: {
          ".claude-plugin/plugin.json":
            manifestFiles("1.3.0")[".claude-plugin/plugin.json"]! + " ",
        },
      },
      /plugin.json changes more than the version field/,
    ],
    [
      "wrong promotion",
      { edits: { "hooks/SHA256SUMS": runtimeSums("c") } },
      /hooks\/SHA256SUMS.*parent.*hooks\/BUILD-SHA256SUMS/,
    ],
    ["higher tag", {}, /not greater than existing tag v1.9.0/],
  ] as const) {
    test(`recheck ${problem} before accepting or creating a tag`, () => {
      const h = history(options);
      if (problem === "higher tag") {
        sh(h.repo, "git", "tag", "v1.9.0", h.parent);
        sh(h.repo, "git", "push", "origin", "refs/tags/v1.9.0");
      }
      const before = h.refs();
      const { level } = approval(h);
      // Prove that each malformed history trips its own release check from
      // the reviewed checkout, independently of where the workflow stops.
      sh(h.repo, "git", "checkout", "--detach", h.parent);
      const check = compiled("prepare").steps.find(
        (s) => s.with?.command === "check-commit",
      )!;
      const verifier = replayJob("prepare", h, { level, release: selected(h) });
      verifier.provide("steps.target.outputs", {
        sha: h.target,
        parent: h.parent,
      });
      assert.throws(() => verifier.run(check), reason);
      sh(h.repo, "git", "checkout", "main");
      assert.throws(() => record(h, level), reason);
      assert.deepEqual(h.refs(), before);
    });
  }
});

// Reproduce the two separate hosted checkouts. Stop at the build boundary:
// both conformance and bundle must see the selected tree, while their local
// actions and tools must still come from its independently selected parent.
function verifyWorkspace(
  name: "prepare" | "stage",
  h: History,
  level: Fields,
  upstream: Fields,
) {
  const repo = join(h.root, name);
  sh(h.root, "git", "clone", h.origin, repo);
  const job = replayJob(
    name,
    { ...h, repo },
    { level, [name === "prepare" ? "release" : "prepare"]: upstream },
  );
  const target = join(repo, "release-target");
  for (const step of job.steps) {
    if (step.id === "ghes-host-config") continue;
    // This replay reaches each build on success. Failure capture is exercised separately.
    if (typeof step.if === "string" && step.if.startsWith("failure()"))
      continue;
    if (
      step.if === "needs.level.outputs.mode != 'analyze'" &&
      level.mode === "analyze"
    )
      continue;
    const input = job.resolve(step.with);
    if (step.uses?.startsWith("actions/checkout@")) {
      if (!input.path) sh(repo, "git", "checkout", "--detach", input.ref!);
      else {
        assert.equal(input.path, "release-target");
        sh(repo, "git", "worktree", "add", "--detach", target, input.ref!);
      }
    } else if (
      step.uses === "./.github/actions/conformance" ||
      input.command === "bundle"
    ) {
      assert.equal(
        sh(repo, "git", "rev-parse", "HEAD").trim(),
        h.parent,
        name + " verifier",
      );
      assert.equal(input.repo, target);
      assert.ok(
        input["mismatch-path"]?.startsWith(
          join(h.root, "release-failure-" + h.target),
        ),
      );
      assert.equal(
        sh(target, "git", "rev-parse", "HEAD").trim(),
        h.target,
        name + " data",
      );
      assert.equal(
        readFileSync(join(target, "hooks/BUILD-SHA256SUMS"), "utf8"),
        runtimeSums("b"),
      );
      if (input.command === "bundle") {
        assert.equal(input.sha, h.target);
        assert.equal(input.tag, tag);
        return job.result();
      }
    } else if (step.run || input.command === "check-commit") {
      job.run(step);
    }
  }
  assert.fail(name + " did not reach bundle");
}

describe(
  "reviewed verifier and independent target checkouts",
  { skip: !posix },
  () => {
    for (const job of ["prepare", "stage"] as const) {
      for (const tip of [true, false]) {
        test(`${job} verifies the ${tip ? "tip" : "ancestor"} from its own reviewed parent`, () => {
          const h = history({ tip, existing: true });
          const result = verifyWorkspace(job, h, reviewed(h), selected(h));
          if (job === "prepare") {
            assert.equal(result.target_sha, h.target);
            assert.equal(result.target_parent, h.parent);
            assert.equal(result.tag, tag);
          }
        });
      }
      for (const field of ["target_sha", "target_parent"]) {
        test(`${job} rejects a missing ${field} before checkout or build`, () => {
          const h = history({ tip: true, existing: true });
          assert.throws(
            () =>
              verifyWorkspace(job, h, reviewed(h), {
                ...selected(h),
                [field]: "",
              }),
            field === "target_sha"
              ? /target_sha must|invalid .*target|missing .*target/i
              : /target_parent|invalid .*parent|missing .*parent/i,
          );
        });
      }
      test(`${job} rejects a target that is newer than the dispatch even on main`, () => {
        const h = history({ existing: true });
        h.dispatch = h.parent;
        assert.throws(
          () => verifyWorkspace(job, h, reviewed(h), selected(h)),
          /first-parent|not .*ancestor|ancestry/i,
        );
      });
      test(`${job} rejects a release reachable only through the second parent`, () => {
        const h = history({ existing: true });
        h.dispatch = sh(
          h.repo,
          "git",
          "commit-tree",
          h.dispatch + "^{tree}",
          "-p",
          h.parent,
          "-p",
          h.dispatch,
          "-m",
          "merge",
        ).trim();
        sh(h.repo, "git", "push", "origin", h.dispatch + ":refs/heads/main");
        assert.throws(
          () => verifyWorkspace(job, h, reviewed(h), selected(h)),
          /first-parent|not .*ancestor|ancestry/i,
        );
      });
      test(`${job} rejects a substituted dispatch parent`, () => {
        const h = history({ existing: true });
        assert.throws(
          () =>
            verifyWorkspace(job, h, reviewed(h), {
              ...selected(h),
              target_parent: h.later,
            }),
          /parent (?:is|mismatch|changed)|invalid .*parent|identity mismatch/i,
        );
      });
      test(`${job} rejects a later target even when it is on main`, () => {
        const h = history({ existing: true });
        assert.throws(
          () =>
            verifyWorkspace(job, h, reviewed(h), {
              ...selected(h),
              target_sha: h.dispatch,
              target_parent: h.later,
            }),
          /target (?:is|mismatch|changed)|invalid .*target|identity mismatch/i,
        );
      });
    }

    test("an ordinary new version uses the dispatch commit as parent through both jobs", () => {
      const h = history({ tip: true, existing: true });
      h.dispatch = h.parent;
      sh(h.repo, "git", "checkout", "--detach", h.parent);
      const { level } = approval(h);
      assert.equal(level.mode, "analyze");
      const result = record(h, level);
      assert.deepEqual(result, selected(h));
      const prepared = verifyWorkspace("prepare", h, level, result);
      verifyWorkspace("stage", h, level, prepared);
    });
  },
);

test(
  "stage checks the ordinary dispatch parent, main ancestry and single-parent shape",
  { skip: !posix },
  () => {
    const root = scratchDir("agentics-release-parent-");
    initRepo(root);
    const parent = commitFiles(root, {}, "reviewed");
    const release = commitFiles(root, {}, "release");
    const other = commitFiles(root, {}, "other");
    sh(root, "git", "update-ref", "refs/remotes/origin/main", other);
    sh(root, "git", "checkout", "--detach", parent);
    const analyze = (target: string) =>
      runReleaseStep("stage", "Bind stage to the reviewed parent", root, {
        MODE: "analyze",
        GITHUB_SHA: parent,
        TARGET_PARENT: parent,
        TARGET_SHA: target,
      });
    assert.equal(analyze(release).status, 0);
    assert.equal(analyze(other).status, 1);
    sh(root, "git", "update-ref", "refs/remotes/origin/main", parent);
    assert.equal(analyze(release).status, 1);
    const merge = sh(
      root,
      "git",
      "commit-tree",
      sh(root, "git", "rev-parse", "HEAD^{tree}").trim(),
      "-p",
      parent,
      "-p",
      other,
      "-m",
      "merge",
    ).trim();
    sh(root, "git", "update-ref", "refs/remotes/origin/main", merge);
    assert.equal(analyze(merge).status, 1);
  },
);

test(
  "stage reconciles a single complete verified attestation before publishing",
  { skip: !posix },
  async (t) => {
    const root = scratchDir("agentics-stage-provenance-");
    const assets = join(root, "rebuilt");
    writeSyntheticBundle(assets, STAGE_TAG);
    symlinkSync(join(repoRoot, ".github"), join(root, ".github"), "dir");
    mkdirSync(join(root, "bin"));
    writeFileSync(
      join(root, "bin", "gh"),
      [
        "#!/bin/sh",
        'case "$1" in',
        '  api) [ "$2 $3" = "--paginate --slurp" ] && [ "$#" -eq 4 ] || exit 2;',
        '    if [ "$COUNT" = unreadable ]; then exit 1; fi;',
        '    case "$COUNT" in missing|later-404|malformed-404)',
        '      cat "$RUNNER_TEMP/pages.json"; echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;; esac;',
        '    cat "$RUNNER_TEMP/pages.json" ;;',
        '  attestation) [ "$2 $3 $4 $5" = "verify rebuilt/agentics-$TAG.tar.gz --repo $REPOSITORY" ] || exit 2;',
        '    [ "$6 $7" = "--signer-workflow $REPOSITORY/.github/workflows/release.lock.yml" ] || exit 2;',
        "    shift 7",
        '    if [ "$1" = "--source-ref" ]; then [ "$2" = "$SIGNING_REF" ] || exit 1; shift 2; fi;',
        '    [ "$1 $2" = "--limit $COUNT" ] && [ "$3 $4" = "--format json" ] || exit 2;',
        '    cat "$RUNNER_TEMP/verified.json" ;;',
        "  *) exit 2 ;;",
        "esac",
      ].join("\n"),
      { mode: 0o755 },
    );
    const output = join(root, "output");
    const subjects = expectedAssetNames(STAGE_TAG).map((name) => ({
      name,
      digest: { sha256: fileDigest(join(assets, name)) },
    }));
    const record = (subject: unknown) => ({
      verificationResult: { statement: { subject } },
    });
    const old = [
      record(
        subjects.filter((s) => s.name === "agentics-" + STAGE_TAG + ".tar.gz"),
      ),
    ];
    for (const [name, count, records, want, signingRef] of [
      ["absent", "0", [], "false"],
      ["missing", "missing", [], "false"],
      ["a later page returns 404", "later-404", [], null],
      ["malformed error body", "malformed-404", [], null],
      [
        "complete but signed on a feature branch",
        "1",
        [record(subjects)],
        null,
        "refs/heads/feature",
      ],
      ["legacy", "1", old, "false"],
      [
        "separate statements",
        "2",
        [record(subjects.slice(0, 1)), record(subjects.slice(1))],
        "false",
      ],
      [
        "wrong digest",
        "1",
        [
          record(
            subjects.map((s, i) =>
              i === 1 ? { ...s, digest: { sha256: "0".repeat(64) } } : s,
            ),
          ),
        ],
        "false",
      ],
      [
        "complete after legacy",
        "2",
        [...old, record([...subjects].reverse())],
        "true",
      ],
      ["malformed record after match", "2", [record(subjects), {}], null],
      ["missing verification result", "1", [], null],
      ["invalid count", "malformed", [], null],
      ["unreadable", "unreadable", [], null],
    ] as const) {
      await t.test(name, () => {
        let pages: unknown = [
          { attestations: [] },
          {
            attestations: /^\d+$/.test(count)
              ? Array.from({ length: Number(count) }, () => ({
                  bundle_url: "https://example.invalid/fixture",
                }))
              : null,
          },
        ];
        // gh api --paginate --slurp emits the error response as the last array element,
        // including when it has already read a successful page with a rel="next" link.
        if (count === "missing") pages = [{ message: "Not Found" }];
        if (count === "later-404")
          pages = [{ attestations: [] }, { message: "Not Found" }];
        if (count === "malformed-404") pages = [{ attestations: [] }];
        writeFileSync(join(root, "pages.json"), JSON.stringify(pages));
        writeFileSync(join(root, "verified.json"), JSON.stringify(records));
        writeFileSync(output, "");
        const result = runReleaseStep(
          "stage",
          "Reconcile existing attestations",
          root,
          {
            PATH: join(root, "bin") + ":" + process.env.PATH,
            COUNT: count,
            SIGNING_REF: signingRef ?? "refs/heads/main",
            RUNNER_TEMP: root,
            GITHUB_OUTPUT: output,
            TAG: STAGE_TAG,
            REPOSITORY: "fixture/release",
          },
        );
        assert.equal(
          result.status,
          want === null ? 1 : 0,
          name + ": " + result.stderr,
        );
        assert.equal(
          readFileSync(output, "utf8"),
          want === null ? "" : "present=" + want + "\n",
          name,
        );
      });
    }
  },
);

test(
  "compiled approval binds the superseded tag and failed attempt before writing",
  { skip: !posix },
  () => {
    const h = history({ existing: true });
    const original = h.refs();
    function decision(
      job: ReturnType<typeof replayJob>,
      id: string,
      change: Fields = {},
    ) {
      job.provide("steps." + id + ".outputs", {
        mode: "repair",
        resume_tag: tag,
        resume_sha: h.target,
        resume_parent: h.parent,
      });
      job.provide("steps.verified.outputs", {
        tag,
        targetSha: h.target,
        runId: "321",
        attempt: "2",
        ...change,
      });
      job.provide("steps.discovery.outputs", {
        artifactId: change.artifactId ?? "99",
      });
      job.run(job.steps.find((step) => step.id === "decision")!);
    }
    const plan = replayJob("level", h);
    decision(plan, "resume");
    plan.provide("steps.plan.outputs", { level: "patch" });
    plan.run(
      plan.steps.find((step) => step.run?.includes("GITHUB_STEP_SUMMARY"))!,
    );
    const level = plan.result();
    assert.equal(level.mode, "analyze");
    const summary = readFileSync(plan.summary, "utf8");
    assert.match(summary, /Supersede v1\.3\.0/);
    assert.match(summary, /Level: patch/);
    function confirm(change: Fields) {
      const job = replayJob("release", h, { level });
      decision(job, "confirm", change);
      job.run(job.steps.find((step) => step.env?.CONFIRMED)!);
    }
    confirm({});
    const changes: Fields[] = [
      { runId: "333" },
      { attempt: "3" },
      { artifactId: "100" },
      { targetSha: h.parent },
      { tag: "v1.3.1" },
    ];
    for (const change of changes)
      assert.throws(
        () => confirm(change),
        /decision changed|unverified repair/,
      );
    for (const key of ["runId", "attempt", "artifactId"]) {
      assert.throws(() => confirm({ [key]: "" }), /unverified repair/);
    }
    assert.deepEqual(h.refs(), original);
  },
);
