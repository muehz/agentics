import assert from "node:assert/strict";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  withWindowsContainment,
  type WindowsContainmentMember,
} from "./windows-containment.ts";

const [scenario, dir] = process.argv.slice(2) as [string, string];
const descendantPath = join(dir, "descendant.json");
const worker = fileURLToPath(
  new URL("./windows-containment-history-overflow-worker.ts", import.meta.url),
);
const env = Object.fromEntries(
  ["SystemRoot", "WINDIR", "PATH", "TEMP", "TMP"].flatMap((key) =>
    process.env[key] === undefined ? [] : [[key, process.env[key]!]],
  ),
);
let witnessed: WindowsContainmentMember | undefined,
  callbackCompleted = false;
const result = await withWindowsContainment(
  {
    command: process.execPath,
    args: [worker, scenario, descendantPath, join(dir, "unused")],
    cwd: tmpdir(),
    env,
    timeoutMs: 12000,
  },
  async (control) => {
    const deadline = Date.now() + 5000;
    let pid, member;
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
    while (Date.now() < deadline) {
      member = (await control.snapshot()).find((entry) => entry.pid === pid);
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

    if (scenario !== "concurrent-before") {
      await assert.rejects(control.waitForIngress(-1), {
        code: "INVALID_SPEC",
      });
      if (scenario === "invalid-no-loss") {
        callbackCompleted = true;
        return '{"normal":true}';
      }
    }
    let first = 1;
    if (scenario === "concurrent-before") {
      const pending = control.waitForIngress(0);
      await assert.rejects(control.waitForIngress(0), {
        code: "CONCURRENT_WAIT",
      });
      await control.send('{"op":"next"}');
      const event = await pending;
      assert.equal(event.sequence, 1);
      assert.equal(event.status, "accepted");
      assert.equal(Object.isFrozen(event), true);
      assert.equal(
        ((await control.nextFrame()) as Record<string, unknown>).value,
        1,
        "first waiter must remain intact",
      );
      first = 2;
    }
    for (let index = first; index <= 33; index++) {
      await control.send('{"op":"next"}');
      assert.equal(
        ((await control.nextFrame()) as Record<string, unknown>).value,
        index,
        "drain each valid worker frame",
      );
    }
    await control.send('{"op":"probe"}');
    assert.equal(
      ((await control.nextFrame()) as Record<string, unknown>).ack,
      "probe",
      "diagnostic history loss cannot stop protocol traffic",
    );
    callbackCompleted = true;
    return '{"normal":true}';
  },
);
if (witnessed) process.stdout.write(`BOOTSTRAP_VERIFY_PID=${witnessed.pid}\n`);
assert.equal(result.cleanup.confirmedEmpty, true);
assert.deepEqual(result.cleanup.errors, []);
assert.ok(
  result.survivors?.some(
    (entry) =>
      entry.pid === witnessed?.pid &&
      entry.creationTime === witnessed?.creationTime,
  ),
  "pre-cleanup survivor identity must be preserved",
);
assert.equal(callbackCompleted, true, "all controls must finish");
if (scenario === "invalid-no-loss") {
  assert.equal(
    (result.observation as Record<string, unknown> | undefined)?.normal,
    true,
  );
  assert.equal(result.observationError, undefined);
  assert.equal(result.checkpointError, undefined);
} else {
  assert.equal(
    result.observation,
    undefined,
    "requested incomplete evidence cannot produce success",
  );
  assert.equal(result.checkpointError?.code, "CHECKPOINT_OVERFLOW");
  assert.equal(
    result.observationError,
    undefined,
    "diagnostic overflow is not protocol failure",
  );
  assert.equal(
    String(result.checkpointError?.message ?? "").includes(
      "CHECKPOINT_HISTORY_SENTINEL",
    ),
    false,
  );
}
process.stdout.write("HISTORY_OVERFLOW_CASE_OK\n");
