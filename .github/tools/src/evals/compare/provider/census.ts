/**
 * A census of recorded process ids for the survivor check.
 *
 * It reads the native creation stamp and state of the pids it is given, plus
 * this process's own pid as a control, and of nothing else. It never walks the
 * process table and never signals a process: the only child it starts is its
 * own bounded query, which the shipped runner ends through that child's handle.
 *
 * A wrong "absent" hides an orphan, so absence is reported only when the same
 * query also resolved the control pid as live. Every other doubt leaves the
 * pid unresolved and the census incomplete.
 *
 * Limits:
 * - Linux: `/proc/<n>/stat` also answers for a thread id; a main thread that
 *   exited while other threads run reads as a zombie; under `hidepid`, or from
 *   another pid namespace, a process reads as absent. `starttime` is in clock
 *   ticks since boot and is comparable only on one host and boot.
 * - Windows: `Get-Process -Id` checks each given pid against the system's
 *   process list inside .NET; the script asks for and prints only the given
 *   pids. A process that exits while it is read makes the census incomplete.
 * - macOS: in-process `proc_pidinfo(PROC_PIDTBSDINFO)` reads microsecond
 *   start times (`pbi_start_tvsec * 1_000_000 + pbi_start_tvusec`) and process
 *   state without spawning a child; when the native binding is unavailable,
 *   `/bin/ps` is used as a fallback and reports start time in whole seconds, so
 *   a pid reused within the same second cannot be told apart.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { endianness } from "node:os";
import { win32 } from "node:path";
import { performance } from "node:perf_hooks";
import { pinnedKoffiVersion } from "../../platform/koffi-pin.ts";
import { loadWindowsKoffi } from "../../platform/windows-koffi.ts";
import { windowsSystemDirectory } from "../../platform/windows-system-directory.ts";
import { darwinPsDeps } from "../../process/darwin-ps.ts";
import type { DarwinPsRequest } from "../../process/darwin-zombies.ts";
import { powershellChildEnvironment } from "../../process/powershell-environment.ts";
import type { SurvivorCensus } from "../shims/survivors.ts";

export interface CensusOptions {
  /** Copied to the result; the survivor check refuses any other scope. */
  readonly scope: string;
  /** Absolute `performance.now()` value, the clock the survivor check uses. */
  readonly deadlineMs: number;
}

/** Native macOS `proc_pidinfo(PROC_PIDTBSDINFO)` binding seam. */
export interface DarwinPidInfoOps {
  procPidInfo(
    pid: number,
    flavor: number,
    arg: bigint,
    buffer: Buffer,
    bufferSize: number,
  ): number;
  errno(): number;
  errno(value: number): number;
}

/** Test seams; every member defaults to the host's native reader. */
export interface CensusDeps {
  readonly platform?: NodeJS.Platform;
  /** The control pid: a query that cannot see it has resolved nothing. */
  readonly self?: number;
  /** Returns `/proc/<pid>/stat`, throwing Node errno errors. */
  readonly readStat?: (pid: number) => string;
  readonly systemDirectory?: () => string;
  /** The bounded child owner for the Windows and macOS queries. */
  readonly run?: (request: DarwinPsRequest) => Promise<{ error?: Error }>;
  /**
   * Test seam for the host variables a Windows PowerShell child receives;
   * defaults to the real host. Asked with upper-case names.
   */
  readonly host?: (name: string) => string | undefined;
  /** Test seam for the in-process macOS `proc_pidinfo` binding. */
  readonly darwinNative?: () => DarwinPidInfoOps | undefined;
}

type Member = SurvivorCensus["members"][number];
type Reading =
  | { readonly creationTime: string; readonly state: "live" | "zombie" }
  | "absent"
  | "unresolved";
/** `broken` is a query whose answers cannot be trusted for any pid. */
type Outcome = Map<number, Reading> | "expired" | "broken";

