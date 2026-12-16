import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import {
  closeSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { promptInput } from "./stdin.ts";
import {
  runProvider,
  type ProviderManagedResult,
  type ProviderManagedSpec,
  type ProviderOperations,
} from "./run.ts";
import {
  ArtifactInventoryError,
  type Lane,
  type ProviderRequest,
  type ProviderResult,
} from "./types.ts";
import type { EnvSecret, ParentEnv } from "./environment.ts";
import { buildArgv, readerMcpConfig } from "./argv.ts";
import { readerPageBytes } from "./output-budget.ts";
import {
  GRADER_READER_PARAGRAPH,
  READER_PARAGRAPH,
  readerArtifactParagraph,
} from "../reader/paragraph.ts";
import { terminalLiteral } from "../encoding/text.ts";

// Criteria: controller-corrected s5-provider-launch-contract.md, 1103d18ab + flow 9f359d7c.
// Every injected operation below is process-free; descriptor numbers are tokens, not host fds.
const order = [
  "argv",
  "lookup",
  "stage",
  "pre",
  "read",
  "prompt",
  "managed",
  "wait",
  "post",
  "verify",
  "input.release",
  "stdout.close",
  "stderr.close",
  "stage.release",
  "stdout.redact",
  "stderr.redact",
];

function managed(
  patch: Partial<ProviderManagedResult> = {},
): ProviderManagedResult {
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
    errorCauses: [],
    captured: {},
    launcherPid: null,
    targetPid: null,
    ...patch,
  };
}

function nodes(value: unknown): unknown[] {
  const children = value instanceof AggregateError ? value.errors : [];
  const cause = value instanceof Error ? value.cause : undefined;
  return [
    value,
    ...children.flatMap(nodes),
    ...(cause === undefined ? [] : nodes(cause)),
  ];
}
function leaves(value: unknown): unknown[] {
  if (value instanceof AggregateError) return value.errors.flatMap(leaves);
  if (value instanceof Error && value.cause !== undefined)
    return leaves(value.cause);
  return [value];
}
const errorLeaves = (r: ProviderResult) => r.errors.flatMap(leaves);
const diagnostic = (r: ProviderResult) =>
  r.errors.map((e) => e.message).join("\n");

function harness(timeoutMs = 100) {
  const calls: string[] = [];
  const failures = new Map<string, unknown>();
  const actions = new Map<string, () => void>();
  const parent = new AbortController();
  const ownTimers = new Map<number, { at: number; expire: () => void }>();
  const scheduled: number[] = [];
  let timerId = 0;
  let time = 100;
  let terminal = managed();
  let scopeSensitive = true;
  let spec: ProviderManagedSpec | undefined;
  let simulatedChildStarts = 0;
  let inputOwned = false;
  let stageOwned = false;
  const closed: number[] = [];
  const redactions: { path: string; secrets: readonly EnvSecret[] }[] = [];
  const lookupSamples: ParentEnv[] = [];
  const bytes = Uint8Array.of(0, 255, 13, 10, 128, 65);
  const env: NodeJS.ProcessEnv = {
    PATH: "/controlled/bin",
    HOME: "/controlled/home",
    ANTHROPIC_API_KEY: "synthetic-launch-value",
    OPENAI_API_KEY: "synthetic-other-vendor",
    AGENTICS_EVAL_TEST: "a=b",
    UNFORWARDED: "private",
  };
  const ambient: ParentEnv = {
    PATH: "/ambient/bin",
    ANTHROPIC_API_KEY: "synthetic-ambient-value",
  };
  function step(name: string) {
    calls.push(name);
    actions.get(name)?.();
    if (failures.has(name)) throw failures.get(name);
  }
  const request: ProviderRequest = {
    lane: "claude",
    model: "controlled-model",
    packetDir: "/packet",
    promptFile: "/prompt",
    artifactWrites: [],
    timeoutMs,
    env,
    signal: parent.signal,
    stdout: { path: "/retained/raw stdout", fd: 101 },
    stderr: { path: "/retained/raw stderr", fd: 102 },
    stage: async (packet) => {
      assert.equal(packet, "/packet");
      step("stage");
      stageOwned = true;
      return {
        dir: "/stage/current/packet",
        release: async () => {
          assert.ok(stageOwned);
          stageOwned = false;
          step("stage.release");
        },
      };
    },
    preExecution: async (dir) => {
      assert.equal(dir, "/stage/current/packet");
      step("pre");
    },
    postExecution: async () => step("post"),
    verify: async () => step("verify"),
  };
  const ops: ProviderOperations = {
    buildArgv: (r) => {
      step("argv");
      assert.equal(r, request);
      if (r.lane !== "claude") throw new Error('unknown provider "invalid"');
      return ["-p", "--model", r.model];
    },
    lookup: (r, sample, cwd) => {
      step("lookup");
      assert.equal(r, request);
      assert.equal(cwd, "/parent");
      lookupSamples.push(sample);
      return "/controlled/bin/claude";
    },
    parentEnv: () => ambient,
    parentCwd: () => "/parent",
    readPrompt: async (path) => {
      step("read");
      assert.equal(path, request.promptFile);
      return bytes;
    },
    preparePrompt: async (input) => {
      step("prompt");
      assert.deepEqual(input, bytes);
      inputOwned = true;
      return {
        path: "/owned/prompt-must-not-reopen",
        fd: 103,
        release: async () => {
          assert.ok(inputOwned);
          inputOwned = false;
          step("input.release");
        },
      };
    },
    startManaged: (input) => {
      spec = input;
      step("managed");
      // Entry validation under an aborted scope is not a native process start.
      if (!input.signal?.aborted) simulatedChildStarts++;
      return {
        wait: async () => {
          step("wait");
          if (scopeSensitive && input.signal?.aborted)
            return managed({
              exitCode: null,
              cancelled: true,
              errorCauses: [input.signal.reason],
              errors: ["rendered scope interruption"],
            });
          return terminal;
        },
      };
    },
    close: async (fd) => {
      closed.push(fd);
      assert.ok(
        fd === 101 || fd === 102,
        "only caller stream tokens may be closed",
      );
      step(fd === 101 ? "stdout.close" : "stderr.close");
    },
    redactFile: async (path, secrets) => {
      redactions.push({ path, secrets });
      step(path === request.stdout.path ? "stdout.redact" : "stderr.redact");
      return [
        {
          name: "ANTHROPIC_API_KEY",
          count: path === request.stdout.path ? 2 : 7,
        },
      ];
    },
    now: () => time,
    scheduleDeadline: (delay, expire) => {
      scheduled.push(delay);
      const id = ++timerId;
      ownTimers.set(id, { at: time + delay, expire });
      return () => {
        ownTimers.delete(id);
      };
    },
  };
  return {
    request,
    ops,
    calls,
    failures,
    actions,
    parent,
    env,
    ambient,
    scheduled,
    closed,
    redactions,
    lookupSamples,
    get spec() {
      return spec;
    },
    get simulatedChildStarts() {
      return simulatedChildStarts;
    },
    get inputOwned() {
      return inputOwned;
    },
    get stageOwned() {
      return stageOwned;
    },
    setTerminal(value: ProviderManagedResult) {
      terminal = value;
    },
    observeTerminalDespiteAbort() {
      scopeSensitive = false;
    },
    advance(ms: number) {
      time += ms;
      for (const [id, timer] of Array.from(ownTimers))
        if (timer.at <= time) {
          ownTimers.delete(id);
          timer.expire();
        }
    },
    async run() {
      const result = await runProvider(request, ops);
      assert.equal(
        ownTimers.size,
        0,
        "provider deadline disposed on every outcome",
      );
      return result;
    },
  };
}

// oracle: TestRawTransportLifecycle
test("success follows acquisition, hook, borrowed ownership and finalization order", async () => {
  const h = harness();
  const r = await h.run();
  assert.deepEqual(h.calls, order, "hook and ownership operation order");
  assert.deepEqual(r.errors, []);
  assert.equal(r.failure, undefined);
  assert.equal(r.cancelled, false);
  assert.equal(r.exitCode, 0);
  assert.equal(h.simulatedChildStarts, 1);
  assert.equal(
    h.spec?.cwd,
    "/stage/current/packet",
    "vendor CLI runs in the staged packet copy",
  );
  assert.notEqual(
    h.spec?.cwd,
    h.request.packetDir,
    "vendor CLI must never run in the caller's packet directory",
  );
  assert.equal(h.spec?.command, "/controlled/bin/claude");
  assert.deepEqual(h.spec?.args, ["-p", "--model", "controlled-model"]);
  assert.deepEqual(h.spec?.stdin, { file: 103 });
  assert.deepEqual(h.spec?.stdout, { file: 101 });
  assert.deepEqual(h.spec?.stderr, { file: 102 });
  assert.equal(
    h.spec?.timeoutMs,
    undefined,
    "forward scope, never reset timer at launch",
  );
  assert.equal(
    h.spec?.cleanupTimeoutMs,
    process.platform === "win32" ? 5000 : 1000,
  );
  assert.equal(h.inputOwned, false);
  assert.equal(h.stageOwned, false);
  assert.deepEqual(h.closed, [101, 102]);
});

