import assert from "node:assert/strict";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  withWindowsContainment,
  type WindowsContainmentControl,
  type WindowsContainmentIngress,
  type WindowsContainmentMember,
} from "./windows-containment.ts";

const [scenario, dir] = process.argv.slice(2) as [string, string];
const descendantPath = join(dir, "descendant.json");
const worker = fileURLToPath(
  new URL("./windows-containment-ingress-worker.ts", import.meta.url),
);
const env = Object.fromEntries(
  ["SystemRoot", "WINDIR", "PATH", "TEMP", "TMP"].flatMap((key) =>
    process.env[key] === undefined ? [] : [[key, process.env[key]!]],
  ),
);
let witnessed: WindowsContainmentMember | undefined,
  checkpoint: WindowsContainmentIngress | undefined,
  laterSent = false,
  sendError: NodeJS.ErrnoException | undefined,
  before!: number,
  barrier!: Awaited<ReturnType<WindowsContainmentControl["outboundBarrier"]>>;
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
    let pid: number | undefined;
    while (Date.now() < deadline) {
      try {
        pid = (
          JSON.parse(readFileSync(descendantPath, "utf8")) as { pid?: number }
        ).pid;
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
    let witness: { matched?: unknown } | undefined;
    while (Date.now() < deadline) {
      try {
        witness = JSON.parse(readFileSync(response, "utf8")) as {
          matched?: unknown;
        };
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
    await control.send('{"op":"go"}');
    // Observe parser ingress without consuming the user-frame queue.
    checkpoint = await control.waitForIngress(0);
    before = control.outboundAttempts();
    try {
      await control.send('{"op":"ordinary","value":"after-ingress"}');
      laterSent = true;
    } catch (error) {
      sendError = error as NodeJS.ErrnoException;
    }
    barrier = await control.outboundBarrier();
    if (scenario === "ordinary") {
      const frame = (await control.nextFrame()) as {
        op: unknown;
        value: unknown;
      };
      assert.equal(frame.op, "ordinary");
      assert.equal(frame.value, 1);
      assert.equal(
        ((await control.nextFrame()) as { ack: unknown }).ack,
        "after-ingress",
        "worker must receive the later valid send",
      );
    }
    return '{"normal":true}';
  },
);
if (witnessed) process.stdout.write(`BOOTSTRAP_VERIFY_PID=${witnessed.pid}\n`);
assert.equal(result.cleanup.confirmedEmpty, true);
assert.deepEqual(result.cleanup.errors, []);
assert.equal(checkpoint?.sequence, 1);
assert.equal(Object.isFrozen(checkpoint), true);
assert.equal(Object.isFrozen(barrier), true);
assert.equal(barrier?.pending, 0);
assert.ok(
  result.survivors?.some(
    (entry) =>
      entry.pid === witnessed?.pid &&
      entry.creationTime === witnessed?.creationTime,
  ),
  "pre-cleanup survivor identity must be preserved",
);
if (scenario === "ordinary") {
  assert.equal(checkpoint?.status, "accepted");
  assert.equal(laterSent, true);
  assert.equal(
    barrier.attempts - before,
    1,
    "valid later send must attempt exactly one pipe write",
  );
  assert.equal(
    (result.observation as { normal?: unknown } | undefined)?.normal,
    true,
  );
  assert.equal(result.observationError, undefined);
} else {
  if (laterSent || barrier.attempts !== before)
    process.stdout.write("INGRESS_FORWARDED\n");
  if (result.observation) process.stdout.write("INGRESS_SWALLOWED\n");
  if (checkpoint?.status === "accepted")
    process.stdout.write("INGRESS_ACCEPTED\n");
  assert.equal(
    checkpoint?.status,
    "rejected",
    "invalid frame must be rejected at ingress",
  );
  assert.equal(
    checkpoint?.code,
    scenario === "reserved" ? "CAPABILITY_UNAVAILABLE" : "INVALID_JSON",
  );
  assert.equal(laterSent, false, "no later send after invalid ingress");
  assert.equal(
    barrier.attempts - before,
    0,
    "rejected send must never reach the pipe-write boundary",
  );
  assert.ok(sendError, "the subsequent send must reject");
  assert.equal(
    sendError?.code,
    scenario === "reserved" ? "CAPABILITY_UNAVAILABLE" : "INVALID_JSON",
  );
  assert.equal(
    String(sendError?.message ?? "").includes("INGRESS_SENTINEL"),
    false,
    "send error must not expose worker frame text",
  );
  assert.equal(
    result.observation,
    undefined,
    "invalid ingress cannot yield success",
  );
  assert.equal(
    result.observationError?.code,
    scenario === "reserved" ? "CAPABILITY_UNAVAILABLE" : "INVALID_JSON",
  );
  assert.equal(
    String(result.observationError?.message ?? "").includes("INGRESS_SENTINEL"),
    false,
    "final error must not expose worker frame text",
  );
}
process.stdout.write("INGRESS_CASE_OK\n");
