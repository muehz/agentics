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
let lookupService: ScenarioService;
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
  lookupService = await Promise.race([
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
  const heartbeats = new Set<string>();
  const observations = new Map<string, C4Observation>();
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
          // A lane's failure record is written only after its process tree
          // was cleaned up, and the next lane takes far longer to stage than
          // an observation takes. Observing here, before the descendant would
          // end on its own, is what makes a missing tree kill visible.
          for (const scenario of scenarios)
            if (
              !observations.has(scenario) &&
              existsSync(join(out, scenario, "claude.failure.json"))
            )
              observations.set(
                scenario,
                await s.observeSurvivors!(s.observationDeadlineMs!),
              );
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
      if (heartbeats.size !== scenarios.length)
        assert.fail(
          `descendant never started: ${heartbeats.size} of ${scenarios.length} lanes`,
        );
      const described = readShimRecords(recordDir)
        .map(({ value }) => value)
        .filter((value) => value.role === "descendant")
        .map((value) => String(value.pid));
      for (const pid of heartbeats) assert.ok(described.includes(pid), pid);
      assert.deepEqual([...observations.keys()].sort(), [...scenarios].sort());
      for (const [scenario, observed] of observations) {
        assert.deepEqual(
          observed.survivors,
          [],
          `a process survived the ${scenario} lane`,
        );
        assert.deepEqual(observed.problems, [], scenario);
        assert.deepEqual(observed.observationErrors, [], scenario);
      }
    },
  );
  assert.equal(code, 1, got.stdoutText + got.stderrText);
  assert.equal(attemptCalls(records, false).length, scenarios.length);
  for (const scenario of scenarios)
    assert.ok(
      got.stdoutText.includes(
        `\n  ${scenario}: failed: timeout: subject: timed out after ${laneTimeoutText}:`,
      ),
      got.stdoutText,
    );
});
