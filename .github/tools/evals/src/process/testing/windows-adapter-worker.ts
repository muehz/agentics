import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { windowsAdapter } from "../windows.ts";
import type { ManagedChild } from "../types.ts";
import type { Readable } from "node:stream";
import { witnessWindowsCompletion } from "./windows-completion-witness.ts";

const [scenario, dir, cwd, timeoutMs] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
];
const target = fileURLToPath(
  new URL("./windows-adapter-target.ts", import.meta.url),
);
const lines = createInterface({ input: process.stdin });
const queue: unknown[] = [];
let waiting: ((payload: unknown) => void) | undefined;
lines.on("line", (line) => {
  const frame = JSON.parse(line);
  if (waiting) {
    const resolve = waiting;
    waiting = undefined;
    resolve(frame.payload);
  } else queue.push(frame.payload);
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
const lifetime = setTimeout(() => process.exit(124), Number(timeoutMs));
send({ phase: "worker", pid: process.pid });
await next();
const outPath = join(dir, "stdout.txt");
const errPath = join(dir, "stderr.txt");
const out = openSync(outPath, "wx+");
const err = openSync(errPath, "wx+");

function readFd(fd: number): string {
  const size = fstatSync(fd).size;
  const buf = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const n = readSync(fd, buf, offset, size - offset, offset);
    if (n === 0) break;
    offset += n;
  }
  return buf.subarray(0, offset).toString("utf8");
}
let child: ManagedChild | undefined;
let cleaned = false;

async function waitTarget(directory = dir) {
  let exited = false;
  child!.exit
    .finally(() => {
      exited = true;
    })
    .catch(() => {});
  const until = performance.now() + 5000;
  while (!existsSync(join(directory, "target.json"))) {
    assert.equal(
      exited,
      false,
      "target exited before producing its ready marker",
    );
    assert.ok(
      performance.now() < until,
      "target did not produce its ready marker",
    );
    await delay(20);
  }
  return JSON.parse(readFileSync(join(directory, "target.json"), "utf8"));
}

function bytes(stream: Readable | null) {
  assert.ok(stream, "adapter did not return the requested output pipe");
  const chunks: Buffer[] = [];
  return new Promise<string>((resolve, reject) => {
    stream.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    stream.once("error", reject);
    stream.once("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

try {
  const role =
    scenario === "quiet" || scenario === "pipes"
      ? "quiet"
      : scenario === "status"
        ? "live"
        : "tree";
  const spec = {
    command: process.execPath,
    args: [target, role, dir],
    cwd: scenario === "bad-cwd" ? join(dir, "missing-cwd") : cwd,
    env: {
      SYSTEMROOT: (process.env.SYSTEMROOT ?? process.env.SystemRoot)!,
      TEMP: dir,
      TMP: dir,
      AGENTICS_ADAPTER_FIXTURE_VALUE: "<test-value>",
      ...(process.env.PSModuleAnalysisCachePath === undefined
        ? {}
        : { PSModuleAnalysisCachePath: process.env.PSModuleAnalysisCachePath }),
    },
    stdout: { file: out },
    stderr: { file: err },
    timeoutMs: 8000,
    cleanupTimeoutMs: 2000,
  };
  if (scenario === "held-file") {
    for (let run = 0; run < 20; run++) {
      const directory = join(dir, `held-${run}`);
      mkdirSync(directory);
      child = await windowsAdapter.launch(
        { ...spec, args: [target, "held-tree", directory] },
        { stdout: out, stderr: err },
      );
      cleaned = false;
      await waitTarget(directory);
      const { pid: leafPid } = JSON.parse(
        readFileSync(join(directory, "leaf.json"), "utf8"),
      );
      const heldPath = join(directory, "held.txt");
      assert.throws(() => unlinkSync(heldPath), { code: /^(EBUSY|EPERM)$/ });
      assert.ok(existsSync(heldPath));
      send({ phase: "started", leafPid, targetPid: child.targetPid });
      await next();
      const completion = witnessWindowsCompletion();
      try {
        await child.killTree();
        unlinkSync(heldPath);
        completion.assertConfirmed();
      } finally {
        completion.release();
      }
      cleaned = true;
      send({ phase: "done", removed: !existsSync(heldPath) });
      await next();
    }
  } else if (scenario === "consoleless") {
    const fixture = fileURLToPath(
      new URL("./windows-consoleless-host.ts", import.meta.url),
    );
    const host = spawn(process.execPath, [fixture, target, dir, cwd], {
      detached: true,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const terminal = new Promise<number | null>((resolve, reject) => {
      host.once("error", reject);
      host.once("exit", resolve);
    });
    const completion = Promise.all([
      terminal,
      bytes(host.stdout),
      bytes(host.stderr),
    ]);
    void completion.catch(() => {});
    send({ phase: "consoleless-host", pid: host.pid });
    await next();
    host.stdin.end();
    const [code, result, stderr] = await completion;
    assert.equal(code, 0, stderr);
    send({ phase: "done", exits: JSON.parse(result) });
  } else if (scenario === "bad-cwd") {
    let failure;
    try {
      child = await windowsAdapter.launch(spec, { stdout: out, stderr: err });
    } catch (error) {
      failure = (error as Error).message;
    }
    if (child) {
      await child.killTree();
      await child.exit;
      cleaned = true;
    }
    send({
      phase: "done",
      failure: failure ?? null,
      targetStarted: existsSync(join(dir, "target.json")),
      directories: readdirSync(dir, { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isDirectory() && entry.name.startsWith("agentics-eval-job-"),
        )
        .map((entry) => entry.name),
    });
  } else {
    const pipe = scenario === "pipes";
    child = await windowsAdapter.launch(spec, {
      stdout: pipe ? "pipe" : out,
      stderr: pipe ? "pipe" : err,
    });
    if (scenario === "quiet" || pipe) {
      const output = pipe
        ? Promise.all([bytes(child.stdout), bytes(child.stderr)])
        : undefined;
      const exit = await child.exit;
      const captured = output ? await output : [readFd(out), readFd(err)];
      await child.killTree({
        naturalExit: true,
        deadlineMs: performance.now() + spec.cleanupTimeoutMs,
      });
      cleaned = true;
      send({
        phase: "done",
        exit,
        launcherPid: child.launcherPid,
        targetPid: child.targetPid,
        workerPid: process.pid,
        stdout: captured[0],
        stderr: captured[1],
      });
    } else {
      const ready = await waitTarget();
      const leaf =
        scenario === "status"
          ? undefined
          : JSON.parse(readFileSync(join(dir, "leaf.json"), "utf8"));
      const status = readdirSync(dir, { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isDirectory() && existsSync(join(dir, entry.name, "pid")),
        )
        .map((entry) => join(dir, entry.name));
      send({
        phase: "started",
        launcherPid: child.launcherPid,
        targetPid: child.targetPid,
        actualTargetPid: ready.pid,
        leafPid: leaf?.pid,
        statusDirectories: status,
        launchJsonPresent: status.some((entry) =>
          existsSync(join(entry, "launch.json")),
        ),
      });
      await next();
      if (scenario === "natural-tree")
        writeFileSync(join(dir, "leader-exit"), "");
      else await child.killTree();
      const exit = await child.exit;
      let cleanupError;
      if (scenario === "natural-tree") {
        try {
          await child.killTree({
            naturalExit: true,
            deadlineMs: performance.now() + spec.cleanupTimeoutMs,
          });
        } catch (error) {
          cleanupError = (error as Error).message;
        }
      } else await child.killTree();
      cleaned = true;
      send({
        phase: "done",
        exit,
        cleanupError,
        remainingStatusDirectories: status.filter((entry) => existsSync(entry)),
      });
    }
  }
} catch (error) {
  const fixtureError =
    scenario === "held-file" ? readFd(err).slice(0, 1024) : "";
  send({
    phase: "failed",
    message: `${(error as Error).message}${fixtureError ? `\n${fixtureError}` : ""}`,
  });
} finally {
  if (child && !cleaned) {
    try {
      await child.killTree();
      await child.exit;
    } catch {
      send({ phase: "cleanup-failed" });
    }
  }
  closeSync(out);
  closeSync(err);
}
if (scenario !== "held-file") await next();
clearTimeout(lifetime);
process.exit(0);
