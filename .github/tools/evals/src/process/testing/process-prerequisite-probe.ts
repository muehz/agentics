import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ManagedSpec, PlatformAdapter } from "../types.ts";

type TraceEntry =
  | { op: "native-load" | "open" | "status-written" }
  | { op: "validate" | "close"; fd: number }
  | {
      op: "fcntl";
      fd: number;
      command: number;
      minimum: number;
      result: number;
    }
  | { op: "pipe2"; pair: number[] };

const mode = process.argv[2]!;
assert.equal(process.argv.length, 3);
assert.ok(
  [
    "facade",
    "trace-linux",
    "pipe-linux",
    "close-linux",
    "startup-linux",
    "reader-linux",
    "invalid-linux",
    "invalid-output-linux",
    "abort-windows",
    "status-windows",
  ].includes(mode),
);
assert.equal(
  process.env.AGENTICS_PREREQUISITE_CONTAINED,
  process.platform === "win32" ? "windows-job" : "linux-namespace",
);
const lifetime = setTimeout(() => process.exit(124), 25_000);
const root = fs.mkdtempSync(
  path.join(tmpdir(), "agentics-process-prerequisite-"),
);
if (process.platform === "win32") {
  process.env.TEMP = root;
  process.env.TMP = root;
}
const inputPath = path.join(root, "input");
const sentinelPath = path.join(root, "sentinel");
fs.writeFileSync(inputPath, "exact borrowed bytes\r\n");
fs.writeFileSync(sentinelPath, "owned sentinel");
const input = fs.openSync(inputPath, "r");
const out = fs.openSync(path.join(root, "out"), "w+");
const err = fs.openSync(path.join(root, "err"), "w+");
const originals = {
  open: fs.openSync,
  close: fs.closeSync,
  stat: fs.fstatSync,
};
const trace: TraceEntry[] = [];
const nativePids: number[] = [];
const readers: number[] = [];
let firstDuplicate: number | undefined,
  sentinel: number | undefined,
  reused = false,
  closeAttempts = 0,
  injected = false;
