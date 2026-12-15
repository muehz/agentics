import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { loadWindowsKoffi } from "../platform/windows-koffi.ts";
import { redactFile } from "./redaction.ts";
import {
  windowsReadBounded,
  windowsWriteFile,
  WindowsNativeIoCapabilityError,
} from "./windows-native-io.ts";

test(
  "negative: blocked native read times out and its owned helper exits",
  { skip: process.platform !== "win32", timeout: 20_000 },
  async (t) => {
    const name = `agentics-native-block-${randomBytes(16).toString("hex")}`;
    const script = `$ErrorActionPreference='Stop';$name=[Console]::In.ReadLine();$p=New-Object System.IO.Pipes.NamedPipeServerStream($name,[System.IO.Pipes.PipeDirection]::InOut,1);try{$pending=$p.WaitForConnectionAsync();[Console]::Out.WriteLine('READY');[Console]::Out.Flush();$end=[Console]::In.ReadLineAsync();if(-not $end.Wait(10000)){throw 'fixture deadline'}}finally{$p.Dispose()}`;
    const server = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      { windowsHide: true, stdio: "pipe" },
    );
    const exited = once(server, "exit");
    server.stdin.on("error", () => {});
    let helperPid: number | undefined;
    try {
      server.stdin.write(`${name}\n`);
      const ready = await once(server.stdout, "data");
      assert.match(String(ready[0]), /^READY\s/);
      await assert.rejects(
        windowsReadBounded(`\\\\.\\pipe\\${name}`, 16 << 20, {
          timeoutMs: 2500,
          onSpawn: (pid) => {
            helperPid = pid;
          },
        }),
        { name: "WindowsNativeIoCapabilityError", message: /timed out/ },
      );
      assert.ok(helperPid);
      assert.throws(() => process.kill(helperPid!, 0), { code: "ESRCH" });
    } finally {
      server.stdin.end("\n");
      const timer = setTimeout(() => server.kill(), 5000);
      timer.unref();
      try {
        await exited;
      } finally {
        clearTimeout(timer);
      }
      if (server.pid)
        assert.throws(() => process.kill(server.pid!, 0), { code: "ESRCH" });
      t.diagnostic(
        `helper PID ${helperPid} and fixture PID ${server.pid} exited`,
      );
    }
  },
);

test(
  "negative: pre-ack timeout terminates an owned compiler-shaped descendant",
  { skip: process.platform !== "win32", timeout: 15_000 },
  async (t) => {
    let helper: number | undefined;
    let descendant: number | undefined;
    await assert.rejects(
      windowsReadBounded("unused", 16 << 20, {
        timeoutMs: 2500,
        onSpawn: (pid) => {
          helper = pid;
        },
        onTestDescendant: (pid) => {
          descendant = pid;
        },
        testFault: { preAckChild: true },
      }),
      { name: "WindowsNativeIoCapabilityError", message: /timed out/ },
    );
    assert.ok(helper);
    assert.ok(
      descendant,
      "owned descendant must actually start before timeout",
    );
    assert.throws(() => process.kill(helper!, 0), { code: "ESRCH" });
    assert.throws(() => process.kill(descendant!, 0), { code: "ESRCH" });
    t.diagnostic(
      `pre-ack helper PID ${helper} and owned descendant PID ${descendant} exited`,
    );
  },
);

