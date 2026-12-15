import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { snapshotSkip } from "./testing/snapshot.ts";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { resolveCli } from "./spawn.ts";
import { judge, runSide } from "./run-scenario.ts";
import {
  captureServiceLifecycle,
  copyC4,
  type LifecycleClock,
} from "./provider/shim-lifecycle.ts";
import type { Scenario } from "./scenario.ts";

const base = mkdtempSync(path.join(tmpdir(), "scenario-test-"));
function script(name: string, body: string) {
  const file = path.join(base, `${name}.mjs`);
  writeFileSync(file, body);
  return resolveCli(file);
}
const opts = { repoRoot: base };
const common: Scenario = {
  name: "check:basic",
  setup: () => {},
  args: () => [],
};
const clean = script(
  "same",
  `import {writeFileSync} from 'node:fs'; console.log('same'); writeFileSync('out','same');`,
);
const changed = script(
  "changed",
  `import {writeFileSync} from 'node:fs'; console.log('same!'); writeFileSync('out','same'); writeFileSync('extra.txt','x');`,
);
async function pair(s: Scenario, a = clean, b = clean) {
  return [await runSide(s, a, opts), await runSide(s, b, opts)] as const;
}

test(
  "matches and detects stdout, exit and undeclared files",
  { skip: snapshotSkip },
  async () => {
    assert.equal(judge(...(await pair(common))).status, "match");
    const verdict = judge(...(await pair(common, clean, changed)));
    assert.equal(verdict.status, "diff");
    if (verdict.status === "diff") {
      assert.ok(
        verdict.differences.some((s) => s.includes("stdout differs at byte")),
      );
      assert.ok(
        verdict.differences.includes("file only in right: extra.txt"),
        "undeclared file not detected",
      );
    }
    const exited = script("exit", "process.exit(1)");
    const v = judge(...(await pair(common, clean, exited)));
    assert.equal(v.status, "diff");
    if (v.status === "diff")
      assert.ok(v.differences.some((s) => s.startsWith("exit code")));
  },
);

test(
  "failure, timeout and missing process are inconclusive",
  { skip: snapshotSkip },
  async () => {
    const fail: Scenario = {
      ...common,
      setup: () => {
        throw Error("bad setup");
      },
    };
    const verdict = judge(...(await pair(fail)));
    assert.equal(verdict.status, "inconclusive");
    if (verdict.status === "inconclusive")
      assert.match(verdict.reason, /bad setup/);
    const missing = {
      command: path.join(base, "missing-executable"),
      args: [],
    };
    const missingResult = await runSide(common, missing, opts);
    const cleanStarted = performance.now();
    const cleanResult = await runSide(common, clean, opts);
    const startupMs = performance.now() - cleanStarted;
    const missingVerdict = judge(missingResult, cleanResult);
    assert.equal(missingVerdict.status, "inconclusive");
    if (missingVerdict.status === "inconclusive")
      assert.match(missingVerdict.reason, /cannot start/);
    // Derive the timeout from the measured child startup so the slow child always
    // emits partial output before timing out, even on a loaded 2-CPU runner.
    const timeoutMs = Math.max(
      2000,
      Math.min(10_000, Math.ceil(startupMs * 4)),
    );
    const slow = script(
      "slow",
      `import {writeFileSync} from 'node:fs'; writeFileSync('partial', 'unfinished'); console.log('partial'); setTimeout(() => {}, ${Math.max(30_000, timeoutMs * 3)})`,
    );
    const timeout = {
      ...common,
      timeoutMs,
    };
    const timedSide = await runSide(timeout, slow, opts);
    assert.equal(timedSide.stdout.toString(), "partial\n");
    assert.equal(
      timedSide.files.size,
      0,
      "timed out output must not be captured",
    );
    const timed = judge(timedSide, timedSide);
    assert.equal(timed.status, "inconclusive");
    if (timed.status === "inconclusive")
      assert.match(timed.reason, /timed out/);
    const delayed = script(
      "delayed",
      "setTimeout(() => console.log('same'), 200)",
    );
    assert.equal(
      judge(...(await pair(common, delayed, delayed))).status,
      "match",
    );
  },
);

