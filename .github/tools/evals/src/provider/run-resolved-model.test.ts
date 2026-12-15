import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { compileFunction } from "node:vm";
import {
  runProvider,
  type ProviderOperations,
  type ProviderManagedResult,
  type ProviderManagedSpec,
} from "./run.ts";
import { resolvedModel } from "./resolved-model.ts";
import type { ProviderRequest } from "./types.ts";

// Synthetic documentation-derived envelope, not a captured provider response.
// https://code.claude.com/docs/en/agent-sdk/typescript#sdkresultmessage
// Root verified 2026-11-09. modelUsage can include internal/subagent calls;
// the selected key is display only, never attribution or model-pin proof.
const displayed = "synthetic-retained-display-model";
const envelope = (model: string) =>
  Buffer.from(
    JSON.stringify({
      type: "result",
      subtype: "success",
      modelUsage: { [model]: {} },
      result: JSON.stringify({
        type: "result",
        modelUsage: { "synthetic-answer-decoy": {} },
      }),
    }),
  );

function leaves(value: unknown): unknown[] {
  if (value instanceof AggregateError) return value.errors.flatMap(leaves);
  if (value instanceof Error && value.cause !== undefined)
    return leaves(value.cause);
  return [value];
}

function harness() {
  const calls: string[] = [];
  const failures = new Map<string, unknown>();
  const actions = new Map<string, () => void>();
  const parent = new AbortController();
  let time = 0;
  let timerActive = false;
  let readCount = 0;
  let spec: ProviderManagedSpec | undefined;
  let retained: Uint8Array = envelope("synthetic-before-redaction");
  let afterRedaction: Uint8Array = envelope(displayed);
  const scheduled: number[] = [];
  const terminal: ProviderManagedResult = {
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
  };
  function step(name: string) {
    calls.push(name);
    actions.get(name)?.();
    if (failures.has(name)) throw failures.get(name);
  }
  const removeListener = parent.signal.removeEventListener.bind(parent.signal);
  parent.signal.removeEventListener = (
    ...args: Parameters<AbortSignal["removeEventListener"]>
  ) => {
    removeListener(...args);
    step("listener.detach");
  };
  const request: ProviderRequest = {
    lane: "claude",
    model: "synthetic-requested-model",
    packetDir: "/packet",
    promptFile: "/prompt",
    artifactWrites: [],
    env: {},
    timeoutMs: 100,
    signal: parent.signal,
    stdout: { path: "/retained/stdout", fd: 101 },
    stderr: { path: "/retained/stderr", fd: 102 },
    stage: async () => {
      step("stage");
      return { dir: "/stage", release: async () => step("stage.release") };
    },
    preExecution: async () => step("pre"),
    postExecution: async () => step("post"),
    verify: async () => step("verify"),
  };
  const ops: ProviderOperations = {
    buildArgv: () => [],
    lookup: () => "/inert-provider",
    parentEnv: () => ({}),
    parentCwd: () => "/parent",
    readPrompt: async () => new Uint8Array(),
    preparePrompt: async () => ({
      fd: 103,
      path: "/inert-prompt",
      release: async () => step("input.release"),
    }),
    startManaged: (value) => {
      spec = value;
      step("managed");
      return {
        wait: async () => {
          time += 4;
          step("wait");
          return terminal;
        },
      };
    },
    close: async (fd) => {
      assert.ok(fd === 101 || fd === 102);
      step(fd === 101 ? "stdout.close" : "stderr.close");
    },
    redactFile: async (path) => {
      assert.ok(path === request.stdout.path || path === request.stderr.path);
      step(path === request.stdout.path ? "stdout.redact" : "stderr.redact");
      if (path === request.stdout.path) retained = afterRedaction;
      return [
        {
          name: "ANTHROPIC_API_KEY",
          count: path === request.stdout.path ? 2 : 7,
        },
      ];
    },
    readRetainedStdout: async (path) => {
      readCount++;
      assert.equal(
        path,
        request.stdout.path,
        "read retained raw stdout path, not parsed answer",
      );
      step("retained.read");
      return retained;
    },
    now: () => time,
    scheduleDeadline: (delay) => {
      scheduled.push(delay);
      timerActive = true;
      return () => {
        timerActive = false;
        step("timer.cancel");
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
    terminal,
    scheduled,
    get reads() {
      return readCount;
    },
    get timerActive() {
      return timerActive;
    },
    get spec() {
      return spec;
    },
    get raw() {
      return retained;
    },
    setRaw(bytes: Uint8Array) {
      afterRedaction = bytes;
    },
    advance(ms: number) {
      time += ms;
    },
    async run(selected = ops) {
      const result = await runProvider(request, selected);
      assert.equal(timerActive, false, "deadline cancellation attempted");
      assert.equal(
        getEventListeners(parent.signal, "abort").length,
        0,
        "parent listener detached",
      );
      return result;
    },
  };
}

test("real provider attaches only the redacted retained-envelope model, never answer text or requested model", async () => {
  const h = harness();
  const raw = envelope(displayed);
  const before = Buffer.from(raw);
  h.setRaw(raw);
  assert.equal(resolvedModel("claude", raw), displayed);
  const result = await h.run();
  assert.equal(result.resolvedModel, displayed);
  assert.deepEqual(result.errors, []);
  assert.equal(result.failure, undefined);
  assert.equal(result.cancelled, false);
  assert.equal(result.stdoutPath, h.request.stdout.path);
  assert.equal(result.stderrPath, h.request.stderr.path);
  assert.deepEqual(result.redactions, [
    { name: "ANTHROPIC_API_KEY", count: 2 },
  ]);
  assert.deepEqual(raw, before, "extractor must not change retained bytes");
  assert.equal(h.reads, 1);
});

test("capture follows hooks, resources and both redactions inside the original scope without extending native duration", async () => {
  const h = harness();
  h.actions.set("retained.read", () => {
    assert.equal(h.timerActive, true);
    assert.equal(getEventListeners(h.parent.signal, "abort").length, 1);
    assert.equal(h.spec?.signal?.aborted, false);
    h.advance(40);
  });
  const result = await h.run();
  assert.deepEqual(h.calls, [
    "stage",
    "pre",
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
    "retained.read",
    "timer.cancel",
    "listener.detach",
  ]);
  assert.equal(result.resolvedModel, displayed);
  assert.equal(result.durationMs, 4);
  assert.deepEqual(h.scheduled, [100]);
  assert.equal(
    h.spec?.timeoutMs,
    undefined,
    "managed entry must not restart the budget",
  );
});

test("supplied legacy operations without a reader perform no implicit capture or I/O", async () => {
  const h = harness();
  delete h.ops.readRetainedStdout;
  const result = await h.run();
  assert.equal(h.reads, 0);
  assert.equal(result.resolvedModel, undefined);
  assert.deepEqual(result.errors, []);
});

test("invalid runtime lane rejects before launch and capture while finalizing acquired resources", async () => {
  const h = harness();
  h.request.lane = "unknown" as ProviderRequest["lane"];
  const redactions: [string, readonly unknown[]][] = [];
  const redact = h.ops.redactFile;
  h.ops.redactFile = async (path, secrets) => {
    redactions.push([path, [...secrets]]);
    return redact(path, secrets);
  };
  const result = await h.run();
  assert.ok(result.errors.length > 0, "invalid lane must be rejected");
  assert.equal(result.failure, "process");
  assert.equal(result.cancelled, false);
  assert.equal(result.exitCode, null);
  assert.equal(h.spec, undefined, "invalid lane must not launch managed work");
  assert.equal(h.reads, 0);
  assert.equal(Object.hasOwn(result, "resolvedModel"), false);
  assert.deepEqual(redactions, [
    [h.request.stdout.path, []],
    [h.request.stderr.path, []],
  ]);
  assert.deepEqual(h.calls, [
    "stage",
    "pre",
    "input.release",
    "stdout.close",
    "stderr.close",
    "stage.release",
    "stdout.redact",
    "stderr.redact",
    "timer.cancel",
    "listener.detach",
  ]);
});

for (const lane of ["codex", "copilot"])
  test(`${lane} uses the supplied raw reader uniformly but attaches no unconfirmed field`, async () => {
    const h = harness();
    h.request.lane = lane as ProviderRequest["lane"];
    const result = await h.run();
    assert.equal(h.reads, 1);
    assert.equal(result.resolvedModel, undefined);
    assert.deepEqual(result.errors, []);
  });

for (const [name, bytes] of [
  ["malformed", Buffer.from("not JSON")],
  ["missing map", Buffer.from('{"type":"result"}')],
  [
    "invalid UTF8 model",
    Buffer.concat([
      Buffer.from('{"type":"result","modelUsage":{"'),
      Buffer.from([0xff]),
      Buffer.from('":{}}}'),
    ]),
  ],
] as const)
  test(`successful retained read with ${name} remains success without a model or byte mutation`, async () => {
    const h = harness();
    h.setRaw(bytes);
    const before = Buffer.from(bytes);
    const result = await h.run();
    assert.equal(h.reads, 1);
    assert.equal(result.resolvedModel, undefined);
    assert.deepEqual(result.errors, []);
    assert.equal(result.failure, undefined);
    assert.deepEqual(bytes, before);
  });

for (const boundary of [
  "stage",
  "pre",
  "wait",
  "post",
  "verify",
  "input.release",
  "stdout.close",
  "stderr.close",
  "stage.release",
  "stdout.redact",
  "stderr.redact",
])
  test(`failure at ${boundary} prevents capture while remaining finalizers run`, async () => {
    const h = harness();
    const cause = new Error(`synthetic ${boundary} failure`);
    h.failures.set(boundary, cause);
    const result = await h.run();
    assert.equal(h.reads, 0);
    assert.equal(result.resolvedModel, undefined);
    assert.ok(result.errors.flatMap(leaves).includes(cause));
    assert.equal(result.failure, "process");
    assert.deepEqual(h.calls.slice(-4), [
      "stdout.redact",
      "stderr.redact",
      "timer.cancel",
      "listener.detach",
    ]);
  });

test("managed terminal failure prevents retained capture", async () => {
  const h = harness();
  h.terminal.exitCode = 7;
  const result = await h.run();
  assert.equal(h.reads, 0);
  assert.equal(result.resolvedModel, undefined);
  assert.equal(result.failure, "process");
  assert.ok(result.errors.length > 0);
});

for (const boundary of ["timer.cancel", "listener.detach"])
  test(`tentative model is discarded if final ${boundary} fails after capture`, async () => {
    const h = harness();
    const cause = new Error(`synthetic ${boundary} failure`);
    h.failures.set(boundary, cause);
    const result = await h.run();
    assert.equal(h.reads, 1, "read precedes scope teardown");
    assert.equal(result.resolvedModel, undefined);
    assert.ok(result.errors.flatMap(leaves).includes(cause));
    assert.equal(result.failure, "process");
    assert.deepEqual(h.calls.slice(-3), [
      "retained.read",
      "timer.cancel",
      "listener.detach",
    ]);
  });

for (const kind of ["parent", "own"] as const)
  test(`successful retained read with late ${kind} cancellation preserves nil-error success`, async () => {
    const h = harness();
    const reason = new Error("synthetic late parent");
    h.actions.set("retained.read", () =>
      kind === "parent" ? h.parent.abort(reason) : h.advance(100),
    );
    const result = await h.run();
    assert.equal(result.resolvedModel, displayed);
    assert.deepEqual(result.errors, []);
    assert.equal(result.failure, undefined);
    assert.equal(result.cancelled, false);
    assert.equal(
      h.spec?.signal?.aborted,
      true,
      "original scope observes cancellation or elapsed own deadline",
    );
    if (kind === "parent") assert.equal(h.spec?.signal?.reason, reason);
  });

for (const kind of ["process", "own", "parent-and-own"] as const)
  test(`retained read rejection preserves original cause and ${kind} category`, async () => {
    const h = harness();
    const cause = new Error("synthetic retained read failure");
    h.failures.set("retained.read", cause);
    h.actions.set("retained.read", () => {
      if (kind !== "process") h.advance(100);
      if (kind === "parent-and-own")
        h.parent.abort(new Error("synthetic parent"));
    });
    const result = await h.run();
    assert.ok(
      result.errors.flatMap(leaves).includes(cause),
      "reader cause cannot be swallowed as optional parse absence",
    );
    assert.equal(result.resolvedModel, undefined);
    assert.equal(
      result.failure,
      kind === "process" ? "process" : kind === "own" ? "timeout" : undefined,
    );
    assert.equal(result.cancelled, kind === "parent-and-own");
    assert.deepEqual(h.calls.slice(-3), [
      "retained.read",
      "timer.cancel",
      "listener.detach",
    ]);
  });

for (const value of [
  {
    toString() {
      throw new Error("synthetic rendering trap");
    },
  },
  Symbol("synthetic read rejection"),
])
  test(`unknown retained read rejection ${typeof value} keeps cause and cannot interrupt cleanup`, async () => {
    const h = harness();
    h.failures.set("retained.read", value);
    const result = await h.run();
    assert.ok(result.errors.flatMap(leaves).includes(value));
    assert.equal(result.failure, "process");
    assert.equal(result.resolvedModel, undefined);
    assert.deepEqual(h.calls.slice(-3), [
      "retained.read",
      "timer.cancel",
      "listener.detach",
    ]);
  });

test("retained read error precedes both teardown errors with original ordered causes", async () => {
  const h = harness();
  const causes = ["retained.read", "timer.cancel", "listener.detach"].map(
    (boundary) => {
      const cause = new Error(`synthetic ${boundary}`);
      h.failures.set(boundary, cause);
      return cause;
    },
  );
  const result = await h.run();
  assert.deepEqual(result.errors.flatMap(leaves), causes);
  assert.equal(result.resolvedModel, undefined);
  assert.equal(result.failure, "process");
});

// Only actual source text is read from disk. No retained output, descriptor or
// native helper is opened. Execute the real default composition with inert
// import bindings, then pass its returned operations to the real runProvider.
const runSource = readFileSync(new URL("./run.ts", import.meta.url), "utf8");
const defaultStart = runSource.indexOf("function defaultOperations(");
const defaultClose = "\n}";
const defaultEnd = runSource.indexOf(defaultClose, defaultStart);
assert.ok(defaultStart >= 0 && defaultEnd > defaultStart);
// Mutation instrumentation prepends helper functions to the module and calls them from inside defaultOperations.
// The copy compiled below does not share that scope, so it receives the same helper declarations. They share the
// instrumentation global with the module, which keeps the active mutant and coverage identical for both. Plain
// source has no such helpers and this stays empty.
const instrumentationHelpers = [
  ...runSource.matchAll(/^function stry(?:NS|Cov|MutAct)_\w+\(.*?^}$/gms),
]
  .map((match) => match[0])
  .join("\n");
const defaultBody =
  instrumentationHelpers +
  "\n" +
  stripTypeScriptTypes(
    runSource.slice(defaultStart, defaultEnd + defaultClose.length),
    {
      mode: "strip",
    },
  );

test("actual defaultOperations composition supplies the retained raw reader to the real consumer", async () => {
  const h = harness();
  const bindings = {
    buildArgv: h.ops.buildArgv,
    lookPath: h.ops.lookup,
    resolveExecutable: h.ops.lookup,
    process: { platform: "inert", env: {}, cwd: () => "/parent" },
    readFile: h.ops.readPrompt,
    nodeFsPath: (path: string) => path,
    fromNodeError: (_op: string, _path: string, error: unknown) => error,
    promptInput: h.ops.preparePrompt,
    startManaged: h.ops.startManaged,
    closeFd: (fd: number, done: (error?: unknown) => void) => {
      void h.ops.close(fd).then(() => done(), done);
    },
    redactFile: h.ops.redactFile,
    readRetainedStdout: h.ops.readRetainedStdout,
    performance: { now: h.ops.now },
    scheduleDeadline: h.ops.scheduleDeadline,
  };
  const actualDefaults = compileFunction(
    defaultBody + "\nreturn defaultOperations;",
    Object.keys(bindings),
  )(...Object.values(bindings)) as (
    request: ProviderRequest,
  ) => ProviderOperations;
  const result = await h.run(actualDefaults(h.request));
  assert.equal(
    result.resolvedModel,
    displayed,
    "actual default composition must consume retained raw stdout",
  );
  assert.equal(h.reads, 1);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(h.calls.slice(-5), [
    "stdout.redact",
    "stderr.redact",
    "retained.read",
    "timer.cancel",
    "listener.detach",
  ]);
});

function compiledLookup(platform: string) {
  const calls: { function: string; name: string; env: unknown }[] = [];
  const unused = () => {
    throw new Error("outside the lookup under test");
  };
  const bindings = {
    buildArgv: unused,
    lookPath: (name: string, context: { env: unknown }) => {
      calls.push({ function: "lookPath", name, env: context.env });
      return `/shim/${name}`;
    },
    resolveExecutable: (
      name: string,
      _cwd: string,
      context: { env: unknown },
    ) => {
      calls.push({ function: "resolveExecutable", name, env: context.env });
      return `/exact/${name}`;
    },
    process: { platform, env: {}, cwd: () => "/parent" },
    readFile: unused,
    nodeFsPath: unused,
    fromNodeError: unused,
    promptInput: unused,
    startManaged: unused,
    closeFd: unused,
    redactFile: unused,
    readRetainedStdout: unused,
    performance: { now: unused },
    scheduleDeadline: unused,
  };
  const defaults = compileFunction(
    defaultBody + "\nreturn defaultOperations;",
    Object.keys(bindings),
  )(...Object.values(bindings)) as (
    request: ProviderRequest,
  ) => ProviderOperations;
  const harnessRequest = harness().request;
  return {
    calls,
    lookup: (executable: string | undefined, env: Record<string, string>) =>
      defaults(harnessRequest).lookup(
        { ...harnessRequest, executable },
        env,
        "/parent",
      ),
  };
}

// The managed POSIX layer resolves a bare command against the ambient environment, so a
// bare explicit executable must already be resolved here against the supplied parent env.
test("negative: a bare explicit executable on POSIX is resolved against the supplied parent env", () => {
  const supplied = { PATH: "/shim" };
  const { calls, lookup } = compiledLookup("linux");
  assert.equal(lookup("claude", supplied), "/shim/claude");
  assert.deepEqual(calls, [
    { function: "lookPath", name: "claude", env: supplied },
  ]);
});

test("explicit executables with a separator, and every Windows explicit executable, keep exact-path resolution", () => {
  const supplied = { PATH: "/shim" };
  const posix = compiledLookup("linux");
  assert.equal(
    posix.lookup("/opt/bin/claude", supplied),
    "/exact//opt/bin/claude",
  );
  assert.equal(posix.lookup("./claude", supplied), "/exact/./claude");
  const windows = compiledLookup("win32");
  assert.equal(windows.lookup("claude", supplied), "/exact/claude");
  assert.deepEqual(
    [...posix.calls, ...windows.calls].map((call) => call.function),
    ["resolveExecutable", "resolveExecutable", "resolveExecutable"],
  );
});
