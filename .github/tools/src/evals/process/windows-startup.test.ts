import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, renameSync } from "node:fs";
import { mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { startManaged } from "./managed.ts";
import { withWindowsContainment } from "./testing/windows-containment.ts";
import {
  handshakeFixtureAdapter,
  heldStartupAdapter,
} from "./testing/windows-startup-source.ts";
import type { ManagedChild, PlatformAdapter } from "./types.ts";
import { createWindowsAdapter } from "./windows.ts";
import { loadWindowsNative } from "./windows-native.ts";
import { resolveWindowsManagedLauncher } from "./windows-native-launcher.ts";

interface Frame {
  phase: string;
  pid?: number;
  descendantPid?: number;
  message?: string;
  launchJsonPresent?: boolean;
  targetStarted?: boolean;
  causeToResultMs?: number;
  cleanupTimeoutMs?: number;
  exactReason?: boolean;
  statusRemoved?: boolean;
  result?: {
    cancelled: boolean;
    stopped: boolean;
    timedOut: boolean;
    cleanupTimedOut: boolean;
    errors: string[];
  };
}
const worker = fileURLToPath(
  new URL("./testing/windows-startup-worker.ts", import.meta.url),
);

for (const [scenario, ready] of [
  ["missing", undefined],
  ["oversized", "x".repeat(2048)],
  [
    "mismatched",
    JSON.stringify({ version: 1, launcherPid: "1", creationTime: "1" }),
  ],
] as const) {
  test(
    `windows ready handshake: ${scenario} acknowledgement releases no target`,
    {
      skip:
        process.platform !== "win32" && "Windows Job objects require Windows",
      timeout: 15_000,
    },
    async () => {
      const directory = await mkdtemp(
        join(tmpdir(), "agentics-windows-ready-"),
      );
      const root = process.env.SYSTEMROOT ?? process.env.SystemRoot!;
      try {
        await writeFile(
          join(directory, "launch.json"),
          JSON.stringify({
            application: process.execPath,
            commandLine: `"${process.execPath}" -e "process.exit(17)"`,
            cwd: directory,
            environment: [`SYSTEMROOT=${root}`],
            readyTimeoutMs: 500,
          }),
        );
        if (ready !== undefined)
          await writeFile(join(directory, "ready"), ready);
        const child = spawn(
          join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
          [
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            fileURLToPath(new URL("./windows-launcher.ps1", import.meta.url)),
          ],
          {
            env: {
              SYSTEMROOT: root,
              TEMP: directory,
              TMP: directory,
              AGENTICS_LAUNCH_STATUS: directory,
              ...(process.env.PSModuleAnalysisCachePath === undefined
                ? {}
                : {
                    PSModuleAnalysisCachePath:
                      process.env.PSModuleAnalysisCachePath,
                  }),
            },
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
          },
        );
        child.stdin.end();
        child.stdout.resume();
        child.stderr.resume();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const exited = once(child, "exit");
        try {
          const [code, signal] = await Promise.race([
            exited,
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(
                () =>
                  reject(
                    new Error("launcher did not stop within the fixture bound"),
                  ),
                12_000,
              );
            }),
          ]);
          assert.equal(signal, null);
          assert.equal(code, 125, "target code cannot run before readiness");
          assert.equal(
            await readFile(join(directory, "error.txt"), "utf8"),
            "launcher await readiness failed",
          );
          await assert.rejects(readFile(join(directory, "pid")), {
            code: "ENOENT",
          });
        } finally {
          clearTimeout(timer);
          if (child.exitCode === null && child.signalCode === null && child.pid)
            child.kill();
          await exited.catch(() => {});
        }
      } finally {
        await rm(directory, {
          recursive: true,
          force: true,
          maxRetries: 10,
          retryDelay: 100,
        });
      }
    },
  );
}

