import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  watch,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import {
  runManaged,
  type ManagedSpec,
  type ManagedResult,
} from "../process/index.ts";
import {
  sandboxDouble,
  writeOfflineHookImage,
} from "../testing/hook-sandbox-double.ts";
import { removeWorkspaceTree } from "./cleanup.ts";
import {
  guardSandboxArgs,
  runHookBridge,
  type HookBridgeContext,
} from "./hook-bridge.ts";
import {
  createHookJournal,
  faultHookJournal,
  readHookJournal,
} from "./hook-journal.ts";
import { workspaceHookDefinition } from "./hook-profile.ts";
import { blockingHookReply } from "./hook-response.ts";

const original = Buffer.from(
  ' { "hook_event_name":"PreToolUse", "tool_name":"Write", "tool_input":{"path":"é🪶.txt","note":"PRIVATE_SENTINEL"} }\r\n',
);

function stage(t: TestContext) {
  const root = mkdtempSync(
    join(realpathSync.native(tmpdir()), "offline hook "),
  );
  t.after(() => removeWorkspaceTree(root));
  const privateDir = join(root, "private");
  const repoDir = join(root, "repo");
  const guardHome = join(privateDir, "guard");
  for (const dir of [privateDir, repoDir, guardHome, join(privateDir, "codex")])
    mkdirSync(dir, { mode: 0o700 });
  const platform = process.platform === "win32" ? "win32" : "darwin";
  const binary = join(privateDir, platform === "win32" ? "agx.exe" : "agx");
  const journal = createHookJournal(join(privateDir, "journal"));
  const context: HookBridgeContext = {
    journal,
    turn: 1,
    repoDir,
    privateDir,
    guardHome,
    binary,
    deadlineMs: 0,
    sandbox: {
      command: process.execPath,
      args: guardSandboxArgs(platform, privateDir, [join(root, "packet")]),
    },
  };
  writeFileSync(join(privateDir, "turn.json"), JSON.stringify(context));
  return context;
}

function copyRuntime(context: HookBridgeContext) {
  writeOfflineHookImage(
    context.binary,
    process.platform === "win32" ? "win32" : "darwin",
  );
}

async function invoke(
  context: HookBridgeContext,
  bytes: Buffer,
  leaveOpen = false,
) {
  const registration = JSON.parse(workspaceHookDefinition()).hooks.PreToolUse[0]
    .hooks[0];
  const bridge = join(import.meta.dirname, "hook-bridge.ts");
  assert.equal(
    registration.command,
    '"' + process.execPath + '" "' + bridge + '"',
  );
  const child = spawn(
    process.execPath,
    [join(import.meta.dirname, "../testing/hook-sandbox-double.ts"), bridge],
    {
      cwd: context.repoDir,
      windowsHide: true,
      timeout: registration.timeout * 1000,
      env: {
        SYSTEMROOT: process.env.SYSTEMROOT,
        CODEX_HOME: join(context.privateDir, "codex"),
        OPENAI_API_KEY: "PRIVATE_SENTINEL",
        GIT_DIR: "PRIVATE_SENTINEL",
        AGENTICS_EVAL_WORKSPACE_HOOK_ROOT: "PRIVATE_SENTINEL",
      },
    },
  );
  const closed = once(child, "close");
  let reply = "",
    stderr = "";
  let observed;
  child.stdout.on("data", (chunk) => {
    observed ??= readHookJournal(context.journal, context.turn);
    reply += chunk;
  });
  child.stderr.on("data", (chunk) => (stderr += chunk));
  if (leaveOpen) child.stdin.write(bytes);
  else child.stdin.end(bytes);
  const [code] = await closed;
  assert.equal(stderr, "");
  assert.equal(code, 0);
  return { reply, observed };
}

