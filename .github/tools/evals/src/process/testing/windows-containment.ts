import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { performance } from "node:perf_hooks";
import { deflateRawSync } from "node:zlib";
import { types } from "node:util";
import { escapeWindowsArg } from "../resolve.ts";
import {
  ContainmentFrameError,
  ContainmentFrames,
} from "./windows-containment-framing.ts";
import {
  parseContainmentJson,
  serializeOwnJson,
  validateInboundFrame,
} from "./windows-containment-json.ts";

export interface WindowsContainmentSpec {
  command: string;
  args: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string>>;
  timeoutMs: number;
  observationTimeoutMs?: number;
}
export interface WindowsContainmentMember {
  readonly pid: number;
  readonly creationTime: string;
  readonly role?: string;
}
export interface WindowsContainmentControl {
  send(payload: string): Promise<void>;
  nextFrame(): Promise<unknown>;
  snapshot(): Promise<readonly WindowsContainmentMember[]>;
  waitForIngress(afterSequence: number): Promise<WindowsContainmentIngress>;
  outboundAttempts(): number;
  outboundBarrier(): Promise<Readonly<{ attempts: number; pending: 0 }>>;
  waitForOutboundBarrier(): Promise<void>;
  holdNextUserWrite(): Readonly<{ entered: Promise<void>; release(): void }>;
}
/** Passive test-only evidence that a complete worker frame was processed. */
export type WindowsContainmentIngress = Readonly<{
  sequence: number;
  status: "accepted" | "rejected";
  code?: string;
}>;
export interface WindowsContainmentResult {
  readonly observation?: unknown;
  readonly survivors?: readonly WindowsContainmentMember[];
  readonly observationError?: {
    readonly code: string;
    readonly message: string;
  };
  readonly checkpointError?: {
    readonly code: string;
    readonly message: string;
  };
  readonly startupError?: { readonly code: string; readonly message: string };
  readonly snapshotError?: { readonly code: string; readonly message: string };
  readonly cleanup: {
    readonly confirmedEmpty: boolean;
    readonly errors: readonly string[];
  };
}
type Fault =
  | "exited-member"
  | "pre-assignment"
  | "pre-registration"
  | "post-ready-eof"
  | "cleanup-unconfirmed";
type Waiter = { resolve(value: unknown): void; reject(error: Error): void };
const error = (code: string) =>
  Object.assign(new Error(`Windows containment: ${code}`), { code });
const safeCodes = new Set([
  "INVALID_UTF8",
  "INVALID_JSON",
  "FRAME_TOO_LARGE",
  "TRUNCATED_FRAME",
  "CHANNEL_CLOSED",
  "UNEXPECTED_ENVELOPE",
  "DEADLINE_EXCEEDED",
  "BROKEN_PIPE",
  "QUEUE_OVERFLOW",
  "CHECKPOINT_OVERFLOW",
  "CONCURRENT_WAIT",
  "CAPABILITY_UNAVAILABLE",
  "INVALID_SPEC",
  "STARTUP_FAILURE",
  "OBSERVATION_FAILED",
  "INJECTED_PRE_ASSIGNMENT",
  "INJECTED_PRE_REGISTRATION",
]);
const safe = (cause: unknown, fallback: string) => {
  const descriptor = types.isNativeError(cause)
    ? Object.getOwnPropertyDescriptor(cause, "code")
    : undefined;
  const candidate =
    descriptor && "value" in descriptor && typeof descriptor.value === "string"
      ? descriptor.value
      : fallback;
  const code = safeCodes.has(candidate) ? candidate : fallback;
  return Object.freeze({ code, message: `Windows containment: ${code}` });
};

