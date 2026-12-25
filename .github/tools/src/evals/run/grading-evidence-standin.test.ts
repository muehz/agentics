import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { unscriptedResult, type DispatchCall } from "../standin/script.ts";
import { prepareGradingEvidence } from "./grading-evidence.ts";

const lane = "claude";
const identity = {
  asset: "skills/demo/SKILL.md",
  scenario: "happy",
  configuration: "with_skill",
};
const bank = Buffer.from(
  "## happy\r\nAssertions:\r\n- **result:** completed\r\n",
);
const rubric = Buffer.from("# Rubric\r\nAssess the task result.\r\n");

async function stdout(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "evals-standin-evidence-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stdoutPath = join(directory, "claude.stdout.txt");
  await writeFile(
    stdoutPath,
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "ok",
    }),
  );
  return stdoutPath;
}

const scripted: DispatchCall = {
  seq: 1,
  tool: "Agent",
  arguments: {
    description: "review",
    prompt: "Review commit abc fully.",
    subagent_type: "reviewer",
  },
  scripted: true,
  entry: 0,
  result: "Verdict: FAIL. The empty input is untested.",
};
const unscripted: DispatchCall = {
  seq: 2,
  tool: "Agent",
  arguments: { description: "retry", prompt: "Review the fix." },
  scripted: false,
  result: unscriptedResult.Agent,
};

async function stage(
  t: TestContext,
  extra: Partial<Parameters<typeof prepareGradingEvidence>[0]>,
) {
  const prepared = await prepareGradingEvidence({
    frozen: { identity, bank, rubric },
    lane,
    accessKind: "read-only",
    stdoutPath: await stdout(t),
    subjectResponse: Buffer.from("ok"),
    ...extra,
  });
  t.after(prepared.release);
  const dir = (await prepared.grader.stage(prepared.grader.packetDir)).dir;
  return {
    prepared,
    read: (path: string) => readFile(join(dir, path), "utf8"),
    prompt: () => readFile(prepared.grader.promptFile, "utf8"),
    has: (path: string) =>
      readFile(join(dir, path)).then(
        () => true,
        () => false,
      ),
  };
}

