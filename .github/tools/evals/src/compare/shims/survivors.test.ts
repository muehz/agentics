import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  utimesSync,
} from "node:fs";
import { canonicalTmpdir } from "../testing/tmp.ts";
import { join } from "node:path";
import { test } from "node:test";
import {
  findSurvivors,
  survivorProblems,
  killRecorded,
  assertNoSurvivors,
  type SurvivorObservationOptions,
  type SurvivorCensus,
  type C4Observation,
} from "./survivors.ts";

const identity = { pid: 88001, creationTime: "133713371337133713" };
const instance = { ...identity, lane: "codex", role: "shim" } as const;
const infra = { pid: 88000, creationTime: "100" };
const live = { ...identity, state: "live" } as const;
const census = (
  members: SurvivorCensus["members"] = [live],
): SurvivorCensus => ({
  scope: "owned-data-scope",
  complete: true,
  members: [{ ...infra, state: "live" }, ...members],
  errors: [],
});
const positive = [{ lane: "codex", role: "shim", pid: 88001 }];
function options(
  patch: Partial<SurvivorObservationOptions> = {},
): SurvivorObservationOptions {
  return {
    scope: "owned-data-scope",
    baseline: [infra],
    instances: [instance],
    deadlineMs: performance.now() + 10000,
    graceMs: 0,
    observe: async () => census(),
    ...patch,
  };
}
async function scratch(body: (dir: string) => Promise<void>) {
  const dir = mkdtempSync(join(canonicalTmpdir(), "c4-data-"));
  try {
    writeFileSync(
      join(dir, "codex-0.record.json"),
      JSON.stringify({
        role: "shim",
        lane: "codex",
        scenario: "",
        configuration: "",
        asset: "",
        callIndex: 0,
        argv: [],
        env: {},
        cwd: dir,
        cwdFiles: [],
        stdin: "",
        stdinSha256: "0".repeat(64),
        pid: identity.pid,
        ppid: infra.pid,
        heartbeat: `shim-${identity.pid}.hb`,
      }),
    );
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const age of ["stale", "fresh", "missing"] as const) {
  test(`C4 helper live native birth survives ${age} heartbeat`, async () =>
    scratch(async (dir) => {
      const hb = join(dir, `shim-${identity.pid}.hb`);
      if (age !== "missing") {
        writeFileSync(hb, "invented-token");
        if (age === "stale") utimesSync(hb, new Date(0), new Date(0));
      }
      const report = await findSurvivors(dir, options());
      assert.deepEqual(
        report.survivors,
        positive,
        "expected a survivor from matching post-grace native birth",
      );
      assert.equal(
        existsSync(join(dir, "release")),
        false,
        "observation must precede release",
      );
    }));
}
for (const state of ["terminated", "zombie"] as const) {
  test(`C4 helper ${state} is terminal despite fresh heartbeat`, async () =>
    scratch(async (dir) => {
      writeFileSync(join(dir, `shim-${identity.pid}.hb`), "fresh");
      assert.deepEqual(
        await findSurvivors(
          dir,
          options({ observe: async () => census([{ ...identity, state }]) }),
        ),
        { survivors: [], problems: [], observationErrors: [] },
      );
    }));
}
test("C4 helper fast unobserved exit accepts complete clean scope absence", async () =>
  scratch(async (dir) => {
    assert.deepEqual(
      await findSurvivors(
        dir,
        options({ instances: [], observe: async () => census([]) }),
      ),
      { survivors: [], problems: [], observationErrors: [] },
    );
  }));
test("C4 helper pre-grace activity is readiness only", async () =>
  scratch(async (dir) => {
    let calls = 0;
    const report = await findSurvivors(
      dir,
      options({ observe: async () => (++calls === 1 ? census() : census([])) }),
    );
    assert.equal(calls, 2, "entry and post-grace census required");
    assert.deepEqual(report, {
      survivors: [],
      problems: [],
      observationErrors: [],
    });
  }));
const badCensuses: [string, () => SurvivorCensus][] = [
  ["missing baseline forged empty", () => ({ ...census([]), members: [] })],
  [
    "baseline PID reused",
    () => ({
      ...census([]),
      members: [{ ...infra, creationTime: "999", state: "live" }],
    }),
  ],
  ["partial census", () => ({ ...census([]), complete: false })],
  ["scope mismatch", () => ({ ...census([]), scope: "other-owned-scope" })],
  ["missing scope", () => ({ ...census([]), scope: "" })],
  [
    "unavailable census",
    () => ({ ...census([]), errors: ["census unavailable"] }),
  ],
  [
    "unbound live workload",
    () => census([{ pid: 88005, creationTime: "500", state: "live" }]),
  ],
  ["record PID reused", () => census([{ ...live, creationTime: "999" }])],
  [
    "unknown native state",
    () => census([{ ...live, state: "unknown" } as unknown as typeof live]),
  ],
];
for (const [name, sample] of badCensuses) {
  test(`C4 helper ${name} cannot manufacture clean absence`, async () =>
    scratch(async (dir) => {
      const report = await findSurvivors(
        dir,
        options({ observe: async () => sample() }),
      );
      assert.equal(report.survivors.length, 0);
      assert.ok(
        report.observationErrors.length > 0,
        `${name} requires an observation error`,
      );
    }));
}
for (const defect of ["record", "member", "census-error"] as const) {
  test(`C4 helper validated positive survives neighboring ${defect}`, async () =>
    scratch(async (dir) => {
      if (defect === "record")
        writeFileSync(join(dir, "claude-1.record.json"), "{");
      const report = await findSurvivors(
        dir,
        options({
          observe: async () =>
            defect === "member"
              ? census([live, { pid: -1 } as typeof live])
              : defect === "census-error"
                ? { ...census(), errors: ["partial read failed"] }
                : census(),
        }),
      );
      assert.deepEqual(
        report.survivors,
        positive,
        "independently validated native positive lost",
      );
      assert.ok(report.observationErrors.length > 0);
    }));
}
for (const defect of ["duplicate", "conflict", "missing-scope"] as const) {
  test(`C4 helper invalid options ${defect} are explicit`, async () =>
    scratch(async (dir) => {
      const report = await findSurvivors(
        dir,
        options(
          defect === "duplicate"
            ? { instances: [instance, instance] }
            : defect === "conflict"
              ? { baseline: [infra, identity] }
              : { scope: "" },
        ),
      );
      assert.ok(report.observationErrors.length > 0);
    }));
}
test("C4 helper baseline exclusion is exact birth only", async () =>
  scratch(async (dir) => {
    const report = await findSurvivors(
      dir,
      options({
        instances: [{ ...instance, pid: infra.pid, creationTime: "999" }],
        observe: async () =>
          census([{ pid: infra.pid, creationTime: "999", state: "live" }]),
      }),
    );
    assert.deepEqual(report.survivors, [
      { lane: "codex", role: "shim", pid: infra.pid },
    ]);
  }));
test("C4 helper missing record directory is an observation error", async () =>
  scratch(async (dir) => {
    const report = await findSurvivors(
      join(dir, "absent"),
      options({ observe: async () => census([]) }),
    );
    assert.ok(report.observationErrors.length > 0);
  }));
test("C4 helper pending census finishes at absolute cutoff", async (t) =>
  scratch(async (dir) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let now = 100;
    t.mock.method(performance, "now", () => now);
    let settled: C4Observation | undefined;
    const pending = findSurvivors(
      dir,
      options({ deadlineMs: 120, observe: () => new Promise(() => {}) }),
    ).then((r) => {
      settled = r;
    });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    now = 120;
    t.mock.timers.tick(20);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    assert.ok(
      settled?.observationErrors.length,
      "pending census must settle with expiry, never empty success",
    );
    await pending;
  }));
