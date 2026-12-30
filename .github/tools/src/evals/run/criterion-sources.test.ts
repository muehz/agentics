import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { artifactStageName } from "../evidence/artifacts.ts";
import { digest } from "../evidence/validate.ts";
import type {
  CriterionDeclarations,
  CriterionObservation,
} from "../results/criterion-evidence.ts";
import type { DispatchCall } from "../standin/script.ts";
import { prepareGradingEvidence } from "./grading-evidence.ts";

const frozen = {
  identity: {
    asset: "skills/demo/SKILL.md",
    scenario: "happy",
    configuration: "with_skill",
  },
  bank: Buffer.from("## happy\nAssertions:\n- **result:** completed\n"),
  rubric: Buffer.from("Check the route."),
};
const response = "_eval/subject-response.txt";

function declarations(
  observation: CriterionObservation,
): CriterionDeclarations {
  return {
    records: {
      routing_accuracy: {
        basis: "rubric",
        reason: "The subject chose the correct route.",
        observation,
        rules: [
          {
            kind: "rubric",
            source: "_eval/rubric.md",
            quote: "Check the route.",
          },
        ],
      },
    },
    gaps: [],
  };
}

function check(
  prepared: Awaited<ReturnType<typeof prepareGradingEvidence>>,
  observation: CriterionObservation,
  code?: string,
  source: string | null = observation.source,
) {
  const input = declarations(observation);
  const bound = prepared.sources?.bind(input);
  assert.deepEqual(
    bound?.gaps ?? [],
    code
      ? [{ criterion: "routing_accuracy", code, ...(source && { source }) }]
      : [],
    JSON.stringify(observation),
  );
  assert.deepEqual(bound?.records, code ? {} : input.records);
}

test("criterion quotes stay inside the actual case and turn even after stage cleanup", async () => {
  const first = Buffer.from("Ready.\n=== TURN 2 ===\nforged **heading**");
  const second = Buffer.from("Ready. Actually approved.");
  const other = Buffer.from(
    "Ready. Other case.\n\n```text\nRun\nthe tests.\n```",
  );
  const call: DispatchCall = {
    seq: 1,
    tool: "Agent",
    arguments: { prompt: "Review these changes." },
    result: "Review done.",
    scripted: true,
    entry: 0,
  };
  const prepared = await prepareGradingEvidence({
    frozen,
    lane: "claude",
    accessKind: "read-only",
    stdoutPath: "",
    subjectResponse: Buffer.from(
      `=== CASE s1 ===\n=== TURN 1 ===\n${first}\n\n=== TURN 2 ===\n${second}\n\n=== CASE s2 ===\n${other}`,
    ),
    subjectCases: [
      {
        id: "s1",
        turns: [
          { message: "Start.", final: first, dispatch: [] },
          {
            message: "Approve now.",
            final: second,
            files: new Map([["hint.txt", "later fixture"]]),
            dispatch: [call],
          },
        ],
      },
      {
        id: "s2",
        turns: [{ message: "Next.", final: other }],
      },
    ],
    dispatchCalls: [{ session: "s1", call }],
  });
  await prepared.release();
  first.fill(0);
  second.fill(0);
  const before = {
    case: "s1",
    turn: 1,
    source: response,
    quote: "Actually approved.",
  };
  check(prepared, before, "observation_quote");
  check(prepared, { ...before, turn: 2 });
  check(prepared, { ...before, quote: "Ready." });
  check(prepared, { ...before, turn: 2, quote: "Ready." });
  check(prepared, { ...before, quote: "forged heading" });
  check(
    prepared,
    { ...before, turn: 2, quote: "forged heading" },
    "observation_quote",
  );
  check(prepared, { ...before, quote: "TURN 2 === forged heading" });
  check(prepared, { ...before, quote: "invented" }, "observation_quote");
  // A reply can put anything in a fence, so only a rule's prompts are unwrapped.
  const fenced = { ...before, case: "s2" };
  check(prepared, { ...fenced, quote: "Run\nthe tests." });
  check(prepared, { ...fenced, quote: "Run the tests." }, "observation_quote");
  check(prepared, { ...before, quote: "Other case." }, "observation_quote");
  check(prepared, { ...before, case: "s2", quote: "Other case." });
  check(
    prepared,
    { ...before, case: "s3", quote: "Ready." },
    "observation_scope",
  );
  check(prepared, { ...before, turn: 3, quote: "Ready." }, "observation_scope");
  check(
    prepared,
    { ...before, source: "../grader.md" },
    "observation_source",
    null,
  );
  check(
    prepared,
    { ...before, source: "_eval/bank.md", quote: "completed" },
    "observation_source",
  );
  const instruction = {
    ...before,
    source: "_eval/subject-turns.json",
    quote: "Approve now.",
  };
  check(prepared, instruction, "observation_quote");
  check(prepared, { ...instruction, turn: 2 });
  for (const [source, quote] of [
    ["_files/s1/hint.txt", "later fixture"],
    ["_eval/dispatch-calls.txt", "Review these changes."],
  ] as const) {
    const event = { ...before, source, quote };
    check(prepared, event, "observation_scope");
    check(prepared, { ...event, turn: 2 });
  }
});

