import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { ManagedChild, ManagedExit } from "../types.ts";

const [scenario, directory, cwd, adapterPath] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
];
const { windowsAdapter, closeDeferredJob } = (await import(
  pathToFileURL(adapterPath) as unknown as string
)) as typeof import("../windows.ts") & { closeDeferredJob?: () => boolean };
const target = fileURLToPath(
  new URL("./windows-backup-target.ts", import.meta.url),
);
const queue: unknown[] = [];
let waiting: ((payload: unknown) => void) | undefined;
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const { payload } = JSON.parse(line);
  if (!waiting) queue.push(payload);
  else {
    const resolve = waiting;
    waiting = undefined;
    resolve(payload);
  }
});
lines.on("close", () => process.exit(0));
const next = () =>
  queue.length
    ? Promise.resolve(queue.shift())
    : new Promise((resolve) => {
        waiting = resolve;
      });
const send = (payload: unknown) =>
  process.stdout.write(JSON.stringify({ kind: "data", payload }) + "\n");
const lifetime = setTimeout(() => process.exit(124), 25_000);
send({ phase: "worker", pid: process.pid });
await next();
const out = openSync(join(directory, "stdout.txt"), "wx");
const err = openSync(join(directory, "stderr.txt"), "wx");
let child: ManagedChild | undefined;
let exitSettled = false,
  exitResult: ManagedExit | undefined,
  exitError: string | undefined;
const messages = (error: unknown): { name: string; message: string }[] =>
  error instanceof AggregateError
    ? error.errors.flatMap(messages)
    : [{ name: (error as Error).name, message: (error as Error).message }];
try {
  const spec = {
    command: process.execPath,
    args: [target, "leader", directory],
    cwd,
    env: {
      SYSTEMROOT: (process.env.SYSTEMROOT ?? process.env.SystemRoot)!,
      TEMP: directory,
      TMP: directory,
    },
    stdout: { file: out },
    stderr: { file: err },
    timeoutMs: 12_000,
    cleanupTimeoutMs: 3000,
  };
  if (scenario === "missing-helper") {
    const marker = join(directory, "target-executed");
    const args = [
      "-e",
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed')`,
    ];
    let failures: ReturnType<typeof messages> = [];
    try {
      child = await windowsAdapter.launch(
        { ...spec, args },
        { stdout: out, stderr: err },
      );
    } catch (error) {
      failures = messages(error);
    }
    send({
      phase: "done",
      failures,
      targetStarted: existsSync(marker),
      statusPresent: readdirSync(directory).some((name) =>
        name.startsWith("agentics-eval-job-"),
      ),
    });
    await next();
  } else {
    child = await windowsAdapter.launch(spec, { stdout: out, stderr: err });
    void child.exit.then(
      (value) => {
        exitSettled = true;
        exitResult = value;
      },
      (error) => {
        exitSettled = true;
        exitError = (error as Error).message;
      },
    );
    const readyDeadline = performance.now() + 6000;
    while (!existsSync(join(directory, "leader.json"))) {
      assert.ok(
        performance.now() < readyDeadline,
        "Job-owned target tree did not become ready",
      );
      await delay(20);
    }
    const { pid: leafPid } = JSON.parse(
      readFileSync(join(directory, "leaf.json"), "utf8"),
    );
    const status = readdirSync(directory, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() &&
          entry.name.startsWith("agentics-eval-job-") &&
          existsSync(join(directory, entry.name, "pid")),
      )
      .map((entry) => join(directory, entry.name));
    assert.equal(
      status.length,
      1,
      "running adapter must have one owned status directory",
    );
    send({
      phase: "started",
      launcherPid: child.launcherPid,
      targetPid: child.targetPid,
      leafPid,
    });
    await next();
    const began = performance.now();
    const cleanup = child.killTree();
    const repeat = child.killTree();
    const failures = await cleanup.then(() => [], messages);
    send({
      phase: "attempted",
      elapsedMs: performance.now() - began,
      cleanupTimeoutMs: spec.cleanupTimeoutMs,
      failures,
      sameCleanupPromise: cleanup === repeat,
      exitSettled,
      exitResult,
      exitError,
      statusPresent: existsSync(status[0]!),
    });
    await next();
    writeFileSync(join(directory, "release"), "");
    await child.exit;
    assert.equal(closeDeferredJob?.(), true, "expected deferred Job close");
    const releaseDeadline = performance.now() + 5000;
    while (existsSync(status[0]!)) {
      assert.ok(
        performance.now() < releaseDeadline,
        "Job status directory was not removed after launcher exit",
      );
      await delay(20);
    }
    send({
      phase: "done",
      exitResult,
      exitError,
      statusPresent: existsSync(status[0]!),
    });
    await next();
  }
} catch (error) {
  send({ phase: "failed", message: (error as Error).message });
  await next();
} finally {
  if (child) void child.killTree().catch(() => {});
  closeDeferredJob?.();
  closeSync(out);
  closeSync(err);
  clearTimeout(lifetime);
  lines.close();
}