test("a real UTF-8 event reaches the isolated guard unchanged and settles before reply", async (t) => {
  const context = stage(t);
  copyRuntime(context);
  const { reply, observed } = await invoke(context, original);
  assert.equal(reply, "{}");
  assert.deepEqual(observed, {
    version: 1,
    status: "observed",
    events: [{ turn: 1, sequence: 1, outcome: "no_objection" }],
  });
  assert.deepEqual(
    readdirSync(context.privateDir).filter((name) =>
      name.startsWith("agentics-evals-stdin-"),
    ),
    [],
  );
});

test("an incomplete event cannot hold the pipe open past the turn deadline or cancellation", async (t) => {
  for (const cause of ["timeout", "cancel"]) {
    const context = { ...stage(t), deadlineMs: 1100 };
    writeFileSync(
      join(context.privateDir, "turn.json"),
      JSON.stringify(context),
    );
    const timer = new AbortController();
    const controller = new AbortController();
    const clock = t.mock.method(AbortSignal, "timeout", () => timer.signal);
    const input = new Readable({ read() {} });
    input.push(Buffer.from("{"));
    const decision = runHookBridge(context, input, runManaged, {
      now: () => 1000,
      signal: controller.signal,
    });
    clock.mock.restore();
    assert.equal(clock.mock.calls[0]?.arguments[0], 100);
    (cause === "timeout" ? timer : controller).abort();
    assert.ok(input.destroyed);
    assert.equal((await decision).reply, blockingHookReply);
    checkFault(context);
  }
});

test("a missing sandbox command faults without retaining the input", async (t) => {
  const context = stage(t);
  let terminal: ManagedResult | undefined;
  const result = await runHookBridge(
    context,
    Readable.from([original]),
    async (spec) => {
      terminal = await runManaged({
        ...spec,
        command: join(context.privateDir, "missing.exe"),
      });
      return terminal;
    },
  );
  assert.ok(terminal?.errors.length);
  assert.equal(terminal.targetPid, null);
  assert.equal(result.reply, blockingHookReply);
  checkFault(context);
});

test("the managed guard cannot hide overflow behind a valid 64 KiB prefix", async (t) => {
  const context = stage(t);
  copyRuntime(context);
  const result = await invoke(context, event("oversized.txt"));
  assert.equal(result.reply, blockingHookReply);
  checkFault(context);
});

test("a guard denial drops its private reason and permits a later event", async (t) => {
  const context = stage(t);
  copyRuntime(context);
  const denied = await invoke(context, event("denied.txt"));
  assert.equal(denied.reply, blockingHookReply);
  const recovery = await invoke(context, event("recovery.txt"));
  assert.equal(recovery.reply, "{}");
  assert.deepEqual(recovery.observed, {
    version: 1,
    status: "observed",
    events: [
      { turn: 1, sequence: 1, outcome: "deny" },
      { turn: 1, sequence: 2, outcome: "no_objection" },
    ],
  });
});

test("the registered production entry refuses even a staged offline turn", async (t) => {
  const context = stage(t);
  const child = spawn(
    process.execPath,
    [join(import.meta.dirname, "hook-bridge.ts")],
    {
      cwd: context.repoDir,
      windowsHide: true,
      env: {
        SYSTEMROOT: process.env.SYSTEMROOT,
        CODEX_HOME: join(context.privateDir, "codex"),
      },
    },
  );
  let response = "";
  child.stdout.on("data", (chunk) => (response += chunk));
  child.stdin.end(original);
  const [code] = await once(child, "close");
  assert.equal(response, blockingHookReply);
  assert.equal(code, 1);
  assert.equal(readHookJournal(context.journal, 1).status, "unobserved");
});

test("a stale or replaced active turn cannot launch or release a pass", async (t) => {
  for (const when of ["before", "during"]) {
    const context = stage(t);
    const advance = () =>
      writeFileSync(
        join(context.privateDir, "turn.json"),
        JSON.stringify({ ...context, turn: 2 }),
      );
    if (when === "before") advance();
    let calls = 0;
    const result = await runHookBridge(
      context,
      Readable.from([original]),
      async () => {
        calls++;
        advance();
        return cleanResult();
      },
    );
    assert.equal(calls, when === "before" ? 0 : 1);
    assert.equal(result.reply, blockingHookReply);
    checkFault(context);
  }
});

