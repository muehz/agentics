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
const worker = fileURLToPath(
  new URL("./windows-containment-outbound-failure-worker.ts", import.meta.url),
);
const env = Object.fromEntries(
  ["SystemRoot", "WINDIR", "PATH", "TEMP", "TMP"].flatMap((key) =>
    process.env[key] === undefined ? [] : [[key, process.env[key]!]],
  ),
);
const descendantPath = join(dir, "descendant.json");
let witnessed: WindowsContainmentMember | undefined,
  callbackCompleted = false;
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
      "outer Job independently witnesses the live member",
    );
    assert.equal(
      ((await control.nextFrame()) as Record<string, unknown>).status,
      "ready",
      "native fixture must acknowledge pipe state",
    );
    const before = control.outboundAttempts();
    if (scenario === "invalid-control") {
      await assert.rejects(control.send("{"), { code: "INVALID_JSON" });
      assert.equal(
        control.outboundAttempts(),
        before,
        "pre-write validation must not count as an attempted write",
      );
      const barrier = await control.outboundBarrier();
      assert.equal(barrier.attempts, before);
      assert.equal(barrier.pending, 0);
      assert.equal(Object.isFrozen(barrier), true);
    } else {
      let sendError;
      try {
        await control.send('{"sentinel":"OUTBOUND_FAILURE_SENTINEL"}');
      } catch (error) {
        sendError = error as NodeJS.ErrnoException;
      }
      assert.equal(
        sendError?.code,
        "BROKEN_PIPE",
        "actual closed native pipe must fail the send",
      );
      assert.equal(
        String(sendError?.message ?? "").includes("OUTBOUND_FAILURE_SENTINEL"),
        false,
      );
      assert.equal(
        control.outboundAttempts(),
        before + 1,
        "the failed pipe write must be counted",
      );
      let barrierError: NodeJS.ErrnoException | undefined;
      try {
        await control.outboundBarrier();
      } catch (error) {
        barrierError = error as NodeJS.ErrnoException;
      }
      if (!barrierError)
        process.stdout.write("BARRIER_SWALLOWED_WRITE_ERROR\n");
      assert.equal(
        barrierError?.code,
        "BROKEN_PIPE",
        "barrier must retain the attempted write error",
      );
      assert.equal(
        String(barrierError?.message ?? "").includes(
          "OUTBOUND_FAILURE_SENTINEL",
        ),
        false,
      );
    }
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
  "survivor identity must be preserved independently",
);
assert.equal(callbackCompleted, true, "test assertions must run");
if (scenario === "invalid-control") {
  assert.equal(
    (result.observation as Record<string, unknown> | undefined)?.normal,
    true,
  );
  assert.equal(result.observationError, undefined);
} else {
  assert.equal(result.observation, undefined);
  assert.equal(result.observationError?.code, "BROKEN_PIPE");
}
process.stdout.write("OUTBOUND_FAILURE_CASE_OK\n");
