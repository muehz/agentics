import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { validateProgressLine } from "../../progress/validate.ts";
import { assertWorkspaceRun, workspaceHarness } from "./testing/workspace.ts";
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