function event(path: string) {
  return Buffer.from(
    JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: "Write",
      tool_input: { path },
    }),
  );
}

test("cancellation waits for a blocked managed guard to exit before releasing its input", async (t) => {
  const context = stage(t);
  copyRuntime(context);
  const controller = new AbortController();
  const readyPath = join(context.guardHome, "blocked-ready");
  let blockedPid = 0;
  const watcher = watch(context.guardHome, () => {
    if (!existsSync(readyPath)) return;
    watcher.close();
    blockedPid = Number(readFileSync(readyPath, "utf8"));
    controller.abort();
  });
  t.after(() => watcher.close());
  let terminal: ManagedResult | undefined;
  let inputPresent = false;
  const run = sandboxDouble(context);
  const result = await runHookBridge(
    context,
    Readable.from([event("blocked.txt")]),
    async (spec) => {
      terminal = await run(spec);
      inputPresent = readdirSync(context.privateDir).some((name) =>
        name.startsWith("agentics-evals-stdin-"),
      );
      return terminal;
    },
    { signal: controller.signal },
  );
  assert.ok(controller.signal.aborted);
  assert.equal(terminal?.cancelled, true);
  assert.equal(terminal?.cleanupTimedOut, false);
  assert.ok(Number.isSafeInteger(blockedPid) && blockedPid > 0);
  if (terminal?.targetPid !== null)
    assert.equal(terminal?.targetPid, blockedPid);
  assert.throws(() => process.kill(blockedPid, 0), { code: "ESRCH" });
  assert.ok(inputPresent);
  assert.equal(result.reply, blockingHookReply);
  checkFault(context);
});

test("synthetic lane deadline caps the guard and rejects a pass after expiry", async (t) => {
  let now = 1000;
  const base = stage(t);
  const context = { ...base, deadlineMs: 1111 };
  writeFileSync(join(context.privateDir, "turn.json"), JSON.stringify(context));
  const timer = new AbortController();
  const clock = t.mock.method(AbortSignal, "timeout", () => timer.signal);
  let seen: ManagedSpec | undefined;
  let result;
  try {
    result = await runHookBridge(
      context,
      Readable.from([original]),
      async (spec) => {
        seen = spec;
        now = 1111;
        return cleanResult();
      },
      { now: () => now },
    );
  } finally {
    clock.mock.restore();
  }
  assert.equal(clock.mock.calls[0]?.arguments[0], 111);
  assert.equal(seen?.timeoutMs, 111);
  assert.equal(result.reply, blockingHookReply);
  checkFault(context);
});

test("changes during journal publication block the reply and preserve the completed observation", async (t) => {
  for (const change of ["abort", "deadline", "turn", "fault"]) {
    const context = stage(t);
    const controller = new AbortController();
    let now = 1000;
    let guardDone = false;
    let changed = false;
    const result = await runHookBridge(
      context,
      Readable.from([original]),
      async () => {
        guardDone = true;
        return cleanResult();
      },
      {
        signal: controller.signal,
        now: () => {
          // Queue at the final pre-publication check. The next await is
          // the real no-replace publisher, with no wall-clock scheduling.
          if (guardDone && !changed)
            queueMicrotask(() => {
              changed = true;
              if (change === "abort") controller.abort();
              if (change === "deadline") now += 25000;
              if (change === "turn")
                writeFileSync(
                  join(context.privateDir, "turn.json"),
                  JSON.stringify({ ...context, turn: 2 }),
                );
              if (change === "fault") faultHookJournal(context.journal);
            });
          return now;
        },
      },
    );
    assert.ok(changed);
    assert.deepEqual(
      result,
      { outcome: "error", reply: blockingHookReply },
      change,
    );
    assert.deepEqual(readHookJournal(context.journal, 1), {
      version: 1,
      status: "error",
      events: [{ turn: 1, sequence: 1, outcome: "no_objection" }],
    });
  }
});

function cleanResult(): ManagedResult {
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
    captured: { stdout: Buffer.from("{}"), stderr: Buffer.alloc(0) },
    launcherPid: null,
    targetPid: null,
  };
}