test(
  "environment templates resolve per side and sandboxes are disposed",
  { skip: snapshotSkip },
  async () => {
    const roots: string[] = [];
    const scenario: Scenario = {
      ...common,
      setup(ctx) {
        roots.push(ctx.sandbox.root);
      },
      env: { QUEUE_STATE: "${sandbox}/queue-state" },
    };
    const envScript = script("env", "console.log(process.env.QUEUE_STATE)");
    const [a, b] = await pair(scenario, envScript, envScript);
    assert.equal(judge(a, b).status, "match");
    assert.equal(a.stdout.toString().trim(), `<ROOT>${path.sep}queue-state`);
    assert.ok(roots.every((p) => !existsSync(p)));
    await runSide(
      scenario,
      { command: path.join(base, "missing"), args: [] },
      opts,
    );
    assert.ok(roots.every((p) => !existsSync(p)));
  },
);

test("proof services finish after argument failure and sandbox disposal still runs", async () => {
  let root = "";
  let finishes = 0;
  const observation = await runSide(
    {
      ...common,
      setup(ctx) {
        root = ctx.sandbox.root;
      },
      args() {
        throw new Error("bad arguments");
      },
      services: () => ({
        finish() {
          finishes++;
          return { records: { requests: "none\n" } };
        },
      }),
    },
    clean,
    opts,
  );
  assert.equal(finishes, 1, "service cleanup missing");
  assert.equal(observation.error, "bad arguments");
  assert.equal(observation.records?.get("requests")?.toString(), "none\n");
  assert.equal(existsSync(root), false);
});

test("proof service finish failure is inconclusive and does not leak its sandbox", async () => {
  let root = "";
  const observation = await runSide(
    {
      ...common,
      setup(ctx) {
        root = ctx.sandbox.root;
      },
      services: () => ({
        finish() {
          throw new Error("service close failed");
        },
      }),
    },
    clean,
    opts,
  );
  assert.equal(observation.error, "service close failed");
  assert.equal(existsSync(root), false);
  assert.equal(judge(observation, observation).status, "inconclusive");
});

test("proof request records are normalized and remain part of judgment", async () => {
  const same: Scenario = {
    ...common,
    services: (ctx) => ({
      finish: () => ({
        records: { requests: `${ctx.sandbox.root}/request\n` },
      }),
    }),
  };
  assert.equal(judge(...(await pair(same))).status, "match");
  let count = 0;
  const different: Scenario = {
    ...common,
    services: () => ({
      finish: () => ({ records: { requests: `GET /page-${++count}\n` } }),
    }),
  };
  const verdict = judge(...(await pair(different)));
  assert.equal(verdict.status, "diff", "request records were ignored");
  if (verdict.status === "diff")
    assert.ok(
      verdict.differences.some((s) => s.startsWith("record requests differs")),
    );
});

test("negative: custom normalization preserves timestamp-shaped prompt bytes through judgment", async () => {
  const scenario: Scenario = { ...common, normalize() {} };
  const prompt = (name: string, stamp: string) =>
    script(
      name,
      `import {writeFileSync} from 'node:fs'; writeFileSync('prompt.md', ${JSON.stringify(stamp)});`,
    );
  const [a, b] = await pair(
    scenario,
    prompt("prompt-a", "2026-11-07T12:00:00Z"),
    prompt("prompt-b", "2026-11-07T12:00:01Z"),
  );
  const verdict = judge(a, b);
  assert.equal(verdict.status, "diff");
  if (verdict.status === "diff")
    assert.ok(
      verdict.differences.some((s) => s.startsWith("file prompt.md differs")),
    );
});

test("custom normalization runs after service completion and before disposal", async () => {
  let root = "";
  let calls = 0;
  const observation = await runSide(
    {
      ...common,
      masks: [{ pattern: /same/g, replacement: "wrong" }],
      setup(ctx) {
        root = ctx.sandbox.root;
      },
      services: () => ({
        finish: () => ({ records: { request: "2026-11-07T12:00:00Z" } }),
      }),
      normalize(result, ctx) {
        calls++;
        assert.equal(ctx.sandbox.root, root);
        assert.equal(existsSync(root), true);
        assert.equal(
          result.records?.get("request")?.toString(),
          "2026-11-07T12:00:00Z",
        );
        result.stdout = Buffer.from("2026-11-07T12:00:01Z");
      },
    },
    clean,
    opts,
  );
  assert.equal(observation.error, undefined);
  assert.equal(calls, 1);
  assert.equal(observation.stdout.toString(), "2026-11-07T12:00:01Z");
  assert.equal(observation.files.get("out")?.bytes.toString(), "same");
  assert.equal(existsSync(root), false);
});

