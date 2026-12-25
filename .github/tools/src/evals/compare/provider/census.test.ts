import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  createDarwinPsRunner,
  type PsChild,
  type PsRuntime,
} from "../../process/darwin-ps.ts";
import type { DarwinPsRequest } from "../../process/darwin-zombies.ts";
import { posixAdapter } from "../../process/posix.ts";
import { findSurvivors } from "../shims/survivors.ts";
import {
  recordedPidCensus,
  windowsCensusEnvironment,
  type CensusDeps,
  type DarwinPidInfoOps,
} from "./census.ts";

const native = ["linux", "win32", "darwin"].includes(process.platform);
const nativeOnly = {
  skip: native ? false : `census unsupported on ${process.platform}`,
};
const scope = "census-test";
const far = () => performance.now() + 30_000;

// ---------------------------------------------------------------- owned children

type Owned = { child: ChildProcess; pid: number; exited: Promise<void> };
const everStarted: { pid: number; exited: boolean }[] = [];

/** The cap lives inside the child, so it ends even if this process dies. */
async function startOwned(): Promise<Owned> {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
    stdio: "ignore",
    windowsHide: true,
  });
  const entry = { pid: child.pid ?? 0, exited: false };
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => {
      entry.exited = true;
      resolve();
    });
    child.once("error", () => {
      if (child.pid === undefined) {
        entry.exited = true;
        resolve();
      }
    });
  });
  if (child.pid === undefined) {
    await exited;
    throw new Error("owned child did not start");
  }
  everStarted.push(entry);
  await new Promise<void>((resolve) => {
    child.once("spawn", resolve);
    void exited.then(resolve);
  });
  return { child, pid: child.pid, exited };
}

async function end(owned: Owned): Promise<void> {
  owned.child.kill();
  await owned.exited;
}

async function withOwned(
  count: number,
  body: (owned: Owned[]) => Promise<void>,
  gapMs = 0,
): Promise<void> {
  const owned: Owned[] = [];
  try {
    for (let i = 0; i < count; i++) {
      if (i > 0 && gapMs > 0) await delay(gapMs);
      owned.push(await startOwned());
    }
    await body(owned);
  } finally {
    for (const one of owned) await end(one);
  }
}

after(() => {
  assert.deepEqual(
    everStarted.filter((entry) => !entry.exited).map((entry) => entry.pid),
    [],
    "an owned child outlived its test",
  );
});

// ---------------------------------------------------------------- native cases

test("a running owned child is one live member", nativeOnly, async () => {
  await withOwned(1, async ([one]) => {
    const census = await recordedPidCensus([one!.pid], {
      scope,
      deadlineMs: far(),
    });
    assert.deepEqual(census.errors, []);
    assert.equal(census.complete, true);
    assert.equal(census.scope, scope);
    assert.equal(census.members.length, 1);
    assert.equal(census.members[0]!.pid, one!.pid);
    assert.equal(census.members[0]!.state, "live");
    assert.match(census.members[0]!.creationTime, /^\d+$/);
    assert.ok(Object.isFrozen(census.members));
    assert.ok(Object.isFrozen(census.errors));
  });
});

test("the stamp of one process is equal across calls", nativeOnly, async () => {
  await withOwned(1, async ([one]) => {
    const first = await recordedPidCensus([one!.pid], {
      scope,
      deadlineMs: far(),
    });
    const second = await recordedPidCensus([one!.pid], {
      scope,
      deadlineMs: far(),
    });
    assert.equal(first.members.length, 1);
    assert.deepEqual(second.members, first.members);
  });
});

test(
  "two owned children are two members in input order",
  nativeOnly,
  async () => {
    await withOwned(2, async ([a, b]) => {
      for (const order of [
        [a!.pid, b!.pid],
        [b!.pid, a!.pid],
      ]) {
        const census = await recordedPidCensus(order, {
          scope,
          deadlineMs: far(),
        });
        assert.deepEqual(census.errors, []);
        assert.equal(census.complete, true);
        assert.deepEqual(
          census.members.map((member) => member.pid),
          order,
        );
        assert.ok(census.members.every((member) => member.state === "live"));
      }
    });
  },
);

test("an exited owned child is not a live member", nativeOnly, async () => {
  const one = await startOwned();
  try {
    const before = await recordedPidCensus([one.pid], {
      scope,
      deadlineMs: far(),
    });
    assert.equal(before.members[0]?.state, "live");
  } finally {
    await end(one);
  }
  const census = await recordedPidCensus([one.pid], {
    scope,
    deadlineMs: far(),
  });
  assert.deepEqual(census.errors, []);
  assert.equal(census.complete, true);
  assert.deepEqual(
    census.members.filter((member) => member.state === "live"),
    [],
  );
});

test("this process resolves to itself", nativeOnly, async () => {
  const census = await recordedPidCensus([process.pid], {
    scope,
    deadlineMs: far(),
  });
  assert.deepEqual(census.errors, []);
  assert.equal(census.complete, true);
  assert.deepEqual(
    census.members.map(({ pid, state }) => ({ pid, state })),
    [{ pid: process.pid, state: "live" }],
  );
});

test("an empty pid list is complete without a read", async () => {
  const seen: unknown[] = [];
  for (const platform of ["linux", "win32", "darwin", "freebsd"] as const) {
    const census = await recordedPidCensus(
      [],
      { scope, deadlineMs: performance.now() - 1 },
      {
        platform,
        self: 7,
        readStat(pid) {
          seen.push(pid);
          return "";
        },
        systemDirectory() {
          seen.push("system");
          return "C:\\Windows\\System32";
        },
        async run(request) {
          seen.push(request);
          return {};
        },
      },
    );
    assert.deepEqual(census, {
      scope,
      complete: true,
      members: [],
      errors: [],
    });
  }
  assert.deepEqual(seen, []);
  assert.deepEqual(await recordedPidCensus([], { scope, deadlineMs: far() }), {
    scope,
    complete: true,
    members: [],
    errors: [],
  });
});

function recordDirFor(pid: number): string {
  // The record reader refuses a linked component, and a temp root can be one.
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "agentics-census-"));
  const heartbeat = `descendant-${pid}.hb`;
  writeFileSync(
    join(dir, `descendant-${pid}.record.json`),
    JSON.stringify({
      role: "descendant",
      lane: "claude",
      parentPid: process.pid,
      pid,
      heartbeat,
    }),
  );
  writeFileSync(join(dir, `descendant-${pid}.pid`), String(pid));
  writeFileSync(join(dir, heartbeat), String(Date.now()));
  return dir;
}