// Time the runner may spend ending its child and closing the pipes after the deadline.
const cleanupAllowanceMs = 500;
const outputCap = 65536;
// The largest id `Get-Process -Id` and `ps -p` accept.
const nativePidMax = 0x7fffffff;
const filetimeMax = 18446744073709551615n;

// Resolving the directory is itself a process launch; its answer cannot change
// while this process runs. No process state is ever kept.
let systemDirectoryMemo: string | undefined;

const require = createRequire(import.meta.url);
// Verified against MacOSX.sdk <sys/proc_info.h>, <sys/proc.h>, and <sys/errno.h>
// on both arm64 and x86_64 (little-endian):
//   PROC_PIDTBSDINFO = 3, sizeof(struct proc_bsdinfo) = 136
//   pbi_status@4 (uint32_t), pbi_pid@12 (uint32_t),
//   pbi_start_tvsec@120 (uint64_t), pbi_start_tvusec@128 (uint64_t)
//   SIDL=1, SRUN=2, SSLEEP=3, SSTOP=4, SZOMB=5; EPERM=1, ESRCH=3.
// Non-zero arg (1n) instructs XNU's proc_pidinfo(PROC_PIDTBSDINFO) to fall back
// to proc_find_zombref so unreaped zombies report SZOMB instead of ESRCH.
const procPidBsdInfoFlavor = 3;
const procPidBsdInfoSize = 136;
const procPidBsdInfoIncludeZombies = 1n;
const pbiStatusOffset = 4;
const pbiPidOffset = 12;
const pbiStartTvsecOffset = 120;
const pbiStartTvusecOffset = 128;
const darwinStatusIdle = 1; // SIDL
const darwinStatusStop = 4; // SSTOP
const darwinStatusZombie = 5; // SZOMB
const darwinErrnoNoSuchProcess = 3; // ESRCH
const darwinMicrosPerSecond = 1_000_000n;

let darwinPidInfoMemo: DarwinPidInfoOps | null | undefined;
// Reused only inside synchronous readDarwinNativePid (never exposed to callers).
const darwinBsdInfoScratch = Buffer.alloc(procPidBsdInfoSize);

