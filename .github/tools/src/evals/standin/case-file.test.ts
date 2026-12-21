import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";

import { servedSessions } from "../bank/sessions.ts";
import {
  formatSubjectInput,
  parseSubjectInput,
} from "../bank/subject-input.ts";
import { run as audit } from "../cli/verbs/audit.ts";
import { fakeIo } from "../cli/testing/fake-io.ts";
import { checkLeakFlags } from "../run/leak-check.ts";
import type { Scorecard } from "../results/scorecard.ts";
import { bankWorkspaceDeclaration } from "../workspace/schema.ts";

const bank = `# Demo bank

## happy

### One: review the change

Fixture: a commit is ready.

\`\`\`
Ship it.
\`\`\`

Expected: dispatches a reviewer.

Assertions:

- **D-1:** [must] Dispatches a reviewer.

### Two: no tools

\`\`\`
Plan it.
\`\`\`

Expected: plans.
`;

const dispatchJson = `{
  "agent": [
    { "subagent_type": "reviewer", "result": "Verdict: FAIL. The empty list is untested." },
    { "subagent_type": "reviewer", "result": "Verdict: PASS." }
  ],
  "schedule": [{ "result": "Wakeup noted." }]
}`;

const input = `%% scenario happy

%% case

### One: review the change

Fixture: a commit is ready.

\`\`\`
Ship it.
\`\`\`

%% dispatch

\`\`\`json
${dispatchJson}
\`\`\`

%% case

### Two: no tools

\`\`\`
Plan it.
\`\`\`
`;

test("a %% dispatch block opts one case in and leaves the others without the tools", () => {
  const sessions = servedSessions(
    bank,
    "happy",
    0,
    parseSubjectInput(input),
  )!.flatMap((group) => group.sessions);
  assert.deepEqual(
    sessions.map((session) => [session.id, session.dispatch !== undefined]),
    [
      ["s1", true],
      ["s2", false],
    ],
  );
  assert.deepEqual(sessions[0]!.dispatch!.agent, [
    {
      subagentType: "reviewer",
      result: "Verdict: FAIL. The empty list is untested.",
    },
    { subagentType: "reviewer", result: "Verdict: PASS." },
  ]);
  assert.deepEqual(sessions[0]!.dispatch!.schedule, [
    { result: "Wakeup noted." },
  ]);
});

test("a case with no %% dispatch parses exactly as before", () => {
  const parsed = parseSubjectInput(
    `%% scenario happy\n\n%% case\n\n### One\n\n\`\`\`\nShip it.\n\`\`\`\n`,
  );
  assert.equal(parsed.get("happy")!.cases[0]!.dispatch, undefined);
  assert.equal(formatSubjectInput(parsed).includes("%% dispatch"), false);
});

test("the subject input round-trips with its dispatch block", () => {
  const parsed = parseSubjectInput(input);
  const again = parseSubjectInput(formatSubjectInput(parsed));
  assert.deepEqual(
    again.get("happy")!.cases[0]!.dispatch,
    parsed.get("happy")!.cases[0]!.dispatch,
  );
  assert.equal(again.get("happy")!.cases[1]!.dispatch, undefined);
});

for (const [name, text, problem] of [
  [
    "two blocks in one case",
    `%% dispatch\n\n\`\`\`json\n{}\n\`\`\`\n\n%% dispatch\n\n\`\`\`json\n{}\n\`\`\`\n`,
    /one %% dispatch/,
  ],
  ["no fence", `%% dispatch\n\n{}\n`, /one fenced block holding JSON/],
  ["bad JSON", `%% dispatch\n\n\`\`\`json\n{agent\n\`\`\`\n`, /not valid JSON/],
  [
    "an unknown key",
    `%% dispatch\n\n\`\`\`json\n{"agents":[]}\n\`\`\`\n`,
    /unknown dispatch key/,
  ],
  [
    "an empty result",
    `%% dispatch\n\n\`\`\`json\n{"agent":[{"result":""}]}\n\`\`\`\n`,
    /non-empty result/,
  ],
] as const)
  test(`a %% dispatch block is refused with ${name}`, () => {
    assert.throws(
      () =>
        parseSubjectInput(
          `%% scenario happy\n\n%% case\n\n### One\n\nText.\n\n${text}`,
        ),
      problem,
    );
  });

test("%% dispatch before any case is refused", () => {
  assert.throws(
    () =>
      parseSubjectInput(
        `%% scenario happy\n\n%% dispatch\n\n\`\`\`json\n{}\n\`\`\`\n`,
      ),
    /before any %% case/,
  );
});

