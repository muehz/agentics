import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  WindowsNativeError,
  loadWindowsNative,
} from "../../process/windows-native.ts";
import { createSandbox } from "../fixture.ts";
import { installShims, mergeShimEnv } from "../shims/install.ts";
import { readShimRecords } from "../shims/records.ts";
import {
  WINDOWS_PID_REGISTRATION_ENV,
  consumePidRegistrationEnv,
  formatPidRegistrationToken,
  registerWindowsShimPid,
} from "../shims/windows-pid-registration.ts";
import { cleanEnv } from "../spawn.ts";
import { canonicalTmpdir } from "../testing/tmp.ts";
import { providerFixture } from "./fixture.ts";
import { runWithShimLifecycle } from "./shim-lifecycle.ts";
import { shimServices } from "./shim-services.ts";
import {
  createWindowsPidRetainer,
  type PidRetainerNativeOps,
} from "./windows-pid-retainer.ts";

const repoRoot = fileURLToPath(new URL("../../../../../../", import.meta.url));
const registrationModuleUrl = new URL(
  "../shims/windows-pid-registration.ts",
  import.meta.url,
).href;
const ERROR_INVALID_PARAMETER = 87;
const win32Only = {
  skip:
    process.platform !== "win32" ? "Windows-only PID handle retainer" : false,
  timeout: 15_000,
};

type PidProbe =
  | {
      readonly open: true;
      readonly exited: boolean;
      readonly creationTime: bigint;
    }
  | { readonly open: false; readonly code: number };

function probePidHandle(pid: number): PidProbe {
  const native = loadWindowsNative();
  let handle: bigint;
  try {
    handle = native.openMember(BigInt(pid));
  } catch (cause) {
    if (cause instanceof WindowsNativeError)
      return { open: false, code: cause.code };
    throw cause;
  }
  try {
    return {
      open: true,
      exited: native.waitZero(handle),
      creationTime: native.creationTime(handle),
    };
  } finally {
    native.close(handle);
  }
}

async function assertReleased(
  pid: number,
  creationTime: bigint,
  label: string,
): Promise<void> {
  const deadline = performance.now() + 500;
  for (;;) {
    const after = probePidHandle(pid);
    if (!after.open) {
      assert.equal(
        after.code,
        ERROR_INVALID_PARAMETER,
        `${label}: unexpected OpenProcess error ${after.code} for pid ${pid}`,
      );
      return;
    }
    if (after.creationTime !== creationTime) return;
    if (performance.now() >= deadline)
      assert.fail(`${label}: expected pid ${pid} handle to be released`);
    await delay(10);
  }
}

async function runRegistrationChild(options: {
  rawToken: string;
  lane: string;
  count?: number;
  timeoutMs?: number;
  rendezvousOverride?: string;
}): Promise<{ pid: number; code: number | null; stderr: string }> {
  const script = `
import {
  consumePidRegistrationEnv,
  registerWindowsShimPid,
} from ${JSON.stringify(registrationModuleUrl)};
const rawToken = consumePidRegistrationEnv();
if (rawToken === undefined) throw new Error("missing registration token env");
const count = ${options.count ?? 1};
for (let i = 0; i < count; i++) {
  await registerWindowsShimPid(
    rawToken,
    ${JSON.stringify(options.lane)},
    ${JSON.stringify({
      timeoutMs: options.timeoutMs ?? 2_000,
      ...(options.rendezvousOverride !== undefined
        ? { rendezvousOverride: options.rendezvousOverride }
        : {}),
    })},
  );
}
`;
  const env = mergeShimEnv(cleanEnv(), {
    [WINDOWS_PID_REGISTRATION_ENV]: options.rawToken,
  });
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });
  let settled = false;
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", (err) => {
      settled = true;
      reject(err);
    });
    child.once("close", (code) => {
      settled = true;
      resolve(code);
    });
  });
  try {
    const code = await exited;
    assert.ok(child.pid, "child process must have a pid");
    return { pid: child.pid, code, stderr };
  } finally {
    if (!settled) {
      child.kill();
      await exited.catch(() => {});
    }
  }
}

async function sendRawFrame(
  pipePath: string,
  payload: string,
  timeoutMs = 1_000,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(pipePath);
    let settled = false;
    let reply = "";
    const finish = (fn: (v: never) => void, val: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      fn(val as never);
    };
    const timer = setTimeout(
      () => finish(reject, new Error("raw frame timed out")),
      timeoutMs,
    );
    socket.once("connect", () => socket.write(payload));
    socket.on("data", (chunk: Buffer) => {
      reply += chunk.toString("utf8");
      if (reply.includes("\n")) finish(resolve, reply);
    });
    socket.once("end", () => finish(resolve, reply));
    socket.once("error", (err) => finish(reject, err));
  });
}