test("negative: normalization failure is inconclusive and still disposes the sandbox", async () => {
  let root = "";
  let finishes = 0;
  const observation = await runSide(
    {
      ...common,
      setup(ctx) {
        root = ctx.sandbox.root;
      },
      services: () => ({
        finish() {
          finishes++;
          return { records: {} };
        },
      }),
      normalize() {
        throw new Error("normalization failed");
      },
    },
    clean,
    opts,
  );
  assert.equal(finishes, 1);
  assert.equal(observation.error, "normalization failed");
  assert.equal(judge(observation, observation).status, "inconclusive");
  assert.equal(existsSync(root), false);
});

test.after(() => rmSync(base, { recursive: true, force: true }));

test(
  "real POSIX signals cannot match each other or numeric exit 255",
  {
    skip:
      process.platform === "win32"
        ? "Windows does not provide POSIX termination semantics"
        : snapshotSkip,
  },
  async () => {
    const term = script("sigterm", "process.kill(process.pid, 'SIGTERM')");
    const kill = script("sigkill", "process.kill(process.pid, 'SIGKILL')");
    const exited = script("exit255", "process.exit(255)");
    const a = await runSide(common, term, opts);
    const b = await runSide(common, kill, opts);
    const c = await runSide(common, exited, opts);
    assert.equal(
      judge(a, b).status,
      "inconclusive",
      "SIGTERM versus SIGKILL must never MATCH",
    );
    assert.equal(a.signal, "SIGTERM");
    assert.equal(a.error, undefined, "judge owns signal policy");
    assert.equal(a.files.size, 0);
    assert.equal(b.signal, "SIGKILL");
    assert.equal(c.signal, null);
    assert.equal(c.exitCode, 255);
    for (const [left, right, signal] of [
      [a, b, "SIGTERM"],
      [b, a, "SIGKILL"],
      [a, c, "SIGTERM"],
      [a, a, "SIGTERM"],
    ] as const) {
      const verdict = judge(left, right);
      assert.equal(verdict.status, "inconclusive");
      if (verdict.status === "inconclusive")
        assert.match(verdict.reason, new RegExp(signal));
    }
    assert.equal(judge(c, c).status, "match");
  },
);

test("unqualified backend remains inconclusive through runSide", () => {
  const module = new URL("./run-scenario.ts", import.meta.url).href;
  for (const signaled of process.platform === "win32"
    ? [false]
    : [false, true]) {
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    Object.defineProperty(process, 'platform', { value: 'freebsd' });
    const {runSide, judge} = await import(${JSON.stringify(module)});
    const cli = {command: process.execPath, args: ['-e', ${JSON.stringify(signaled ? 'process.kill(process.pid, "SIGTERM")' : "")}]};
    const side = await runSide({name:'unavailable',setup(){},args(){return []}},cli,{repoRoot:process.cwd()});
    console.log(JSON.stringify(judge(side,side)));
  `,
      ],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      status: "inconclusive",
      reason: signaled
        ? "left: terminated by signal SIGTERM"
        : "left: SNAPSHOT_CAPABILITY_UNAVAILABLE: no qualified snapshot backend for freebsd",
    });
  }
});

test(
  "a macOS host without a usable compiler is inconclusive, never a match",
  { skip: process.platform !== "darwin" },
  () => {
    const module = new URL("./run-scenario.ts", import.meta.url).href;
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    const {runSide, judge} = await import(${JSON.stringify(module)});
    const cli = {command: process.execPath, args: ['-e', '']};
    const side = await runSide({name:'unavailable',setup(){},args(){return []}},cli,{repoRoot:process.cwd()});
    console.log(JSON.stringify(judge(side,side)));
  `,
      ],
      {
        encoding: "utf8",
        // A developer directory that does not exist makes the compiler shim fail.
        env: {
          ...process.env,
          DEVELOPER_DIR: "/nonexistent-developer-directory",
        },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      status: "inconclusive",
      reason:
        "left: SNAPSHOT_CAPABILITY_UNAVAILABLE: qualified filesystem primitives unavailable",
    });
  },
);

