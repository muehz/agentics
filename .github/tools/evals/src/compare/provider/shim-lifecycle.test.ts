import assert from "node:assert/strict";
import test from "node:test";
import type { ScenarioService } from "../scenario.ts";
import {
  captureServiceLifecycle,
  runWithShimLifecycle,
} from "./shim-lifecycle.ts";

function fakeService(
  overrides: Partial<ScenarioService> = {},
): ScenarioService {
  const now = performance.now();
  return {
    env: {},
    observationDeadlineMs: now + 5_000,
    ownershipDeadlineMs: now + 10_000,
    observeSurvivors: async () => ({
      survivors: [],
      problems: [],
      observationErrors: [],
    }),
    finish: async () => ({ records: { shims: "ok\n" } }),
    ...overrides,
  };
}

test("runWithShimLifecycle observes before finish and preserves first-failure ordering", async () => {
  const events: string[] = [];
  const bodyErr = new Error("body failed");
  const service = fakeService({
    observeSurvivors: async () => {
      events.push("observe");
      return {
        survivors: [{ lane: "claude", role: "shim", pid: 42 }],
        problems: [],
        observationErrors: [],
      };
    },
    finish: async () => {
      events.push("finish");
      throw new Error("finish failed");
    },
  });

  await assert.rejects(
    runWithShimLifecycle(
      service,
      async () => {
        events.push("body");
        throw bodyErr;
      },
      {
        beforeFinish: () => {
          events.push("beforeFinish");
        },
        afterFinish: () => {
          events.push("afterFinish");
        },
      },
    ),
    (error: unknown) => error === bodyErr,
  );

  assert.deepEqual(events, [
    "body",
    "observe",
    "beforeFinish",
    "finish",
    "afterFinish",
  ]);
});

test("runWithShimLifecycle fails on survivors when body succeeds and still runs finish", async () => {
  let finished = false;
  const service = fakeService({
    observeSurvivors: async () => ({
      survivors: [{ lane: "codex", role: "descendant", pid: 99 }],
      problems: [],
      observationErrors: [],
    }),
    finish: async () => {
      finished = true;
      return { records: {} };
    },
  });

  await assert.rejects(
    runWithShimLifecycle(service, async () => {}),
    /a recorded process survived/,
  );
  assert.equal(finished, true);
});

test("captureServiceLifecycle supports legacy services without observeSurvivors", async () => {
  const lifecycle = captureServiceLifecycle({
    finish: () => ({
      records: { requests: "a\n" },
      exactRecords: { raw: Buffer.from("b") },
    }),
  });
  assert.equal(lifecycle.observedService, false);
  const completed = await lifecycle.complete();
  assert.equal(completed.c4, undefined);
  assert.deepEqual(completed.observationErrors, []);
  assert.equal(completed.records.get("requests")?.toString(), "a\n");
  assert.equal(completed.exactRecords.get("raw")?.toString(), "b");
});
