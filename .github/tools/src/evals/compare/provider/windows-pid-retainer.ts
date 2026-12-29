/**
 * Per-service Windows PID handle retainer for `shimServices`.
 *
 * On Windows, exiting a short-lived shim process releases its PID immediately
 * unless an open handle remains, allowing the OS to recycle the same PID for a
 * later shim invocation within the same scenario service. This retainer hosts a
 * per-service local named pipe via `node:net`. Each participating shim opens a
 * one-off named pipe under this service's private prefix, sends the service
 * secret token, lane, and rendezvous pipe name, and waits for `"ok\n"`. The
 * owner opens that local-only rendezvous pipe with a minimal non-inheritable
 * metadata handle (`FILE_READ_ATTRIBUTES` + `SECURITY_ANONYMOUS`), resolves the
 * OS-verified peer PID via `GetNamedPipeServerProcessId`, and retains a
 * non-inheritable query/sync handle via `loadWindowsNative().openMember()`
 * until `close()`.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import net from "node:net";
import { win32 } from "node:path";
import { pinnedKoffiVersion } from "../../platform/koffi-pin.ts";
import { windowsSystemDirectory } from "../../platform/windows-system-directory.ts";
import {
  loadWindowsNative,
  type WindowsNative,
} from "../../process/windows-native.ts";
import type { ShimLane } from "../shims/install.ts";
import { formatPidRegistrationToken } from "../shims/windows-pid-registration.ts";

const require = createRequire(import.meta.url);

const INVALID_HANDLE = 0xffffffffffffffffn;
const FILE_READ_ATTRIBUTES = 0x00000080;
const OPEN_EXISTING = 3;
// Prevent the rendezvous pipe server from impersonating the owning service.
const SECURITY_SQOS_PRESENT = 0x00100000;
const POINTER_BYTES = 8;

const MAX_FRAME_BYTES = 256;
const MAX_CONCURRENT_SOCKETS = 128;
const DEFAULT_MAX_HANDLES = 4096;
const DEFAULT_IO_TIMEOUT_MS = 1_000;

type NativeCall = (...args: unknown[]) => number | bigint;

interface PipePeerOps {
  createFileW: NativeCall;
  getNamedPipeServerProcessId: NativeCall;
  closeHandle: NativeCall;
}

let cachedPipePeerOps: PipePeerOps | undefined;

function loadPipePeerOps(): PipePeerOps {
  if (cachedPipePeerOps) return cachedPipePeerOps;
  if (
    process.platform !== "win32" ||
    (process.arch !== "x64" && process.arch !== "arm64")
  )
    throw new Error("Windows PID retainer requires Windows x64 or arm64");
  const koffi: typeof import("koffi") = require("koffi");
  if (
    koffi.version !== pinnedKoffiVersion() ||
    koffi.sizeof("uintptr_t") !== POINTER_BYTES
  )
    throw new Error("Windows PID retainer requires pinned 64-bit koffi");
  const kernel32 = koffi.load(
    win32.join(windowsSystemDirectory(), "kernel32.dll"),
  );
  const bind = (name: string, result: string, ...params: string[]) =>
    kernel32.func(name, result, params) as NativeCall;
  cachedPipePeerOps = {
    createFileW: bind(
      "CreateFileW",
      "uintptr_t",
      "str16",
      "uint32_t",
      "uint32_t",
      "void *",
      "uint32_t",
      "uint32_t",
      "uintptr_t",
    ),
    getNamedPipeServerProcessId: bind(
      "GetNamedPipeServerProcessId",
      "int32_t",
      "uintptr_t",
      "void *",
    ),
    closeHandle: bind("CloseHandle", "int32_t", "uintptr_t"),
  };
  return cachedPipePeerOps;
}

/**
 * Opens a local named pipe with minimal non-inheritable metadata-only access
 * and returns the OS-verified PID of the process hosting that pipe server.
 */