const containmentSupervisorMain = String.raw`
 static string Str(Dictionary<string, object> map, string key) {
  object v;
  return map != null && map.TryGetValue(key, out v) && v != null
   ? Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture)
   : "";
 }
 static int Int(Dictionary<string, object> map, string key) {
  object v;
  return map != null && map.TryGetValue(key, out v) && v != null
   ? Convert.ToInt32(v, System.Globalization.CultureInfo.InvariantCulture)
   : 0;
 }
 public static int Main() {
  IntPtr bootstrap = CreateJobObjectW(IntPtr.Zero, null);
  if (bootstrap == IntPtr.Zero) return 1;
  int n = IntPtr.Size == 8 ? 144 : 112;
  IntPtr limits = Marshal.AllocHGlobal(n);
  try {
   for (int i = 0; i < n; i++) Marshal.WriteByte(limits, i, 0);
   Marshal.WriteInt32(limits, 16, 0x2000);
   if (!SetInformationJobObject(bootstrap, 9, limits, (uint)n)) return 1;
   if (!AssignProcessToJobObject(bootstrap, new IntPtr(-1))) return 1;
  } finally { Marshal.FreeHGlobal(limits); }

  Console.InputEncoding = new UTF8Encoding(false, true);
  var json = new System.Web.Script.Serialization.JavaScriptSerializer();
  json.MaxJsonLength = int.MaxValue;
  bool cleanupDone = false;
  try {
   string source = ReadLineBounded();
   if (source == null) throw new Exception("missing configuration");
   var configuration = json.DeserializeObject(source) as Dictionary<string, object>;
   if (configuration == null) throw new Exception("invalid configuration");
   string fault = Str(configuration, "fault");
   Start(
    Str(configuration, "command"),
    Str(configuration, "commandLine"),
    Str(configuration, "cwd"),
    Convert.FromBase64String(Str(configuration, "env")),
    fault == "pre-assignment"
   );
   Emit("{\"kind\":\"ready\",\"version\":1}");
   StartRelay();
   if (fault == "pre-registration")
    Emit("{\"kind\":\"data\",\"payload\":{\"op\":\"fault\",\"code\":\"INJECTED_PRE_REGISTRATION\"}}");
   while (true) {
    string line;
    try { line = ReadLineBounded(); } catch { break; }
    if (line == null) break;
    Dictionary<string, object> item;
    try { item = json.DeserializeObject(line) as Dictionary<string, object>; } catch { break; }
    if (item == null || Str(item, "kind") != "data") break;
    object rawPayload;
    var payload = item.TryGetValue("payload", out rawPayload) ? rawPayload as Dictionary<string, object> : null;
    if (payload == null) break;
    string op = Str(payload, "op");
    if (op == "write") {
     bool ok = Write(Convert.FromBase64String(Str(payload, "bytes")));
     Emit("{\"kind\":\"data\",\"payload\":{\"op\":\"write-result\",\"id\":" + Int(payload, "id").ToString(System.Globalization.CultureInfo.InvariantCulture) + ",\"ok\":" + (ok ? "true" : "false") + "}}");
    } else if (op == "snapshot") {
     try {
      string members = Snapshot(fault == "exited-member");
      Emit("{\"kind\":\"data\",\"payload\":{\"op\":\"snapshot-result\",\"id\":" + Int(payload, "id").ToString(System.Globalization.CultureInfo.InvariantCulture) + ",\"members\":" + members + "}}");
     } catch {
      Emit("{\"kind\":\"data\",\"payload\":{\"op\":\"snapshot-result\",\"id\":" + Int(payload, "id").ToString(System.Globalization.CultureInfo.InvariantCulture) + ",\"error\":true}}");
     }
    } else if (op == "stop") {
     bool empty = Stop(Int(payload, "waitMs"));
     cleanupDone = true;
     Emit("{\"kind\":\"data\",\"payload\":{\"op\":\"cleanup\",\"empty\":" + (empty ? "true" : "false") + "}}");
     return 0;
    } else {
     break;
    }
   }
  } catch (Exception ex) {
   string label = ex.Message != null && ex.Message.Contains("INJECTED_PRE_ASSIGNMENT")
    ? "INJECTED_PRE_ASSIGNMENT"
    : "STARTUP_FAILURE";
   Emit("{\"kind\":\"startup-error\",\"code\":\"" + label + "\"}");
   bool empty = Stop(5000);
   cleanupDone = true;
   Emit("{\"kind\":\"data\",\"payload\":{\"op\":\"cleanup\",\"empty\":" + (empty ? "true" : "false") + "}}");
  } finally {
   if (!cleanupDone) { try { Stop(0); } catch {} }
  }
  return 0;
 }
`;

const compiledSupervisors = new Map<string, string | null>();

