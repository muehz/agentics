import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  utimesSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { withWindowsContainment } from "../../process/testing/windows-containment.ts";
import { installShims } from "./install.ts";
import { shimRecordsArtifact } from "./records.ts";
import {
  findSurvivors,
  survivorProblems,
  killRecorded,
  type SurvivorCensus,
  type SurvivorInstance,
  type C4Observation,
} from "./survivors.ts";
import { runSide, judge, type SideObservation } from "../run-scenario.ts";

assert.ok(
  (process.platform === "win32" &&
    process.env.AGENTICS_SHIM_SUITE_CONTAINED === "windows-job") ||
    (process.platform === "linux" &&
      process.env.AGENTICS_POSIX_LIFECYCLE_CONTAINER === "1" &&
      process.env.AGENTICS_SHIM_SUITE_CONTAINED === "linux-namespace"),
  "use the fixed owned survivor runner; markers alone are not ownership evidence",
);
const here = dirname(fileURLToPath(import.meta.url)),
  root = resolve(here, "../../..");
const home = mkdtempSync(join(tmpdir(), "agentics-c4-owned-"));
const environment: Record<string, string> = {};
for (const name of [
  "SYSTEMROOT",
  "WINDIR",
  "PATH",
  "PATHEXT",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
]) {
  const entry = Object.entries(process.env).find(
    ([key, value]) => key.toUpperCase() === name && value !== undefined,
  );
  if (entry) environment[name] = entry[1]!;
}
Object.assign(environment, {
  AGENTICS_SHIM_SUITE_CONTAINED: process.env.AGENTICS_SHIM_SUITE_CONTAINED,
  AGENTICS_POSIX_LIFECYCLE_CONTAINER:
    process.env.AGENTICS_POSIX_LIFECYCLE_CONTAINER ?? "",
  GH_TOKEN: "fake-c4-only",
});
const preparation = {
  phase: "installer-before-observation",
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  start: performance.now(),
  end: 0,
};
let installed: Awaited<ReturnType<typeof installShims>>;
try {
  installed = await installShims(join(home, "install"), {
    lanes: ["claude"],
    env: environment,
  });
  preparation.end = performance.now();
} catch (error) {
  process.stderr.write("C4_QUALIFICATION_HELD: installer preparation\n");
  rmSync(home, { recursive: true, force: true });
  throw error;
}
test.after(() => rmSync(home, { recursive: true, force: true }));

type Member = SurvivorCensus["members"][number];
type Row = {
  role: "shim" | "descendant";
  lane: "claude" | "codex" | "copilot";
  pid: number;
  parentPid?: number;
  heartbeat: string;
};
type Frame = {
  phase: string;
  pid?: number;
  status?: number | null;
  signal?: string | null;
  stdout?: string;
  stderr?: string;
  closed?: boolean;
  records?: Row[];
  lateFile?: boolean;
  lateBytes?: string;
};
type Control = {
  send(payload: string): Promise<void>;
  nextFrame(): Promise<unknown>;
  snapshot(): Promise<readonly Member[]>;
};
const key = (member: { pid: number; creationTime: string }) =>
  `${member.pid}:${member.creationTime}`;