import { readFileSync as c4ReadSource } from "node:fs";
import { stripTypeScriptTypes as c4StripTypes } from "node:module";
import { compileFunction as c4Compile } from "node:vm";
import { createSandbox as c4CreateSandbox } from "./fixture.ts";
import { normalizeBytes as c4Normalize } from "./normalize.ts";
import { compareObservations as c4Compare } from "./diff.ts";
import type { ScenarioService as C4Service } from "./scenario.ts";
import type { C4Observation } from "./shims/survivors.ts";
import type { SideObservation as C4Side } from "./run-scenario.ts";

const c4Empty = (): C4Observation => ({
  survivors: [],
  problems: [],
  observationErrors: [],
});
const c4Positive = (): C4Observation => ({
  survivors: [{ lane: "codex", role: "shim", pid: 88001 }],
  problems: [],
  observationErrors: [],
});
const c4Side = (c4?: C4Observation): C4Side => ({
  exitCode: 0,
  signal: null,
  stdout: Buffer.alloc(0),
  stderr: Buffer.alloc(0),
  files: new Map(),
  ...(c4 ? { c4 } : {}),
});

// Only module bindings change; all production function logic runs verbatim.
const c4Cleanups: (() => void)[] = [];
test.after(() => {
  for (const cleanup of c4Cleanups) cleanup();
});

function c4Harness() {
  let now = 100,
    sequence = 0;
  const trace: string[] = [];
  const timers = new Map<number, { at: number; run: () => void }>();
  let root = "",
    failSnapshot = false,
    failDispose = false;
  const source = c4StripTypes(
    c4ReadSource(new URL("./run-scenario.ts", import.meta.url), "utf8"),
  )
    .replace(/^import\s[\s\S]*?;\s*$/gm, "")
    .replace(/^export /gm, "");
  const compiled = c4Compile(`${source}\nreturn {runSide,judge};`, [
    "path",
    "createSandbox",
    "normalizeBytes",
    "compareObservations",
    "captureServiceLifecycle",
    "copyC4",
    "snapshotTree",
    "runCli",
    "performance",
    "setTimeout",
    "clearTimeout",
    "Buffer",
  ]);
  const clock: LifecycleClock = {
    now: () => now,
    setTimeout: (run, delay = 0) => {
      const id = ++sequence;
      timers.set(id, { at: now + delay, run });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout: (id) => {
      timers.delete(id as unknown as number);
    },
  };
  const api = compiled(
    path,
    () => {
      const sandbox = c4CreateSandbox();
      c4Cleanups.push(() => sandbox.dispose());
      root = sandbox.root;
      return {
        ...sandbox,
        dispose() {
          trace.push("dispose");
          sandbox.dispose();
          if (failDispose) throw new Error("synthetic dispose failure");
        },
      };
    },
    c4Normalize,
    c4Compare,
    (service: Parameters<typeof captureServiceLifecycle>[0]) =>
      captureServiceLifecycle(service, clock),
    copyC4,
    () => {
      trace.push("snapshot");
      if (failSnapshot) throw new Error("synthetic snapshot failure");
      return new Map();
    },
    async () => {
      trace.push("cli");
      return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
      };
    },
    { now: () => now },
    clock.setTimeout,
    clock.clearTimeout,
    Buffer,
  ) as Pick<typeof import("./run-scenario.ts"), "runSide" | "judge">;
  const flush = async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve();
  };
  return {
    trace,
    api,
    flush,
    root: () => root,
    setNow(value: number) {
      now = value;
    },
    failSnapshot() {
      failSnapshot = true;
    },
    failDispose() {
      failDispose = true;
    },
    async advance(value: number) {
      now = value;
      for (const [id, timer] of timers)
        if (timer.at <= now) {
          timers.delete(id);
          timer.run();
        }
      await flush();
    },
    run(service: C4Service, patch: Partial<Scenario> = {}) {
      return api.runSide(
        {
          name: "C4:data",
          setup() {},
          services: () => service,
          args() {
            throw new Error("synthetic args failure");
          },
          ...patch,
        },
        { command: "never-launched", args: [] },
        { repoRoot: base },
      );
    },
  };
}

