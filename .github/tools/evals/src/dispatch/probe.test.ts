import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import test, { after, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  installShims,
  mergeShimEnv,
  type InstalledShims,
} from "../compare/shims/install.ts";
import { readShimRecords } from "../compare/shims/records.ts";
import {
  findSurvivors,
  killRecorded,
  type SurvivorInstance,
} from "../compare/shims/survivors.ts";
import { ownerUnavailable } from "../compare/testing/owner.ts";
import type { ManagedResult, ManagedSpec } from "../process/index.ts";
import { providerEnv } from "../provider/environment.ts";
import {
  copilotVersionMatches,
  probeCopilotVersion,
  versionProbeTimeout,
  type ProbeOperations,
} from "./probe.ts";

const windows = process.platform === "win32";
const versionLine = "GitHub Copilot CLI 1.0.83.";
const notFound = `find copilot: exec: "copilot": executable file not found in ${
  windows ? "%PATH%" : "$PATH"
}`;

const root = realpathSync(mkdtempSync(join(tmpdir(), "agentics-probe-")));
after(() => rmSync(root, { recursive: true, force: true }));

const placeholder = "fixture";
const otherVendorNames = [
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "PROBE_TEST_UNLISTED",
];
const copilotNames = ["COPILOT_GITHUB_TOKEN", "COPILOT_HOME"];

// The parent's own credentials never enter a shim: only launch essentials are
// copied, and every vendor value is a placeholder.
function baseEnv(): Record<string, string> {
  const base: Record<string, string> = {};
  for (const name of [
    "PATH",
    "SYSTEMROOT",
    "WINDIR",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
  ]) {
    const found = Object.entries(process.env).find(
      ([key, value]) =>
        value !== undefined && (windows ? key.toUpperCase() : key) === name,
    );
    if (found) base[name] = found[1]!;
  }
  for (const name of [...otherVendorNames, ...copilotNames])
    base[name] = placeholder;
  return base;
}

let installation: Promise<InstalledShims> | undefined;
// Windows compiles the wrapper once per install directory.
function shims(): Promise<InstalledShims> {
  return (installation ??= installShims(join(root, "install"), {
    lanes: ["copilot"],
    env: baseEnv(),
  }));
}

