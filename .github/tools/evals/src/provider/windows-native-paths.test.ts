import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { test } from "node:test";
import { decodeByteString } from "../encoding/byte-string.ts";
import { windowsReadBounded, windowsWriteFile } from "./windows-native-io.ts";
import { windowsApplicationErrors } from "./windows-native-errno.ts";

// Recorded from APPLICATION_ERROR through EWINDOWS on Windows with Go 1.27.4.
const expectedApplicationErrors = [
  "argument list too long",
  "permission denied",
  "address already in use",
  "cannot assign requested address",
  "advertise error",
  "address family not supported by protocol",
  "resource temporarily unavailable",
  "operation already in progress",
  "invalid exchange",
  "bad file descriptor",
  "file descriptor in bad state",
  "bad message",
  "invalid request descriptor",
  "invalid request code",
  "invalid slot",
  "bad font file format",
  "device or resource busy",
  "operation canceled",
  "no child processes",
  "channel number out of range",
  "communication error on send",
  "software caused connection abort",
  "connection refused",
  "connection reset by peer",
  "resource deadlock avoided",
  "resource deadlock avoided",
  "destination address required",
  "numerical argument out of domain",
  "RFS specific error",
  "disk quota exceeded",
  "file exists",
  "bad address",
  "file too large",
  "host is down",
  "no route to host",
  "identifier removed",
  "invalid or incomplete multibyte or wide character",
  "operation now in progress",
  "interrupted system call",
  "invalid argument",
  "input/output error",
  "transport endpoint is already connected",
  "is a directory",
  "is a named type file",
  "key has expired",
  "key was rejected by service",
  "key has been revoked",
  "level 2 halted",
  "level 2 not synchronized",
  "level 3 halted",
  "level 3 reset",
  "can not access a needed shared library",
  "accessing a corrupted shared library",
  "cannot exec a shared library directly",
  "attempting to link in too many shared libraries",
  ".lib section in a.out corrupted",
  "link number out of range",
  "too many levels of symbolic links",
  "wrong medium type",
  "too many open files",
  "too many links",
  "message too long",
  "multihop attempted",
  "file name too long",
  "no XENIX semaphores available",
  "network is down",
  "network dropped connection on reset",
  "network is unreachable",
  "too many open files in system",
  "no anode",
  "no buffer space available",
  "no CSI structure available",
  "no data available",
  "no such device",
  "exec format error",
  "required key not available",
  "no locks available",
  "link has been severed",
  "no medium found",
  "cannot allocate memory",
  "no message of desired type",
  "machine is not on the network",
  "package not installed",
  "protocol not available",
  "no space left on device",
  "out of streams resources",
  "device not a stream",
  "function not implemented",
  "block device required",
  "transport endpoint is not connected",
  "directory not empty",
  "not a XENIX named type file",
  "state not recoverable",
  "socket operation on non-socket",
  "operation not supported",
  "inappropriate ioctl for device",
  "name not unique on network",
  "no such device or address",
  "operation not supported",
  "value too large for defined data type",
  "owner died",
  "operation not permitted",
  "protocol family not supported",
  "broken pipe",
  "protocol error",
  "protocol not supported",
  "protocol wrong type for socket",
  "numerical result out of range",
  "remote address changed",
  "object is remote",
  "remote I/O error",
  "interrupted system call should be restarted",
  "read-only file system",
  "cannot send after transport endpoint shutdown",
  "socket type not supported",
  "illegal seek",
  "no such process",
  "srmount error",
  "stale NFS file handle",
  "streams pipe error",
  "timer expired",
  "connection timed out",
  "too many references: cannot splice",
  "text file busy",
  "structure needs cleaning",
  "protocol driver not attached",
  "too many users",
  "resource temporarily unavailable",
  "invalid cross-device link",
  "exchange full",
  "not supported by windows",
];