function validPid(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function result(
  scope: string,
  complete: boolean,
  members: readonly Member[],
  errors: readonly string[],
): SurvivorCensus {
  return Object.freeze({
    scope,
    complete,
    members: Object.freeze(members.map((member) => Object.freeze(member))),
    errors: Object.freeze([...errors]),
  });
}

/**
 * Read the native identity and state of exactly `pids`. Never throws or
 * rejects: every failure is reported in the returned census, in fixed text.
 */
export async function recordedPidCensus(
  pids: readonly number[],
  options: CensusOptions,
  deps: CensusDeps = {},
): Promise<SurvivorCensus> {
  let scope = "";
  let requested: number[];
  let deadlineMs: number;
  try {
    if (typeof options?.scope === "string") scope = options.scope;
    deadlineMs = options.deadlineMs;
    if (
      !scope ||
      typeof deadlineMs !== "number" ||
      !Number.isFinite(deadlineMs) ||
      !Array.isArray(pids)
    )
      return result(scope, false, [], ["invalid census request"]);
    requested = [...pids];
    if (
      !requested.every(validPid) ||
      new Set(requested).size !== requested.length
    )
      return result(scope, false, [], ["invalid census request"]);
  } catch {
    return result(scope, false, [], ["invalid census request"]);
  }
  if (requested.length === 0) return result(scope, true, [], []);
  if (performance.now() >= deadlineMs)
    return result(scope, false, [], ["census deadline expired"]);

  let outcome: Outcome;
  try {
    const platform = deps.platform ?? process.platform;
    if (platform !== "linux" && platform !== "win32" && platform !== "darwin")
      return result(scope, false, [], [`census unsupported on ${platform}`]);
    const self = deps.self ?? process.pid;
    if (!validPid(self)) outcome = "broken";
    else if (platform === "linux")
      outcome = readLinux(requested, self, deadlineMs, deps);
    else if (platform === "win32")
      outcome = await readWindows(requested, self, deadlineMs, deps);
    else outcome = await readDarwin(requested, self, deadlineMs, deps);
  } catch {
    outcome = performance.now() >= deadlineMs ? "expired" : "broken";
  }

  if (outcome === "expired")
    return result(scope, false, [], ["census deadline expired"]);
  const members: Member[] = [];
  const errors: string[] = [];
  for (const pid of requested) {
    const reading = outcome === "broken" ? "unresolved" : outcome.get(pid);
    if (reading === "absent") continue;
    if (reading === undefined || reading === "unresolved")
      errors.push(`census pid ${pid} unresolved`);
    else
      members.push({
        pid,
        creationTime: reading.creationTime,
        state: reading.state,
      });
  }
  return result(scope, errors.length === 0, members, errors);
}

function isLive(reading: Reading | undefined): boolean {
  return typeof reading === "object" && reading.state === "live";
}

// ---------------------------------------------------------------- Linux

function parseStat(pid: number, text: unknown): Reading {
  if (typeof text !== "string" || !text.startsWith(`${pid} (`))
    return "unresolved";
  // The process name may hold spaces and parentheses; the kernel does not
  // escape them, so only the last parenthesis ends the name.
  const close = text.lastIndexOf(")");
  if (close < 0) return "unresolved";
  const fields = text
    .slice(close + 1)
    .trim()
    .split(" ");
  const state = fields[0],
    start = fields[19];
  if (
    fields.length < 20 ||
    state === undefined ||
    start === undefined ||
    state.length !== 1 ||
    !/^\d+$/.test(start)
  )
    return "unresolved";
  if (state === "Z") return { creationTime: start, state: "zombie" };
  if (state === "X" || state === "x") return "absent";
  if ("RSDTtIWPK".includes(state))
    return { creationTime: start, state: "live" };
  return "unresolved";
}

function readLinux(
  requested: readonly number[],
  self: number,
  deadlineMs: number,
  deps: CensusDeps,
): Outcome {
  const readStat =
    deps.readStat ??
    ((pid: number) => readFileSync(`/proc/${pid}/stat`, "utf8"));
  const read = (pid: number): Reading => {
    let text: string;
    try {
      text = readStat(pid);
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException | null | undefined)?.code;
      // The entry can also vanish between open and read, which is ESRCH.
      return code === "ENOENT" || code === "ESRCH" ? "absent" : "unresolved";
    }
    return parseStat(pid, text);
  };
  // A missing or foreign /proc answers ENOENT for every pid, this one included.
  const control = read(self);
  if (!isLive(control)) return "broken";
  const readings = new Map<number, Reading>([[self, control]]);
  for (const pid of requested) {
    if (pid === self) continue;
    if (performance.now() >= deadlineMs) return "expired";
    readings.set(pid, read(pid));
  }
  return readings;
}

// ---------------------------------------------------------------- owned query child

async function capture(
  deps: CensusDeps,
  request: Pick<DarwinPsRequest, "command" | "args" | "env">,
  deadlineMs: number,
  defaultRun?: CensusDeps["run"],
): Promise<{ stdout: string; stderr: boolean } | "expired" | "broken"> {
  const chunks: Buffer[] = [];
  let size = 0,
    stderr = false,
    failed = false;
  try {
    const run = deps.run ?? defaultRun ?? darwinPsDeps().run;
    const { error } = await run({
      ...request,
      deadlineMs,
      cleanupDeadlineMs: deadlineMs + cleanupAllowanceMs,
      stdout(chunk) {
        size += chunk.length;
        if (size <= outputCap) chunks.push(Buffer.from(chunk));
      },
      stderr(chunk) {
        if (chunk.length > 0) stderr = true;
      },
    });
    failed = error !== undefined;
  } catch {
    failed = true;
  }
  // The runner's own message is never copied: it can hold system text.
  if (failed) return performance.now() >= deadlineMs ? "expired" : "broken";
  if (size > outputCap) return "broken";
  return { stdout: Buffer.concat(chunks).toString("utf8"), stderr };
}

