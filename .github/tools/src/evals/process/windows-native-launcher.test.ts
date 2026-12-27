import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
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
import { basename, dirname, join } from "node:path";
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
  const result = await resolveWindowsManagedLauncher(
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
    const first = await resolveWindowsManagedLauncher(systemRoot, env, {
      cacheDir,
    });
    assert.ok(first, "expected csc.exe to compile native launcher on Windows");
    assert.match(
      basename(first).toLowerCase(),
      /^agentics-managed-launcher-[0-9a-f]{16}\.exe$/,
    );
    assert.equal(existsSync(first), true);

    // Second lookup hits in-memory cache immediately.
    const second = await resolveWindowsManagedLauncher(systemRoot, env, {
      cacheDir,
    });
    assert.equal(second, first);

    // Deleting the cached .exe triggers transparent recompilation on next resolve.
    rmSync(first, { force: true });
    assert.equal(existsSync(first), false);
    const rebuilt = await resolveWindowsManagedLauncher(systemRoot, env, {
      cacheDir,
    });
    assert.equal(rebuilt, first);
    assert.equal(existsSync(first), true);

    // Invalidating cache still reuses the on-disk content-addressed .exe.
    invalidateWindowsManagedLauncher(first);
    const reusedFromDisk = await resolveWindowsManagedLauncher(
      systemRoot,
      env,
      {
        cacheDir,
      },
    );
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
    const workerScript =
      "const [href, root, dir] = process.argv.slice(1);" +
      "const { resolveWindowsManagedLauncher } = await import(href);" +
      "const out = await resolveWindowsManagedLauncher(root, { SYSTEMROOT: root, TEMP: dir, TMP: dir }, { cacheDir: dir });" +
      "process.stdout.write(String(out));";
    const workers = Array.from({ length: 4 }, () => {
      const child = spawn(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          workerScript,
          moduleHref,
          systemRoot,
          raceDir,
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
    const launcherExe = await resolveWindowsManagedLauncher(root, {
      SYSTEMROOT: root,
      TEMP: tmpdir(),
      TMP: tmpdir(),
    });
    assert.ok(launcherExe);
    const outPath = join(directory, "decoded.txt");
    const script =
      "require('node:fs').writeFileSync(process.argv[1], process.env.ESCAPED)";
    const commandLine = [process.execPath, "-e", script, outPath]
      .map(escapeWindowsArg)
      .join(" ");
    // Emit explicit \uXXXX and UTF-16 surrogate pair escapes instead of raw UTF-8.
    const launchJson =
      `{"application":${JSON.stringify(process.execPath)},` +
      `"commandLine":${JSON.stringify(commandLine)},` +
      `"cwd":${JSON.stringify(directory)},` +
      `"environment":[${JSON.stringify(`SYSTEMROOT=${root}`)},"ESCAPED=\\u00e9\\u6f22\\uD83D\\uDE42\\t\\n\\r\\\\\\"\\/"],` +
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
    const publishJson = async (name: string, record: object) => {
      const pending = join(directory, `${name}.tmp`);
      await writeFile(pending, JSON.stringify(record));
      renameSync(pending, join(directory, name));
    };
    await waitFor("job.json");
    const job = JSON.parse(await readFile(join(directory, "job.json"), "utf8"));
    await publishJson("ready", {
      version: 1,
      launcherPid: job.launcherPid,
      creationTime: job.creationTime,
    });
    await waitFor("target.json");
    const target = JSON.parse(
      await readFile(join(directory, "target.json"), "utf8"),
    );
    await publishJson("target.ready", {
      version: 1,
      pid: target.pid,
      creationTime: target.creationTime,
    });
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
      const launcherExe = await resolveWindowsManagedLauncher(root, {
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
      const launcherExe = await resolveWindowsManagedLauncher(root, {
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
    const resolved = await resolveWindowsManagedLauncher(systemRoot, {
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
          args: ["-e", "process.exit(Number(process.argv[1]))", String(code)],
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
          "const {spawn}=require('node:child_process');const {writeFileSync}=require('node:fs');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});writeFileSync(process.argv[1],String(c.pid));setInterval(()=>{},1000);",
          pidFile,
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
              resolveNativeLauncher: (root, env, opts) =>
                resolveWindowsManagedLauncher(root, env, {
                  ...opts,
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

const fakeCscSource = String.raw`
using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

public static class FakeCsc {
  public static int Main(string[] args) {
    string cfgPath = Path.ChangeExtension(typeof(FakeCsc).Assembly.Location, ".cfg");
    string[] lines = File.ReadAllLines(cfgPath);
    string logPath = lines[0];
    int sleepMs = int.Parse(lines[1]);
    string realCsc = lines.Length > 2 ? lines[2] : "";
    File.AppendAllText(logPath, "1\n");
    if (sleepMs > 0) Thread.Sleep(sleepMs);
    if (string.IsNullOrEmpty(realCsc)) return 1;
    var psi = new ProcessStartInfo(realCsc);
    psi.UseShellExecute = false;
    psi.CreateNoWindow = true;
    var quoted = new string[args.Length];
    for (int i = 0; i < args.Length; i++) {
      quoted[i] = "\"" + args[i].Replace("\"", "\\\"") + "\"";
    }
    psi.Arguments = string.Join(" ", quoted);
    using (var p = Process.Start(psi)) {
      p.WaitForExit();
      return p.ExitCode;
    }
  }
}
`;

async function compileFakeCsc(
  systemRoot: string,
  dir: string,
  name: string,
  cfg: { logPath: string; sleepMs: number; realCsc?: string },
): Promise<string> {
  const realCsc = ["Framework64", "Framework"]
    .map((kind) =>
      join(systemRoot, "Microsoft.NET", kind, "v4.0.30319", "csc.exe"),
    )
    .find((candidate) => existsSync(candidate));
  assert.ok(realCsc, "expected inbox csc.exe on Windows");
  const csPath = join(dir, `${name}.cs`);
  const exePath = join(dir, `${name}.exe`);
  const cfgPath = join(dir, `${name}.cfg`);
  await writeFile(csPath, fakeCscSource, "utf8");
  await writeFile(
    cfgPath,
    `${cfg.logPath}\n${cfg.sleepMs}\n${cfg.realCsc ? realCsc : ""}\n`,
    "utf8",
  );
  const compiled = spawnSync(
    realCsc,
    ["/nologo", "/target:exe", `/out:${exePath}`, csPath],
    { encoding: "utf8", shell: false, windowsHide: true, timeout: 15_000 },
  );
  assert.equal(compiled.status, 0, compiled.stderr || compiled.stdout);
  return exePath;
}

test(
  "async native launcher compilation keeps event loop responsive, coalesces concurrent calls, and honors abort",
  { ...winOnly, timeout: 30_000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "agentics-win-async-csc-"));
    t.after(() =>
      rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    );
    const systemRoot = (process.env.SYSTEMROOT ?? process.env.SystemRoot)!;
    const toolDir = join(dir, "tools");
    const cacheDir = join(dir, "cache");
    await mkdir(toolDir, { recursive: true });
    await mkdir(cacheDir, { recursive: true });
    const countLog = join(dir, "invocations.log");
    const slowCsc = await compileFakeCsc(systemRoot, toolDir, "slow-csc", {
      logPath: countLog,
      sleepMs: 350,
      realCsc: "forward",
    });

    // Event-loop responsiveness: a 20ms interval timer must tick repeatedly while
    // cold compilation runs, and 4 concurrent calls must coalesce into 1 compile.
    let ticks = 0;
    const ticker = setInterval(() => {
      ticks++;
    }, 20);
    const env = { SYSTEMROOT: systemRoot, TEMP: cacheDir, TMP: cacheDir };
    let results: (string | null)[];
    try {
      results = await Promise.all(
        Array.from({ length: 4 }, () =>
          resolveWindowsManagedLauncher(systemRoot, env, {
            cscPath: slowCsc,
            cacheDir,
          }),
        ),
      );
    } finally {
      clearInterval(ticker);
    }
    assert.ok(results[0], "coalesced compilation must produce native launcher");
    for (const r of results) assert.equal(r, results[0]);
    assert.ok(
      ticks >= 5,
      `expected event loop ticks during async compilation, got ${ticks}`,
    );
    const invocations = (await readFile(countLog, "utf8"))
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
    assert.equal(
      invocations.length,
      1,
      `expected 4 concurrent calls to coalesce into 1 compile, got ${invocations.length}`,
    );

    // AbortSignal cancels waiting promptly without poisoning the cache.
    const abortCacheDir = join(dir, "abort-cache");
    await mkdir(abortCacheDir, { recursive: true });
    const hangLog = join(dir, "hang.log");
    const hangCsc = await compileFakeCsc(systemRoot, toolDir, "hang-csc", {
      logPath: hangLog,
      sleepMs: 60_000,
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error("cancelled")), 120);
    const abortStart = performance.now();
    const aborted = await resolveWindowsManagedLauncher(
      systemRoot,
      { SYSTEMROOT: systemRoot, TEMP: abortCacheDir, TMP: abortCacheDir },
      {
        cscPath: hangCsc,
        cacheDir: abortCacheDir,
        compileTimeoutMs: 10_000,
        signal: controller.signal,
      },
    );
    const abortElapsed = performance.now() - abortStart;
    assert.equal(aborted, null);
    assert.ok(
      abortElapsed < 2000,
      `expected prompt abort during cold compilation, took ${abortElapsed.toFixed(1)} ms`,
    );
    // Transient abort must not poison the cache: once the compiler succeeds,
    // a subsequent resolution with the same cache key compiles cleanly.
    const realCsc = ["Framework64", "Framework"]
      .map((kind) =>
        join(systemRoot, "Microsoft.NET", kind, "v4.0.30319", "csc.exe"),
      )
      .find((candidate) => existsSync(candidate))!;
    await writeFile(
      join(toolDir, "hang-csc.cfg"),
      `${hangLog}\n0\n${realCsc}\n`,
      "utf8",
    );
    const recovered = await resolveWindowsManagedLauncher(
      systemRoot,
      { SYSTEMROOT: systemRoot, TEMP: abortCacheDir, TMP: abortCacheDir },
      { cscPath: hangCsc, cacheDir: abortCacheDir, compileTimeoutMs: 10_000 },
    );
    assert.ok(
      recovered && existsSync(recovered),
      "cache must not be poisoned by a cancelled compilation",
    );
  },
);

test(
  "cold-cache compiler timeout within <=15s startup budget preserves PowerShell fallback reserve",
  { ...winOnly, timeout: 30_000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "agentics-win-fallback-budget-"));
    t.after(() =>
      rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    );
    const systemRoot = (process.env.SYSTEMROOT ?? process.env.SystemRoot)!;
    const toolDir = join(dir, "tools");
    const cacheDir = join(dir, "cache");
    await mkdir(toolDir, { recursive: true });
    await mkdir(cacheDir, { recursive: true });
    const hangLog = join(dir, "hang.log");
    const hangCsc = await compileFakeCsc(systemRoot, toolDir, "hang-csc", {
      logPath: hangLog,
      sleepMs: 60_000,
    });

    // 1. With 9s startup budget (<=15s), compile gets ~3s and reserves 6s for
    // PowerShell startup so a hanging compiler falls back cleanly instead of
    // hitting checkStartup's startup deadline.
    const { native, createObserver } = queryImageRecorder(systemRoot);
    const observer = createObserver();
    const adapter = createWindowsAdapter({
      loadNative: observer.loadNative,
      resolveNativeLauncher: (root, env, opts) =>
        resolveWindowsManagedLauncher(root, env, {
          ...opts,
          cscPath: hangCsc,
          cacheDir,
        }),
    });
    const out = await open(join(dir, "out"), "wx+");
    const err = await open(join(dir, "err"), "wx+");
    try {
      const child = await adapter.launch(
        {
          command: process.execPath,
          args: [
            "-e",
            "process.stdout.write('timeout-fallback'); process.exit(29)",
          ],
          cwd: dir,
          env: { SYSTEMROOT: systemRoot, TEMP: dir, TMP: dir },
          stdout: { file: out.fd },
          stderr: { file: err.fd },
          timeoutMs: 9_000,
          cleanupTimeoutMs: 5000,
        },
        { stdout: out.fd, stderr: err.fd },
      );
      try {
        assert.deepEqual(await child.exit, { exitCode: 29, signal: null });
        assert.equal(
          observer.members.get(BigInt(child.launcherPid)),
          "powershell.exe",
        );
        assert.ok(observer.job !== undefined);
        const accounting = native.queryAccounting(observer.job);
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
    assert.equal(await readFile(join(dir, "out"), "utf8"), "timeout-fallback");
    const countAfterTimeout = (await readFile(hangLog, "utf8"))
      .trim()
      .split(/\r?\n/)
      .filter(Boolean).length;
    assert.equal(countAfterTimeout, 1);

    // 2. When remaining budget leaves less than the minimum compile window after
    // PowerShell reserve, cold compilation is skipped immediately (0 compiler
    // invocations) so PowerShell gets the full startup budget.
    const tightRes = await startManaged(
      {
        command: process.execPath,
        args: ["-e", "process.exit(31)"],
        cwd: dir,
        env: { SYSTEMROOT: systemRoot, TEMP: dir, TMP: dir },
        stdout: { capture: 256 },
        stderr: { capture: 256 },
        timeoutMs: 6_500,
        cleanupTimeoutMs: 5000,
      },
      createWindowsAdapter({
        resolveNativeLauncher: (root, env, opts) =>
          resolveWindowsManagedLauncher(root, env, {
            ...opts,
            cscPath: hangCsc,
            cacheDir,
          }),
      }),
    ).wait();
    assert.deepEqual(tightRes.errors, []);
    assert.equal(tightRes.exitCode, 31);
    const countAfterTight = (await readFile(hangLog, "utf8"))
      .trim()
      .split(/\r?\n/)
      .filter(Boolean).length;
    assert.equal(
      countAfterTight,
      1,
      "tight startup budget must skip cold compilation without invoking csc.exe",
    );
  },
);

async function runDefaultCacheResolverSubprocess(
  systemRoot: string,
  env: Record<string, string>,
  unset: readonly string[] = [],
): Promise<string | null> {
  const moduleHref = new URL("./windows-native-launcher.ts", import.meta.url)
    .href;
  const script =
    "const [href, root, unsetJson] = process.argv.slice(1);" +
    "for (const name of JSON.parse(unsetJson)) {" +
    "  for (const key of Object.keys(process.env)) {" +
    "    if (key.toUpperCase() === name.toUpperCase()) delete process.env[key];" +
    "  }" +
    "}" +
    "const { resolveWindowsManagedLauncher } = await import(href);" +
    "const out = await resolveWindowsManagedLauncher(root, { SYSTEMROOT: root, TEMP: process.env.TEMP ?? '', TMP: process.env.TMP ?? '' });" +
    "process.stdout.write(JSON.stringify(out));";
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      script,
      moduleHref,
      systemRoot,
      JSON.stringify(unset),
    ],
    {
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const [code] = (await once(child, "close")) as [number | null];
  assert.equal(code, 0, stderr);
  return JSON.parse(stdout) as string | null;
}

test(
  "default Windows launcher cache uses LOCALAPPDATA or USERPROFILE without touching TEMP/TMP",
  { ...winOnly, timeout: 45_000 },
  async (t) => {
    const base = await mkdtemp(join(tmpdir(), "agentics-win-default-cache-"));
    t.after(() =>
      rm(base, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 50,
      }),
    );
    const systemRoot = (process.env.SYSTEMROOT ?? process.env.SystemRoot)!;

    // 1. LOCALAPPDATA set: compiles into %LOCALAPPDATA%\agentics\managed-launcher
    // and leaves private TEMP/TMP completely empty even on a cold build.
    const localAppData = join(base, "local-app-data");
    const privateTemp1 = join(base, "private-temp-1");
    await mkdir(localAppData, { recursive: true });
    await mkdir(privateTemp1, { recursive: true });
    const resolvedLocal = await runDefaultCacheResolverSubprocess(
      systemRoot,
      {
        SYSTEMROOT: systemRoot,
        LOCALAPPDATA: localAppData,
        TEMP: privateTemp1,
        TMP: privateTemp1,
      },
      ["USERPROFILE"],
    );
    assert.ok(resolvedLocal, "expected compile into LOCALAPPDATA cache");
    assert.equal(
      dirname(resolvedLocal).toLowerCase(),
      join(
        realpathSync.native(localAppData),
        "agentics",
        "managed-launcher",
      ).toLowerCase(),
    );
    assert.match(
      basename(resolvedLocal).toLowerCase(),
      /^agentics-managed-launcher-[0-9a-f]{16}\.exe$/,
    );
    assert.equal(existsSync(resolvedLocal), true);
    assert.deepEqual(
      readdirSync(privateTemp1),
      [],
      "cold compilation must not leave artifacts in caller TEMP/TMP",
    );

    // 2. LOCALAPPDATA unset, USERPROFILE set (e.g. allowlisted test worker env):
    // falls back to %USERPROFILE%\AppData\Local\agentics\managed-launcher and keeps TEMP/TMP empty.
    const userProfile = join(base, "user-profile");
    const profileLocal = join(userProfile, "AppData", "Local");
    const privateTemp2 = join(base, "private-temp-2");
    await mkdir(profileLocal, { recursive: true });
    await mkdir(privateTemp2, { recursive: true });
    const resolvedProfile = await runDefaultCacheResolverSubprocess(
      systemRoot,
      {
        SYSTEMROOT: systemRoot,
        USERPROFILE: userProfile,
        TEMP: privateTemp2,
        TMP: privateTemp2,
      },
      ["LOCALAPPDATA"],
    );
    assert.ok(
      resolvedProfile,
      "expected compile into USERPROFILE AppData\\Local",
    );
    assert.equal(
      dirname(resolvedProfile).toLowerCase(),
      join(
        realpathSync.native(profileLocal),
        "agentics",
        "managed-launcher",
      ).toLowerCase(),
    );
    assert.equal(existsSync(resolvedProfile), true);
    assert.deepEqual(
      readdirSync(privateTemp2),
      [],
      "USERPROFILE fallback must not write into caller TEMP/TMP",
    );

    // 3. Negative: when neither LOCALAPPDATA nor USERPROFILE\AppData\Local exists,
    // or when LOCALAPPDATA is relative/UNC, return null and never write into TEMP/TMP.
    for (const [label, extraEnv, unset] of [
      ["unset-both", {}, ["LOCALAPPDATA", "USERPROFILE"]],
      ["empty-both", { LOCALAPPDATA: "", USERPROFILE: "" }, []],
      [
        "relative-localappdata",
        { LOCALAPPDATA: "relative\\cache", USERPROFILE: userProfile },
        [],
      ],
      [
        "unc-localappdata",
        { LOCALAPPDATA: "\\\\localhost\\share", USERPROFILE: userProfile },
        [],
      ],
      [
        "missing-appdata-local",
        { USERPROFILE: join(base, "empty-profile") },
        ["LOCALAPPDATA"],
      ],
    ] as const) {
      const privateTemp = join(base, `private-temp-${label}`);
      await mkdir(privateTemp, { recursive: true });
      if (label === "missing-appdata-local") {
        await mkdir(join(base, "empty-profile"), { recursive: true });
      }
      const refused = await runDefaultCacheResolverSubprocess(
        systemRoot,
        {
          SYSTEMROOT: systemRoot,
          TEMP: privateTemp,
          TMP: privateTemp,
          ...extraEnv,
        },
        unset,
      );
      assert.equal(
        refused,
        null,
        `${label} must fall back instead of caching in TEMP`,
      );
      assert.deepEqual(
        readdirSync(privateTemp),
        [],
        `${label} must leave TEMP/TMP completely empty`,
      );
    }
  },
);

test(
  "negative: Windows launcher cache refuses junctions, non-directory segments, and invalid target artifacts",
  { ...winOnly, timeout: 30_000 },
  async (t) => {
    const base = await mkdtemp(join(tmpdir(), "agentics-win-cache-tamper-"));
    t.after(() =>
      rm(base, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 50,
      }),
    );
    const systemRoot = (process.env.SYSTEMROOT ?? process.env.SystemRoot)!;

    // 1. Junction at %LOCALAPPDATA%\agentics\managed-launcher must be refused.
    const junctionLocal = join(base, "junction-local");
    const junctionTarget = join(base, "junction-target");
    const privateTemp1 = join(base, "temp-junction");
    await mkdir(join(junctionLocal, "agentics"), { recursive: true });
    await mkdir(junctionTarget, { recursive: true });
    await mkdir(privateTemp1, { recursive: true });
    symlinkSync(
      junctionTarget,
      join(junctionLocal, "agentics", "managed-launcher"),
      "junction",
    );
    const junctionResult = await runDefaultCacheResolverSubprocess(
      systemRoot,
      {
        SYSTEMROOT: systemRoot,
        LOCALAPPDATA: junctionLocal,
        TEMP: privateTemp1,
        TMP: privateTemp1,
      },
      ["USERPROFILE"],
    );
    assert.equal(
      junctionResult,
      null,
      "junction cache directory must be refused",
    );
    assert.deepEqual(readdirSync(junctionTarget), []);
    assert.deepEqual(readdirSync(privateTemp1), []);

    // 2. Non-directory file at %LOCALAPPDATA%\agentics must be refused.
    const fileLocal = join(base, "file-local");
    const privateTemp2 = join(base, "temp-file");
    await mkdir(fileLocal, { recursive: true });
    await mkdir(privateTemp2, { recursive: true });
    await writeFile(join(fileLocal, "agentics"), "not-a-directory", "utf8");
    const fileResult = await runDefaultCacheResolverSubprocess(
      systemRoot,
      {
        SYSTEMROOT: systemRoot,
        LOCALAPPDATA: fileLocal,
        TEMP: privateTemp2,
        TMP: privateTemp2,
      },
      ["USERPROFILE"],
    );
    assert.equal(
      fileResult,
      null,
      "file-blocked cache namespace must be refused",
    );
    assert.deepEqual(readdirSync(privateTemp2), []);

    // 2b. Regular file at %LOCALAPPDATA% itself must also be refused when
    // no agentics child directory exists under it.
    const fileAsBase = join(base, "localappdata-is-a-file");
    const privateTemp2b = join(base, "temp-file-base");
    await writeFile(fileAsBase, "not-a-directory", "utf8");
    await mkdir(privateTemp2b, { recursive: true });
    const fileBaseResult = await runDefaultCacheResolverSubprocess(
      systemRoot,
      {
        SYSTEMROOT: systemRoot,
        LOCALAPPDATA: fileAsBase,
        TEMP: privateTemp2b,
        TMP: privateTemp2b,
      },
      ["USERPROFILE"],
    );
    assert.equal(
      fileBaseResult,
      null,
      "regular file at LOCALAPPDATA must be refused",
    );
    assert.deepEqual(readdirSync(privateTemp2b), []);

    // 3. Zero-byte file or directory planted at the exact target .exe path must be refused.
    const goodDir = join(base, "good-cache");
    const env = { SYSTEMROOT: systemRoot, TEMP: goodDir, TMP: goodDir };
    const built = await resolveWindowsManagedLauncher(systemRoot, env, {
      cacheDir: goodDir,
    });
    assert.ok(built, "expected baseline compilation");
    const exeName = basename(built);

    const zeroDir = join(base, "zero-byte-cache");
    await mkdir(zeroDir, { recursive: true });
    await writeFile(join(zeroDir, exeName), "");
    const zeroResult = await resolveWindowsManagedLauncher(systemRoot, env, {
      cacheDir: zeroDir,
    });
    assert.equal(
      zeroResult,
      null,
      "zero-byte cached executable must be refused",
    );

    const dirAtTarget = join(base, "dir-at-target-cache");
    await mkdir(join(dirAtTarget, exeName), { recursive: true });
    const dirResult = await resolveWindowsManagedLauncher(systemRoot, env, {
      cacheDir: dirAtTarget,
    });
    assert.equal(
      dirResult,
      null,
      "directory at target .exe path must be refused",
    );
  },
);