test(
  "Windows native I/O handles long paths, raw WTF-8, and drive-relative paths",
  {
    skip: process.platform !== "win32",
    timeout: 120_000,
  },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "agentics-native-paths-"));
    try {
      await t.test("application errno text", () => {
        assert.deepEqual(windowsApplicationErrors, expectedApplicationErrors);
      });
      await t.test("long absolute path", async () => {
        const long = join(
          dir,
          "a".repeat(100),
          "b".repeat(100),
          "c".repeat(80),
        );
        mkdirSync(long, { recursive: true });
        const seed = join(long, "long-seed");
        const written = join(long, "long-written");
        const payload = Buffer.from("path-test-long");
        writeFileSync(seed, payload);
        assert.deepEqual(await windowsReadBounded(seed, 16 << 20), payload);
        await windowsWriteFile(written, payload);
        assert.deepEqual(readFileSync(written), payload);
      });
      await t.test("raw WTF-8 directory component", async () => {
        const name = Buffer.from([0x72, 0x61, 0x77, 0x2d, 0xed, 0xb3, 0xbe]);
        const raw = Buffer.concat([Buffer.from(`${dir}\\`), name]);
        const seed = Buffer.concat([raw, Buffer.from("\\raw-wtf8-seed")]);
        const written = Buffer.concat([raw, Buffer.from("\\raw-wtf8-written")]);
        const payload = Buffer.from("path-test-raw-wtf8");
        mkdirSync(raw);
        try {
          assert.ok(
            readdirSync(dir, { encoding: "buffer" }).some((entry) =>
              entry.equals(name),
            ),
          );
          writeFileSync(seed, payload);
          assert.deepEqual(
            await windowsReadBounded(decodeByteString(seed), 16 << 20),
            payload,
          );
          await windowsWriteFile(decodeByteString(written), payload);
          assert.deepEqual(readFileSync(written), payload);
        } finally {
          if (existsSync(seed)) unlinkSync(seed);
          if (existsSync(written)) unlinkSync(written);
          rmdirSync(raw);
        }
      });
      await t.test("same-drive-relative path", async (t) => {
        const drive = /^[a-z]:/i.exec(parse(dir).root)?.[0];
        if (drive === undefined) {
          t.skip(
            "drive-relative fixture requires a drive-letter temporary directory",
          );
          return;
        }
        const cwd = join(dir, "cwd");
        mkdirSync(cwd);
        const previousCwd = process.cwd();
        const payload = Buffer.from("path-test-drive-relative");
        writeFileSync(join(dir, "drive-relative-seed"), payload);
        try {
          process.chdir(cwd);
          assert.deepEqual(
            await windowsReadBounded(
              `${drive}..\\drive-relative-seed`,
              16 << 20,
            ),
            payload,
          );
          await windowsWriteFile(`${drive}..\\drive-relative-written`, payload);
          assert.deepEqual(
            readFileSync(join(dir, "drive-relative-written")),
            payload,
          );
        } finally {
          process.chdir(previousCwd);
        }
      });
      await t.test("NUL device discards writes and returns EOF", async (t) => {
        let writePid: number | undefined;
        let readPid: number | undefined;
        await windowsWriteFile("NUL", Buffer.from("synthetic"), {
          onSpawn: (pid) => {
            writePid = pid;
          },
        });
        assert.deepEqual(
          await windowsReadBounded("NUL", 16 << 20, {
            onSpawn: (pid) => {
              readPid = pid;
            },
          }),
          Buffer.alloc(0),
        );
        assert.ok(writePid && readPid);
        for (const pid of [writePid, readPid])
          assert.throws(() => process.kill(pid!, 0), { code: "ESRCH" });
        t.diagnostic(
          `NUL write helper ${writePid} and read helper ${readPid} exited`,
        );
      });
      await t.test(
        "message-mode pipe returns the entire message",
        async (t) => {
          // The Windows Go 1.27.4 oracle read all 1,000 bytes without error.
          const name = `agentics-native-message-${randomBytes(16).toString("hex")}`;
          const source = `$ErrorActionPreference='Stop';$name=[Console]::In.ReadLine();$p=New-Object System.IO.Pipes.NamedPipeServerStream($name,[System.IO.Pipes.PipeDirection]::Out,1,[System.IO.Pipes.PipeTransmissionMode]::Message,[System.IO.Pipes.PipeOptions]::Asynchronous);try{$wait=$p.WaitForConnectionAsync();[Console]::Out.WriteLine('READY');[Console]::Out.Flush();if(-not $wait.Wait(10000)){throw 'connect deadline'};$b=[Text.Encoding]::ASCII.GetBytes(('m'*1000));$p.Write($b,0,$b.Length);$p.Flush()}finally{$p.Dispose()}`;
          const server = spawn(
            "powershell.exe",
            [
              "-NoProfile",
              "-NonInteractive",
              "-EncodedCommand",
              Buffer.from(source, "utf16le").toString("base64"),
            ],
            { windowsHide: true, stdio: "pipe" },
          );
          const serverExit = once(server, "exit");
          server.stdin.on("error", () => {});
          let helperPid: number | undefined;
          try {
            server.stdin.end(`${name}\n`);
            const ready = await Promise.race([
              once(server.stdout, "data", { signal: t.signal }).then(([data]) =>
                String(data),
              ),
              serverExit.then(([code, signal]) =>
                assert.fail(
                  `message pipe fixture exited before readiness (${code}, ${signal})`,
                ),
              ),
            ]);
            assert.match(ready, /^READY\s/);
            assert.deepEqual(
              await windowsReadBounded(`\\\\.\\pipe\\${name}`, 16 << 20, {
                onSpawn: (pid) => {
                  helperPid = pid;
                },
              }),
              Buffer.alloc(1000, 0x6d),
            );
          } finally {
            const timer = setTimeout(() => server.kill(), 12000);
            timer.unref();
            try {
              await serverExit;
            } finally {
              clearTimeout(timer);
            }
            if (server.pid)
              assert.throws(() => process.kill(server.pid!, 0), {
                code: "ESRCH",
              });
            if (helperPid)
              assert.throws(() => process.kill(helperPid!, 0), {
                code: "ESRCH",
              });
            t.diagnostic(
              `message pipe fixture ${server.pid} and helper ${helperPid} exited`,
            );
          }
          assert.ok(server.pid && helperPid);
          assert.deepEqual(await serverExit, [0, null]);
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