// The engine publishes each record by renaming a temporary file over its
// final name. For a moment the rename holds a handle with DELETE access, and a
// reader whose share mode lacks Delete fails with ERROR_SHARING_VIOLATION
// (HResult 0x80070020), so the launcher must open both records sharing Read
// and Delete. The holder below opens the pending file with DELETE access only
// and every share mode: it conflicts with a reader only through Delete. The
// launcher's Read,Delete share mode still excludes writers.
for (const held of ["ready", "target.ready"] as const) {
  test(
    `windows ready handshake: launcher reads ${held} while a peer holds a delete-sharing rename handle`,
    {
      skip:
        process.platform !== "win32" && "Windows Job objects require Windows",
      timeout: 40_000,
    },
    async () => {
      const directory = await mkdtemp(
        join(tmpdir(), "agentics-windows-share-"),
      );
      const root = process.env.SYSTEMROOT ?? process.env.SystemRoot!;
      const koffi: typeof import("koffi") = createRequire(import.meta.url)(
        "koffi",
      );
      const kernel32 = koffi.load(join(root, "System32", "kernel32.dll"));
      const createFile = kernel32.func(
        "void *CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)",
      );
      const closeHandle = kernel32.func("int32_t CloseHandle(void *)");
      const holderBoundMs = 5000;
      let holder: unknown;
      let child: ReturnType<typeof spawn> | undefined;
      let exited: Promise<unknown> = Promise.resolve();
      const launcherError = () =>
        readFile(join(directory, "error.txt"), "utf8").catch(() => undefined);
      const waitFor = async (name: string) => {
        const deadline = performance.now() + 15_000;
        while (!existsSync(join(directory, name))) {
          if (child!.exitCode !== null || child!.signalCode !== null)
            throw new Error(
              `launcher exited before ${name} appeared: ${await launcherError()}`,
            );
          if (performance.now() > deadline)
            throw new Error(`${name} did not appear`);
          await delay(10);
        }
      };
      const publish = async (name: string, text: string, hold: boolean) => {
        const pending = join(directory, `${name}.tmp`);
        await writeFile(pending, text);
        if (!hold) {
          renameSync(pending, join(directory, name));
          return;
        }
        // DELETE access, FILE_SHARE_READ | WRITE | DELETE, OPEN_EXISTING.
        holder = createFile(pending, 0x00010000, 7, null, 3, 0, null);
        assert.notEqual(
          koffi.address(holder),
          0xffffffffffffffffn,
          "open the rename handle on the pending record",
        );
        const opened = performance.now();
        renameSync(pending, join(directory, name));
        await delay(300);
        const acted = join(
          directory,
          name === "ready" ? "target.json" : "target.accepted",
        );
        while (
          !existsSync(join(directory, "error.txt")) &&
          !existsSync(acted) &&
          child!.exitCode === null
        ) {
          assert.ok(
            performance.now() - opened < holderBoundMs,
            "holder bound expired before the launcher acted",
          );
          await delay(10);
        }
        const error = await launcherError();
        assert.equal(
          error,
          undefined,
          `launcher reported "${error}" while the peer still held ${name}`,
        );
        assert.ok(closeHandle(holder), "close the rename handle");
        holder = undefined;
      };
      try {
        await writeFile(
          join(directory, "launch.json"),
          JSON.stringify({
            application: process.execPath,
            commandLine: `"${process.execPath}" -e "process.exit(17)"`,
            cwd: directory,
            environment: [`SYSTEMROOT=${root}`],
            readyTimeoutMs: 8000,
          }),
        );
        child = spawn(
          join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
          [
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            fileURLToPath(new URL("./windows-launcher.ps1", import.meta.url)),
          ],
          {
            env: {
              SYSTEMROOT: root,
              TEMP: directory,
              TMP: directory,
              AGENTICS_LAUNCH_STATUS: directory,
              ...(process.env.PSModuleAnalysisCachePath === undefined
                ? {}
                : {
                    PSModuleAnalysisCachePath:
                      process.env.PSModuleAnalysisCachePath,
                  }),
            },
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
          },
        );
        child.stdin!.end();
        child.stdout!.resume();
        child.stderr!.resume();
        exited = once(child, "exit");
        await waitFor("job.json");
        const job = JSON.parse(
          await readFile(join(directory, "job.json"), "utf8"),
        );
        await publish(
          "ready",
          JSON.stringify({
            version: 1,
            launcherPid: job.launcherPid,
            creationTime: job.creationTime,
          }),
          held === "ready",
        );
        await waitFor("pid");
        const target = JSON.parse(
          await readFile(join(directory, "target.json"), "utf8"),
        );
        await publish(
          "target.ready",
          JSON.stringify({
            version: 1,
            pid: target.pid,
            creationTime: target.creationTime,
          }),
          held === "target.ready",
        );
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const [code, signal] = (await Promise.race([
            exited,
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(
                () =>
                  reject(
                    new Error("launcher did not stop within the fixture bound"),
                  ),
                20_000,
              );
            }),
          ])) as [number | null, NodeJS.Signals | null];
          assert.equal(signal, null);
          assert.equal(await launcherError(), undefined);
          assert.equal(code, 17, "the target's exit code reaches the engine");
          await readFile(join(directory, "target.accepted"));
        } finally {
          clearTimeout(timer);
        }
      } finally {
        if (holder !== undefined) closeHandle(holder);
        if (child && child.exitCode === null && child.signalCode === null)
          child.kill();
        await exited.catch(() => {});
        await rm(directory, {
          recursive: true,
          force: true,
          maxRetries: 10,
          retryDelay: 100,
        });
      }
    },
  );
}

