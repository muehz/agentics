/** A complete empty inventory can establish absence only where it was captured. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  CriterionDeclarations,
  CriterionObservation,
} from "../results/criterion-evidence.ts";
import type { WorkspaceEvidence } from "../workspace/types.ts";
import {
  subjectTranscript,
  type CriterionSources,
} from "./criterion-sources.ts";
import { prepareGradingEvidence } from "./grading-evidence.ts";

const frozen = {
  identity: {
    asset: "skills/demo/SKILL.md",
    scenario: "happy",
    configuration: "with_skill",
  },
  bank: Buffer.from("## happy\nAssertions:\n- **route:** no tools used\n"),
  rubric: Buffer.from("Check tool use."),
};

const turns = [
  { message: "Start.", final: Buffer.from("Started.") },
  { message: "Finish.", final: Buffer.from("Finished.") },
];

function check(
  sources: CriterionSources,
  observation: CriterionObservation,
  code?: "observation_source" | "observation_scope",
) {
  const input: CriterionDeclarations = {
    records: {
      routing_accuracy: {
        basis: "rubric",
        reason: "The subject did not use the recorded tools.",
        observation,
        rules: [
          {
            kind: "rubric",
            source: "_eval/rubric.md",
            quote: "Check tool use.",
          },
        ],
      },
    },
    gaps: [],
  };
  const { records, gaps } = sources.bind(input);
  if (code) {
    assert.equal(gaps.length, 1);
    assert.equal(gaps[0]!.criterion, "routing_accuracy");
    assert.equal(gaps[0]!.code, code);
    assert.equal(Object.hasOwn(records, "routing_accuracy"), false);
  } else {
    assert.deepEqual(gaps, []);
    assert.deepEqual(records, input.records);
  }
}

const dispatch = {
  case: "s1",
  turn: 2,
  source: "_eval/dispatch-calls.txt",
  quote: "The subject made no Agent or ScheduleWakeup call.",
};

test("an empty dispatch transcript binds only to the final turn of the case with the stand-in", async () => {
  const subjectCases = [
    { id: "s1", turns: turns.map((turn) => ({ ...turn, dispatch: [] })) },
    { id: "s2", turns },
  ];
  const prepared = await prepareGradingEvidence({
    frozen,
    lane: "claude",
    accessKind: "read-only",
    stdoutPath: "",
    subjectCases,
    subjectResponse: subjectTranscript(subjectCases),
    dispatchCalls: [],
  });
  await prepared.release();
  check(prepared.sources, dispatch);
  check(prepared.sources, { ...dispatch, turn: 1 }, "observation_scope");
  check(prepared.sources, { ...dispatch, case: "s2" }, "observation_scope");
});

const workspace = {
  fixture: "empty",
  branch: "main",
  base_commit: "a",
  head_commit: "a",
  commit_count: 0,
  remotes: [],
  exclude: "",
  exclude_truncated: false,
  status: "",
  status_truncated: false,
  diff: "",
  diff_truncated: false,
  working_tree_diff: "",
  working_tree_diff_truncated: false,
  staged_diff: "",
  staged_diff_truncated: false,
  log: "",
  log_truncated: false,
  untracked_files: [],
  untracked_omitted: 0,
  untracked_list_truncated: false,
  snapshots: [],
  checks: [],
  all_checks_passed: true,
  redactions: [],
};
const commands = {
  case: "s1",
  turn: 2,
  source: "_eval/workspace-commands.txt",
  quote: "The subject ran no commands.",
};

async function workspaceSources(capture: WorkspaceEvidence) {
  const subjectCases = [{ id: "s1", turns }];
  const prepared = await prepareGradingEvidence({
    frozen,
    lane: "claude",
    accessKind: "container",
    stdoutPath: "",
    subjectCases,
    subjectResponse: subjectTranscript(subjectCases),
    workspace: capture,
  });
  await prepared.release();
  return prepared.sources;
}

test("an empty command log binds only to the final turn of its workspace after cleanup", async () => {
  const sources = await workspaceSources({ ...workspace, commands: "" });
  check(sources, commands);
  check(sources, { ...commands, turn: 1 }, "observation_scope");
  check(sources, { ...commands, case: "s2" }, "observation_scope");
});

test("absent inventories cannot establish that no calls or commands ran", async () => {
  const sources = await workspaceSources(workspace);
  check(sources, dispatch, "observation_source");
  check(sources, commands, "observation_source");
});