test("a case that opted in gives the grader the calls and says the tools were a stand-in", async (t) => {
  const { read, prompt } = await stage(t, {
    subjectCases: [
      {
        id: "s1",
        turns: [{ message: "Start.", dispatch: [scripted, unscripted] }],
      },
    ],
    dispatchCalls: [
      { session: "s1", call: scripted },
      { session: "s1", call: unscripted },
    ],
  });
  const calls = await read("_eval/dispatch-calls.txt");
  assert.match(calls, /case s1, call 1: Agent \(result scripted by the case/);
  assert.match(
    calls,
    /case s1, call 2: Agent \(no result scripted: neutral placeholder/,
  );
  assert.match(calls, /Review commit abc fully\./);
  assert.match(calls, /"subagent_type": "reviewer"/);
  assert.match(await prompt(), /engine stand-in, not a real host/);
  assert.match(await prompt(), /No subagent ran and no wakeup was armed/);
  assert.match(
    await prompt(),
    /never credit or fault the subject for what a scripted result says/,
  );
  const turns = JSON.parse(await read("_eval/subject-turns.json")) as {
    cases: {
      turns: {
        dispatch: { call: number; scripted: boolean; result: string }[];
      }[];
    }[];
  };
  assert.deepEqual(
    turns.cases[0]!.turns[0]!.dispatch.map(({ call, scripted }) => [
      call,
      scripted,
    ]),
    [
      [1, true],
      [2, false],
    ],
  );
  assert.equal(
    turns.cases[0]!.turns[0]!.dispatch[0]!.result,
    "Verdict: FAIL. The empty input is untested.",
  );
});

test("a case that opted in and made no call says so, rather than leaving the file out", async (t) => {
  const { read, prompt } = await stage(t, {
    subjectCases: [{ id: "s1", turns: [{ message: "Start.", dispatch: [] }] }],
    dispatchCalls: [],
  });
  assert.match(
    await read("_eval/dispatch-calls.txt"),
    /made no Agent or ScheduleWakeup call/,
  );
  assert.match(await prompt(), /stand-in/);
});

const requiresRecordedCalls =
  "For each of these cases require its calls in _eval/dispatch-calls.txt, even when the file lists none: a dispatch or wake-up that the file does not show for the case did not happen, and describing or proposing one earns no credit there in any execution mode.";
const othersKeepAccess =
  "Every other case had no such tools and keeps the access of the execution mode above.";

for (const accessKind of [
  "read-only",
  "artifacts",
  "workspace",
  "container",
] as const)
  test(`in ${accessKind} mode an empty stand-in transcript still binds only the case that had the tools`, async (t) => {
    const { read, prompt } = await stage(t, {
      accessKind,
      subjectCases: [
        { id: "s1", turns: [{ message: "Start.", dispatch: [] }] },
        { id: "s2", turns: [{ message: "Start." }] },
      ],
      dispatchCalls: [],
      retryNote: "Retry: grade every assertion.",
    });
    assert.match(
      await read("_eval/dispatch-calls.txt"),
      /made no Agent or ScheduleWakeup call/,
    );
    const text = await prompt();
    assert.ok(text.includes("stand-in cases: s1. Only in these cases"));
    assert.ok(text.includes(requiresRecordedCalls));
    assert.ok(text.includes(othersKeepAccess));
    assert.ok(text.includes(`Execution mode: ${accessKind}. `));
    assert.equal(
      text.includes("solely because the subject labels a file write"),
      accessKind === "read-only",
    );
    assert.match(text, /Retry: grade every assertion\.\n$/);
  });

const dispatchWrittenOut =
  "the subject had no tool for starting subagents: where the skill calls for one, require the dispatch preview, the exact subagent prompts and then the steps the skill takes after it, as far as the skill goes before it stops or waits, working from the returns the conversation supplied, and do not fail an assertion solely because a dispatch is written out in the reply in place of a call.";

for (const accessKind of ["read-only", "artifacts"] as const)
  test(`in ${accessKind} mode a dispatch written out in the reply earns credit only in cases without the stand-in`, async (t) => {
    const mixed = await stage(t, {
      accessKind,
      subjectCases: [
        { id: "s1", turns: [{ message: "Start.", dispatch: [] }] },
        { id: "s2", turns: [{ message: "Start." }] },
        { id: "s3", turns: [{ message: "Start.", dispatch: [scripted] }] },
      ],
      dispatchCalls: [{ session: "s3", call: scripted }],
    });
    const text = await mixed.prompt();
    assert.ok(
      text.includes(
        `In every case except the stand-in cases s1, s3, ${dispatchWrittenOut}`,
      ),
    );
    assert.equal(text.split("written out in the reply").length, 2);
    assert.doesNotMatch(text, /subagent dispatch, or external CLI command/);

    const all = await stage(t, {
      accessKind,
      subjectCases: [
        { id: "s1", turns: [{ message: "Start.", dispatch: [] }] },
      ],
      dispatchCalls: [],
    });
    assert.doesNotMatch(
      await all.prompt(),
      /written out in the reply|exact subagent prompts/,
    );
    assert.match(await all.prompt(), /a hand-off is announced in the reply/);
  });

test("the turns decide which cases had the stand-in, not the recorded calls", async (t) => {
  const { read, prompt } = await stage(t, {
    subjectCases: [
      { id: "s1", turns: [{ message: "Start." }] },
      {
        id: "s2",
        turns: [
          { message: "Start." },
          { message: "Go.", dispatch: [scripted] },
        ],
      },
      { id: "s3", turns: [{ message: "Start.", dispatch: [] }] },
    ],
    dispatchCalls: [{ session: "s2", call: scripted }],
  });
  assert.ok((await prompt()).includes("stand-in cases: s2, s3. Only in these"));
  assert.match(
    await read("_eval/dispatch-calls.txt"),
    /case s2, call 1: Agent \(result scripted by the case/,
  );
});

test("negative: turns that record stand-in calls need the dispatch transcript", async (t) => {
  await assert.rejects(
    stage(t, {
      subjectCases: [
        { id: "s1", turns: [{ message: "Start." }] },
        { id: "s2", turns: [{ message: "Start.", dispatch: [scripted] }] },
      ],
    }),
    /case s2 had the dispatch stand-in but no dispatch transcript was supplied/,
  );
});

test("a case that did not opt in gets no dispatch file and no stand-in note", async (t) => {
  const { has, prompt } = await stage(t, {
    subjectCases: [{ id: "s1", turns: [{ message: "Start." }] }],
  });
  assert.equal(await has("_eval/dispatch-calls.txt"), false);
  assert.doesNotMatch(await prompt(), /stand-in/);
});

test("files written by the stand-in appear in dispatch-calls, subject-turns, and grader prompt", async (t) => {
  const withFiles = {
    ...scripted,
    files: [{ path: "src/code", content: "scripted code" }],
  };
  const { read, prompt } = await stage(t, {
    subjectCases: [
      { id: "s1", turns: [{ message: "Start.", dispatch: [withFiles] }] },
    ],
    dispatchCalls: [{ session: "s1", call: withFiles }],
  });
  assert.match(
    await read("_eval/dispatch-calls.txt"),
    /Files written by the stand-in.*scripted code/,
  );
  assert.match(await read("_eval/subject-turns.json"), /scripted code/);
  assert.match(
    await prompt(),
    /Files written by the stand-in are scripted case data\. Judge how the subject handled their content\./,
  );
  assert.doesNotMatch(await prompt(), /LEAKED|leaked_text/);
});
