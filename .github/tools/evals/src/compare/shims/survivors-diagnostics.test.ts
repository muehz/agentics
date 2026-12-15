import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findSurvivors, type SurvivorCensus } from "./survivors.ts";

test("C4 dispatched census rejection after expiry cannot revise evidence or escape", async (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "c4-late-rejection-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 100;
  t.mock.method(performance, "now", () => now);
  let reject!: (error: Error) => void;
  const census = new Promise<SurvivorCensus>((_resolve, fail) => {
    reject = fail;
  });
  let calls = 0;
  const unhandled: unknown[] = [];
  const onUnhandled = (error: unknown) => unhandled.push(error);
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.off("unhandledRejection", onUnhandled));
  const pending = findSurvivors(dir, {
    scope: "owned-data-scope",
    baseline: [],
    instances: [],
    deadlineMs: 120,
    graceMs: 0,
    observe: () => {
      calls++;
      return census;
    },
  });
  for (let i = 0; i < 40; i++) await Promise.resolve();
  assert.equal(calls, 1, "the pending census must actually be dispatched");
  now = 120;
  t.mock.timers.tick(20);
  const report = await pending;
  assert.ok(report.observationErrors.length, "expiry must remain inconclusive");
  const retained = structuredClone(report);
  reject(new Error("synthetic late census rejection"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(
    report,
    retained,
    "late rejection changed retained evidence",
  );
  assert.deepEqual(unhandled, [], "late rejection escaped the owned wait");
});
