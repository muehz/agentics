import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fstatSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import type { ManagedResult, ManagedSpec } from "../types.ts";

assert.ok(
  ["hash", "fd0", "fd0-control", "owned-close"].includes(process.argv[2]!),
);
const lifetime = setTimeout(() => process.exit(124), 20_000);
if (process.argv[2] === "hash") {
  assert.equal(process.argv.length, 3);
  const bytes = readFileSync(0);
  // Keep a native observation window without relying on output as authority.
  await delay(150);
  process.stdout.write(
    JSON.stringify({
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    }),
  );
} else if (process.argv[2] === "owned-close") {
  assert.equal(process.platform, "win32");
  assert.equal(process.argv.length, 4);
  assert.equal(process.env.AGENTICS_BORROWED_STDIN_CONTAINED, "windows-job");
  const report = process.argv[3]!;
  const input = path.join(path.dirname(report), "legacy-input");
  const sentinelPath = path.join(path.dirname(report), "sentinel");
  fs.writeFileSync(input, "legacy bytes");
  fs.writeFileSync(sentinelPath, "owned reuse sentinel");
  const open = fs.openSync,
    close = fs.closeSync;
  let owned: number | undefined,
    sentinel: number | undefined,
    attempts = 0,
    injected = false,
    reused = false;
  const cause = new Error(
    "injected owned input close failure after actual close",
  );
  fs.openSync = function (pathname, ...args) {
    const fd = open(pathname, ...args);
    if (pathname === input) owned = fd;
    return fd;
  };
  fs.closeSync = function (fd) {
    if (fd === owned) {
      attempts++;
      if (!injected) {
        injected = true;
        close(fd);
        sentinel = open(sentinelPath, "r");
        reused = sentinel === fd;
        throw cause;
      }
    }
    return close(fd);
  };
  syncBuiltinESMExports();
  let result: ManagedResult,
    survived = false;
  try {
    const { startManaged } = await import("../managed.ts");
    const { windowsAdapter } = await import("../windows.ts");
    result = await startManaged(
      {
        command: process.execPath,
        args: [fileURLToPath(import.meta.url), "hash"],
        cwd: process.cwd(),
        env: process.env as ManagedSpec["env"],
        stdin: input,
        stdout: { capture: 4096 },
        stderr: { capture: 4096 },
        timeoutMs: 8000,
        cleanupTimeoutMs: 3000,
      },
      windowsAdapter,
    ).wait();
    try {
      survived = fs.fstatSync(sentinel!).size === 20;
    } catch {}
  } finally {
    fs.openSync = open;
    fs.closeSync = close;
    syncBuiltinESMExports();
    if (survived) close(sentinel!);
  }
  writeFileSync(
    report,
    JSON.stringify({
      injected,
      reused,
      attempts,
      survived,
      errors: result.errors,
      cleanupTimedOut: result.cleanupTimedOut,
    }),
  );
} else if (process.argv[2] === "fd0-control") {
  assert.equal(process.argv.length, 4);
  assert.ok(
    ["windows-job", "linux-namespace"].includes(
      process.env.AGENTICS_BORROWED_STDIN_CONTAINED!,
    ),
  );
  const child = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.url), "hash"],
    {
      timeout: 5000,
      windowsHide: true,
      stdio: [0, "pipe", "pipe"],
    },
  );
  assert.equal(child.error, undefined);
  assert.equal(child.status, 0, child.stderr?.toString());
  writeFileSync(process.argv[3]!, child.stdout);
} else {
  assert.equal(process.argv.length, 4);
  assert.ok(
    ["windows-job", "linux-namespace"].includes(
      process.env.AGENTICS_BORROWED_STDIN_CONTAINED!,
    ),
  );
  const { startManaged } = await import("../managed.ts");
  const { windowsAdapter } = await import("../windows.ts");
  const { posixAdapter } = await import("../posix.ts");
  const original = fstatSync(0);
  const result = await startManaged(
    {
      command: process.execPath,
      args: [fileURLToPath(import.meta.url), "hash"],
      cwd: process.cwd(),
      env: process.env as ManagedSpec["env"],
      stdin: { file: 0 },
      stdout: { capture: 4096 },
      stderr: { capture: 4096 },
      timeoutMs: 8000,
      cleanupTimeoutMs: 3000,
    },
    process.platform === "win32" ? windowsAdapter : posixAdapter,
  ).wait();
  const after = fstatSync(0);
  writeFileSync(
    process.argv[3]!,
    JSON.stringify({
      original: { dev: original.dev, ino: original.ino, size: original.size },
      after: { dev: after.dev, ino: after.ino, size: after.size },
      errors: result.errors,
      exitCode: result.exitCode,
      stdout: result.captured.stdout?.toString("utf8"),
      cleanupTimedOut: result.cleanupTimedOut,
    }),
  );
}
clearTimeout(lifetime);