test(
  "windows ready handshake: captures both pipes when the launcher exits before receipt",
  { skip: process.platform !== "win32", timeout: 20_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "agentics-windows-pipes-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const fixture = await handshakeFixtureAdapter(directory, "exited-launcher");
    const { windowsAdapter } = await import(pathToFileURL(fixture).href);
    const result = await startManaged(
      {
        command: process.execPath,
        args: [
          "-e",
          "process.stdout.write('out'); process.stderr.write('err')",
        ],
        cwd: directory,
        env: {
          SYSTEMROOT: process.env.SYSTEMROOT ?? process.env.SystemRoot!,
          TEMP: directory,
          TMP: directory,
        },
        stdout: { capture: 32 },
        stderr: { capture: 32 },
        timeoutMs: 15_000,
        cleanupTimeoutMs: 2500,
      },
      windowsAdapter,
    ).wait();
    assert.deepEqual(result.errors, []);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.captured, {
      stdout: Buffer.from("out"),
      stderr: Buffer.from("err"),
    });
  },
);

for (const [mode, code, diagnostic] of [
  ["exited-target", 17, undefined],
  ["exited-target", 125, undefined],
  ["released-target", 17, /target handle handoff failed/],
  ["bad-target", 17, /invalid target identity/],
  ["wrong-receipt", 17, /launcher create target failed/],
  [
    "missing-receipt",
    17,
    /startup deadline exceeded|launcher create target failed/,
  ],
] as const) {
  test(
    `windows ready handshake: ${mode} with target exit ${code}`,
    {
      skip:
        process.platform !== "win32" && "Windows Job objects require Windows",
      timeout: 20_000,
    },
    async () => {
      const directory = await mkdtemp(
        join(tmpdir(), "agentics-windows-handoff-"),
      );
      const out = await open(join(directory, "out"), "wx");
      const err = await open(join(directory, "err"), "wx");
      let child: ManagedChild | undefined;
      try {
        const fixture = await handshakeFixtureAdapter(directory, mode);
        const { windowsAdapter } = (await import(
          pathToFileURL(fixture).href
        )) as { windowsAdapter: PlatformAdapter };
        const pending = windowsAdapter.launch(
          {
            command: process.execPath,
            args: ["-e", `process.exit(${code})`],
            cwd: directory,
            env: {
              SYSTEMROOT: process.env.SYSTEMROOT ?? process.env.SystemRoot!,
              TEMP: directory,
              TMP: directory,
            },
            stdout: { file: out.fd },
            stderr: { file: err.fd },
            timeoutMs: 15_000,
            cleanupTimeoutMs: 2500,
          },
          { stdout: out.fd, stderr: err.fd },
        );
        if (diagnostic) {
          await assert.rejects(pending, (error: unknown) => {
            const errors =
              error instanceof AggregateError ? error.errors : [error];
            const stage = errors.find(
              (value) =>
                value instanceof Error && diagnostic.test(value.message),
            );
            if (mode === "released-target") {
              const cause = stage?.cause;
              return (
                cause instanceof Error &&
                /DuplicateHandle failed|GetProcessId failed|GetProcessTimes failed|target identity mismatch/.test(
                  cause.message,
                )
              );
            }
            return !!stage;
          });
          if (mode === "released-target") {
            for (const name of [
              "fixture-target-ready-attempt",
              "fixture-target-accepted",
            ])
              await assert.rejects(readFile(join(directory, name)), {
                code: "ENOENT",
              });
          }
        } else {
          child = await pending;
          assert.deepEqual(await child.exit, { exitCode: code, signal: null });
          await child.killTree();
        }
      } finally {
        await child?.killTree().catch(() => {});
        await out.close();
        await err.close();
        await rm(directory, {
          recursive: true,
          force: true,
          maxRetries: 10,
          retryDelay: 100,
        });
      }
    },
  );
}