const c4Verdicts: [
  string,
  C4Side,
  C4Side,
  "diff" | "match" | "inconclusive",
][] = [
  ["left-only", c4Side(c4Positive()), c4Side(c4Empty()), "diff"],
  ["right-only", c4Side(c4Empty()), c4Side(c4Positive()), "diff"],
  ["both-equal", c4Side(c4Positive()), c4Side(c4Positive()), "diff"],
  ["survivor-only", c4Side(c4Positive()), c4Side(), "diff"],
  [
    "problem-only",
    c4Side({ ...c4Empty(), problems: ["survivor shim of codex: pid 88001"] }),
    c4Side(),
    "diff",
  ],
  [
    "positive with error signal and observation errors",
    {
      ...c4Side({
        ...c4Positive(),
        observationErrors: ["synthetic census error"],
      }),
      error: "synthetic cleanup failure",
      signal: "SIGTERM",
    },
    c4Side(),
    "diff",
  ],
  [
    "positive on unqualified platform",
    {
      ...c4Side(c4Positive()),
      error:
        "SNAPSHOT_CAPABILITY_UNAVAILABLE: no qualified snapshot backend for freebsd",
    },
    c4Side(),
    "diff",
  ],
  [
    "observation error only",
    c4Side({ ...c4Empty(), observationErrors: ["missing report"] }),
    c4Side(),
    "inconclusive",
  ],
  ["complete empty", c4Side(c4Empty()), c4Side(c4Empty()), "match"],
  ["legacy", c4Side(), c4Side(), "match"],
  [
    "legacy error",
    { ...c4Side(), error: "legacy failure" },
    c4Side(),
    "inconclusive",
  ],
];
for (const [name, left, right, status] of c4Verdicts) {
  test(`C4 judge ${name}`, () => {
    const verdict = judge(left, right);
    assert.equal(verdict.status, status);
    if (verdict.status === "diff") {
      assert.match(
        verdict.differences.join("\n"),
        /(?:left|right):.*survivor/i,
      );
      if (left.error)
        assert.ok(verdict.differences.join("\n").includes(left.error));
      if (left.signal) assert.match(verdict.differences.join("\n"), /SIGTERM/);
      for (const error of left.c4?.observationErrors ?? [])
        assert.ok(verdict.differences.join("\n").includes(error));
    }
  });
}