function alive(pid: number): boolean {
  if (process.platform === "linux") {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const state = stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[0];
      return state !== "Z" && state !== "X";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function recordedPids(recordDir: string): number[] {
  const pids = new Set<number>();
  for (const name of readdirSync(recordDir)) {
    const sidecar = /^(?:shim|descendant)-([1-9]\d*)\.(?:hb|pid)$/.exec(name);
    if (sidecar) pids.add(Number(sidecar[1]));
  }
  try {
    for (const { value } of readShimRecords(recordDir)) pids.add(value.pid);
  } catch {
    // A half-written record still leaves the pid in its sidecar name.
  }
  return [...pids];
}

interface ShimCase {
  env: Record<string, string | undefined>;
  recordDir: string;
  /** A promise the cleanup waits for after the release, so none dangles. */
  track(pending: Promise<unknown>): void;
}

type Response =
  | { mode: "raw"; stdout?: string; stderr?: string }
  | { mode: "sleep"; ms: number; descendant?: boolean };

async function withShim(
  t: TestContext,
  setup: {
    version?: string;
    script?: Response;
    responder?: string;
  },
  body: (shim: ShimCase) => Promise<void>,
): Promise<void> {
  const installed = await shims();
  const dir = mkdtempSync(join(root, "case-"));
  const recordDir = join(dir, "records");
  const cwd = join(dir, "cwd");
  mkdirSync(recordDir);
  mkdirSync(cwd);
  const extra: Record<string, string> = { AGENTICS_EVAL_SHIM_DIR: recordDir };
  if (setup.version !== undefined)
    extra.AGENTICS_EVAL_SHIM_COPILOT_VERSION = setup.version;
  if (setup.script) {
    extra.AGENTICS_EVAL_SHIM_SCRIPT = join(dir, "script.json");
    writeFileSync(
      extra.AGENTICS_EVAL_SHIM_SCRIPT,
      JSON.stringify({ rules: [{ match: "", responses: [setup.script] }] }),
    );
  }
  if (setup.responder !== undefined) {
    extra.AGENTICS_EVAL_SHIM_RESPONDER = join(dir, "responder.mjs");
    writeFileSync(extra.AGENTICS_EVAL_SHIM_RESPONDER, setup.responder);
  }
  const tracked: Promise<unknown>[] = [];
  // The probe launches in the parent's directory and the shim hashes every
  // file below it, so the cases run from an empty directory.
  const previous = process.cwd();
  process.chdir(cwd);
  let failure: unknown;
  let failed = false;
  try {
    await body({
      env: mergeShimEnv(installed.env, extra),
      recordDir,
      track: (pending) => tracked.push(pending),
    });
  } catch (error) {
    failed = true;
    failure = error;
  }
  process.chdir(previous);
  const outlived: number[] = [];
  try {
    await killRecorded(recordDir);
    const pids = recordedPids(recordDir);
    const until = performance.now() + 3000;
    while (pids.some(alive) && performance.now() < until) await delay(50);
    for (const pid of pids) {
      if (!alive(pid)) continue;
      outlived.push(pid);
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It exited between the check and the signal.
      }
    }
    const settle = new AbortController();
    await Promise.race([
      Promise.allSettled(tracked),
      delay(10000, undefined, { signal: settle.signal }).catch(() => {}),
    ]);
    settle.abort();
    if (outlived.length)
      t.diagnostic(`ended by pid after the release: ${outlived.join(", ")}`);
    assert.deepEqual(
      pids.filter(alive),
      [],
      "recorded pids survived the cleanup",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (failed) throw failure;
  assert.deepEqual(outlived, [], "recorded pids outlived the release");
}

async function rejection(pending: Promise<unknown>): Promise<Error> {
  try {
    await pending;
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }
  return assert.fail("probe resolved");
}

function managedResult(overrides: Partial<ManagedResult> = {}): ManagedResult {
  return {
    exitCode: 0,
    signal: null,
    timedOut: false,
    cancelled: false,
    stopped: false,
    outputLimit: false,
    pipeTimeout: false,
    cleanupTimedOut: false,
    errors: [],
    captured: {
      stdout: Buffer.from(`${versionLine}\n`),
      stderr: Buffer.alloc(0),
    },
    launcherPid: 4242,
    targetPid: 4243,
    ...overrides,
  };
}

function operations(
  result: ManagedResult | Error,
  seen: ManagedSpec[] = [],
  platform?: NodeJS.Platform,
): ProbeOperations {
  return {
    ...(platform === undefined ? {} : { platform }),
    lookPath: () => "/opt/fixture/copilot",
    runManaged: async (spec) => {
      seen.push(spec);
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

const never = new AbortController().signal;

test("version tokens, copilotVersionMatches, a pin matches a whole token with one trailing dot removed", () => {
  assert.equal(copilotVersionMatches("v 1.0.83.", "1.0.83"), true);
  assert.equal(copilotVersionMatches(versionLine, "1.0.83"), true);
  assert.equal(copilotVersionMatches("1.0.83\t\n", "1.0.83"), true);
  assert.equal(copilotVersionMatches("1.0.83-beta", "1.0.83"), false);
  assert.equal(copilotVersionMatches("1.0.83..", "1.0.83"), false);
  assert.equal(copilotVersionMatches("", "1.0.83"), false);
});

test("negative: a pin that prefixes a longer version, copilotVersionMatches, false", () => {
  assert.equal(copilotVersionMatches("1.0.830", "1.0.83"), false);
  assert.equal(copilotVersionMatches("CLI 1.0.830.", "1.0.83"), false);
});

test("default deadline, versionProbeTimeout, thirty seconds in nanoseconds", () => {
  assert.equal(versionProbeTimeout, 30_000_000_000n);
});

test("injected runner, probeCopilotVersion, hands the managed owner the allowlisted command", async () => {
  const env = { ...baseEnv(), AGENTICS_EVAL_SHIM_DIR: "records" };
  const seen: ManagedSpec[] = [];
  const lookups: unknown[] = [];
  const first = await probeCopilotVersion(env, never, undefined, {
    lookPath: (name, context) => {
      lookups.push([name, context]);
      return "/opt/fixture/copilot";
    },
    runManaged: operations(managedResult(), seen).runManaged,
  });
  assert.equal(first, versionLine);
  assert.deepEqual(lookups, [
    ["copilot", { env, platform: process.platform, cwd: process.cwd() }],
  ]);
  const allowed: Record<string, string> = {};
  for (const entry of providerEnv("copilot", env)) {
    const at = entry.indexOf("=");
    allowed[entry.slice(0, at)] = entry.slice(at + 1);
  }
  for (const name of copilotNames) assert.equal(allowed[name], placeholder);
  assert.equal(allowed.AGENTICS_EVAL_SHIM_DIR, "records");
  assert.deepEqual(seen, [
    {
      command: "/opt/fixture/copilot",
      args: ["--version"],
      cwd: process.cwd(),
      env: allowed,
      stdout: { capture: 65536 },
      stderr: { capture: 65536 },
      timeoutMs: 30000,
      signal: never,
      cleanupTimeoutMs: 1000,
    },
  ]);
  for (const name of [...otherVendorNames, "PWD"])
    assert.equal(name in seen[0]!.env, false, name);
});

test("sub-millisecond deadline, probeCopilotVersion, reaches the owner without rounding to zero", async () => {
  const seen: ManagedSpec[] = [];
  await probeCopilotVersion({}, never, 1n, operations(managedResult(), seen));
  assert.equal(seen[0]!.timeoutMs, 1e-6);
  await probeCopilotVersion(
    {},
    never,
    4_000_000_000n,
    operations(managedResult(), seen),
  );
  assert.equal(seen[1]!.timeoutMs, 4000);
});

test("first line with surrounding spaces and CRLF, probeCopilotVersion, returns it trimmed", async () => {
  const stdout = Buffer.from(`  \t${versionLine} \r\nsecond line\r\n`);
  assert.equal(
    await probeCopilotVersion(
      {},
      never,
      versionProbeTimeout,
      operations(managedResult({ captured: { stdout } })),
    ),
    versionLine,
  );
});

test("negative: runner reports exit 7, probeCopilotVersion, rejects with the wait failure and quoted stderr", async () => {
  const error = await rejection(
    probeCopilotVersion(
      {},
      never,
      versionProbeTimeout,
      operations(
        managedResult({
          exitCode: 7,
          captured: {
            stdout: Buffer.from(`${versionLine}\n`),
            stderr: Buffer.from(' boom "x"\n'),
          },
        }),
      ),
    ),
  );
  assert.equal(
    error.message,
    'copilot --version: managed command wait failed\nexit status 7 (stderr: "boom \\"x\\"")',
  );
});

// Built at run time so no credential-shaped literal sits beside a credential
// name; each value clears the eight-byte redaction floor.
function syntheticCredential(label: string): string {
  return ["synthetic", "probe", label, "value"].join("-");
}

const forwardedCredentials = {
  COPILOT_GITHUB_TOKEN: syntheticCredential("copilot"),
  GH_TOKEN: syntheticCredential("gh"),
  GITHUB_TOKEN: syntheticCredential("github"),
};

test("negative: stderr echoes every forwarded credential, probeCopilotVersion, rejects with the stream redaction markers", async () => {
  const echoed = Object.values(forwardedCredentials).join(" ");
  const error = await rejection(
    probeCopilotVersion(
      { ...baseEnv(), ...forwardedCredentials },
      never,
      versionProbeTimeout,
      operations(
        managedResult({
          exitCode: 7,
          captured: {
            stdout: Buffer.from(`${versionLine}\n`),
            stderr: Buffer.from(`bad credential ${echoed}\n`),
          },
        }),
      ),
    ),
  );
  for (const value of Object.values(forwardedCredentials))
    assert.equal(error.message.includes(value), false, value);
  assert.equal(
    error.message,
    'copilot --version: managed command wait failed\nexit status 7 (stderr: "bad credential [REDACTED:COPILOT_GITHUB_TOKEN] [REDACTED:GH_TOKEN] [REDACTED:GITHUB_TOKEN]")',
  );
});

test("negative: stdout echoes a forwarded credential on the version line, probeCopilotVersion, returns it redacted", async () => {
  const stdout = Buffer.from(
    `${versionLine} ${forwardedCredentials.GH_TOKEN}\n`,
  );
  assert.equal(
    await probeCopilotVersion(
      { ...baseEnv(), ...forwardedCredentials },
      never,
      versionProbeTimeout,
      operations(managedResult({ captured: { stdout } })),
    ),
    `${versionLine} [REDACTED:GH_TOKEN]`,
  );
});

test("credential below the redaction floor, probeCopilotVersion, stays in stderr as the provider streams leave it", async () => {
  const short = ["s", "h", "o", "r", "t"].join("");
  const error = await rejection(
    probeCopilotVersion(
      { ...baseEnv(), GH_TOKEN: short },
      never,
      versionProbeTimeout,
      operations(
        managedResult({
          exitCode: 7,
          captured: { stderr: Buffer.from(`${short} failed\n`) },
        }),
      ),
    ),
  );
  assert.equal(
    error.message,
    `copilot --version: managed command wait failed\nexit status 7 (stderr: "${short} failed")`,
  );
});

test("stderr without a forwarded credential, probeCopilotVersion, quotes it unchanged", async () => {
  const error = await rejection(
    probeCopilotVersion(
      { ...baseEnv(), ...forwardedCredentials },
      never,
      versionProbeTimeout,
      operations(
        managedResult({
          exitCode: 7,
          captured: { stderr: Buffer.from(' boom "x" synthetic-probe\n') },
        }),
      ),
    ),
  );
  assert.equal(
    error.message,
    'copilot --version: managed command wait failed\nexit status 7 (stderr: "boom \\"x\\" synthetic-probe")',
  );
});

test("negative: runner reports only whitespace before the first newline, probeCopilotVersion, printed nothing", async () => {
  for (const text of ["", " \r\n1.0.83\n", "\n1.0.83\n"]) {
    const error = await rejection(
      probeCopilotVersion(
        {},
        never,
        versionProbeTimeout,
        operations(managedResult({ captured: { stdout: Buffer.from(text) } })),
      ),
    );
    assert.equal(error.message, "copilot --version printed nothing");
  }
});

test("negative: runner reports the capture limit with exit 0 and a valid line, probeCopilotVersion, refuses", async () => {
  const error = await rejection(
    probeCopilotVersion(
      {},
      never,
      versionProbeTimeout,
      operations(managedResult({ outputLimit: true })),
    ),
  );
  assert.equal(
    error.message,
    'copilot --version: managed command output limit exceeded (stderr: "")',
  );
});

test("negative: runner reports its deadline, probeCopilotVersion, rejects as a deadline and leaves the caller's signal alone", async () => {
  const caller = new AbortController();
  const error = await rejection(
    probeCopilotVersion(
      {},
      caller.signal,
      versionProbeTimeout,
      operations(
        // The owner also marks a late cancellation; the deadline still leads.
        managedResult({
          timedOut: true,
          cancelled: true,
          exitCode: 1,
          errors: ["late cleanup"],
        }),
      ),
    ),
  );
  assert.equal(
    error.message,
    'copilot --version: context deadline exceeded\nmanaged command wait failed\nexit status 1\nlate cleanup (stderr: "")',
  );
  assert.equal(caller.signal.aborted, false);
});

test("runner reports cancellation, probeCopilotVersion, rejects as cancelled", async () => {
  const error = await rejection(
    probeCopilotVersion(
      {},
      never,
      versionProbeTimeout,
      operations(managedResult({ cancelled: true, exitCode: null })),
    ),
  );
  assert.equal(
    error.message,
    'copilot --version: context canceled (stderr: "")',
  );
});

test("negative: runner reports a signalled leader on linux, probeCopilotVersion, names the signal as Go does", async () => {
  for (const [signal, text] of [
    ["SIGKILL", "killed"],
    ["SIGTERM", "terminated"],
    ["SIGABRT", "aborted"],
  ] as const) {
    const error = await rejection(
      probeCopilotVersion(
        {},
        never,
        versionProbeTimeout,
        operations(
          managedResult({ timedOut: true, exitCode: null, signal }),
          [],
          "linux",
        ),
      ),
    );
    assert.equal(
      error.message,
      `copilot --version: context deadline exceeded\nmanaged command wait failed\nsignal: ${text} (stderr: "")`,
    );
  }
});

test("negative: runner reports the signal of a killed launcher on win32, probeCopilotVersion, prints the exit status Go observes", async () => {
  const error = await rejection(
    probeCopilotVersion(
      {},
      never,
      versionProbeTimeout,
      operations(
        managedResult({ timedOut: true, exitCode: null, signal: "SIGTERM" }),
        [],
        "win32",
      ),
    ),
  );
  assert.equal(
    error.message,
    'copilot --version: context deadline exceeded\nmanaged command wait failed\nexit status 1 (stderr: "")',
  );
});

test("negative: caller aborts with a cause, probeCopilotVersion, names it after the cancelled context", async () => {
  const cases: [unknown, string][] = [
    [
      new Error("interrupt signal received"),
      "context canceled\ninterrupt signal received",
    ],
    [undefined, "context canceled"],
    [
      new DOMException("context deadline exceeded", "TimeoutError"),
      "context deadline exceeded",
    ],
  ];
  for (const [reason, text] of cases) {
    const caller = new AbortController();
    caller.abort(reason);
    const error = await rejection(
      probeCopilotVersion(
        {},
        caller.signal,
        versionProbeTimeout,
        operations(
          managedResult({ cancelled: true, exitCode: null, signal: "SIGTERM" }),
          [],
          "win32",
        ),
      ),
    );
    assert.equal(
      error.message,
      `copilot --version: ${text}\nmanaged command wait failed\nexit status 1 (stderr: "")`,
    );
  }
});

test("probe renders the managed cancellation cause once and keeps a distinct error with the same message", async () => {
  const reason = new Error("interrupted");
  const caller = new AbortController();
  caller.abort(reason);
  const error = await rejection(
    probeCopilotVersion(
      {},
      caller.signal,
      versionProbeTimeout,
      operations(
        managedResult({
          cancelled: true,
          exitCode: 7,
          errorCauses: [reason, new Error("interrupted")],
          errors: ["interrupted", "interrupted"],
        }),
      ),
    ),
  );
  assert.equal(
    error.message,
    'copilot --version: context canceled\ninterrupted\nmanaged command wait failed\nexit status 7\ninterrupted (stderr: "")',
  );
});

const cleanup = new Error("cleanup failed");
for (const { label, reason, timedOut, errorCauses, errors, text } of [
  {
    label: "NaN with deadline precedence",
    reason: NaN,
    timedOut: true,
    errorCauses: [NaN, cleanup],
    errors: ["NaN", cleanup.message],
    text: "context deadline exceeded\ncleanup failed",
  },
  {
    label: "signed zero",
    reason: -0,
    timedOut: false,
    errorCauses: [0, cleanup, -0],
    errors: ["0", cleanup.message, "0"],
    text: "context canceled\n0\n0\ncleanup failed",
  },
]) {
  test(`probe matches the managed cancellation cause for ${label}`, async () => {
    const caller = new AbortController();
    caller.abort(reason);
    const error = await rejection(
      probeCopilotVersion(
        {},
        caller.signal,
        versionProbeTimeout,
        operations(
          managedResult({ cancelled: true, timedOut, errorCauses, errors }),
        ),
      ),
    );
    assert.equal(error.message, `copilot --version: ${text} (stderr: "")`);
  });
}

test("negative: runner reports a cleanup failure after exit 0, probeCopilotVersion, rejects with it", async () => {
  for (const flag of ["stopped", "pipeTimeout", "cleanupTimedOut"] as const) {
    const error = await rejection(
      probeCopilotVersion(
        {},
        never,
        versionProbeTimeout,
        operations(managedResult({ [flag]: true })),
      ),
    );
    assert.match(error.message, /^copilot --version: .+ \(stderr: ""\)$/);
  }
  const error = await rejection(
    probeCopilotVersion(
      {},
      never,
      versionProbeTimeout,
      operations(managedResult({ errors: ["owner failure"] })),
    ),
  );
  assert.equal(error.message, 'copilot --version: owner failure (stderr: "")');
});

test("no process started, probeCopilotVersion, rejects as a start failure", async () => {
  const none = { launcherPid: null, targetPid: null, exitCode: null };
  const cases: [ManagedResult | Error, string][] = [
    [new Error("no owner for this platform"), "no owner for this platform"],
    [managedResult({ ...none, errors: ["launch refused"] }), "launch refused"],
    [managedResult({ ...none, cancelled: true }), "context canceled"],
    [managedResult({ ...none, timedOut: true }), "context deadline exceeded"],
  ];
  for (const [result, cause] of cases) {
    const error = await rejection(
      probeCopilotVersion({}, never, versionProbeTimeout, operations(result)),
    );
    assert.equal(error.message, `start copilot --version: ${cause}`);
  }
});

test("lookup throws, probeCopilotVersion, rejects as find copilot without starting anything", async () => {
  const seen: ManagedSpec[] = [];
  const error = await rejection(
    probeCopilotVersion({}, never, versionProbeTimeout, {
      lookPath: () => {
        throw new Error("lookup refused");
      },
      runManaged: operations(managedResult(), seen).runManaged,
    }),
  );
  assert.equal(error.message, "find copilot: lookup refused");
  assert.deepEqual(seen, []);
});

test(
  "shim PATH without copilot, probeCopilotVersion, rejects with the not-found lookup text",
  { timeout: 60000 },
  async () => {
    const dir = mkdtempSync(join(root, "empty-"));
    const { env } = await installShims(dir, { lanes: [], env: baseEnv() });
    const error = await rejection(
      probeCopilotVersion(env, never, 4_000_000_000n),
    );
    assert.equal(error.message, notFound);
    assert.deepEqual(readdirSync(env.AGENTICS_EVAL_SHIM_DIR!), []);
  },
);

test(
  "shim printing a version line then a second line, probeCopilotVersion, returns the first line only",
  { skip: ownerUnavailable, timeout: 60000 },
  async (t) => {
    await withShim(
      t,
      { version: `${versionLine}\nsecond line` },
      async ({ env, recordDir }) => {
        assert.equal(await probeCopilotVersion(env, never), versionLine);
        const rows = readShimRecords(recordDir).map((row) => row.value);
        assert.equal(rows.length, 1);
        const [shim] = rows;
        assert.ok(shim?.role === "shim");
        assert.deepEqual(shim.argv, ["--version"]);
        assert.equal(shim.stdin, "");
        // On Windows only the native resolution expands the 8.3 alias that the
        // parent's cwd keeps and the shim's does not.
        const canonical =
          process.platform === "win32" ? realpathSync.native : realpathSync;
        assert.equal(canonical(shim.cwd), canonical(process.cwd()));
      },
    );
  },
);

test(
  "negative: shim printing nothing, probeCopilotVersion, rejects with printed nothing",
  { skip: ownerUnavailable, timeout: 60000 },
  async (t) => {
    await withShim(
      t,
      { script: { mode: "raw", stdout: "", stderr: "ignored\n" } },
      async ({ env }) => {
        const error = await rejection(probeCopilotVersion(env, never));
        assert.equal(error.message, "copilot --version printed nothing");
      },
    );
  },
);

test(
  "negative: shim printing a version line and exiting 7, probeCopilotVersion, rejects with the quoted stderr",
  { skip: ownerUnavailable, timeout: 60000 },
  async (t) => {
    await withShim(
      t,
      {
        responder: `export default () => ({ stdout: ${JSON.stringify(
          `${versionLine}\n`,
        )}, stderr: " boom\\n", exit: 7 });\n`,
      },
      async ({ env }) => {
        const error = await rejection(probeCopilotVersion(env, never));
        assert.equal(
          error.message,
          'copilot --version: managed command wait failed\nexit status 7 (stderr: "boom")',
        );
      },
    );
  },
);

test(
  "negative: shim printing a version line and 70 KiB, probeCopilotVersion, refuses instead of truncating",
  { skip: ownerUnavailable, timeout: 60000 },
  async (t) => {
    await withShim(
      t,
      {
        script: {
          mode: "raw",
          stdout: `${versionLine}\n${"x".repeat(70 * 1024)}`,
        },
      },
      async ({ env }) => {
        const error = await rejection(probeCopilotVersion(env, never));
        assert.equal(
          error.message.split("\n")[0]!.replace(/ \(stderr: .*$/, ""),
          "copilot --version: managed command output limit exceeded",
        );
      },
    );
  },
);

test(
  "negative: parent holding other vendors' credentials, probeCopilotVersion, the executable sees only the Copilot allowlist",
  { skip: ownerUnavailable, timeout: 60000 },
  async (t) => {
    await withShim(t, { version: versionLine }, async ({ env, recordDir }) => {
      for (const name of otherVendorNames) assert.equal(env[name], placeholder);
      await probeCopilotVersion(env, never);
      const [row] = readShimRecords(recordDir);
      assert.ok(row?.value.role === "shim");
      const seen = Object.keys(row.value.env);
      for (const name of otherVendorNames)
        assert.equal(seen.includes(name), false, name);
      for (const name of copilotNames)
        assert.equal(seen.includes(name), true, name);
      const allowed = providerEnv("copilot", env).map((entry) =>
        entry.slice(0, entry.indexOf("=")),
      );
      // /bin/sh, which runs the POSIX shim, adds its own bookkeeping names.
      if (!windows) allowed.push("PWD", "OLDPWD", "SHLVL", "_");
      assert.deepEqual(
        seen.filter((name) => !allowed.includes(name)),
        [],
      );
    });
  },
);

async function descendantPid(
  recordDir: string,
  settled: () => boolean,
): Promise<number> {
  for (;;) {
    for (const name of readdirSync(recordDir)) {
      const pid = /^descendant-([1-9]\d*)\.record\.json$/.exec(name)?.[1];
      if (pid === undefined) continue;
      const heartbeat = join(recordDir, `descendant-${pid}.hb`);
      if (existsSync(heartbeat) && statSync(heartbeat).size > 0)
        return Number(pid);
    }
    if (settled()) assert.fail("descendant never started");
    await delay(25);
  }
}

// Starts a shim that sleeps with a live descendant, lets `interrupt` end the
// probe, and observes the recorded tree by pid afterwards.
async function hungProbe(
  t: TestContext,
  timeout: bigint,
  interrupt: (caller: AbortController) => void,
  boundMs: number,
): Promise<{ error: Error; caller: AbortController }> {
  let observed: { error: Error; caller: AbortController } | undefined;
  await withShim(
    t,
    { script: { mode: "sleep", ms: 60000, descendant: true } },
    async ({ env, recordDir, track }) => {
      const caller = new AbortController();
      const started = performance.now();
      let settledAt: number | undefined;
      const done = probeCopilotVersion(env, caller.signal, timeout)
        .then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        )
        .finally(() => {
          settledAt = performance.now();
        });
      track(done);
      const pid = await descendantPid(recordDir, () => settledAt !== undefined);
      t.diagnostic(
        `descendant heartbeat after ${Math.round(performance.now() - started)} ms`,
      );
      assert.equal(alive(pid), true, "descendant not alive before the end");
      assert.equal(settledAt, undefined, "probe settled before the interrupt");
      interrupt(caller);
      const waiting = new AbortController();
      const result = await Promise.race([
        done,
        delay(boundMs, "pending" as const, { signal: waiting.signal }),
      ]);
      waiting.abort();
      if (result === "pending") assert.fail("probe did not reject in time");
      t.diagnostic(
        `probe settled after ${Math.round(settledAt! - started)} ms`,
      );
      assert.ok("error" in result, "probe resolved");
      assert.ok(result.error instanceof Error);

      const scope = "probe-tree";
      const instances: SurvivorInstance[] = readShimRecords(recordDir).map(
        ({ value }) => ({
          pid: value.pid,
          creationTime: "1",
          lane: value.lane,
          role: value.role,
          ...(value.role === "descendant"
            ? { parentPid: value.parentPid }
            : {}),
        }),
      );
      assert.deepEqual(instances.map((instance) => instance.role).sort(), [
        "descendant",
        "shim",
      ]);
      const observation = await findSurvivors(recordDir, {
        scope,
        baseline: [],
        instances,
        deadlineMs: performance.now() + 10000,
        graceMs: 500,
        observe: async () => ({
          scope,
          complete: true,
          members: instances
            .filter((instance) => alive(instance.pid))
            .map((instance) => ({
              pid: instance.pid,
              creationTime: instance.creationTime,
              state: "live" as const,
            })),
          errors: [],
        }),
      });
      assert.deepEqual(observation.survivors, []);
      assert.deepEqual(observation.observationErrors, []);
      observed = { error: result.error, caller };
    },
  );
  return observed!;
}

test(
  "negative: shim sleeping past a 4 s deadline with a live descendant, probeCopilotVersion, rejects as a deadline and no recorded pid survives",
  { skip: ownerUnavailable, timeout: 55000 },
  async (t) => {
    const { error, caller } = await hungProbe(
      t,
      4_000_000_000n,
      () => {},
      4000 + 12000,
    );
    assert.match(
      error.message,
      /^copilot --version: context deadline exceeded/,
    );
    assert.doesNotMatch(error.message, /context canceled/);
    assert.equal(caller.signal.aborted, false);
  },
);

test(
  "shim sleeping with a live descendant and the caller aborting, probeCopilotVersion, rejects as cancelled and no recorded pid survives",
  { skip: ownerUnavailable, timeout: 55000 },
  async (t) => {
    const { error } = await hungProbe(
      t,
      versionProbeTimeout,
      (caller) => caller.abort(),
      12000,
    );
    assert.match(error.message, /^copilot --version: context canceled/);
    assert.doesNotMatch(error.message, /context deadline exceeded/);
  },
);
