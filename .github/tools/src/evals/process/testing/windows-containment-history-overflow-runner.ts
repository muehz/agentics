import assert from "node:assert/strict";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  withWindowsContainment,
  type WindowsContainmentMember,
  type WindowsContainmentControl,
  type WindowsContainmentIngress,
} from "./windows-containment.ts";

const [scenario, dir] = process.argv.slice(2) as [string, string];
const descendantPath = join(dir, "descendant.json");
const lastFramePath = join(dir, "last-frame-emitted.marker");
const worker = fileURLToPath(
  new URL("./windows-containment-history-overflow-worker.ts", import.meta.url),
);
const env = Object.fromEntries(
  ["SystemRoot", "WINDIR", "PATH", "TEMP", "TMP"].flatMap((key) =>
    process.env[key] === undefined ? [] : [[key, process.env[key]!]],
  ),
);
let witnessed: WindowsContainmentMember | undefined,
  callbackCompleted = false,
  callbackError,
  caughtCode: string | undefined,
  caughtError: NodeJS.ErrnoException | undefined;
function recordCallbackError(
  observe: (control: WindowsContainmentControl) => Promise<string>,
) {
  return async (control: WindowsContainmentControl) => {
    try {
      return await observe(control);
    } catch (error) {
      callbackError = error;
      throw error;
    }
  };
}
function assertCheckpoint(event: WindowsContainmentIngress, sequence: number) {
  assert.equal(event.sequence, sequence);
  assert.equal(event.status, "accepted");
  assert.equal(Object.isFrozen(event), true);
  assert.deepEqual(
    Object.keys(event).sort(),
    ["sequence", "status"],
    "checkpoint must not expose raw worker payload",
  );
}
const result = await withWindowsContainment(
  {
    command: process.execPath,
    args: [worker, scenario, descendantPath, lastFramePath],
    cwd: tmpdir(),
    env,
    timeoutMs: 12000,
  },
  recordCallbackError(async (control) => {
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

    if (scenario === "queue") {
      await control.send('{"op":"burst"}');
      for (let cursor = 0; cursor < 32; cursor++) {
        const event = await control.waitForIngress(cursor);
        assertCheckpoint(event, cursor + 1);
      }
      const next = control.waitForIngress(32);
      let nextSettled = false;
      void next.then(
        () => {
          nextSettled = true;
        },
        () => {
          nextSettled = true;
        },
      );
      const live = await control.snapshot();
      assert.ok(
        live.some(
          (entry) =>
            entry.pid === witnessed!.pid &&
            entry.creationTime === witnessed!.creationTime,
        ),
        "the witnessed member must remain live while frame 33 is held",
      );
      assert.equal(
        nextSettled,
        false,
        "history capacity alone must not complete the next checkpoint",
      );
      try {
        await control.send('{"op":"last"}');
      } catch (error) {
        const sendErrorCode = (error as NodeJS.ErrnoException | undefined)
          ?.code;
        assert.ok(
          sendErrorCode !== undefined &&
            ["QUEUE_OVERFLOW", "CHECKPOINT_OVERFLOW"].includes(sendErrorCode),
          "the in-flight send may fail only with a sanitized overflow",
        );
        assert.equal(
          String(
            (error as NodeJS.ErrnoException | undefined)?.message ?? "",
          ).includes("CHECKPOINT_HISTORY_SENTINEL"),
          false,
          "the in-flight send error must not expose worker payload",
        );
      }
      const emittedDeadline = Date.now() + 5000;
      while (!existsSync(lastFramePath) && Date.now() < emittedDeadline)
        await new Promise((resolve) => setTimeout(resolve, 25));
      assert.ok(existsSync(lastFramePath), "the worker must emit frame 33");
      try {
        await next;
      } catch (error) {
        caughtError = error as NodeJS.ErrnoException;
        caughtCode = (error as NodeJS.ErrnoException | undefined)?.code;
      }
      assert.ok(
        ["QUEUE_OVERFLOW", "CHECKPOINT_OVERFLOW"].includes(caughtCode!),
        "the real queue overflow must terminate the wait",
      );
    } else {
      for (let index = 1; index <= 33; index++) {
        await control.send('{"op":"next"}');
        if (scenario === "used-before" && index <= 32) {
          const event = await control.waitForIngress(index - 1);
          assertCheckpoint(event, index);
        }
        assert.equal(
          ((await control.nextFrame()) as Record<string, unknown>).value,
          index,
          "actively drain each valid worker frame",
        );
      }
      if (scenario !== "never") {
        // Retained events are still observable even though later history was lost.
        for (let cursor = 0; cursor < 32; cursor++) {
          const event = await control.waitForIngress(cursor);
          assertCheckpoint(event, cursor + 1);
        }
        try {
          await control.waitForIngress(32);
        } catch (error) {
          caughtError = error as NodeJS.ErrnoException;
          caughtCode = (error as NodeJS.ErrnoException | undefined)?.code;
        }
        if (caughtCode !== "CHECKPOINT_OVERFLOW")
          process.stdout.write("CHECKPOINT_OVERFLOW_WRONG\n");
        // Catching evidence loss must not disable the real worker transport.
      }
      await control.send('{"op":"probe"}');
      assert.equal(
        ((await control.nextFrame()) as Record<string, unknown>).ack,
        "probe",
        "valid worker send remains functional",
      );
    }
    if (scenario !== "never")
      assert.equal(
        String(caughtError?.message ?? "").includes(
          "CHECKPOINT_HISTORY_SENTINEL",
        ),
        false,
        "caught overflow error must not expose worker payload",
      );
    callbackCompleted = true;
    return '{"normal":true}';
  }),
);
// The containment result reduces a callback failure to a code, so the caught
// error and the result's error fields are printed for a readable CI log. The
// synthetic payload is masked so that the fixture output check still holds.
for (const [label, value] of [
  ["callback error", callbackError],
  ["observationError", result.observationError],
  ["startupError", result.startupError],
  ["snapshotError", result.snapshotError],
])
  if (value !== undefined)
    process.stderr.write(
      `HISTORY_OVERFLOW_DIAGNOSTIC ${label}: ${String(
        value instanceof Error
          ? (value.stack ?? value.message)
          : JSON.stringify(value),
      )
        .replaceAll("CHECKPOINT_HISTORY_SENTINEL", "[payload]")
        .slice(0, 2000)}\n`,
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
assert.equal(callbackCompleted, true, "all protocol controls must finish");
if (scenario === "never") {
  assert.equal(
    (result.observation as Record<string, unknown> | undefined)?.normal,
    true,
  );
  assert.equal(result.observationError, undefined);
  assert.equal(result.checkpointError, undefined);
} else {
  if (result.observation)
    process.stdout.write("CHECKPOINT_HISTORY_SWALLOWED\n");
  if (result.checkpointError?.code !== "CHECKPOINT_OVERFLOW")
    process.stdout.write("CHECKPOINT_OVERFLOW_WRONG\n");
  if (
    scenario === "queue" &&
    result.observationError?.code !== "QUEUE_OVERFLOW"
  )
    process.stdout.write("WORKER_QUEUE_PRECEDENCE_WRONG\n");
  assert.equal(
    result.observation,
    undefined,
    "lost requested history cannot produce success",
  );
  assert.equal(result.checkpointError?.code, "CHECKPOINT_OVERFLOW");
  assert.equal(
    String(result.checkpointError?.message ?? "").includes(
      "CHECKPOINT_HISTORY_SENTINEL",
    ),
    false,
  );
  if (scenario === "queue") {
    assert.equal(result.observationError?.code, "QUEUE_OVERFLOW");
    assert.equal(
      String(result.observationError?.message ?? "").includes(
        "CHECKPOINT_HISTORY_SENTINEL",
      ),
      false,
      "protocol queue error must not expose worker payload",
    );
  } else {
    assert.equal(caughtCode, "CHECKPOINT_OVERFLOW");
    assert.equal(
      result.observationError,
      undefined,
      "diagnostic overflow must not be a protocol failure",
    );
  }
}
process.stdout.write("HISTORY_OVERFLOW_CASE_OK\n");
