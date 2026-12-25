import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createSandbox } from "../fixture.ts";
import type { ScenarioService } from "../scenario.ts";
import { providerFixture } from "./fixture.ts";
import {
  captureServiceLifecycle,
  runWithShimLifecycle,
} from "./shim-lifecycle.ts";
import { shimServices } from "./shim-services.ts";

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

test("providerFixture template cache isolates writable sandboxes and shimServices skips 2 s grace on zero recorded pids", async () => {
  const repoRoot = fileURLToPath(
    new URL("../../../../../../", import.meta.url),
  );
  const first = createSandbox();
  const second = createSandbox();
  try {
    providerFixture({ sandbox: first, repoRoot });
    first.write("skills/handoff/SKILL.md", "mutated\n");
    providerFixture({ sandbox: second, repoRoot });
    assert.notEqual(
      second.read("skills/handoff/SKILL.md").toString(),
      "mutated\n",
    );

    const service = await shimServices({ lanes: ["claude"] })({
      sandbox: second,
      repoRoot,
    });
    try {
      const start = performance.now();
      const observed = await service.observeSurvivors!(
        service.observationDeadlineMs!,
      );
      const elapsed = performance.now() - start;
      assert.deepEqual(observed.survivors, []);
      assert.deepEqual(observed.problems, []);
      assert.deepEqual(observed.observationErrors, []);
      assert.ok(
        elapsed < 1500,
        `expected zero-pid observation without 2 s grace sleep, took ${elapsed.toFixed(1)} ms`,
      );
    } finally {
      await service.finish();
    }
  } finally {
    first.dispose();
    second.dispose();
  }
});
