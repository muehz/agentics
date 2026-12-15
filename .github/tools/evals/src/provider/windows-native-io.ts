import { spawn } from "node:child_process";
import { once } from "node:events";
import { win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { windowsPathUnits } from "../platform/fs-path.ts";
import { FilesystemError } from "../platform/fs-error.ts";
import {
  loadWindowsKoffi,
  type WindowsKoffiBindings,
} from "../platform/windows-koffi.ts";
import { encodeByteString } from "../encoding/byte-string.ts";
import { windowsApplicationErrors } from "./windows-native-errno.ts";

const workerPath = fileURLToPath(
  new URL("./windows-native-io-worker.ts", import.meta.url),
);

export class WindowsNativeIoCapabilityError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Windows native I/O unavailable: ${reason}`, options);
    this.name = "WindowsNativeIoCapabilityError";
  }
}

interface NativeFailure {
  code: number;
  text: string;
}
interface NativeResult {
  open: NativeFailure;
  io: NativeFailure;
  close: NativeFailure;
  data: Buffer;
}

interface NativeIoHooks {
  timeoutMs?: number;
  onSpawn?: (pid: number) => void;
  onTestDescendant?: (pid: number) => void;
  testFault?: {
    writeLimit?: number;
    read?: number;
    write?: number;
    close?: number;
    zeroWrite?: boolean;
    transportAfterOpen?: boolean;
    preAckChild?: boolean;
    console?: boolean;
  };
}

function failure(
  op: string,
  path: string,
  item: NativeFailure,
): FilesystemError {
  const code =
    item.code === 0xfffffffe || item.code === 0x2000002a
      ? "EISDIR"
      : item.code === 2 || item.code === 3
        ? "ENOENT"
        : item.code === 5
          ? "EACCES"
          : item.code === 32 || item.code === 231
            ? "EBUSY"
            : undefined;
  const cause = Object.assign(new Error(item.text), {
    nativeCode: item.code === 0xfffffffe ? 1 : item.code,
    code,
  });
  return new FilesystemError(
    op,
    path,
    code === "ENOENT"
      ? "not-exist"
      : code === "EACCES"
        ? "permission"
        : "other",
    item.text,
    { cause },
  );
}

function formatKoffiIoError(
  code: number,
  native: WindowsKoffiBindings,
): NativeFailure {
  if (code === 0) return { code: 0, text: "" };
  if (code === 0xfffffffd)
    return { code, text: "console handles are not supported" };
  if (code === 0xffffffff) return { code, text: "unexpected EOF" };
  if (code === 0xfffffffe) return { code, text: native.formatMessage(1) };
  if (
    code >= 0x20000000 &&
    code - 0x20000000 < windowsApplicationErrors.length
  ) {
    return { code, text: windowsApplicationErrors[code - 0x20000000]! };
  }
  return { code, text: native.formatMessage(code) };
}

async function operation(
  path: string,
  payload: Uint8Array | undefined,
  hooks: NativeIoHooks = {},
): Promise<NativeResult> {
  const root = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!root || !win32.isAbsolute(root))
    throw new WindowsNativeIoCapabilityError("absolute SystemRoot is required");
  const units = windowsPathUnits(path);
  if (units.length > 1048576 || (payload?.byteLength ?? 0) > 0x7fffffff)
    throw new WindowsNativeIoCapabilityError("request exceeds protocol limit");
  const faults = hooks.testFault ?? {};
  for (const n of [
    faults.writeLimit ?? 0,
    faults.read ?? 0,
    faults.write ?? 0,
    faults.close ?? 0,
  ])
    if (!Number.isInteger(n) || n < 0 || n > 0xffffffff)
      throw new WindowsNativeIoCapabilityError("invalid test fault");
  if (
    process.platform === "win32" &&
    hooks.testFault === undefined &&
    hooks.onSpawn === undefined &&
    hooks.onTestDescendant === undefined &&
    hooks.timeoutMs === undefined
  ) {
    let native: WindowsKoffiBindings | undefined;
    try {
      native = loadWindowsKoffi(root);
    } catch {
      native = undefined;
    }
    const fast = native?.providerIo(path, payload, 16777216) ?? null;
    if (fast !== null) {
      return {
        open: formatKoffiIoError(fast.openCode, native!),
        io: formatKoffiIoError(fast.ioCode, native!),
        close: formatKoffiIoError(fast.closeCode, native!),
        data: fast.data,
      };
    }
  }
  const header = Buffer.alloc(37 + units.length * 2);
  header[0] = payload === undefined ? 0 : 1;
  header.writeInt32LE(units.length, 1);
  units.forEach((unit, index) => header.writeUInt16LE(unit, 5 + index * 2));
  header.writeInt32LE(encodeByteString(path).length, 5 + units.length * 2);
  header[9 + units.length * 2] = /^(?:[a-zA-Z]:[\\/]|[\\/]{2})/.test(path)
    ? 1
    : 0;
  header.writeBigInt64LE(
    BigInt(payload?.byteLength ?? 0),
    10 + units.length * 2,
  );
  const offset = 18 + units.length * 2;
  header.writeUInt32LE(faults.writeLimit ?? 0, offset);
  header.writeUInt32LE(faults.read ?? 0, offset + 4);
  header.writeUInt32LE(faults.write ?? 0, offset + 8);
  header.writeUInt32LE(faults.close ?? 0, offset + 12);
  header[offset + 16] = faults.zeroWrite ? 1 : 0;
  header[offset + 17] = faults.transportAfterOpen ? 1 : 0;
  header[offset + 18] = faults.console ? 1 : 0;
  const env: NodeJS.ProcessEnv = {
    SystemRoot: root,
    WINDIR: root,
    PATH: win32.join(root, "System32"),
  };
  if (process.env.TEMP) env.TEMP = process.env.TEMP;
  if (process.env.TMP) env.TMP = process.env.TMP;
  if (faults.preAckChild) env.AGENTICS_IO_TEST_PRE_ACK_CHILD = "1";
  let child;
  try {
    child = spawn(process.execPath, [workerPath], {
      env,
      stdio: "pipe",
      windowsHide: true,
    });
  } catch (cause) {
    throw new WindowsNativeIoCapabilityError("cannot start helper", { cause });
  }
  const chunks: Buffer[] = [];
  let total = 0;
  let started = false;
  let bad: Error | undefined;
  const exit = new Promise<void>((resolve) => {
    child.once("error", (cause) => {
      bad = new WindowsNativeIoCapabilityError("cannot start helper", {
        cause,
      });
      resolve();
    });
    child.once("close", (code) => {
      if (code !== 0 && !bad)
        bad = new WindowsNativeIoCapabilityError("helper failed or timed out");
      resolve();
    });
  });
  if (hooks.onTestDescendant) {
    let diagnostic = "";
    child.stderr.on("data", (chunk: Buffer) => {
      diagnostic += chunk.toString("utf8");
      if (diagnostic.length > 4096) diagnostic = diagnostic.slice(-4096);
      const match = diagnostic.match(
        /(?:^|\r?\n)AGENTICS_TEST_PID=(\d+)(?:\r?\n|$)/,
      );
      if (match) {
        hooks.onTestDescendant?.(Number(match[1]));
        diagnostic = "";
      }
    });
  } else child.stderr.resume();
  child.stdin.on("error", (cause) => {
    if (!bad)
      bad = new WindowsNativeIoCapabilityError("request transport failed", {
        cause,
      });
  });
  child.stdout.on("data", (chunk: Buffer) => {
    if (!started) {
      started = true;
      if (chunk[0] !== 0x7a) {
        bad = new WindowsNativeIoCapabilityError(
          "invalid startup acknowledgment",
        );
        child.kill();
        return;
      }
      chunk = chunk.subarray(1);
    }
    total += chunk.length;
    if (total > 16777217 + 16384) {
      bad = new WindowsNativeIoCapabilityError(
        "response exceeds protocol limit",
      );
      child.kill();
      return;
    }
    chunks.push(chunk);
  });
  const timer = setTimeout(() => {
    bad = new WindowsNativeIoCapabilityError("helper timed out");
    child.kill();
  }, hooks.timeoutMs ?? 30000);
  timer.unref();
  try {
    if (child.pid !== undefined) hooks.onSpawn?.(child.pid);
    await Promise.race([once(child.stdout, "data"), exit]);
    if (!started || bad) {
      await exit;
      throw (
        bad ??
        new WindowsNativeIoCapabilityError("startup acknowledgment missing")
      );
    }
    if (!child.stdin.write(header))
      await Promise.race([once(child.stdin, "drain"), exit]);
    if (payload && !child.stdin.write(payload))
      await Promise.race([once(child.stdin, "drain"), exit]);
    child.stdin.end();
    await exit;
    if (bad) throw bad;
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await exit;
    }
  }
  const b = Buffer.concat(chunks);
  let pos = 0;
  const readInt = () => {
    if (pos + 4 > b.length)
      throw new WindowsNativeIoCapabilityError("truncated response");
    const n = b.readUInt32LE(pos);
    pos += 4;
    return n;
  };
  const field = (): NativeFailure => {
    const code = readInt();
    const n = readInt();
    if (n > 4096 || pos + n > b.length)
      throw new WindowsNativeIoCapabilityError("invalid response");
    const text = b.toString("utf8", pos, pos + n);
    pos += n;
    if ((code === 0) !== (text === ""))
      throw new WindowsNativeIoCapabilityError("invalid error response");
    return { code, text };
  };
  const open = field(),
    io = field(),
    close = field(),
    size = readInt();
  if (
    size > 16777217 ||
    pos + size !== b.length ||
    (payload !== undefined && size !== 0)
  )
    throw new WindowsNativeIoCapabilityError("invalid response size");
  return { open, io, close, data: b.subarray(pos) };
}

/** Enforce the read bound and close the native handle. */
export async function windowsReadBounded(
  path: string,
  maxBytes: number,
  hooks?: NativeIoHooks,
): Promise<Buffer> {
  if (maxBytes !== 16777216)
    throw new WindowsNativeIoCapabilityError("unsupported read bound");
  if (path === "") {
    const cause = failure("open", path, {
      code: 2,
      text: "The system cannot find the file specified.",
    });
    throw new Error(`open ${path}: ${cause.message}`, { cause });
  }
  const result = await operation(path, undefined, hooks);
  if (result.open.code === 0xfffffffd)
    throw new WindowsNativeIoCapabilityError(
      "console handles are not supported",
    );
  if (result.open.code) {
    const cause = failure("open", path, result.open);
    throw new Error(`open ${path}: ${cause.message}`, { cause });
  }
  let error: Error | undefined;
  if (result.io.code) {
    const cause = failure("read", path, result.io);
    error = new Error(`read ${path}: ${cause.message}`, { cause });
  } else if (result.data.length > maxBytes)
    error = new Error(`read ${path}: input exceeds ${maxBytes}-byte limit`);
  if (result.close.code) {
    const cause = failure("close", path, result.close);
    const close = new Error(`close ${path}: ${cause.message}`, { cause });
    error = error
      ? new AggregateError([error, close], `${error.message}\n${close.message}`)
      : close;
  }
  if (error) throw error;
  return result.data;
}

/** Write once and give write failures precedence over close failures. */
export async function windowsWriteFile(
  path: string,
  data: Uint8Array,
  hooks?: NativeIoHooks,
): Promise<void> {
  if (path === "")
    throw failure("open", path, {
      code: 2,
      text: "The system cannot find the file specified.",
    });
  const result = await operation(path, data, hooks);
  if (result.open.code === 0xfffffffd)
    throw new WindowsNativeIoCapabilityError(
      "console handles are not supported",
    );
  if (result.open.code) throw failure("open", path, result.open);
  if (result.io.code) throw failure("write", path, result.io);
  if (result.close.code) throw failure("close", path, result.close);
}