test("C4 consumer scan report finish normalization disposal judge order retains positives", async () => {
  const h = c4Harness();
  const report = c4Positive();
  const exact = Buffer.from("2026-11-07T12:00:00Z");
  const result = await h.run(
    {
      observationDeadlineMs: 120,
      ownershipDeadlineMs: 150,
      observeSurvivors(deadline) {
        h.trace.push("scan");
        assert.equal(deadline, 120);
        h.trace.push("report");
        return report;
      },
      finish() {
        h.trace.push("finish/release");
        return { records: {}, exactRecords: { "shim-records": exact } };
      },
    },
    {
      normalize(observation) {
        h.trace.push("normalize");
        observation.c4 = c4Empty();
        observation.exactRecords?.clear();
      },
    },
  );
  h.trace.push("judge");
  assert.deepEqual(h.trace, [
    "scan",
    "report",
    "finish/release",
    "normalize",
    "dispose",
    "judge",
  ]);
  assert.deepEqual(result.c4, report);
  exact.fill(0);
  assert.equal(
    result.exactRecords?.get("shim-records")?.toString(),
    "2026-11-07T12:00:00Z",
  );
  assert.equal(existsSync(h.root()), false);
  assert.equal(h.api.judge(result, result).status, "diff");
});
for (const defect of ["finish", "normalize", "dispose", "snapshot"] as const) {
  test(`C4 consumer delivered positive survives ${defect} failure`, async () => {
    const h = c4Harness();
    let finishes = 0;
    if (defect === "dispose") h.failDispose();
    if (defect === "snapshot") h.failSnapshot();
    const result = await h.run(
      {
        observationDeadlineMs: 120,
        ownershipDeadlineMs: 150,
        observeSurvivors: c4Positive,
        finish() {
          finishes++;
          if (defect === "finish") throw new Error("synthetic finish failure");
          return { records: {} };
        },
      },
      {
        ...(defect === "snapshot" ? { args: () => [] } : {}),
        normalize() {
          if (defect === "normalize")
            throw new Error("synthetic normalize failure");
        },
      },
    );
    assert.equal(finishes, 1);
    assert.equal(existsSync(h.root()), false);
    assert.deepEqual(result.c4?.survivors, c4Positive().survivors);
    assert.equal(h.api.judge(result, result).status, "diff");
  });
}
for (const defect of [
  "missing-report",
  "bad-survivor-neighbor",
  "bad-problems",
  "bad-errors",
] as const) {
  test(`C4 consumer validates ${defect} without erasing valid entries`, async () => {
    const h = c4Harness();
    let finishes = 0;
    const raw: unknown =
      defect === "missing-report"
        ? undefined
        : defect === "bad-survivor-neighbor"
          ? {
              ...c4Positive(),
              survivors: [...c4Positive().survivors, { pid: -1 }],
            }
          : defect === "bad-problems"
            ? { ...c4Positive(), problems: ["retained positive problem", 99] }
            : { ...c4Positive(), observationErrors: null };
    const result = await h.run({
      observationDeadlineMs: 120,
      ownershipDeadlineMs: 150,
      observeSurvivors: () => raw as C4Observation,
      finish() {
        finishes++;
        return { records: {} };
      },
    });
    assert.equal(finishes, 1);
    assert.ok(
      result.c4?.observationErrors.length,
      "malformed report needs explicit observation error",
    );
    if (defect !== "missing-report") {
      assert.deepEqual(result.c4?.survivors, c4Positive().survivors);
      assert.equal(h.api.judge(result, result).status, "diff");
    }
    if (defect === "bad-problems")
      assert.ok(result.c4?.problems.includes("retained positive problem"));
  });
}
test("C4 consumer detaches late array mutation and protects exact records from generic masks", async () => {
  const h = c4Harness();
  const raw = {
    survivors: [...c4Positive().survivors],
    problems: ["retained"],
    observationErrors: [] as string[],
  };
  const result = await h.run({
    observationDeadlineMs: 120,
    ownershipDeadlineMs: 150,
    observeSurvivors: () => raw,
    finish() {
      raw.survivors.length = 0;
      raw.problems.length = 0;
      return {
        records: { legacy: "2026-11-07T12:00:00Z" },
        exactRecords: { "shim-records": "2026-11-07T12:00:00Z" },
      };
    },
  });
  assert.deepEqual(result.c4?.survivors, c4Positive().survivors);
  assert.deepEqual(result.c4?.problems, ["retained"]);
  assert.equal(
    result.exactRecords?.get("shim-records")?.toString(),
    "2026-11-07T12:00:00Z",
  );
  assert.notEqual(
    result.records?.get("legacy")?.toString(),
    "2026-11-07T12:00:00Z",
  );
});
for (const mode of [
  "pending",
  "expired",
  "resolved-late",
  "rejected-late",
  "reject",
] as const) {
  test(`C4 consumer ${mode} observer still attempts finish in original owner budget`, async () => {
    const h = c4Harness();
    let finishes = 0,
      scans = 0;
    let resolve!: (value: C4Observation) => void,
      reject!: (error: Error) => void;
    const observer = new Promise<C4Observation>((a, b) => {
      resolve = a;
      reject = b;
    });
    if (mode === "expired") h.setNow(120);
    let result: C4Side | undefined;
    const pending = h
      .run({
        observationDeadlineMs: 120,
        ownershipDeadlineMs: 150,
        observeSurvivors() {
          scans++;
          if (mode === "reject")
            return Promise.reject(new Error("synthetic observer rejection"));
          return observer;
        },
        finish() {
          finishes++;
          return { records: {} };
        },
      })
      .then((r) => {
        result = r;
      });
    await h.flush();
    await h.advance(120);
    if (mode === "resolved-late") resolve(c4Positive());
    if (mode === "rejected-late" && scans > 0)
      reject(new Error("late synthetic rejection"));
    await h.flush();
    assert.equal(finishes, 1);
    assert.ok(result, "observer must not block finish/disposal");
    assert.equal(existsSync(h.root()), false);
    assert.equal(scans, mode === "expired" ? 0 : 1);
    assert.ok(
      result.c4?.observationErrors.length,
      "expiry/rejection is not clean absence",
    );
    assert.equal(
      result.c4?.survivors.length,
      0,
      "late evidence must not be accepted",
    );
    await pending;
  });
}
for (const metadata of ["missing", "reversed", "nan"] as const) {
  test(`C4 consumer ${metadata} deadlines attempt pending finish without new budget`, async () => {
    const h = c4Harness();
    let finishes = 0,
      scans = 0,
      result: C4Side | undefined;
    const pending = h
      .run({
        ...(metadata === "missing"
          ? {}
          : {
              observationDeadlineMs: metadata === "nan" ? NaN : 160,
              ownershipDeadlineMs: 150,
            }),
        observeSurvivors() {
          scans++;
          return c4Positive();
        },
        finish() {
          finishes++;
          return new Promise(() => {});
        },
      })
      .then((r) => {
        result = r;
      });
    await h.flush();
    assert.equal(finishes, 1);
    assert.equal(scans, 0);
    assert.ok(
      result?.c4?.observationErrors.length,
      "invalid metadata must settle without invented wait budget",
    );
    assert.equal(existsSync(h.root()), false);
    await pending;
  });
}
test("C4 consumer pending finish retains delivered positive and expires at original ownership cutoff", async () => {
  const h = c4Harness();
  let finishes = 0,
    result: C4Side | undefined;
  const pending = h
    .run({
      observationDeadlineMs: 120,
      ownershipDeadlineMs: 150,
      observeSurvivors: c4Positive,
      finish() {
        finishes++;
        return new Promise(() => {});
      },
    })
    .then((r) => {
      result = r;
    });
  await h.flush();
  await h.advance(150);
  assert.equal(finishes, 1);
  assert.ok(result, "finish wait must end at original ownership cutoff");
  assert.deepEqual(result.c4?.survivors, c4Positive().survivors);
  assert.ok(
    result.error || result.c4?.observationErrors.length,
    "cleanup timeout must remain explicit",
  );
  assert.equal(existsSync(h.root()), false);
  assert.equal(h.api.judge(result, result).status, "diff");
  await pending;
});
test("C4 consumer captures deadlines at acquisition before args can mutate service", async () => {
  const h = c4Harness();
  let received = 0;
  const service: C4Service = {
    observationDeadlineMs: 120,
    ownershipDeadlineMs: 150,
    observeSurvivors(deadline) {
      received = deadline;
      return c4Positive();
    },
    finish: () => ({ records: {} }),
  };
  const result = await h.run(service, {
    args() {
      service.observationDeadlineMs = 999;
      service.ownershipDeadlineMs = 1000;
      throw new Error("synthetic args failure");
    },
  });
  assert.equal(received, 120);
  assert.equal(h.api.judge(result, result).status, "diff");
});
test("C4 consumer exact record collision is explicit", async () => {
  const h = c4Harness();
  const result = await h.run(
    {
      observationDeadlineMs: 120,
      ownershipDeadlineMs: 150,
      observeSurvivors: c4Empty,
      finish: () => ({
        records: { duplicate: "a" },
        exactRecords: { duplicate: "b" },
      }),
    },
    { args: () => [] },
  );
  assert.match(result.error ?? "", /collision|duplicate/i);
  assert.equal(h.api.judge(result, result).status, "inconclusive");
});
test("C4 consumer legacy service remains compatible without observer", async () => {
  const h = c4Harness();
  let finishes = 0;
  const result = await h.run(
    {
      finish() {
        finishes++;
        return { records: { legacy: "same" } };
      },
    },
    { args: () => [] },
  );
  assert.equal(finishes, 1);
  assert.equal(result.records?.get("legacy")?.toString(), "same");
  assert.equal(h.api.judge(result, result).status, "match");
  assert.equal(existsSync(h.root()), false);
});