function resolvePipeServerPid(pipePath: string): number | undefined {
  const ops = loadPipePeerOps();
  const handle = BigInt(
    ops.createFileW(
      pipePath,
      FILE_READ_ATTRIBUTES,
      0,
      null,
      OPEN_EXISTING,
      SECURITY_SQOS_PRESENT,
      0,
    ),
  );
  if (handle === 0n || handle === INVALID_HANDLE) return undefined;
  try {
    const pidBuf = Buffer.alloc(4);
    if (Number(ops.getNamedPipeServerProcessId(handle, pidBuf)) === 0)
      return undefined;
    return pidBuf.readUInt32LE(0);
  } finally {
    ops.closeHandle(handle);
  }
}

/** Minimal subset of Windows native handle operations used by the PID retainer. */
export type PidRetainerNativeOps = Pick<
  WindowsNative,
  "openMember" | "waitZero" | "isInheritable" | "close"
>;

/** Configuration and optional test seams for `createWindowsPidRetainer`. */
export interface WindowsPidRetainerOptions {
  /** Provider lanes installed in this service and permitted to register. */
  readonly lanes: readonly ShimLane[];
  /** Maximum distinct process handles retained for one service (default 4096). */
  readonly maxHandles?: number;
  /** Per-connection socket idle timeout in milliseconds (default 1000). */
  readonly ioTimeoutMs?: number;
  /** Optional native handle operation seam for isolated unit tests. */
  readonly native?: PidRetainerNativeOps;
  /** Optional rendezvous pipe peer-PID resolver seam for isolated unit tests. */
  readonly resolvePeerPid?: (pipePath: string) => number | undefined;
}

/** Active per-service Windows PID handle retainer returned by `createWindowsPidRetainer`. */
export interface WindowsPidRetainer {
  /** Local Windows named pipe path hosting this service's registration listener. */
  readonly pipePath: string;
  /** Per-service 192-bit hex secret required on every registration frame. */
  readonly token: string;
  /** Encoded `AGENTICS_EVAL_SHIM_PID_TOKEN` value for this service's shims. */
  readonly envValue: string;
  /** Current number of retained non-inheritable process handles. */
  retainedCount(): number;
  /**
   * Idempotently stops the listener, destroys active sockets, and attempts to
   * close every retained handle. Throws if any close fails after all closes
   * have been attempted.
   */
  close(): void;
}

function parseRegistrationFrame(
  line: string,
  expectedToken: Buffer,
  allowedLanes: ReadonlySet<string>,
  rendezvousPattern: RegExp,
): string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (
    keys.length !== 3 ||
    !Object.hasOwn(record, "token") ||
    !Object.hasOwn(record, "rendezvous") ||
    !Object.hasOwn(record, "lane")
  )
    return undefined;
  if (
    typeof record.token !== "string" ||
    typeof record.rendezvous !== "string" ||
    typeof record.lane !== "string"
  )
    return undefined;
  const supplied = Buffer.from(record.token, "utf8");
  if (
    supplied.length !== expectedToken.length ||
    !timingSafeEqual(supplied, expectedToken)
  )
    return undefined;
  if (!allowedLanes.has(record.lane)) return undefined;
  if (!rendezvousPattern.test(record.rendezvous)) return undefined;
  return record.rendezvous;
}

/**
 * Starts a bounded Windows named-pipe PID retainer for one `shimServices`
 * lifecycle. All handles created are non-inheritable and closed on `close()`.
 */