async function runInstalledClaude(
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): Promise<{ code: number | null; stderr: string }> {
  const binDir = env.PATH?.split(";")[0];
  assert.ok(binDir);
  const child = spawn(join(binDir, "claude.exe"), ["--model", "fixture"], {
    cwd,
    env: { ...env },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let settled = false;
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  child.stdout.resume();
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", (err) => {
      settled = true;
      reject(err);
    });
    child.once("close", (code) => {
      settled = true;
      resolve(code);
    });
  });
  try {
    child.stdin.end("hello\n");
    return { code: await exited, stderr };
  } finally {
    if (!settled) {
      child.stdin.destroy();
      child.kill();
      await exited.catch(() => {});
    }
  }
}

test(
  "retainer binds OS-verified child peer PID with non-inheritable handle and releases idempotently",
  win32Only,
  async () => {
    const realNative = loadWindowsNative();
    let sawInheritableCheck = false;
    const trackedNative: PidRetainerNativeOps = {
      openMember: (pid) => realNative.openMember(pid),
      waitZero: (handle) => realNative.waitZero(handle),
      isInheritable: (handle) => {
        const result = realNative.isInheritable(handle);
        assert.equal(result, false);
        sawInheritableCheck = true;
        return result;
      },
      close: (handle) => realNative.close(handle),
    };
    const retainer = await createWindowsPidRetainer({
      lanes: ["claude"],
      native: trackedNative,
    });
    try {
      const child = await runRegistrationChild({
        rawToken: retainer.envValue,
        lane: "claude",
      });
      assert.equal(child.code, 0, child.stderr);
      assert.equal(sawInheritableCheck, true);
      assert.equal(retainer.retainedCount(), 1);
      await delay(50);
      const held = probePidHandle(child.pid);
      assert.equal(held.open, true);
      assert.equal(held.exited, true);

      retainer.close();
      retainer.close();
      assert.equal(retainer.retainedCount(), 0);
      await assertReleased(
        child.pid,
        held.creationTime,
        "after retainer close",
      );
    } finally {
      retainer.close();
    }
  },
);

test(
  "negative: isolated positive-control resolver rejects invalid prefix, extra pid, and oversized valid JSON before peer lookup",
  win32Only,
  async () => {
    let peerLookups = 0;
    const opened: bigint[] = [];
    const closed: bigint[] = [];
    const retainer = await createWindowsPidRetainer({
      lanes: ["claude"],
      resolvePeerPid: () => {
        peerLookups++;
        return 424242;
      },
      native: {
        openMember: (pid) => {
          const handle = 7000n + pid;
          opened.push(handle);
          return handle;
        },
        waitZero: () => false,
        isInheritable: () => false,
        close: (handle) => {
          closed.push(handle);
        },
      },
    });
    try {
      const validRendezvous = `${retainer.pipePath}-${"a".repeat(32)}`;
      const validFrame =
        JSON.stringify({
          token: retainer.token,
          rendezvous: validRendezvous,
          lane: "claude",
        }) + "\n";

      // 1. Invalid rendezvous prefix (otherwise valid frame) refused BEFORE peer lookup.
      const invalidPrefix =
        JSON.stringify({
          token: retainer.token,
          rendezvous: `\\\\.\\pipe\\agentics-eval-shim-${"0".repeat(32)}-${"a".repeat(32)}`,
          lane: "claude",
        }) + "\n";
      assert.equal(
        await sendRawFrame(retainer.pipePath, invalidPrefix),
        "err\n",
      );
      assert.equal(peerLookups, 0);
      assert.equal(retainer.retainedCount(), 0);

      // 2. Extra wire-supplied pid field (otherwise valid frame) refused BEFORE peer lookup.
      const extraPid =
        JSON.stringify({
          token: retainer.token,
          rendezvous: validRendezvous,
          lane: "claude",
          pid: 424242,
        }) + "\n";
      assert.equal(await sendRawFrame(retainer.pipePath, extraPid), "err\n");
      assert.equal(peerLookups, 0);
      assert.equal(retainer.retainedCount(), 0);

      // 3. Oversized-but-valid JSON frame (> 256 bytes, valid JSON) refused BEFORE peer lookup.
      const oversizedValidJson = " ".repeat(90) + validFrame;
      assert.ok(Buffer.byteLength(oversizedValidJson, "utf8") > 256);
      assert.doesNotThrow(() => JSON.parse(oversizedValidJson));
      assert.equal(
        await sendRawFrame(retainer.pipePath, oversizedValidJson),
        "err\n",
      );
      assert.equal(peerLookups, 0);
      assert.equal(retainer.retainedCount(), 0);

      // 4. Positive control: identical valid frame reaches peer lookup and retains handle.
      assert.equal(await sendRawFrame(retainer.pipePath, validFrame), "ok\n");
      assert.equal(peerLookups, 1);
      assert.equal(retainer.retainedCount(), 1);
      assert.deepEqual(opened, [7000n + 424242n]);
    } finally {
      retainer.close();
    }
    assert.deepEqual(closed, [7000n + 424242n]);
  },
);