test("C4 consumer actual args boundary observes before finish without CLI launch", async () => {
  const trace: string[] = [];
  let root = "";
  const result = await runSide(
    {
      name: "C4:actual",
      setup(ctx) {
        root = ctx.sandbox.root;
      },
      args() {
        throw new Error("synthetic args failure");
      },
      services: () => ({
        observationDeadlineMs: performance.now() + 10000,
        ownershipDeadlineMs: performance.now() + 20000,
        observeSurvivors() {
          trace.push("observe");
          return c4Positive();
        },
        finish() {
          trace.push("finish");
          return { records: {} };
        },
      }),
    },
    { command: "never-launched", args: [] },
    opts,
  );
  assert.equal(existsSync(root), false);
  assert.deepEqual(trace, ["observe", "finish"]);
  assert.equal(judge(result, result).status, "diff");
});
test("C4 consumer observer cutoff leaves original reserve for pending finish", async () => {
  const h = c4Harness();
  let finishes = 0,
    result: C4Side | undefined;
  const pending = h
    .run({
      observationDeadlineMs: 120,
      ownershipDeadlineMs: 150,
      observeSurvivors: () => new Promise(() => {}),
      finish() {
        finishes++;
        return new Promise(() => {});
      },
    })
    .then((r) => {
      result = r;
    });
  await h.flush();
  await h.advance(120);
  assert.equal(
    finishes,
    1,
    "observation expiry must attempt release within reserve",
  );
  assert.equal(
    Boolean(result),
    false,
    "valid cleanup reserve must remain available",
  );
  await h.advance(150);
  assert.ok(result, "no second relative ownership budget");
  assert.ok(result.c4?.observationErrors.length);
  assert.equal(existsSync(h.root()), false);
  await pending;
});
test("C4 consumer missing survivor array retains valid problem evidence", async () => {
  const h = c4Harness();
  const result = await h.run({
    observationDeadlineMs: 120,
    ownershipDeadlineMs: 150,
    observeSurvivors: () =>
      ({
        survivors: null,
        problems: ["survivor shim of codex: pid 88001"],
        observationErrors: [],
      }) as unknown as C4Observation,
    finish: () => ({ records: {} }),
  });
  assert.deepEqual(result.c4?.problems, ["survivor shim of codex: pid 88001"]);
  assert.ok(result.c4?.observationErrors.length);
  assert.equal(h.api.judge(result, result).status, "diff");
});
test("C4 judge diagnostics preserve left then right errors after positive evidence", () => {
  assert.deepEqual(
    judge(
      { ...c4Side(c4Positive()), error: "cleanup error" },
      {
        ...c4Side({ ...c4Empty(), observationErrors: ["observation error"] }),
        signal: "SIGTERM",
      },
    ),
    {
      status: "diff",
      differences: [
        "left: survivor shim of codex: pid 88001",
        "left: cleanup error",
        "right: terminated by signal SIGTERM",
        "right: observation error",
      ],
    },
  );
});