test("C4 helper grace cannot restart original cutoff", async (t) =>
  scratch(async (dir) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let now = 100,
      calls = 0;
    t.mock.method(performance, "now", () => now);
    let report: C4Observation | undefined;
    const pending = findSurvivors(
      dir,
      options({
        deadlineMs: 110,
        graceMs: 2000,
        observe: async () => {
          calls++;
          return census();
        },
      }),
    ).then((r) => {
      report = r;
    });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    now = 110;
    t.mock.timers.tick(10);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    assert.ok(
      report?.observationErrors.length,
      "grace must fit the original cutoff",
    );
    assert.ok(calls <= 1, "no late census dispatch");
    await pending;
  }));
test("C4 helper survivorProblems formats positives without release", async () =>
  scratch(async (dir) => {
    const report = await survivorProblems(dir, options());
    assert.deepEqual(report.survivors, positive);
    assert.deepEqual(report.problems, ["survivor shim of codex: pid 88001"]);
    assert.equal(existsSync(join(dir, "release")), false);
  }));
test("C4 helper killRecorded requests only fixed cooperative leaf", async () =>
  scratch(async (dir) => {
    await killRecorded(dir);
    assert.equal(existsSync(join(dir, "release")), true);
    const bytes = readFileSync(join(dir, "codex-0.record.json"));
    await killRecorded(dir);
    assert.deepEqual(readFileSync(join(dir, "codex-0.record.json")), bytes);
  }));
