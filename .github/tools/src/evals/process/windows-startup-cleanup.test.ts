import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { ManagedCleanupContext, PlatformAdapter } from "./types.ts";
import type { WindowsNative } from "./windows-native.ts";

type Refusal =
  | "identity"
  | "membership"
  | "port"
  | "stop"
  | "first-deadline"
  | "receipt-deadline"
  | "registration";

async function fixture(helperExits: boolean, refusal?: Refusal) {
  const key = `__startupCleanup${Math.random().toString(36).slice(2)}`;
  const launcher = Object.assign(new EventEmitter(), {
    pid: 101,
    kill: () => false,
  });
  const helper = Object.assign(new EventEmitter(), {
    pid: 202,
    kill: () => false,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  let spawned = false;
  let helperStarted = false;
  let removed = 0;
  let helperFinished = false;
  let terminated = false;
  let cleanupContext: ManagedCleanupContext | undefined;
  let targetNotification = false;
  const operations: string[] = [];
  const finishHelper = () => {
    if (helperFinished) return;
    helperFinished = true;
    helper.stdout.end();
    helper.emit("exit", 1, null);
  };
  helper.stdin.end = (() => {
    helperStarted = true;
    queueMicrotask(() => {
      launcher.emit("exit", 0, null);
      if (helperExits) finishHelper();
    });
    return helper.stdin;
  }) as typeof helper.stdin.end;
  const absent = () => Object.assign(new Error("missing"), { code: "ENOENT" });
  const mocks = {
    spawn() {
      if (!spawned) {
        spawned = true;
        return launcher;
      }
      return helper;
    },
    async mkdtemp() {
      return "C:/fake-startup-status";
    },
    async writeFile() {},
    async readFile() {
      throw absent();
    },
    async rm(path: string) {
      if (path === "C:/fake-startup-status") removed++;
    },
    renameSync(path: string) {
      operations.push(`publish ${path}`);
    },
    async open(path: string, flag: string) {
      if (flag === "wx" && path.endsWith("ready.tmp")) {
        const receipt = path.endsWith("target.ready.tmp");
        return {
          async writeFile() {
            operations.push(
              receipt ? "write target.ready.tmp" : "write ready.tmp",
            );
            if (!receipt && refusal === "stop") {
              cleanupContext = {
                naturalExit: false,
                deadlineMs: performance.now() + 250,
              };
            }
            if (
              (receipt && refusal === "receipt-deadline") ||
              (!receipt && refusal === "first-deadline")
            )
              await delay(120);
          },
          async sync() {},
          async close() {},
        };
      }
      if (path.endsWith("pid") && refusal === "registration") await delay(25);
      return {
        async read(buffer: Buffer) {
          const bytes = Buffer.from(
            path.endsWith("pid")
              ? "171"
              : path.endsWith("target.json")
                ? JSON.stringify({
                    version: 1,
                    pid: "171",
                    creationTime: "1",
                    processHandle: "23",
                  })
                : JSON.stringify({
                    version: 1,
                    launcherPid: "101",
                    creationTime: "1",
                    jobHandle: "12",
                  }),
          );
          bytes.copy(buffer);
          return { bytesRead: bytes.length };
        },
        async close() {},
      };
    },
    buildInvocation: () => ({ application: "fake", commandLine: "fake" }),
  };
  const globals = globalThis as typeof globalThis & Record<string, unknown>;
  let source = stripTypeScriptTypes(
    readFileSync(new URL("./windows.ts", import.meta.url), "utf8"),
  );
  const replace = (pattern: RegExp, value: string) => {
    assert.equal(
      [...source.matchAll(pattern)].length,
      1,
      "unique fixture anchor",
    );
    source = source.replace(pattern, value);
  };
  const access = `globalThis[${JSON.stringify(key)}]`;
  replace(
    /^import\s*\{[^;]*\}\s*from "node:child_process";/gm,
    `const {spawn}=${access};`,
  );
  replace(
    /^import \{ mkdtemp[^;]*from "node:fs\/promises";/gm,
    `const {mkdtemp,open,readFile,rm,writeFile}=${access};`,
  );
  if (source.includes("renameSync"))
    replace(
      /^import \{ closeSync,[^;]*from "node:fs";/gm,
      `import {closeSync,fstatSync,openSync} from "node:fs";const {renameSync}=${access};`,
    );
  replace(
    /^import \{ buildInvocation \} from "\.\/resolve.ts";/gm,
    `const {buildInvocation}=${access};`,
  );
  source = source.replace(
    'from "../encoding/text.ts"',
    `from ${JSON.stringify(new URL("../encoding/text.ts", import.meta.url).href)}`,
  );
  source = source.replaceAll(
    "import.meta.url",
    JSON.stringify(new URL("./windows.ts", import.meta.url).href),
  );
  for (const file of [
    "powershell-environment.ts",
    "windows-job-ledger.ts",
    "windows-native.ts",
    "windows-native-launcher.ts",
  ])
    source = source.replace(
      `from "./${file}"`,
      `from ${JSON.stringify(new URL(`./${file}`, import.meta.url).href)}`,
    );
  // Instrumentation rewrites the platform condition, so match the guard by its message instead of its condition.
  replace(/^ *if \(.*\) throw failed\(.*Windows is required.*$/gm, "");
  globals[key] = mocks;
  const previousRoot = process.env.SYSTEMROOT;
  process.env.SYSTEMROOT = "C:/fake-windows";
  try {
    const module = (await import(
      `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
    )) as {
      createWindowsAdapter?: (options: {
        loadNative: () => WindowsNative;
      }) => PlatformAdapter;
      windowsAdapter: PlatformAdapter;
    };
    const native = {
      openLauncher() {
        operations.push("open launcher");
        if (!refusal) throw new Error("test launcher handle unavailable");
        return 10n;
      },
      creationTime() {
        return refusal === "identity" ? 2n : 1n;
      },
      processId: (handle: bigint) => (handle === 10n ? 101n : 171n),
      duplicateFrom(_source: bigint, handle: bigint) {
        operations.push(handle === 12n ? "duplicate Job" : "duplicate target");
        return handle === 12n ? 20n : 40n;
      },
      isProcessInJob() {
        return refusal !== "membership";
      },
      createCompletionPort: () => 30n,
      associateCompletionPort() {
        operations.push("associate port");
        if (refusal === "port") throw new Error("test port association failed");
      },
      terminateJob() {
        operations.push("terminate Job");
        terminated = true;
        launcher.emit("exit", 125, null);
      },
      drainPort() {
        if (
          refusal !== "registration" ||
          targetNotification ||
          !operations.some((operation) => operation.startsWith("publish"))
        )
          return [];
        targetNotification = true;
        return [{ message: 6, pid: 171n }];
      },
      openMember: () => 41n,
      compareObjects() {
        throw new Error("test object comparison failed");
      },
      queryPidList: () => ({
        kind: "list",
        byteLength: 8,
        assigned: 0,
        listed: 0,
        pids: [],
      }),
      queryAccounting: () => ({
        active: terminated ? 0 : 1,
        total:
          targetNotification || operations.includes("duplicate target") ? 2 : 1,
      }),
      waitZero: () => terminated,
      close(handle: bigint) {
        operations.push(`close ${handle}`);
      },
    } as unknown as WindowsNative;
    return {
      adapter:
        module.createWindowsAdapter?.({ loadNative: () => native }) ??
        module.windowsAdapter,
      finishHelper,
      helperStarted: () => helperStarted,
      removed: () => removed,
      operations,
      cleanupContext: () => cleanupContext,
      release() {
        finishHelper();
        delete globals[key];
        if (previousRoot === undefined) delete process.env.SYSTEMROOT;
        else process.env.SYSTEMROOT = previousRoot;
      },
    };
  } catch (error) {
    delete globals[key];
    if (previousRoot === undefined) delete process.env.SYSTEMROOT;
    else process.env.SYSTEMROOT = previousRoot;
    throw error;
  }
}

for (const refusal of ["identity", "membership", "port", "stop"] as const) {
  test(`windows ready handshake: ${refusal} failure never publishes ready`, async () => {
    const state = await fixture(true, refusal);
    try {
      await assert.rejects(
        state.adapter.launch(
          {
            command: "fake",
            args: [],
            cwd: "C:/",
            env: {},
            stdout: { file: 1 },
            stderr: { file: 2 },
            timeoutMs: 5000,
            cleanupTimeoutMs: 5000,
          },
          { stdout: 1, stderr: 2 },
          undefined,
          state.cleanupContext,
        ),
      );
      assert.equal(
        state.operations[0],
        "open launcher",
        "parent must inspect the launcher",
      );
      assert.ok(
        !state.operations.some((operation) => operation.startsWith("publish")),
      );
      assert.equal(
        state.operations.includes("terminate Job"),
        refusal === "port" || refusal === "stop",
      );
      if (refusal === "stop")
        assert.ok(state.operations.includes("write ready.tmp"));
      if (refusal === "identity")
        assert.ok(!state.operations.includes("duplicate Job"));
      if (refusal === "membership")
        assert.ok(!state.operations.includes("associate port"));
    } finally {
      state.release();
    }
  });
}

for (const refusal of [
  "first-deadline",
  "receipt-deadline",
  "registration",
] as const) {
  test(`windows ready handshake: ${refusal} never publishes an invalid acknowledgement`, async () => {
    const state = await fixture(true, refusal);
    try {
      await assert.rejects(
        state.adapter.launch(
          {
            command: "fake",
            args: [],
            cwd: "C:/",
            env: {},
            stdout: { file: 1 },
            stderr: { file: 2 },
            timeoutMs: refusal === "registration" ? 5000 : 100,
            cleanupTimeoutMs: 5000,
          },
          { stdout: 1, stderr: 2 },
        ),
      );
      const published = state.operations.filter((operation) =>
        operation.startsWith("publish"),
      );
      assert.equal(published.length, refusal === "first-deadline" ? 0 : 1);
      assert.ok(
        published.every((operation) => !operation.endsWith("target.ready.tmp")),
      );
      assert.ok(state.operations.includes("terminate Job"));
      if (refusal === "receipt-deadline")
        assert.ok(state.operations.includes("write target.ready.tmp"));
      if (refusal === "registration") {
        assert.ok(state.operations.includes("duplicate target"));
        assert.equal(
          state.operations.filter((operation) => operation === "close 40")
            .length,
          1,
        );
        assert.ok(!state.operations.includes("write target.ready.tmp"));
      }
    } finally {
      state.release();
    }
  });
}

for (const helperExits of [false, true]) {
  test(
    helperExits
      ? "startup cleanup releases status when helper exits within budget"
      : "negative: startup rejection does not await a helper beyond cleanup deadline",
    { timeout: 2000 },
    async () => {
      const state = await fixture(helperExits);
      let guard: ReturnType<typeof setTimeout> | undefined;
      const began = performance.now();
      const launch = state.adapter
        .launch(
          {
            command: "fake",
            args: [],
            cwd: "C:/",
            env: {},
            stdout: { file: 1 },
            stderr: { file: 2 },
            // The launch rejects at the launcher identity check, which needs a
            // spawned launcher, so the startup deadline must not expire first.
            timeoutMs: 5000,
            cleanupTimeoutMs: 80,
          },
          { stdout: 1, stderr: 2 },
        )
        .then(
          () => ({ rejected: false, error: undefined }),
          (error: unknown) => ({ rejected: true, error }),
        );
      try {
        const result = await Promise.race([
          launch,
          new Promise<undefined>((resolve) => {
            guard = setTimeout(() => resolve(undefined), 300);
          }),
        ]);
        assert.ok(state.helperStarted(), "test must exercise helper cleanup");
        assert.ok(
          result,
          "startup rejection waited beyond cleanup deadline for helper exit",
        );
        assert.equal(result.rejected, true);
        assert.ok(result.error instanceof Error);
        assert.ok(performance.now() - began < 300);
        assert.equal(state.removed(), helperExits ? 1 : 0);
      } finally {
        clearTimeout(guard);
        state.finishHelper();
        await launch;
        for (let attempt = 0; state.removed() === 0 && attempt < 50; attempt++)
          await delay(1);
        assert.equal(
          state.removed(),
          1,
          "deferred cleanup must retain ownership",
        );
        state.release();
      }
    },
  );
}
