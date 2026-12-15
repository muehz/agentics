import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fixtureTempDir as tmpdir } from "../platform/testing/fs-fixtures.ts";
import { runOwnedProcess } from "./owned-process.ts";

test("owned process rejects a missing executable", async (t) => {
  const base = await fs.mkdtemp(path.join(tmpdir(), "agentics-owned-startup-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  await assert.rejects(
    runOwnedProcess(path.join(base, "missing-executable"), [], {
      timeoutMs: 1000,
    }),
    /start/,
  );
});

test("owned process rejects a command that exceeds its timeout", async () => {
  await assert.rejects(
    runOwnedProcess(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
      timeoutMs: 100,
    }),
    /timeout/,
  );
});

test("owned process rejects output that exceeds its byte limit", async () => {
  await assert.rejects(
    runOwnedProcess(
      process.execPath,
      ["-e", "process.stdout.write('x'.repeat(10000))"],
      { timeoutMs: 5000, maxBytes: 16 },
    ),
    /output/,
  );
});

test(
  "owned process reports a denied group signal with the output limit failure",
  { skip: process.platform === "win32" },
  async (t) => {
    const kill = process.kill;
    const denied = Object.assign(new Error("kill EPERM"), { code: "EPERM" });
    t.mock.method(
      process,
      "kill",
      (...[pid, signal]: Parameters<typeof kill>) => {
        if (pid < 0 && signal === "SIGKILL") throw denied;
        return kill(pid, signal);
      },
    );
    await assert.rejects(
      runOwnedProcess(
        process.execPath,
        ["-e", "process.stdout.write('x'.repeat(10000))"],
        { timeoutMs: 5000, maxBytes: 16 },
      ),
      { message: /output limit.*could not signal/, cause: denied },
    );
  },
);

/**
 * Waits up to five seconds for a process to end. The orphaned descendant is
 * reaped by whichever process adopts it, not by this one, so a killed
 * descendant can stay a zombie that still answers signal 0. On Linux a
 * zombie counts as ended; elsewhere the wait covers a slow reaper.
 */
async function ended(pid: number): Promise<boolean> {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return true;
      throw error;
    }
    if (process.platform === "linux") {
      try {
        const stat = await fs.readFile(`/proc/${pid}/stat`, "utf8");
        if (stat.slice(stat.lastIndexOf(")") + 2).startsWith("Z")) return true;
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        // Reaping after the stat file opens can make the read fail with ESRCH.
        if (code === "ENOENT" || code === "ESRCH") return true;
        throw error;
      }
    }
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test(
  "deadline owns a pipe-holding descendant after its leader has exited",
  { timeout: 35000 },
  async (t) => {
    const base = await fs.mkdtemp(
      path.join(tmpdir(), "agentics-owned-descendant-"),
    );
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    const marker = path.join(base, "owned.json");
    const timeoutMs = process.platform === "win32" ? 8000 : 3000;
    const descendant =
      "setTimeout(()=>process.exit(0),60000);setInterval(()=>{},1000)";
    const leader =
      "const fs=require('node:fs'),{spawn}=require('node:child_process');const child=spawn(process.execPath,['-e'," +
      JSON.stringify(descendant) +
      "],{detached:process.platform==='win32',stdio:['ignore','inherit','inherit']});fs.writeFileSync(process.argv[1],JSON.stringify({leader:process.pid,child:child.pid}));child.unref();process.exit(0)";
    let outerFired = false;
    const outer = setTimeout(async () => {
      outerFired = true;
      try {
        const owned = JSON.parse(await fs.readFile(marker, "utf8")) as {
          child: number;
        };
        process.kill(owned.child, "SIGKILL");
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        if (code !== "ESRCH" && code !== "ENOENT") throw error;
      }
    }, timeoutMs + 10000);
    const started = Date.now();
    try {
      await assert.rejects(
        runOwnedProcess(process.execPath, ["-e", leader, marker], {
          timeoutMs,
        }),
        /timeout/,
      );
    } finally {
      clearTimeout(outer);
    }
    assert.equal(
      outerFired,
      false,
      "the independent outer guard must not perform production cleanup",
    );
    assert.ok(
      Date.now() - started < timeoutMs + 8000,
      "leader exit must not defeat the bounded process lifetime",
    );
    const owned = JSON.parse(await fs.readFile(marker, "utf8")) as {
      leader: number;
      child: number;
    };
    for (const pid of [owned.leader, owned.child]) {
      assert.ok(Number.isSafeInteger(pid) && pid > 0);
      assert.ok(await ended(pid), `current owned descendant ${pid} survived`);
    }
  },
);

test("owned process preserves binary stdin and reports the actual command PID", async () => {
  const input = Buffer.from([0, 255, 13, 10]);
  const result = await runOwnedProcess(
    process.execPath,
    [
      "-e",
      "const chunks=[];process.stdin.on('data',b=>chunks.push(b));process.stdin.on('end',()=>{process.stdout.write(Buffer.concat(chunks));process.stderr.write(String(process.pid))})",
    ],
    { input, timeoutMs: 5000 },
  );
  assert.equal(result.exitCode, 0);
  assert.equal(result.signal, null);
  assert.deepEqual(result.stdout, input);
  assert.equal(Number(result.stderr.toString()), result.provenance.pid);
});