test(
  "negative: throwing peer resolver fails closed without crashing and leaves retainer usable",
  win32Only,
  async () => {
    let calls = 0;
    const closed: bigint[] = [];
    const retainer = await createWindowsPidRetainer({
      lanes: ["claude"],
      resolvePeerPid: () => {
        calls++;
        if (calls === 1) throw new Error("injected peer lookup failure");
        return 515151;
      },
      native: {
        openMember: () => 8100n,
        waitZero: () => false,
        isInheritable: () => false,
        close: (handle) => {
          closed.push(handle);
        },
      },
    });
    try {
      const frame =
        JSON.stringify({
          token: retainer.token,
          rendezvous: `${retainer.pipePath}-${"c".repeat(32)}`,
          lane: "claude",
        }) + "\n";
      assert.equal(await sendRawFrame(retainer.pipePath, frame), "err\n");
      assert.equal(retainer.retainedCount(), 0);

      assert.equal(await sendRawFrame(retainer.pipePath, frame), "ok\n");
      assert.equal(retainer.retainedCount(), 1);
    } finally {
      retainer.close();
    }
    assert.deepEqual(closed, [8100n]);
  },
);

test(
  "negative: retainer rejects unauthorized, self, disallowed-lane, duplicate, malformed, stalled and over-cap callers",
  win32Only,
  async () => {
    const retainer = await createWindowsPidRetainer({
      lanes: ["claude"],
      ioTimeoutMs: 150,
      maxHandles: 2,
    });
    try {
      // 1. Self-registration from owning process must be rejected via OS peer PID.
      await assert.rejects(
        registerWindowsShimPid(retainer.envValue, "claude", {
          timeoutMs: 1_000,
        }),
        /rejected/,
      );
      assert.equal(retainer.retainedCount(), 0);

      // 2. Wrong secret token must be rejected.
      const wrongToken = formatPidRegistrationToken(
        retainer.pipePath,
        randomBytes(24).toString("hex"),
      );
      const unauthorized = await runRegistrationChild({
        rawToken: wrongToken,
        lane: "claude",
      });
      assert.notEqual(unauthorized.code, 0);
      assert.equal(retainer.retainedCount(), 0);

      // 3. Disallowed lane must be rejected.
      const wrongLane = await runRegistrationChild({
        rawToken: retainer.envValue,
        lane: "codex",
      });
      assert.notEqual(wrongLane.code, 0);
      assert.equal(retainer.retainedCount(), 0);

      // 4. Malformed JSON must be rejected.
      assert.equal(await sendRawFrame(retainer.pipePath, "{bad\n"), "err\n");
      assert.equal(retainer.retainedCount(), 0);

      // 5. Stalled client that sends nothing is timed out and does not wedge the server.
      await new Promise<void>((resolve, reject) => {
        const stalled = net.connect(retainer.pipePath);
        const guard = setTimeout(() => {
          stalled.destroy();
          reject(new Error("stalled client was not disconnected by retainer"));
        }, 1_500);
        stalled.once("close", () => {
          clearTimeout(guard);
          resolve();
        });
        stalled.on("error", () => {});
      });

      // 6. Duplicate registration by the same live child fails on the second call.
      const duplicate = await runRegistrationChild({
        rawToken: retainer.envValue,
        lane: "claude",
        count: 2,
      });
      assert.notEqual(duplicate.code, 0);
      assert.equal(retainer.retainedCount(), 1);

      // 7. Second distinct child succeeds up to maxHandles=2, third is refused by cap.
      const second = await runRegistrationChild({
        rawToken: retainer.envValue,
        lane: "claude",
      });
      assert.equal(second.code, 0, second.stderr);
      assert.equal(retainer.retainedCount(), 2);

      const third = await runRegistrationChild({
        rawToken: retainer.envValue,
        lane: "claude",
      });
      assert.notEqual(third.code, 0);
      assert.equal(retainer.retainedCount(), 2);
    } finally {
      retainer.close();
    }
  },
);