function resolveContainmentSupervisor(
  source: Buffer,
  helperEnv: Record<string, string>,
  remainingBudgetMs: () => number,
): string | null {
  if (process.platform !== "win32") return null;
  const systemRoot = helperEnv.SystemRoot ?? helperEnv.WINDIR;
  if (!systemRoot) return null;
  const cacheDir = tmpdir();
  const key = `${systemRoot.toLowerCase()}\0${cacheDir.toLowerCase()}`;
  const cached = compiledSupervisors.get(key);
  if (cached !== undefined) {
    if (cached === null || existsSync(cached)) return cached;
    compiledSupervisors.delete(key);
  }
  let executable: string | null = null;
  let cacheable = true;
  try {
    const framework = ["Framework64", "Framework"]
      .map((kind) =>
        win32.join(systemRoot, "Microsoft.NET", kind, "v4.0.30319"),
      )
      .find((folder) => existsSync(win32.join(folder, "csc.exe")));
    if (framework) {
      const script = source.toString("utf8");
      const types = script.match(
        /Add-Type -TypeDefinition @'\r?\n([\s\S]*?)\r?\n'@/,
      )?.[1];
      const closing = types?.lastIndexOf("}");
      if (types && closing !== undefined && closing > 0) {
        const csharp =
          types.slice(0, closing) + "\n" + containmentSupervisorMain + "\n}\n";
        const hash = createHash("sha256")
          .update(framework.toLowerCase())
          .update("\0")
          .update(csharp)
          .digest("hex")
          .slice(0, 24);
        const target = join(
          cacheDir,
          `agentics-containment-supervisor-${hash}.exe`,
        );
        if (existsSync(target)) {
          executable = target;
        } else {
          const compileBudget = Math.min(
            15_000,
            Math.floor(remainingBudgetMs()),
          );
          if (compileBudget < 2000) {
            cacheable = false;
          } else {
            const scratch = mkdtempSync(
              join(cacheDir, "agentics-containment-build-"),
            );
            try {
              const sourceFile = join(scratch, "supervisor.cs");
              const built = join(scratch, "supervisor.exe");
              writeFileSync(sourceFile, csharp, "utf8");
              const compiled = spawnSync(
                win32.join(framework, "csc.exe"),
                [
                  "/nologo",
                  "/target:exe",
                  "/platform:anycpu",
                  "/codepage:65001",
                  "/out:" + built,
                  "/reference:" +
                    win32.join(framework, "System.Web.Extensions.dll"),
                  sourceFile,
                ],
                {
                  encoding: "utf8",
                  shell: false,
                  windowsHide: true,
                  timeout: compileBudget,
                  env: helperEnv,
                },
              );
              if (
                compiled.error &&
                "code" in compiled.error &&
                compiled.error.code === "ETIMEDOUT"
              ) {
                cacheable = false;
              } else if (
                compiled.status === 0 &&
                !compiled.error &&
                existsSync(built)
              ) {
                const pending = `${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
                try {
                  writeFileSync(pending, readFileSync(built), {
                    flag: "wx",
                    mode: 0o600,
                  });
                  renameSync(pending, target);
                } catch {
                  try {
                    rmSync(pending, { force: true });
                  } catch {
                    /* Best-effort cleanup of temp cache artifact. */
                  }
                }
                if (existsSync(target)) executable = target;
              }
            } finally {
              try {
                rmSync(scratch, { recursive: true, force: true });
              } catch {
                /* Best-effort cleanup of scratch build directory. */
              }
            }
          }
        }
      }
    }
  } catch {
    executable = null;
  }
  if (cacheable || executable !== null)
    compiledSupervisors.set(key, executable);
  return executable;
}

/** Run a fixture under an owned Windows Job and retain pre-cleanup observations. */
export async function withWindowsContainment(
  spec: WindowsContainmentSpec,
  observe: (control: WindowsContainmentControl) => string | Promise<string>,
  options?: { testFault: Fault },
): Promise<WindowsContainmentResult> {
  if (process.platform !== "win32")
    return Object.freeze({
      startupError: safe(undefined, "CAPABILITY_UNAVAILABLE"),
      cleanup: Object.freeze({
        confirmedEmpty: true,
        errors: Object.freeze([]),
      }),
    });
  const start = performance.now();
  const end = start + spec.timeoutMs;
  const observationEnd =
    spec.observationTimeoutMs === undefined
      ? undefined
      : start + spec.observationTimeoutMs;
  let cleaningUp = false;
  const remaining = () => Math.max(0, Math.floor(end - performance.now()));
  const checkObservation = () => {
    if (observationEnd !== undefined && performance.now() >= observationEnd)
      throw error("DEADLINE_EXCEEDED");
  };
  if (
    (options !== undefined &&
      (!options ||
        typeof options !== "object" ||
        Object.keys(options).length !== 1 ||
        ![
          "exited-member",
          "pre-assignment",
          "pre-registration",
          "post-ready-eof",
          "cleanup-unconfirmed",
        ].includes(options.testFault))) ||
    !Number.isFinite(spec.timeoutMs) ||
    spec.timeoutMs <= 0 ||
    (spec.observationTimeoutMs !== undefined &&
      (!Number.isFinite(spec.observationTimeoutMs) ||
        spec.observationTimeoutMs <= 0 ||
        spec.observationTimeoutMs >= spec.timeoutMs)) ||
    !spec.command ||
    [
      spec.command,
      spec.cwd,
      ...spec.args,
      ...Object.entries(spec.env).flat(),
    ].some((value) => value.includes("\0"))
  )
    return Object.freeze({
      startupError: safe(undefined, "INVALID_SPEC"),
      cleanup: Object.freeze({
        confirmedEmpty: true,
        errors: Object.freeze([]),
      }),
    });
  let source: Buffer;
  try {
    source = readFileSync(
      new URL("./windows-containment-native.ps1", import.meta.url),
    );
  } catch {
    return Object.freeze({
      startupError: safe(undefined, "CAPABILITY_UNAVAILABLE"),
      cleanup: Object.freeze({
        confirmedEmpty: true,
        errors: Object.freeze([]),
      }),
    });
  }
  const environment =
    Object.entries(spec.env)
      .sort(([a], [b]) =>
        a.toUpperCase() < b.toUpperCase()
          ? -1
          : a.toUpperCase() > b.toUpperCase()
            ? 1
            : 0,
      )
      .map(([key, value]) => `${key}=${value}`)
      .join("\0") + "\0\0";
  const commandLine = [spec.command, ...spec.args]
    .map(escapeWindowsArg)
    .join(" ");
  const config = serializeOwnJson({
    command: spec.command,
    commandLine,
    cwd: spec.cwd,
    env: Buffer.from(environment, "utf16le").toString("base64"),
    fault: options?.testFault ?? "",
  });
  if (Buffer.byteLength(config) > 65_536)
    return Object.freeze({
      startupError: safe(undefined, "INVALID_SPEC"),
      cleanup: Object.freeze({
        confirmedEmpty: true,
        errors: Object.freeze([]),
      }),
    });
  const helperEnv = Object.fromEntries(
    [
      "SystemRoot",
      "WINDIR",
      "PATH",
      "TEMP",
      "TMP",
      "PSModuleAnalysisCachePath",
    ].flatMap((key) =>
      process.env[key] === undefined ? [] : [[key, process.env[key]!]],
    ),
  );
  let supervisor: string | null;
  try {
    checkObservation();
    if (remaining() <= 0) throw error("DEADLINE_EXCEEDED");
    supervisor = resolveContainmentSupervisor(source, helperEnv, () =>
      Math.min(
        remaining(),
        observationEnd === undefined
          ? Infinity
          : Math.max(0, Math.floor(observationEnd - performance.now())),
      ),
    );
    checkObservation();
    if (remaining() <= 0) throw error("DEADLINE_EXCEEDED");
  } catch (cause) {
    return Object.freeze({
      startupError: safe(cause, "STARTUP_FAILURE"),
      cleanup: Object.freeze({
        confirmedEmpty: true,
        errors: Object.freeze([]),
      }),
    });
  }
  const child = supervisor
    ? spawn(supervisor, [], {
        env: helperEnv,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      })
    : spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-EncodedCommand",
          Buffer.from(
            `$b=[Convert]::FromBase64String('${deflateRawSync(source).toString("base64")}');$m=New-Object IO.MemoryStream(,$b);$d=New-Object IO.Compression.DeflateStream($m,[IO.Compression.CompressionMode]::Decompress);$r=New-Object IO.StreamReader($d,[Text.Encoding]::UTF8);& ([ScriptBlock]::Create($r.ReadToEnd()))`,
            "utf16le",
          ).toString("base64"),
        ],
        { env: helperEnv, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
      );
  child.stderr.resume();
  child.stdin.on("error", () => {});
  let helperClosed = false;
  const helperClosedPromise = new Promise<void>((resolve) =>
    child.once("close", () => {
      helperClosed = true;
      resolve();
    }),
  );
  const ingress: WindowsContainmentIngress[] = [];
  let ingressWaiter:
    | {
        cursor: number;
        resolve: (v: WindowsContainmentIngress) => void;
        reject: (e: Error) => void;
      }
    | undefined;
  let ingressFailure: Error | undefined;
  let checkpointFailure: Error | undefined;
  let checkpointUsed = false;
  let ingressDeadlineFailure: Error | undefined;
  const recordIngress = (event: {
    status: "accepted" | "rejected";
    code?: string;
  }) => {
    if (event.status === "rejected")
      ingressFailure ??= error(event.code ?? "INVALID_JSON");
    if (checkpointFailure) return;
    if (ingress.length === 32) {
      checkpointFailure = error("CHECKPOINT_OVERFLOW");
      ingressWaiter?.reject(ingressFailure ?? checkpointFailure);
      ingressWaiter = undefined;
      return;
    }
    const next = Object.freeze({
      sequence: ingress.length + 1,
      status: event.status,
      ...(event.code === undefined ? {} : { code: event.code }),
    });
    ingress.push(next);
    if (ingressWaiter && ingressWaiter.cursor < ingress.length) {
      ingressWaiter.resolve(ingress[ingressWaiter.cursor]!);
      ingressWaiter = undefined;
    }
  };
  const worker = new ContainmentFrames(
    validateInboundFrame,
    recordIngress,
    workerPayload,
  );
  worker.push(Buffer.from('{"kind":"ready","version":1}\n'));
  worker.take();
  let helperReady = false,
    startupFailure: Error | undefined,
    workerFailure: Error | undefined,
    workerEof = false,
    closed = false,
    nextPending: Waiter | undefined,
    readyWaiter: Waiter | undefined,
    cleanupWaiter: Waiter | undefined;
  let cleanupResult: boolean | undefined;
  let protocolFailure: Error | undefined;
  const latchProtocolFailure = (cause: Error): Error => {
    protocolFailure ??= cause;
    return protocolFailure;
  };
  let nextId = 0;
  const requests = new Map<number, Waiter>();
  let raw = Buffer.alloc(0);
  const rejectPending = (cause: Error) => {
    nextPending?.reject(cause);
    nextPending = undefined;
    for (const waiter of requests.values()) waiter.reject(cause);
    requests.clear();
    readyWaiter?.reject(cause);
    readyWaiter = undefined;
    ingressWaiter?.reject(cause);
    ingressWaiter = undefined;
  };
  function workerPayload(payload: unknown) {
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      const opKey = Object.keys(payload).find((key) => /^[oO][pP]$/.test(key));
      const op =
        opKey === undefined
          ? undefined
          : Object.getOwnPropertyDescriptor(payload, opKey)?.value;
      if (typeof op === "string" && /^(?:register|registered|ready)$/i.test(op))
        throw error("CAPABILITY_UNAVAILABLE");
    }
    return parseContainmentJson(serializeOwnJson(payload), false).value;
  }
  const wake = () => {
    if (!nextPending) return;
    try {
      const frame = worker.take();
      if (frame?.kind === "data") {
        const pending = nextPending;
        nextPending = undefined;
        try {
          pending.resolve(workerPayload(frame.payload));
        } catch (cause) {
          pending.reject(latchProtocolFailure(cause as Error));
        }
      } else if (workerFailure) {
        const pending = nextPending;
        nextPending = undefined;
        pending.reject(latchProtocolFailure(workerFailure));
      }
    } catch (cause) {
      const pending = nextPending;
      nextPending = undefined;
      pending?.reject(latchProtocolFailure(cause as Error));
    }
  };
  const dispatch = (value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw error("UNEXPECTED_ENVELOPE");
    const frame = value as {
      kind?: unknown;
      version?: unknown;
      code?: unknown;
      payload?: unknown;
    };
    const frameKind = Object.getOwnPropertyDescriptor(frame, "kind")?.value;
    const frameVersion = Object.getOwnPropertyDescriptor(
      frame,
      "version",
    )?.value;
    const frameCode = Object.getOwnPropertyDescriptor(frame, "code")?.value;
    const framePayload = Object.getOwnPropertyDescriptor(
      frame,
      "payload",
    )?.value;
    if (
      !helperReady &&
      frameKind === "startup-error" &&
      typeof frameCode === "string" &&
      Object.keys(frame).length === 2
    ) {
      startupFailure = error(frameCode);
      readyWaiter?.reject(startupFailure);
      readyWaiter = undefined;
      return;
    }
    if (
      !helperReady &&
      startupFailure &&
      frameKind === "data" &&
      Object.keys(frame).length === 2 &&
      framePayload &&
      typeof framePayload === "object" &&
      !Array.isArray(framePayload)
    ) {
      const item = framePayload as { op?: unknown; empty?: unknown };
      const op = Object.getOwnPropertyDescriptor(item, "op")?.value;
      const empty = Object.getOwnPropertyDescriptor(item, "empty")?.value;
      if (op !== "cleanup" || typeof empty !== "boolean")
        throw error("UNEXPECTED_ENVELOPE");
      cleanupResult = empty;
      cleanupWaiter?.resolve(empty);
      cleanupWaiter = undefined;
      return;
    }
    if (!helperReady) {
      if (
        frameKind !== "ready" ||
        frameVersion !== 1 ||
        Object.keys(frame).length !== 2
      )
        throw error("UNEXPECTED_ENVELOPE");
      helperReady = true;
      readyWaiter?.resolve(undefined);
      readyWaiter = undefined;
      return;
    }
    if (
      frameKind !== "data" ||
      Object.keys(frame).length !== 2 ||
      !framePayload ||
      typeof framePayload !== "object" ||
      Array.isArray(framePayload)
    )
      throw error("UNEXPECTED_ENVELOPE");
    const item = framePayload as {
      op?: unknown;
      value?: unknown;
      id?: unknown;
      members?: unknown;
      ok?: unknown;
      empty?: unknown;
      code?: unknown;
      error?: unknown;
    };
    const op = Object.getOwnPropertyDescriptor(item, "op")?.value;
    const itemValue = Object.getOwnPropertyDescriptor(item, "value")?.value;
    const id = Object.getOwnPropertyDescriptor(item, "id")?.value;
    const members = Object.getOwnPropertyDescriptor(item, "members")?.value;
    const ok = Object.getOwnPropertyDescriptor(item, "ok")?.value;
    const empty = Object.getOwnPropertyDescriptor(item, "empty")?.value;
    const itemCode = Object.getOwnPropertyDescriptor(item, "code")?.value;
    const itemError = Object.getOwnPropertyDescriptor(item, "error")?.value;
    if (op === "bytes" && typeof itemValue === "string") {
      if (
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
          itemValue,
        )
      )
        throw error("UNEXPECTED_ENVELOPE");
      try {
        worker.push(Buffer.from(itemValue, "base64"));
      } catch (cause) {
        workerFailure = latchProtocolFailure(cause as Error);
      }
      wake();
      return;
    }
    if (op === "eof") {
      workerEof = true;
      try {
        worker.end();
      } catch (cause) {
        workerFailure = latchProtocolFailure(cause as Error);
      }
      if (!workerFailure && ingressWaiter) {
        ingressWaiter.reject(error("CHANNEL_CLOSED"));
        ingressWaiter = undefined;
      }
      wake();
      return;
    }
    if (op === "fault" && itemCode === "INJECTED_PRE_REGISTRATION") {
      startupFailure = error(itemCode);
      readyWaiter?.reject(startupFailure);
      readyWaiter = undefined;
      return;
    }
    if (op === "cleanup" && typeof empty === "boolean") {
      cleanupResult = empty;
      cleanupWaiter?.resolve(empty);
      cleanupWaiter = undefined;
      return;
    }
    if (
      (op === "snapshot-result" || op === "write-result") &&
      Number.isSafeInteger(id)
    ) {
      const waiter = requests.get(id as number);
      if (!waiter) throw error("UNEXPECTED_ENVELOPE");
      requests.delete(id as number);
      if (itemError) waiter.reject(error("OBSERVATION_FAILED"));
      else waiter.resolve(op === "write-result" ? ok : members);
      return;
    }
    throw error("UNEXPECTED_ENVELOPE");
  };
  child.stdout.on("data", (chunk: Buffer) => {
    if (closed) return;
    try {
      raw = Buffer.concat([raw, chunk]);
      if (raw.length > 65_537 && !raw.includes(10))
        throw error("FRAME_TOO_LARGE");
      for (;;) {
        const index = raw.indexOf(10);
        if (index < 0) break;
        if (index > 65_536) throw error("FRAME_TOO_LARGE");
        const text = new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(raw.subarray(0, index));
        raw = raw.subarray(index + 1);
        dispatch(JSON.parse(text));
      }
      if (raw.length > 65_536) throw error("FRAME_TOO_LARGE");
    } catch {
      closed = true;
      rejectPending(latchProtocolFailure(error("UNEXPECTED_ENVELOPE")));
    }
  });
  child.on("error", () => {
    closed = true;
    rejectPending(error("CAPABILITY_UNAVAILABLE"));
  });
  child.on("close", () => {
    closed = true;
    rejectPending(error("CHANNEL_CLOSED"));
    if (cleanupResult === undefined)
      cleanupWaiter?.reject(error("CHANNEL_CLOSED"));
    cleanupWaiter = undefined;
  });
  const until = <V>(promise: Promise<V>, reserve = 0) =>
    new Promise<V>((resolve, reject) => {
      const observationWait = !cleaningUp && observationEnd !== undefined;
      const waitEnd = observationWait
        ? Math.min(end - reserve, observationEnd)
        : undefined;
      const duration = Math.max(
        0,
        Math.min(
          remaining() - reserve,
          observationWait ? observationEnd - performance.now() : Infinity,
        ),
      );
      const timer = setTimeout(
        () => reject(error("DEADLINE_EXCEEDED")),
        duration,
      );
      promise.then(
        (v) => {
          clearTimeout(timer);
          try {
            if (waitEnd !== undefined) {
              if (performance.now() >= waitEnd)
                throw error("DEADLINE_EXCEEDED");
              if (!active) throw error("CHANNEL_CLOSED");
            }
            resolve(v);
          } catch (cause) {
            reject(cause);
          }
        },
        (e) => {
          clearTimeout(timer);
          reject(e);
        },
      );
    });
  const ready = new Promise<void>((resolve, reject) => {
    readyWaiter = { resolve: () => resolve(), reject };
  });
  void ready.catch(() => {});
  let outboundAttemptCount = 0;
  let outboundWriteFailure: Error | undefined;
  const rememberOutboundFailure = (cause: unknown) => {
    outboundWriteFailure ??= error(safe(cause, "BROKEN_PIPE").code);
  };
  const pendingUserWrites = new Set<Promise<void>>();
  const write = (item: unknown, userData = false) => {
    let attempted = false;
    const completion = new Promise<void>((resolve, reject) => {
      if (!cleaningUp) checkObservation();
      if (closed || !child.stdin.writable) return reject(error("BROKEN_PIPE"));
      const frame = serializeOwnJson(item);
      if (Buffer.byteLength(frame) > 65_536)
        return reject(error("FRAME_TOO_LARGE"));
      if (!cleaningUp) checkObservation();
      if (userData) {
        if (outboundAttemptCount === Number.MAX_SAFE_INTEGER)
          return reject(error("QUEUE_OVERFLOW"));
        outboundAttemptCount++;
        attempted = true;
      }
      child.stdin.write(`${frame}\n`, (cause) =>
        cause ? reject(error("BROKEN_PIPE")) : resolve(),
      );
    });
    if (userData) {
      pendingUserWrites.add(completion);
      void completion.then(
        () => pendingUserWrites.delete(completion),
        (cause) => {
          if (attempted) rememberOutboundFailure(cause);
          pendingUserWrites.delete(completion);
        },
      );
    }
    return completion;
  };
  const call = (op: "write" | "snapshot", value?: string) =>
    new Promise<unknown>((resolve, reject) => {
      checkObservation();
      const id = ++nextId;
      requests.set(id, { resolve, reject });
      void write(
        {
          kind: "data",
          payload: { op, id, ...(value === undefined ? {} : { bytes: value }) },
        },
        op === "write",
      ).catch((cause) => {
        requests.delete(id);
        reject(cause);
      });
    });
  let observation: unknown,
    survivors: readonly WindowsContainmentMember[] | undefined,
    observationError: ReturnType<typeof safe> | undefined,
    snapshotError: ReturnType<typeof safe> | undefined,
    startupError: ReturnType<typeof safe> | undefined;
  let active = true;
  const checkControl = () => {
    if (!active) throw error("CHANNEL_CLOSED");
    checkObservation();
  };
  let sendTail: Promise<void> = Promise.resolve();
  const pendingSends = new Set<Promise<void>>();
  let generationClosed = false;
  let barrierPromise:
    Promise<Readonly<{ attempts: number; pending: 0 }>> | undefined;
  let markBarrierStarted!: () => void;
  const barrierStarted = new Promise<void>((resolve) => {
    markBarrierStarted = resolve;
  });
  type WriteGate = {
    entered: Promise<void>;
    markEntered(): void;
    released: Promise<void>;
    releaseInternal(): void;
    cancel(cause: Error): void;
    isEntered: boolean;
    isReleased: boolean;
    claimed: boolean;
  };
  let writeGate: WriteGate | undefined;
  const control: WindowsContainmentControl = Object.freeze({
    async waitForIngress(afterSequence: number) {
      if (!active) throw error("CHANNEL_CLOSED");
      checkObservation();
      checkpointUsed = true;
      if (
        !Number.isSafeInteger(afterSequence) ||
        afterSequence < 0 ||
        afterSequence > ingress.length
      )
        throw error("INVALID_SPEC");
      if (ingressWaiter) throw error("CONCURRENT_WAIT");
      if (afterSequence < ingress.length) return ingress[afterSequence]!;
      if (ingressFailure) throw ingressFailure;
      if (checkpointFailure) throw checkpointFailure;
      if (workerEof || closed) throw error("CHANNEL_CLOSED");
      try {
        return await until(
          new Promise<WindowsContainmentIngress>((resolve, reject) => {
            ingressWaiter = { cursor: afterSequence, resolve, reject };
          }),
          500,
        );
      } catch (cause) {
        ingressWaiter = undefined;
        const failure = cause as Error;
        if ((failure as NodeJS.ErrnoException).code === "DEADLINE_EXCEEDED")
          ingressDeadlineFailure = failure;
        throw failure;
      }
    },
    outboundAttempts() {
      if (observationEnd !== undefined) checkControl();
      return outboundAttemptCount;
    },
    outboundBarrier() {
      if (observationEnd !== undefined) {
        try {
          checkControl();
        } catch (cause) {
          return Promise.reject(cause);
        }
      }
      if (barrierPromise) return barrierPromise;
      generationClosed = true;
      const observed = [...pendingSends];
      const tail = sendTail;
      barrierPromise = until(
        (async () => {
          await Promise.all(observed);
          await tail.catch(() => {});
          await Promise.allSettled([...pendingUserWrites]);
          if (outboundWriteFailure) throw outboundWriteFailure;
          if (pendingSends.size !== 0) throw error("OBSERVATION_FAILED");
          return Object.freeze({
            attempts: outboundAttemptCount,
            pending: 0 as const,
          });
        })(),
        500,
      );
      markBarrierStarted();
      return barrierPromise;
    },
    waitForOutboundBarrier() {
      if (observationEnd !== undefined) {
        try {
          checkControl();
        } catch (cause) {
          return Promise.reject(cause);
        }
      }
      return until(barrierStarted, 500);
    },
    holdNextUserWrite() {
      if (!active || generationClosed) throw error("CHANNEL_CLOSED");
      checkObservation();
      if (writeGate) throw error("CONCURRENT_WAIT");
      let markEntered!: () => void;
      let rejectEntered!: (cause: Error) => void;
      let releaseInternal!: () => void;
      let rejectRelease!: (cause: Error) => void;
      const entered = new Promise<void>((resolve, reject) => {
        markEntered = resolve;
        rejectEntered = reject;
      });
      const released = new Promise<void>((resolve, reject) => {
        releaseInternal = resolve;
        rejectRelease = reject;
      });
      void entered.catch(() => {});
      void released.catch(() => {});
      const cancel = (cause: Error) => {
        rejectEntered(cause);
        rejectRelease(cause);
      };
      const gate: WriteGate = {
        entered,
        markEntered,
        released,
        releaseInternal,
        cancel,
        isEntered: false,
        isReleased: false,
        claimed: false,
      };
      writeGate = gate;
      return Object.freeze({
        entered,
        release() {
          if (!gate.isEntered) throw error("INVALID_SPEC");
          if (gate.isReleased) return;
          gate.isReleased = true;
          gate.releaseInternal();
        },
      });
    },
    send(payload: string) {
      if (!active || generationClosed)
        return Promise.reject(error("CHANNEL_CLOSED"));
      try {
        checkObservation();
      } catch (cause) {
        return Promise.reject(cause);
      }
      if (pendingSends.size >= 1024)
        return Promise.reject(error("QUEUE_OVERFLOW"));
      let settle!: () => void;
      const done = new Promise<void>((resolve) => {
        settle = resolve;
      });
      pendingSends.add(done);
      return (async () => {
        let claimedGate: WriteGate | undefined;
        try {
          if (protocolFailure) throw protocolFailure;
          const parsed = parseContainmentJson(payload, true);
          const frame = Buffer.from(
            `{"kind":"data","payload":${parsed.text}}\n`,
          );
          if (frame.length - 1 > 65_536) throw error("FRAME_TOO_LARGE");
          const sendFrame = sendTail.then(async () => {
            for (let offset = 0; offset < frame.length; offset += 32_000) {
              if (!active) throw error("CHANNEL_CLOSED");
              checkObservation();
              if (protocolFailure) throw protocolFailure;
              if (remaining() <= 500) throw error("DEADLINE_EXCEEDED");
              if (writeGate && !writeGate.claimed) {
                claimedGate = writeGate;
                claimedGate.claimed = true;
                claimedGate.isEntered = true;
                claimedGate.markEntered();
                await until(claimedGate.released, 500);
                if (!active) throw error("CHANNEL_CLOSED");
                checkObservation();
                if (protocolFailure) throw protocolFailure;
                if (remaining() <= 500) throw error("DEADLINE_EXCEEDED");
              }
              const beforeAttempt = outboundAttemptCount;
              try {
                const ok = await until(
                  call(
                    "write",
                    frame.subarray(offset, offset + 32_000).toString("base64"),
                  ),
                  500,
                );
                if (!ok) throw error("BROKEN_PIPE");
              } catch (cause) {
                if (outboundAttemptCount > beforeAttempt)
                  rememberOutboundFailure(cause);
                throw cause;
              }
            }
          });
          sendTail = sendFrame;
          void sendTail.catch(() => {});
          try {
            await until(sendFrame, 500);
          } catch (cause) {
            throw latchProtocolFailure(cause as Error);
          }
        } finally {
          if (claimedGate && !claimedGate.isReleased)
            claimedGate.cancel(error("CHANNEL_CLOSED"));
          if (writeGate === claimedGate) writeGate = undefined;
          pendingSends.delete(done);
          settle();
        }
      })();
    },
    async nextFrame() {
      if (!active) throw error("CHANNEL_CLOSED");
      checkObservation();
      if (protocolFailure) throw protocolFailure;
      if (options?.testFault === "post-ready-eof")
        throw latchProtocolFailure(error("CHANNEL_CLOSED"));
      if (nextPending) throw error("UNEXPECTED_ENVELOPE");
      try {
        const frame = worker.take();
        if (frame?.kind === "data") return workerPayload(frame.payload);
        if (workerFailure) throw workerFailure;
        if (workerEof) throw error("CHANNEL_CLOSED");
      } catch (cause) {
        throw latchProtocolFailure(cause as Error);
      }
      try {
        return await until(
          new Promise<unknown>((resolve, reject) => {
            nextPending = { resolve, reject };
          }),
          500,
        );
      } catch (cause) {
        nextPending = undefined;
        throw latchProtocolFailure(cause as Error);
      }
    },
    async snapshot() {
      if (!active) throw error("CHANNEL_CLOSED");
      checkObservation();
      const values = await until(call("snapshot"), 500);
      if (!Array.isArray(values)) throw error("OBSERVATION_FAILED");
      return Object.freeze(
        values.map((value) => {
          const pid =
            value && typeof value === "object"
              ? Object.getOwnPropertyDescriptor(value, "pid")?.value
              : undefined;
          const creationTime =
            value && typeof value === "object"
              ? Object.getOwnPropertyDescriptor(value, "creationTime")?.value
              : undefined;
          if (
            !value ||
            typeof value !== "object" ||
            !Number.isSafeInteger(pid) ||
            typeof creationTime !== "string" ||
            !/^(0|[1-9][0-9]*)$/.test(creationTime)
          )
            throw error("OBSERVATION_FAILED");
          const member = Object.create(null) as {
            pid: number;
            creationTime: string;
          };
          Object.defineProperties(member, {
            pid: { value: pid, enumerable: true },
            creationTime: { value: creationTime, enumerable: true },
          });
          return Object.freeze(member);
        }),
      );
    },
  });
  let confirmedEmpty = false;
  try {
    await until(write(JSON.parse(config)));
    await until(ready, 500);
    if (options?.testFault === "pre-registration")
      throw error("INJECTED_PRE_REGISTRATION");
    try {
      checkObservation();
      const value: unknown = observe(control);
      const text: unknown = types.isPromise(value)
        ? await until(value, 500)
        : value;
      checkObservation();
      observation = parseContainmentJson(text, false).value;
    } catch (cause) {
      observationError = safe(cause, "OBSERVATION_FAILED");
    }
    try {
      survivors = await control.snapshot();
    } catch (cause) {
      snapshotError = safe(cause, "OBSERVATION_FAILED");
    }
    if (protocolFailure) {
      observation = undefined;
      observationError = safe(protocolFailure, "OBSERVATION_FAILED");
    }
  } catch (cause) {
    startupError = safe(startupFailure ?? cause, "STARTUP_FAILURE");
  } finally {
    active = false;
    cleaningUp = true;
    // Preserve expiry when cleanup wins the timer ordering race with a held send.
    writeGate?.cancel(
      error(
        observationEnd !== undefined && performance.now() >= observationEnd
          ? "DEADLINE_EXCEEDED"
          : "CHANNEL_CLOSED",
      ),
    );
    try {
      if (cleanupResult !== undefined) {
        confirmedEmpty = cleanupResult;
      } else {
        const cleanup = new Promise<boolean>((resolve, reject) => {
          cleanupWaiter = { resolve: (v) => resolve(v === true), reject };
        });
        void cleanup.catch(() => {});
        if (closed) throw error("CHANNEL_CLOSED");
        if (helperReady)
          await until(
            write({
              kind: "data",
              payload: { op: "stop", waitMs: remaining() },
            }),
          );
        confirmedEmpty = await until(cleanup);
      }
    } catch {
      confirmedEmpty = false;
    }
    if (child.exitCode === null && child.signalCode === null) child.kill();
    if (!helperClosed) {
      try {
        await until(helperClosedPromise);
      } catch {
        confirmedEmpty = false;
      }
    }
    closed = true;
    rejectPending(error("CHANNEL_CLOSED"));
  }
  const errors = confirmedEmpty ? [] : ["CLEANUP_UNCONFIRMED"];
  if (options?.testFault === "cleanup-unconfirmed" && confirmedEmpty) {
    confirmedEmpty = false;
    errors.push("INJECTED_CONFIRMATION_UNAVAILABLE");
  }
  if (protocolFailure && !startupError) {
    observation = undefined;
    observationError = safe(protocolFailure, "OBSERVATION_FAILED");
  } else if (ingressDeadlineFailure && !startupError) {
    observation = undefined;
    observationError = safe(ingressDeadlineFailure, "OBSERVATION_FAILED");
  }
  const checkpointError =
    checkpointUsed && checkpointFailure
      ? safe(checkpointFailure, "CHECKPOINT_OVERFLOW")
      : undefined;
  if (checkpointError) observation = undefined;
  return Object.freeze({
    ...(observation === undefined ? {} : { observation }),
    ...(survivors === undefined ? {} : { survivors }),
    ...(observationError ? { observationError } : {}),
    ...(checkpointError ? { checkpointError } : {}),
    ...(snapshotError ? { snapshotError } : {}),
    ...(startupError ? { startupError } : {}),
    cleanup: Object.freeze({ confirmedEmpty, errors: Object.freeze(errors) }),
  });
}
