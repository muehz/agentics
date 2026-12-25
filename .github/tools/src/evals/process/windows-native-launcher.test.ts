import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { startManaged } from "./managed.ts";
import { escapeWindowsArg } from "./resolve.ts";
import { createWindowsAdapter } from "./windows.ts";
import { loadWindowsNative } from "./windows-native.ts";
import {
  invalidateWindowsManagedLauncher,
  isDefaultWindowsLauncherScript,
  resolveWindowsManagedLauncher,
} from "./windows-native-launcher.ts";

const winOnly = {
  skip: process.platform !== "win32" && "Windows Job objects require Windows",
};

function queryImageRecorder(systemRoot: string) {
  const native = loadWindowsNative();
  const koffi: typeof import("koffi") = createRequire(import.meta.url)("koffi");
  const kernel32 = koffi.load(join(systemRoot, "System32", "kernel32.dll"));
  const imageName = kernel32.func(
    "int32_t QueryFullProcessImageNameW(uint64_t, uint32_t, void *, _Inout_ uint32_t *)",
  );
  return {
    native,
    createObserver() {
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
            "query exact retained process image",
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
      return {
        get job() {
          return job;
        },
        members,
        loadNative: () => ({
          ...native,
          openLauncher: (pid: bigint) => record(native.openLauncher(pid)),
          openMember: (pid: bigint) => record(native.openMember(pid)),
          duplicateFrom(source: bigint, handle: bigint) {
            const duplicate = native.duplicateFrom(source, handle);
            if (job === undefined) job = duplicate;
            else record(duplicate);
            return duplicate;
          },
        }),
      };
    },
  };
}

test("isDefaultWindowsLauncherScript distinguishes bundled script from custom copies", () => {
  const bundled = fileURLToPath(
    new URL("./windows-launcher.ps1", import.meta.url),
  );
  assert.equal(isDefaultWindowsLauncherScript(bundled), true);
  assert.equal(
    isDefaultWindowsLauncherScript(join(tmpdir(), "held-launcher.ps1")),
    false,
  );
});

test("resolveWindowsManagedLauncher returns null when compiler is unavailable", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "agentics-win-launcher-missing-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const result = resolveWindowsManagedLauncher(
    process.env.SYSTEMROOT ?? process.env.SystemRoot ?? "C:\\Windows",
    { SYSTEMROOT: "C:\\Windows", TEMP: dir, TMP: dir },
    { cscPath: join(dir, "missing-csc.exe"), cacheDir: dir },
  );
  assert.equal(result, null);
});

