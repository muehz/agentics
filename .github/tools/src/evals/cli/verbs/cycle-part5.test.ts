import assert from "node:assert/strict";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { after, before, test } from "node:test";
import type { Sandbox } from "../../compare/fixture.ts";
import type { ScenarioService } from "../../compare/scenario.ts";
import { readShimRecords } from "../../compare/shims/records.ts";
import type { C4Observation } from "../../compare/shims/survivors.ts";
import type { FakeIo } from "../testing/fake-io.ts";
import { run } from "./cycle.ts";
import {
  attemptCalls,
  bankChunks,
  fixtureBox,
  forgeBudgetMs,
  io,
  laneTimeout,
  laneTimeoutText,
  type Recorded,
  sandboxes,
  scenarios,
  shimCalls,
  slow,
  tempDir,
  temps,
  withShims,
} from "./testing/cycle.ts";

after(() => {
  for (const sandbox of sandboxes) sandbox.dispose();
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

// One lookup-only service serves every case that stops before a launch.
let lookupBox: Sandbox;
let lookupRecords: Promise<Recorded>;
let releaseLookup: () => void;
before(async () => {
  lookupBox = fixtureBox();
  let started!: (service: ScenarioService) => void;
  const ready = new Promise<ScenarioService>((resolve) => (started = resolve));
  const held = new Promise<void>((resolve) => (releaseLookup = resolve));
  lookupRecords = withShims(
    // It stays installed while this file's cases run, so its observation
    // window spans every test in this file.
    { lanes: ["claude", "copilot"], scenarioTimeoutMs: 6 * forgeBudgetMs },
    lookupBox,
    async (service) => {
      started(service);
      await held;
    },
  );
  // A refused setup (a real provider CLI beside node or git) rejects
  // lookupRecords before the callback runs, so awaiting ready alone would hang.
  await Promise.race([
    ready,
    lookupRecords.then(() => {
      throw new Error("the lookup shims ended before they started");
    }),
  ]);
});
after(async () => {
  releaseLookup();
  assert.deepEqual(
    shimCalls(await lookupRecords),
    [],
    "a case that stops before the launch called a provider",
  );
});

test("negative: no process survives a timed-out lane", slow, async () => {
  const box = fixtureBox();
  const out = join(tempDir(), "out");
  // Every lane has to start in one wave, well inside its deadline. A pinned
  // chunk size keeps that wave small enough for a slow host.
  const chunkSize = 4;
  const chunks = bankChunks(box.root, chunkSize);
  const laneCount = scenarios.reduce(
    (sum, scenario) => sum + chunks("skills/handoff/SKILL.md", scenario),
    0,
  );
  const heartbeats = new Set<string>();
  let observation: C4Observation | undefined;
  let code = -1;
  let got!: FakeIo;
  const records = await withShims(
    { lanes: ["claude"], mode: "hang-descendant" },
    box,
    async (s, recordDir) => {
      got = io(box.root, s.env!);
      let done = false;
      const watch = (async () => {
        for (;;) {
          // The last lane's record lands about one poll gap before the run
          // returns, so a scan that starts after the return must still run.
          const last = done;
          // A heartbeat is written by the descendant itself, and its shim dies
          // at the deadline, so a heartbeat seen here proves a descendant was
          // live before its lane timed out.
          try {
            for (const name of readdirSync(recordDir)) {
              const pid = /^descendant-(\d+)\.hb$/.exec(name)?.[1];
              if (pid !== undefined) heartbeats.add(pid);
            }
          } catch {
            // The shim has not created the record directory yet.
          }
          // Every lane runs concurrently in one wave (--scenario-concurrency
          // covers each scenario or chunk). Observing as soon
          // as all four failure records land—before any descendant would self-exit
          // at 120 s—catches any leaked process without colliding with a sibling
          // wave still running.
          if (
            observation === undefined &&
            scenarios.every((scenario) =>
              existsSync(join(out, scenario, "claude.failure.json")),
            )
          )
            observation = await s.observeSurvivors!(s.observationDeadlineMs!);
          if (last) break;
          await delay(50);
        }
      })();
      try {
        code = await run(
          [
            "--skill",
            "handoff",
            "--claude",
            "m",
            "--timeout",
            laneTimeout,
            "--scenario-concurrency",
            String(laneCount),
            "--sub-scenario-chunk-size",
            String(chunkSize),
            "--repo",
            box.root,
            "--out",
            out,
          ],
          got,
        );
      } finally {
        done = true;
        await watch;
      }
      const recorded = readShimRecords(recordDir).map(({ value }) => value);
      const versionPids = new Set(
        recorded.flatMap((value) =>
          value.role === "shim" && value.argv.includes("--version")
            ? [value.pid]
            : [],
        ),
      );
      const descendants = recorded.filter(
        (value) => value.role === "descendant",
      );
      const described = descendants.map((value) => String(value.pid));
      for (const pid of heartbeats) assert.ok(described.includes(pid), pid);
      // The cycle's version call hangs in this mode too. Its descendant is not
      // a lane's, so it cannot stand in for one that never started.
      const versionDescendants = descendants
        .filter((value) => versionPids.has(value.parentPid))
        .map((value) => String(value.pid));
      assert.equal(versionPids.size, 1, "version calls");
      assert.equal(versionDescendants.length, 1, "version call descendants");
      const lanesStarted = [...heartbeats].filter(
        (pid) => !versionDescendants.includes(pid),
      ).length;
      // A chunk's timeout may cancel its siblings before they spawn a
      // descendant, so only one lane per scenario is certain to.
      if (lanesStarted < scenarios.length || lanesStarted > laneCount)
        assert.fail(
          `descendant never started: ${lanesStarted} of ${scenarios.length}..${laneCount} lanes`,
        );
      assert.ok(
        observation,
        "expected survivor observation after all lanes failed",
      );
      assert.deepEqual(
        observation.survivors,
        [],
        "a process survived after timed-out lanes finished",
      );
      assert.deepEqual(observation.problems, []);
      assert.deepEqual(observation.observationErrors, []);
    },
  );
  assert.equal(code, 1, got.stdoutText + got.stderrText);
  assert.equal(
    attemptCalls(records, false, {
      expectedChunks: chunks,
      allowAbortedChunks: true,
    }).length,
    scenarios.length,
  );
  for (const scenario of scenarios)
    assert.match(
      got.stdoutText,
      new RegExp(
        `\\n  ${scenario}: failed: timeout: subject: (?:chunk-\\d+ \\([^)]+\\): subject: )?timed out after ${laneTimeoutText}:`,
      ),
      got.stdoutText,
    );
});