test("any non-clean terminal observation overrides a valid pass prefix", async (t) => {
  const failures: Partial<ManagedResult>[] = [
    { signal: "SIGTERM" },
    { timedOut: true },
    { cancelled: true },
    { stopped: true },
    { outputLimit: true },
    { pipeTimeout: true },
    { cleanupTimedOut: true },
    { errors: ["PRIVATE_SENTINEL"] },
    { errorCauses: [new Error()] },
    {
      captured: {
        stdout: Buffer.from("{}".padEnd(65537)),
        stderr: Buffer.alloc(0),
      },
    },
  ];
  const outcomes = [];
  for (const failure of failures) {
    const context = stage(t);
    const decision = await runHookBridge(
      context,
      Readable.from([original]),
      async () => ({ ...cleanResult(), ...failure }),
    );
    outcomes.push(decision.outcome, readHookJournal(context.journal, 1).status);
  }
  assert.deepEqual(outcomes, Array(failures.length * 2).fill("error"));
});

function checkFault(context: HookBridgeContext) {
  assert.deepEqual(readHookJournal(context.journal, 1), {
    version: 1,
    status: "error",
    events: [{ turn: 1, sequence: 1, outcome: "error" }],
  });
  assert.ok(
    !readdirSync(context.privateDir).some((name) =>
      name.startsWith("agentics-evals-stdin-"),
    ),
  );
}

test("invalid event bytes fault before any sandbox call", async (t) => {
  const calls: ManagedSpec[] = [];
  for (const bytes of [
    Buffer.alloc(0),
    Buffer.from("{}"),
    Buffer.from(original.toString().replace("PreToolUse", "PostToolUse")),
    Buffer.from(original.toString().replace('"Write"', '""')),
    Buffer.from(
      original.toString().replace('"tool_input":', '"tool_input":4,"other":'),
    ),
    Buffer.from(
      original.toString().replace('"tool_input":', '"tool_input":[],"other":'),
    ),
    Buffer.from(
      original
        .toString()
        .replace('"tool_input":', '"tool_input":{},"tool_input":'),
    ),
    Buffer.from(original.toString().replace('"Write"', '"\xff"'), "latin1"),
  ]) {
    const context = stage(t);
    const result = await runHookBridge(
      context,
      Readable.from([bytes]),
      async (spec) => {
        calls.push(spec);
        throw new Error("unreachable");
      },
    );
    assert.equal(result.reply, blockingHookReply);
    checkFault(context);
  }
  assert.equal(calls.length, 0);
});

const atLimit = Buffer.concat([
  original,
  Buffer.alloc(1024 * 1024 - original.length, 32),
]);

test("one byte above 1 MiB blocks without awaiting EOF, exactly 1 MiB passes", async (t) => {
  const context = stage(t);
  copyRuntime(context);
  assert.equal((await invoke(context, atLimit)).reply, "{}");
  const result = await invoke(
    context,
    Buffer.concat([atLimit, Buffer.from(" ")]),
    true,
  );
  assert.equal(result.reply, blockingHookReply);
  assert.deepEqual(result.observed, {
    version: 1,
    status: "error",
    events: [
      { turn: 1, sequence: 1, outcome: "no_objection" },
      { turn: 1, sequence: 2, outcome: "error" },
    ],
  });
});

