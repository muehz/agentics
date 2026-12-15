import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

if (process.argv[2] === "bootstrap-control") {
  const owned = spawn(
    process.execPath,
    [
      fileURLToPath(
        new URL("./windows-containment-worker.ts", import.meta.url),
      ),
      "child",
    ],
    { detached: true, stdio: "ignore", windowsHide: true },
  );
  writeFileSync(
    join(process.argv[3]!, "bootstrap-control.json"),
    JSON.stringify({ runnerPid: process.pid, childPid: owned.pid }),
  );
  await new Promise((resolve) => setTimeout(resolve, 20_000));
  process.exit(0);
}

if (process.argv[2] === "bootstrap-outsider") {
  const ready = join(process.argv[3]!, "outsider-ready.json");
  writeFileSync(`${ready}.tmp`, JSON.stringify({ pid: process.pid }));
  renameSync(`${ready}.tmp`, ready);
  await new Promise((resolve) => setTimeout(resolve, 20_000));
  process.exit(0);
}

if (process.argv[2] === "bootstrap-preack") {
  const marker = join(process.argv[3]!, "preack-child.json");
  const workerPath = process.env.AGENTICS_PREACK_WORKER
    ? process.env.AGENTICS_PREACK_WORKER
    : fileURLToPath(
        new URL("./windows-containment-worker.ts", import.meta.url),
      );
  const ownWorker = spawn(
    process.execPath,
    [workerPath, "pre-ack", marker, "barrier"],
    { detached: true, stdio: ["pipe", "pipe", "ignore"], windowsHide: true },
  );
  process.stdout.write(`PREACK_OWN_WORKER_PID=${ownWorker.pid}\n`);
  let readyText = "";
  const readyDeadline = Date.now() + 5000;
  while (
    !readyText.includes("PREACK_WORKER_READY\n") &&
    Date.now() < readyDeadline
  ) {
    const chunk = ownWorker.stdout.read();
    if (chunk) readyText += chunk.toString("utf8");
    else await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(
      ownWorker.exitCode,
      null,
      "pre-ack worker must remain alive before readiness",
    );
    assert.equal(
      ownWorker.signalCode,
      null,
      "pre-ack worker must not be signaled before readiness",
    );
  }
  assert.equal(
    readyText,
    "PREACK_WORKER_READY\n",
    "pre-ack worker must signal its installed wait",
  );
  if (existsSync(marker)) process.stdout.write("PREACK_EARLY_DETECTED\n");
  assert.equal(
    existsSync(marker),
    false,
    "descendant marker must not exist before acknowledgement",
  );
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(
    ownWorker.exitCode,
    null,
    "pre-ack worker must remain alive before acknowledgement",
  );
  assert.equal(
    ownWorker.signalCode,
    null,
    "pre-ack worker must not be signaled before acknowledgement",
  );
  if (existsSync(marker)) process.stdout.write("PREACK_EARLY_DETECTED\n");
  assert.equal(
    existsSync(marker),
    false,
    "descendant must remain absent while acknowledgement is withheld",
  );
  ownWorker.stdin.end(
    `${JSON.stringify({ kind: "data", payload: { op: "registered", token: randomBytes(16).toString("hex") } })}\n`,
  );
  const deadline = Date.now() + 5000;
  let childPid;
  while (Date.now() < deadline) {
    try {
      childPid = JSON.parse(readFileSync(marker, "utf8")).childPid;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  assert.ok(childPid, "cooperative fixture must spawn after acknowledgement");
  await new Promise((resolve) =>
    process.stdout.write(
      `PREACK_WORKER_PID=${ownWorker.pid} PREACK_CHILD_PID=${childPid}\n`,
      resolve,
    ),
  );
  process.exit(0);
}

const bootstrapNonmember = process.argv[2] === "bootstrap-nonmember";
const target = bootstrapNonmember
  ? "./windows-containment-witness-stub.ts"
  : process.env.AGENTICS_CONTAINMENT_TEST_STUB
    ? pathToFileURL(process.env.AGENTICS_CONTAINMENT_TEST_STUB).href
    : "./windows-containment.ts";
const { withWindowsContainment } = (await import(
  target
)) as typeof import("./windows-containment.ts");
const scenario = bootstrapNonmember ? "cleanup-unconfirmed" : process.argv[2]!;
const worker = fileURLToPath(
  new URL("./windows-containment-worker.ts", import.meta.url),
);
const env = Object.fromEntries(
  ["SystemRoot", "WINDIR", "PATH", "TEMP", "TMP"].flatMap((key) =>
    process.env[key] === undefined ? [] : [[key, process.env[key]!]],
  ),
);
const protocolErrors = {
  malformed: "INVALID_JSON",
  oversized: "FRAME_TOO_LARGE",
  "invalid-utf8": "INVALID_UTF8",
  "partial-eof": "TRUNCATED_FRAME",
  "clean-eof": "CHANNEL_CLOSED",
  "spoof-ready": "UNEXPECTED_ENVELOPE",
  "unknown-envelope": "UNEXPECTED_ENVELOPE",
  timeout: "DEADLINE_EXCEEDED",
  "post-ready-eof": "CHANNEL_CLOSED",
  "broken-pipe": "BROKEN_PIPE",
  "max-frame-crlf": "FRAME_TOO_LARGE",
  "registration-capability": "CAPABILITY_UNAVAILABLE",
};
const faults = {
  "exited-member": "exited-member",
  "pre-assignment": "pre-assignment",
  "pre-registration": "pre-registration",
  "post-ready-eof": "post-ready-eof",
  "cleanup-unconfirmed": "cleanup-unconfirmed",
} as const;
const role = [
  ...Object.keys(protocolErrors),
  "fragmented",
  "echo",
  "valid-crlf",
  "max-frame",
  "nonfinite",
  "concurrent",
  "burst",
  "large-send",
  "concurrent-send",
].includes(scenario)
  ? scenario === "timeout" || scenario === "post-ready-eof"
    ? "silent"
    : scenario === "concurrent"
      ? "fragmented"
      : scenario === "large-send" || scenario === "concurrent-send"
        ? "echo"
        : scenario
  : scenario === "pre-assignment"
    ? "witness"
    : scenario === "pre-registration"
      ? "pre-ack"
      : scenario === "cleanup-unconfirmed"
        ? "held-leaker"
        : "leaker";
const witnessPath = join(process.argv[3]!, "worker-ran");
const usesNativePipeWorker = [
  "partial-eof",
  "clean-eof",
  "broken-pipe",
].includes(role);
const nativeWorker = fileURLToPath(
  new URL("./windows-containment-native-worker.ts", import.meta.url),
);
const spec = {
  command: process.execPath,
  args: usesNativePipeWorker
    ? [nativeWorker, role]
    : role === "witness" || role === "pre-ack"
      ? [worker, role, witnessPath]
      : [worker, role],
  cwd: tmpdir(),
  env,
  timeoutMs: usesNativePipeWorker ? 30_000 : 12_000,
  // Leave a separate cleanup budget for native pipe startup under load
  // and for the intentional observation timeout.
  ...(usesNativePipeWorker
    ? { observationTimeoutMs: 20_000 }
    : scenario === "timeout"
      ? { observationTimeoutMs: 4_000 }
      : {}),
};
if (scenario === "startup")
  spec.command = "Z:\\agentics-missing-containment-program.exe";
if (scenario === "oversized-config")
  spec.env = { ...env, HUGE: "x".repeat(40_000) };
let observeCalled = false;
let nonfiniteRejectionObserved = false;
const result = await withWindowsContainment(
  spec,
  async (control) => {
    observeCalled = true;
    if (scenario === "broken-pipe") {
      assert.equal(await control.nextFrame(), "stdin-closed");
      await control.send(JSON.stringify({ value: "synthetic" }));
      return "null";
    }
    if (Object.hasOwn(protocolErrors, scenario))
      return control.nextFrame() as Promise<string>;
    if (scenario === "fragmented") {
      const first = await control.nextFrame();
      const second = await control.nextFrame();
      assert.deepEqual([first, second], ["é", 2]);
      return JSON.stringify({ frames: [first, second] });
    }
    if (scenario === "concurrent") {
      const pair = await Promise.allSettled([
        control.nextFrame(),
        control.nextFrame(),
      ]);
      const fulfilled = pair
        .filter((item) => item.status === "fulfilled")
        .map((item) => item.value);
      const rejected = pair.filter((item) => item.status === "rejected");
      assert.ok(
        rejected.length === 0 || rejected.length === 1,
        "concurrent reads must serialize or reject one",
      );
      assert.equal(fulfilled[0], "é");
      if (rejected.length === 0) assert.equal(fulfilled[1], 2);
      else assert.equal(await control.nextFrame(), 2);
      return JSON.stringify({ concurrent: true });
    }
    if (scenario === "burst") {
      await new Promise((resolve) => setTimeout(resolve, 250));
      const frames = [];
      for (let index = 0; index < 33; index++)
        frames.push(await control.nextFrame());
      assert.deepEqual(
        frames,
        Array.from({ length: 33 }, (_, index) => index),
      );
      return JSON.stringify({ burst: true });
    }
    if (scenario === "echo") {
      assert.equal(await control.nextFrame(), "ready");
      await control.send(JSON.stringify({ value: "λ" }));
      assert.deepEqual(await control.nextFrame(), { value: "λ" });
      return JSON.stringify({ echoed: true });
    }
    if (scenario === "nonfinite") {
      await assert.rejects(
        control.nextFrame().then((value) => {
          process.stdout.write("NONFINITE_ACCEPTED\n");
          return value;
        }),
        { code: "INVALID_JSON" },
      );
      nonfiniteRejectionObserved = true;
      return JSON.stringify({ nonfiniteRejected: true });
    }
    if (scenario === "large-send") {
      assert.equal(await control.nextFrame(), "ready");
      const prefix = JSON.stringify({ kind: "data", payload: { value: "" } });
      const value = "x".repeat(65_536 - Buffer.byteLength(prefix));
      await control.send(JSON.stringify({ value }));
      assert.deepEqual(await control.nextFrame(), { value });
      await assert.rejects(
        control.send(JSON.stringify({ value: `${value}x` })),
        {
          code: "FRAME_TOO_LARGE",
        },
      );
      return JSON.stringify({ largeSend: true });
    }
    if (scenario === "concurrent-send") {
      assert.equal(await control.nextFrame(), "ready");
      const first = { id: 1, value: "x".repeat(40_000) },
        second = { id: 2, value: "y".repeat(40_000) };
      await Promise.all([
        control.send(JSON.stringify(first)),
        control.send(JSON.stringify(second)),
      ]);
      assert.deepEqual(await control.nextFrame(), first);
      assert.deepEqual(await control.nextFrame(), second);
      return JSON.stringify({ concurrentSend: true });
    }
    if (scenario === "valid-crlf") {
      assert.equal(await control.nextFrame(), "crlf");
      return JSON.stringify({ validCrlf: true });
    }
    if (scenario === "max-frame") {
      const payload = await control.nextFrame();
      assert.equal(typeof payload, "string");
      assert.equal(
        Buffer.byteLength(JSON.stringify({ kind: "data", payload })),
        65_536,
      );
      return JSON.stringify({ maxFrame: true });
    }
    const frame = (await control.nextFrame()) as {
      type: string;
      childPid: number;
      workerPid: number;
    };
    assert.equal(frame.type, "ready");
    assert.ok(Number.isInteger(frame.childPid));
    const members = await control.snapshot();
    assert.ok(Object.isFrozen(members), "member evidence must be immutable");
    if (scenario === "cleanup-unconfirmed" && !bootstrapNonmember)
      assert.ok(
        members.some((entry) => entry.pid === frame.workerPid),
        "witness acquisition requires the fixture parent to remain alive",
      );
    const member = members.find((entry) => entry.pid === frame.childPid);
    assert.ok(member, "detached child belongs to owned job");
    assert.match(
      member.creationTime,
      /^(0|[1-9][0-9]*)$/,
      "creation identity must be decimal FILETIME",
    );
    if (scenario === "cleanup-unconfirmed") {
      const request = join(process.argv[3]!, "precleanup-request.json");
      const response = join(process.argv[3]!, "precleanup-response.json");
      writeFileSync(
        `${request}.tmp`,
        JSON.stringify({
          pid: frame.childPid,
          creationTime: member.creationTime,
        }),
      );
      renameSync(`${request}.tmp`, request);
      const deadline = Date.now() + 5000;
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
      if (witness?.reason === "NONMEMBER_HELD_HANDLE")
        process.stdout.write("BOOTSTRAP_NONMEMBER_REJECTED\n");
      if (witness?.reason === "NONMEMBER_WRONGLY_ACCEPTED")
        process.stdout.write("BOOTSTRAP_NONMEMBER_WRONGLY_ACCEPTED\n");
      if (witness?.matched === false)
        process.stdout.write("BOOTSTRAP_WITNESS_REJECTED\n");
      assert.equal(
        witness?.matched,
        true,
        "independent bootstrap must verify Job membership and handle creation identity before cleanup",
      );
    }
    if (scenario === "observe-error")
      throw new Error("synthetic observation failure");
    if (scenario === "observe-unsanitized")
      throw Object.assign(new Error("AGENTICS_FRAME_SENTINEL"), {
        code: "AGENTICS_FRAME_SENTINEL",
      });
    return JSON.stringify({ childPid: frame.childPid });
  },
  Object.hasOwn(faults, scenario)
    ? { testFault: faults[scenario as keyof typeof faults] }
    : undefined,
);
assert.ok(Object.isFrozen(result), "result must be immutable");
if (scenario === "cleanup-unconfirmed" && !observeCalled)
  process.stdout.write("BOOTSTRAP_CALLBACK_MISSING\n");
if (scenario === "cleanup-unconfirmed")
  assert.equal(
    observeCalled,
    true,
    "confirmation fault must not bypass observation",
  );
if (scenario === "cleanup-unconfirmed") {
  assert.equal(
    result.cleanup.confirmedEmpty,
    false,
    "unavailable confirmation cannot be reported as clean",
  );
  assert.ok(
    result.cleanup.errors.some((error) => /injected.*confirm/i.test(error)),
    "injected confirmation failure must be labeled",
  );
} else {
  assert.equal(
    result.cleanup.confirmedEmpty,
    true,
    `controlled case must prove the owned Job empty: ${JSON.stringify({
      startup: result.startupError?.code,
      observation: result.observationError?.code,
      snapshot: result.snapshotError?.code,
      cleanup: result.cleanup.errors,
    })}`,
  );
  assert.deepEqual(result.cleanup.errors, []);
}
if (scenario === "startup") {
  assert.ok(result.startupError, "missing worker must fail startup");
} else if (scenario === "oversized-config") {
  assert.equal(result.startupError?.code, "INVALID_SPEC");
  assert.equal(
    observeCalled,
    false,
    "oversized configuration must fail before worker launch",
  );
} else if (scenario === "pre-assignment") {
  assert.ok(result.startupError, "pre-assignment failure must be retained");
  assert.equal(
    existsSync(witnessPath),
    false,
    "unassigned suspended worker must never run",
  );
} else if (scenario === "pre-registration") {
  assert.equal(
    (result.startupError ?? result.observationError)?.code,
    "INJECTED_PRE_REGISTRATION",
    "pre-registration fault must be distinct from unrelated failures",
  );
  assert.equal(
    result.survivors?.some((member) => member.role) ?? false,
    false,
    "no unregistered role can be authorized",
  );
  assert.equal(
    existsSync(witnessPath),
    false,
    "cooperative fixture must not spawn a descendant before acknowledgement",
  );
} else if (Object.hasOwn(protocolErrors, scenario)) {
  assert.equal(
    result.observationError?.code,
    protocolErrors[scenario as keyof typeof protocolErrors],
    "protocol errors must retain their sanitized category",
  );
  assert.equal(
    String(result.observationError?.message ?? "").includes(
      "AGENTICS_FRAME_SENTINEL",
    ),
    false,
    "raw fixture data must not enter errors",
  );
} else if (scenario === "observe-error" || scenario === "observe-unsanitized") {
  assert.ok(result.observationError, "failed observation must remain visible");
  if (scenario === "observe-unsanitized") {
    assert.equal(result.observationError.code, "OBSERVATION_FAILED");
    assert.equal(
      result.observationError.message.includes("AGENTICS_FRAME_SENTINEL"),
      false,
    );
  }
} else if (scenario === "fragmented") {
  assert.deepEqual(
    (result.observation as Record<string, unknown> | undefined)?.frames,
    ["é", 2],
  );
} else if (scenario === "echo") {
  assert.equal(
    (result.observation as Record<string, unknown> | undefined)?.echoed,
    true,
  );
} else if (scenario === "nonfinite") {
  assert.equal(nonfiniteRejectionObserved, true);
  assert.equal(result.observation, undefined);
  assert.equal(result.observationError?.code, "INVALID_JSON");
} else if (scenario === "large-send") {
  if (result.observationError?.code === "FRAME_TOO_LARGE")
    process.stdout.write("INTERNAL_SEND_CAP_REJECTED\n");
  assert.equal(
    (result.observation as Record<string, unknown> | undefined)?.largeSend,
    true,
  );
} else if (scenario === "concurrent-send") {
  if (result.observationError) process.stdout.write("CONCURRENT_SEND_FAILED\n");
  assert.equal(
    (result.observation as Record<string, unknown> | undefined)?.concurrentSend,
    true,
  );
} else if (scenario === "concurrent") {
  assert.equal(
    (result.observation as Record<string, unknown> | undefined)?.concurrent,
    true,
  );
} else if (scenario === "burst") {
  assert.ok(
    (result.observation as Record<string, unknown> | undefined)?.burst ===
      true || result.observationError?.code === "QUEUE_OVERFLOW",
    "burst must preserve FIFO or fail explicitly at the queue limit",
  );
} else if (scenario === "valid-crlf") {
  assert.equal(
    (result.observation as Record<string, unknown> | undefined)?.validCrlf,
    true,
  );
} else if (scenario === "max-frame") {
  assert.equal(
    (result.observation as Record<string, unknown> | undefined)?.maxFrame,
    true,
  );
} else {
  assert.ok(
    (result.observation as Record<string, unknown> | undefined)?.childPid,
    JSON.stringify(result),
  );
  assert.ok(
    result.survivors?.some(
      (member) =>
        member.pid === (result.observation as { childPid: number }).childPid &&
        member.creationTime,
    ),
    "survivor must be preserved before cleanup",
  );
  if (scenario === "cleanup-unconfirmed")
    process.stdout.write(
      `BOOTSTRAP_VERIFY_PID=${(result.observation as { childPid: number }).childPid}\n`,
    );
}
process.stdout.write("CONTAINMENT_CASE_OK\n");