function procMembers(): Member[] {
  assert.equal(process.platform, "linux");
  assert.equal(process.env.AGENTICS_POSIX_LIFECYCLE_CONTAINER, "1");
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .flatMap((name) => {
      try {
        const raw = readFileSync(`/proc/${name}/stat`, "utf8"),
          fields = raw.slice(raw.lastIndexOf(")") + 2).split(" "),
          state = fields[0],
          creationTime = fields[19];
        assert.ok(creationTime && /^\d+$/.test(creationTime));
        assert.ok(
          state && /^[RSDTtIWPKZXx]$/.test(state),
          "unqualified native process state",
        );
        return [
          {
            pid: Number(name),
            creationTime,
            state:
              state === "Z"
                ? ("zombie" as const)
                : state === "X" || state === "x"
                  ? ("terminated" as const)
                  : ("live" as const),
          },
        ];
      } catch (error) {
        if (
          ["ENOENT", "ESRCH"].includes(
            (error as NodeJS.ErrnoException).code ?? "",
          )
        )
          return [];
        throw error;
      }
    });
}
async function bounded<T>(pending: Promise<T>, deadline: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(Error("fixed survivor owner cutoff")),
          Math.max(0, deadline - performance.now()),
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
function persist(t: TestContext, mode: string, receipt: unknown) {
  t.diagnostic("C4_RECEIPT " + JSON.stringify(receipt));
  if (process.platform === "win32") {
    assert.ok(process.env.AGENTICS_C4_EVIDENCE);
    writeFileSync(
      join(process.env.AGENTICS_C4_EVIDENCE!, `${mode}-receipt.json`),
      JSON.stringify(receipt, null, 2),
    );
  }
}
let qualificationHeld = false;
async function run(
  t: TestContext,
  mode: "leak" | "stale" | "stopped" | "sleep" | "pending",
) {
  if (qualificationHeld)
    throw Error("C4_QUALIFICATION_HELD: earlier native prerequisite failed");
  const dir = join(home, randomUUID()),
    records = join(dir, "records"),
    cwd = join(dir, "cwd");
  mkdirSync(records, { recursive: true });
  mkdirSync(cwd);
  const script = join(dir, "script.json"),
    responder = join(dir, "pending.mjs");
  writeFileSync(
    script,
    JSON.stringify({
      rules: [
        {
          match: "",
          responses: [
            mode === "stopped"
              ? { mode: "exit", code: 0 }
              : mode === "sleep"
                ? { mode: "sleep", ms: 4000 }
                : { mode: "sleep", ms: 600, descendant: true },
          ],
        },
      ],
    }),
  );
  writeFileSync(
    join(dir, "pending.json"),
    JSON.stringify({
      ready: join(dir, "pending-ready"),
      release: join(records, "release"),
    }),
  );
  writeFileSync(
    responder,
    "import {existsSync,readFileSync,writeFileSync} from 'node:fs';const cfg=JSON.parse(readFileSync(new URL('./pending.json',import.meta.url),'utf8'));export default ()=>new Promise(resolve=>{writeFileSync(cfg.ready,'ready');const end=performance.now()+6000;const timer=setInterval(()=>{if(existsSync(cfg.release)||performance.now()>=end){clearInterval(timer);resolve({stdout:'C4-LATE-SENTINEL',files:{'late.txt':'C4-LATE-SENTINEL'}});}},50);});",
  );
  const env = {
    ...installed.env,
    AGENTICS_EVAL_SHIM_DIR: records,
    AGENTICS_EVAL_SHIM_SCRIPT: script,
    ...(mode === "pending" ? { AGENTICS_EVAL_SHIM_RESPONDER: responder } : {}),
  };
  const scope = "c4-owned-" + randomUUID(),
    entry = performance.now(),
    observationDeadlineMs = entry + 9000,
    ownershipDeadlineMs = entry + 14000;
  const trace: string[] = [];
  const receipt: Record<string, unknown> = {
    mode,
    scope,
    preparation,
    entry,
    observationDeadlineMs,
    ownershipDeadlineMs,
  };
  let side: SideObservation | undefined,
    scan: C4Observation | undefined,
    after: Frame | undefined;
  const exercise = async (control: Control) => {
    const boot = (await control.nextFrame()) as Frame;
    assert.equal(boot.phase, "boot");
    const baseline = (await control.snapshot()).filter(
      (member) => member.state === "live",
    );
    receipt.baseline = baseline;
    assert.ok(
      baseline.some((member) => member.pid === boot.pid),
      "retained probe absent from native baseline",
    );
    await control.send(JSON.stringify({ op: "run" }));
    const ready = (await control.nextFrame()) as Frame;
    assert.equal(ready.phase, "ready");
    receipt.ready = ready;
    const native = await control.snapshot();
    receipt.readinessNative = native;
    const instances: SurvivorInstance[] = [];
    for (const row of ready.records ?? []) {
      const member = native.find(
        (member) => member.pid === row.pid && member.state === "live",
      );
      if (member)
        instances.push({
          lane: row.lane,
          role: row.role,
          pid: member.pid,
          creationTime: member.creationTime,
          ...(row.parentPid ? { parentPid: row.parentPid } : {}),
        });
    }
    receipt.instances = instances;
    if (mode === "leak" || mode === "stale") {
      assert.ok(
        instances.some((instance) => instance.role === "descendant"),
        "descendant native readiness binding unavailable",
      );
      await control.send(JSON.stringify({ op: "wait" }));
      const ended = (await control.nextFrame()) as Frame;
      receipt.shimEnded = ended;
      assert.equal(ended.status, 0);
      assert.equal(ended.signal, null);
    } else if (mode !== "stopped")
      assert.ok(
        instances.some((instance) => instance.role === "shim"),
        "shim native readiness binding unavailable",
      );
    const observe = async (): Promise<SurvivorCensus> => {
      const members = await control.snapshot();
      if (mode === "stale") {
        const descendant = (ready.records ?? []).find(
          (row) => row.role === "descendant",
        );
        assert.ok(descendant);
        const leaf = join(records, descendant.heartbeat);
        writeFileSync(leaf, "0");
        utimesSync(leaf, new Date(0), new Date(0));
        receipt.staleHeartbeat = {
          pid: descendant.pid,
          mtimeMs: statSync(leaf).mtimeMs,
        };
      }
      (
        (receipt.censuses as unknown[]) ?? (receipt.censuses = [] as unknown[])
      ).push(members);
      return { scope, complete: true, members, errors: [] };
    };
    const options = {
      scope,
      baseline,
      instances,
      deadlineMs: observationDeadlineMs,
      graceMs: 0,
      observe,
    };
    scan = await findSurvivors(records, options);
    receipt.directScan = scan;
    side = await runSide(
      {
        name: "C4:owned-native",
        setup() {},
        args() {
          throw Error("fixed C4 argument boundary");
        },
        services: () => ({
          observationDeadlineMs,
          ownershipDeadlineMs,
          async observeSurvivors(deadlineMs) {
            trace.push("scan");
            assert.equal(
              existsSync(join(records, "release")),
              false,
              "release preceded production scan",
            );
            const report = await survivorProblems(records, {
              ...options,
              deadlineMs,
            });
            trace.push("report");
            return report;
          },
          async finish() {
            trace.push("finish/release");
            await killRecorded(records);
            return {
              records: {},
              exactRecords: {
                "shim-records": shimRecordsArtifact(records, [
                  { from: dir, to: "fixture" },
                  { from: home, to: "installation" },
                ]),
              },
            };
          },
        }),
        normalize() {
          trace.push("normalize");
        },
      },
      { command: "never-launched", args: [] },
      { repoRoot: root },
    );
    receipt.side = side;
    receipt.trace = trace;
    receipt.preReleaseNative = receipt.censuses;
    await delay(450);
    await control.send(
      JSON.stringify({ op: mode === "pending" ? "wait" : "state" }),
    );
    after = (await control.nextFrame()) as Frame;
    receipt.afterRelease = after;
    const postScanNative = await control.snapshot();
    receipt.postScanNative = postScanNative;
    receipt.sameInstanceAfterRelease = instances.filter((instance) =>
      postScanNative.some(
        (member) => member.state === "live" && key(member) === key(instance),
      ),
    );
    return JSON.stringify({ mode, scope });
  };
  try {
    if (process.platform === "win32") {
      const result = await withWindowsContainment(
        {
          command: process.execPath,
          args: [join(here, "survivors-probe.ts"), mode, dir],
          cwd: root,
          env,
          timeoutMs: 15000,
          observationTimeoutMs: 10000,
        },
        async (control) => {
          try {
            return await exercise({
              ...control,
              snapshot: async () =>
                (await control.snapshot()).map((member) => ({
                  ...member,
                  state: "live" as const,
                })),
            });
          } finally {
            if (existsSync(records))
              writeFileSync(join(records, "release"), "");
          }
        },
      );
      receipt.owner = result;
      persist(t, mode, receipt);
      assert.equal(
        result.cleanup.confirmedEmpty,
        true,
        "inner Job terminal cleanup unconfirmed",
      );
      assert.deepEqual(result.cleanup.errors, []);
      for (const field of [
        "startupError",
        "observationError",
        "snapshotError",
        "checkpointError",
      ] as const)
        assert.equal(
          result[field],
          undefined,
          `C4_QUALIFICATION_HELD: ${field}`,
        );
    } else {
      const outerBaseline = procMembers().filter(
        (member) => member.state === "live",
      );
      receipt.outerBaseline = outerBaseline;
      const child = spawn(
        process.execPath,
        [join(here, "survivors-probe.ts"), mode, dir],
        { cwd: root, env, stdio: ["pipe", "pipe", "pipe"] },
      );
      const errors: string[] = [];
      child.stderr.on("data", (bytes) => {
        errors.push(bytes.toString());
      });
      child.stdin.on("error", () => {});
      const closed = new Promise<void>((accept, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => {
          receipt.probeExit = { code, signal };
          accept();
        });
      });
      void closed.catch(() => {});
      const queue: unknown[] = [];
      let waiter: ((value: unknown) => void) | undefined;
      const lines = createInterface({ input: child.stdout });
      lines.on("line", (line) => {
        const frame = JSON.parse(line);
        assert.equal(frame.kind, "data");
        if (waiter) {
          const accept = waiter;
          waiter = undefined;
          accept(frame.payload);
        } else queue.push(frame.payload);
      });
      const control: Control = {
        snapshot: async () => procMembers(),
        send: async (payload) => {
          await new Promise<void>((accept, reject) =>
            child.stdin.write(
              JSON.stringify({ kind: "data", payload: JSON.parse(payload) }) +
                "\n",
              (error) => (error ? reject(error) : accept()),
            ),
          );
        },
        nextFrame: () =>
          bounded(
            queue.length
              ? Promise.resolve(queue.shift())
              : new Promise((accept) => {
                  waiter = accept;
                }),
            observationDeadlineMs,
          ),
      };
      try {
        await exercise(control);
      } finally {
        if (existsSync(records)) writeFileSync(join(records, "release"), "");
        try {
          await control.send(JSON.stringify({ op: "done" }));
        } finally {
          child.stdin.end();
        }
        await bounded(closed, ownershipDeadlineMs);
        lines.close();
        receipt.probeStderr = errors;
        assert.deepEqual(
          receipt.probeExit,
          { code: 0, signal: null },
          "C4_QUALIFICATION_HELD: probe terminal status",
        );
        let remaining: Member[] = [];
        do {
          remaining = procMembers().filter(
            (member) =>
              member.state === "live" &&
              !outerBaseline.some((base) => key(base) === key(member)),
          );
          if (!remaining.length) break;
          await delay(20);
        } while (performance.now() < ownershipDeadlineMs);
        receipt.postCleanupNative = procMembers();
        receipt.cleanupConfirmed = remaining.length === 0;
        persist(t, mode, receipt);
        assert.deepEqual(
          remaining,
          [],
          "exact namespace has new live members after independent cleanup",
        );
      }
    }
    rmSync(records, { recursive: true, force: true });
    assert.ok(
      side && scan && after,
      "C4_QUALIFICATION_HELD: native observation incomplete",
    );
    receipt.judgeAfterCleanup = judge(side, side);
    persist(t, mode, receipt);
    return { side, scan, after, receipt };
  } catch (error) {
    qualificationHeld = true;
    process.stderr.write("C4_QUALIFICATION_HELD: native setup/ownership\n");
    persist(t, mode, { ...receipt, failure: String(error) });
    throw error;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const leakAssertions = (result: Awaited<ReturnType<typeof run>>) => {
  assert.ok(
    result.scan.survivors.some((value) => value.role === "descendant"),
    "expected a survivor from production native scan",
  );
  assert.ok(
    result.side.c4?.survivors.some((value) => value.role === "descendant"),
    "expected a survivor retained by actual runSide",
  );
  assert.equal(
    judge(result.side, result.side).status,
    "diff",
    "native leak must propagate DIFF after terminal cleanup",
  );
};
test(
  "C4 positive control: retained descendant",
  { timeout: 20000 },
  async (t) => {
    leakAssertions(await run(t, "leak"));
  },
);
test(
  "negative: C4 leak propagates DIFF after cleanup",
  { timeout: 20000 },
  async (t) => {
    const result = await run(t, "leak");
    leakAssertions(result);
    assert.equal(result.side.error, "fixed C4 argument boundary");
  },
);
test("negative: C4 scans before release", { timeout: 20000 }, async (t) => {
  const result = await run(t, "leak");
  leakAssertions(result);
  assert.deepEqual(result.receipt.trace, [
    "scan",
    "report",
    "finish/release",
    "normalize",
  ]);
});
test(
  "C4 stopped instance has complete empty observation",
  { timeout: 20000 },
  async (t) => {
    const result = await run(t, "stopped");
    assert.deepEqual(result.scan, {
      survivors: [],
      problems: [],
      observationErrors: [],
    });
    assert.deepEqual(result.side.c4, {
      survivors: [],
      problems: [],
      observationErrors: [],
    });
  },
);
test(
  "negative: C4 stale heartbeat live instance remains DIFF",
  { timeout: 20000 },
  async (t) => {
    const result = await run(t, "stale");
    leakAssertions(result);
    assert.equal(
      (result.receipt.staleHeartbeat as { mtimeMs: number }).mtimeMs,
      0,
    );
  },
);
test(
  "C4 release stops shim sleep and pending responder",
  { timeout: 40000 },
  async (t) => {
    const failures: Error[] = [];
    for (const mode of ["sleep", "pending"] as const) {
      const result = await run(t, mode);
      try {
        assert.equal(
          result.after.status,
          70,
          `${mode}: cooperative release must exit70; unchanged sleep is live / pending responder prints late answer`,
        );
        assert.equal(
          result.after.stderr,
          "shim released\n",
          `${mode}: exact release diagnostic`,
        );
        assert.equal(
          result.after.stdout,
          "",
          `${mode}: late shim-mediated answer must be suppressed`,
        );
        assert.equal(
          result.after.lateFile,
          false,
          `${mode}: late shim-mediated file must be suppressed`,
        );
        assert.equal(judge(result.side, result.side).status, "diff");
      } catch (error) {
        failures.push(error as Error);
      }
    }
    if (failures.length)
      throw new AggregateError(
        failures,
        "both cooperative release variants retained before independent terminal cleanup",
      );
  },
);