test(
  "negative: an unavailable Windows native helper fails before changing a file",
  { skip: process.platform !== "win32", timeout: 30_000 },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "agentics-native-unavailable-"));
    const file = join(dir, "stream");
    const prior = process.env.SystemRoot;
    try {
      await writeFile(file, "before");
      process.env.SystemRoot = join(dir, "missing-system-root");
      await assert.rejects(
        windowsWriteFile(file, Buffer.from("after")),
        WindowsNativeIoCapabilityError,
      );
      assert.equal((await readFile(file)).toString(), "before");
    } finally {
      if (prior === undefined) delete process.env.SystemRoot;
      else process.env.SystemRoot = prior;
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  "negative: native short, zero and failed I/O preserves Go error ordering",
  { skip: process.platform !== "win32", timeout: 30_000 },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "agentics-native-faults-"));
    const file = join(dir, "stream");
    const payload = Buffer.from("bounded-native-write-test");
    try {
      await windowsWriteFile(file, Buffer.alloc(0));
      assert.equal((await readFile(file)).length, 0);
      await windowsWriteFile(file, payload, { testFault: { writeLimit: 3 } });
      assert.deepEqual(await readFile(file), payload);
      await assert.rejects(
        windowsReadBounded(file, 16 << 20, { testFault: { console: true } }),
        {
          name: "WindowsNativeIoCapabilityError",
          message: /console handles are not supported/,
        },
      );
      assert.deepEqual(await readFile(file), payload);
      await assert.rejects(
        windowsWriteFile(file, payload, { testFault: { zeroWrite: true } }),
        { message: `write ${file}: unexpected EOF` },
      );
      assert.equal((await readFile(file)).length, 0);
      await assert.rejects(
        windowsWriteFile(file, payload, { testFault: { write: 5, close: 6 } }),
        { message: `write ${file}: Access is denied.` },
      );
      await assert.rejects(
        windowsReadBounded(file, 16 << 20, {
          testFault: { read: 5, close: 6 },
        }),
        {
          message: `read ${file}: read ${file}: Access is denied.\nclose ${file}: close ${file}: The handle is invalid.`,
        },
      );
      await assert.rejects(
        windowsReadBounded(file, 16 << 20, { testFault: { read: 0x20000020 } }),
        { message: `read ${file}: read ${file}: file too large` },
      );
      await assert.rejects(
        windowsWriteFile(file, payload, { testFault: { close: 6 } }),
        { message: `close ${file}: The handle is invalid.` },
      );
      assert.deepEqual(await readFile(file), payload);
      let uncertainPid: number | undefined;
      await assert.rejects(
        windowsWriteFile(file, payload, {
          onSpawn: (pid) => {
            uncertainPid = pid;
          },
          testFault: { transportAfterOpen: true },
        }),
        WindowsNativeIoCapabilityError,
      );
      assert.equal(
        (await readFile(file)).length,
        0,
        "failed transport must not replay a truncated write",
      );
      assert.ok(uncertainPid);
      assert.throws(() => process.kill(uncertainPid!, 0), { code: "ESRCH" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  "Windows full-file redaction of 16 MiB remains bounded and removes credentials",
  { skip: process.platform !== "win32", timeout: 30_000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "agentics-native-redaction-"));
    const file = join(dir, "stream");
    const secrets = ["A", "B", "C"].map((name) => ({
      name,
      value: `fake-${randomBytes(24).toString("hex")}`,
    }));
    try {
      const data = Buffer.alloc(16 << 20, 0x78);
      for (let index = 0; index < secrets.length; index++)
        data.write(secrets[index]!.value, 200 + index * 1000);
      await writeFile(file, data);
      const started = performance.now();
      const result = await redactFile(file, secrets);
      const elapsed = performance.now() - started;
      const output = await readFile(file);
      assert.ok(
        elapsed < 3000,
        `full-file redaction took ${elapsed.toFixed(1)}ms`,
      );
      assert.deepEqual(
        result,
        secrets.map(({ name }) => ({ name, count: 1 })),
      );
      for (const secret of secrets)
        assert.equal(output.includes(secret.value), false);
      t.diagnostic(`full-file redaction took ${elapsed.toFixed(1)}ms`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  "ordinary Windows regular-file native I/O uses in-process koffi without spawning a helper",
  { skip: process.platform !== "win32", timeout: 30_000 },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "agentics-native-zero-spawn-"));
    const file = join(dir, "stream.txt");
    const trace = join(dir, "spawns.jsonl");
    const preload = join(dir, "observe.cjs");
    const probe = join(dir, "probe.mjs");
    try {
      await writeFile(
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
      await writeFile(
        probe,
        `import assert from "node:assert/strict";
import { windowsReadBounded, windowsWriteFile } from ${JSON.stringify(new URL("./windows-native-io.ts", import.meta.url).href)};
const file = ${JSON.stringify(file)};
const payload = Buffer.from("in-process-koffi-payload");
await windowsWriteFile(file, payload);
const readBack = await windowsReadBounded(file, 16 << 20);
assert.deepEqual(readBack, payload);
await windowsWriteFile(file, Buffer.from("shorter"));
const truncated = await windowsReadBounded(file, 16 << 20);
assert.deepEqual(truncated, Buffer.from("shorter"));`,
      );
      const child = spawn(process.execPath, ["--require", preload, probe], {
        stdio: "pipe",
        windowsHide: true,
      });
      const stderr: Buffer[] = [];
      child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
      const [code] = await once(child, "exit");
      assert.equal(code, 0, Buffer.concat(stderr).toString("utf8"));
      let commands: string[] = [];
      try {
        commands = (await readFile(trace, "utf8"))
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as string);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      assert.deepEqual(commands, []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  "in-process koffi I/O rejects UNC, device, and NT namespace paths so they stay on the bounded helper",
  { skip: process.platform !== "win32" },
  () => {
    const root = process.env.SystemRoot ?? process.env.SYSTEMROOT;
    assert.ok(root);
    const native = loadWindowsKoffi(root);
    assert.equal(native.isLocalFixedDrivePath(root), true);
    for (const remoteOrDevice of [
      "\\\\nonexistent-server\\share\\file.txt",
      "//nonexistent-server/share/file.txt",
      "\\\\?\\UNC\\nonexistent-server\\share\\file.txt",
      "\\\\.\\pipe\\agentics-eval-test",
      "\\??\\C:\\Windows\\win.ini",
    ]) {
      assert.equal(
        native.isLocalFixedDrivePath(remoteOrDevice),
        false,
        remoteOrDevice,
      );
      assert.equal(
        native.providerIo(remoteOrDevice, undefined, 1024),
        null,
        remoteOrDevice,
      );
    }
  },
);

test(
  "in-process koffi I/O rejects paths beneath a reparse-point ancestor while the bounded helper still reads them",
  { skip: process.platform !== "win32" },
  async () => {
    const root = process.env.SystemRoot ?? process.env.SYSTEMROOT;
    assert.ok(root);
    const native = loadWindowsKoffi(root);
    const dir = await mkdtemp(
      join(tmpdir(), "agentics-koffi-reparse-ancestor-"),
    );
    try {
      const target = join(dir, "target");
      const link = join(dir, "linked-dir");
      const { mkdir } = await import("node:fs/promises");
      await mkdir(target);
      const file = join(target, "output.txt");
      await writeFile(file, "through-junction");
      await symlink(target, link, "junction");
      const viaLink = join(link, "output.txt");
      assert.equal(native.isLocalFixedPlainDirectory(link), false);
      assert.equal(native.providerIo(viaLink, undefined, 1024), null);
      assert.deepEqual(
        await windowsReadBounded(viaLink, 16 << 20),
        Buffer.from("through-junction"),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
