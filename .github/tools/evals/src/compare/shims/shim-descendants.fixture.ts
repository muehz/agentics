import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createInterface } from "node:readline";
import { withWindowsContainment } from "../../process/testing/windows-containment.ts";

const here = dirname(fileURLToPath(import.meta.url)),
  root = resolve(here, "../../..");
assert.ok(
  (process.platform === "win32" &&
    process.env.AGENTICS_SHIM_SUITE_CONTAINED === "windows-job") ||
    (process.platform === "linux" &&
      process.env.AGENTICS_POSIX_LIFECYCLE_CONTAINER === "1" &&
      process.env.AGENTICS_SHIM_SUITE_CONTAINED === "linux-namespace"),
  "descendant fixtures require the fixed owned runner; a marker is not ownership proof",
);
type Member = {
  pid: number;
  creationTime: string;
  state?: string;
  ppid?: number;
  group?: number;
};
type Descendant = {
  pid: number;
  parentPid: number;
  role: string;
  lane: string;
  heartbeat: string;
  complete: boolean;
};
type Observation = {
  phase: string;
  positive: boolean;
  shimPid: number;
  status: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  descendant: Descendant | null;
  atOutput: Descendant | null;
  shimRecords: { role: string; pid: number; env: Record<string, string> }[];
};
type Control = {
  send(payload: string): Promise<void>;
  nextFrame(): Promise<unknown>;
  snapshot(): Promise<readonly Member[]>;
};
function procMembers(): Member[] {
  return readdirSync("/proc")
    .filter((n) => /^\d+$/.test(n))
    .flatMap((n) => {
      try {
        const raw = readFileSync(`/proc/${n}/stat`, "utf8"),
          fields = raw.slice(raw.lastIndexOf(")") + 2).split(" ");
        return [
          {
            pid: Number(n),
            creationTime: fields[19]!,
            state: fields[0],
            ppid: Number(fields[1]),
            group: Number(fields[2]),
          },
        ];
      } catch (cause) {
        if (
          ["ENOENT", "ESRCH"].includes(
            (cause as NodeJS.ErrnoException).code ?? "",
          )
        )
          return [];
        throw cause;
      }
    });
}
const live = (members: readonly Member[]) =>
  members.filter((m) => m.state !== "Z");