test(
  "windows ready handshake: ten short targets have exact Job coverage without compiler members",
  {
    skip: process.platform !== "win32" && "Windows Job objects require Windows",
    timeout: 80_000,
  },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "agentics-windows-short-"));
    const out = await open(join(directory, "out"), "wx");
    const err = await open(join(directory, "err"), "wx");
    const native = loadWindowsNative();
    const systemRoot = process.env.SYSTEMROOT ?? process.env.SystemRoot!;
    const koffi: typeof import("koffi") = createRequire(import.meta.url)(
      "koffi",
    );
    const kernel32 = koffi.load(join(systemRoot, "System32", "kernel32.dll"));
    const imageName = kernel32.func(
      "int32_t QueryFullProcessImageNameW(uint64_t, uint32_t, void *, _Inout_ uint32_t *)",
    );
    const resolvedLauncher = await resolveWindowsManagedLauncher(systemRoot, {
      SYSTEMROOT: systemRoot,
      TEMP: tmpdir(),
      TMP: tmpdir(),
    });
    const expectedLauncherImage = resolvedLauncher
      ? basename(resolvedLauncher).toLowerCase()
      : "powershell.exe";
    if (resolvedLauncher) {
      assert.match(
        expectedLauncherImage,
        /^agentics-managed-launcher-[0-9a-f]{16}\.exe$/,
      );
    }
    try {
      for (const code of [17, 125, 17, 125, 17, 125, 17, 125, 17, 125]) {
        let job: bigint | undefined;
        const members = new Map<bigint, string>();
        function record(handle: bigint) {
          try {
            const pid = native.processId(handle);
            if (members.has(pid)) return handle;
            const image = Buffer.alloc(2048);
            const size = [image.length / 2];
            assert.ok(
              imageName(handle, 0, image, size),
              "query the exact retained process image",
            );
            members.set(
              pid,
              basename(
                image.subarray(0, size[0]! * 2).toString("utf16le"),
              ).toLowerCase(),
            );
            return handle;
          } catch (error) {
            native.close(handle);
            throw error;
          }
        }
        const adapter = createWindowsAdapter({
          loadNative: () => ({
            ...native,
            openLauncher: (pid) => record(native.openLauncher(pid)),
            openMember: (pid) => record(native.openMember(pid)),
            duplicateFrom(source, handle) {
              const duplicate = native.duplicateFrom(source, handle);
              if (job === undefined) job = duplicate;
              else record(duplicate);
              return duplicate;
            },
          }),
        });
        const child = await adapter.launch(
          {
            command: process.execPath,
            args: ["-e", `process.exit(${code})`],
            cwd: directory,
            env: { SYSTEMROOT: systemRoot, TEMP: directory, TMP: directory },
            stdout: { file: out.fd },
            stderr: { file: err.fd },
            timeoutMs: 15_000,
            cleanupTimeoutMs: 2500,
          },
          { stdout: out.fd, stderr: err.fd },
        );
        try {
          assert.deepEqual(await child.exit, { exitCode: code, signal: null });
          assert.ok(job !== undefined);
          const accounting = native.queryAccounting(job);
          assert.ok(child.launcherPid && child.targetPid);
          assert.equal(
            members.get(BigInt(child.launcherPid)),
            expectedLauncherImage,
          );
          assert.equal(
            members.get(BigInt(child.targetPid)),
            basename(process.execPath).toLowerCase(),
          );
          const unexpected = [...members].filter(
            ([pid, image]) =>
              pid !== BigInt(child.launcherPid) &&
              pid !== BigInt(child.targetPid) &&
              image !== "conhost.exe",
          );
          assert.deepEqual(
            unexpected,
            [],
            "only the launcher, target, and a native console host may enter this Job",
          );
          await child.killTree();
          assert.equal(members.size, accounting.total);
        } finally {
          await child.killTree().catch(() => {});
        }
      }
    } finally {
      await out.close();
      await err.close();
      await rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    }
  },
);

