import assert from "node:assert/strict";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  withWindowsContainment,
  type WindowsContainmentMember,
  type WindowsContainmentIngress,
} from "./windows-containment.ts";

const [scenario, dir] = process.argv.slice(2) as [string, string];
const marker = join(dir, "post-ingress.marker");
const descendantPath = join(dir, "descendant.json");
const emittedPath = join(dir, "emitted.marker");
const worker = fileURLToPath(
  new URL("./windows-containment-checkpoint-worker.ts", import.meta.url),
);
const env = Object.fromEntries(
  ["SystemRoot", "WINDIR", "PATH", "TEMP", "TMP"].flatMap((key) =>
    process.env[key] === undefined ? [] : [[key, process.env[key]!]],
  ),
);
let witnessed: WindowsContainmentMember | undefined,
  checkpointVerified = false;
function assertEvent(
  event: WindowsContainmentIngress,
  sequence: number,
  status: WindowsContainmentIngress["status"],
  code?: string,
) {
  assert.equal(event?.sequence, sequence);
  assert.equal(event?.status, status);
  assert.equal(event?.code, code);
  assert.deepEqual(
    Object.keys(event).sort(),
    code === undefined
      ? ["sequence", "status"]
      : ["code", "sequence", "status"],
  );
  assert.equal(Object.isFrozen(event), true);
}
const result = await withWindowsContainment(
  {
    command: process.execPath,
    args: [worker, scenario, marker, descendantPath, emittedPath],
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
    const members = await control.snapshot();
    const member = members.find((entry) => entry.pid === pid);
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
    if (typeof control.waitForIngress !== "function")
      process.stdout.write("CHECKPOINT_METHOD_MISSING\n");
    if (scenario === "cursor") {
      await assert.rejects(control.waitForIngress(-1), {
        code: "INVALID_SPEC",
      });
      await assert.rejects(control.waitForIngress(1.5), {
        code: "INVALID_SPEC",
      });
      await assert.rejects(control.waitForIngress(1), { code: "INVALID_SPEC" });
      checkpointVerified = true;
      return '{"normal":true}';
    }
    if (scenario === "deadline") {
      await assert.rejects(control.waitForIngress(0), {
        code: "DEADLINE_EXCEEDED",
      });
      checkpointVerified = true;
      return '{"normal":true}';
    }
    if (scenario === "concurrent") {
      const firstWait = control.waitForIngress(0);
      await assert.rejects(control.waitForIngress(0), {
        code: "CONCURRENT_WAIT",
      });
      await control.send('{"op":"go"}');
      const event = await firstWait;
      assertEvent(event, 1, "accepted");
      assert.equal(
        ((await control.nextFrame()) as Record<string, unknown>).value,
        1,
        "wait must not dequeue",
      );
      checkpointVerified = true;
      return '{"normal":true}';
    }
    await control.send('{"op":"go"}');
    if (scenario === "overflow") {
      // The checkpoint observes ingress without consuming the user queue.
      // Advance through every accepted frame before asserting its 33rd overflow.
      for (let cursor = 0; cursor < 32; cursor++) {
        const event = await control.waitForIngress(cursor);
        assertEvent(event, cursor + 1, "accepted");
      }
      await control.send('{"op":"emit33"}');
      await assert.rejects(control.waitForIngress(32), {
        code: "QUEUE_OVERFLOW",
      });
      checkpointVerified = true;
      return '{"normal":true}';
    }
    const first = await control.waitForIngress(0);
    if (scenario === "rejected") {
      assertEvent(first, 1, "rejected", "TRUNCATED_FRAME");
      await assert.rejects(control.waitForIngress(1), {
        code: "TRUNCATED_FRAME",
      });
    } else {
      assertEvent(first, 1, "accepted");
      const second = await control.waitForIngress(1);
      assertEvent(second, 2, "accepted");
      assert.equal(
        ((await control.nextFrame()) as Record<string, unknown>).value,
        1,
        "checkpoint must not dequeue",
      );
      assert.equal(
        ((await control.nextFrame()) as Record<string, unknown>).value,
        2,
        "accepted frames stay ordered",
      );
    }
    checkpointVerified = true;
    return '{"normal":true}';
  },
);
if (witnessed) process.stdout.write(`BOOTSTRAP_VERIFY_PID=${witnessed.pid}\n`);
if (scenario === "deadline" && !result.cleanup.confirmedEmpty)
  assert.ok(
    result.cleanup.errors.length > 0,
    "unconfirmed cleanup must report failure",
  );
else {
  assert.equal(result.cleanup.confirmedEmpty, true);
  assert.deepEqual(result.cleanup.errors, []);
}
assert.equal(checkpointVerified, true, "checkpoint assertions must complete");
if (scenario !== "deadline")
  assert.ok(
    result.survivors?.some(
      (entry) =>
        entry.pid === witnessed?.pid &&
        entry.creationTime === witnessed?.creationTime,
    ),
    "pre-cleanup survivor identity must be preserved",
  );
else {
  const preserved = result.survivors?.some(
    (entry) =>
      entry.pid === witnessed?.pid &&
      entry.creationTime === witnessed?.creationTime,
  );
  assert.ok(
    preserved || result.snapshotError,
    "deadline must preserve the witnessed survivor or explicitly report snapshot failure",
  );
}
if (scenario === "rejected")
  assert.equal(result.observationError?.code, "TRUNCATED_FRAME");
else if (scenario === "overflow") {
  assert.equal(result.observationError?.code, "QUEUE_OVERFLOW");
  assert.equal(result.checkpointError?.code, "CHECKPOINT_OVERFLOW");
} else if (scenario === "deadline") {
  assert.equal(result.observation, undefined);
  assert.equal(result.observationError?.code, "DEADLINE_EXCEEDED");
} else {
  assert.equal(
    (result.observation as Record<string, unknown> | undefined)?.normal,
    true,
  );
  assert.equal(result.observationError, undefined);
}
process.stdout.write("CHECKPOINT_CASE_OK\n");
