import assert from "node:assert/strict";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { withWindowsContainment } from "./windows-containment.ts";
import type {
  WindowsContainmentControl,
  WindowsContainmentMember,
  WindowsContainmentSpec,
} from "./windows-containment.ts";

export const scenarios = Object.freeze([
  "normal",
  "wait-expiry",
  "incomplete",
] as const);
type Scenario = (typeof scenarios)[number];
const pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
const sanitized = () =>
  Object.fromEntries(
    ["SystemRoot", "WINDIR", "PATH", "TEMP", "TMP"].flatMap((key) =>
      process.env[key] === undefined ? [] : [[key, process.env[key]!]],
    ),
  );

export async function runOwnedControl(scenario: Scenario, dir: string) {
  assert.equal(process.env.AGENTICS_OBSERVATION_OWNED, "outer-job");
  assert.ok(scenarios.includes(scenario));
  const baseline: WindowsContainmentMember[][] = [];
  let witnessed: WindowsContainmentMember | undefined;
  let precleanup: unknown;
  let setupComplete = false;
  let retainedControl: WindowsContainmentControl | undefined;
  const start = performance.now();
  const spec: WindowsContainmentSpec & { observationTimeoutMs?: number } = {
    command: process.execPath,
    args: [import.meta.filename, "owned-worker"],
    cwd: dir,
    env: { ...sanitized(), AGENTICS_OBSERVATION_OWNED: "outer-job" },
    timeoutMs: 15000,
    ...(scenario === "normal" ? {} : { observationTimeoutMs: 10000 }),
  };
  const result = await withWindowsContainment(spec, async (control) => {
    retainedControl = control;
    const members = await control.snapshot();
    baseline.push([...members]);
    witnessed = members[0];
    assert.ok(witnessed, "candidate Job must contain fixed worker");
    const request = join(dir, "precleanup-request.json");
    writeFileSync(request + ".tmp", JSON.stringify(witnessed));
    renameSync(request + ".tmp", request);
    while (performance.now() - start < 9000) {
      try {
        precleanup = JSON.parse(
          readFileSync(join(dir, "precleanup-response.json"), "utf8"),
        );
        break;
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
      }
      await pause(25);
    }
    assert.equal(
      (precleanup as { matched?: boolean })?.matched,
      true,
      "independent held identity must match",
    );
    setupComplete = true;
    if (scenario === "normal") return '{"normal":true}';
    if (scenario === "wait-expiry") return await new Promise<string>(() => {});
    const gate = control.holdNextUserWrite();
    const send = control.send('{"ordinary":true}');
    void send.catch(() => {});
    await gate.entered;
    const barrier = control.outboundBarrier();
    void barrier.catch(() => {});
    await barrier;
    return '{"unexpected":true}';
  });
  const elapsed = performance.now() - start;
  // Emit identity before assertions so behavioral RED still gets independent
  // terminal confirmation from the retained outer handle.
  if (witnessed)
    process.stdout.write(`BOOTSTRAP_VERIFY_PID=${witnessed.pid}\n`);
  writeFileSync(
    join(dir, "receipt.json"),
    JSON.stringify(
      {
        scenario,
        setupComplete,
        elapsed,
        baseline,
        witnessed,
        precleanup,
        result,
      },
      null,
      2,
    ),
  );
  if (!setupComplete || result.startupError) {
    process.stdout.write("OBSERVATION_SETUP_FAILURE\n");
    process.exitCode = 78;
    return;
  }
  try {
    if (scenario === "normal") {
      assert.deepEqual(result.observation, { normal: true });
      assert.ok(
        result.survivors?.some(
          (m) =>
            m.pid === witnessed?.pid &&
            m.creationTime === witnessed.creationTime,
        ),
      );
      assert.equal(result.cleanup.confirmedEmpty, true);
    } else {
      assert.equal(result.observationError?.code, "DEADLINE_EXCEEDED");
      assert.equal(result.snapshotError?.code, "DEADLINE_EXCEEDED");
      assert.equal(result.survivors, undefined);
      assert.ok(elapsed < 12500, "cleanup must retain the separate reserve");
      assert.equal(result.cleanup.confirmedEmpty, true);
      assert.ok(retainedControl);
      await assert.rejects(retainedControl.send("{}"), {
        code: "CHANNEL_CLOSED",
      });
    }
    process.stdout.write("OBSERVATION_CONTROL_PASS\n");
  } catch (cause) {
    process.stdout.write("OBSERVATION_BEHAVIORAL_RED\n");
    process.stderr.write(String(cause) + "\n");
    process.exitCode = 1;
  }
}

if (process.argv[2] === "owned-worker") {
  assert.equal(process.env.AGENTICS_OBSERVATION_OWNED, "outer-job");
  setTimeout(() => process.exit(0), 25000);
}
