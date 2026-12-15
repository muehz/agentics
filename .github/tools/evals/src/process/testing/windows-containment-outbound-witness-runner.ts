import assert from "node:assert/strict";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  withWindowsContainment,
  type WindowsContainmentMember,
  type WindowsContainmentControl,
} from "./windows-containment.ts";

const [scenario, dir] = process.argv.slice(2) as [string, string];
const descendantPath = join(dir, "descendant.json");
const worker = fileURLToPath(
  new URL("./windows-containment-outbound-witness-worker.ts", import.meta.url),
);
const env = Object.fromEntries(
  ["SystemRoot", "WINDIR", "PATH", "TEMP", "TMP"].flatMap((key) =>
    process.env[key] === undefined ? [] : [[key, process.env[key]!]],
  ),
);
let witnessed: WindowsContainmentMember | undefined,
  callbackCompleted = false,
  timeoutGate!: ReturnType<WindowsContainmentControl["holdNextUserWrite"]>,
  timeoutControl!: WindowsContainmentControl,
  timeoutSend!: Promise<void>,
  timeoutStart,
  timeoutArmed = false;
const result = await withWindowsContainment(
  {
    command: process.execPath,
    args: [worker, scenario, descendantPath],
    cwd: tmpdir(),
    env,
    timeoutMs: 12000,
  },
  async (control) => {
    const deadline = Date.now() + 5000;
    let pid;
    while (Date.now() < deadline) {
      try {
        pid = JSON.parse(readFileSync(descendantPath, "utf8")).pid;
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    assert.ok(pid, "owned descendant must start");
    let member;
    while (Date.now() < deadline) {
      const members = await control.snapshot();
      member = members.find((entry) => entry.pid === pid);
      if (member) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(member, "descendant must be a Job member");
    witnessed = { pid: member.pid, creationTime: member.creationTime };
    const request = join(dir, "precleanup-request.json"),
      response = join(dir, "precleanup-response.json");
    writeFileSync(`${request}.tmp`, JSON.stringify(witnessed));
    renameSync(`${request}.tmp`, request);
    let witness;
    while (Date.now() < deadline) {
      try {
        witness = JSON.parse(readFileSync(response, "utf8"));
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    assert.equal(
      witness?.matched,
      true,
      "bootstrap independently witnessed member",
    );
    if (
      typeof control.outboundAttempts !== "function" ||
      typeof control.outboundBarrier !== "function"
    )
      process.stdout.write("OUTBOUND_WITNESS_MISSING\n");
    const start = control.outboundAttempts();
    assert.equal(Number.isSafeInteger(start), true);
    assert.equal(
      start,
      0,
      "snapshot and startup must not count as user writes",
    );
    if (scenario === "invalid") {
      for (const payload of [
        "{",
        '{"op":"registered","sentinel":"OUTBOUND_SENTINEL"}',
      ]) {
        await assert.rejects(control.send(payload));
        assert.equal(
          control.outboundAttempts(),
          start,
          "rejected send must not reach pipe",
        );
      }
      let reads = 0;
      const touch = () => {
        reads++;
        throw new Error("OUTBOUND_SENTINEL");
      };
      const proxy = new Proxy(
        {},
        {
          get: touch,
          ownKeys: touch,
          getOwnPropertyDescriptor: touch,
          getPrototypeOf: touch,
        },
      );
      await assert.rejects(control.send(proxy as unknown as string));
      assert.equal(reads, 0, "non-string input must not be inspected");
      assert.equal(control.outboundAttempts(), start);
    } else if (scenario === "pending" || scenario === "gate-timeout") {
      const gate = control.holdNextUserWrite();
      const pending = control.send('{"op":"ordinary","value":1}');
      void pending.catch(() => {});
      await gate.entered;
      assert.equal(
        control.outboundAttempts(),
        start,
        "gate must stop before the pipe write",
      );
      const barrierPromise = control.outboundBarrier();
      let barrierSettled = false;
      void barrierPromise.then(
        () => {
          barrierSettled = true;
        },
        () => {
          barrierSettled = true;
        },
      );
      await control.waitForOutboundBarrier();
      const live = await control.snapshot();
      assert.ok(
        live.some(
          (entry) =>
            entry.pid === witnessed!.pid &&
            entry.creationTime === witnessed!.creationTime,
        ),
        "owned member must remain observable while the write is held",
      );
      assert.equal(
        control.outboundAttempts(),
        start,
        "snapshot traffic must not count as a user write",
      );
      assert.equal(
        barrierSettled,
        false,
        "barrier must wait for the held send",
      );
      if (scenario === "gate-timeout") {
        timeoutGate = gate;
        timeoutControl = control;
        timeoutSend = pending;
        timeoutStart = start;
        timeoutArmed = true;
        await pending;
        throw new Error("held send unexpectedly completed before timeout");
      }
      gate.release();
      await pending;
      const barrier = await barrierPromise;
      assert.equal(barrier.attempts, start + 1);
      assert.equal(barrier.pending, 0);
      assert.equal(Object.isFrozen(barrier), true);
      assert.deepEqual(Object.keys(barrier).sort(), ["attempts", "pending"]);
      assert.equal(
        ((await control.nextFrame()) as Record<string, unknown>).ack,
        "ordinary",
        "worker must receive the pending send",
      );
      await assert.rejects(control.send('{"op":"ordinary","value":2}'));
      assert.equal(control.outboundAttempts(), start + 1);
      callbackCompleted = true;
      return '{"normal":true}';
    } else if (scenario === "gate-invalid") {
      const gate = control.holdNextUserWrite();
      await assert.rejects(control.send("{"));
      await assert.rejects(control.send('{"op":"registered"}'));
      assert.equal(control.outboundAttempts(), start);
      const pending = control.send('{"op":"ordinary","value":1}');
      await gate.entered;
      assert.equal(
        control.outboundAttempts(),
        start,
        "invalid sends must not consume the gate",
      );
      gate.release();
      await pending;
      assert.equal(
        ((await control.nextFrame()) as Record<string, unknown>).ack,
        "ordinary",
      );
    } else {
      await control.send('{"op":"go"}');
      assert.equal(control.outboundAttempts(), start + 1);
      if (scenario === "valid")
        assert.equal(
          ((await control.nextFrame()) as Record<string, unknown>).ack,
          "go",
          "worker must receive the valid send",
        );
      if (scenario === "sticky") {
        await assert.rejects(control.nextFrame(), { code: "INVALID_JSON" });
        await assert.rejects(
          control.send('{"op":"ordinary","sentinel":"OUTBOUND_SENTINEL"}'),
        );
        assert.equal(
          control.outboundAttempts(),
          start + 1,
          "sticky rejection must not write",
        );
      }
    }
    const barrier = await control.outboundBarrier();
    assert.equal(barrier.attempts, scenario === "invalid" ? start : start + 1);
    assert.equal(barrier.pending, 0);
    assert.equal(Object.isFrozen(barrier), true);
    assert.deepEqual(Object.keys(barrier).sort(), ["attempts", "pending"]);
    await assert.rejects(control.send('{"op":"ordinary","value":2}'));
    assert.equal(control.outboundAttempts(), barrier.attempts);
    callbackCompleted = true;
    return '{"normal":true}';
  },
);
if (witnessed) process.stdout.write(`BOOTSTRAP_VERIFY_PID=${witnessed.pid}\n`);
if (scenario === "gate-timeout" && !result.cleanup.confirmedEmpty)
  assert.ok(
    result.cleanup.errors.length > 0,
    "unconfirmed cleanup must report failure",
  );
else {
  assert.equal(result.cleanup.confirmedEmpty, true);
  assert.deepEqual(result.cleanup.errors, []);
}
assert.ok(
  callbackCompleted || (scenario === "gate-timeout" && timeoutArmed),
  "outbound witness assertions must execute",
);
const preservedSurvivor = result.survivors?.some(
  (entry) =>
    entry.pid === witnessed?.pid &&
    entry.creationTime === witnessed?.creationTime,
);
assert.ok(
  preservedSurvivor || (scenario === "gate-timeout" && result.snapshotError),
  "pre-cleanup survivor identity must be preserved",
);
if (scenario === "gate-timeout") {
  assert.equal(result.observation, undefined);
  assert.equal(result.observationError?.code, "DEADLINE_EXCEEDED");
  try {
    timeoutGate.release();
  } catch (error) {
    assert.equal(
      typeof (error as NodeJS.ErrnoException | undefined)?.code,
      "string",
    );
  }
  let timeoutTimer;
  try {
    await Promise.race([
      assert.rejects(timeoutSend),
      new Promise((_, reject) => {
        timeoutTimer = setTimeout(
          () => reject(new Error("held send did not settle")),
          1000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timeoutTimer);
  }
  await Promise.resolve();
  assert.equal(
    timeoutControl.outboundAttempts(),
    timeoutStart,
    "late gate release must not issue a pipe write",
  );
} else if (scenario === "sticky") {
  assert.equal(result.observation, undefined);
  assert.equal(result.observationError?.code, "INVALID_JSON");
  assert.equal(
    String(result.observationError?.message ?? "").includes(
      "OUTBOUND_SENTINEL",
    ),
    false,
  );
} else {
  assert.equal(
    (result.observation as Record<string, unknown> | undefined)?.normal,
    true,
  );
  assert.equal(result.observationError, undefined);
}
process.stdout.write("OUTBOUND_CASE_OK\n");