/** Complete lines only: a truncated last line could be a shortened stamp. */
function completeLines(stdout: string, end: string): string[] | undefined {
  if (!stdout.endsWith(end)) return undefined;
  return stdout.slice(0, -end.length).split(end);
}

// ---------------------------------------------------------------- Windows

function windowsScript(pids: readonly number[]): string {
  // One line per pid, each carrying its pid. Only the not-found error of the
  // id lookup means absent; a raised start-time read stays a failure.
  return [
    "$ErrorActionPreference = 'Stop'",
    // Without this every launch writes a progress record to stderr.
    "$ProgressPreference = 'SilentlyContinue'",
    `foreach ($id in @(${pids.join(",")})) {`,
    '  $line = "$id failed"',
    "  try {",
    "    $p = Get-Process -Id $id",
    "    $stamp = $p.StartTime.ToFileTimeUtc()",
    '    $line = "$id " + $stamp.ToString([System.Globalization.CultureInfo]::InvariantCulture)',
    "  } catch {",
    "    if (($_.Exception -is [Microsoft.PowerShell.Commands.ProcessCommandException]) -and",
    "        ([string]$_.FullyQualifiedErrorId).StartsWith('NoProcessFoundForGivenId')) {",
    '      $line = "$id absent"',
    "    }",
    "  }",
    "  [Console]::Out.WriteLine($line)",
    "}",
    "exit 0",
    "",
  ].join("\r\n");
}

/** The `KEY=VALUE` environment of the Windows PowerShell that reads the census. */
export function windowsCensusEnvironment(
  system: string,
  host?: (name: string) => string | undefined,
): string[] {
  const root = win32.dirname(system);
  return Object.entries(
    powershellChildEnvironment(
      { SYSTEMROOT: root, WINDIR: root, PATH: system },
      host,
    ),
  ).map(([name, value]) => `${name}=${value}`);
}

async function readWindows(
  requested: readonly number[],
  self: number,
  deadlineMs: number,
  deps: CensusDeps,
): Promise<Outcome> {
  if (self > nativePidMax) return "broken";
  // A larger id cannot be asked for at all; it stays unresolved, never absent.
  const queried = requested.filter((pid) => pid <= nativePidMax);
  if (!queried.includes(self)) queried.push(self);
  const system = (
    deps.systemDirectory ??
    (() => (systemDirectoryMemo ??= windowsSystemDirectory()))
  )();
  if (typeof system !== "string" || !system) return "broken";
  // The lookup is a launch of its own and is not bounded by this deadline.
  if (performance.now() >= deadlineMs) return "expired";
  if (
    process.platform === "win32" &&
    deps.run === undefined &&
    deps.host === undefined &&
    (deps.platform === undefined || deps.platform === "win32")
  ) {
    let native;
    try {
      native = loadWindowsKoffi(win32.dirname(system));
    } catch {
      native = undefined;
    }
    if (native) {
      const readings = native.readProcessTimes(queried);
      if (performance.now() >= deadlineMs) return "expired";
      for (const [pid, reading] of readings) {
        if (
          typeof reading === "object" &&
          BigInt(reading.creationTime) > filetimeMax
        )
          readings.set(pid, "unresolved");
      }
      if (!isLive(readings.get(self))) return "broken";
      return readings;
    }
  }
  const captured = await capture(
    deps,
    {
      command: win32.join(
        system,
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      ),
      args: [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(windowsScript(queried), "utf16le").toString("base64"),
      ],
      env: windowsCensusEnvironment(system, deps.host),
    },
    deadlineMs,
  );
  if (typeof captured === "string") return captured;
  const lines = completeLines(captured.stdout, "\r\n");
  if (!lines) return "broken";
  const readings = new Map<number, Reading>();
  for (const line of lines) {
    const match = /^([1-9][0-9]*) (absent|failed|0|[1-9][0-9]*)$/.exec(line);
    const pid = Number(match?.[1]);
    // A line that names no queried pid cannot be attributed to one.
    if (!match || !queried.includes(pid)) return "broken";
    const value = match[2]!;
    if (readings.has(pid)) readings.set(pid, "unresolved");
    else if (value === "absent") readings.set(pid, "absent");
    else if (value === "failed" || BigInt(value) > filetimeMax)
      readings.set(pid, "unresolved");
    else readings.set(pid, { creationTime: value, state: "live" });
  }
  if (!isLive(readings.get(self))) return "broken";
  return readings;
}

