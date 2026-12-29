import { randomBytes } from "node:crypto";
import net from "node:net";
import { performance } from "node:perf_hooks";

/**
 * Private opt-in environment variable carrying the per-service Windows named
 * pipe path and secret token. Consumed and stripped by `shim.ts` before any
 * record serialization or responder handoff.
 */
export const WINDOWS_PID_REGISTRATION_ENV = "AGENTICS_EVAL_SHIM_PID_TOKEN";

const PIPE_PATTERN = /^\\\\\.\\pipe\\agentics-eval-shim-[0-9a-f]{32}$/;
const TOKEN_PATTERN = /^[0-9a-f]{48}$/;
const MAX_REPLY_BYTES = 64;
const DEFAULT_TIMEOUT_MS = 5_000;

interface ParsedPidRegistration {
  readonly pipePath: string;
  readonly token: string;
}

/**
 * Formats a validated per-service Windows named pipe path and secret token into
 * the private `AGENTICS_EVAL_SHIM_PID_TOKEN` value.
 */
export function formatPidRegistrationToken(
  pipePath: string,
  token: string,
): string {
  if (!PIPE_PATTERN.test(pipePath) || !TOKEN_PATTERN.test(token))
    throw new Error("invalid Windows PID registration token components");
  return `${pipePath}|${token}`;
}

function parsePidRegistrationToken(
  raw: string,
): ParsedPidRegistration | undefined {
  const parts = raw.split("|");
  if (parts.length !== 2) return undefined;
  const [pipePath, token] = parts as [string, string];
  if (!PIPE_PATTERN.test(pipePath) || !TOKEN_PATTERN.test(token))
    return undefined;
  return { pipePath, token };
}

/**
 * Reads and removes every matching `AGENTICS_EVAL_SHIM_PID_TOKEN` entry from
 * `env` (case-insensitively on Windows) so private service parameters never
 * reach raw shim records, canonical outputs, responders, or child processes.
 */
export function consumePidRegistrationEnv(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  let found: string | undefined;
  const target = WINDOWS_PID_REGISTRATION_ENV.toUpperCase();
  for (const key of Object.keys(env)) {
    const matches =
      process.platform === "win32"
        ? key.toUpperCase() === target
        : key === WINDOWS_PID_REGISTRATION_ENV;
    if (!matches) continue;
    if (found === undefined && env[key] !== undefined) found = env[key];
    delete env[key];
  }
  return found;
}

/** Options controlling a single Windows shim PID registration handshake. */
export interface RegisterWindowsShimPidOptions {
  /** Overall registration timeout in milliseconds (default 5000). */
  readonly timeoutMs?: number;
  /** Test-only override for the rendezvous pipe path sent to the service. */
  readonly rendezvousOverride?: string;
}

function listenRendezvous(
  pipePath: string,
  remainingMs: number,
): Promise<{
  server: net.Server;
  sockets: Set<net.Socket>;
}> {
  return new Promise((resolve, reject) => {
    const sockets = new Set<net.Socket>();
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      socket.on("error", () => {});
    });
    let settled = false;
    const timer = setTimeout(
      () => {
        if (settled) return;
        settled = true;
        for (const socket of sockets) socket.destroy();
        server.close();
        reject(new Error("Windows PID rendezvous listen timed out"));
      },
      Math.max(1, Math.ceil(remainingMs)),
    );
    server.once("error", (cause) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const socket of sockets) socket.destroy();
      server.close();
      reject(cause);
    });
    server.listen(pipePath, () => {
      if (settled) {
        for (const socket of sockets) socket.destroy();
        server.close();
        return;
      }
      settled = true;
      clearTimeout(timer);
      server.unref();
      resolve({ server, sockets });
    });
  });
}

function requestRetention(
  pipePath: string,
  frame: string,
  remainingMs: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(pipePath);
    let settled = false;
    let reply = "";
    const fail = (cause: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(cause);
    };
    const succeed = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve();
    };
    const timer = setTimeout(
      () => fail(new Error("Windows PID registration timed out")),
      Math.max(1, Math.ceil(remainingMs)),
    );
    socket.once("connect", () => {
      socket.write(frame);
    });
    socket.on("data", (chunk: Buffer) => {
      reply += chunk.toString("utf8");
      if (Buffer.byteLength(reply, "utf8") > MAX_REPLY_BYTES) {
        fail(new Error("Windows PID registration reply exceeded limit"));
        return;
      }
      const newline = reply.indexOf("\n");
      if (newline >= 0) {
        if (reply.slice(0, newline) === "ok" && newline === reply.length - 1)
          succeed();
        else fail(new Error("Windows PID registration rejected"));
      }
    });
    socket.once("end", () => {
      fail(new Error("Windows PID registration closed without ack"));
    });
    socket.once("error", (cause) => {
      fail(new Error("Windows PID registration transport failed", { cause }));
    });
  });
}

/**
 * Registers this live Windows shim process with its owning `shimServices`
 * retainer via a one-off local named-pipe reverse rendezvous so the owner
 * resolves this process's OS-verified PID via `GetNamedPipeServerProcessId`
 * and acknowledges handle retention before any shim record is written.
 */
export async function registerWindowsShimPid(
  rawToken: string,
  lane: string,
  options: RegisterWindowsShimPidOptions = {},
): Promise<void> {
  const parsed = parsePidRegistrationToken(rawToken);
  if (!parsed) throw new Error("malformed Windows PID registration token");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new Error("invalid Windows PID registration timeout");
  const deadline = performance.now() + timeoutMs;
  const rendezvous =
    options.rendezvousOverride ??
    `${parsed.pipePath}-${randomBytes(16).toString("hex")}`;
  let listener: { server: net.Server; sockets: Set<net.Socket> } | undefined;
  try {
    if (options.rendezvousOverride === undefined) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw new Error("Windows PID registration timed out");
      listener = await listenRendezvous(rendezvous, remaining);
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error("Windows PID registration timed out");
    const frame =
      JSON.stringify({ token: parsed.token, rendezvous, lane }) + "\n";
    await requestRetention(parsed.pipePath, frame, remaining);
  } finally {
    if (listener) {
      for (const socket of listener.sockets) socket.destroy();
      listener.sockets.clear();
      await new Promise<void>((resolve) => {
        listener!.server.close(() => resolve());
      });
    }
  }
}