let restore = () => {};
const parent = new AbortController();
const injectedCause = new Error("owned native input duplicate close sentinel");
const spec: ManagedSpec = {
  command: process.execPath,
  args: [
    fileURLToPath(new URL("./borrowed-stdin-probe.ts", import.meta.url)),
    "hash",
  ],
  cwd: root,
  env: process.env as ManagedSpec["env"],
  stdin: { file: input },
  stdout: { file: out },
  stderr: { file: err },
  cleanupTimeoutMs: 4000,
  signal: parent.signal,
};
try {
  if (mode.endsWith("linux")) {
    assert.equal(process.platform, "linux");
    const koffi = createRequire(import.meta.url)(
      "koffi",
    ) as typeof import("koffi");
    const load = koffi.load;
    koffi.load = function (...args) {
      trace.push({ op: "native-load" });
      const libc = load.apply(this, args);
      return new Proxy(libc, {
        get(target, name) {
          if (name !== "func") return Reflect.get(target, name);
          return (signature: string) => {
            const operation = /\b([a-z_0-9]+)\(/.exec(signature)![1];
            const fn = target.func(signature);
            return (...values: Parameters<typeof fn>) => {
              const result = fn(...values);
              if (operation === "fcntl") {
                trace.push({
                  op: operation,
                  fd: values[0],
                  command: values[1],
                  minimum: values[2],
                  result,
                });
                if (firstDuplicate === undefined) firstDuplicate = result;
              }
              if (operation === "pipe2" && result === 0) {
                const pair = [
                  values[0].readInt32LE(),
                  values[0].readInt32LE(4),
                ];
                trace.push({ op: operation, pair });
                readers.push(pair[0]!);
              }
              if (operation === "posix_spawn" && result === 0)
                nativePids.push(values[0].readInt32LE());
              return result;
            };
          };
        },
      });
    };
    fs.fstatSync = function (fd: number, ...args: [options?: fs.StatOptions]) {
      trace.push({ op: "validate", fd });
      return originals.stat(fd, ...args);
    } as typeof originals.stat;
    fs.openSync = function (...args) {
      trace.push({ op: "open" });
      return originals.open(...args);
    };
    fs.closeSync = function (fd) {
      trace.push({ op: "close", fd });
      if (mode === "close-linux" && fd === firstDuplicate) {
        closeAttempts++;
        if (!injected) {
          injected = true;
          originals.close(fd);
          sentinel = originals.open(sentinelPath, "r");
          reused = sentinel === fd;
          throw injectedCause;
        }
      }
      return originals.close(fd);
    };
    syncBuiltinESMExports();
    restore = () => {
      koffi.load = load;
      fs.openSync = originals.open;
      fs.closeSync = originals.close;
      fs.fstatSync = originals.stat;
      syncBuiltinESMExports();
    };
    if (
      mode === "pipe-linux" ||
      mode === "close-linux" ||
      mode === "startup-linux" ||
      mode === "reader-linux"
    ) {
      spec.stdout = { capture: 4096 };
      spec.stderr = { capture: 4096 };
    }
    if (mode === "startup-linux") spec.cwd = path.join(root, "absent");
  }
  let adapter: PlatformAdapter | undefined;
  if (mode === "reader-linux") {
    // The existing helper copies the real adapter, wraps real native launch, and fails only second Socket adoption.
    const { failedSecondPipeAdoption } =
      await import("./posix-capture-source.ts");
    const setup = await failedSecondPipeAdoption(root);
    adapter = setup.adapter;
  }
  if (mode === "abort-windows" || mode === "status-windows") {
    assert.equal(process.platform, "win32");
    const promises = await import("node:fs/promises");
    const defaultFs = (await import("node:fs/promises")).default;
    const write = promises.writeFile;
    defaultFs.writeFile = async function (pathname, ...args) {
      const result = await write(pathname, ...args);
      if (path.basename(String(pathname)) === "launch.json") {
        trace.push({ op: "status-written" });
        if (mode === "abort-windows")
          parent.abort(new Error("late setup cancellation"));
        else throw injectedCause;
      }
      return result;
    };
    syncBuiltinESMExports();
    restore = () => {
      defaultFs.writeFile = write;
      syncBuiltinESMExports();
    };
  }
  let result;
  if (adapter) {
    const { startManaged } = await import("../managed.ts");
    trace.length = 0;
    result = await startManaged(spec, adapter).wait();
  } else {
    const { runManaged } = await import("../index.ts");
    if (mode === "invalid-linux" || mode === "invalid-output-linux") {
      const closed = originals.open(inputPath, "r");
      originals.close(closed);
      if (mode === "invalid-linux") spec.stdin = { file: closed };
      else spec.stdout = { file: closed };
    }
    trace.length = 0;
    result = await runManaged(spec);
  }
  restore();
  const borrowedUsable = [input, out, err].every((fd) =>
    originals.stat(fd).isFile(),
  );
  let sentinelSurvived = false;
  if (sentinel !== undefined) {
    try {
      sentinelSurvived = originals.stat(sentinel).size === 14;
    } catch {}
  }
  const readersClosed = readers.every((fd) => {
    try {
      originals.stat(fd);
      return false;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "EBADF";
    }
  });
  const statusLeases = fs
    .readdirSync(root)
    .filter((name) => name.startsWith("agentics-eval-job-"));
  if (process.platform === "linux")
    for (const pid of nativePids)
      assert.equal(
        fs.existsSync(`/proc/${pid}`),
        false,
        `unreaped native PID ${pid}`,
      );
  console.log(
    JSON.stringify({
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      mode,
      trace,
      nativePids,
      borrowedUsable,
      readersClosed,
      readerCount: readers.length,
      statusLeases,
      reused,
      injected,
      closeAttempts,
      sentinelSurvived,
      result: {
        launcherPid: result.launcherPid,
        targetPid: result.targetPid,
        exitCode: result.exitCode,
        cancelled: result.cancelled,
        cleanupTimedOut: result.cleanupTimedOut,
        errors: result.errors,
        causeIdentity: result.errorCauses?.includes(injectedCause),
        stdout:
          result.captured.stdout?.toString("utf8") ??
          fs.readFileSync(path.join(root, "out"), "utf8"),
      },
    }),
  );
  if (sentinelSurvived) originals.close(sentinel!);
} finally {
  restore();
  for (const fd of [input, out, err]) originals.close(fd);
  fs.rmSync(root, { recursive: true, force: true });
  clearTimeout(lifetime);
}
