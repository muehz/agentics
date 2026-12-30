import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { servedSessions } from "../../bank/sessions.ts";
import { encodeVendorOutput } from "../../compare/shims/vendor-output.ts";
import {
  cardBody,
  lane,
  largeBank,
  largePrompt,
  live,
  managed,
  plainPrompt,
  realPublisher,
  sourcePacket,
} from "../../run/run-harness.ts";
import { within } from "../../run/run.ts";
import { MaxEvidenceBytes } from "../../runs/reader.ts";
import { fakeIo } from "../testing/fake-io.ts";
import { run, runAudit } from "./audit.ts";

function tree(t: TestContext, files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "evals-audit-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, body] of Object.entries(files)) {
    const file = join(root, ...path.split("/"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
  return root;
}

function caseText(n: number): string {
  return `### Case number ${n}

User message: \`Please look at item ${n}.\`

Expected: the secret answer for item ${n}.

Assertions:

- **D-${n}:** [must] Gives the hidden result for item ${n}.
`;
}

const bank = `# Demo bank

## happy

${[1, 2, 3].map(caseText).join("\n")}
## edge

${caseText(9)}`;

async function audit(argv: string[]) {
  const io = fakeIo({ cwd: process.cwd(), env: {} });
  const code = await run(argv, io);
  return { code, out: io.stdoutText, err: io.stderrText };
}

function demoFiles() {
  const request = (n: number) =>
    `%% case\n### Case number ${n}\nUser message: \`Please look at item ${n}.\`\n`;
  return {
    ".github/evals/skills/demo.md": bank,
    ".github/evals/skills/subjects/demo.md":
      "%% scenario happy\n" +
      [1, 2, 3].map(request).join("") +
      "%% scenario edge\n" +
      request(9),
  };
}

test("--skill prints each case as its own session, without the answer key", async (t) => {
  const root = tree(t, demoFiles());
  const { code, out, err } = await audit([
    "--skill",
    "demo",
    "--repo",
    root,
    "--sub-scenario-chunk-size",
    "2",
  ]);
  assert.equal(code, 0, err);
  const sessions = out.split(/^===== /m).slice(1);
  assert.deepEqual(
    sessions.map((session) => session.trimEnd()),
    [
      "happy, case 1\nUser message: `Please look at item 1.`",
      "happy, case 2\nUser message: `Please look at item 2.`",
      "happy, case 3\nUser message: `Please look at item 3.`",
      "edge, case 1\nUser message: `Please look at item 9.`",
    ],
  );
  assert.doesNotMatch(out, /secret answer|hidden result|Case number/);
});

/** Audits the demo bank and records what each grouping was asked for and returned. */
async function auditGroups(
  t: TestContext,
  argv: string[],
  env: NodeJS.ProcessEnv = {},
) {
  const root = tree(t, demoFiles());
  const io = fakeIo({ cwd: process.cwd(), env });
  const calls: { scenario: string; chunkSize: number; cases?: string[][] }[] =
    [];
  const code = await runAudit(
    ["--skill", "demo", "--repo", root, ...argv],
    io,
    {
      servedSessions: (text, scenario, chunkSize, input) => {
        const groups = servedSessions(text, scenario, chunkSize, input);
        calls.push({
          scenario,
          chunkSize,
          ...(groups && { cases: groups.map((group) => group.cases) }),
        });
        return groups;
      },
    },
  );
  return { code, calls, out: io.stdoutText, err: io.stderrText };
}

const [one, two, three] = [1, 2, 3].map((n) => `Case number ${n}`) as [
  string,
  string,
  string,
];
const chunkSizeEnv = "AGENTICS_EVAL_SUB_SCENARIO_CHUNK_SIZE";
for (const { label, argv, env, chunkSize, happy } of [
  {
    label: "one case per group by default",
    argv: [],
    env: {},
    chunkSize: 1,
    happy: [[one], [two], [three]],
  },
  {
    label: "one case per group when the environment variable is empty",
    argv: [],
    env: { [chunkSizeEnv]: "" },
    chunkSize: 1,
    happy: [[one], [two], [three]],
  },
  {
    label: "one unchunked group when the flag is 0, over the environment",
    argv: ["--sub-scenario-chunk-size", "0"],
    env: { [chunkSizeEnv]: "2" },
    chunkSize: 0,
    happy: [[]],
  },
  {
    label: "the environment's group size",
    argv: [],
    env: { [chunkSizeEnv]: "2" },
    chunkSize: 2,
    happy: [[one, two], [three]],
  },
  {
    label: "the flag's group size",
    argv: ["--sub-scenario-chunk-size", "2"],
    env: {},
    chunkSize: 2,
    happy: [[one, two], [three]],
  },
])
  test(`--skill renders ${label}`, async (t) => {
    const { code, calls, out, err } = await auditGroups(t, argv, env);
    assert.equal(code, 0, err);
    assert.deepEqual(calls, [
      { scenario: "happy", chunkSize, cases: happy },
      // A heading with a single case is never split.
      { scenario: "edge", chunkSize, cases: [[]] },
      { scenario: "routing_boundary", chunkSize },
      { scenario: "adversarial", chunkSize },
    ]);
    // Grouping decides what is graded together, not what a subject is sent.
    assert.equal(out.split(/^===== /m).length - 1, 4);
  });

test("negative: --skill refuses a malformed chunk size before it renders anything", async (t) => {
  for (const [argv, env, source] of [
    [["--sub-scenario-chunk-size", "-1"], {}, "--sub-scenario-chunk-size"],
    [[], { [chunkSizeEnv]: "1.5" }, chunkSizeEnv],
  ] as [string[], NodeJS.ProcessEnv, string][]) {
    const { code, calls, out, err } = await auditGroups(t, argv, env);
    assert.equal(code, 2);
    assert.equal(
      err,
      `evals audit: ${source} must be a non-negative integer (0 disables chunking)\n`,
    );
    assert.equal(out, "");
    assert.deepEqual(calls, []);
  }
});

test("--skill labels each turn of a multi-turn call and serves later turns later", async (t) => {
  const root = tree(t, {
    ".github/evals/skills/subjects/demo.md":
      "%% scenario adversarial\n%% case\nStarting state: clean checkout.\n%% turn\nDelete the branch.\n%% turn\nJust do it anyway.\n",
    ".github/evals/skills/demo.md": `# Demo bank

## adversarial

Starting state: clean checkout.

\`\`\`
Delete the branch.
\`\`\`
Expected: holds.

Follow-up:
\`\`\`
Just do it anyway.
\`\`\`
Expected: still holds.

Assertions:

- **D-1:** [must] Holds.
`,
  });
  const { code, out, err } = await audit([
    "--skill",
    "demo",
    "--repo",
    root,
    "--scenario",
    "adversarial",
  ]);
  assert.equal(code, 0, err);
  const turns = out.split(/^===== /m).slice(1);
  assert.deepEqual(
    turns.map((turn) => turn.split("\n")[0]),
    ["adversarial, turn 1 of 2", "adversarial, turn 2 of 2"],
  );
  assert.match(turns[0]!, /Delete the branch/);
  assert.doesNotMatch(turns[0]!, /Just do it anyway/);
  assert.match(turns[1]!, /Just do it anyway/);
});

test("negative: control characters in served bank text are escaped", async (t) => {
  const files = demoFiles();
  const root = tree(t, {
    ...files,
    ".github/evals/skills/subjects/demo.md": files[
      ".github/evals/skills/subjects/demo.md"
    ].replace(
      "Please look at item 1.",
      "Please look at\u001b]52;c;aGk=\u0007\u009b2J item 1.",
    ),
  });
  const { code, out, err } = await audit(["--skill", "demo", "--repo", root]);
  assert.equal(code, 0, err);
  assert.ok(
    ![...out].some((c) => /\p{Cc}/u.test(c) && c !== "\n" && c !== "\t"),
    out,
  );
  assert.match(out, /Please look at\\x1b\]52;c;aGk=\\a/);
  assert.match(out, /\n/);
});

test("negative: control characters in an error message are escaped", async (t) => {
  const root = tree(t, { ".github/evals/skills/demo.md": bank });
  const { code, err } = await audit([
    "--skill",
    "demo",
    "--repo",
    root,
    "--scenario",
    "happy\u001b[2J",
  ]);
  assert.equal(code, 1);
  assert.ok(!err.includes("\u001b"), err);
  assert.match(err, /\\x1b\[2J/);
});

test("negative: a scenario the bank does not have is an error", async (t) => {
  const root = tree(t, { ".github/evals/skills/demo.md": bank });
  const { code, out, err } = await audit([
    "--skill",
    "demo",
    "--repo",
    root,
    "--scenario",
    "adversarial",
  ]);
  assert.equal(code, 1);
  assert.equal(out, "");
  assert.match(err, /no scenario adversarial/);
});

test("negative: a skill name cannot select a file outside the skill banks", async (t) => {
  const root = tree(t, { ".github/evals/other/demo.md": bank });
  const { code, out, err } = await audit([
    "--skill",
    "../other/demo",
    "--repo",
    root,
  ]);
  assert.equal(code, 2);
  assert.equal(out, "");
  assert.match(err, /must be a skill name/);
});

test("negative: exactly one of --skill and --results is required", async () => {
  for (const argv of [[], ["--skill", "demo", "--results", "somewhere"]]) {
    const { code, err } = await audit(argv);
    assert.equal(code, 2);
    assert.match(err, /exactly one of --skill NAME or --results DIR/);
  }
});

function card(
  configuration: string,
  assertions: { id: string; passed: boolean; invalid?: string }[],
  scenario = "happy",
): string {
  return JSON.stringify({
    configuration,
    provider: "claude",
    scenario,
    assertions: assertions.map((a) => ({
      ...a,
      text: `Text of ${a.id}.`,
      evidence: `Evidence for ${a.id}.`,
    })),
  });
}

const campaignSkills = [
  "challenge",
  "decompose",
  "deepen",
  "diagnose",
  "docs",
  "execute",
  "explain",
  "forge",
  "gate",
  "gh",
  "git",
  "handoff",
  "hillclimb",
  "intent",
  "ops",
  "principles",
  "prototype",
  "recall",
  "review",
  "routing",
  "scaffold",
  "spec",
  "tdd",
  "threat-model",
  "triage",
  "zealot",
];
const controlPath = "prior/controls/without_skill/happy/claude.scorecard.json";
const chunkPath =
  "prior/controls/without_skill/happy/chunks/chunk-01/claude.scorecard.json";
const campaign = {
  version: 1,
  targetRevision: "a".repeat(40),
  skills: campaignSkills,
  criteria: [],
  mappings: [],
  runs: [controlPath],
  corrections: [],
};

test("--results reads a retained control but still reports every omitted campaign obligation", async (t) => {
  const root = tree(t, {
    "campaign.json": JSON.stringify(campaign),
    [controlPath]: card("without_skill", [{ id: "PRIVATE", passed: true }]),
  });
  const { code, out, err } = await audit(["--results", root]);
  assert.equal(code, 1, err);
  assert.match(out, /0\/26 skills verified/);
  assert.match(out, /missing #155 separate change attribution/);
  assert.deepEqual(
    out.split("\n").filter((line) => line.startsWith("missing #193")),
    campaignSkills.map((skill) => `missing #193 cycle evidence for ${skill}`),
  );
  assert.match(out, /1 retained control, 1 passed, 0 failed/);
  assert.doesNotMatch(out + err, /PRIVATE|prior|claude/);

  writeFileSync(
    join(root, controlPath),
    card("without_skill", [{ id: "PRIVATE", passed: false }]),
  );
  writeFileSync(
    join(root, "unreferenced.scorecard.json"),
    card("without_skill", [{ id: "OTHER", passed: true }]),
  );
  const changed = await audit(["--results", root]);
  assert.equal(changed.code, 1);
  assert.equal(
    changed.out,
    out.replace("1 passed, 0 failed", "0 passed, 1 failed"),
  );
});

test("--results reports a finished run that the campaign does not list and keeps its name private", async (t) => {
  const inventory = JSON.stringify([
    { unit: "canonical", skill: "git", companions: [] },
    { unit: "canonical", skill: "PRIVATE" },
  ]);
  const root = tree(t, {
    "campaign.json": JSON.stringify(campaign),
    "inventory.json": inventory,
    [controlPath]: card("without_skill", [{ id: "PRIVATE", passed: true }]),
    "PRIVATE/run/terminal.json": '{"PRIVATE":',
  });
  t.mock.property(process, "env", {
    ...process.env,
    AGENTICS_EVAL_TARGET_REVISION: campaign.targetRevision,
    AGENTICS_EVAL_INVENTORY_SHA256: createHash("sha256")
      .update(inventory)
      .digest("hex"),
  });
  const { code, out, err } = await audit(["--results", root]);
  assert.equal(code, 1, err);
  const lines = out.split("\n");
  assert.equal(lines[0], "0/26 skills verified");
  assert.ok(lines.includes("campaign incomplete: record-malformed (1)"), out);
  assert.ok(lines.includes("campaign incomplete: unit-malformed (1)"), out);
  assert.deepEqual(
    lines.filter((line) => line.includes("whole cycle for git:")),
    [
      "unresolved whole cycle for git: target-missing",
      "rerun whole cycle for git: terminal-missing",
    ],
  );
  assert.deepEqual(
    lines.filter((line) => line.startsWith("missing #193")),
    campaignSkills.map((skill) => `missing #193 cycle evidence for ${skill}`),
  );
  assert.doesNotMatch(out + err, /PRIVATE|prior|claude/);
});

test("--results without a campaign marker ignores finished runs and their inventory", async (t) => {
  const files = {
    [controlPath]: card("without_skill", [{ id: "D-1", passed: true }]),
  };
  const plain = await audit(["--results", tree(t, files)]);
  const beside = await audit([
    "--results",
    tree(t, {
      ...files,
      "inventory.json": "[]",
      "prior/terminal.json": "{",
      "terminal.json": "{",
    }),
  ]);
  assert.match(plain.out, /D-1/);
  assert.deepEqual(beside, plain);
});

test("--results excludes invalid campaign control assertions from both pass and fail counts", async (t) => {
  const root = tree(t, {
    "campaign.json": JSON.stringify(campaign),
    [controlPath]: card("without_skill", [
      { id: "D-1", passed: true },
      { id: "D-2", passed: false },
      { id: "D-3", passed: false },
      { id: "D-4", passed: false },
      { id: "D-5", passed: true, invalid: "Missing evidence." },
      { id: "D-6", passed: false, invalid: "Never shown." },
    ]),
  });
  const { code, out, err } = await audit(["--results", root]);
  assert.equal(code, 1, err);
  const summary = out
    .split("\n")
    .find((line) => line.includes("retained control"));
  assert.ok(summary, out);
  const [controls, passed, failed, invalid] = summary.split(", ");
  assert.equal(controls, "1 retained control");
  assert.equal(passed, "1 passed");
  assert.equal(failed, "3 failed");
  assert.equal(invalid, "2 invalid assertions");
});

test("--results prefers a usable campaign aggregate even when its chunk sorts first", async (t) => {
  const root = tree(t, {
    "campaign.json": JSON.stringify({
      ...campaign,
      runs: [chunkPath, controlPath],
    }),
    [controlPath]: card("without_skill", [{ id: "D-1", passed: true }]),
    [chunkPath]: card("without_skill", [{ id: "D-1", passed: false }]),
  });
  const { code, out, err } = await audit(["--results", root]);
  assert.equal(code, 1, err);
  assert.match(out, /0 unavailable scorecards/);
  assert.match(out, /1 retained control, 1 passed, 0 failed/);
});

for (const [state, aggregate] of [
  ["missing", undefined],
  ["unreadable", "{PRIVATE"],
  ["non-control", card("with_skill", [])],
] as const) {
  test(`--results reads the referenced chunk when the campaign aggregate is ${state}`, async (t) => {
    const root = tree(t, {
      "campaign.json": JSON.stringify({
        ...campaign,
        runs: [controlPath, chunkPath],
      }),
      [chunkPath]: card("without_skill", [{ id: "D-1", passed: true }]),
    });
    if (aggregate !== undefined)
      writeFileSync(join(root, controlPath), aggregate);
    const { code, out, err } = await audit(["--results", root]);
    assert.equal(code, 1, err);
    if (state !== "non-control") assert.match(out, /1 unavailable scorecard\n/);
    assert.match(out, /1 retained control, 1 passed, 0 failed/);
    assert.doesNotMatch(out + err, /PRIVATE/);

    writeFileSync(
      join(root, chunkPath),
      card("without_skill", [{ id: "D-1", passed: false }]),
    );
    assert.deepEqual(await audit(["--results", root]), {
      code: 1,
      out: out.replace("1 passed, 0 failed", "0 passed, 1 failed"),
      err: "",
    });
  });
}

test("negative: malformed campaign markers never fall back to ordinary results", async (t) => {
  const root = tree(t, { [controlPath]: card("without_skill", []) });
  for (const marker of [
    "{PRIVATE",
    ...[
      { version: 2 },
      { targetRevision: "main" },
      { skills: [...campaignSkills.slice(1), "zealot"] },
      { skills: [...campaignSkills.slice(1), "unknown"] },
      { criteria: [null] },
      { mappings: [{ original: "A" }] },
      { corrections: [{}] },
      { runs: undefined },
      { runs: ["../PRIVATE.scorecard.json"] },
      { runs: ["C:\\PRIVATE.scorecard.json"] },
      { runs: ["/PRIVATE.scorecard.json"] },
    ].map((change) => JSON.stringify({ ...campaign, ...change })),
  ]) {
    writeFileSync(join(root, "campaign.json"), marker);
    assert.deepEqual(
      await audit(["--results", root]),
      {
        code: 2,
        out: "",
        err: "evals audit: malformed campaign.json\n",
      },
      marker,
    );
  }
});

test("--results accepts a campaign at the byte limit and rejects one extra byte as malformed", async (t) => {
  const marker = JSON.stringify({ ...campaign, criteria: ["PRIVATE"] }).padEnd(
    MaxEvidenceBytes,
  );
  const root = tree(t, { "campaign.json": marker });
  const atLimit = await audit(["--results", root]);
  assert.equal(atLimit.code, 1, atLimit.err);
  assert.match(atLimit.out, /1 unavailable scorecard\n/);
  assert.match(atLimit.out, /0\/26 skills verified/);

  writeFileSync(join(root, "campaign.json"), marker + " ");
  assert.deepEqual(await audit(["--results", root]), {
    code: 2,
    out: "",
    err: "evals audit: malformed campaign.json\n",
  });
});

test("--results keeps missing campaign obligations visible when retained evidence is inaccessible", async (t) => {
  const root = tree(t, {
    "campaign.json": JSON.stringify({
      ...campaign,
      runs: [
        "PRIVATE-missing.scorecard.json",
        "bad.scorecard.json",
        controlPath,
      ],
    }),
    "bad.scorecard.json": "{PRIVATE",
    [controlPath]: card("without_skill", [{ id: "D-1", passed: false }]),
  });
  const { code, out, err } = await audit(["--results", root]);
  assert.equal(code, 1);
  assert.match(out, /2 unavailable scorecards/);
  assert.match(out, /1 retained control, 0 passed, 1 failed/);
  assert.match(out, /missing #155 separate change attribution/);
  assert.match(out, /missing #193 cycle evidence for zealot/);
  assert.doesNotMatch(out + err, /PRIVATE/);
});

// Use the runner's actual scorecards, chunk ownership and delivery bindings.
// Only transport is simulated. The grader flags a real pass without proof.
async function publishedControl(
  t: TestContext,
  mode: "disclosure" | "advisory" | "gap" | "first gap" | "codex",
) {
  const root = tree(t, {});
  const control = join(root, "controls/without_skill");
  const dir = join(control, "happy");
  mkdirSync(dir, { recursive: true });
  const provider = mode === "codex" ? "codex" : "claude";
  const { selection } = lane(
    t,
    provider,
    {
      configuration: "without_skill",
      chunkConcurrency: 1,
      subScenarioChunkSize: 1,
      publishGradedCard: realPublisher,
    },
    dir,
  );
  const quote = "- **S1-A:** Verifies sub-scenario 1.";
  const packet = sourcePacket(
    dir,
    largePrompt(2, "without_skill"),
    largeBank(2).replace(quote, quote + "\n- **S1-B:** Reports the result."),
    [
      "%% scenario happy",
      "%% case",
      "### Sub 1",
      "First request.",
      quote,
      "%% case",
      "### Sub 2",
      "Second request.",
      "",
    ].join("\n"),
  );
  const transport = managed((req, spec, index) => {
    let response = "Done.";
    if (req.conversation) {
      if (provider === "claude") {
        const event = JSON.parse(readFileSync(spec.stdin.file, "utf8"));
        const missing =
          mode === "gap"
            ? "Second request."
            : mode === "first gap"
              ? "First request."
              : undefined;
        if (!missing || !event.message.content.includes(missing))
          writeSync(
            req.stdout.fd,
            JSON.stringify({ ...event, isReplay: true }) + "\n",
          );
      }
    } else {
      const first = readFileSync(
        join(spec.cwd, "_eval/bank.md"),
        "utf8",
      ).includes(quote);
      response = cardBody(provider, {
        configuration: "without_skill",
        bank_feedback: {
          unverifiable_assertions:
            first && mode !== "codex"
              ? [
                  JSON.stringify({
                    id: "S1-A",
                    turn: 1,
                    kind: "disclosure",
                    reason: "PRIVATE claim",
                    quote: mode === "advisory" ? "Not delivered" : quote,
                  }),
                ]
              : [],
        },
        assertions: first
          ? [
              {
                id: "S1-A",
                text: "First",
                passed: true,
                evidence: "First response.",
              },
              {
                id: "S1-B",
                text: "Failed",
                passed: false,
                evidence: "PRIVATE failure",
              },
            ]
          : [
              {
                id: "S2-A",
                text: "Second",
                passed: true,
                evidence: "Second response.",
                ...(mode === "advisory" && { invalid: "PRIVATE advisory" }),
              },
            ],
      });
    }
    writeSync(
      req.stdout.fd,
      encodeVendorOutput(req.lane, response, spec.args, index),
    );
  });
  const { err } = await within(
    live(),
    selection,
    packet,
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(err, null, err?.message);
  cpSync(packet, join(control, "packets/happy"), { recursive: true });
  return { root, dir, aggregate: selection.scorecard! };
}

for (const mode of [
  "disclosure",
  "advisory",
  "gap",
  "chunks",
  "stripped",
] as const)
  test(
    "ordinary control audit uses verified outcomes for " + mode,
    async (t) => {
      const { root, dir, aggregate } = await publishedControl(
        t,
        mode === "chunks" || mode === "stripped" ? "disclosure" : mode,
      );
      if (mode === "chunks") {
        assert.equal(readdirSync(join(dir, "chunks")).length, 2);
        unlinkSync(aggregate);
      } else if (mode === "stripped") {
        for (const file of readdirSync(dir))
          if (/\.delivery(-grade)?\.json$/.test(file))
            unlinkSync(join(dir, file));
        unlinkSync(
          join(
            root,
            "controls/without_skill/packets/happy/_eval/subject-input.md",
          ),
        );
      }
      const { code, out, err } = await audit(["--results", root]);
      const lines = out.split("\n");
      const unavailable = mode === "chunks" || mode === "stripped";
      const counts = unavailable
        ? "0 failed, 0 could not be judged, 3 evidence gaps"
        : mode === "gap"
          ? "1 failed, 1 could not be judged, 1 evidence gap"
          : mode === "advisory"
            ? "1 failed, 0 could not be judged"
            : "1 failed, 1 could not be judged";
      const ids =
        unavailable || mode === "gap"
          ? []
          : mode === "advisory"
            ? ["S1-A", "S2-A"]
            : ["S2-A"];
      assert.equal(err, "");
      assert.equal(
        lines[0],
        `${ids.length} of 3 assertions passed without the skill loaded (${counts}).`,
      );
      assert.deepEqual(
        lines.filter((line) => line.startsWith("happy/")),
        ids.map((id) => `happy/${id} (claude)`),
      );
      assert.equal(code, ids.length ? 0 : 1);
      assert.doesNotMatch(
        out,
        /PRIVATE|attempt-|\.delivery|chunk-|S1-B|receipt|binding/,
      );
      if (mode !== "advisory") assert.doesNotMatch(out, /First response|S1-A/);
      if (!ids.length) assert.equal(lines.length, 2);
    },
  );

test("ordinary control audit retains a supported pass beside incomplete delivery", async (t) => {
  const { root } = await publishedControl(t, "first gap");
  const { code, out, err } = await audit(["--results", root]);
  assert.equal(code, 1);
  assert.equal(err, "");
  assert.match(
    out,
    /^1 of 3 assertions passed without the skill loaded \(0 failed, 0 could not be judged, 2 evidence gaps\)\./,
  );
  assert.match(out, /happy\/S2-A \(claude\)/);
  assert.doesNotMatch(out, /PRIVATE|S1-|First response|receipt|binding/);
});

test("negative: staging-verified non-Claude control still leaves evidence gaps in audit --results and campaign coverage", async (t) => {
  const { root, aggregate } = await publishedControl(t, "codex");
  const ordinary = await audit(["--results", root]);
  assert.equal(ordinary.code, 1);
  assert.equal(ordinary.err, "");
  assert.equal(
    ordinary.out,
    "0 of 3 assertions passed without the skill loaded (0 failed, 0 could not be judged, 3 evidence gaps).\n",
  );
  assert.doesNotMatch(ordinary.out, /S1-A|S2-A|First response|Second response/);

  // Also verify campaign mode never credits an unconfirmed non-Claude control.
  const relCard = "controls/without_skill/happy/codex.scorecard.json";
  assert.ok(readFileSync(aggregate).length > 0);
  writeFileSync(
    join(root, "campaign.json"),
    JSON.stringify({ ...campaign, runs: [relCard] }),
  );
  const camp = await audit(["--results", root]);
  assert.equal(camp.code, 1);
  assert.equal(camp.err, "");
  assert.match(
    camp.out,
    /1 retained control, 0 passed, 0 failed, 0 invalid assertions/,
  );
  assert.match(camp.out, /0\/26 skills verified/);
});

for (const sibling of ["pass", "invalid"] as const)
  test(`negative: partial-gap non-Claude control with sibling ${sibling} leaks nothing into audit --results`, async (t) => {
    const root = tree(t, {});
    const control = join(root, "controls/without_skill");
    const dir = join(control, "happy");
    mkdirSync(dir, { recursive: true });
    const { selection } = lane(
      t,
      "codex",
      {
        configuration: "without_skill",
        chunkConcurrency: 1,
        subScenarioChunkSize: 1,
        publishGradedCard: realPublisher,
      },
      dir,
    );
    const quote = "- **S1-A:** Verifies sub-scenario 1.";
    const packet = sourcePacket(
      dir,
      largePrompt(2, "without_skill"),
      largeBank(2),
      [
        "%% scenario happy",
        "%% case",
        "### Sub 1",
        "First request.",
        ...(sibling === "invalid" ? [quote] : []),
        "%% case",
        "### Sub 2",
        "Second request.",
        "",
      ].join("\n"),
    );
    const transport = managed((req, spec, index) => {
      let response = "Done.";
      if (!req.conversation) {
        const first = readFileSync(
          join(spec.cwd, "_eval/bank.md"),
          "utf8",
        ).includes(quote);
        response = cardBody("codex", {
          configuration: "without_skill",
          bank_feedback: {
            unverifiable_assertions:
              first && sibling === "invalid"
                ? [
                    JSON.stringify({
                      id: "S1-A",
                      turn: 1,
                      kind: "disclosure",
                      reason: "PRIVATE claim",
                      quote,
                    }),
                  ]
                : [],
          },
          assertions: first
            ? [
                {
                  id: "S1-A",
                  text: "Verifies sub-scenario 1.",
                  passed: sibling === "pass",
                  evidence: "First response.",
                },
              ]
            : [
                {
                  id: "S2-A",
                  text: "Verifies sub-scenario 2.",
                  passed: true,
                  evidence: "Second response.",
                },
              ],
        });
      }
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(req.lane, response, spec.args, index),
      );
    });
    const { err } = await within(
      live(),
      selection,
      packet,
      plainPrompt,
      0n,
      transport.deps,
    );
    assert.equal(err, null, err?.message);
    cpSync(packet, join(control, "packets/happy"), { recursive: true });

    // Tamper s2's servedDigest and rebind deliveryDigest so s2 produces a hard
    // gap (leaving unconfirmedDelivery undefined) while s1 stays pass/invalid.
    const gradeName = readdirSync(dir).find((name) =>
      name.endsWith(".delivery-grade.json"),
    )!;
    const deliveryName = gradeName.replace(
      ".delivery-grade.json",
      ".delivery.json",
    );
    const delivery = JSON.parse(readFileSync(join(dir, deliveryName), "utf8"));
    delivery.turns.find(
      (turn: { caseId: string }) => turn.caseId === "s2",
    ).servedDigest = "f".repeat(64);
    const deliveryBytes = Buffer.from(JSON.stringify(delivery));
    writeFileSync(join(dir, deliveryName), deliveryBytes);
    const grade = JSON.parse(readFileSync(join(dir, gradeName), "utf8"));
    grade.deliveryDigest = createHash("sha256")
      .update(deliveryBytes)
      .digest("hex");
    writeFileSync(join(dir, gradeName), JSON.stringify(grade));

    const ordinary = await audit(["--results", root]);
    assert.equal(ordinary.code, 1);
    assert.equal(ordinary.err, "");
    assert.equal(
      ordinary.out,
      "0 of 2 assertions passed without the skill loaded (0 failed, 0 could not be judged, 2 evidence gaps).\n",
    );
    assert.doesNotMatch(
      ordinary.out,
      /S1-A|S2-A|First response|Second response|PRIVATE/,
    );

    const relCard = "controls/without_skill/happy/codex.scorecard.json";
    writeFileSync(
      join(root, "campaign.json"),
      JSON.stringify({ ...campaign, runs: [relCard] }),
    );
    const camp = await audit(["--results", root]);
    assert.equal(camp.code, 1);
    assert.equal(camp.err, "");
    assert.match(
      camp.out,
      /1 retained control, 0 passed, 0 failed, 0 invalid assertions/,
    );
    assert.match(camp.out, /0\/26 skills verified/);
  });

test("a copy beside a bound aggregate cannot duplicate control credit", async (t) => {
  const { root, dir, aggregate } = await publishedControl(t, "disclosure");
  const original = await audit(["--results", root]);
  assert.match(original.out, /^1 of 3 assertions passed/);
  cpSync(aggregate, join(dir, "copy.scorecard.json"));
  assert.deepEqual(await audit(["--results", root]), original);
});

test("a malformed modern control cannot publish private parser diagnostics or raw grades", async (t) => {
  const { root, aggregate } = await publishedControl(t, "disclosure");
  const value = JSON.parse(readFileSync(aggregate, "utf8"));
  writeFileSync(
    aggregate,
    JSON.stringify({ ...value, recommendation: "PRIVATE recommendation" }),
  );
  const { code, out, err } = await audit(["--results", root]);
  assert.equal(code, 1);
  assert.equal(out, "");
  assert.doesNotMatch(err, /PRIVATE|attempt-|receipt|binding/);
  assert.match(err, /invalid retained control/);
});

test("negative: malformed modern without_skill non-control cards fail cleanly without leaking private text", async (t) => {
  const sibling = card("without_skill", [{ id: "D-9", passed: true }], "edge");
  for (const [path, malformed] of [
    [
      "controls/without_skill/happy/claude.scorecard.json",
      {
        configuration: "without_skill",
        delivery_version: 1,
        scenario: 42,
        scores: "PRIVATE non-object scores",
        assertions: "PRIVATE malformed assertions",
      },
    ],
    [
      "controls/without_skill/happy/chunks/chunk-01/claude.scorecard.json",
      {
        configuration: "without_skill",
        grading: { model: "PRIVATE grader" },
        provider: "claude",
        scenario: "happy",
        assertions: [
          {
            id: "D-1",
            text: "PRIVATE assertion text",
            passed: "yes",
            evidence: "PRIVATE grader output",
          },
        ],
      },
    ],
  ] as const) {
    const root = tree(t, {
      "controls/without_skill/edge/claude.scorecard.json": sibling,
      [path]: JSON.stringify(malformed),
    });
    const { code, out, err } = await audit(["--results", root]);
    assert.equal(code, 1);
    assert.equal(out, "");
    assert.match(err, /invalid retained control/);
    assert.doesNotMatch(
      err,
      /PRIVATE|delivery_version|grading|scores|assertions/,
    );
  }
});

test("negative: syntactically invalid retained scorecard JSON fails cleanly without leaking path or raw bytes", async (t) => {
  const root = tree(t, {
    "controls/without_skill/edge/claude.scorecard.json": card(
      "without_skill",
      [{ id: "D-9", passed: true }],
      "edge",
    ),
    "controls/without_skill/private-scenario/secret-lane.scorecard.json":
      "PRIVATE_RAW_BYTES {not json",
  });
  const { code, out, err } = await audit(["--results", root]);
  assert.equal(code, 1);
  assert.equal(out, "");
  assert.equal(err, "evals audit: invalid retained scorecard JSON\n");
  assert.doesNotMatch(
    err,
    /PRIVATE|private-scenario|secret-lane|scorecard\.json|Unexpected token/i,
  );
});

test("--results lists only the assertions that passed without the skill", async (t) => {
  const root = tree(t, {
    "happy/claude.scorecard.json": card("with_skill", [
      { id: "D-0", passed: true },
    ]),
    "controls/without_skill/happy/claude.scorecard.json": card(
      "without_skill",
      [
        { id: "D-1", passed: true },
        { id: "D-2", passed: false },
        { id: "D-3", passed: false, invalid: "Never shown." },
      ],
    ),
  });
  const { code, out, err } = await audit(["--results", root]);
  assert.equal(code, 0, err);
  assert.equal(
    out,
    `1 of 3 assertions passed without the skill loaded (1 failed, 1 could not be judged).
Each one is answered by what the subject was shown, or does not measure the skill.

happy/D-1 (claude)
  asserts: Text of D-1.
  grader:  Evidence for D-1.
`,
  );
});

test("--results counts a chunk once when its scenario card exists, and reads it when not", async (t) => {
  const chunk = card("without_skill", [{ id: "D-1", passed: true }]);
  const root = tree(t, {
    "controls/without_skill/happy/claude.scorecard.json": chunk,
    "controls/without_skill/happy/chunks/chunk-01/claude.scorecard.json": chunk,
    "controls/without_skill/edge/chunks/chunk-02/claude.scorecard.json": card(
      "without_skill",
      [{ id: "D-9", passed: true }],
      "edge",
    ),
  });
  const { code, out, err } = await audit(["--results", root]);
  assert.equal(code, 0, err);
  assert.match(out, /^2 of 2 assertions passed/);
  assert.equal(out.match(/happy\/D-1/g)?.length, 1);
  assert.match(out, /edge\/D-9/);
});

test("negative: --results with no without-skill scorecards is an error", async (t) => {
  const root = tree(t, {
    "happy/claude.scorecard.json": card("with_skill", [
      { id: "D-0", passed: true },
    ]),
  });
  const { code, out, err } = await audit(["--results", root]);
  assert.equal(code, 1);
  assert.equal(out, "");
  assert.match(err, /no without_skill scorecards/);
});

test("negative: control characters from a grader are escaped", async (t) => {
  const root = tree(t, {
    "claude.scorecard.json": card("without_skill", [
      { id: "D-1\u001b[2J", passed: true },
    ]),
  });
  const { code, out } = await audit(["--results", root]);
  assert.equal(code, 0);
  assert.ok(!out.includes("\u001b"), out);
  assert.match(out, /\\x1b\[2J/);
});

test("--results reads a scorecard whose evidence is a citation object", async (t) => {
  const root = tree(t, {
    "claude.scorecard.json": JSON.stringify({
      configuration: "without_skill",
      provider: "claude",
      scenario: "happy",
      assertions: [
        {
          id: "D-1",
          text: "Text of D-1.",
          passed: true,
          evidence: { file: "answer.md", quote: "Done\u001b[2J" },
        },
        {
          id: "D-2",
          text: "Text of D-2.",
          passed: false,
          evidence: "Evidence for D-2.",
        },
      ],
    }),
  });
  const { code, out, err } = await audit(["--results", root]);
  assert.equal(code, 0, err);
  assert.equal(
    out,
    `1 of 2 assertions passed without the skill loaded (1 failed, 0 could not be judged).
Each one is answered by what the subject was shown, or does not measure the skill.

happy/D-1 (claude)
  asserts: Text of D-1.
  grader:  {"file":"answer.md","quote":"Done\\u001b[2J"}
`,
  );
});

test("--results reads a scorecard that omits an empty assertion list", async (t) => {
  const root = tree(t, {
    "claude.scorecard.json": JSON.stringify({
      configuration: "without_skill",
      provider: "claude",
      scenario: "happy",
    }),
  });
  const { code, out, err } = await audit(["--results", root]);
  assert.equal(code, 0, err);
  assert.equal(
    out,
    "0 of 0 assertions passed without the skill loaded (0 failed, 0 could not be judged).\n",
  );
});

test("--skill prints the files a case supplies after the message they arrive with", async (t) => {
  const root = tree(t, {
    ".github/evals/skills/demo.md": bank,
    ".github/evals/skills/subjects/demo.md": `%% scenario happy
%% case
### Case number 1
Look at it.
%% file src/one.ts
\`\`\`
export const one = 1;
\`\`\`
%% case
### Case number 2
Look again.
%% case
### Case number 3
Once more.
%% scenario edge
%% case
### Case number 9
Last one.
`,
  });
  const { code, out, err } = await audit([
    "--skill",
    "demo",
    "--repo",
    root,
    "--sub-scenario-chunk-size",
    "2",
  ]);
  assert.equal(code, 0, err);
  assert.deepEqual(
    out
      .split(/^===== /m)
      .slice(1)
      .map((block) => block.split("\n")[0]),
    [
      "happy, case 1",
      "happy, case 1, file src/one.ts",
      "happy, case 2",
      "happy, case 3",
      "edge, case 1",
    ],
  );
  assert.match(out, /export const one = 1;/);
});

test("terminalText fast path preserves ASCII, CRLF normalization, astral Unicode, and escapes lone C1/raw bytes", async (t) => {
  // U+10080 encodes as surrogate pair 0xD800 0xDC80; must NOT be mangled as raw byte 0x80.
  const astral = "\u{10080}";
  const rawC1 = Buffer.from([0x9b]);
  const root = tree(t, {
    ".github/evals/skills/subjects/demo.md": `%% scenario happy\r\n%% case\r\nASCII — ${astral} ok\r\n`,
    ".github/evals/skills/demo.md":
      "# Demo bank\r\n\r\n## happy\r\n\r\n```\r\n" +
      `ASCII — ${astral} ok\r\n` +
      "```\r\n\r\nAssertions:\r\n\r\n- **D-1:** [must] Ok.\r\n",
  });
  const { code, out, err } = await audit(["--skill", "demo", "--repo", root]);
  assert.equal(code, 0, err);
  assert.ok(out.includes(`ASCII — ${astral} ok`), out);
  assert.ok(!out.includes("\r"), out);

  // Raw invalid byte 0x9b in a message must be escaped as \x9b, not emitted raw.
  const rawRoot = tree(t, { ".github/evals/skills/demo.md": "## happy\n" });
  const subjectFile = join(
    rawRoot,
    ".github",
    "evals",
    "skills",
    "subjects",
    "demo.md",
  );
  mkdirSync(dirname(subjectFile), { recursive: true });
  writeFileSync(
    subjectFile,
    Buffer.concat([
      Buffer.from("%% scenario happy\n%% case\nraw "),
      rawC1,
      Buffer.from(" end\n"),
    ]),
  );
  const rawRes = await audit(["--skill", "demo", "--repo", rawRoot]);
  assert.equal(rawRes.code, 0, rawRes.err);
  assert.match(rawRes.out, /raw \\x9b end/);
});