const identity = (member: Member) => `${member.pid}:${member.creationTime}`;
type Receipt = {
  baseline: readonly Member[];
  started: readonly Member[];
  before: readonly Member[];
  after: readonly Member[];
  precleanup: readonly Member[];
  end: readonly Member[];
  observation: Observation;
  afterWait: Observation;
  ended: boolean;
};
async function observe(
  control: Control,
  scenario: string,
  trace: Partial<Receipt>,
): Promise<Receipt> {
  const boot = (await control.nextFrame()) as { phase: string; pid: number };
  assert.equal(boot.phase, "boot");
  const baseline = await control.snapshot();
  trace.baseline = baseline;
  assert.ok(baseline.some((m) => m.pid === boot.pid));
  await control.send(JSON.stringify({ op: "run" }));
  const startedFrame = (await control.nextFrame()) as {
    phase: string;
    shimPid: number;
  };
  assert.equal(startedFrame.phase, "started");
  const started = await control.snapshot();
  trace.started = started;
  const observation = (await control.nextFrame()) as Observation;
  assert.equal(observation.phase, "observation");
  const before = await control.snapshot();
  Object.assign(trace, { observation, before });
  await control.send(JSON.stringify({ op: "wait" }));
  const afterWait = (await control.nextFrame()) as Observation;
  assert.equal(afterWait.phase, "observation");
  await delay(130);
  const after = await control.snapshot();
  Object.assign(trace, { afterWait, after });
  // Preserve positive leak evidence before the cooperative request or terminal Job/namespace teardown.
  const precleanup = await control.snapshot();
  trace.precleanup = precleanup;
  if (scenario.endsWith("remove")) {
    await control.send(JSON.stringify({ op: "remove" }));
    assert.equal(
      ((await control.nextFrame()) as { phase: string }).phase,
      "removed",
    );
  } else if (!scenario.endsWith("-leak")) {
    await control.send(JSON.stringify({ op: "release" }));
    assert.equal(
      ((await control.nextFrame()) as { phase: string }).phase,
      "released",
    );
  }
  let end = await control.snapshot();
  const target = observation.descendant?.pid;
  if (!scenario.endsWith("-leak") && target) {
    const deadline = Date.now() + 2500;
    while (live(end).some((m) => m.pid === target) && Date.now() < deadline) {
      await delay(30);
      end = await control.snapshot();
    }
  }
  const ended =
    target !== undefined && !live(end).some((m) => m.pid === target);
  Object.assign(trace, { end, ended });
  return {
    baseline,
    started,
    before,
    after,
    precleanup,
    end,
    observation,
    afterWait,
    ended,
  };
}
async function run(t: TestContext, scenario: string): Promise<Receipt> {
  const dir = mkdtempSync(join(tmpdir(), "agentics-shim-desc-"));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (e): e is [string, string] => e[1] !== undefined,
    ),
  );
  let receipt: Receipt | undefined;
  const trace: Partial<Receipt> = {};
  const args = [join(here, "shim-descendant-probe.ts"), scenario, dir];
  if (process.platform === "win32") {
    const result = await withWindowsContainment(
      { command: process.execPath, args, cwd: root, env, timeoutMs: 15000 },
      async (control) => {
        receipt = await observe(control, scenario, trace);
        return JSON.stringify(receipt);
      },
    );
    t.diagnostic(JSON.stringify({ scenario, trace, receipt, result }));
    assert.equal(result.cleanup.confirmedEmpty, true);
    assert.deepEqual(result.cleanup.errors, []);
    for (const field of [
      "startupError",
      "observationError",
      "snapshotError",
      "checkpointError",
    ] as const)
      assert.equal(result[field], undefined, `native probe ${field}`);
    assert.ok(receipt, "native observation missing");
    if (scenario.endsWith("-leak") && receipt.observation.descendant)
      assert.ok(
        result.survivors?.some(
          (m) => m.pid === receipt!.observation.descendant?.pid,
        ),
        "positive survivor missing from held precleanup result",
      );
    rmSync(dir, { recursive: true, force: true });
    return receipt;
  }
  const outerBaseline = live(procMembers());
  const child = spawn(process.execPath, args, {
    cwd: root,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr.on("data", () => {});
  child.stdin.on("error", () => {});
  let exit: { code: number | null; signal: string | null } | undefined;
  const closed = new Promise<void>((accept, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => {
      exit = { code, signal };
      accept();
    });
  });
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
    send: async (payload) => {
      child.stdin.write(
        JSON.stringify({ kind: "data", payload: JSON.parse(payload) }) + "\n",
      );
    },
    nextFrame: async () => {
      const next = queue.length
        ? Promise.resolve(queue.shift())
        : new Promise<unknown>((accept) => {
            waiter = accept;
          });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          next,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("fixed probe frame timeout")),
              8000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    snapshot: async () => procMembers(),
  };
  try {
    receipt = await observe(control, scenario, trace);
  } finally {
    // Linux's positive leak is observed first, then cooperatively released; the outer exact namespace remains terminal authority.
    if (existsSync(join(dir, "records")))
      writeFileSync(join(dir, "records", "release"), "");
    await control.send(JSON.stringify({ op: "done" }));
    assert.equal(
      ((await control.nextFrame()) as { phase: string }).phase,
      "done",
    );
    child.stdin.end();
    await closed;
    assert.deepEqual(exit, { code: 0, signal: null });
    const deadline = Date.now() + 2500;
    let remaining: Member[];
    do {
      remaining = live(procMembers()).filter(
        (m) => !outerBaseline.some((b) => identity(b) === identity(m)),
      );
      if (!remaining.length) break;
      await delay(30);
    } while (Date.now() < deadline);
    t.diagnostic(
      JSON.stringify({
        scenario,
        trace,
        receipt,
        outerBaseline,
        postcleanup: live(procMembers()),
        cleanupConfirmed: remaining.length === 0,
      }),
    );
    assert.deepEqual(
      remaining,
      [],
      "new live namespace instances remain after cooperative cleanup",
    );
    rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(receipt);
  return receipt;
}
function nativeDescendant(receipt: Receipt) {
  const desc = receipt.observation.descendant;
  assert.ok(
    desc?.complete,
    "candidate descendant readiness record/pid/heartbeat missing",
  );
  assert.equal(desc.role, "descendant");
  assert.equal(desc.lane, "claude");
  assert.equal(desc.parentPid, receipt.observation.shimPid);
  assert.ok(
    !receipt.baseline.some((m) => m.pid === desc.pid),
    "descendant record aliases a baseline member",
  );
  const before = live(receipt.before).find((m) => m.pid === desc.pid);
  assert.ok(before, "descendant not observed natively before cleanup");
  const after = live(receipt.after).find((m) => m.pid === desc.pid);
  assert.ok(after, "same descendant not alive after shim exit");
  assert.equal(
    identity(before),
    identity(after),
    "descendant instance changed",
  );
  assert.ok(
    live(receipt.precleanup).some((m) => identity(m) === identity(before)),
    "positive survivor erased before cleanup",
  );
  return desc;
}
for (const scenario of ["positive-leak", "positive-release", "positive-remove"])
  test(
    `owned native harness control: ${scenario}`,
    { timeout: 20000 },
    async (t) => {
      const receipt = await run(t, scenario);
      nativeDescendant(receipt);
      if (scenario !== "positive-leak")
        assert.equal(
          receipt.ended,
          true,
          "positive control did not exit cooperatively/on write failure",
        );
    },
  );
