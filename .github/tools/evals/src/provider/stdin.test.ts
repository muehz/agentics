import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";

test(
  "prompt descriptor starts at offset zero and releases the owned temp file once",
  { timeout: 180_000 },
  async (t) => {
    const contained =
      (process.platform === "win32" &&
        process.env.AGENTICS_STDIN_SUITE_CONTAINED === "windows-job") ||
      (process.platform === "linux" &&
        process.env.AGENTICS_POSIX_LIFECYCLE_CONTAINER === "1" &&
        process.env.AGENTICS_STDIN_SUITE_CONTAINED === "linux-namespace");
    if (!contained) {
      t.skip(
        "native prompt tests require the owned stdin-suite Windows Job or stdin container entrypoint",
      );
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), "agentics-stdin-test-"));
    const previous = {
      TMP: process.env.TMP,
      TEMP: process.env.TEMP,
      TMPDIR: process.env.TMPDIR,
    };
    try {
      process.env.TMP = dir;
      process.env.TEMP = dir;
      process.env.TMPDIR = dir;
      const { promptInput } = await import("./stdin.ts");
      const empty = await promptInput(Buffer.alloc(0));
      try {
        assert.deepEqual(readFileSync(empty.path), Buffer.alloc(0));
      } finally {
        await empty.release();
      }
      assert.equal(existsSync(empty.path), false);
      const input = Buffer.concat([
        Buffer.alloc(2 * 1024 * 1024, 0x61),
        Buffer.from([0, 255]),
        Buffer.from("\r\nπ"),
      ]);
      let owned: Awaited<ReturnType<typeof promptInput>> | undefined;
      try {
        owned = await promptInput(input);
        assert.equal(dirname(owned.path), dir);
        assert.match(
          basename(owned.path),
          /^agentics-evals-stdin-[A-Z2-7]{26}$/,
        );
        assert.equal(existsSync(owned.path), true);
        if (process.platform !== "win32")
          assert.equal(
            statSync(owned.path).mode & 0o777,
            0o600 & ~process.umask(),
          );
        assert.deepEqual(readFileSync(owned.path), input);
        const child = spawnSync(
          process.execPath,
          [
            "-e",
            "const c=require('node:crypto');const f=require('node:fs');process.stdout.write(c.createHash('sha256').update(f.readFileSync(0)).digest('hex'))",
          ],
          {
            stdio: [owned.fd, "pipe", "pipe"],
            encoding: "utf8",
            timeout: 10_000,
            windowsHide: true,
          },
        );
        assert.equal(child.status, 0, child.stderr);
        assert.equal(
          child.stdout,
          createHash("sha256").update(input).digest("hex"),
        );
        await owned.release();
        assert.equal(existsSync(owned.path), false);
        await assert.rejects(owned.release(), /file already closed/);
        owned = undefined;
      } finally {
        if (owned && existsSync(owned.path))
          await owned.release().catch(() => {});
      }
    } finally {
      for (const key of ["TMP", "TEMP", "TMPDIR"] as const) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