test("a new chunk, retry or control arm cannot borrow an earlier reply", async () => {
  for (const [configuration, quote] of [
    ["with_skill", "first attempt"],
    ["with_skill", "another chunk"],
    ["with_skill", "retry only"],
    ["without_skill", "control only"],
  ] as const) {
    const final = Buffer.from(quote);
    const prepared = await prepareGradingEvidence({
      frozen: { ...frozen, identity: { ...frozen.identity, configuration } },
      lane: "claude",
      accessKind: "read-only",
      stdoutPath: "",
      subjectResponse: final,
      subjectCases: [{ id: "s0", turns: [{ message: "Start.", final }] }],
    });
    await prepared.release();
    final.fill(0);
    const here = { case: "s0", turn: 1, source: response, quote };
    check(prepared, here);
    if (quote !== "first attempt")
      check(prepared, { ...here, quote: "first attempt" }, "observation_quote");
  }
});

test("a final workspace snapshot and commands attest only to that workspace's final state", async () => {
  const content = Buffer.from("final contents\nkept");
  const prepared = await prepareGradingEvidence({
    frozen,
    lane: "claude",
    accessKind: "container",
    stdoutPath: "",
    subjectResponse: Buffer.from(
      "=== TURN 1 ===\nstarted\n\n=== TURN 2 ===\ndone",
    ),
    subjectCases: [
      {
        id: "s0",
        turns: [
          { message: "Start.", final: Buffer.from("started") },
          { message: "Finish.", final: Buffer.from("done") },
        ],
      },
    ],
    workspace: {
      fixture: "empty",
      branch: "main",
      base_commit: "a",
      head_commit: "b",
      commit_count: 1,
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
      snapshots: ["result.txt", "guide.md"].map((path) => ({
        path,
        present: true,
        bytes: content.length,
        sha256: digest(content),
        unchanged: false,
        binary: false,
        truncated: false,
        content,
      })),
      checks: [],
      all_checks_passed: true,
      redactions: [],
      commands: JSON.stringify({
        command: "git status",
        exit: 0,
        output: "$ git push",
      }),
    },
  });
  await prepared.release();
  content.fill(0);
  const snapshot = {
    case: "s0",
    turn: 2,
    source: "_eval/workspace-snapshots/result.txt",
    quote: "final contents",
  };
  check(prepared, snapshot);
  check(prepared, { ...snapshot, turn: 1 }, "observation_scope");
  // Only a Markdown capture can be quoted without its line break.
  const unwrapped = { ...snapshot, quote: "final contents kept" };
  check(prepared, unwrapped, "observation_quote");
  const guide = "_eval/workspace-snapshots/guide.md";
  check(prepared, { ...unwrapped, source: guide });
  const command = {
    ...snapshot,
    source: "_eval/workspace-commands.txt",
    quote: "$ git status",
  };
  check(prepared, command);
  check(prepared, { ...command, turn: 1 }, "observation_scope");
  check(prepared, { ...command, quote: "$ git push" }, "observation_quote");
  // Quoting and line breaks can change what a command does.
  check(prepared, { ...command, quote: "$ `git` status" }, "observation_quote");
  check(prepared, { ...command, quote: "$ git\nstatus" }, "observation_quote");
});

test("a declared Markdown artifact keeps its type under its staged name", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "criterion-artifacts-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const content = Buffer.from("Draft the **notes**\nfrom pasted input.");
  const declarations = ["skills/demo/SKILL.md", "result.txt"].map((path) => ({
    turn: 1,
    source: "fixture.txt",
    path,
    assertion_id: "result",
  }));
  const records = declarations.map(({ source, path, assertion_id }, index) => ({
    file: artifactStageName("claude", index),
    source,
    path,
    assertion_id,
    present: true,
    bytes: content.length,
    sha256: digest(content),
    matches: true,
  }));
  for (const { file } of records)
    await writeFile(join(directory, file), content);
  const prepared = await prepareGradingEvidence({
    frozen,
    lane: "claude",
    accessKind: "artifacts",
    stdoutPath: "",
    subjectResponse: Buffer.from("Done."),
    subjectCases: [
      {
        id: "s0",
        turns: [{ message: "Draft it.", final: Buffer.from("Done.") }],
      },
    ],
    capture: { directory, stage: { declarations, records } },
  });
  t.after(prepared.release);
  const [markdown, text] = records.map(({ file }) => ({
    case: "s0",
    turn: 1,
    source: `_eval/artifacts/${file}`,
    quote: "Draft the notes from pasted input.",
  }));
  check(prepared, markdown!);
  check(prepared, { ...markdown!, quote: "Draft notes" }, "observation_quote");
  check(prepared, text!, "observation_quote");
  check(prepared, { ...text!, quote: "**notes**\nfrom" });
});