test(
  "negative: retainer refuses exited or inheritable handles without double-closing even when close throws",
  win32Only,
  async () => {
    for (const fault of ["exited", "inheritable"] as const) {
      const closed: bigint[] = [];
      const retainer = await createWindowsPidRetainer({
        lanes: ["claude"],
        resolvePeerPid: () => 424242,
        native: {
          openMember: () => 9001n,
          waitZero: () => fault === "exited",
          isInheritable: () => fault === "inheritable",
          close: (handle) => {
            closed.push(handle);
            throw new Error("injected close failure");
          },
        },
      });
      try {
        const reply = await sendRawFrame(
          retainer.pipePath,
          JSON.stringify({
            token: retainer.token,
            rendezvous: `${retainer.pipePath}-${"b".repeat(32)}`,
            lane: "claude",
          }) + "\n",
        );
        assert.equal(reply, "err\n");
        assert.equal(retainer.retainedCount(), 0);
        assert.deepEqual(closed, [9001n]);
      } finally {
        retainer.close();
      }
    }
  },
);

test(
  "negative: retainer.close attempts every handle close, reports cleanup failure, and never double-closes",
  win32Only,
  async () => {
    let nextPid = 600001;
    let nextHandle = 9100n;
    const attempted: bigint[] = [];
    const closeErr = new Error("close failure on first handle");
    const retainer = await createWindowsPidRetainer({
      lanes: ["claude"],
      resolvePeerPid: () => nextPid++,
      native: {
        openMember: () => nextHandle++,
        waitZero: () => false,
        isInheritable: () => false,
        close: (handle) => {
          attempted.push(handle);
          if (handle === 9100n) throw closeErr;
        },
      },
    });
    const makeFrame = (suffix: string) =>
      JSON.stringify({
        token: retainer.token,
        rendezvous: `${retainer.pipePath}-${suffix.repeat(32)}`,
        lane: "claude",
      }) + "\n";
    assert.equal(await sendRawFrame(retainer.pipePath, makeFrame("d")), "ok\n");
    assert.equal(await sendRawFrame(retainer.pipePath, makeFrame("e")), "ok\n");
    assert.equal(retainer.retainedCount(), 2);

    assert.throws(
      () => retainer.close(),
      (error: unknown) => error === closeErr,
    );
    assert.deepEqual(attempted, [9100n, 9101n]);
    assert.equal(retainer.retainedCount(), 0);
    // Second close is idempotent and must not double-close any handle.
    retainer.close();
    assert.deepEqual(attempted, [9100n, 9101n]);
  },
);

test(
  "negative: rejected, unreachable, or malformed PID registration exits shim nonzero with zero records",
  win32Only,
  async () => {
    const root = mkdtempSync(join(canonicalTmpdir(), "agentics-retainer-neg-"));
    const retainer = await createWindowsPidRetainer({ lanes: ["codex"] });
    try {
      const workDir = join(root, "work");
      mkdirSync(workDir);
      const scriptPath = join(root, "script.json");
      writeFileSync(
        scriptPath,
        JSON.stringify({
          rules: [{ match: "", responses: [{ mode: "card" }] }],
        }),
      );
      const deadPipeToken = formatPidRegistrationToken(
        `\\\\.\\pipe\\agentics-eval-shim-${randomBytes(16).toString("hex")}`,
        randomBytes(24).toString("hex"),
      );
      for (const [label, tokenValue] of [
        ["rejected-lane", retainer.envValue],
        ["dead-pipe", deadPipeToken],
        ["malformed-token", "not-a-valid-token"],
      ] as const) {
        const recordDir = join(root, `records-${label}`);
        const installed = await installShims(join(root, `install-${label}`), {
          lanes: ["claude"],
          env: mergeShimEnv(cleanEnv(), {
            AGENTICS_EVAL_SHIM_DIR: recordDir,
            AGENTICS_EVAL_SHIM_SCRIPT: scriptPath,
            [WINDOWS_PID_REGISTRATION_ENV]: tokenValue,
          }),
        });
        const run = await runInstalledClaude(installed.env, workDir);
        assert.equal(run.code, 70, `${label}: expected exit 70`);
        assert.match(run.stderr, /shim pid reservation failed/);
        assert.deepEqual(
          readdirSync(recordDir),
          [],
          `${label}: rejected registration must not write any files in recordDir`,
        );
      }
      assert.equal(retainer.retainedCount(), 0);
    } finally {
      retainer.close();
      rmSync(root, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    }
  },
);

test(
  "negative: registration times out cleanly when server accepts without acknowledging",
  win32Only,
  async () => {
    const pipePath = `\\\\.\\pipe\\agentics-eval-shim-${randomBytes(16).toString("hex")}`;
    const token = randomBytes(24).toString("hex");
    const rawToken = formatPidRegistrationToken(pipePath, token);
    const sockets = new Set<net.Socket>();
    const silentServer = net.createServer((socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      socket.on("error", () => {});
    });
    await new Promise<void>((resolve, reject) => {
      silentServer.once("error", reject);
      silentServer.listen(pipePath, () => {
        silentServer.off("error", reject);
        resolve();
      });
    });
    try {
      await assert.rejects(
        registerWindowsShimPid(rawToken, "claude", { timeoutMs: 150 }),
        /timed out/,
      );
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => silentServer.close(() => resolve()));
    }
  },
);

