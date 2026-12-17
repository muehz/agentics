import assert from "node:assert/strict";
import { test } from "node:test";
import { laneEnd, laneStart, runEnd, runStart } from "./events.ts";
import { formatCycleMilestone, formatTtyStatusLine } from "./tty.ts";

test("formatTtyStatusLine renders single-configuration and paired cycle lane lines", () => {
  const start = laneStart({
    scenario: "happy",
    configuration: "with_skill",
    lane: "claude",
    model: "claude-haiku-5-5",
  });
  assert.equal(
    formatTtyStatusLine(start, false),
    "[happy] claude/claude-haiku-5-5: started\n",
  );
  assert.equal(
    formatTtyStatusLine(start, true),
    "[with_skill/happy] claude/claude-haiku-5-5: started\n",
  );

  const okEnd = laneEnd({
    scenario: "edge",
    configuration: "old_skill",
    lane: "codex",
    model: "gpt-6-luna",
    outcome: "ok",
    durationMs: 12_340,
  });
  assert.equal(
    formatTtyStatusLine(okEnd, false),
    "[edge] codex/gpt-6-luna: ok (12.3s)\n",
  );
  assert.equal(
    formatTtyStatusLine(okEnd, true),
    "[old_skill/edge] codex/gpt-6-luna: ok (12.3s)\n",
  );
});

test("formatTtyStatusLine distinguishes failure class and kind, trigger attempts, and escapes control chars", () => {
  const transport = laneEnd({
    scenario: "adversarial",
    configuration: "with_skill",
    lane: "claude",
    model: "m\x1b[31m",
    outcome: "transport",
    failureKind: "transport",
    durationMs: 500,
  });
  assert.equal(
    formatTtyStatusLine(transport, false),
    "[adversarial] claude/m\\x1b[31m: transport (0.5s)\n",
  );

  const incompleteRead = laneEnd({
    scenario: "routing_boundary",
    configuration: "with_skill",
    lane: "codex",
    model: "gpt-6-luna",
    outcome: "grader",
    failureKind: "incomplete_read",
    durationMs: 2_000,
  });
  assert.equal(
    formatTtyStatusLine(incompleteRead, false),
    "[routing_boundary] codex/gpt-6-luna: grader (incomplete_read) (2.0s)\n",
  );

  const triggerStart = laneStart({
    scenario: "d01",
    configuration: "trigger",
    lane: "claude",
    model: "m",
    attempt: 2,
  });
  assert.equal(
    formatTtyStatusLine(triggerStart, false),
    "[d01 #2] claude/m: started\n",
  );
});

test("formatTtyStatusLine returns null for non-lane events", () => {
  assert.equal(
    formatTtyStatusLine(
      runStart({
        scenarios: ["happy"],
        configurations: ["with_skill"],
        lanes: [{ lane: "claude", model: "m" }],
      }),
      false,
    ),
    null,
  );
  assert.equal(
    formatTtyStatusLine(
      runEnd({ outcome: "ok", durationMs: 10, exit: 0 }),
      false,
    ),
    null,
  );
});

test("formatCycleMilestone renders UTC-timestamped staging and unit completion lines", () => {
  const now = new Date("2026-11-25T03:04:05Z");
  assert.equal(
    formatCycleMilestone(
      {
        kind: "packets-staged",
        scenarios: 4,
        configurations: 1,
        packets: 4,
        durationMs: 1_250,
      },
      false,
      now,
    ),
    "[03:04:05Z] packets staged: 4 packets (4 scenarios, 1.3s)\n",
  );
  assert.equal(
    formatCycleMilestone(
      {
        kind: "packets-staged",
        scenarios: 4,
        configurations: 2,
        packets: 8,
        durationMs: 4_200,
      },
      true,
      now,
    ),
    "[03:04:05Z] packets staged: 8 packets (4 scenarios, 2 configs, 4.2s)\n",
  );
  assert.equal(
    formatCycleMilestone(
      {
        kind: "unit-complete",
        completed: 1,
        total: 4,
        scenario: "happy",
        configuration: "with_skill",
        failed: false,
        durationMs: 12_340,
      },
      false,
      now,
    ),
    "[03:04:05Z] completed happy (1/4, ok, 12.3s)\n",
  );
  assert.equal(
    formatCycleMilestone(
      {
        kind: "unit-complete",
        completed: 3,
        total: 8,
        scenario: "edge",
        configuration: "without_skill",
        failed: true,
        durationMs: 9_000,
      },
      true,
      now,
    ),
    "[03:04:05Z] completed without_skill/edge (3/8, failed, 9.0s)\n",
  );
});

test("formatCycleMilestone renders one timestamped warning per unsupplied read, with control characters escaped", () => {
  const now = new Date("2026-11-25T03:04:05Z");
  assert.equal(
    formatCycleMilestone(
      {
        kind: "unsupplied-reads",
        warnings: ["edge: D-1 needs a.md", "edge: D-2 needs b\u001b.md"],
      },
      false,
      now,
    ),
    "[03:04:05Z] warning: edge: D-1 needs a.md\n[03:04:05Z] warning: edge: D-2 needs b\\x1b.md\n",
  );
});