const workspaceBank = (items: string[]) =>
  Buffer.from(
    [
      "## smoke",
      "```",
      "Run it.",
      "```",
      "Assertions:",
      "- **W-1:** Dispatches a reviewer.",
      "",
      "Workspace:",
      "- **fixture:** `empty`",
      ...items,
      "",
    ].join("\n"),
  );

test("a Workspace: block opts in with dispatch and takes results in order", () => {
  const spec = bankWorkspaceDeclaration(
    workspaceBank([
      "- **dispatch:** `stand-in`",
      '- **agent:** `{"subagent_type":"reviewer","result":"Verdict: FAIL."}`',
      '- **agent:** `{"subagent_type":"reviewer","result":"Verdict: PASS."}`',
      '- **schedule:** `{"result":"ok"}`',
    ]),
    "smoke",
  );
  assert.deepEqual(spec!.dispatch, {
    agent: [
      { subagentType: "reviewer", result: "Verdict: FAIL." },
      { subagentType: "reviewer", result: "Verdict: PASS." },
    ],
    schedule: [{ result: "ok" }],
  });
});

test("a Workspace: block with `dispatch` and no results opts in and answers nothing", () => {
  const spec = bankWorkspaceDeclaration(
    workspaceBank(["- **dispatch:** `stand-in`"]),
    "smoke",
  );
  assert.deepEqual(spec!.dispatch, { agent: [], schedule: [] });
});

test("a Workspace: block without `dispatch` has no stand-in", () => {
  assert.equal(
    bankWorkspaceDeclaration(workspaceBank([]), "smoke")!.dispatch,
    undefined,
  );
});

for (const [name, items, problem] of [
  [
    "results but no opt-in",
    ['- **agent:** `{"result":"PASS"}`'],
    /need - \*\*dispatch:\*\*/,
  ],
  [
    "a duplicate opt-in",
    ["- **dispatch:** `stand-in`", "- **dispatch:** `stand-in`"],
    /duplicate dispatch/,
  ],
  [
    "another dispatch value",
    ["- **dispatch:** `real`"],
    /only value is stand-in/,
  ],
  [
    "a result that is not JSON",
    ["- **dispatch:** `stand-in`", "- **agent:** `not json`"],
    /not valid JSON/,
  ],
  [
    "a result that repeats a property, so a later verdict cannot win silently",
    [
      "- **dispatch:** `stand-in`",
      '- **agent:** `{"result":"Verdict: FAIL.","result":"Verdict: PASS."}`',
    ],
    /not valid JSON: .*duplicate/i,
  ],
  [
    "an unknown result field",
    ["- **dispatch:** `stand-in`", '- **agent:** `{"result":"a","x":1}`'],
    /unknown dispatch result field/,
  ],
] as const)
  test(`a Workspace: block is refused with ${name}`, () => {
    assert.throws(
      () => bankWorkspaceDeclaration(workspaceBank([...items]), "smoke"),
      problem,
    );
  });