test("guardSandboxArgs keeps workspace read-only, isolates config, carves out guardHome, and omits host denials on Windows", () => {
  const winArgs = guardSandboxArgs(
    "win32",
    "C:\\temp\\ws\\hooks-1",
    ["C:\\temp\\ws\\home"],
    ["C:\\host\\repo", "C:\\host\\packet"],
  );
  assert.ok(winArgs.includes("--ignore-user-config"));
  assert.ok(winArgs.includes("--ignore-rules"));
  const winFs =
    winArgs[winArgs.indexOf('default_permissions="eval_workspace"') + 2] ?? "";
  assert.ok(winFs.includes('":workspace_roots"={"."="read",".git"="read"}'));
  assert.ok(!winFs.includes('"."="write"'));
  assert.ok(
    winFs.includes(JSON.stringify("C:\\temp\\ws\\hooks-1") + '="none"'),
  );
  assert.ok(winFs.includes(JSON.stringify("C:\\temp\\ws\\home") + '="none"'));
  assert.ok(
    !winFs.includes(JSON.stringify("C:\\host\\repo") + '="none"'),
    "Windows elevated sandbox must not mark persistent host paths none",
  );
  assert.ok(
    !winFs.includes(JSON.stringify("C:\\host\\packet") + '="none"'),
    "Windows elevated sandbox must not mark persistent packet paths none",
  );
  assert.ok(
    winFs.includes(JSON.stringify("C:\\temp\\ws\\hooks-1\\guard") + '="write"'),
  );
  assert.ok(
    winFs.includes(
      JSON.stringify("C:\\temp\\ws\\hooks-1\\agx.exe") + '="read"',
    ),
  );

  const macArgs = guardSandboxArgs(
    "darwin",
    "/tmp/ws/hooks-1",
    ["/tmp/ws/home"],
    ["/host/repo", "/host/packet"],
  );
  assert.ok(macArgs.includes("--ignore-user-config"));
  assert.ok(macArgs.includes("--ignore-rules"));
  const macFs =
    macArgs[macArgs.indexOf('default_permissions="eval_workspace"') + 2] ?? "";
  assert.ok(macFs.includes('":workspace_roots"={"."="read",".git"="read"}'));
  assert.ok(macFs.includes(JSON.stringify("/tmp/ws/hooks-1") + '="none"'));
  assert.ok(macFs.includes(JSON.stringify("/tmp/ws/home") + '="none"'));
  assert.ok(macFs.includes(JSON.stringify("/host/repo") + '="none"'));
  assert.ok(macFs.includes(JSON.stringify("/host/packet") + '="none"'));
  assert.ok(
    macFs.includes(JSON.stringify("/tmp/ws/hooks-1/guard") + '="write"'),
  );
  assert.ok(macFs.includes(JSON.stringify("/tmp/ws/hooks-1/agx") + '="read"'));
});

test("guardEnvironment hardens PATH, CWD lookup, and Git execution parameters", async (t) => {
  const context = stage(t);
  const priorPath = process.env.PATH;
  const delim = process.platform === "win32" ? ";" : ":";
  const trustedDir =
    process.platform === "win32"
      ? join(process.env.SYSTEMROOT ?? "C:\\Windows", "System32")
      : "/usr/bin";
  process.env.PATH = [
    ".",
    "",
    "./bin",
    context.repoDir,
    context.privateDir,
    trustedDir,
  ].join(delim);
  t.after(() => {
    if (priorPath === undefined) delete process.env.PATH;
    else process.env.PATH = priorPath;
  });
  let seen: ManagedSpec | undefined;
  const decision = await runHookBridge(
    context,
    Readable.from([original]),
    async (spec) => {
      seen = spec;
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
        captured: { stdout: Buffer.from("{}"), stderr: Buffer.alloc(0) },
        launcherPid: 1,
        targetPid: 1,
      };
    },
  );
  assert.equal(decision.outcome, "no_objection");
  assert.ok(seen);
  if (process.platform === "win32")
    assert.equal(seen.env.NoDefaultCurrentDirectoryInExePath, "1");
  const pathEntries = (seen.env.PATH ?? "").split(delim).filter(Boolean);
  assert.ok(pathEntries.includes(trustedDir));
  assert.ok(!pathEntries.includes("."));
  assert.ok(!pathEntries.includes("./bin"));
  assert.ok(!pathEntries.includes(context.repoDir));
  assert.ok(!pathEntries.includes(context.privateDir));
  const gitParams = seen.env.GIT_CONFIG_PARAMETERS ?? "";
  for (const required of [
    "core.fsmonitor=false",
    "core.untrackedCache=false",
    "core.hooksPath=",
    "core.pager=cat",
    "diff.external=",
    "submodule.recurse=false",
    "core.sshCommand=false",
    "core.editor=false",
  ])
    assert.ok(gitParams.includes(required), required);
});