export async function createWindowsPidRetainer(
  options: WindowsPidRetainerOptions,
): Promise<WindowsPidRetainer> {
  if (
    process.platform !== "win32" ||
    (process.arch !== "x64" && process.arch !== "arm64")
  )
    throw new Error("Windows PID retainer requires Windows x64 or arm64");
  const native = options.native ?? loadWindowsNative();
  const resolvePeer = options.resolvePeerPid ?? resolvePipeServerPid;
  const allowedLanes = new Set<string>(options.lanes);
  const maxHandles = options.maxHandles ?? DEFAULT_MAX_HANDLES;
  const ioTimeoutMs = options.ioTimeoutMs ?? DEFAULT_IO_TIMEOUT_MS;

  if (
    !Number.isSafeInteger(maxHandles) ||
    maxHandles < 1 ||
    !Number.isFinite(ioTimeoutMs) ||
    ioTimeoutMs <= 0
  )
    throw new RangeError("invalid Windows PID retainer bounds");

  const serviceId = randomBytes(16).toString("hex");
  const pipePath = `\\\\.\\pipe\\agentics-eval-shim-${serviceId}`;
  const rendezvousPattern = new RegExp(
    `^\\\\\\\\\\.\\\\pipe\\\\agentics-eval-shim-${serviceId}-[0-9a-f]{32}$`,
  );
  const token = randomBytes(24).toString("hex");
  const expectedToken = Buffer.from(token, "utf8");
  const envValue = formatPidRegistrationToken(pipePath, token);

  const retained = new Map<number, bigint>();
  const sockets = new Set<net.Socket>();
  let closed = false;

  const tryRetain = (line: string): boolean => {
    if (closed) return false;
    const rendezvous = parseRegistrationFrame(
      line,
      expectedToken,
      allowedLanes,
      rendezvousPattern,
    );
    if (rendezvous === undefined) return false;
    if (retained.size >= maxHandles) return false;
    let peerPid: number | undefined;
    try {
      peerPid = resolvePeer(rendezvous);
    } catch {
      return false;
    }
    if (
      peerPid === undefined ||
      !Number.isSafeInteger(peerPid) ||
      peerPid <= 0 ||
      peerPid > 0xffffffff ||
      peerPid === process.pid ||
      retained.has(peerPid)
    )
      return false;
    let handle: bigint;
    try {
      handle = native.openMember(BigInt(peerPid));
    } catch {
      return false;
    }
    let keep = false;
    try {
      keep = !native.isInheritable(handle) && !native.waitZero(handle);
    } catch {
      keep = false;
    }
    if (!keep) {
      try {
        native.close(handle);
      } catch {
        // Best-effort single close on a rejected handle; never double-close.
      }
      return false;
    }
    retained.set(peerPid, handle);
    return true;
  };

  const server = net.createServer((socket) => {
    if (closed || sockets.size >= MAX_CONCURRENT_SOCKETS) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    let handled = false;
    let received = Buffer.alloc(0);
    const cleanup = () => {
      sockets.delete(socket);
    };
    socket.once("close", cleanup);
    socket.on("error", () => {});
    socket.setTimeout(ioTimeoutMs, () => {
      socket.destroy();
    });
    const respond = (ok: boolean) => {
      if (handled) return;
      handled = true;
      socket.end(ok ? "ok\n" : "err\n");
    };
    socket.on("data", (chunk: Buffer) => {
      if (handled) return;
      received = Buffer.concat([received, chunk]);
      if (received.length > MAX_FRAME_BYTES) {
        respond(false);
        return;
      }
      const nl = received.indexOf(0x0a);
      if (nl < 0) return;
      if (nl !== received.length - 1) {
        respond(false);
        return;
      }
      respond(tryRetain(received.subarray(0, nl).toString("utf8")));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(pipePath, () => {
      server.off("error", reject);
      server.on("error", () => {});
      server.unref();
      resolve();
    });
  });

  return {
    pipePath,
    token,
    envValue,
    retainedCount: () => retained.size,
    close() {
      if (closed) return;
      closed = true;
      const errors: unknown[] = [];
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      try {
        server.close();
      } catch (cause) {
        errors.push(cause);
      }
      const handles = [...retained.values()];
      retained.clear();
      for (const handle of handles) {
        try {
          native.close(handle);
        } catch (cause) {
          errors.push(cause);
        }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1)
        throw new AggregateError(errors, "Windows PID retainer cleanup failed");
    },
  };
}