test(
  "native C# launcher caches, recovers from deleted cache artifact, and handles concurrent resolution",
  { ...winOnly, timeout: 30_000 },
  async (t) => {
    const cacheDir = await mkdtemp(
      join(tmpdir(), "agentics-win-launcher-cache-"),
    );
    t.after(() =>
      rm(cacheDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      }),
    );
    const systemRoot = (process.env.SYSTEMROOT ?? process.env.SystemRoot)!;
    const env = { SYSTEMROOT: systemRoot, TEMP: cacheDir, TMP: cacheDir };
    const first = resolveWindowsManagedLauncher(systemRoot, env, { cacheDir });
    assert.ok(first, "expected csc.exe to compile native launcher on Windows");
    assert.match(
      basename(first).toLowerCase(),
      /^agentics-managed-launcher-[0-9a-f]{16}\.exe$/,
    );
    assert.equal(existsSync(first), true);

    // Second lookup hits in-memory cache immediately.
    const second = resolveWindowsManagedLauncher(systemRoot, env, { cacheDir });
    assert.equal(second, first);

    // Deleting the cached .exe triggers transparent recompilation on next resolve.
    rmSync(first, { force: true });
    assert.equal(existsSync(first), false);
    const rebuilt = resolveWindowsManagedLauncher(systemRoot, env, {
      cacheDir,
    });
    assert.equal(rebuilt, first);
    assert.equal(existsSync(first), true);

    // Invalidating cache still reuses the on-disk content-addressed .exe.
    invalidateWindowsManagedLauncher(first);
    const reusedFromDisk = resolveWindowsManagedLauncher(systemRoot, env, {
      cacheDir,
    });
    assert.equal(reusedFromDisk, first);

    // Concurrent multi-process compilation into a fresh cache directory leaves no scratch files.
    const raceDir = await mkdtemp(
      join(tmpdir(), "agentics-win-launcher-race-"),
    );
    t.after(() =>
      rm(raceDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      }),
    );
    const moduleHref = new URL("./windows-native-launcher.ts", import.meta.url)
      .href;
    const workers = Array.from({ length: 4 }, () => {
      const child = spawn(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { resolveWindowsManagedLauncher } from ${JSON.stringify(moduleHref)};` +
            `const out = resolveWindowsManagedLauncher(${JSON.stringify(systemRoot)}, { SYSTEMROOT: ${JSON.stringify(systemRoot)}, TEMP: ${JSON.stringify(raceDir)}, TMP: ${JSON.stringify(raceDir)} }, { cacheDir: ${JSON.stringify(raceDir)} });` +
            `process.stdout.write(String(out));`,
        ],
        { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      return once(child, "close").then(([code]) => ({ code, stdout, stderr }));
    });
    const outcomes = await Promise.all(workers);
    for (const outcome of outcomes) {
      assert.equal(outcome.code, 0, outcome.stderr);
      assert.equal(outcome.stdout, outcomes[0]!.stdout);
      assert.match(
        basename(outcome.stdout).toLowerCase(),
        /^agentics-managed-launcher-[0-9a-f]{16}\.exe$/,
      );
    }
    assert.deepEqual(readdirSync(raceDir), [basename(outcomes[0]!.stdout)]);
  },
);

test(
  "native C# launcher JSON parser decodes explicit \\uXXXX and surrogate-pair escapes in launch.json",
  { ...winOnly, timeout: 15_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "agentics-native-json-"));
    t.after(() =>
      rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      }),
    );
    const root = (process.env.SYSTEMROOT ?? process.env.SystemRoot)!;
    const launcherExe = resolveWindowsManagedLauncher(root, {
      SYSTEMROOT: root,
      TEMP: tmpdir(),
      TMP: tmpdir(),
    });
    assert.ok(launcherExe);
    const outPath = join(directory, "decoded.txt");
    const script = `require('node:fs').writeFileSync(${JSON.stringify(outPath)}, process.env.ESCAPED)`;
    const commandLine = [process.execPath, "-e", script]
      .map(escapeWindowsArg)
      .join(" ");
    // Emit explicit \uXXXX and UTF-16 surrogate pair escapes instead of raw UTF-8.
    const launchJson =
      `{"application":${JSON.stringify(process.execPath)},` +
      `"commandLine":${JSON.stringify(commandLine)},` +
      `"cwd":${JSON.stringify(directory)},` +
      `"environment":["SYSTEMROOT=${root.replaceAll("\\", "\\\\")}","ESCAPED=\\u00e9\\u6f22\\uD83D\\uDE42\\t\\n\\r\\\\\\"\\/"],` +
      `"readyTimeoutMs":5000}`;
    await writeFile(join(directory, "launch.json"), launchJson);
    const child = spawn(launcherExe, [], {
      env: {
        SYSTEMROOT: root,
        TEMP: directory,
        TMP: directory,
        AGENTICS_LAUNCH_STATUS: directory,
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    child.stdin.end();
    child.stdout.resume();
    child.stderr.resume();
    const exited = once(child, "exit");
    const waitFor = async (name: string) => {
      const deadline = performance.now() + 5000;
      while (!existsSync(join(directory, name))) {
        assert.ok(performance.now() < deadline, `${name} did not appear`);
        await delay(5);
      }
    };
    await waitFor("job.json");
    const job = JSON.parse(await readFile(join(directory, "job.json"), "utf8"));
    await writeFile(
      join(directory, "ready"),
      JSON.stringify({
        version: 1,
        launcherPid: job.launcherPid,
        creationTime: job.creationTime,
      }),
    );
    await waitFor("target.json");
    const target = JSON.parse(
      await readFile(join(directory, "target.json"), "utf8"),
    );
    await writeFile(
      join(directory, "target.ready"),
      JSON.stringify({
        version: 1,
        pid: target.pid,
        creationTime: target.creationTime,
      }),
    );
    const [code, signal] = (await exited) as [
      number | null,
      NodeJS.Signals | null,
    ];
    assert.equal(signal, null);
    assert.equal(code, 0);
    assert.equal(await readFile(outPath, "utf8"), 'é漢🙂\t\n\r\\"/');
  },
);

for (const [scenario, ready] of [
  ["missing", undefined],
  ["oversized", "x".repeat(2048)],
  [
    "mismatched",
    JSON.stringify({ version: 1, launcherPid: "1", creationTime: "1" }),
  ],
  [
    "float-version",
    JSON.stringify({ version: 1.5, launcherPid: "1", creationTime: "1" }),
  ],
] as const) {
  test(
    `native C# launcher ready handshake: ${scenario} acknowledgement releases no target`,
    { ...winOnly, timeout: 15_000 },
    async (t) => {
      const directory = await mkdtemp(join(tmpdir(), "agentics-native-ready-"));
      t.after(() =>
        rm(directory, {
          recursive: true,
          force: true,
          maxRetries: 10,
          retryDelay: 100,
        }),
      );
      const root = (process.env.SYSTEMROOT ?? process.env.SystemRoot)!;
      const launcherExe = resolveWindowsManagedLauncher(root, {
        SYSTEMROOT: root,
        TEMP: tmpdir(),
        TMP: tmpdir(),
      });
      assert.ok(launcherExe, "native launcher must compile on Windows");
      await writeFile(
        join(directory, "launch.json"),
        JSON.stringify({
          application: process.execPath,
          commandLine: `"${process.execPath}" -e "process.exit(17)"`,
          cwd: directory,
          environment: [`SYSTEMROOT=${root}`],
          readyTimeoutMs: 300,
        }),
      );
      if (ready !== undefined) await writeFile(join(directory, "ready"), ready);
      const child = spawn(launcherExe, [], {
        env: {
          SYSTEMROOT: root,
          TEMP: directory,
          TMP: directory,
          AGENTICS_LAUNCH_STATUS: directory,
        },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      child.stdin.end();
      child.stdout.resume();
      child.stderr.resume();
      const [code, signal] = (await once(child, "exit")) as [
        number | null,
        NodeJS.Signals | null,
      ];
      assert.equal(signal, null);
      assert.equal(code, 125, "target code cannot run before readiness");
      assert.equal(
        await readFile(join(directory, "error.txt"), "utf8"),
        "launcher await readiness failed",
      );
      await assert.rejects(readFile(join(directory, "pid")), {
        code: "ENOENT",
      });
    },
  );
}

for (const held of ["ready", "target.ready"] as const) {
  test(
    `native C# launcher reads ${held} while a peer holds a delete-sharing rename handle`,
    { ...winOnly, timeout: 25_000 },
    async (t) => {
      const directory = await mkdtemp(join(tmpdir(), "agentics-native-share-"));
      const root = (process.env.SYSTEMROOT ?? process.env.SystemRoot)!;
      const launcherExe = resolveWindowsManagedLauncher(root, {
        SYSTEMROOT: root,
        TEMP: tmpdir(),
        TMP: tmpdir(),
      });
      assert.ok(launcherExe, "native launcher must compile on Windows");
      const koffi: typeof import("koffi") = createRequire(import.meta.url)(
        "koffi",
      );
      const kernel32 = koffi.load(join(root, "System32", "kernel32.dll"));
      const createFile = kernel32.func(
        "void *CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)",
      );
      const closeHandle = kernel32.func("int32_t CloseHandle(void *)");
      let holder: unknown;
      let child: ReturnType<typeof spawn> | undefined;
      let exited: Promise<unknown> = Promise.resolve();
      t.after(async () => {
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
      });
      const launcherError = () =>
        readFile(join(directory, "error.txt"), "utf8").catch(() => undefined);
      const waitFor = async (name: string) => {
        const deadline = performance.now() + 10_000;
        while (!existsSync(join(directory, name))) {
          if (child!.exitCode !== null || child!.signalCode !== null)
            throw new Error(
              `launcher exited before ${name} appeared: ${await launcherError()}`,
            );
          if (performance.now() > deadline)
            throw new Error(`${name} did not appear`);
          await delay(5);
        }
      };
      const publish = async (name: string, text: string, hold: boolean) => {
        const pending = join(directory, `${name}.tmp`);
        await writeFile(pending, text);
        if (!hold) {
          renameSync(pending, join(directory, name));
          return;
        }
        holder = createFile(pending, 0x00010000, 7, null, 3, 0, null);
        assert.notEqual(koffi.address(holder), 0xffffffffffffffffn);
        const opened = performance.now();
        renameSync(pending, join(directory, name));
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
            performance.now() - opened < 5000,
            "holder bound expired before native launcher acted",
          );
          await delay(10);
        }
        assert.equal(await launcherError(), undefined);
        assert.ok(closeHandle(holder));
        holder = undefined;
      };
      await writeFile(
        join(directory, "launch.json"),
        JSON.stringify({
          application: process.execPath,
          commandLine: `"${process.execPath}" -e "process.exit(17)"`,
          cwd: directory,
          environment: [`SYSTEMROOT=${root}`],
          readyTimeoutMs: 5000,
        }),
      );
      child = spawn(launcherExe, [], {
        env: {
          SYSTEMROOT: root,
          TEMP: directory,
          TMP: directory,
          AGENTICS_LAUNCH_STATUS: directory,
        },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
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
      const [code, signal] = (await exited) as [
        number | null,
        NodeJS.Signals | null,
      ];
      assert.equal(signal, null);
      assert.equal(await launcherError(), undefined);
      assert.equal(code, 17);
      await readFile(join(directory, "target.accepted"));
    },
  );
}

test(
  "native C# launcher preserves Unicode argv/env/cwd, large env blocks, exit codes, error stages, and Job containment",
  { ...winOnly, timeout: 45_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "agentics-native-e2e-"));
    t.after(() =>
      rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      }),
    );
    const systemRoot = (process.env.SYSTEMROOT ?? process.env.SystemRoot)!;
    const unicodeCwd = join(directory, "dir é漢🙂 space");
    await mkdir(unicodeCwd);
    const { native, createObserver } = queryImageRecorder(systemRoot);
    const resolved = resolveWindowsManagedLauncher(systemRoot, {
      SYSTEMROOT: systemRoot,
      TEMP: tmpdir(),
      TMP: tmpdir(),
    });
    assert.ok(resolved, "native launcher must compile on Windows");
    const expectedImage = basename(resolved).toLowerCase();

    // 1. Unicode argv, Unicode env, Unicode cwd, large (>40 KiB) env block, and exact Job containment.
    const largeEnv: Record<string, string> = {
      SYSTEMROOT: systemRoot,
      TEMP: directory,
      TMP: directory,
      UNICODE_VAL: 'a b "c" \\ é漢🙂 \t\n',
    };
    for (let i = 0; i < 220; i++) {
      largeEnv[`LARGE_VAR_${String(i).padStart(3, "0")}`] =
        `v${i}-` + "x".repeat(200);
    }
    const expectedArgs = [
      "a b",
      'q"uote',
      "back\\",
      "é漢🙂",
      "tab\there",
      "trailing\\\\",
    ];
    const observer = createObserver();
    const adapter = createWindowsAdapter({
      loadNative: observer.loadNative,
      useNativeLauncher: true,
    });
    const out = await open(join(directory, "unicode.out"), "wx+");
    const err = await open(join(directory, "unicode.err"), "wx+");
    try {
      const child = await adapter.launch(
        {
          command: process.execPath,
          args: [
            "-e",
            "process.stdout.write(JSON.stringify({cwd:process.cwd(),args:process.argv.slice(1),unicode:process.env.UNICODE_VAL,large0:process.env.LARGE_VAR_000,large219:process.env.LARGE_VAR_219}))",
            ...expectedArgs,
          ],
          cwd: unicodeCwd,
          env: largeEnv,
          stdout: { file: out.fd },
          stderr: { file: err.fd },
          timeoutMs: 15_000,
          cleanupTimeoutMs: 5000,
        },
        { stdout: out.fd, stderr: err.fd },
      );
      try {
        assert.deepEqual(await child.exit, { exitCode: 0, signal: null });
        assert.ok(observer.job !== undefined);
        const accounting = native.queryAccounting(observer.job);
        assert.equal(
          observer.members.get(BigInt(child.launcherPid)),
          expectedImage,
        );
        assert.equal(
          observer.members.get(BigInt(child.targetPid)),
          basename(process.execPath).toLowerCase(),
        );
        const unexpected = [...observer.members].filter(
          ([pid, image]) =>
            pid !== BigInt(child.launcherPid) &&
            pid !== BigInt(child.targetPid) &&
            image !== "conhost.exe",
        );
        assert.deepEqual(unexpected, []);
        await child.killTree({
          naturalExit: true,
          deadlineMs: performance.now() + 5000,
        });
        assert.equal(observer.members.size, accounting.total);
      } finally {
        await child.killTree().catch(() => {});
      }
    } finally {
      await out.close();
      await err.close();
    }
    const payload = JSON.parse(
      await readFile(join(directory, "unicode.out"), "utf8"),
    ) as {
      cwd: string;
      args: string[];
      unicode: string;
      large0: string;
      large219: string;
    };
    assert.equal(payload.cwd, unicodeCwd);
    assert.deepEqual(payload.args, expectedArgs);
    assert.equal(payload.unicode, largeEnv.UNICODE_VAL);
    assert.equal(payload.large0, largeEnv.LARGE_VAR_000);
    assert.equal(payload.large219, largeEnv.LARGE_VAR_219);

    // 2. Exit codes including 125 (launcher error sentinel) and 0xc000013a.
    for (const code of [0, 17, 125, 259]) {
      const res = await startManaged(
        {
          command: process.execPath,
          args: ["-e", `process.exit(${code})`],
          cwd: directory,
          env: { SYSTEMROOT: systemRoot, TEMP: directory, TMP: directory },
          stdout: { capture: 256 },
          stderr: { capture: 256 },
          timeoutMs: 15_000,
          cleanupTimeoutMs: 5000,
        },
        createWindowsAdapter({ useNativeLauncher: true }),
      ).wait();
      assert.deepEqual(res.errors, []);
      assert.equal(res.exitCode, code);
    }

    // 3. Error stage diagnostic on bad cwd matches windows-launcher.ps1 exactly.
    const badCwd = await startManaged(
      {
        command: process.execPath,
        args: ["-e", "process.exit(0)"],
        cwd: join(directory, "does-not-exist"),
        env: { SYSTEMROOT: systemRoot, TEMP: directory, TMP: directory },
        stdout: { capture: 256 },
        stderr: { capture: 256 },
        timeoutMs: 15_000,
        cleanupTimeoutMs: 5000,
      },
      createWindowsAdapter({ useNativeLauncher: true }),
    ).wait();
    assert.ok(
      badCwd.errors.some((msg) =>
        /windows job launcher failed: launcher create target failed/.test(msg),
      ),
      `unexpected bad-cwd error: ${badCwd.errors.join("; ")}`,
    );

    // 4. Job cleanup reaps live descendant on stop.
    const pidFile = join(directory, "descendant.pid");
    const cmd = startManaged(
      {
        command: process.execPath,
        args: [
          "-e",
          `const {spawn}=require('node:child_process');const {writeFileSync}=require('node:fs');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});writeFileSync(${JSON.stringify(pidFile)},String(c.pid));setInterval(()=>{},1000);`,
        ],
        cwd: directory,
        env: { SYSTEMROOT: systemRoot, TEMP: directory, TMP: directory },
        stdout: { capture: 256 },
        stderr: { capture: 256 },
        timeoutMs: 15_000,
        cleanupTimeoutMs: 5000,
      },
      createWindowsAdapter({ useNativeLauncher: true }),
    );
    const waitDeadline = performance.now() + 8000;
    while (!existsSync(pidFile) && performance.now() < waitDeadline) {
      await delay(10);
    }
    assert.equal(existsSync(pidFile), true, "descendant pid file must appear");
    const descendantPid = Number((await readFile(pidFile, "utf8")).trim());
    const stopped = await cmd.stop();
    assert.equal(stopped.stopped, true);
    assert.equal(stopped.cleanupTimedOut, false);
    assert.deepEqual(stopped.errors, []);
    let alive = false;
    try {
      process.kill(descendantPid, 0);
      alive = true;
    } catch (error) {
      alive = (error as NodeJS.ErrnoException).code === "EPERM";
    }
    assert.equal(alive, false, "descendant must be reaped by Job cleanup");
  },
);

for (const mode of ["disabled-flag", "missing-csc", "failing-csc"] as const) {
  test(
    `forced PowerShell fallback (${mode}) preserves identical Job containment and exit handling`,
    { ...winOnly, timeout: 30_000 },
    async (t) => {
      const directory = await mkdtemp(
        join(tmpdir(), `agentics-ps-fallback-${mode}-`),
      );
      t.after(() =>
        rm(directory, {
          recursive: true,
          force: true,
          maxRetries: 10,
          retryDelay: 100,
        }),
      );
      const systemRoot = (process.env.SYSTEMROOT ?? process.env.SystemRoot)!;
      const { native, createObserver } = queryImageRecorder(systemRoot);
      const observer = createObserver();
      const adapter =
        mode === "disabled-flag"
          ? createWindowsAdapter({
              loadNative: observer.loadNative,
              useNativeLauncher: false,
            })
          : createWindowsAdapter({
              loadNative: observer.loadNative,
              resolveNativeLauncher: (root, env) =>
                resolveWindowsManagedLauncher(root, env, {
                  cscPath:
                    mode === "failing-csc"
                      ? process.execPath
                      : join(directory, "missing-csc.exe"),
                  cacheDir: directory,
                }),
            });
      const out = await open(join(directory, "out"), "wx+");
      const err = await open(join(directory, "err"), "wx+");
      try {
        const child = await adapter.launch(
          {
            command: process.execPath,
            args: [
              "-e",
              "process.stdout.write('fallback-ok'); process.exit(23)",
            ],
            cwd: directory,
            env: { SYSTEMROOT: systemRoot, TEMP: directory, TMP: directory },
            stdout: { file: out.fd },
            stderr: { file: err.fd },
            timeoutMs: 15_000,
            cleanupTimeoutMs: 5000,
          },
          { stdout: out.fd, stderr: err.fd },
        );
        try {
          assert.deepEqual(await child.exit, { exitCode: 23, signal: null });
          assert.ok(observer.job !== undefined);
          const accounting = native.queryAccounting(observer.job);
          assert.equal(
            observer.members.get(BigInt(child.launcherPid)),
            "powershell.exe",
          );
          assert.equal(
            observer.members.get(BigInt(child.targetPid)),
            basename(process.execPath).toLowerCase(),
          );
          const unexpected = [...observer.members].filter(
            ([pid, image]) =>
              pid !== BigInt(child.launcherPid) &&
              pid !== BigInt(child.targetPid) &&
              image !== "conhost.exe",
          );
          assert.deepEqual(unexpected, []);
          await child.killTree({
            naturalExit: true,
            deadlineMs: performance.now() + 5000,
          });
          assert.equal(observer.members.size, accounting.total);
        } finally {
          await child.killTree().catch(() => {});
        }
      } finally {
        await out.close();
        await err.close();
      }
      assert.equal(
        await readFile(join(directory, "out"), "utf8"),
        "fallback-ok",
      );
    },
  );
}