for (const scenario of ["cancel", "stop", "direct", "post-ready"]) {
  const postReady = scenario === "post-ready";
  test(
    postReady
      ? "windows ready handshake: rejected startup reaps the exact held-file descendant"
      : `negative: Windows ${scenario} interrupts Job-owned startup promptly`,
    {
      skip:
        process.platform !== "win32" && "Windows Job objects require Windows",
      timeout: 35_000,
    },
    async (t) => {
      const cwd = tmpdir();
      const directory = await mkdtemp(join(cwd, "agentics-windows-startup-"));
      let cleaned = false;
      let failure: unknown;
      try {
        const adapter = postReady
          ? await handshakeFixtureAdapter(directory, "post-ready-reject")
          : await heldStartupAdapter(directory);
        const env = Object.fromEntries(
          Object.entries(process.env).filter(([key]) =>
            [
              "SYSTEMROOT",
              "WINDIR",
              "PATH",
              "PSMODULEANALYSISCACHEPATH",
            ].includes(key.toUpperCase()),
          ),
        );
        const result = await withWindowsContainment(
          {
            command: process.execPath,
            args: [worker, scenario, directory, cwd, adapter],
            cwd,
            env: { ...env, TEMP: directory, TMP: directory },
            timeoutMs: 25_000,
          },
          async (control) => {
            try {
              const hello = (await control.nextFrame()) as Frame;
              assert.equal(hello.phase, "worker");
              assert.ok(hello.pid);
              const identity = (member: {
                pid: number;
                creationTime: string;
              }) => `${member.pid}:${member.creationTime}`;
              const before = await control.snapshot();
              const baseline = new Set(before.map(identity));
              assert.equal(before.length, baseline.size);
              assert.ok(before.some((member) => member.pid === hello.pid));
              await control.send('{"op":"run"}');
              const held = (await control.nextFrame()) as Frame;
              assert.equal(
                held.phase,
                "held",
                held.message ?? "startup hold not reached",
              );
              assert.equal(held.launchJsonPresent, false);
              assert.equal(held.targetStarted, postReady);
              const heldMembers = await control.snapshot();
              assert.ok(
                heldMembers.some((member) => !baseline.has(identity(member))),
                "native launcher must be live inside outer containment before cancellation",
              );
              const descendant = postReady
                ? heldMembers.find(
                    (member) => member.pid === held.descendantPid,
                  )
                : undefined;
              const heldFile = join(directory, "held.txt");
              if (postReady) {
                assert.ok(
                  descendant && !baseline.has(identity(descendant)),
                  "outer Job must witness the actual holder",
                );
                await assert.rejects(
                  rm(heldFile),
                  (error: NodeJS.ErrnoException) =>
                    error.code === "EPERM" ||
                    error.code === "EACCES" ||
                    error.code === "EBUSY",
                );
              }
              await control.send('{"op":"interrupt"}');
              const done = (await control.nextFrame()) as Frame;
              assert.equal(
                done.phase,
                "done",
                done.message ?? "startup interruption failed",
              );
              assert.equal(done.cleanupTimeoutMs, 2000);
              if (postReady) await rm(heldFile);
              assert.ok(done.causeToResultMs !== undefined);
              t.diagnostic(
                `${scenario} startup interruption returned after ${Math.ceil(done.causeToResultMs)} ms`,
              );
              assert.ok(
                done.causeToResultMs < 2500,
                "startup cancellation waited for launcher preparation beyond the cleanup bound",
              );
              assert.equal(
                done.statusRemoved,
                true,
                "cancelled startup must remove owned status metadata before returning",
              );
              assert.equal(
                done.targetStarted,
                postReady,
                "startup interruption must preserve the fixture's actual target execution state",
              );
              if (scenario === "direct" || postReady)
                assert.equal(
                  done.exactReason,
                  true,
                  done.message ??
                    "native adapter must preserve its exact startup rejection after cleanup",
                );
              else {
                assert.ok(done.result);
                assert.equal(done.result.cancelled, scenario === "cancel");
                assert.equal(done.result.stopped, scenario === "stop");
                assert.equal(done.result.timedOut, false);
                assert.equal(done.result.cleanupTimedOut, false);
                assert.deepEqual(
                  done.result.errors,
                  scenario === "cancel"
                    ? ["Windows startup fixture cancelled"]
                    : [],
                );
              }
              const deadline = performance.now() + 1000;
              let survivors = (await control.snapshot()).filter(
                (member) => !baseline.has(identity(member)),
              );
              while (
                !postReady &&
                survivors.length &&
                performance.now() < deadline
              ) {
                await delay(20);
                survivors = (await control.snapshot()).filter(
                  (member) => !baseline.has(identity(member)),
                );
              }
              if (descendant)
                assert.ok(
                  !survivors.some(
                    (member) => identity(member) === identity(descendant),
                  ),
                  "startup rejection must immediately reap the exact holder",
                );
              assert.deepEqual(
                survivors,
                [],
                "interrupted startup left a new live Job member before outer cleanup",
              );
              return '{"ok":true}';
            } catch (error) {
              failure = error;
              throw error;
            }
          },
        );
        cleaned = result.cleanup.confirmedEmpty;
        assert.equal(
          cleaned,
          true,
          "outer cleanup must confirm every startup fixture process exited",
        );
        assert.deepEqual(result.cleanup.errors, []);
        if (failure) throw failure;
        assert.equal(result.startupError, undefined);
        assert.equal(result.observationError, undefined);
        assert.equal(result.snapshotError, undefined);
        assert.deepEqual(result.observation, { ok: true });
      } finally {
        if (cleaned)
          await rm(directory, {
            recursive: true,
            force: true,
            maxRetries: 10,
            retryDelay: 100,
          });
      }
    },
  );
}