// ---------------------------------------------------------------- macOS

const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const months = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** Epoch seconds of a `%a %b %e %H:%M:%S %Y` start time printed in UTC. */
function startSeconds(
  weekday: string,
  monthName: string,
  dayText: string,
  clock: string,
  yearText: string,
): string | undefined {
  const month = months.indexOf(monthName);
  const time = /^([01][0-9]|2[0-3]):([0-5][0-9]):([0-5][0-9])$/.exec(clock);
  if (
    month < 0 ||
    !time ||
    !/^([1-9]|[12][0-9]|3[01])$/.test(dayText) ||
    !/^[0-9]{4}$/.test(yearText)
  )
    return undefined;
  const year = Number(yearText),
    day = Number(dayText);
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  date.setUTCHours(Number(time[1]), Number(time[2]), Number(time[3]), 0);
  const milliseconds = date.getTime();
  // A day the month does not have rolls over, and the weekday must agree, so
  // a start time printed in another shape or zone is refused, not guessed.
  if (
    !Number.isSafeInteger(milliseconds) ||
    milliseconds < 0 ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month ||
    date.getUTCDate() !== day ||
    weekdays[date.getUTCDay()] !== weekday
  )
    return undefined;
  return String(milliseconds / 1000);
}

function readDarwinNativePid(ops: DarwinPidInfoOps, pid: number): Reading {
  darwinBsdInfoScratch.fill(0);
  ops.errno(0);
  const ret = ops.procPidInfo(
    pid,
    procPidBsdInfoFlavor,
    procPidBsdInfoIncludeZombies,
    darwinBsdInfoScratch,
    procPidBsdInfoSize,
  );
  if (ret === 0)
    return ops.errno() === darwinErrnoNoSuchProcess ? "absent" : "unresolved";
  if (ret !== procPidBsdInfoSize) return "unresolved";
  if (darwinBsdInfoScratch.readUInt32LE(pbiPidOffset) !== pid)
    return "unresolved";
  const status = darwinBsdInfoScratch.readUInt32LE(pbiStatusOffset);
  const tvsec = darwinBsdInfoScratch.readBigUInt64LE(pbiStartTvsecOffset);
  const tvusec = darwinBsdInfoScratch.readBigUInt64LE(pbiStartTvusecOffset);
  if (tvusec >= darwinMicrosPerSecond) return "unresolved";
  const creationTime = (tvsec * darwinMicrosPerSecond + tvusec).toString();
  if (status === darwinStatusZombie) return { creationTime, state: "zombie" };
  if (status >= darwinStatusIdle && status <= darwinStatusStop)
    return { creationTime, state: "live" };
  return "unresolved";
}

function loadDarwinPidInfo(): DarwinPidInfoOps | undefined {
  if (darwinPidInfoMemo !== undefined) return darwinPidInfoMemo ?? undefined;
  if (
    process.platform !== "darwin" ||
    endianness() !== "LE" ||
    (process.arch !== "arm64" && process.arch !== "x64")
  ) {
    darwinPidInfoMemo = null;
    return undefined;
  }
  try {
    const koffi: typeof import("koffi") = require("koffi");
    if (
      koffi.version !== pinnedKoffiVersion() ||
      koffi.sizeof("int") !== 4 ||
      koffi.sizeof("uint64_t") !== 8
    ) {
      darwinPidInfoMemo = null;
      return undefined;
    }
    const libc = koffi.load("/usr/lib/libSystem.B.dylib");
    const procPidInfo = libc.func(
      "int proc_pidinfo(int pid, int flavor, uint64_t arg, void *buffer, int buffersize)",
    ) as DarwinPidInfoOps["procPidInfo"];
    const ops: DarwinPidInfoOps = {
      procPidInfo,
      errno: koffi.errno,
    };
    // Verify the ABI layout against this process once before adopting it.
    if (!isLive(readDarwinNativePid(ops, process.pid))) {
      darwinPidInfoMemo = null;
      return undefined;
    }
    darwinPidInfoMemo = ops;
    return ops;
  } catch {
    darwinPidInfoMemo = null;
    return undefined;
  }
}