test(
  "negative: shim answers only after complete descendant readiness and masked record",
  { timeout: 20000 },
  async (t) => {
    const receipt = await run(t, "candidate-exit");
    assert.equal(
      receipt.observation.status,
      0,
      "shim must answer after descendant readiness instead of PhaseA refusal",
    );
    const desc = nativeDescendant(receipt);
    assert.equal(receipt.observation.stdout, "ready");
    assert.equal(receipt.observation.stderr, "");
    assert.equal(receipt.observation.atOutput?.pid, desc.pid);
    assert.equal(receipt.observation.atOutput?.complete, true);
    assert.equal(receipt.observation.shimRecords.length, 1);
    assert.equal(receipt.observation.shimRecords[0]!.env.GH_TOKEN, "[MASKED]");
  },
);
test(
  "negative: sleep descendant is natively ready before delay and same instance after shim exit",
  { timeout: 20000 },
  async (t) => {
    const receipt = await run(t, "candidate-sleep");
    nativeDescendant(receipt);
    assert.equal(
      receipt.observation.status,
      null,
      "shim delay ended before readiness observation",
    );
    assert.equal(receipt.afterWait.status, 0);
    if (process.platform === "linux") {
      const parent = receipt.before.find(
          (m) => m.pid === receipt.observation.shimPid,
        ),
        desc = receipt.before.find(
          (m) => m.pid === receipt.observation.descendant!.pid,
        );
      assert.ok(parent && desc);
      assert.equal(
        desc.group,
        parent.group,
        "POSIX descendant left shim group",
      );
    }
  },
);
test(
  "negative: deliberate shim descendant leak retains positive native survivor before cleanup",
  { timeout: 20000 },
  async (t) => {
    const receipt = await run(t, "candidate-leak");
    assert.equal(receipt.afterWait.status, 0);
    nativeDescendant(receipt);
  },
);
test(
  "negative: shim descendant release terminates observed instance without PID signaling",
  { timeout: 20000 },
  async (t) => {
    const receipt = await run(t, "candidate-release");
    nativeDescendant(receipt);
    assert.equal(
      receipt.ended,
      true,
      "released descendant remains natively live",
    );
  },
);
test(
  "negative: record-directory removal triggers descendant write-failure exit",
  { timeout: 20000 },
  async (t) => {
    const receipt = await run(t, "candidate-remove");
    nativeDescendant(receipt);
    assert.equal(
      receipt.ended,
      true,
      "descendant survives record-directory removal/write failure",
    );
  },
);
