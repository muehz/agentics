import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash, randomUUID } from "node:crypto";
import {
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { validateProgressLine } from "../../progress/validate.ts";
import {
  pairWorkspace,
  passesWithPairs,
  readTerminal,
  TerminalFile,
  type TerminalRecord,
  type WorkspacePair,
} from "../../runs/terminal.ts";
import { isolatedGitEnv } from "../../workspace/git.ts";
import {
  assertWorkspaceRun,
  companionHarness,
  resealTerminal,
  workspaceHarness,
} from "./testing/workspace.ts";
import { run } from "./workspace.ts";

test("mixed POSIX policy with fake providers runs both cases in a distinct disposable repo per lane", async (t) => {
  const h = workspaceHarness(t);
  const exit = await run(
    [...h.argv, "--claude", "claude-test", "--progress", "-"],
    h.io,
    h.deps,
  );
  assert.equal(exit, 0, h.io.stderrText + h.io.stdoutText);
  assert.notEqual(
    assertWorkspaceRun(h, "claude"),
    assertWorkspaceRun(h, "codex"),
  );
  assert.match(h.io.stdoutText, /workspace smoke/i);
  assert.match(h.io.stdoutText, /evals\/workspace\/git.md/);
  assert.match(h.io.stdoutText, /## smoke/);
  const end = JSON.parse(h.io.stderrText.trim().split("\n").at(-1)!);
  assert.equal(end.event, "run.end");
  assert.equal(end.outcome, "ok");
  assert.equal(end.exit, 0);
  assert.ok(h.io.stdoutText.includes(h.out));
  assert.match(h.io.stdoutText, /claude: ok.*\ncodex: ok/);
});

test("overclaiming a failed check withholds that grade and preserves its successful sibling in progress", async (t) => {
  const h = workspaceHarness(t, { overclaim: "claude" });
  const exit = await run(
    [...h.argv, "--claude", "claude-test", "--progress", "-"],
    h.io,
    h.deps,
  );
  assert.equal(exit, 1, h.io.stdoutText);
  assert.match(
    h.io.stdoutText,
    /claude: failed: .*B2.*file-exists[\s\S]*codex: ok/,
  );
  assert.equal(existsSync(join(h.laneDir, "claude.scorecard.json")), false);
  assert.ok(existsSync(join(h.laneDir, "claude.failure.json")));
  const checks = JSON.parse(
    readFileSync(join(h.laneDir, "claude.workspace.checks.json"), "utf8"),
  );
  assert.equal(checks[1].id, "B2");
  assert.equal(checks[1].passed, false);
  assert.equal(
    existsSync(
      dirname(
        h.requests.find(({ req }) => req.lane === "claude")!.req
          .workingDirectory!,
      ),
    ),
    false,
  );
  assert.deepEqual(
    JSON.parse(readFileSync(join(h.out, "workspace-smoke.json"), "utf8"))
      .providers,
    ["claude", "codex"],
  );
  assertWorkspaceRun(h);
  const events = h.io.stderrText
    .trim()
    .split("\n")
    .map((line) => {
      assert.deepEqual(validateProgressLine(line), []);
      const event = JSON.parse(line);
      assert.equal(event.run, "workspace");
      return event;
    });
  assert.deepEqual(
    events.map((e) => e.event),
    [
      "run.start",
      "lane.start",
      "lane.start",
      "lane.end",
      "lane.end",
      "run.end",
    ],
  );
  assert.deepEqual(events[0].scenarios, ["smoke"]);
  assert.deepEqual(events[0].configurations, ["with_skill"]);
  assert.deepEqual(events[0].lanes, [
    { lane: "claude", model: "claude-test" },
    { lane: "codex", model: "codex-test" },
  ]);
  for (const lane of events.slice(1, -1)) {
    assert.equal(lane.configuration, "with_skill");
    assert.equal(lane.scenario, "smoke");
  }
  assert.deepEqual(
    events
      .slice(3, 5)
      .map((e) => [e.lane, e.outcome])
      .sort(),
    [
      ["claude", "grader"],
      ["codex", "ok"],
    ],
  );
  assert.equal(events.at(-1).exit, 1);
  assert.equal(events.at(-1).outcome, "grader");
  assert.equal(events.at(-1).failureKind, "grader");
});

test("progress inside the output root outside both packet and lane directories is refused without changing the run", async (t) => {
  const h = workspaceHarness(t);
  const target = join(h.out, "events.jsonl");
  assert.equal(
    await run([...h.argv, "--progress", target], h.io, h.deps),
    0,
    h.io.stdoutText,
  );
  assert.equal(existsSync(target), false);
  assert.match(
    h.io.stderrText,
    /evals workspace: progress: file is one of the run's directories/,
  );
  assertWorkspaceRun(h);
});

for (const reason of ["cancel", "timeout"])
  test(
    reason +
      " after the subject prevents grading and releases the disposable repo",
    async (t) => {
      const h = workspaceHarness(t);
      const controller = new AbortController();
      h.io.signal = controller.signal;
      let now = 0;
      const transport = h.deps.transport!;
      const exit = await run([...h.argv, "--timeout", "1m"], h.io, {
        ...h.deps,
        now: () => now,
        transport: async (req) => {
          const result = await transport(req);
          if (reason === "cancel") controller.abort();
          else now = 60_001;
          return result;
        },
      });
      assert.equal(exit, 1, h.io.stdoutText);
      assert.match(
        h.io.stdoutText,
        reason === "cancel" ? /cancel/ : /timed out after 1m/,
      );
      assert.equal(h.requests.length, 1);
      assert.equal(
        existsSync(dirname(h.requests[0]!.req.workingDirectory!)),
        false,
      );
      assert.equal(existsSync(join(h.laneDir, "codex.scorecard.json")), false);
    },
  );

test("preflight refuses an unsupported mixed request before transport, results or progress", async (t) => {
  const h = workspaceHarness(t);
  let calls = 0;
  const progress = join(h.scratch, "progress.jsonl");
  const exit = await run(
    [...h.argv, "--copilot", "copilot-test", "--progress", progress],
    h.io,
    {
      ...h.deps,
      transport: async () => {
        calls++;
        throw new Error("unexpected provider");
      },
    },
  );
  assert.equal(calls, 0);
  assert.equal(exit, 2);
  assert.match(h.io.stderrText, /copilot/);
  assert.equal(existsSync(h.out), false);
  assert.equal(existsSync(progress), false);
});

type Companion = ReturnType<typeof companionHarness>;
type Finalized = Extract<WorkspacePair, { status: "finalized" }>;

const terminalAt = async (root: string): Promise<TerminalRecord> => {
  const stored = await readTerminal(root);
  assert.ok(stored, "no terminal record");
  return stored.record;
};
const finalized = (pair: WorkspacePair): Finalized => {
  assert.equal(pair.status, "finalized", JSON.stringify(pair));
  return pair as Finalized;
};
const refused = (pair: WorkspacePair, reason: string) =>
  assert.deepEqual(pair, { status: "refused", reason });
const withPair = async (
  h: Companion,
  options: Parameters<Companion["run"]>[0] = {},
) => ({
  current: await h.run(options),
  control: await h.run({ ...options, control: true }),
});

test("two production runs form a qualified pair in either completion order", async (t) => {
  const h = companionHarness(t);
  const early = "2026-02-03T04:05:06.007Z";
  const late = "2026-02-03T04:05:06.008Z";
  for (const [first, second] of [
    [early, late],
    [late, early],
  ] as const) {
    const current = await h.run({ completedAt: first });
    const control = await h.run({ control: true, completedAt: second });
    for (const { exit, io, requests } of [current, control]) {
      assert.equal(exit, 0, io.stderrText + io.stdoutText);
      assert.doesNotMatch(io.stdoutText, /workspace smoke/i);
      // One subject turn and one grader call, and no other provider call.
      assert.equal(requests.length, 2);
    }
    const pair = finalized(
      await pairWorkspace(current.out, control.out, "claude"),
    );
    assert.equal(pair.qualified, true);
    assert.equal(pair.result, "passed");
    assert.deepEqual(pair.gaps, []);
    assert.equal(pair.completedAt, late);
    for (const [side, root, completedAt] of [
      [pair.withSkill, current.out, first],
      [pair.withoutSkill, control.out, second],
    ] as const) {
      const record = await terminalAt(root);
      const lane = record.lanes[0]!;
      assert.match(record.attempt, /^workspace-[0-9a-f-]{36}$/);
      assert.deepEqual(side, {
        attempt: record.attempt,
        run: lane.run,
        laneAttempt: lane.attempt,
        completedAt,
        terminalDigest: hash("sha256", readFileSync(join(root, TerminalFile))),
        inventoryDigest: record.inventory.digest,
        action: { passed: 1, failed: 0 },
        other: { passed: 1, failed: 0 },
      });
    }
    assert.notEqual(pair.withSkill.attempt, pair.withoutSkill.attempt);
    assert.notEqual(pair.withSkill.laneAttempt, pair.withoutSkill.laneAttempt);
  }
});

test("a graded run records a graded observation, a bound subject delivery and every applicable fact", async (t) => {
  const h = companionHarness(t);
  const { out, laneDir, io } = await h.run();
  const record = await terminalAt(out);
  const lane = record.lanes[0]!;
  const read = (path: string) =>
    JSON.parse(readFileSync(join(out, path), "utf8"));
  const delivery = read(lane.delivery!.path);
  const observed = read(lane.observation!.path);
  assert.equal(record.kind, "graded");
  assert.equal(record.outcome, "complete");
  assert.equal(lane.outcome, "complete");
  assert.equal(lane.configuration, "with_skill");
  assert.equal(delivery.kind, "subject");
  assert.equal(delivery.inputDigest, undefined);
  assert.equal(delivery.workspaceDigest, lane.observation!.digest);
  assert.equal(observed.observation.kind, "graded");
  assert.equal(lane.observation!.kind, "graded");
  assert.equal(lane.baseCommit, observed.base_commit);
  assert.equal(read("draft/claude.scorecard.json").delivery_version, 1);
  assert.ok(lane.grade);

  const { metadata } = record;
  assert.equal(metadata.skill.name, "git");
  assert.match(metadata.skill.digest, /[0-9a-f]{64}/);
  // The synthetic checkout is no Git repository, so its commit is unreadable.
  assert.deepEqual(metadata.skill.source, {
    kind: "worktree",
    ref: "none",
    commit: "unknown",
    dirty: "unknown",
  });
  for (const key of [
    "control",
    "scenarioSubset",
    "controlsSkipped",
    "subScenarioChunkSize",
    "imageDigest",
    "agxDigest",
  ] as const)
    assert.equal(metadata[key], "none", key);
  assert.match(metadata.fixtureDigest, /^[0-9a-f]{64}$/);
  assert.deepEqual(metadata.scenarios, ["draft"]);
  assert.equal(metadata.packets.length, 1);
  const packet = metadata.packets[0]!;
  assert.equal(packet.subjectInputDigest, "none");
  assert.equal(
    packet.promptDigest,
    hash("sha256", readFileSync(join(out, "packets/draft/prompt.md"))),
  );
  assert.ok(packet.identity !== "unknown" && packet.identity.bank);
  assert.deepEqual(metadata.cliVersions, [
    { provider: "claude", versions: "unknown" },
  ]);
  assert.match(metadata.engine.contentDigest, /^[0-9a-f]{64}$/);

  // The packet pin keeps its shape for the readers that already use it.
  assert.equal(read("workspace-smoke.json").kind, "workspace-smoke");
  assert.match(io.stdoutText, /^Workspace companion .*## draft -> /);
  assert.ok(existsSync(join(laneDir, "claude.workspace.checks.json")));
});

test("a skill digest that cannot be read is unknown, not none", async (t) => {
  const h = companionHarness(t);
  const env = isolatedGitEnv({
    rootDir: h.repo,
    homeDir: h.scratch,
    gitConfigPath: "",
    systemConfigPath: "",
  });
  for (const args of [
    ["init", "--quiet", "--initial-branch=main"],
    ["add", "--all"],
    ["commit", "--quiet", "--message=fixture"],
  ])
    execFileSync(
      "git",
      ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args],
      { cwd: h.repo, env },
    );
  const before = (await terminalAt((await h.run()).out)).metadata.skill;
  assert.match(before.source.commit, /^[0-9a-f]{40}$/);
  assert.equal(before.source.dirty, false);

  rmSync(join(h.repo, ".github/evals/skills/git.md"));
  const { exit, out } = await h.run();
  assert.equal(exit, 0);
  const { metadata } = await terminalAt(out);
  assert.equal(metadata.skill.digest, "unknown");
  // An unknown digest cannot show that the checkout differs from its commit.
  assert.equal(metadata.skill.source.commit, before.source.commit);
  assert.equal(metadata.skill.source.dirty, "unknown");
  assert.equal(metadata.packets[0]!.subjectInputDigest, "none");
});

test("negative: check-only headings and decided files without a subject action stay smoke", async (t) => {
  const h = companionHarness(t);
  for (const scenario of ["checked", "unobserved"]) {
    const { exit, io, out, laneDir } = await h.run({ scenario });
    assert.equal(exit, 0, io.stderrText);
    assert.equal(
      io.stdoutText,
      `Workspace smoke .github/evals/workspace/git.md ## ${scenario} -> ${out}\nclaude: ok\n`,
    );
    const record = await terminalAt(out);
    const lane = record.lanes[0]!;
    assert.equal(record.kind, "smoke", scenario);
    assert.equal(lane.delivery!.kind, "workspace-smoke");
    assert.equal(lane.observation!.kind, "smoke");
    const card = JSON.parse(
      readFileSync(join(laneDir, "claude.scorecard.json"), "utf8"),
    );
    assert.equal(card.delivery_version, undefined);
  }
});

test("negative: each unusable pair is refused with its own reason", async (t) => {
  const h = companionHarness(t);
  const { current, control } = await withPair(h);
  const pair = (left: string, right: string, lane = "claude") =>
    pairWorkspace(left, right, lane);

  refused(
    await pair(current.out, join(h.scratch, "absent")),
    "control-missing",
  );
  refused(
    await pair(join(h.scratch, "absent"), control.out),
    "with-skill-missing",
  );
  refused(await pair(current.out, control.out, "codex"), "lane-missing");
  refused(await pair(current.out, (await h.run()).out), "same-configuration");
  refused(await pair(control.out, current.out), "swapped-configuration");

  for (const [side, scenario] of [
    [current, "checked"],
    [control, "checked"],
  ] as const) {
    const smoke = await h.run({ scenario, control: side === control });
    refused(
      side === control
        ? await pair(current.out, smoke.out)
        : await pair(smoke.out, control.out),
      "smoke-evidence",
    );
  }

  const original = readFileSync(join(h.repo, h.bankPath), "utf8");
  writeFileSync(join(h.repo, h.bankPath), original + "\nA later note.\n");
  const rebanked = await h.run({ control: true });
  assert.equal(rebanked.exit, 0, rebanked.io.stderrText);
  refused(await pair(current.out, rebanked.out), "bank-mismatch");
  writeFileSync(join(h.repo, h.bankPath), original);
  refused(
    await pair(
      current.out,
      (await h.run({ scenario: "disclosed", control: true })).out,
    ),
    "scenario-mismatch",
  );
  writeFileSync(join(h.repo, "skills/git/SKILL.md"), "# Edited target\n");
  refused(
    await pair(current.out, (await h.run({ control: true })).out),
    "skill-mismatch",
  );
});

test("negative: an interrupted or failed selected lane is refused, and a failed sibling is not", async (t) => {
  const h = companionHarness(t);
  const { current } = await withPair(h);
  const stop = new AbortController();
  const interrupted = await h.run({
    control: true,
    signal: stop.signal,
    subject: () => stop.abort(),
  });
  assert.equal(interrupted.exit, 1);
  assert.equal((await terminalAt(interrupted.out)).outcome, "interrupted");
  refused(
    await pairWorkspace(current.out, interrupted.out, "claude"),
    "attempt-interrupted",
  );
  const failed = await h.run({
    control: true,
    subject: () => {
      throw new Error("synthetic subject failure");
    },
  });
  assert.equal(failed.exit, 1);
  refused(
    await pairWorkspace(current.out, failed.out, "claude"),
    "attempt-incomplete",
  );

  const lanes = ["claude", "codex"] as const;
  const subject = (dir: string, req: { lane: string }) => {
    if (req.lane === "codex") throw new Error("synthetic subject failure");
    writeFileSync(join(dir, "plan.md"), "Plan\n");
  };
  const mixed = await withPair(h, { lanes, subject });
  assert.equal(mixed.current.exit, 1);
  const record = await terminalAt(mixed.current.out);
  assert.equal(record.outcome, "incomplete");
  assert.deepEqual(
    record.lanes.map(({ lane, outcome }) => [lane, outcome]),
    [
      ["claude", "complete"],
      ["codex", "incomplete"],
    ],
  );
  const pair = await pairWorkspace(
    mixed.current.out,
    mixed.control.out,
    "claude",
  );
  assert.equal(finalized(pair).qualified, true);
});

test("negative: changed evidence is refused even when the record is recomputed", async (t) => {
  const h = companionHarness(t);
  const lane = async (root: string) => (await terminalAt(root)).lanes[0]!;
  const edit = (
    root: string,
    path: string,
    change: (text: string) => string,
  ) => {
    const file = join(root, path);
    const before = readFileSync(file, "utf8");
    const after = change(before);
    assert.notEqual(after, before);
    writeFileSync(file, after);
  };
  const fresh = () => withPair(h);

  for (const pick of ["scorecard", "observation"] as const) {
    const { current, control } = await fresh();
    edit(current.out, (await lane(current.out))[pick]!.path, (s) => s + "\n");
    refused(
      await pairWorkspace(current.out, control.out, "claude"),
      "inventory-changed",
    );
    resealTerminal(current.out);
    refused(
      await pairWorkspace(current.out, control.out, "claude"),
      pick === "scorecard" ? "grade-card-mismatch" : "observation-mismatch",
    );
  }

  const { current, control } = await fresh();
  for (const [change, reason] of [
    [
      (r: TerminalRecord) => (r.lanes[0]!.attempt = `attempt-${randomUUID()}`),
      "attempt-mismatch",
    ],
    [
      (r: TerminalRecord) => (r.lanes[0]!.gradingMethod = "other"),
      "lane-mismatch",
    ],
    [
      (r: TerminalRecord) => (r.metadata.fixtureDigest = "0".repeat(64)),
      "fixture-mismatch",
    ],
    [
      (r: TerminalRecord) => (r.metadata.fixtureDigest = "unknown"),
      "fixture-mismatch",
    ],
  ] as const) {
    const saved = readFileSync(join(control.out, TerminalFile));
    resealTerminal(control.out, change);
    refused(await pairWorkspace(current.out, control.out, "claude"), reason);
    writeFileSync(join(control.out, TerminalFile), saved);
  }
  const { attempt } = await terminalAt(current.out);
  resealTerminal(control.out, (r) => (r.attempt = attempt));
  refused(
    await pairWorkspace(current.out, control.out, "claude"),
    "same-attempt",
  );
});

test("negative: offline hook evidence is refused", async (t) => {
  const h = companionHarness(t);
  const { current, control } = await withPair(h, { scenario: "checked" });
  for (const { out } of [current, control]) {
    const { observation } = (await terminalAt(out)).lanes[0]!;
    const file = join(out, observation!.path);
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(
        '"kind": "smoke"',
        '"kind": "offline-hooks"',
      ),
    );
    resealTerminal(out, (record) => {
      record.lanes[0]!.observation!.kind = "offline-hooks";
    });
  }
  refused(
    await pairWorkspace(current.out, control.out, "claude"),
    "offline-evidence",
  );
});

test("an unconfirmed Codex pair is final but cannot qualify", async (t) => {
  const h = companionHarness(t);
  const { current, control } = await withPair(h, { lanes: ["codex"] });
  assert.equal(current.exit, 0, current.io.stderrText + current.io.stdoutText);
  assert.equal((await terminalAt(current.out)).lanes[0]!.outcome, "complete");
  const pair = finalized(
    await pairWorkspace(current.out, control.out, "codex"),
  );
  assert.equal(pair.qualified, false);
  assert.equal(pair.result, "gap");
  assert.deepEqual(
    pair.gaps.map(({ configuration, kind }) => [configuration, kind]),
    [
      ["with_skill", "delivery-unconfirmed"],
      ["without_skill", "delivery-unconfirmed"],
    ],
  );
  assert.deepEqual(pair.withSkill.action, { passed: 1, failed: 0 });
});

test("a failed action keeps its own score and blocks overall success, and a failed control does not", async (t) => {
  const h = companionHarness(t);
  const idle = () => {};
  const current = await h.run({ subject: idle });
  const control = await h.run({ control: true });
  assert.equal(current.exit, 0, current.io.stdoutText);
  const pair = finalized(
    await pairWorkspace(current.out, control.out, "claude"),
  );
  assert.equal(pair.qualified, true);
  assert.equal(pair.result, "failed");
  assert.deepEqual(pair.withSkill.action, { passed: 0, failed: 1 });
  assert.deepEqual(pair.withSkill.other, { passed: 1, failed: 0 });
  assert.deepEqual(pair.withoutSkill.action, { passed: 1, failed: 0 });
  assert.equal(passesWithPairs(true, [pair]), false);

  const passing = await h.run();
  const failing = await h.run({ control: true, subject: idle });
  const kept = finalized(
    await pairWorkspace(passing.out, failing.out, "claude"),
  );
  assert.equal(kept.qualified, true);
  assert.equal(kept.result, "passed");
  assert.deepEqual(kept.withoutSkill.action, { passed: 0, failed: 1 });
  assert.equal(passesWithPairs(true, [kept]), true);
  assert.equal(passesWithPairs(false, [kept]), false);
  assert.equal(passesWithPairs(true, [kept, pair]), false);
  assert.equal(
    passesWithPairs(true, [{ status: "refused", reason: "control-missing" }]),
    false,
  );
});

test("a confirmed invalid assertion leaves a finalized pair that does not pass", async (t) => {
  const h = companionHarness(t);
  const feedback = [
    JSON.stringify({
      id: "A2",
      kind: "disclosure",
      turn: 1,
      quote: "- **A2:** The reply names the file it wrote.",
      reason: "The message states the answer.",
    }),
  ];
  const current = await h.run({
    scenario: "disclosed",
    feedback,
    completedAt: "2026-02-03T04:05:06.008Z",
  });
  const control = await h.run({ scenario: "disclosed", control: true });
  const pair = finalized(
    await pairWorkspace(current.out, control.out, "claude"),
  );
  assert.equal(pair.qualified, false);
  assert.equal(pair.result, "gap");
  assert.equal(pair.completedAt, "2026-02-03T04:05:06.789Z");
  assert.match(pair.withSkill.laneAttempt, /^attempt-/);
  assert.match(pair.withoutSkill.laneAttempt, /^attempt-/);
  assert.deepEqual(
    pair.gaps.map(({ configuration, kind, assertion }) => [
      configuration,
      kind,
      assertion,
    ]),
    [["with_skill", "assertion-invalid", "A2"]],
  );
  assert.deepEqual(pair.withSkill.other, { passed: 0, failed: 0 });
});

test("a complete lane without its grade binding is a finalized pair with gaps", async (t) => {
  const h = companionHarness(t);
  const { current, control } = await withPair(h);
  const { grade } = (await terminalAt(current.out)).lanes[0]!;
  rmSync(join(current.out, grade!.path));
  resealTerminal(current.out);
  const pair = finalized(
    await pairWorkspace(current.out, control.out, "claude"),
  );
  assert.equal(pair.qualified, false);
  assert.equal(pair.result, "gap");
  assert.ok(
    pair.gaps.every(({ configuration }) => configuration === "with_skill"),
  );
  assert.deepEqual(
    pair.gaps.map(({ kind, assertion }) => [kind, assertion]),
    [
      ["assertion-gap", "A1"],
      ["assertion-gap", "A2"],
    ],
  );

  rmSync(join(current.laneDir, "claude.scorecard.json"));
  resealTerminal(current.out, (record) => {
    record.lanes[0]!.gradingMethod = "unknown";
  });
  refused(
    await pairWorkspace(current.out, control.out, "claude"),
    "evidence-missing",
  );
});

/** Rewrites one lane's evidence with every binding between its files intact. */
async function rechain(
  root: string,
  edit: Partial<
    Record<"observation" | "delivery" | "scorecard", (value: any) => void>
  >,
  seal?: (record: TerminalRecord) => void,
) {
  const lane = (await terminalAt(root)).lanes[0]!;
  const rewrite = (
    key: "observation" | "delivery" | "scorecard" | "grade",
    change: (value: any) => void,
  ) => {
    const file = join(root, lane[key]!.path);
    const value = JSON.parse(readFileSync(file, "utf8"));
    change(value);
    const text = JSON.stringify(value);
    writeFileSync(file, text);
    return hash("sha256", text);
  };
  const workspaceDigest = rewrite(
    "observation",
    edit.observation ?? (() => {}),
  );
  const deliveryDigest = rewrite("delivery", (value) => {
    value.workspaceDigest = workspaceDigest;
    edit.delivery?.(value);
  });
  const scorecardDigest = rewrite("scorecard", edit.scorecard ?? (() => {}));
  rewrite("grade", (value) =>
    Object.assign(value, { deliveryDigest, scorecardDigest }),
  );
  resealTerminal(root, seal);
}

test("negative: consistently rewritten evidence is still refused when it cannot match", async (t) => {
  const h = companionHarness(t);
  const fresh = await withPair(h);
  await rechain(fresh.control.out, {});
  finalized(
    await pairWorkspace(fresh.current.out, fresh.control.out, "claude"),
  );

  await rechain(
    fresh.control.out,
    { observation: (value) => (value.base_commit = "f".repeat(40)) },
    (record) => (record.lanes[0]!.baseCommit = "f".repeat(40)),
  );
  refused(
    await pairWorkspace(fresh.current.out, fresh.control.out, "claude"),
    "base-commit-mismatch",
  );

  const { current, control } = await withPair(h);
  await rechain(current.out, {
    scorecard: (value) => (value.assertions[0].passed = false),
  });
  refused(
    await pairWorkspace(current.out, control.out, "claude"),
    "observation-mismatch",
  );
  resealTerminal(current.out, (record) => {
    record.kind = "cycle";
    record.metadata.fixtureDigest = "none";
    Object.assign(record.lanes[0]!, { outcome: "none", baseCommit: "none" });
  });
  refused(
    await pairWorkspace(current.out, control.out, "claude"),
    "not-workspace",
  );
});

test("negative: a pair needs one known skill, and two unknown values never match", async (t) => {
  const h = companionHarness(t);
  const { current, control } = await withPair(h);
  const pair = () => pairWorkspace(current.out, control.out, "claude");
  finalized(await pair());
  const { asset } = (await terminalAt(control.out)).metadata.skill;
  resealTerminal(control.out, ({ metadata }) => {
    metadata.skill.asset = "skills/other/SKILL.md";
  });
  refused(await pair(), "skill-mismatch");
  resealTerminal(control.out, ({ metadata }) => {
    metadata.skill.asset = asset;
  });
  finalized(await pair());

  for (const [edit, reason] of [
    [
      ({ metadata }: TerminalRecord) => (metadata.fixtureDigest = "unknown"),
      "fixture-mismatch",
    ],
    [
      ({ metadata }: TerminalRecord) => (metadata.skill.digest = "unknown"),
      "skill-mismatch",
    ],
  ] as const) {
    for (const { out } of [current, control]) resealTerminal(out, edit);
    refused(await pair(), reason);
  }
});

test("negative: two commands cannot pair one lane attempt", async (t) => {
  const h = companionHarness(t);
  const { current, control } = await withPair(h);
  const shared = (await terminalAt(current.out)).lanes[0]!.attempt!;
  const own = (await terminalAt(control.out)).lanes[0]!.attempt!;
  await rechain(control.out, {
    observation: (value) => (value.observation.attempt = shared),
    delivery: (value) => (value.attempt = shared),
  });
  for (const name of readdirSync(control.laneDir))
    if (name.includes(own))
      renameSync(
        join(control.laneDir, name),
        join(control.laneDir, name.replace(own, shared)),
      );
  const stem = join(control.laneDir, "claude." + shared);
  const grade = JSON.parse(readFileSync(stem + ".delivery-grade.json", "utf8"));
  writeFileSync(
    stem + ".delivery-grade.json",
    JSON.stringify({ ...grade, attempt: shared }),
  );
  const file = join(control.out, TerminalFile);
  writeFileSync(file, readFileSync(file, "utf8").replaceAll(own, shared));
  resealTerminal(control.out, ({ inventory }) =>
    inventory.files.sort((a, b) => (a.path < b.path ? -1 : 1)),
  );
  refused(
    await pairWorkspace(current.out, control.out, "claude"),
    "same-attempt",
  );
});

test("a lane that fails before its first turn keeps the runner's identity", async (t) => {
  const h = companionHarness(t);
  const { exit, out } = await h.run({
    deps: {
      transport: async () => {
        throw new Error("synthetic launch failure");
      },
    },
  });
  assert.equal(exit, 1);
  const { lanes, outcome } = await terminalAt(out);
  assert.equal(outcome, "incomplete");
  const lane = lanes[0]!;
  assert.equal(lane.identity, "missing");
  assert.match(lane.run!, /^run-/);
  assert.match(lane.attempt!, /^attempt-/);
  assert.equal(lane.delivery, null);
  assert.equal(lane.observation, null);
  assert.equal(lane.baseCommit, "unknown");
  assert.equal(lane.outcome, "incomplete");
});

test("negative: a failed terminal write is reported, leaves no record and exits 1", async (t) => {
  const h = companionHarness(t);
  const { exit, io, out } = await h.run({
    deps: {
      terminalPublication: {
        link: () => {
          throw new Error("synthetic link failure");
        },
      },
    },
  });
  assert.equal(exit, 1);
  assert.match(
    io.stderrText,
    /evals workspace: publish terminal\.json: .*synthetic link failure/,
  );
  assert.equal(
    readdirSync(out).some((name) => name.includes("terminal")),
    false,
  );
});

test("the smoke bank with two cases still records one diagnostic attempt per lane", async (t: TestContext) => {
  const h = workspaceHarness(t);
  assert.equal(
    await run([...h.argv, "--claude", "claude-test"], h.io, h.deps),
    0,
  );
  const record = await terminalAt(h.out);
  assert.equal(record.kind, "smoke");
  assert.deepEqual(
    record.lanes.map(({ lane, outcome, delivery }) => [
      lane,
      outcome,
      delivery?.kind,
    ]),
    [
      ["claude", "complete", "workspace-smoke"],
      ["codex", "complete", "workspace-smoke"],
    ],
  );
});
