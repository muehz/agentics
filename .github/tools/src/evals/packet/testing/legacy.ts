import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import type { TestContext } from "node:test";
import { fixtureCases, writeFixture } from "../fixtures/fixture-repo.ts";
import { fixtureTempDir as tmpdir } from "../../platform/testing/fs-fixtures.ts";

export const repoRoot = fileURLToPath(
  new URL("../../../../../../", import.meta.url),
);
export const goldens = fileURLToPath(
  new URL("../fixtures/golden/", import.meta.url),
);
// The golden tests are spread over several test files, which each take a slice
// of this one list so that no case is registered twice or left out.
export const goldenCases = fixtureCases.filter(
  (row) => !("configuration" in row),
);

export async function scratch(t: TestContext) {
  const base = await fs.mkdtemp(path.join(tmpdir(), "agentics-legacy-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  return base;
}
export async function fixture(t: TestContext) {
  const base = await scratch(t);
  const repo = path.join(base, "repo");
  const out = path.join(base, "out");
  writeFixture(repo);
  return { base, repo, out };
}
export async function tree(root: string): Promise<Record<string, Buffer>> {
  const result: Record<string, Buffer> = {};
  async function walk(rel: string) {
    for (const entry of await fs.readdir(path.join(root, rel), {
      withFileTypes: true,
    })) {
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(name);
      else result[name] = await fs.readFile(path.join(root, name));
    }
  }
  try {
    await walk("");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return result;
}

export async function symlink(t: TestContext, target: string, name: string) {
  try {
    await fs.symlink(target, name, "file");
    return true;
  } catch (error) {
    if (
      process.platform === "win32" &&
      (error as NodeJS.ErrnoException).code === "EPERM"
    ) {
      t.skip("symlink creation unavailable");
      return false;
    }
    throw error;
  }
}

export async function bounded(
  command: string,
  args: string[],
  timeout = 120_000,
): Promise<string> {
  const started = performance.now();
  const events: { ms: number; event: string; detail: unknown }[] = [];
  const record = (event: string, detail: unknown) =>
    events.push({ ms: Math.round(performance.now() - started), event, detail });
  const child = spawn(command, args, {
    windowsHide: true,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GOCACHE:
        process.env.GOCACHE || path.join(tmpdir(), "agentics-legacy-gocache"),
    },
  });
  const chunks: Buffer[] = [];
  let size = 0;
  let expired = false;
  let cleanup: Promise<void> | undefined;
  record("spawn", child.pid);
  child.on("exit", (code, signal) => record("exit", { code, signal }));
  function terminate() {
    expired = true;
    if (!child.pid || cleanup) return;
    const pid = child.pid;
    record("deadline", { pid, timeout });
    cleanup = (async () => {
      if (process.platform === "win32") {
        const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
        record("taskkill-spawn", killer.pid);
        const killTimer = setTimeout(() => {
          record("taskkill-deadline", killer.pid);
          killer.kill("SIGKILL");
          child.kill("SIGKILL");
        }, 10_000);
        for (const stream of [killer.stdout, killer.stderr])
          stream.on("data", (bytes: Buffer) =>
            record("taskkill-output", bytes.toString()),
          );
        try {
          const status = await new Promise<number | null>((resolve, reject) => {
            killer.on("error", reject);
            killer.on("close", resolve);
          });
          record("taskkill-close", status);
        } catch (error) {
          record("taskkill-error", String(error));
        } finally {
          clearTimeout(killTimer);
          // A denied tree kill must not leave the observed child running.
          record("child-kill-fallback", child.kill("SIGKILL"));
        }
      } else {
        try {
          process.kill(-pid, "SIGKILL");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
      }
    })();
  }
  const timer = setTimeout(terminate, timeout);
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (bytes: Buffer) => {
      record("data", {
        stream: stream === child.stdout ? "stdout" : "stderr",
        bytes: bytes.length,
      });
      chunks.push(bytes);
      size += bytes.length;
      if (size > 4 * 1024 * 1024) terminate();
    });
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code, signal) => {
        record("close", { code, signal });
        resolve(code);
      });
    });
    await cleanup;
    if (expired && child.pid) {
      let alive = true;
      try {
        process.kill(child.pid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        alive = false;
      }
      record("survivor-check", { pid: child.pid, alive });
      assert.equal(alive, false, JSON.stringify(events));
    }
    assert.equal(
      expired,
      false,
      `bounded process ${child.pid} exceeded ${timeout}ms: ${Buffer.concat(chunks)}\n${JSON.stringify(events)}`,
    );
    assert.equal(code, 0, Buffer.concat(chunks).toString());
    return Buffer.concat(chunks).toString();
  } finally {
    clearTimeout(timer);
  }
}