test(
  "private handshake env var is omitted from raw record.env, canonical shims output, and responder handoff",
  win32Only,
  async () => {
    const sandbox = createSandbox();
    const extraDir = mkdtempSync(
      join(canonicalTmpdir(), "agentics-retainer-env-"),
    );
    try {
      providerFixture({ sandbox, repoRoot });
      const workDir = join(sandbox.root, "work");
      mkdirSync(workDir);
      const responderPath = join(extraDir, "responder.mjs");
      writeFileSync(
        responderPath,
        `export default function respond(invocation) {
  for (const key of Object.keys(invocation.env)) {
    if (key.toUpperCase() === ${JSON.stringify(WINDOWS_PID_REGISTRATION_ENV)})
      throw new Error("private PID registration env leaked into responder");
  }
  return { text: "ok" };
}
`,
      );
      const service = await shimServices({
        lanes: ["claude"],
        responder: responderPath,
      })({ sandbox, repoRoot });
      assert.ok(
        service.env?.[WINDOWS_PID_REGISTRATION_ENV],
        "Windows shimServices must opt into PID registration",
      );

      const lifecycle = await runWithShimLifecycle(
        service,
        async (svc, recordDir) => {
          const run = await runInstalledClaude(svc.env!, workDir);
          assert.equal(run.code, 0, run.stderr);
          const rows = readShimRecords(recordDir);
          assert.equal(rows.length, 1);
          const row = rows[0]!.value;
          assert.equal(row.role, "shim");
          const envKeys = Object.keys(row.env).map((k) => k.toUpperCase());
          assert.ok(
            !envKeys.includes(WINDOWS_PID_REGISTRATION_ENV),
            "private PID registration env must not appear in raw record.env",
          );
        },
      );
      const canonical = lifecycle.finishRecords.get("shims")?.toString("utf8");
      assert.ok(canonical);
      assert.doesNotMatch(canonical, /AGENTICS_EVAL_SHIM_PID_TOKEN/i);
      assert.doesNotMatch(canonical, /agentics-eval-shim-[0-9a-f]{32}/);
    } finally {
      sandbox.dispose();
      rmSync(extraDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    }
  },
);

test(
  "retainer handles a concurrent burst of participating child processes and releases all on close",
  win32Only,
  async () => {
    const retainer = await createWindowsPidRetainer({ lanes: ["claude"] });
    try {
      const children = await Promise.all(
        Array.from({ length: 8 }, () =>
          runRegistrationChild({
            rawToken: retainer.envValue,
            lane: "claude",
          }),
        ),
      );
      for (const child of children) assert.equal(child.code, 0, child.stderr);
      assert.equal(retainer.retainedCount(), 8);
      await delay(50);
      const held = new Map<number, bigint>();
      for (const child of children) {
        const probe = probePidHandle(child.pid);
        assert.equal(probe.open, true);
        assert.equal(probe.exited, true);
        held.set(child.pid, probe.creationTime);
      }
      retainer.close();
      assert.equal(retainer.retainedCount(), 0);
      for (const [pid, creationTime] of held) {
        await assertReleased(pid, creationTime, "burst after close");
      }
    } finally {
      retainer.close();
    }
  },
);

test("consumePidRegistrationEnv removes matching entries cleanly", () => {
  const env: NodeJS.ProcessEnv = {
    [WINDOWS_PID_REGISTRATION_ENV]: "value",
    OTHER: "keep",
  };
  assert.equal(consumePidRegistrationEnv(env), "value");
  assert.equal(Object.hasOwn(env, WINDOWS_PID_REGISTRATION_ENV), false);
  assert.equal(env.OTHER, "keep");
  assert.equal(consumePidRegistrationEnv(env), undefined);
});