function readDarwinNative(
  queried: readonly number[],
  self: number,
  deadlineMs: number,
  ops: DarwinPidInfoOps,
): Outcome {
  const control = readDarwinNativePid(ops, self);
  if (!isLive(control)) return "broken";
  if (performance.now() >= deadlineMs) return "expired";
  const readings = new Map<number, Reading>([[self, control]]);
  for (const pid of queried) {
    if (pid === self) continue;
    if (performance.now() >= deadlineMs) return "expired";
    readings.set(pid, readDarwinNativePid(ops, pid));
  }
  if (performance.now() >= deadlineMs) return "expired";
  return readings;
}

async function readDarwin(
  requested: readonly number[],
  self: number,
  deadlineMs: number,
  deps: CensusDeps,
): Promise<Outcome> {
  if (self > nativePidMax) return "broken";
  const queried = requested.filter((pid) => pid <= nativePidMax);
  if (!queried.includes(self)) queried.push(self);
  if (
    deps.darwinNative !== undefined ||
    (process.platform === "darwin" &&
      deps.run === undefined &&
      (deps.platform === undefined || deps.platform === "darwin"))
  ) {
    let native: DarwinPidInfoOps | undefined;
    try {
      native =
        deps.darwinNative !== undefined
          ? deps.darwinNative()
          : loadDarwinPidInfo();
    } catch {
      native = undefined;
    }
    if (native) return readDarwinNative(queried, self, deadlineMs, native);
  }
  const ps = darwinPsDeps();
  const captured = await capture(
    deps,
    {
      command: "/bin/ps",
      // Separate -o flags: a comma after `=` could be read as header text.
      args: [
        "-p",
        queried.join(","),
        "-o",
        "pid=",
        "-o",
        "lstart=",
        "-o",
        "stat=",
      ],
      env: [
        ...ps.env.filter(
          (entry) =>
            !entry.startsWith("LC_ALL=") &&
            !entry.startsWith("TZ=") &&
            !entry.startsWith("COMMAND_MODE="),
        ),
        "LC_ALL=C",
        "TZ=UTC",
        "COMMAND_MODE=unix2003",
      ],
    },
    deadlineMs,
    ps.run,
  );
  if (typeof captured === "string") return captured;
  // With the control pid in the list a healthy ps prints at least one row and
  // nothing on stderr; anything else says nothing about absence.
  if (captured.stderr) return "broken";
  const lines = completeLines(captured.stdout, "\n");
  if (!lines) return "broken";
  const readings = new Map<number, Reading>();
  for (const line of lines) {
    const row = line.trim().split(/[ \t]+/);
    const pid = /^[1-9][0-9]*$/.test(row[0] ?? "") ? Number(row[0]) : 0;
    if (row.length !== 7 || !queried.includes(pid) || readings.has(pid))
      return "broken";
    const start = startSeconds(row[1]!, row[2]!, row[3]!, row[4]!, row[5]!);
    const letter = row[6]![0]!;
    if (start === undefined) readings.set(pid, "unresolved");
    else if (letter === "Z")
      readings.set(pid, { creationTime: start, state: "zombie" });
    else if ("IRSTU".includes(letter))
      readings.set(pid, { creationTime: start, state: "live" });
    else readings.set(pid, "unresolved");
  }
  if (!isLive(readings.get(self))) return "broken";
  // A queried pid with no row is absent only now that every check above held.
  for (const pid of queried)
    if (!readings.has(pid)) readings.set(pid, "absent");
  return readings;
}