test("C4 helper killRecorded rejects nonregular release leaf", async () =>
  scratch(async (dir) => {
    mkdirSync(join(dir, "release"));
    await assert.rejects(killRecorded(dir), /release/i);
  }));
test("C4 helper assertNoSurvivors orders positive observation release failures", async () =>
  scratch(async (dir) => {
    mkdirSync(join(dir, "release"));
    let failure: unknown;
    try {
      await assertNoSurvivors(
        dir,
        options({
          observe: async () => ({ ...census(), errors: ["census incomplete"] }),
        }),
      );
    } catch (error) {
      failure = error;
    }
    assert.ok(
      failure instanceof AggregateError,
      "positive observation and release errors must aggregate",
    );
    const messages = failure.errors.map((e) =>
      e instanceof Error ? e.message : String(e),
    );
    assert.match(messages[0]!, /survivor shim of codex: pid 88001/);
    assert.match(messages[1]!, /census/i);
    assert.match(messages.at(-1)!, /release/i);
  }));
test("C4 helper unexpected scan rejection still requests release", async () =>
  scratch(async (dir) => {
    let failure: unknown;
    try {
      await assertNoSurvivors(
        dir,
        options({
          observe: async () => {
            throw new Error("synthetic census failure");
          },
        }),
      );
    } catch (e) {
      failure = e;
    }
    assert.equal(existsSync(join(dir, "release")), true);
    assert.ok(failure instanceof AggregateError);
  }));

test("C4 helper empty infrastructure baseline permits fast scope absence", async () =>
  scratch(async (dir) => {
    const report = await findSurvivors(
      dir,
      options({
        baseline: [],
        instances: [],
        observe: async () => ({
          scope: "owned-data-scope",
          complete: true,
          members: [],
          errors: [],
        }),
      }),
    );
    assert.deepEqual(report, {
      survivors: [],
      problems: [],
      observationErrors: [],
    });
  }));
for (const graceMs of [-1, NaN, Infinity, 0.5]) {
  test(`C4 helper invalid grace ${graceMs} is explicit`, async () =>
    scratch(async (dir) => {
      const report = await findSurvivors(dir, options({ graceMs }));
      assert.ok(report.observationErrors.length);
    }));
}
for (const late of ["resolve", "reject"] as const) {
  test(`C4 helper late census ${late} cannot revise expired report`, async (t) =>
    scratch(async (dir) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      let now = 100;
      t.mock.method(performance, "now", () => now);
      let resolve!: (value: SurvivorCensus) => void,
        reject!: (error: Error) => void;
      const censusPromise = new Promise<SurvivorCensus>((a, b) => {
        resolve = a;
        reject = b;
      });
      let observed = false;
      let report: C4Observation | undefined;
      const pending = findSurvivors(
        dir,
        options({ deadlineMs: 120, observe: () => censusPromise }),
      ).then((r) => {
        report = r;
      });
      for (let i = 0; i < 20; i++) await Promise.resolve();
      now = 120;
      t.mock.timers.tick(20);
      for (let i = 0; i < 20; i++) await Promise.resolve();
      if (late === "resolve") resolve(census());
      else if (observed) reject(new Error("late synthetic census rejection"));
      for (let i = 0; i < 20; i++) await Promise.resolve();
      assert.ok(
        report?.observationErrors.length,
        "late delivery cannot manufacture empty success",
      );
      assert.equal(report?.survivors.length, 0);
      await pending;
    }));
}
test("C4 helper expired cutoff does not dispatch census", async () =>
  scratch(async (dir) => {
    let calls = 0;
    const report = await findSurvivors(
      dir,
      options({
        deadlineMs: -1,
        observe: async () => {
          calls++;
          return census();
        },
      }),
    );
    assert.equal(calls, 0);
    assert.ok(report.observationErrors.length);
  }));