import { findSurvivors as c4FindSurvivors } from "./shims/survivors.ts";
test("C4 consumer production scan propagates retained positive after record removal", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "c4-consumed-data-"));
  const trace: string[] = [];
  try {
    writeFileSync(
      path.join(dir, "descendant-88002.record.json"),
      JSON.stringify({
        role: "descendant",
        lane: "codex",
        pid: 88002,
        parentPid: 88001,
        heartbeat: "descendant-88002.hb",
      }),
    );
    const result = await runSide(
      {
        name: "C4:consumed",
        setup() {},
        args() {
          throw new Error("synthetic args failure");
        },
        services: () => ({
          observationDeadlineMs: performance.now() + 10000,
          ownershipDeadlineMs: performance.now() + 20000,
          async observeSurvivors(deadlineMs) {
            trace.push("scan");
            const report = await c4FindSurvivors(dir, {
              scope: "owned-consumed-data",
              baseline: [],
              instances: [
                {
                  lane: "codex",
                  role: "descendant",
                  pid: 88002,
                  creationTime: "999",
                  parentPid: 88001,
                },
              ],
              graceMs: 0,
              deadlineMs,
              observe: async () => ({
                scope: "owned-consumed-data",
                complete: true,
                members: [{ pid: 88002, creationTime: "999", state: "live" }],
                errors: [],
              }),
            });
            trace.push("report");
            return report;
          },
          finish() {
            trace.push("finish/release");
            rmSync(dir, { recursive: true, force: true });
            return { records: {} };
          },
        }),
        normalize() {
          trace.push("normalize");
        },
      },
      { command: "never-launched", args: [] },
      opts,
    );
    assert.equal(existsSync(dir), false);
    assert.deepEqual(trace, ["scan", "report", "finish/release", "normalize"]);
    assert.deepEqual(
      result.c4?.survivors,
      [{ lane: "codex", role: "descendant", pid: 88002 }],
      "expected a survivor through production scan and actual consumer",
    );
    assert.equal(judge(result, result).status, "diff");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