// oracle: TestRawTransportLifecycle
// #23: the CLI's one-second budget discarded finished Windows turns.
test("a requested cleanup budget below the Windows minimum is raised to it on win32 only", async () => {
  for (const [requested, windows] of [
    [1000, 5000],
    [8000, 8000],
  ]) {
    const h = harness();
    h.request.cleanupTimeoutMs = requested;
    await h.run();
    assert.equal(
      h.spec?.cleanupTimeoutMs,
      process.platform === "win32" ? windows : requested,
    );
  }
});

test("a real child echoes the exact prompt bytes into the caller's stdout file, which the run then closes", async () => {
  const h = harness(60_000);
  const dir = mkdtempSync(path.join(tmpdir(), "agentics-run-lifecycle-"));
  try {
    const prompt = Buffer.from("exact prompt\n");
    const promptFile = path.join(dir, "prompt");
    writeFileSync(promptFile, prompt);
    const openOutput = (name: string) => {
      const filePath = path.join(dir, name);
      return { path: filePath, fd: openSync(filePath, "w") };
    };
    const stdoutFile = openOutput("stdout");
    const stderrFile = openOutput("stderr");
    const hooks: string[] = [];
    h.request.promptFile = promptFile;
    h.request.stdout = stdoutFile;
    h.request.stderr = stderrFile;
    h.request.env = { SYSTEMROOT: process.env.SYSTEMROOT ?? "" };
    h.request.stage = async () => {
      hooks.push("stage");
      const staged = mkdtempSync(path.join(dir, "stage-"));
      return {
        dir: staged,
        release: async () => {
          hooks.push("cleanup");
          rmSync(staged, { recursive: true, force: true });
        },
      };
    };
    h.request.preExecution = async () => void hooks.push("pre");
    h.request.postExecution = async () => void hooks.push("post");
    h.request.verify = async () => void hooks.push("verify");
    h.ops.buildArgv = () => ["-e", "process.stdin.pipe(process.stdout)"];
    h.ops.lookup = () => process.execPath;
    h.ops.readPrompt = (file) => readFile(file);
    h.ops.preparePrompt = promptInput;
    h.ops.now = () => performance.now();
    const closed: number[] = [];
    h.ops.close = async (fd) => {
      closed.push(fd);
      closeSync(fd);
    };
    h.ops.startManaged = (spec) => {
      assert.ok(
        "file" in spec.stdout && "file" in spec.stderr,
        "caller streams are handed to the child as descriptors",
      );
      const child = spawnSync(spec.command, spec.args, {
        cwd: spec.cwd,
        env: spec.env,
        stdio: [spec.stdin.file, spec.stdout.file, spec.stderr.file],
        timeout: 10_000,
        windowsHide: true,
      });
      return {
        wait: async () =>
          managed({ exitCode: child.status, signal: child.signal }),
      };
    };
    const r = await runProvider(h.request, h.ops);
    assert.deepEqual(r.errors, []);
    assert.equal(r.exitCode, 0);
    assert.ok(r.durationMs > 0, `duration ${r.durationMs}`);
    assert.deepEqual(readFileSync(stdoutFile.path), prompt, "stream");
    assert.deepEqual(hooks, ["stage", "pre", "post", "verify", "cleanup"]);
    assert.deepEqual(closed, [stdoutFile.fd, stderrFile.fd]);
    assert.throws(
      () => writeSync(stdoutFile.fd, "after close"),
      { code: "EBADF" },
      "output remains open",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const at of order)
  test(`sentinel failure at ${at} preserves acquired ownership and continues finalization`, async () => {
    const h = harness();
    const cause = new Error(`sentinel ${at}`);
    h.failures.set(at, cause);
    const r = await h.run();
    const index = order.indexOf(at);
    const acquiredStage = index > order.indexOf("stage");
    const acquiredInput = index > order.indexOf("prompt");
    const cleanup = [
      ...(acquiredInput ? ["input.release"] : []),
      "stdout.close",
      "stderr.close",
      ...(acquiredStage ? ["stage.release"] : []),
      "stdout.redact",
      "stderr.redact",
    ];
    const before =
      index < order.indexOf("input.release")
        ? order.slice(0, index + 1)
        : order.slice(0, order.indexOf("input.release"));
    assert.deepEqual(
      h.calls,
      [...before, ...cleanup],
      "failure cleanup continuation/order",
    );
    assert.ok(
      errorLeaves(r).includes(cause),
      "original sentinel identity retained",
    );
    assert.equal(r.failure, "process");
    assert.equal(r.cancelled, false);
    if (index < order.indexOf("managed"))
      assert.equal(h.simulatedChildStarts, 0);
    if (at === "stage" || at === "read" || at === "prompt")
      assert.match(
        diagnostic(r),
        at === "stage" ? /stage provider packet:/ : /prepare provider prompt:/,
      );
  });

test("nested causes and every cleanup failure preserve identity and chronological error order", async () => {
  const h = harness();
  const a = new Error("read native raw /p");
  const b = new Error("close native raw /p");
  const nested = new AggregateError([a, b], "read then close");
  h.failures.set("read", nested);
  const tail = [
    "stdout.close",
    "stderr.close",
    "stage.release",
    "stdout.redact",
    "stderr.redact",
  ];
  const causes = tail.map((at) => {
    const e = new Error(at);
    h.failures.set(at, e);
    return e;
  });
  const r = await h.run();
  assert.deepEqual(errorLeaves(r), [a, b, ...causes]);
  assert.ok(r.errors.flatMap(nodes).includes(nested));
  assert.deepEqual(h.calls.slice(-5), tail);
});

for (const value of ["primitive failure", 0, null, undefined])
  test(`primitive throw ${String(value)} wraps with original cause`, async () => {
    const h = harness();
    h.failures.set("pre", value);
    const r = await h.run();
    assert.equal(r.failure, "process");
    assert.ok(
      r.errors.some((e) => Object.hasOwn(e, "cause") && e.cause === value),
    );
    assert.deepEqual(h.calls.slice(-5), [
      "stdout.close",
      "stderr.close",
      "stage.release",
      "stdout.redact",
      "stderr.redact",
    ]);
    assert.deepEqual(h.closed, [101, 102]);
  });

test("recorded nested managed causes outrank compatibility strings and preserve identity", async () => {
  const h = harness();
  const first = new Error("observer");
  const second = new Error("cleanup");
  const nested = new AggregateError([first, second], "nested native failures");
  h.setTerminal(
    managed({ errorCauses: [nested, 17], errors: ["do not reconstruct"] }),
  );
  const r = await h.run();
  assert.deepEqual(errorLeaves(r), [first, second, 17]);
  assert.ok(r.errors.flatMap(nodes).includes(nested));
  assert.equal(r.failure, "process");
  assert.ok(!h.calls.includes("post"));
  assert.doesNotMatch(diagnostic(r), /do not reconstruct/);
});

test("absent errorCauses permits legacy string fallback", async () => {
  const h = harness();
  const value = managed({ errors: ["legacy one", "legacy two"] });
  delete (value as { errorCauses?: readonly unknown[] }).errorCauses;
  h.setTerminal(value);
  const r = await h.run();
  assert.deepEqual(
    r.errors.map((e) => e.message),
    ["legacy one", "legacy two"],
  );
  assert.equal(r.failure, "process");
  assert.ok(!h.calls.includes("post"));
});

test("present-empty causes never falls back to rendered strings", async () => {
  const h = harness();
  h.setTerminal(managed({ errors: ["stale rendered error"], errorCauses: [] }));
  const r = await h.run();
  assert.deepEqual(r.errors, []);
  assert.equal(r.failure, undefined);
  assert.ok(h.calls.includes("verify"));
});

for (const flag of [
  "cancelled",
  "timedOut",
  "stopped",
  "outputLimit",
  "pipeTimeout",
  "cleanupTimedOut",
] as const)
  test(`a lone ${flag} flag has one process diagnostic`, async () => {
    const h = harness();
    h.setTerminal(managed({ [flag]: true }));
    const r = await h.run();
    assert.deepEqual(
      r.errors.map((e) => e.message),
      [`managed execution failed: ${flag}`],
    );
    assert.equal(r.failure, "process");
  });

test("managed flags are named in the owner's order", async () => {
  const h = harness();
  h.setTerminal(
    managed({ cleanupTimedOut: true, timedOut: true, stopped: true }),
  );
  const r = await h.run();
  assert.deepEqual(
    r.errors.map((e) => e.message),
    ["managed execution failed: timedOut, stopped, cleanupTimedOut"],
  );
});

test("an ended scope does not repeat the cancelled flag", async () => {
  for (const stopped of [false, true]) {
    const h = harness();
    h.observeTerminalDespiteAbort();
    h.actions.set("wait", () => h.parent.abort(new Error("parent ended")));
    h.setTerminal(managed({ cancelled: true, stopped }));
    const r = await h.run();
    assert.deepEqual(
      r.errors.map((e) => e.message),
      [
        "context canceled\nparent ended",
        ...(stopped ? ["managed execution failed: stopped"] : []),
      ],
    );
  }
});

test("a missing terminal observation is reported only with a live scope", async () => {
  for (const ended of [false, true]) {
    const h = harness();
    h.observeTerminalDespiteAbort();
    if (ended)
      h.actions.set("wait", () => h.parent.abort(new Error("parent ended")));
    h.setTerminal(managed({ exitCode: null }));
    const r = await h.run();
    assert.deepEqual(
      r.errors.map((e) => e.message),
      [
        ended
          ? "context canceled\nparent ended"
          : "managed execution has no terminal observation",
      ],
    );
  }
});

test("a recorded cause suppresses the managed flag sentence", async () => {
  const h = harness();
  const failure = new Error("managed cleanup");
  h.setTerminal(managed({ stopped: true, errorCauses: [failure] }));
  const r = await h.run();
  assert.deepEqual(
    r.errors.map((e) => e.message),
    ["managed cleanup"],
  );
  assert.deepEqual(errorLeaves(r), [failure]);
});

test("an ended scope leads the terminal error or recorded cause without a cancelled flag", async () => {
  for (const [result, detail] of [
    [managed({ exitCode: 7 }), "managed command wait failed\nexit status 7"],
    [
      managed({ errorCauses: [new Error("managed cleanup")] }),
      "managed cleanup",
    ],
  ] as const) {
    const h = harness();
    h.observeTerminalDespiteAbort();
    h.actions.set("wait", () => h.parent.abort(new Error("parent ended")));
    h.setTerminal(result);
    const r = await h.run();
    assert.deepEqual(
      r.errors.map((e) => e.message),
      ["context canceled\nparent ended", detail],
    );
  }
});

test("an ended scope removes only the first recorded copy of its reason", async () => {
  const h = harness();
  h.observeTerminalDespiteAbort();
  const reason = new Error("parent ended");
  h.actions.set("wait", () => h.parent.abort(reason));
  h.setTerminal(managed({ exitCode: 7, errorCauses: [reason, reason] }));
  const r = await h.run();
  assert.deepEqual(
    r.errors.map((e) => e.message),
    [
      "context canceled\nparent ended",
      "managed command wait failed\nexit status 7",
      "parent ended",
    ],
  );
});

for (const field of [
  "cancelled",
  "timedOut",
  "stopped",
  "outputLimit",
  "pipeTimeout",
  "cleanupTimedOut",
] as const)
  test(`actual ${field} flag with empty causes is not success`, async () => {
    const h = harness();
    h.setTerminal(managed({ [field]: true, errorCauses: [] }));
    const r = await h.run();
    assert.ok(h.calls.includes("wait"), "consume the injected flagged result");
    assert.ok(r.errors.length > 0);
    assert.ok(!h.calls.includes("post"));
    assert.equal(
      r.failure,
      "process",
      "managed flags cannot invent provider-own deadline identity",
    );
    assert.equal(r.cancelled, false);
  });

for (const observed of [
  { exitCode: 3, signal: null },
  { exitCode: null, signal: "SIGTERM" as const },
])
  test(`actual terminal observation ${JSON.stringify(observed)} precedes recorded causes`, async () => {
    const h = harness();
    const cleanup = new Error("native cleanup");
    h.setTerminal(
      managed({ ...observed, errorCauses: [cleanup], errors: ["rendered"] }),
    );
    const r = await h.run();
    const errors = errorLeaves(r);
    assert.equal(errors.at(-1), cleanup);
    const terminal = r.errors
      .flatMap(nodes)
      .find((e) => e instanceof Error && "exitCode" in e && "signal" in e) as
      (Error & { exitCode: number | null; signal: string | null }) | undefined;
    assert.ok(terminal, "structured observed terminal error");
    assert.equal(terminal.exitCode, observed.exitCode);
    assert.equal(terminal.signal, observed.signal);
    assert.ok(errors.indexOf(terminal) < errors.indexOf(cleanup));
    assert.ok(
      diagnostic(r).includes(
        `exit code ${observed.signal ? -1 : 3} (stderr: ${h.request.stderr.path})`,
      ),
    );
    assert.equal(r.failure, "process");
    assert.ok(!h.calls.includes("post"));
  });

for (const at of ["managed", "wait", "input.release"])
  test(`${at} failure does not fabricate terminal status`, async () => {
    const h = harness();
    const e = new Error(`native ${at}`);
    h.failures.set(at, e);
    const r = await h.run();
    assert.ok(errorLeaves(r).includes(e));
    assert.equal(r.failure, "process");
    assert.doesNotMatch(diagnostic(r), /exit code/);
    assert.ok(
      !r.errors
        .flatMap(nodes)
        .some((n) => n instanceof Error && "exitCode" in n),
    );
  });

test("null terminal observation without causes is incomplete and blocks hooks", async () => {
  const h = harness();
  h.setTerminal(managed({ exitCode: null }));
  const r = await h.run();
  assert.ok(
    h.calls.includes("wait"),
    "consume the injected incomplete observation",
  );
  assert.equal(r.failure, "process");
  assert.ok(r.errors.length);
  assert.ok(!h.calls.includes("post"));
  assert.doesNotMatch(diagnostic(r), /exit code/);
});

for (const at of [
  "post",
  "verify",
  "input.release",
  "stage.release",
  "stderr.redact",
])
  for (const kind of ["parent", "own"] as const)
    test(`nil final error stays successful after late ${kind} at ${at}`, async () => {
      const h = harness();
      h.actions.set(at, () =>
        kind === "parent"
          ? h.parent.abort(new Error("late parent"))
          : h.advance(100),
      );
      const r = await h.run();
      assert.deepEqual(r.errors, []);
      assert.equal(r.failure, undefined);
      assert.equal(r.cancelled, false);
      assert.equal(r.exitCode, 0);
      assert.ok(h.calls.includes("verify"));
      assert.equal(h.calls.at(-1), "stderr.redact");
    });

for (const at of [
  "stage",
  "pre",
  "read",
  "prompt",
  "stdout.close",
  "stage.release",
  "stdout.redact",
  "stderr.redact",
])
  test(`negative: own deadline remains active through ${at} when a genuine error occurs, with no lane timeout label`, async () => {
    const h = harness();
    const cause = new Error(`genuine ${at}`);
    h.actions.set(at, () => h.advance(100));
    h.failures.set(at, cause);
    const r = await h.run();
    assert.equal(r.failure, "timeout");
    assert.equal(r.cancelled, false);
    assert.ok(errorLeaves(r).includes(cause));
    assert.doesNotMatch(diagnostic(r), /timed out after/);
    if (["stage", "pre", "read", "prompt"].includes(at))
      assert.equal(h.simulatedChildStarts, 0);
    assert.equal(h.calls.at(-1), "stderr.redact");
  });

test("expiry during successful staging forwards aborted own scope without claiming native start", async () => {
  const h = harness();
  h.actions.set("stage", () => h.advance(100));
  const r = await h.run();
  assert.equal(h.simulatedChildStarts, 0);
  assert.equal(r.failure, "timeout");
  assert.ok(r.errors.length);
  assert.ok(h.spec?.signal?.aborted);
  assert.notEqual(h.spec.signal, h.parent.signal);
  assert.ok(errorLeaves(r).includes(h.spec.signal.reason));
  assert.ok(!h.calls.includes("post"));
});

test("remaining own scope is forwarded without resetting budget at managed entry", async () => {
  const h = harness();
  h.actions.set("stage", () => h.advance(80));
  h.actions.set("wait", () => h.advance(20));
  const r = await h.run();
  assert.deepEqual(h.scheduled, [100]);
  assert.equal(h.spec?.timeoutMs, undefined);
  assert.equal(h.simulatedChildStarts, 1);
  assert.equal(r.failure, "timeout");
  assert.equal(r.durationMs, 20);
});

for (const budget of [0, -5])
  for (const abort of [false, true])
    test(`budget ${budget} inherits ${abort ? "aborted" : "unlimited"} parent without own timer`, async () => {
      const h = harness(budget);
      const reason = new Error("parent identity");
      if (abort) h.parent.abort(reason);
      const r = await h.run();
      assert.deepEqual(h.scheduled, []);
      assert.equal(h.spec?.signal, h.parent.signal);
      assert.equal(h.spec?.timeoutMs, undefined);
      assert.equal(h.simulatedChildStarts, abort ? 0 : 1);
      assert.equal(r.cancelled, abort);
      assert.equal(r.failure, undefined);
      if (abort) assert.ok(errorLeaves(r).includes(reason));
      else assert.deepEqual(r.errors, []);
    });

test("parent reason identity and precedence survive simultaneous own expiry and finalization error", async () => {
  const h = harness();
  const parentReason = new Error("parent reason");
  const native = new Error("native wait");
  h.actions.set("wait", () => {
    h.advance(100);
    h.parent.abort(parentReason);
  });
  h.failures.set("wait", native);
  const close = new Error("close");
  h.failures.set("stdout.close", close);
  const r = await h.run();
  assert.equal(r.cancelled, true);
  assert.equal(r.failure, undefined);
  assert.deepEqual(errorLeaves(r), [native, close]);
  assert.ok(h.spec?.signal?.aborted);
  assert.notEqual(h.spec.signal, h.parent.signal);
  assert.doesNotMatch(diagnostic(r), /timed out after/);
});

test("positive scope forwards original parent abort reason when parent wins", async () => {
  const h = harness();
  const reason = new Error("parent first");
  h.actions.set("wait", () => h.parent.abort(reason));
  const r = await h.run();
  assert.equal(h.spec?.signal?.reason, reason);
  assert.ok(errorLeaves(r).includes(reason));
  assert.equal(r.cancelled, true);
  assert.equal(r.failure, undefined);
});

test("terminal label constructed before late abort remains while final category becomes cancelled", async () => {
  const h = harness();
  h.setTerminal(managed({ exitCode: 3 }));
  h.actions.set("stdout.close", () => h.parent.abort(new Error("late parent")));
  const r = await h.run();
  assert.match(diagnostic(r), /exit code 3 \(stderr:/);
  assert.equal(r.cancelled, true);
  assert.equal(r.failure, undefined);
});

test("terminal label suppressed when own context already expired at wait", async () => {
  const h = harness();
  h.observeTerminalDespiteAbort();
  h.setTerminal(managed({ exitCode: 3 }));
  h.actions.set("wait", () => h.advance(100));
  const r = await h.run();
  assert.equal(r.failure, "timeout");
  assert.ok(
    r.errors.flatMap(nodes).some((e) => e instanceof Error && "exitCode" in e),
  );
  assert.doesNotMatch(diagnostic(r), /exit code 3 \(stderr:/);
  assert.ok(!h.calls.includes("post"));
});

test("own provider budget exists before argv and still finalizes an argv-time failure", async () => {
  const h = harness();
  const cause = new Error("argv rejected after expiry");
  h.actions.set("argv", () => {
    assert.deepEqual(h.scheduled, [100], "scope established before argv");
    h.advance(100);
  });
  h.failures.set("argv", cause);
  const r = await h.run();
  assert.ok(errorLeaves(r).includes(cause));
  assert.equal(r.failure, "timeout");
  assert.equal(r.durationMs, 0);
  assert.deepEqual(h.closed, [101, 102]);
  assert.equal(h.redactions.length, 2);
});

test("inherited parent deadline reason is never inferred to be this provider's timeout", async () => {
  const h = harness(0);
  const reason = new Error("context deadline exceeded");
  h.actions.set("wait", () => h.parent.abort(reason));
  const r = await h.run();
  assert.equal(h.spec?.signal, h.parent.signal);
  assert.ok(errorLeaves(r).includes(reason));
  assert.equal(r.cancelled, true);
  assert.equal(r.failure, undefined);
  assert.deepEqual(h.scheduled, []);
  assert.doesNotMatch(diagnostic(r), /timed out after/);
});

test("managed primary followed by all six finalization failures preserves exact cause order", async () => {
  const h = harness();
  const boundaries = [
    "wait",
    "input.release",
    "stdout.close",
    "stderr.close",
    "stage.release",
    "stdout.redact",
    "stderr.redact",
  ];
  const causes = boundaries.map((at) => {
    const e = new Error(`owned ${at}`);
    h.failures.set(at, e);
    return e;
  });
  const r = await h.run();
  assert.deepEqual(errorLeaves(r), causes);
  assert.deepEqual(h.calls.slice(-6), boundaries.slice(1));
  assert.equal(r.failure, "process");
  assert.equal(h.inputOwned, false);
  assert.equal(h.stageOwned, false);
});

// oracle: TestProviderEnvPlatformCaseChild
test("a child launched with the run path's environment receives only the allowed platform-case names", async () => {
  const h = harness();
  const fixtures: Record<string, string> = {
    Path: "test",
    openai_api_key: "test",
    agentics_eval_probe: "test",
    anthropic_api_key: "other",
  };
  h.request.lane = "codex";
  h.request.env = { ...fixtures, SYSTEMROOT: process.env.SYSTEMROOT ?? "" };
  h.ops.buildArgv = () => [];
  let received: Record<string, string> | undefined;
  h.ops.startManaged = (spec) => {
    const child = spawnSync(
      process.execPath,
      ["-e", "process.stdout.write(JSON.stringify(process.env))"],
      { env: spec.env, encoding: "utf8", timeout: 10_000, windowsHide: true },
    );
    assert.equal(child.status, 0, child.stderr);
    received = JSON.parse(child.stdout);
    return { wait: async () => managed() };
  };
  const r = await h.run();
  assert.deepEqual(r.errors, []);
  assert.ok(received, "child ran");
  for (const [name, value] of Object.entries(fixtures)) {
    // Windows compares names case-insensitively and keeps their spelling;
    // elsewhere a lowercase name is not on the allowlist.
    const allowed =
      process.platform === "win32" && name !== "anthropic_api_key";
    assert.equal(
      Object.keys(received).includes(name),
      allowed,
      `child variable ${name}`,
    );
    if (allowed) assert.equal(received[name], value, name);
  }
});

test("native duration floors only managed interval and includes failed start time", async () => {
  const h = harness();
  h.actions.set("stage", () => h.advance(20));
  h.actions.set("managed", () => h.advance(1.2));
  h.actions.set("wait", () => h.advance(2.7));
  h.actions.set("post", () => h.advance(10));
  h.actions.set("stderr.redact", () => h.advance(10));
  const r = await h.run();
  assert.equal(r.durationMs, 3);
  assert.deepEqual(r.errors, []);
  const failed = harness();
  failed.actions.set("managed", () => failed.advance(4.9));
  const cause = new Error("start rejected");
  failed.failures.set("managed", cause);
  const f = await failed.run();
  assert.equal(f.durationMs, 4);
  assert.ok(errorLeaves(f).includes(cause));
});

test("pre-start errors have zero native duration despite expensive staging", async () => {
  const h = harness();
  h.actions.set("stage", () => h.advance(20));
  const cause = new Error("pre failed");
  h.failures.set("pre", cause);
  const r = await h.run();
  assert.equal(r.durationMs, 0);
  assert.equal(h.simulatedChildStarts, 0);
  assert.ok(errorLeaves(r).includes(cause));
});

for (const timeout of [NaN, Infinity, -Infinity])
  test(`nonfinite provider timeout ${timeout} still finalizes streams`, async () => {
    const h = harness(timeout);
    const r = await h.run();
    assert.equal(r.failure, "process");
    assert.ok(r.errors.length);
    assert.equal(h.simulatedChildStarts, 0);
    assert.deepEqual(h.closed, [101, 102]);
    assert.equal(h.redactions.length, 2);
    assert.deepEqual(h.scheduled, []);
  });

test("unknown runtime lane still closes and redacts both streams with empty secrets", async () => {
  const h = harness();
  h.request.lane = "invalid" as ProviderRequest["lane"];
  const r = await h.run();
  assert.match(diagnostic(r), /unknown provider "invalid"/);
  assert.deepEqual(h.calls, [
    "argv",
    "stdout.close",
    "stderr.close",
    "stdout.redact",
    "stderr.redact",
  ]);
  assert.deepEqual(
    h.redactions.map((x) => x.secrets),
    [[], []],
  );
  assert.equal(h.simulatedChildStarts, 0);
});

test("lookup, launch and final secrets use distinct copies of request env at their own sample points", async () => {
  const h = harness();
  h.actions.set("pre", () => {
    h.env.ANTHROPIC_API_KEY = "synthetic-launch-changed";
  });
  h.actions.set("stage.release", () => {
    h.env.ANTHROPIC_API_KEY = "synthetic-final-changed";
  });
  const r = await h.run();
  assert.deepEqual(r.errors, []);
  assert.equal(h.lookupSamples[0]?.ANTHROPIC_API_KEY, "synthetic-launch-value");
  assert.equal(
    h.lookupSamples[0]?.UNFORWARDED,
    "private",
    "lookup is unfiltered parent context",
  );
  assert.equal(h.spec?.env.ANTHROPIC_API_KEY, "synthetic-launch-changed");
  assert.equal(h.spec?.env.PWD, "/stage/current/packet");
  assert.equal(h.spec?.env.AGENTICS_EVAL_TEST, "a=b");
  assert.equal(h.spec?.env.UNFORWARDED, undefined);
  assert.equal(h.spec?.env.OPENAI_API_KEY, undefined);
  assert.deepEqual(
    h.redactions.map((x) => x.secrets),
    [
      [{ name: "ANTHROPIC_API_KEY", value: "synthetic-final-changed" }],
      [{ name: "ANTHROPIC_API_KEY", value: "synthetic-final-changed" }],
    ],
  );
});

test("absent request env uses controlled injected ambient sample, never real host credentials", async () => {
  const h = harness();
  delete h.request.env;
  const r = await h.run();
  assert.deepEqual(r.errors, []);
  assert.equal(h.spec?.env.ANTHROPIC_API_KEY, "synthetic-ambient-value");
  assert.equal(h.lookupSamples[0]?.PATH, "/ambient/bin");
  assert.equal(h.redactions[0]?.secrets[0]?.value, "synthetic-ambient-value");
});

test("retained raw paths, stdout-only counts, no implicit schema or resolved-model work", async () => {
  const h = harness();
  h.request.schema = { unused: true };
  h.request.jsonSchema = "{not parsed here}";
  const r = await h.run();
  assert.deepEqual(r.redactions, [{ name: "ANTHROPIC_API_KEY", count: 2 }]);
  assert.equal(r.stdoutPath, h.request.stdout.path);
  assert.equal(r.stderrPath, h.request.stderr.path);
  assert.deepEqual(
    h.redactions.map((x) => x.path),
    [h.request.stdout.path, h.request.stderr.path],
  );
  assert.equal(r.resolvedModel, undefined);
  assert.deepEqual(h.calls, order);
});

test("optional public hooks are skipped without changing resource ownership", async () => {
  const h = harness();
  delete h.request.preExecution;
  delete h.request.postExecution;
  delete h.request.verify;
  const r = await h.run();
  assert.deepEqual(r.errors, []);
  assert.deepEqual(
    h.calls,
    order.filter((x) => !["pre", "post", "verify"].includes(x)),
  );
  assert.deepEqual(h.closed, [101, 102]);
});

import { redactSecrets } from "./redaction.ts";

test("negative: failed final environment sample still redacts launch credentials in both streams", async () => {
  const h = harness();
  delete h.request.env;
  let samples = 0;
  const failure = new Error("final environment sampling failed");
  h.ops.parentEnv = () => {
    if (++samples === 3) throw failure;
    return h.ambient;
  };
  const secret = h.ambient.ANTHROPIC_API_KEY!;
  const streams = new Map<string, Buffer>([
    [h.request.stdout.path, Buffer.from(`stdout ${secret}`)],
    [h.request.stderr.path, Buffer.from(`stderr ${secret} ${secret}`)],
  ]);
  const original = h.ops.redactFile;
  h.ops.redactFile = async (path, secrets) => {
    const redacted = redactSecrets(streams.get(path)!, secrets);
    streams.set(path, redacted.data);
    await original(path, secrets);
    return redacted.redactions;
  };
  const result = await h.run();
  assert.ok(errorLeaves(result).includes(failure));
  for (const bytes of streams.values()) {
    assert.ok(
      !bytes.includes(Buffer.from(secret)),
      "launch credential must not remain after sampling failure",
    );
    assert.ok(bytes.includes(Buffer.from("[REDACTED:ANTHROPIC_API_KEY]")));
  }
  assert.deepEqual(result.redactions, [
    { name: "ANTHROPIC_API_KEY", count: 1 },
  ]);
  assert.equal(h.redactions.length, 2);
});

const genericInventoryMessage = "artifact output verification failed";

function assertContainedInventoryError(
  result: ProviderResult,
  marker: ArtifactInventoryError,
) {
  for (const error of result.errors.flatMap(nodes)) {
    assert.notEqual(error, marker.cause, "inspection cause escaped");
    assert.ok(!(error instanceof ArtifactInventoryError), "raw marker escaped");
    if (error instanceof Error) {
      assert.ok(!("path" in error), "raw path field escaped");
      assert.ok(!("inspectionDetail" in error), "raw inspection field escaped");
      assert.ok(!error.message.includes("private inspection cause"));
    }
  }
}

function rejectInventory(
  h: ReturnType<typeof harness>,
  path: string,
  inspectionDetail: string,
) {
  const marker = new ArtifactInventoryError(path, {
    inspectionDetail,
    cause: new Error("private inspection cause"),
  });
  h.failures.set("post", marker);
  return marker;
}

test("inventory diagnostics redact launch and final credentials before escaping controls", async () => {
  const h = harness();
  const launch = "synthetic-\nlaunch-value";
  const final = {
    ANTHROPIC_API_KEY: "🔐🔒", // Eight UTF-8 bytes, two Unicode code points.
    ANTHROPIC_AUTH_TOKEN: "synthetic-final-auth",
    OPENAI_API_KEY: "synthetic-final-openai",
    COPILOT_GITHUB_TOKEN: "synthetic-final-copilot",
    GH_TOKEN: "synthetic-final-gh",
    GITHUB_TOKEN: "synthetic-final-github",
  };
  h.actions.set("pre", () => {
    h.env.ANTHROPIC_API_KEY = launch;
  });
  h.actions.set("stage.release", () => {
    h.request.env = final;
  });
  const values = [launch, ...Object.values(final)];
  const text = values.join("+");
  const marker = rejectInventory(
    h,
    `outputs/nested/${text}\n-report.txt`,
    `directory inspection ${text}\x1b[31m`,
  );

  const result = await h.run();

  assert.equal(result.failure, "process");
  const message = diagnostic(result);
  assert.match(message, /outputs\/nested\/.*\\n-report\.txt/);
  assert.match(message, /directory inspection .*\\x1b\[31m/);
  assert.doesNotMatch(message, /\p{Cc}/u);
  for (const value of values) {
    assert.ok(!message.includes(value), "raw credential escaped");
    assert.ok(
      !message.includes(terminalLiteral(value)),
      "escaped credential escaped",
    );
  }
  assertContainedInventoryError(result, marker);
  assert.deepEqual(
    h.redactions.map((entry) => entry.secrets),
    [
      [
        { name: "ANTHROPIC_API_KEY", value: final.ANTHROPIC_API_KEY },
        { name: "ANTHROPIC_AUTH_TOKEN", value: final.ANTHROPIC_AUTH_TOKEN },
      ],
      [
        { name: "ANTHROPIC_API_KEY", value: final.ANTHROPIC_API_KEY },
        { name: "ANTHROPIC_AUTH_TOKEN", value: final.ANTHROPIC_AUTH_TOKEN },
      ],
    ],
  );
});

test("an unforwarded launch-only credential leaves the inventory path visible", async () => {
  const h = harness();
  h.env.OPENAI_API_KEY = "short";
  h.env.ANTHROPIC_AUTH_TOKEN = "";
  h.actions.set("stage.release", () => {
    delete h.env.OPENAI_API_KEY;
  });
  const marker = rejectInventory(h, "outputs/extra.txt", "inspect extra");

  const result = await h.run();

  assert.match(diagnostic(result), /outputs\/extra\.txt/);
  assert.match(diagnostic(result), /inspect extra/);
  assertContainedInventoryError(result, marker);
});

for (const [stage, value] of [
  ["launch", "abé\udcffxY"], // Seven byte-string bytes, nine bytes with Node's replacement encoding.
  ["final", "aé🔐"], // Seven byte-string bytes.
] as const)
  test(`a ${stage}-only short credential yields the generic inventory diagnostic`, async () => {
    const h = harness();
    if (stage === "launch") h.env.ANTHROPIC_API_KEY = value;
    h.actions.set("stage.release", () => {
      h.env.ANTHROPIC_API_KEY = "synthetic-final-key";
      if (stage === "final") h.env.GH_TOKEN = value;
    });
    const marker = rejectInventory(h, `outputs/${value}`, `inspect ${value}`);

    const result = await h.run();

    assert.equal(diagnostic(result), genericInventoryMessage);
    assertContainedInventoryError(result, marker);
  });

for (const short of [false, true])
  test(
    `Windows inventory diagnostics consider all credential aliases (${short ? "one short" : "all eligible"})`,
    { skip: process.platform !== "win32" },
    async () => {
      const h = harness();
      const launch = {
        ANTHROPIC_API_KEY: "synthetic-upper-launch",
        anthropic_api_key: short ? "short" : "synthetic-lower-launch",
      };
      const final = {
        ANTHROPIC_API_KEY: "synthetic-upper-final",
        AnThRoPiC_ApI_KeY: "synthetic-mixed-final",
      };
      h.request.env = launch;
      h.actions.set("stage.release", () => {
        h.request.env = final;
      });
      const values = [...Object.values(launch), ...Object.values(final)];
      const text = values.join("+");
      const marker = rejectInventory(
        h,
        `outputs/${text}.txt`,
        `inspect ${text}`,
      );

      const result = await h.run();

      const message = diagnostic(result);
      if (short) assert.equal(message, genericInventoryMessage);
      else {
        assert.match(message, /outputs\/.*\.txt/);
        assert.match(message, /inspect /);
        for (const value of values) assert.ok(!message.includes(value));
      }
      // Both spellings were forwarded by the real Windows environment filter.
      for (const [name, value] of Object.entries(launch))
        assert.equal(h.spec?.env[name], value);
      assertContainedInventoryError(result, marker);
    },
  );

test("an inventory diagnostic falls back when a redaction marker would contain a credential", async () => {
  const h = harness();
  const value = "ANTHROPIC_API_KEY";
  h.env.ANTHROPIC_API_KEY = value;
  const marker = rejectInventory(h, `outputs/${value}`, `inspect ${value}`);

  const result = await h.run();

  assert.equal(diagnostic(result), genericInventoryMessage);
  assertContainedInventoryError(result, marker);
});

test("a failed final environment sample preserves the contained inventory fallback", async () => {
  const h = harness();
  delete h.request.env;
  const value = "short";
  const samplingFailure = new Error("final environment sampling failed");
  let samples = 0;
  h.ops.parentEnv = () => {
    if (++samples === 3) throw samplingFailure;
    return { ANTHROPIC_API_KEY: value };
  };
  const marker = rejectInventory(h, `outputs/${value}`, `inspect ${value}`);

  const result = await h.run();

  assert.deepEqual(
    result.errors.map((error) => error.message),
    [genericInventoryMessage, samplingFailure.message],
  );
  assert.equal(result.errors[1], samplingFailure);
  assertContainedInventoryError(result, marker);
});

for (const kind of ["parent", "own"] as const)
  test(`inventory rejection preserves late ${kind} classification and contains its cause`, async () => {
    const h = harness();
    h.actions.set("post", () => {
      h.advance(100);
      if (kind === "parent") h.parent.abort(new Error("late parent"));
    });
    const marker = rejectInventory(
      h,
      "outputs/synthetic-launch-value.txt",
      "inspect synthetic-launch-value",
    );
    const releaseFailure = new Error("ordinary release error");
    h.failures.set("stage.release", releaseFailure);

    const result = await h.run();

    assert.equal(result.failure, kind === "own" ? "timeout" : undefined);
    assert.equal(result.cancelled, kind === "parent");
    assert.equal(result.exitCode, 0);
    assert.ok(!h.calls.includes("verify"));
    if (kind === "own") {
      assert.equal(result.errors.length, 1);
      assert.ok(result.errors[0]?.cause instanceof AggregateError);
    }
    const errors = errorLeaves(result);
    assert.equal(errors.length, 2);
    assert.equal(errors[1], releaseFailure);
    assertContainedInventoryError(result, marker);
    assert.ok(errors[0] instanceof Error);
    assert.match(errors[0].message, /outputs\/.*\.txt/);
    assert.doesNotMatch(diagnostic(result), /synthetic-launch-value/);
  });

for (const kind of ["active", "parent", "own"] as const)
  test(`passing inventory preserves clean success with ${kind} context`, async () => {
    const h = harness();
    h.actions.set("post", () => {
      if (kind === "parent") h.parent.abort(new Error("late parent"));
      if (kind === "own") h.advance(100);
    });

    const result = await h.run();

    assert.deepEqual(result.errors, []);
    assert.equal(result.failure, undefined);
    assert.equal(result.cancelled, false);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(h.calls, order);
  });

for (const [name, value] of [
  ["null prototype", Object.create(null)],
  [
    "throwing conversion",
    {
      [Symbol.toPrimitive]() {
        throw new Error("conversion failure");
      },
    },
  ],
  [
    "throwing prototype",
    new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error("prototype failure");
        },
      },
    ),
  ],
] as const) {
  test(`negative: unknown ${name} rejection cannot stop remaining finalizers`, async () => {
    const h = harness();
    h.failures.set("stdout.close", value);
    const result = await h.run();
    assert.deepEqual(h.calls, order);
    assert.deepEqual(h.closed, [101, 102]);
    assert.equal(h.inputOwned, false);
    assert.equal(h.stageOwned, false);
    assert.ok(result.errors.some((error) => error.cause === value));
    assert.equal(result.failure, "process");
    assert.equal(h.spec?.signal?.aborted, false);
    h.parent.abort(new Error("late parent abort"));
    assert.equal(
      h.spec?.signal?.aborted,
      false,
      "parent listener must be detached after finalization",
    );
  });
}

test("successful final secret sample stays authoritative over the launch fallback", async () => {
  const h = harness();
  h.actions.set("post", () => {
    h.env.ANTHROPIC_API_KEY = "synthetic-final-authoritative";
  });
  const result = await h.run();
  assert.deepEqual(result.errors, []);
  assert.deepEqual(
    h.redactions.map((entry) => entry.secrets),
    [
      [{ name: "ANTHROPIC_API_KEY", value: "synthetic-final-authoritative" }],
      [{ name: "ANTHROPIC_API_KEY", value: "synthetic-final-authoritative" }],
    ],
  );
});

// The texts below are the Go owner's, which joins its errors with one line
// feed: the reason it ended the command, its wait failure, the process state.
const stderrLabel = "(stderr: /retained/raw stderr)";

for (const platform of ["win32", "linux"] as const)
  test(`negative: nonzero exit on ${platform} reads as Go's wait failure under the exit label`, async () => {
    const h = harness();
    h.ops.platform = platform;
    h.setTerminal(managed({ exitCode: 1 }));
    const r = await h.run();
    assert.equal(
      diagnostic(r),
      `exit code 1 ${stderrLabel}: managed command wait failed\nexit status 1`,
    );
    assert.equal(r.failure, "process");
  });

for (const [signal, text] of [
  ["SIGTERM", "terminated"],
  ["SIGKILL", "killed"],
  ["SIGSEGV", "segmentation fault"],
] as const)
  test(`negative: ${signal} on linux is named by Go's description, never the symbol`, async () => {
    const h = harness();
    h.ops.platform = "linux";
    h.setTerminal(managed({ exitCode: null, signal }));
    const r = await h.run();
    assert.equal(
      diagnostic(r),
      `exit code -1 ${stderrLabel}: managed command wait failed\nsignal: ${text}`,
    );
  });

test("negative: a signal observation on win32 reads as the exit status of the termination call", async () => {
  const h = harness();
  h.ops.platform = "win32";
  h.setTerminal(managed({ exitCode: null, signal: "SIGTERM" }));
  const r = await h.run();
  assert.equal(
    diagnostic(r),
    `exit code -1 ${stderrLabel}: managed command wait failed\nexit status 1`,
  );
});

test("negative: a large exit code prints in hexadecimal on win32 only", async () => {
  for (const [platform, state] of [
    ["win32", "0xc0000005"],
    ["linux", "3221225477"],
  ] as const) {
    const h = harness();
    h.ops.platform = platform;
    h.setTerminal(managed({ exitCode: 0xc0000005 }));
    const r = await h.run();
    assert.equal(
      diagnostic(r),
      `exit code 3221225477 ${stderrLabel}: managed command wait failed\nexit status ${state}`,
    );
  }
  const h = harness();
  h.ops.platform = "win32";
  h.setTerminal(managed({ exitCode: 0xffff }));
  assert.match(diagnostic(await h.run()), /\nexit status 65535$/);
});

for (const [platform, signal, state] of [
  ["win32", "SIGTERM", "exit status 1"],
  ["linux", "SIGKILL", "signal: killed"],
] as const)
  test(`negative: own deadline that killed a running child on ${platform} leads with the deadline, then the wait failure`, async () => {
    const h = harness();
    h.ops.platform = platform;
    h.observeTerminalDespiteAbort();
    h.setTerminal(managed({ exitCode: null, signal, cancelled: true }));
    h.actions.set("wait", () => h.advance(100));
    const r = await h.run();
    assert.equal(
      diagnostic(r),
      `context deadline exceeded\nmanaged command wait failed\n${state}`,
    );
    assert.equal(r.failure, "timeout");
    assert.equal(r.cancelled, false);
    assert.ok(errorLeaves(r).includes(h.spec?.signal?.reason));
  });

// oracle: TestRawTransportTimeoutCleansWorkspace
test("negative: own deadline during a running child fails and still releases the staged workspace", async () => {
  const h = harness();
  h.actions.set("wait", () => h.advance(100));
  const r = await h.run();
  assert.equal(r.failure, "timeout");
  assert.ok(r.errors.length);
  assert.equal(h.simulatedChildStarts, 1);
  assert.ok(h.calls.includes("stage.release"), "staged workspace released");
  assert.equal(h.stageOwned, false);
});

test("negative: own deadline that expired before a child existed is the deadline line alone", async () => {
  const h = harness();
  h.observeTerminalDespiteAbort();
  h.setTerminal(managed({ exitCode: null, cancelled: true }));
  h.actions.set("stage", () => h.advance(100));
  const r = await h.run();
  assert.equal(h.simulatedChildStarts, 0);
  assert.equal(diagnostic(r), "context deadline exceeded");
  assert.equal(r.failure, "timeout");
});

test("negative: own deadline after the child exited by itself keeps the exit status and no exit label", async () => {
  const h = harness();
  h.ops.platform = "linux";
  h.observeTerminalDespiteAbort();
  h.setTerminal(managed({ exitCode: 3 }));
  h.actions.set("wait", () => h.advance(100));
  const r = await h.run();
  assert.equal(
    diagnostic(r),
    "context deadline exceeded\nmanaged command wait failed\nexit status 3",
  );
});

// Settled (#5): a child that already exited cleanly with exit code 0 and no
// failure flags or recorded errors stays a success in runProvider even if the
// deadline scope ticks past meanwhile, avoiding discarding completed paid calls.
// Callers (such as src/run/run.ts) still enforce post-invocation budgets and
// publication handoffs explicitly.
test("an ended scope after a clean exit 0 stays a success", async () => {
  const h = harness();
  h.observeTerminalDespiteAbort();
  h.setTerminal(managed({ exitCode: 0 }));
  h.actions.set("wait", () => h.advance(100));
  const r = await h.run();
  assert.equal(diagnostic(r), "");
  assert.deepEqual(r.errors, []);
  assert.equal(r.failure, undefined);
  assert.equal(r.cancelled, false);
});

test("negative: an owner that recorded the abort reason does not print the deadline line twice", async () => {
  const h = harness();
  h.actions.set("wait", () => h.advance(100));
  const r = await h.run();
  assert.equal(diagnostic(r), "context deadline exceeded");
});

test("negative: parent cancellation of a running child reads as Go's cancelled context with its cause", async () => {
  const h = harness();
  h.ops.platform = "win32";
  h.observeTerminalDespiteAbort();
  h.setTerminal(
    managed({ exitCode: null, signal: "SIGTERM", cancelled: true }),
  );
  const reason = new Error("interrupt signal received");
  h.actions.set("wait", () => h.parent.abort(reason));
  const r = await h.run();
  assert.equal(
    diagnostic(r),
    "context canceled\ninterrupt signal received\nmanaged command wait failed\nexit status 1",
  );
  assert.equal(r.cancelled, true);
  assert.equal(r.failure, undefined);
  assert.ok(errorLeaves(r).includes(reason));
});

test("negative: parent cancellation without a reason, or by a deadline, carries no cause line", async () => {
  for (const [abort, text] of [
    [(parent: AbortController) => parent.abort(), "context canceled"],
    [
      (parent: AbortController) =>
        parent.abort(new DOMException("parent deadline", "TimeoutError")),
      "context deadline exceeded",
    ],
  ] as const) {
    // Without a budget the parent's signal is the scope itself.
    const h = harness(0);
    h.observeTerminalDespiteAbort();
    h.setTerminal(managed({ exitCode: null, cancelled: true }));
    h.actions.set("stage", () => abort(h.parent));
    const r = await h.run();
    assert.equal(diagnostic(r), text);
    assert.equal(r.cancelled, true);
    assert.ok(errorLeaves(r).includes(h.parent.signal.reason));
  }
});

const readerPrompt = Uint8Array.of(0, 255, 13, 10, 128, 65);
const readerStaged = "/stage/current/packet";
const badFd = 1_000_000_000;

function isClosed(fd: number): boolean {
  try {
    fstatSync(fd);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EBADF";
  }
}

function readerHarness(lane: Lane, files: { mcp?: string } = {}) {
  const h = harness();
  const dir = mkdtempSync(path.join(tmpdir(), "agentics-run-reader-"));
  const logPath = path.join(dir, `${lane}.reader.jsonl`);
  const mcpPath = path.join(dir, files.mcp ?? `${lane}.mcp.json`);
  const log = openSync(logPath, "wx");
  const mcp = openSync(mcpPath, "wx");
  h.request.lane = lane;
  h.request.reader = {
    script: "/engine/src/reader/server.ts",
    pageBytes: readerPageBytes.get(lane)!,
    log: { path: logPath, fd: log },
    mcpConfig: { path: mcpPath, fd: mcp },
  };
  const prompts: Uint8Array[] = [];
  const argvRoots: (string | undefined)[] = [];
  h.ops.buildArgv = (r, root) => {
    h.calls.push("argv");
    assert.equal(r, h.request);
    argvRoots.push(root);
    return buildArgv(r, "linux", root);
  };
  const preparePrompt = h.ops.preparePrompt;
  h.ops.preparePrompt = async (input) => {
    prompts.push(input);
    return preparePrompt(readerPrompt);
  };
  const close = h.ops.close;
  h.ops.close = async (fd) => {
    if (fd !== log && fd !== mcp) return close(fd);
    h.calls.push(fd === log ? "log.close" : "mcp.close");
    closeSync(fd);
  };
  return {
    h,
    dir,
    log,
    mcp,
    logPath,
    mcpPath,
    prompts,
    argvRoots,
    cleanup: () => {
      for (const fd of [log, mcp])
        try {
          closeSync(fd);
        } catch {
          // Already closed by the run.
        }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("the reader paragraph starts on a new line and names both reader tools", () => {
  assert.ok(READER_PARAGRAPH.startsWith("\n"));
  assert.ok(READER_PARAGRAPH.endsWith("\n"));
  for (const phrase of [
    "read_packet_file",
    "list_packet_files",
    "replace",
    "every page",
    "target",
    "bank",
    "in part",
  ])
    assert.ok(READER_PARAGRAPH.includes(phrase), phrase);
  assert.ok(
    !READER_PARAGRAPH.includes("rubric"),
    "subject reader paragraph must not mention the rubric",
  );
});

for (const lane of ["claude", "codex", "copilot"] as const)
  test(`${lane} reader: stage, write the config, close both handles, append the paragraph, then build argv`, async () => {
    const r = readerHarness(lane);
    try {
      const result = await r.h.run();
      assert.deepEqual(result.errors, []);
      assert.deepEqual(r.h.calls, [
        "lookup",
        "stage",
        "pre",
        "mcp.close",
        "log.close",
        "read",
        "prompt",
        "argv",
        ...order.slice(order.indexOf("managed")),
      ]);
      assert.ok(isClosed(r.log), "log handle closed");
      assert.ok(isClosed(r.mcp), "config handle closed");
      assert.deepEqual(r.argvRoots, [readerStaged]);
      assert.deepEqual(
        r.h.spec?.args,
        buildArgv(r.h.request, "linux", readerStaged),
      );
      if (lane === "codex")
        assert.ok(
          r.h.spec?.args.some((arg) => arg.includes(`'${readerStaged}'`)),
          "argv holds the staged root",
        );
      else
        assert.ok(
          r.h.spec?.args.some((arg) => arg.endsWith(r.mcpPath)),
          "argv names the config file",
        );
      assert.deepEqual(r.prompts, [
        Buffer.concat([readerPrompt, Buffer.from(READER_PARAGRAPH)]),
      ]);
      const config = readFileSync(r.mcpPath, "utf8");
      assert.equal(config, readerMcpConfig(r.h.request, readerStaged));
      const server = JSON.parse(config).mcpServers.packet;
      assert.equal(server.type, lane === "claude" ? undefined : "local");
      assert.equal(server.command, process.execPath);
      assert.deepEqual(server.args, [
        "/engine/src/reader/server.ts",
        "--root",
        readerStaged,
        "--page-bytes",
        String(readerPageBytes.get(lane)),
        "--log",
        r.logPath,
      ]);
      assert.equal(readFileSync(r.logPath, "utf8"), "");
    } finally {
      r.cleanup();
    }
  });

test("reader: a spawn failure still closes both reader handles", async () => {
  const r = readerHarness("codex");
  try {
    r.h.failures.set("managed", new Error("sentinel spawn"));
    const result = await r.h.run();
    assert.match(diagnostic(result), /sentinel spawn/);
    assert.ok(isClosed(r.log));
    assert.ok(isClosed(r.mcp));
    assert.equal(r.h.stageOwned, false);
  } finally {
    r.cleanup();
  }
});

test("reader: a staging failure closes both handles and writes no config", async () => {
  const r = readerHarness("claude");
  try {
    r.h.failures.set("stage", new Error("sentinel stage"));
    const result = await r.h.run();
    assert.match(diagnostic(result), /sentinel stage/);
    assert.ok(!r.h.calls.includes("argv"));
    assert.ok(!r.h.calls.includes("read"));
    assert.ok(isClosed(r.log));
    assert.ok(isClosed(r.mcp));
    assert.equal(readFileSync(r.mcpPath, "utf8"), "");
  } finally {
    r.cleanup();
  }
});

test("reader: a config write failure names the config file and still closes the log", async () => {
  const r = readerHarness("copilot");
  try {
    closeSync(r.mcp);
    r.h.request.reader!.mcpConfig.fd = badFd;
    const result = await r.h.run();
    assert.ok(diagnostic(result).includes(r.mcpPath), diagnostic(result));
    assert.ok(!r.h.calls.includes("managed"));
    assert.ok(isClosed(r.log));
  } finally {
    r.cleanup();
  }
});

test("reader: Copilot on a non-Windows host launches with a config path holding batch metacharacters", async () => {
  const r = readerHarness("copilot", { mcp: "copilot(1)&a%b.mcp.json" });
  try {
    r.h.ops.platform = "linux";
    const result = await r.h.run();
    assert.deepEqual(result.errors, []);
    assert.ok(r.h.calls.includes("managed"), "the child was launched");
    // The Windows launcher validates the argv it receives (`process/resolve.ts`).
    assert.ok(
      r.h.spec?.args.some((arg) => arg.endsWith("copilot(1)&a%b.mcp.json")),
      "argv carries the config path unchanged",
    );
    assert.ok(isClosed(r.log));
    assert.ok(isClosed(r.mcp));
  } finally {
    r.cleanup();
  }
});

test("reader: a reader handle that fails to close is named by its own path", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "agentics-run-reader-close-"));
  try {
    const promptFile = path.join(dir, "prompt.md");
    writeFileSync(promptFile, "prompt\n");
    const stdoutPath = path.join(dir, "claude.stdout");
    const stderrPath = path.join(dir, "claude.stderr");
    const mcpPath = path.join(dir, "claude.mcp.json");
    const logPath = path.join(dir, "claude.reader.jsonl");
    const mcp = openSync(mcpPath, "wx");
    const staged = mkdtempSync(path.join(dir, "stage-"));
    const result = await runProvider({
      lane: "claude",
      model: "m",
      packetDir: "/unused",
      promptFile,
      artifactWrites: [],
      timeoutMs: 60_000,
      executable: process.execPath,
      env: { SYSTEMROOT: process.env.SYSTEMROOT ?? "" },
      stdout: { path: stdoutPath, fd: openSync(stdoutPath, "w") },
      stderr: { path: stderrPath, fd: openSync(stderrPath, "w") },
      stage: async () => ({ dir: staged, release: async () => {} }),
      reader: {
        script: "/engine/server.ts",
        pageBytes: 48000,
        log: { path: logPath, fd: badFd },
        mcpConfig: { path: mcpPath, fd: mcp },
      },
    });
    const text = diagnostic(result);
    assert.ok(text.includes(logPath), text);
    assert.ok(!text.includes(mcpPath), text);
    assert.ok(isClosed(mcp));
    assert.equal(result.exitCode, null, "no provider was launched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reader artifact lanes append declared-output write instructions and keep write sandbox flags for Codex and Claude", async () => {
  assert.equal(readerArtifactParagraph([]), "");
  assert.doesNotMatch(READER_PARAGRAPH, /using the working directory/);

  const declared = [
    "outputs/control/skills/triage/SKILL.md",
    "outputs/control/skills/triage/references/intake.md",
  ];
  for (const lane of ["codex", "claude"] as const) {
    const r = readerHarness(lane);
    try {
      r.h.request.artifactWrites = declared;
      const result = await r.h.run();
      assert.deepEqual(result.errors, []);
      assert.deepEqual(r.prompts, [
        Buffer.concat([
          readerPrompt,
          Buffer.from(READER_PARAGRAPH),
          Buffer.from(readerArtifactParagraph(declared)),
        ]),
      ]);
      const delivered = r.prompts[0]!.toString("utf8");
      assert.match(
        delivered,
        /packet-reader restriction applies only to reading packet files/i,
      );
      for (const outputPath of declared)
        assert.ok(delivered.includes(outputPath), outputPath);
      if (lane === "codex") {
        assert.equal(
          r.h.spec?.args[r.h.spec.args.indexOf("--sandbox") + 1],
          "workspace-write",
        );
      } else {
        assert.ok(r.h.spec?.args.includes("Write(./outputs/**)"));
        assert.ok(r.h.spec?.args.includes("Edit(./outputs/**)"));
      }
    } finally {
      r.cleanup();
    }
  }
});

test("grader reader role appends GRADER_READER_PARAGRAPH and disables Codex shell_tool while preserving schema flags", async () => {
  assert.ok(GRADER_READER_PARAGRAPH.startsWith("\n"));
  assert.ok(GRADER_READER_PARAGRAPH.endsWith("\n"));
  for (const phrase of [
    "read_packet_file",
    "list_packet_files",
    "UTF-8",
    "_eval/subject-response.txt",
    "_eval/bank.md",
    "_eval/reader-receipts.json",
  ])
    assert.ok(GRADER_READER_PARAGRAPH.includes(phrase), phrase);
  assert.doesNotMatch(GRADER_READER_PARAGRAPH, /fails incomplete_read/);

  for (const lane of ["claude", "codex", "copilot"] as const) {
    const r = readerHarness(lane);
    try {
      r.h.request.reader!.role = "grader";
      if (lane === "codex")
        r.h.request.outputSchemaPath = "/out/codex.schema.json";
      if (lane === "claude") r.h.request.jsonSchema = '{"type":"object"}';
      const result = await r.h.run();
      assert.deepEqual(result.errors, []);
      assert.deepEqual(r.prompts, [
        Buffer.concat([readerPrompt, Buffer.from(GRADER_READER_PARAGRAPH)]),
      ]);
      const args = r.h.spec?.args ?? [];
      if (lane === "codex") {
        assert.ok(
          args.includes("--disable") &&
            args[args.indexOf("--disable") + 1] === "shell_tool",
          "Codex grader reader must disable shell_tool",
        );
        assert.ok(
          args.some((arg) => arg.startsWith("mcp_servers.packet={")),
          "Codex grader reader must wire mcp_servers.packet",
        );
        assert.ok(args.includes("--output-schema"));
      } else if (lane === "claude") {
        assert.ok(args.includes("--mcp-config"));
        assert.ok(args.includes("--json-schema"));
        assert.ok(!args.includes("--safe-mode"));
      } else {
        assert.ok(args.includes("--additional-mcp-config"));
        assert.ok(args.includes("--available-tools"));
      }
    } finally {
      r.cleanup();
    }
  }

  // Negative check: without reader, Codex leaves shell_tool enabled and omits mcp_servers.packet.
  const withoutReader = buildArgv(
    {
      lane: "codex",
      model: "gpt-6-luna",
      packetDir: "/stage/work",
      promptFile: "/stage/grader.md",
      artifactWrites: [],
      outputSchemaPath: "/out/codex.schema.json",
      timeoutMs: 60_000,
      stdout: { path: "/out/codex.grader.stdout.txt", fd: -1 },
      stderr: { path: "/out/codex.grader.stderr.txt", fd: -1 },
    },
    "win32",
  );
  assert.ok(!withoutReader.includes("shell_tool"));
  assert.ok(!withoutReader.some((arg) => arg.startsWith("mcp_servers.packet")));
});