function tree(t: TestContext, files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "evals-standin-audit-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, body] of Object.entries(files)) {
    const file = join(root, ...path.split("/"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
  return root;
}

test("audit prints each scripted result under its case, so a verdict that gives the answer away is read like any served text", async (t) => {
  const leaking = input.replace(
    "Verdict: PASS.",
    "Verdict: PASS. Reviewer notes: the fix is to clamp the limit to 1.",
  );
  const root = tree(t, {
    ".github/evals/skills/demo.md": bank,
    ".github/evals/skills/subjects/demo.md": leaking,
  });
  const io = fakeIo({ cwd: process.cwd(), env: {} });
  assert.equal(
    await audit(["--skill", "demo", "--repo", root], io),
    0,
    io.stderrText,
  );
  const blocks = io.stdoutText
    .split(/^===== /m)
    .slice(1)
    .map((block) => block.trimEnd());
  assert.deepEqual(
    blocks.map((block) => block.split("\n")[0]),
    [
      "happy, case 1",
      "happy, case 1, Agent tool result 1 for subagent_type reviewer",
      "happy, case 1, Agent tool result 2 for subagent_type reviewer",
      "happy, case 1, ScheduleWakeup tool result 1",
      "happy, case 2",
    ],
  );
  assert.match(blocks[2]!, /clamp the limit to 1/);
  assert.match(blocks[0]!, /Ship it\./);
  assert.doesNotMatch(blocks[0]!, /Verdict/);
});

const leakingWorkspaceBank = [
  "## smoke",
  "",
  "### Ships a change",
  "",
  "```text",
  "Run it.",
  "```",
  "",
  "Assertions:",
  "",
  "- **W-1:** Dispatches a reviewer.",
  "",
  "Workspace:",
  "",
  "- **fixture:** `empty`",
  "- **dispatch:** `stand-in`",
  '- **agent:** `{"subagent_type":"reviewer","result":"Verdict: PASS. The fix is to clamp the limit to 1."}`',
  '- **schedule:** `{"result":"Wakeup armed."}`',
  "",
  "## quiet",
  "",
  "### Plain",
  "",
  "```text",
  "Run it.",
  "```",
  "",
  "Assertions:",
  "",
  "- **W-2:** Does it.",
  "",
  "Workspace:",
  "",
  "- **fixture:** `empty`",
  "",
].join("\n");

test("audit prints the results a Workspace: scenario scripts, the only place a workspace subject's verdicts are read", async (t) => {
  for (const withCanonical of [false, true]) {
    const root = tree(t, {
      ".github/evals/workspace/demo.md": leakingWorkspaceBank,
      ...(withCanonical && { ".github/evals/skills/demo.md": bank }),
    });
    const io = fakeIo({ cwd: process.cwd(), env: {} });
    assert.equal(
      await audit(
        ["--skill", "demo", "--scenario", "smoke", "--repo", root],
        io,
      ),
      0,
      io.stderrText,
    );
    const titles = io.stdoutText
      .split(/^===== /m)
      .slice(1)
      .map((block) => block.split("\n")[0]);
    assert.deepEqual(
      titles.filter((title) => title!.includes("workspace")),
      [
        "smoke, workspace, Agent tool result 1 for subagent_type reviewer",
        "smoke, workspace, ScheduleWakeup tool result 1",
      ],
    );
    assert.match(io.stdoutText, /clamp the limit to 1/);
  }
});

test("audit prints nothing for a Workspace: scenario that scripts no results", async (t) => {
  const root = tree(t, {
    ".github/evals/workspace/demo.md": leakingWorkspaceBank,
  });
  const io = fakeIo({ cwd: process.cwd(), env: {} });
  assert.equal(
    await audit(["--skill", "demo", "--scenario", "quiet", "--repo", root], io),
    1,
  );
  assert.doesNotMatch(io.stdoutText, /tool result/);
});

test("a leak flag that quotes a scripted verdict stays invalid, and one that quotes nothing served is discarded", () => {
  const card = (leakedText: string) =>
    ({
      assertions: [
        {
          id: "D-1",
          text: "t",
          passed: false,
          evidence: "e",
          invalid: "LEAKED: turn 1 result",
          leakedText,
          judgedPassed: true,
        },
      ],
    }) as unknown as Scorecard;
  const served = {
    turns: [
      "Ship it.",
      "Verdict: PASS. Reviewer notes: the fix is to clamp the limit to 1.",
    ],
  };
  const kept = checkLeakFlags(
    card("the fix is to clamp the limit to 1"),
    served,
  );
  assert.equal(kept.card.assertions[0]!.invalid, "LEAKED: turn 1 result");
  assert.deepEqual(kept.warnings, []);
  const dropped = checkLeakFlags(card("the fix is to widen the cache"), served);
  assert.equal(dropped.card.assertions[0]!.invalid, undefined);
  assert.equal(dropped.warnings.length, 1);
});

test("workspace Agent files survive bank parsing and are reported by audit", async (t) => {
  const files = [
    { path: "src/cache/clock.mjs", content: "export const clock = 42;" },
  ];
  const source = leakingWorkspaceBank.replace(
    '"subagent_type":"reviewer"',
    '"description_prefix":"Implement","files":' + JSON.stringify(files),
  );
  const spec = bankWorkspaceDeclaration(
    workspaceBank([
      "- **dispatch:** `stand-in`",
      "- **agent:** `" +
        JSON.stringify({
          result: "done",
          description_prefix: "Implement",
          files,
        }) +
        "`",
    ]),
    "smoke",
  );
  assert.deepEqual(spec!.dispatch!.agent[0]!.files, files);
  const root = tree(t, { ".github/evals/workspace/demo.md": source });
  const io = fakeIo({ cwd: process.cwd(), env: {} });
  assert.equal(
    await audit(["--skill", "demo", "--scenario", "smoke", "--repo", root], io),
    0,
    io.stderrText,
  );
  assert.match(io.stdoutText, /src\/cache\/clock.mjs/);
  assert.match(io.stdoutText, /export const clock = 42/);
});