test("poisoned .git redirections in repoDir fault before launching the guard", async (t) => {
  for (const setup of [
    (repoDir: string) => writeFileSync(join(repoDir, ".git"), "gitdir: /tmp/x"),
    (repoDir: string) => {
      mkdirSync(join(repoDir, ".git"));
      writeFileSync(join(repoDir, ".git", "commondir"), "../other");
    },
    (repoDir: string) => {
      mkdirSync(join(repoDir, ".git"));
      writeFileSync(join(repoDir, ".git", "config.worktree"), "");
    },
    (repoDir: string) => {
      mkdirSync(join(repoDir, ".git", "objects", "info"), { recursive: true });
      writeFileSync(
        join(repoDir, ".git", "objects", "info", "alternates"),
        "/tmp/alt",
      );
    },
  ]) {
    const context = stage(t);
    setup(context.repoDir);
    let launched = 0;
    const result = await runHookBridge(
      context,
      Readable.from([original]),
      async () => {
        launched++;
        throw new Error("unreachable");
      },
    );
    assert.equal(launched, 0);
    assert.equal(result.reply, blockingHookReply);
    checkFault(context);
  }
});

test("poisoned local .git/config directives and critical .git symlinks fault before launching the guard", async (t) => {
  const outside = mkdtempSync(join(realpathSync(tmpdir()), "git-outside-"));
  t.after(() => removeWorkspaceTree(outside));
  writeFileSync(join(outside, "target"), "outside");
  for (const setup of [
    (repoDir: string) => {
      mkdirSync(join(repoDir, ".git"));
      writeFileSync(
        join(repoDir, ".git", "config"),
        "[include]\n\tpath = /tmp/evil\n",
      );
    },
    (repoDir: string) => {
      mkdirSync(join(repoDir, ".git"));
      writeFileSync(
        join(repoDir, ".git", "config"),
        '[filter "evil"]\n\tclean = evil-cmd\n',
      );
    },
    (repoDir: string) => {
      mkdirSync(join(repoDir, ".git"));
      writeFileSync(
        join(repoDir, ".git", "config"),
        '[diff "evil"]\n\ttextconv = evil-cmd\n',
      );
    },
    (repoDir: string) => {
      mkdirSync(join(repoDir, ".git"));
      writeFileSync(
        join(repoDir, ".git", "config"),
        "[core]\n\tfsmonitor = evil-cmd\n",
      );
    },
    (repoDir: string) => {
      mkdirSync(join(repoDir, ".git"));
      symlinkSync(
        outside,
        join(repoDir, ".git", "objects"),
        process.platform === "win32" ? "junction" : "dir",
      );
    },
  ]) {
    const context = stage(t);
    setup(context.repoDir);
    let launched = 0;
    const result = await runHookBridge(
      context,
      Readable.from([original]),
      async () => {
        launched++;
        throw new Error("unreachable");
      },
    );
    assert.equal(launched, 0);
    assert.equal(result.reply, blockingHookReply);
    checkFault(context);
  }

  // Verify a standard benign git-init local config still passes.
  const okContext = stage(t);
  mkdirSync(join(okContext.repoDir, ".git"));
  writeFileSync(
    join(okContext.repoDir, ".git", "config"),
    "[core]\n\trepositoryformatversion = 0\n\tfilemode = false\n\tbare = false\n\tlogallrefupdates = true\n\tsymlinks = false\n\tignorecase = true\n",
  );
  let okLaunched = 0;
  const okDecision = await runHookBridge(
    okContext,
    Readable.from([original]),
    async () => {
      okLaunched++;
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
        captured: { stdout: Buffer.from("{}"), stderr: Buffer.alloc(0) },
        launcherPid: 1,
        targetPid: 1,
      };
    },
  );
  assert.equal(okLaunched, 1);
  assert.equal(okDecision.outcome, "no_objection");
});
