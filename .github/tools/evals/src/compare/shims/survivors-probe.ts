import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { readShimRecords } from "./records.ts";

type Operation = { op: unknown };

const [mode, dir] = process.argv.slice(2) as [string, string];
assert.equal(process.argv.length, 4);
assert.ok(["leak", "stale", "stopped", "sleep", "pending"].includes(mode));
assert.ok(
  (process.platform === "win32" &&
    process.env.AGENTICS_SHIM_SUITE_CONTAINED === "windows-job") ||
    (process.platform === "linux" &&
      process.env.AGENTICS_POSIX_LIFECYCLE_CONTAINER === "1" &&
      process.env.AGENTICS_SHIM_SUITE_CONTAINED === "linux-namespace"),
  "fixed survivor probe requires its retained outer owner",
);
setTimeout(() => process.exit(124), 15_000).unref();
const lines = createInterface({ input: process.stdin }),
  queue: Operation[] = [];
let waiter: ((payload: Operation) => void) | undefined;
lines.on("line", (line) => {
  const frame = JSON.parse(line) as { kind: unknown; payload: Operation };
  assert.equal(frame.kind, "data");
  if (waiter) {
    const accept = waiter;
    waiter = undefined;
    accept(frame.payload);
  } else queue.push(frame.payload);
});
const next = (): Promise<Operation> =>
  queue.length
    ? Promise.resolve(queue.shift()!)
    : new Promise((resolve) => {
        waiter = resolve;
      });
const send = (payload: unknown) =>
  process.stdout.write(JSON.stringify({ kind: "data", payload }) + "\n");
send({ phase: "boot", pid: process.pid });
assert.deepEqual(await next(), { op: "run" });
const records = join(dir, "records");
let status: number | null = null,
  signal: NodeJS.Signals | null = null,
  stdout = "",
  stderr = "",
  closed = false;
const child = spawn(
  join(
    dir,
    "..",
    "install",
    "bin",
    process.platform === "win32" ? "claude.exe" : "claude",
  ),
  ["--model", "fixture"],
  {
    cwd: join(dir, "cwd"),
    env: process.env,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  },
);
const exited = new Promise<void>((resolve, reject) => {
  child.once("error", reject);
  child.once("exit", (code, sig) => {
    status = code;
    signal = sig;
  });
  child.once("close", () => {
    closed = true;
    resolve();
  });
});
void exited.catch(() => {});
child.stdout.on("data", (bytes) => {
  stdout += bytes;
  assert.ok(stdout.length <= 1024 * 1024);
});
child.stderr.on("data", (bytes) => {
  stderr += bytes;
  assert.ok(stderr.length <= 1024 * 1024);
});
child.stdin.on("error", () => {});
child.stdin.end("fixture input");
const rows = () =>
  readShimRecords(records).map(({ value }) => ({
    role: value.role,
    lane: value.lane,
    pid: value.pid,
    ...(value.role === "descendant" ? { parentPid: value.parentPid } : {}),
    heartbeat: value.heartbeat,
  }));
const state = () => ({
  phase: "state",
  status,
  signal,
  stdout,
  stderr,
  closed,
  records: rows(),
  lateFile: existsSync(join(dir, "cwd", "late.txt")),
  ...(existsSync(join(dir, "cwd", "late.txt"))
    ? { lateBytes: readFileSync(join(dir, "cwd", "late.txt"), "utf8") }
    : {}),
});
if (mode === "stopped") await exited;
else {
  const end = performance.now() + 5000;
  for (;;) {
    let found: ReturnType<typeof rows> = [];
    try {
      found = rows();
    } catch {}
    if (
      found.some((row) => row.role === "shim") &&
      (!(mode === "leak" || mode === "stale") ||
        found.some((row) => row.role === "descendant")) &&
      (mode !== "pending" || existsSync(join(dir, "pending-ready")))
    )
      break;
    if (closed || performance.now() >= end)
      throw Error("survivor probe readiness unavailable");
    await delay(10);
  }
}
send({ ...state(), phase: "ready" });
for (;;) {
  const message = await next();
  assert.deepEqual(Object.keys(message), ["op"]);
  if (message.op === "wait") {
    await exited;
    send(state());
  } else if (message.op === "state") send(state());
  else if (message.op === "done") {
    // No recorded PID can authorize termination. The subject is bounded and the
    // outer Job/namespace retains independent terminal cleanup authority.
    await exited;
    send({ ...state(), phase: "done" });
    lines.close();
    break;
  } else assert.fail("unknown fixed survivor operation");
}