test(
  "a bound live process is a survivor until it exits",
  nativeOnly,
  async () => {
    const one = await startOwned();
    let dir = "";
    try {
      dir = recordDirFor(one.pid);
      const bound = await recordedPidCensus([one.pid], {
        scope,
        deadlineMs: far(),
      });
      assert.equal(bound.members[0]?.state, "live");
      const instances = bound.members.map((member) => ({
        lane: "claude" as const,
        role: "descendant" as const,
        pid: member.pid,
        creationTime: member.creationTime,
      }));
      const observe = (deadlineMs: number) => () =>
        recordedPidCensus([one.pid], { scope, deadlineMs });
      let deadlineMs = far();
      const live = await findSurvivors(dir, {
        scope,
        baseline: [],
        instances,
        deadlineMs,
        graceMs: 0,
        observe: observe(deadlineMs),
      });
      assert.deepEqual(live.observationErrors, []);
      assert.deepEqual(live.survivors, [
        { lane: "claude", role: "descendant", pid: one.pid },
      ]);
      assert.deepEqual(live.problems, [
        `survivor descendant of claude: pid ${one.pid}`,
      ]);

      await end(one);
      deadlineMs = far();
      const gone = await findSurvivors(dir, {
        scope,
        baseline: [],
        instances,
        deadlineMs,
        graceMs: 0,
        observe: observe(deadlineMs),
      });
      assert.deepEqual(gone.observationErrors, []);
      assert.deepEqual(gone.survivors, []);
      assert.deepEqual(gone.problems, []);
    } finally {
      await end(one);
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("negative: a reused pid is not a survivor", nativeOnly, async () => {
  const one = await startOwned();
  let dir = "";
  try {
    dir = recordDirFor(one.pid);
    const real = await recordedPidCensus([one.pid], {
      scope,
      deadlineMs: far(),
    });
    assert.equal(real.members[0]?.state, "live");
    const deadlineMs = far();
    const observed = await findSurvivors(dir, {
      scope,
      baseline: [],
      instances: [
        {
          lane: "claude",
          role: "descendant",
          pid: one.pid,
          creationTime: String(BigInt(real.members[0]!.creationTime) + 1n),
        },
      ],
      deadlineMs,
      graceMs: 0,
      observe: () => recordedPidCensus([one.pid], { scope, deadlineMs }),
    });
    assert.deepEqual(observed.survivors, []);
    assert.deepEqual(observed.observationErrors, [
      "unbound or reused live workload identity",
    ]);
  } finally {
    await end(one);
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

test("negative: stamps order two processes by start", nativeOnly, async () => {
  const beforeMs = Date.now();
  await withOwned(
    2,
    async ([first, second]) => {
      const census = await recordedPidCensus([first!.pid, second!.pid], {
        scope,
        deadlineMs: far(),
      });
      const afterMs = Date.now();
      assert.deepEqual(census.errors, []);
      assert.equal(census.members.length, 2);
      const [a, b] = census.members.map((member) =>
        BigInt(member.creationTime),
      );
      assert.ok(b! > a!, `second stamp ${b} is not after first stamp ${a}`);
      if (process.platform === "win32") {
        const filetime = (unixMs: number) =>
          (BigInt(unixMs) + 11644473600000n) * 10000n;
        for (const stamp of [a!, b!])
          assert.ok(
            stamp >= filetime(beforeMs - 2000) &&
              stamp <= filetime(afterMs + 2000),
            `stamp ${stamp} is not a creation FILETIME of this test's child`,
          );
      } else if (process.platform === "darwin") {
        const micros = (unixMs: number) => BigInt(unixMs) * 1000n;
        for (const stamp of [a!, b!])
          assert.ok(
            stamp >= micros(beforeMs - 2000) && stamp <= micros(afterMs + 2000),
            `stamp ${stamp} is not a creation microsecond timestamp of this test's child`,
          );
      }
    },
    50,
  );
});

// ---------------------------------------------------------------- seams

const self = 7;

function errno(code: string): Error {
  return Object.assign(new Error(`${code}: constructed`), { code });
}

function statLine(
  pid: number,
  name: string,
  state: string,
  start: string,
): string {
  const rest = [
    state,
    ...Array.from({ length: 18 }, (_, index) => String(index + 100)),
    start,
    "0",
    "0",
  ];
  return `${pid} (${name}) ${rest.join(" ")}\n`;
}

function linuxDeps(
  table: Record<number, string | Error | (() => never)>,
  seen: number[] = [],
): CensusDeps {
  const all: typeof table = {
    [self]: statLine(self, "node", "S", "900"),
    ...table,
  };
  return {
    platform: "linux",
    self,
    readStat(pid) {
      seen.push(pid);
      const value = all[pid];
      if (value === undefined) throw errno("ENOENT");
      if (typeof value === "function") return value();
      if (value instanceof Error) throw value;
      return value;
    },
    systemDirectory() {
      throw new Error("read outside the request");
    },
    run() {
      throw new Error("read outside the request");
    },
  };
}

function decodeScript(request: DarwinPsRequest): string {
  const at = request.args.indexOf("-EncodedCommand");
  assert.ok(at >= 0, "no encoded command");
  return Buffer.from(request.args[at + 1]!, "base64").toString("utf16le");
}

function scriptPids(request: DarwinPsRequest): number[] {
  const list = /@\(([0-9,]+)\)/.exec(decodeScript(request));
  assert.ok(list, "no pid list in the script");
  return list[1]!.split(",").map(Number);
}

type Reply = {
  /** An array is delivered as separate chunks. */
  stdout?: string | readonly string[];
  stderr?: string;
  error?: Error;
};

function runnerDeps(
  platform: "win32" | "darwin",
  reply: (request: DarwinPsRequest) => Reply | Promise<Reply>,
  calls: DarwinPsRequest[] = [],
): CensusDeps {
  return {
    platform,
    self,
    readStat() {
      throw new Error("read outside the request");
    },
    systemDirectory: () => "C:\\Windows\\System32",
    host: () => undefined,
    async run(request) {
      calls.push(request);
      const { stdout, stderr, error } = await reply(request);
      for (const part of typeof stdout === "string" ? [stdout] : (stdout ?? []))
        if (part) request.stdout(Buffer.from(part));
      if (stderr) request.stderr(Buffer.from(stderr));
      return error ? { error } : {};
    },
  };
}

const windowsLines = (...lines: string[]) => ({
  stdout: lines.map((line) => `${line}\r\n`).join(""),
});

/**
 * Rows are constructed from the documented `ps -o pid= -o lstart= -o stat=`
 * shape under LC_ALL=C and TZ=UTC; they are not captured from a macOS host.
 */
function psRow(pid: number, epochSeconds: number, stat: string): string {
  const date = new Date(epochSeconds * 1000);
  const two = (value: number) => String(value).padStart(2, "0");
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][
    date.getUTCDay()
  ];
  const month = [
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
  ][date.getUTCMonth()];
  return (
    `${String(pid).padStart(5)} ${day} ${month} ` +
    `${String(date.getUTCDate()).padStart(2)} ` +
    `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())} ` +
    `${date.getUTCFullYear()} ${stat}\n`
  );
}
const selfRow = psRow(self, 1_700_000_000, "Ss");

const exitOne = new Error("ps exited code=1 signal=null");

async function census(pids: number[], deps: CensusDeps) {
  return recordedPidCensus(pids, { scope, deadlineMs: far() }, deps);
}

const unresolved = (...pids: number[]) =>
  pids.map((pid) => `census pid ${pid} unresolved`);

test("linux: fields are read after the last parenthesis", async () => {
  const result = await census(
    [41, 42],
    linuxDeps({
      41: statLine(41, "a) R (b", "S", "5555"),
      42: statLine(42, "a) Z 1 (b", "R", "18446744073709551616"),
    }),
  );
  assert.deepEqual(result, {
    scope,
    complete: true,
    members: [
      { pid: 41, creationTime: "5555", state: "live" },
      { pid: 42, creationTime: "18446744073709551616", state: "live" },
    ],
    errors: [],
  });
});

test("linux: a zombie is a zombie member and a missing pid is absent", async () => {
  const result = await census(
    [41, 42, 43, 44],
    linuxDeps({
      41: statLine(41, "node", "Z", "77"),
      42: errno("ENOENT"),
      43: errno("ESRCH"),
      44: statLine(44, "node", "X", "78"),
    }),
  );
  assert.deepEqual(result, {
    scope,
    complete: true,
    members: [{ pid: 41, creationTime: "77", state: "zombie" }],
    errors: [],
  });
});

test("linux: the own pid is a member only when requested", async () => {
  const result = await census([self, 41], linuxDeps({}));
  assert.deepEqual(result, {
    scope,
    complete: true,
    members: [{ pid: self, creationTime: "900", state: "live" }],
    errors: [],
  });
});

test("windows: a stamp line is a member and an absent line is absent", async () => {
  const result = await census(
    [41, 42],
    runnerDeps("win32", () =>
      windowsLines("41 134388433845659856", "42 absent", `${self} 1`),
    ),
  );
  assert.deepEqual(result, {
    scope,
    complete: true,
    members: [{ pid: 41, creationTime: "134388433845659856", state: "live" }],
    errors: [],
  });
});

test("windows: the largest unsigned stamp is accepted", async () => {
  const result = await census(
    [41],
    runnerDeps("win32", () =>
      windowsLines("41 18446744073709551615", `${self} 0`),
    ),
  );
  assert.deepEqual(result.members, [
    { pid: 41, creationTime: "18446744073709551615", state: "live" },
  ]);
  assert.equal(result.complete, true);
});

test("macos: rows become live and zombie members with epoch seconds", async () => {
  const result = await census(
    [41, 42, 43],
    runnerDeps("darwin", () => ({
      stdout:
        "   41 Sat Jan  1 00:00:00 2000 S+\n" +
        psRow(42, 1_762_800_000, "Z") +
        selfRow,
    })),
  );
  assert.deepEqual(result, {
    scope,
    complete: true,
    members: [
      { pid: 41, creationTime: "946684800", state: "live" },
      { pid: 42, creationTime: "1762800000", state: "zombie" },
    ],
    errors: [],
  });
});

test("an unsupported platform resolves nothing", async () => {
  const result = await census([41, 42], { platform: "freebsd", self });
  assert.deepEqual(result, {
    scope,
    complete: false,
    members: [],
    errors: ["census unsupported on freebsd"],
  });
});

test("negative: an unreadable pid makes the census incomplete", async () => {
  const result = await census(
    [41, 42],
    linuxDeps({ 41: statLine(41, "node", "R", "5"), 42: errno("EACCES") }),
  );
  assert.equal(result.complete, false, "unresolved pid reported as absent");
  assert.deepEqual(result.errors, ["census pid 42 unresolved"]);
  assert.deepEqual(result.members, [
    { pid: 41, creationTime: "5", state: "live" },
  ]);
});

test("negative: a malformed stat line is unresolved", async () => {
  const short = `41 (node) ${["S", ...Array.from({ length: 18 }, () => "1")].join(" ")}\n`;
  for (const [line, why] of [
    [short, "too few fields"],
    [statLine(41, "node", "Q", "5"), "unknown state letter"],
    [statLine(41, "node", "RR", "5"), "state is not one letter"],
    [statLine(41, "node", "S", "-5"), "start time is not decimal"],
    [statLine(41, "node", "S", ""), "start time is empty"],
    [statLine(43, "node", "S", "5"), "line names another pid"],
    ["41 node S 1 2 3\n", "no parenthesis"],
    ["", "empty"],
  ] as const) {
    const result = await census([41], linuxDeps({ 41: line }));
    assert.deepEqual(
      result,
      {
        scope,
        complete: false,
        members: [],
        errors: unresolved(41),
      },
      why,
    );
  }
});

test("negative: a failed native query resolves no pid", async () => {
  // Output that would resolve every pid is not believed from a failed child.
  const healthy = {
    win32: windowsLines("41 5", "42 absent", `${self} 6`).stdout,
    darwin: psRow(41, 1_700_000_001, "S") + selfRow,
  };
  for (const platform of ["win32", "darwin"] as const)
    for (const stdout of ["", healthy[platform]]) {
      const result = await census(
        [41, 42],
        runnerDeps(platform, () => ({
          stdout,
          error: new Error("ps exited code=3 signal=null"),
        })),
      );
      assert.deepEqual(
        result,
        {
          scope,
          complete: false,
          members: [],
          errors: unresolved(41, 42),
        },
        `${platform} ${stdout ? "with" : "without"} output`,
      );
    }
});

test("negative: output beyond the size cap resolves no pid", async () => {
  // The retained prefix alone is a complete, healthy answer.
  const healthy = {
    win32: windowsLines("41 5", "42 absent", `${self} 6`).stdout,
    darwin: psRow(41, 1_700_000_001, "S") + selfRow,
  };
  for (const platform of ["win32", "darwin"] as const) {
    const result = await census(
      [41, 42],
      runnerDeps(platform, () => ({
        stdout: [healthy[platform], "x".repeat(70_000)],
      })),
    );
    assert.deepEqual(
      result,
      {
        scope,
        complete: false,
        members: [],
        errors: unresolved(41, 42),
      },
      platform,
    );
  }
});

const hostReporting =
  (values: Record<string, string>) =>
  (name: string): string | undefined =>
    values[name];

test("census PowerShell child environment is the three entries when the host reports nothing", () => {
  assert.deepEqual(
    windowsCensusEnvironment("C:\\Windows\\System32", () => undefined),
    [
      "SYSTEMROOT=C:\\Windows",
      "WINDIR=C:\\Windows",
      "PATH=C:\\Windows\\System32",
    ],
  );
});

test("census PowerShell child environment appends PSModuleAnalysisCachePath when the host reports PSMODULEANALYSISCACHEPATH", () => {
  assert.deepEqual(
    windowsCensusEnvironment(
      "C:\\Windows\\System32",
      hostReporting({ PSMODULEANALYSISCACHEPATH: "C:\\cache\\analysis" }),
    ),
    [
      "SYSTEMROOT=C:\\Windows",
      "WINDIR=C:\\Windows",
      "PATH=C:\\Windows\\System32",
      "PSModuleAnalysisCachePath=C:\\cache\\analysis",
    ],
  );
});

test("a Windows query hands the injected host's cache path to the run", async () => {
  const windows: DarwinPsRequest[] = [];
  const answered = await census([41, 42], {
    ...runnerDeps(
      "win32",
      (request) =>
        windowsLines(...scriptPids(request).map((pid) => `${pid} 5`)),
      windows,
    ),
    host: hostReporting({ PSMODULEANALYSISCACHEPATH: "C:\\cache\\analysis" }),
  });
  assert.equal(answered.complete, true);
  assert.equal(windows.length, 1, "more than one launch");
  assert.deepEqual(windows[0]!.env, [
    "SYSTEMROOT=C:\\Windows",
    "WINDIR=C:\\Windows",
    "PATH=C:\\Windows\\System32",
    "PSModuleAnalysisCachePath=C:\\cache\\analysis",
  ]);
});

test("negative: only the requested pids are read", async () => {
  const expected = [self, 41, 42];
  const sorted = (values: number[]) => [...values].sort((a, b) => a - b);

  const seen: number[] = [];
  await census([41, 42], linuxDeps({}, seen));
  assert.deepEqual(
    sorted([...new Set(seen)]),
    expected,
    "read outside the request",
  );

  const windows: DarwinPsRequest[] = [];
  const answered = await census(
    [41, 42],
    runnerDeps(
      "win32",
      (request) =>
        windowsLines(...scriptPids(request).map((pid) => `${pid} 5`)),
      windows,
    ),
  );
  assert.equal(answered.complete, true);
  assert.equal(windows.length, 1, "more than one launch");
  const request = windows[0]!;
  assert.equal(
    request.command,
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  );
  assert.deepEqual(request.args.slice(0, 4), [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-EncodedCommand",
  ]);
  assert.equal(request.args.length, 5);
  assert.deepEqual(request.env, [
    "SYSTEMROOT=C:\\Windows",
    "WINDIR=C:\\Windows",
    "PATH=C:\\Windows\\System32",
  ]);
  const script = decodeScript(request);
  const queries = script.match(/Get-Process[^\r\n]*/g) ?? [];
  assert.ok(queries.length > 0, "no process query in the script");
  for (const query of queries)
    assert.match(query, /^Get-Process -Id \$id\b/, "read outside the request");
  assert.doesNotMatch(
    script,
    /Get-CimInstance|Get-WmiObject|tasklist|GetProcesses/i,
    "read outside the request",
  );
  assert.deepEqual(
    sorted(scriptPids(request)),
    expected,
    "read outside the request",
  );

  const darwin: DarwinPsRequest[] = [];
  const listed = await census(
    [41, 42],
    runnerDeps(
      "darwin",
      () => ({
        stdout: psRow(41, 1_700_000_001, "S") + selfRow,
      }),
      darwin,
    ),
  );
  assert.equal(listed.complete, true);
  assert.equal(darwin.length, 1, "more than one launch");
  const ps = darwin[0]!;
  assert.equal(ps.command, "/bin/ps");
  assert.deepEqual(
    ps.args,
    ["-p", "41,42,7", "-o", "pid=", "-o", "lstart=", "-o", "stat="],
    "read outside the request",
  );
  assert.deepEqual(ps.env.slice(-3), [
    "LC_ALL=C",
    "TZ=UTC",
    "COMMAND_MODE=unix2003",
  ]);
  for (const name of ["LC_ALL=", "TZ=", "COMMAND_MODE="])
    assert.equal(
      ps.env.filter((entry) => entry.startsWith(name)).length,
      1,
      name,
    );
});

test("negative: invalid requests perform no read", async () => {
  const seen: unknown[] = [];
  const deps = (platform: NodeJS.Platform): CensusDeps => ({
    platform,
    self,
    readStat(pid) {
      seen.push(pid);
      return statLine(pid, "node", "S", "1");
    },
    systemDirectory() {
      seen.push("system");
      return "C:\\Windows\\System32";
    },
    async run(request) {
      seen.push(request);
      return {};
    },
  });
  const requests: [unknown, unknown][] = [
    [[0], { scope, deadlineMs: far() }],
    [[-1], { scope, deadlineMs: far() }],
    [[1.5], { scope, deadlineMs: far() }],
    [[2 ** 53], { scope, deadlineMs: far() }],
    [[41, "42"], { scope, deadlineMs: far() }],
    [[41, 42, 41], { scope, deadlineMs: far() }],
    [[41], { scope: "", deadlineMs: far() }],
    [[41], { scope: 5, deadlineMs: far() }],
    [[41], { scope, deadlineMs: Infinity }],
    [[41], { scope, deadlineMs: NaN }],
    [[41], { scope, deadlineMs: "5" }],
    [[], { scope, deadlineMs: NaN }],
    ["41", { scope, deadlineMs: far() }],
    [[41], null],
  ];
  for (const platform of ["linux", "win32", "darwin"] as const)
    for (const [pids, options] of requests) {
      const result = await recordedPidCensus(
        pids as number[],
        options as { scope: string; deadlineMs: number },
        deps(platform),
      );
      assert.equal(result.complete, false, JSON.stringify([pids, options]));
      assert.deepEqual(result.members, []);
      assert.deepEqual(result.errors, ["invalid census request"]);
    }
  assert.deepEqual(seen, [], "an invalid request reached a reader");
});

test("negative: an expired deadline starts nothing", async () => {
  const seen: unknown[] = [];
  for (const platform of ["linux", "win32", "darwin"] as const) {
    const result = await recordedPidCensus(
      [41, 42],
      { scope, deadlineMs: performance.now() - 1 },
      {
        platform,
        self,
        readStat(pid) {
          seen.push(pid);
          return statLine(pid, "node", "S", "1");
        },
        systemDirectory() {
          seen.push("system");
          return "C:\\Windows\\System32";
        },
        async run(request) {
          seen.push(request);
          return {};
        },
      },
    );
    assert.deepEqual(
      result,
      {
        scope,
        complete: false,
        members: [],
        errors: ["census deadline expired"],
      },
      platform,
    );
  }
  assert.deepEqual(seen, [], "an expired request reached a reader");
});

test("negative: a runner that outlives the deadline is ended by its own handle", async () => {
  for (const platform of ["win32", "darwin"] as const) {
    const kills: string[] = [];
    let destroyed = 0;
    let spawned = 0;
    const pipe = {
      on() {
        return pipe;
      },
      destroy() {
        destroyed++;
        return pipe;
      },
    } as unknown as NonNullable<PsChild["stdout"]>;
    const child: PsChild = {
      pid: 2_000_000_000,
      stdout: pipe,
      stderr: pipe,
      on() {},
      kill(signal) {
        kills.push(signal);
        return true;
      },
    };
    const runtime: PsRuntime = {
      now: () => performance.now(),
      spawn() {
        spawned++;
        return child;
      },
      schedule(callback, milliseconds) {
        const timer = setTimeout(callback, milliseconds);
        return () => clearTimeout(timer);
      },
    };
    const signaled: unknown[][] = [];
    const realKill = process.kill;
    process.kill = ((...args: unknown[]) => {
      signaled.push(args);
      return true;
    }) as typeof process.kill;
    let result: Awaited<ReturnType<typeof recordedPidCensus>>;
    let settledAt: number;
    const deadlineMs = performance.now() + 200;
    try {
      result = await recordedPidCensus(
        [41, 42],
        { scope, deadlineMs },
        {
          platform,
          self,
          systemDirectory: () => "C:\\Windows\\System32",
          run: createDarwinPsRunner(runtime),
        },
      );
      settledAt = performance.now();
    } finally {
      process.kill = realKill;
    }
    assert.deepEqual(
      result,
      {
        scope,
        complete: false,
        members: [],
        errors: ["census deadline expired"],
      },
      platform,
    );
    assert.equal(spawned, 1);
    assert.ok(settledAt >= deadlineMs, "settled before the deadline");
    assert.ok(
      settledAt <= deadlineMs + 1000,
      `settled ${settledAt - deadlineMs} ms after the deadline`,
    );
    assert.deepEqual(kills, ["SIGKILL"], "the owned child handle");
    assert.equal(destroyed, 2, "both pipes are closed");
    assert.deepEqual(signaled, [], "a pid was signaled");
  }
});

test("negative: a pid without an output line is unresolved", async () => {
  const result = await census(
    [41, 42],
    runnerDeps("win32", () => windowsLines("41 5", `${self} 6`)),
  );
  assert.deepEqual(result, {
    scope,
    complete: false,
    members: [{ pid: 41, creationTime: "5", state: "live" }],
    errors: unresolved(42),
  });
});

test("negative: a failed pid line is unresolved", async () => {
  const result = await census(
    [41, 42],
    runnerDeps("win32", () => windowsLines("41 5", "42 failed", `${self} 6`)),
  );
  assert.deepEqual(result, {
    scope,
    complete: false,
    members: [{ pid: 41, creationTime: "5", state: "live" }],
    errors: unresolved(42),
  });
});

test("negative: a repeated or out-of-range pid line is unresolved", async () => {
  for (const [lines, why] of [
    [["41 5", "42 9", "42 absent", `${self} 6`], "two lines for one pid"],
    [["41 5", "42 absent", "42 absent", `${self} 6`], "two absent lines"],
    [["41 5", "42 18446744073709551616", `${self} 6`], "stamp over 64 bits"],
  ] as const) {
    const result = await census(
      [41, 42],
      runnerDeps("win32", () => windowsLines(...lines)),
    );
    assert.deepEqual(
      result,
      {
        scope,
        complete: false,
        members: [{ pid: 41, creationTime: "5", state: "live" }],
        errors: unresolved(42),
      },
      why,
    );
  }
});

test("negative: output that cannot be attributed resolves no pid", async () => {
  for (const [stdout, why] of [
    [
      windowsLines("41 5", "42 absent", `${self} 6`, "43 7").stdout,
      "unknown pid",
    ],
    [windowsLines("41 5", "42 absent", `${self} 6`, "warning").stdout, "text"],
    [windowsLines("41 05", "42 absent", `${self} 6`).stdout, "leading zero"],
    [windowsLines("41 -5", "42 absent", `${self} 6`).stdout, "negative stamp"],
    [windowsLines("41  5", "42 absent", `${self} 6`).stdout, "two spaces"],
    [windowsLines("41 5", "", "42 absent", `${self} 6`).stdout, "blank line"],
    [windowsLines("041 5", "42 absent", `${self} 6`).stdout, "padded pid"],
    [`41 5\r\n42 absent\r\n${self} 6`, "unterminated last line"],
    ["x".repeat(70_000), "output over the cap"],
  ] as const) {
    const result = await census(
      [41, 42],
      runnerDeps("win32", () => ({ stdout })),
    );
    assert.deepEqual(
      result,
      {
        scope,
        complete: false,
        members: [],
        errors: unresolved(41, 42),
      },
      why,
    );
  }
});

// Each last line still parses whether it is kept whole or shortened by its
// terminator's length, so only the terminator check refuses it.
test("negative: an unterminated last line resolves no pid", async () => {
  for (const [platform, stdout] of [
    ["win32", `41 5\r\n42 absent\r\n${self} 600`],
    ["darwin", psRow(41, 1_762_800_000, "S") + selfRow.slice(0, -1)],
  ] as const) {
    const result = await census(
      [41, 42],
      runnerDeps(platform, () => ({ stdout })),
    );
    assert.deepEqual(
      result,
      { scope, complete: false, members: [], errors: unresolved(41, 42) },
      platform,
    );
  }
});

test("negative: a pid beyond the native range is unresolved, not absent", async () => {
  const calls: DarwinPsRequest[] = [];
  const result = await census(
    [41, 2147483648],
    runnerDeps(
      "win32",
      (request) =>
        windowsLines(
          ...scriptPids(request).map((pid) =>
            pid === 41 || pid === self ? `${pid} 5` : `${pid} absent`,
          ),
        ),
      calls,
    ),
  );
  assert.deepEqual(result, {
    scope,
    complete: false,
    members: [{ pid: 41, creationTime: "5", state: "live" }],
    errors: unresolved(2147483648),
  });
  assert.deepEqual(scriptPids(calls[0]!), [41, self]);
});

test("negative: an unresolved own pid resolves nothing", async () => {
  const none = {
    scope,
    complete: false,
    members: [],
    errors: unresolved(41, 42),
  };
  const live = statLine(41, "node", "S", "5");
  for (const [own, why] of [
    [errno("ENOENT"), "missing"],
    [errno("EACCES"), "unreadable"],
    [statLine(self, "node", "Z", "900"), "zombie"],
    [statLine(self, "node", "X", "900"), "dead"],
  ] as const)
    assert.deepEqual(
      await census([41, 42], linuxDeps({ [self]: own, 41: live })),
      none,
      `linux ${why}`,
    );
  for (const [lines, why] of [
    [["41 5", "42 absent", `${self} absent`], "absent"],
    [["41 5", "42 absent", `${self} failed`], "failed"],
    [["41 5", "42 absent"], "missing"],
  ] as const)
    assert.deepEqual(
      await census(
        [41, 42],
        runnerDeps("win32", () => windowsLines(...lines)),
      ),
      none,
      `windows ${why}`,
    );
  for (const [stdout, why] of [
    [psRow(41, 1_700_000_001, "S"), "missing"],
    [psRow(41, 1_700_000_001, "S") + psRow(self, 1_700_000_000, "Z"), "zombie"],
    ["", "empty"],
  ] as const)
    assert.deepEqual(
      await census(
        [41, 42],
        runnerDeps("darwin", () => ({ stdout })),
      ),
      none,
      `macos ${why}`,
    );
  assert.deepEqual(
    await census([41, 42], { ...linuxDeps({ 41: live }), self: 0 }),
    none,
    "invalid own pid",
  );
});

test("negative: a ps failure is not absence", async () => {
  const none = {
    scope,
    complete: false,
    members: [],
    errors: unresolved(41, 42),
  };
  const healthy = psRow(41, 1_700_000_001, "S") + selfRow;
  for (const [reply, why] of [
    [{ error: exitOne }, "exit status 1 with empty output"],
    [{ stdout: healthy, error: exitOne }, "exit status 1 with rows"],
    [{ stdout: healthy, stderr: "ps: warning\n" }, "bytes on stderr"],
    [{ stdout: healthy + "x".repeat(70_000) }, "output over the cap"],
  ] as [Reply, string][])
    assert.deepEqual(
      await census(
        [41, 42],
        runnerDeps("darwin", () => reply),
      ),
      none,
      why,
    );
});

test("negative: a ps row that does not parse resolves no pid", async () => {
  const none = {
    scope,
    complete: false,
    members: [],
    errors: unresolved(41, 42),
  };
  for (const [row, why] of [
    ["   41 Sat Jan  1 00:00:00 2000\n", "missing column"],
    ["   43 Sat Jan  1 00:00:00 2000 S\n", "unrequested pid"],
    ["  PID STARTED STAT\n", "header"],
    [psRow(41, 1_700_000_001, "S") + psRow(41, 1_700_000_001, "S"), "repeat"],
  ] as const)
    assert.deepEqual(
      await census(
        [41, 42],
        runnerDeps("darwin", () => ({ stdout: row + selfRow })),
      ),
      none,
      why,
    );
});

test("negative: a ps state or start time outside the fixed shape is unresolved", async () => {
  for (const [row, why] of [
    ["   41 Sat Jan  1 00:00:00 2000 X\n", "unknown state"],
    ["   41 Sat Jan  1 00:00:00 2000 s\n", "lowercase state"],
    ["   41 Sun Jan  1 00:00:00 2000 S\n", "weekday disagrees"],
    ["   41 Sat Feb 30 00:00:00 2000 S\n", "no such day"],
    ["   41 Sat Jan 01 00:00:00 2000 S\n", "padded day"],
    ["   41 Sat Jan  1 24:00:00 2000 S\n", "no such hour"],
    ["   41 Sat Jan  1 0:00:00 2000 S\n", "short hour"],
    ["   41 Sat Jan  1 00:00:00 00 S\n", "short year"],
    ["   41 Sa. Jan  1 00:00:00 2000 S\n", "other locale"],
    ["   41 Sat 1 Jan 00:00:00 2000 S\n", "other order"],
  ] as const) {
    const result = await census(
      [41, 42],
      runnerDeps("darwin", () => ({
        stdout: row + psRow(42, 1_700_000_002, "R+") + selfRow,
      })),
    );
    assert.deepEqual(
      result,
      {
        scope,
        complete: false,
        members: [{ pid: 42, creationTime: "1700000002", state: "live" }],
        errors: unresolved(41),
      },
      why,
    );
  }
});

test("negative: a thrown reader or runner is reported, not thrown", async () => {
  const none = {
    scope,
    complete: false,
    members: [],
    errors: unresolved(41, 42),
  };
  const thrown = await census(
    [41, 42],
    linuxDeps({
      41: () => {
        throw "not an error";
      },
      42: () => {
        throw null;
      },
    }),
  );
  assert.deepEqual(thrown, none, "reader throws a non-errno value");
  for (const platform of ["win32", "darwin"] as const) {
    assert.deepEqual(
      await census([41, 42], {
        ...runnerDeps(platform, () => ({})),
        run: () => Promise.reject(new Error("rejected")),
      }),
      none,
      `${platform} runner rejects`,
    );
    assert.deepEqual(
      await census([41, 42], {
        ...runnerDeps(platform, () => ({})),
        run() {
          throw "thrown";
        },
      }),
      none,
      `${platform} runner throws`,
    );
    assert.deepEqual(
      await census([41, 42], {
        ...runnerDeps(platform, () => ({})),
        run: (() => Promise.resolve(undefined)) as unknown as NonNullable<
          CensusDeps["run"]
        >,
      }),
      none,
      `${platform} runner returns nothing`,
    );
  }
  const calls: DarwinPsRequest[] = [];
  assert.deepEqual(
    await census([41, 42], {
      ...runnerDeps("win32", () => ({}), calls),
      systemDirectory() {
        throw new Error("native Windows API required");
      },
    }),
    none,
    "system directory throws",
  );
  assert.deepEqual(calls, [], "a launch followed a failed directory lookup");
});

test("negative: no raw system text reaches the errors", async () => {
  const secret = "C:\\Users\\someone\\secret EACCES /proc/42/stat";
  const results = [
    await census([41], linuxDeps({ 41: errno(secret) })),
    await census(
      [41],
      runnerDeps("win32", () => ({ stdout: secret, error: new Error(secret) })),
    ),
    await census(
      [41],
      runnerDeps("darwin", () => ({ stdout: secret, stderr: secret })),
    ),
  ];
  for (const result of results) assert.deepEqual(result.errors, unresolved(41));
});

test("negative: the module signals nothing but its own child", () => {
  const source = readFileSync(
    fileURLToPath(new URL("./census.ts", import.meta.url)),
    "utf8",
  );
  for (const banned of [
    "process.kill",
    "taskkill",
    "Stop-Process",
    'readdirSync("/proc")',
    "readdir",
    "opendir",
    ".kill(",
    "Get-CimInstance",
    "Get-WmiObject",
  ])
    assert.ok(!source.includes(banned), `census source contains ${banned}`);
});

test(
  "default Windows census uses in-process koffi without spawning PowerShell",
  { skip: process.platform !== "win32" },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentics-census-zero-spawn-"));
    const trace = join(dir, "spawns.jsonl");
    const preload = join(dir, "observe.cjs");
    const probe = join(dir, "probe.mjs");
    try {
      writeFileSync(
        preload,
        `const fs = require("node:fs");
const cp = require("node:child_process");
for (const name of ["spawn", "spawnSync"]) {
  const original = cp[name];
  cp[name] = function (command, ...args) {
    fs.appendFileSync(${JSON.stringify(trace)}, JSON.stringify(String(command)) + "\\n");
    return original.call(this, command, ...args);
  };
}
require("node:module").syncBuiltinESMExports();`,
      );
      writeFileSync(
        probe,
        `import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { recordedPidCensus } from ${JSON.stringify(new URL("./census.ts", import.meta.url).href)};
const got = await recordedPidCensus([process.pid], {
  scope: "zero-spawn",
  deadlineMs: performance.now() + 30_000,
});
assert.equal(got.complete, true);
assert.deepEqual(got.errors, []);
assert.equal(got.members.length, 1);
assert.equal(got.members[0].pid, process.pid);
assert.equal(got.members[0].state, "live");`,
      );
      const child = spawn(process.execPath, ["--require", preload, probe], {
        stdio: "pipe",
        windowsHide: true,
      });
      const stderr: Buffer[] = [];
      child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
      const code = await new Promise<number | null>((resolve) =>
        child.once("exit", (status) => resolve(status)),
      );
      assert.equal(code, 0, Buffer.concat(stderr).toString("utf8"));
      let commands: string[] = [];
      try {
        commands = readFileSync(trace, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as string);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      assert.deepEqual(commands, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

// ---------------------------------------------------------------- macOS native proc_pidinfo

type DarwinNativeEntry =
  | {
      readonly kind: "info";
      readonly status: number;
      readonly tvsec: bigint;
      readonly tvusec: bigint;
      readonly reportedPid?: number;
      readonly ret?: number;
    }
  | {
      readonly kind: "error";
      readonly ret?: number;
      readonly errno?: number;
    };

function darwinNativeDeps(
  table: Record<number, DarwinNativeEntry>,
  seen: number[] = [],
  runCalls: DarwinPsRequest[] = [],
): CensusDeps {
  const all: Record<number, DarwinNativeEntry> = {
    [self]: {
      kind: "info",
      status: 2,
      tvsec: 1_700_000_000n,
      tvusec: 123_456n,
    },
    ...table,
  };
  let lastErrno = 0;
  const ops: DarwinPidInfoOps = {
    procPidInfo(pid, flavor, arg, buffer, bufferSize) {
      assert.equal(flavor, 3);
      assert.equal(arg, 1n);
      assert.equal(bufferSize, 136);
      assert.equal(buffer.length, 136);
      seen.push(pid);
      const entry = all[pid];
      if (!entry) {
        lastErrno = 3; // ESRCH
        return 0;
      }
      if (entry.kind === "error") {
        if (entry.errno !== undefined) lastErrno = entry.errno;
        return entry.ret ?? 0;
      }
      buffer.writeUInt32LE(entry.status, 4);
      buffer.writeUInt32LE(entry.reportedPid ?? pid, 12);
      buffer.writeBigUInt64LE(entry.tvsec, 120);
      buffer.writeBigUInt64LE(entry.tvusec, 128);
      return entry.ret ?? 136;
    },
    errno(value?: number) {
      if (value !== undefined) lastErrno = value;
      return lastErrno;
    },
  };
  return {
    platform: "darwin",
    self,
    darwinNative: () => ops,
    async run(request) {
      runCalls.push(request);
      throw new Error("unexpected /bin/ps fallback");
    },
  };
}

test("macos native: live states, zombie, and ESRCH absent map cleanly without /bin/ps", async () => {
  const seen: number[] = [];
  const runCalls: DarwinPsRequest[] = [];
  const result = await census(
    [41, 42, 43, 44, 45, 46],
    darwinNativeDeps(
      {
        41: { kind: "info", status: 1, tvsec: 1_700_000_001n, tvusec: 123n }, // SIDL
        42: { kind: "info", status: 2, tvsec: 1_700_000_002n, tvusec: 0n }, // SRUN
        43: {
          kind: "info",
          status: 3,
          tvsec: 1_700_000_003n,
          tvusec: 999_999n,
        }, // SSLEEP
        44: { kind: "info", status: 4, tvsec: 1_700_000_004n, tvusec: 42n }, // SSTOP
        45: {
          kind: "info",
          status: 5,
          tvsec: 1_700_000_005n,
          tvusec: 500_000n,
        }, // SZOMB
        // 46 omitted -> ESRCH (3) -> absent
      },
      seen,
      runCalls,
    ),
  );
  assert.deepEqual(result, {
    scope,
    complete: true,
    members: [
      { pid: 41, creationTime: "1700000001000123", state: "live" },
      { pid: 42, creationTime: "1700000002000000", state: "live" },
      { pid: 43, creationTime: "1700000003999999", state: "live" },
      { pid: 44, creationTime: "1700000004000042", state: "live" },
      { pid: 45, creationTime: "1700000005500000", state: "zombie" },
    ],
    errors: [],
  });
  assert.deepEqual(seen, [self, 41, 42, 43, 44, 45, 46]);
  assert.deepEqual(runCalls, []);
});

test("negative: macos native EPERM, bad errno, short return, pid mismatch, unknown status, and bad tvusec are unresolved", async () => {
  const cases: readonly [DarwinNativeEntry, string][] = [
    [{ kind: "error", ret: 0, errno: 1 }, "EPERM"],
    [{ kind: "error", ret: 0, errno: 0 }, "zero errno"],
    [{ kind: "error", ret: 0, errno: 22 }, "EINVAL"],
    [
      { kind: "info", status: 2, tvsec: 1_700_000_001n, tvusec: 0n, ret: 135 },
      "short struct size",
    ],
    [{ kind: "error", ret: -1, errno: 3 }, "negative return with ESRCH"],
    [
      {
        kind: "info",
        status: 2,
        tvsec: 1_700_000_001n,
        tvusec: 0n,
        reportedPid: 99,
      },
      "pbi_pid mismatch",
    ],
    [
      { kind: "info", status: 0, tvsec: 1_700_000_001n, tvusec: 0n },
      "status 0",
    ],
    [
      { kind: "info", status: 6, tvsec: 1_700_000_001n, tvusec: 0n },
      "status 6",
    ],
    [
      { kind: "info", status: 2, tvsec: 1_700_000_001n, tvusec: 1_000_000n },
      "tvusec >= 1_000_000",
    ],
  ];
  for (const [entry, why] of cases) {
    const result = await census(
      [41, 42],
      darwinNativeDeps({
        41: entry,
        42: { kind: "info", status: 2, tvsec: 1_700_000_002n, tvusec: 5n },
      }),
    );
    assert.deepEqual(
      result,
      {
        scope,
        complete: false,
        members: [{ pid: 42, creationTime: "1700000002000005", state: "live" }],
        errors: unresolved(41),
      },
      why,
    );
  }

  // A pid above nativePidMax is never passed to proc_pidinfo and stays unresolved.
  const seen: number[] = [];
  const overMax = await census(
    [41, 2147483648],
    darwinNativeDeps(
      { 41: { kind: "info", status: 2, tvsec: 1_700_000_001n, tvusec: 1n } },
      seen,
    ),
  );
  assert.deepEqual(overMax, {
    scope,
    complete: false,
    members: [{ pid: 41, creationTime: "1700000001000001", state: "live" }],
    errors: unresolved(2147483648),
  });
  assert.deepEqual(seen, [self, 41]);
});

test("negative: macos native clears errno before each pid so stale ESRCH never masks a failure", async () => {
  const result = await census(
    [41, 42],
    darwinNativeDeps({
      // 41 is absent (sets errno = ESRCH = 3).
      // 42 returns 0 without updating errno; without clearing errno to 0 before
      // each proc_pidinfo call, stale ESRCH would misreport 42 as absent.
      42: { kind: "error", ret: 0 },
    }),
  );
  assert.deepEqual(result, {
    scope,
    complete: false,
    members: [],
    errors: unresolved(42),
  });
});

test("negative: macos native unresolved self control resolves nothing", async () => {
  const cases: readonly [DarwinNativeEntry, string][] = [
    [{ kind: "error", ret: 0, errno: 3 }, "self ESRCH"],
    [{ kind: "error", ret: 0, errno: 1 }, "self EPERM"],
    [
      { kind: "info", status: 5, tvsec: 1_700_000_000n, tvusec: 0n },
      "self zombie",
    ],
    [
      {
        kind: "info",
        status: 2,
        tvsec: 1_700_000_000n,
        tvusec: 0n,
        reportedPid: self + 1,
      },
      "self pid mismatch",
    ],
    [
      { kind: "info", status: 2, tvsec: 1_700_000_000n, tvusec: 0n, ret: 100 },
      "self short struct",
    ],
  ];
  for (const [own, why] of cases) {
    const seen: number[] = [];
    const runCalls: DarwinPsRequest[] = [];
    const result = await census(
      [41, 42],
      darwinNativeDeps(
        {
          [self]: own,
          41: { kind: "info", status: 2, tvsec: 1_700_000_001n, tvusec: 0n },
        },
        seen,
        runCalls,
      ),
    );
    assert.deepEqual(
      result,
      {
        scope,
        complete: false,
        members: [],
        errors: unresolved(41, 42),
      },
      why,
    );
    assert.deepEqual(seen, [self], `${why}: queried targets after failed self`);
    assert.deepEqual(runCalls, [], `${why}: unexpected /bin/ps call`);
  }
});

test("negative: macos native deadline crossed during final target read reports expired", async (t) => {
  let now = 1_000;
  const deadlineMs = 1_100;
  t.mock.method(performance, "now", () => now);
  const seen: number[] = [];
  const baseDeps = darwinNativeDeps(
    {
      [self]: { kind: "info", status: 2, tvsec: 1_700_000_000n, tvusec: 0n },
      41: { kind: "info", status: 2, tvsec: 1_700_000_001n, tvusec: 0n },
    },
    seen,
  );
  const baseOps = baseDeps.darwinNative!()!;
  const result = await recordedPidCensus(
    [41],
    { scope, deadlineMs },
    {
      ...baseDeps,
      darwinNative: () => ({
        errno: baseOps.errno,
        procPidInfo(pid, flavor, arg, buffer, buffersize) {
          const ret = baseOps.procPidInfo(pid, flavor, arg, buffer, buffersize);
          if (pid === 41) now = deadlineMs;
          return ret;
        },
      }),
    },
  );
  assert.deepEqual(seen, [self, 41]);
  assert.deepEqual(result, {
    scope,
    complete: false,
    members: [],
    errors: ["census deadline expired"],
  });
});

test("macos native falls back to /bin/ps when native loader is unavailable or throws", async () => {
  for (const [darwinNative, why] of [
    [() => undefined, "returns undefined"],
    [
      () => {
        throw new Error("koffi pin mismatch");
      },
      "throws",
    ],
  ] as const) {
    const calls: DarwinPsRequest[] = [];
    const result = await census([41, 42], {
      ...runnerDeps(
        "darwin",
        () => ({ stdout: psRow(41, 1_700_000_001, "S") + selfRow }),
        calls,
      ),
      darwinNative,
    });
    assert.deepEqual(
      result,
      {
        scope,
        complete: true,
        members: [{ pid: 41, creationTime: "1700000001", state: "live" }],
        errors: [],
      },
      why,
    );
    assert.equal(calls.length, 1, why);
  }
});

test(
  "default macOS census uses in-process koffi without spawning /bin/ps",
  { skip: process.platform !== "darwin" },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentics-census-darwin-nospawn-"));
    const trace = join(dir, "spawns.jsonl");
    const preload = join(dir, "observe.cjs");
    const probe = join(dir, "probe.mjs");
    try {
      writeFileSync(
        preload,
        `const fs = require("node:fs");
const cp = require("node:child_process");
for (const name of ["spawn", "spawnSync"]) {
  const original = cp[name];
  cp[name] = function (command, ...args) {
    fs.appendFileSync(${JSON.stringify(trace)}, JSON.stringify(String(command)) + "\\n");
    return original.call(this, command, ...args);
  };
}
require("node:module").syncBuiltinESMExports();`,
      );
      writeFileSync(
        probe,
        `import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { recordedPidCensus } from ${JSON.stringify(new URL("./census.ts", import.meta.url).href)};
const got = await recordedPidCensus([process.pid], {
  scope: "zero-spawn-darwin",
  deadlineMs: performance.now() + 30_000,
});
assert.equal(got.complete, true);
assert.deepEqual(got.errors, []);
assert.equal(got.members.length, 1);
assert.equal(got.members[0].pid, process.pid);
assert.equal(got.members[0].state, "live");
assert.ok(BigInt(got.members[0].creationTime) > 1_000_000_000_000_000n);`,
      );
      const child = spawn(process.execPath, ["--require", preload, probe], {
        stdio: "pipe",
      });
      const stderr: Buffer[] = [];
      child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
      const code = await new Promise<number | null>((resolve) =>
        child.once("exit", (status) => resolve(status)),
      );
      assert.equal(code, 0, Buffer.concat(stderr).toString("utf8"));
      let commands: string[] = [];
      try {
        commands = readFileSync(trace, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as string);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      assert.deepEqual(commands, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "macos live: proc_pidinfo observes live, unreaped zombie with same stamp, then absent after reap",
  { skip: process.platform !== "darwin" || process.arch !== "arm64" },
  async () => {
    const dir = mkdtempSync(join(realpathSync(tmpdir()), "agentics-zombie-"));
    const stdout = openSync(join(dir, "stdout"), "w+");
    const stderr = openSync(join(dir, "stderr"), "w+");
    let child: Awaited<ReturnType<typeof posixAdapter.launch>> | undefined;
    try {
      child = await posixAdapter.launch(
        {
          command: process.execPath,
          args: ["-e", "setTimeout(() => {}, 60000)"],
          cwd: dir,
          env: {},
          cleanupTimeoutMs: 5_000,
          stdout: { file: stdout },
          stderr: { file: stderr },
        },
        { stdout, stderr },
      );
      const live = await recordedPidCensus([child.pid], {
        scope,
        deadlineMs: far(),
      });
      assert.equal(live.complete, true);
      assert.deepEqual(live.errors, []);
      assert.equal(live.members.length, 1);
      assert.equal(live.members[0]!.pid, child.pid);
      assert.equal(live.members[0]!.state, "live");

      process.kill(child.pid, "SIGTERM");
      await child.exit;
      const zombie = await recordedPidCensus([child.pid], {
        scope,
        deadlineMs: far(),
      });
      assert.equal(zombie.complete, true);
      assert.deepEqual(zombie.errors, []);
      assert.deepEqual(zombie.members, [
        {
          pid: child.pid,
          creationTime: live.members[0]!.creationTime,
          state: "zombie",
        },
      ]);

      await child.killTree({
        naturalExit: true,
        deadlineMs: performance.now() + 5_000,
      });
      const reaped = await recordedPidCensus([child.pid], {
        scope,
        deadlineMs: far(),
      });
      assert.deepEqual(reaped, {
        scope,
        complete: true,
        members: [],
        errors: [],
      });
    } finally {
      if (child) {
        try {
          await child.killTree();
        } catch {
          // Best-effort cleanup if an assertion failed before reap.
        }
      }
      closeSync(stdout);
      closeSync(stderr);
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "negative: macos live EPERM pid is unresolved, not absent",
  { skip: process.platform !== "darwin" || process.getuid?.() === 0 },
  async () => {
    const result = await recordedPidCensus([1], {
      scope,
      deadlineMs: far(),
    });
    assert.deepEqual(result, {
      scope,
      complete: false,
      members: [],
      errors: unresolved(1),
    });
  },
);
