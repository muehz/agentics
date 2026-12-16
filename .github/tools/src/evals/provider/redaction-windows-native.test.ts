import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  backupSkipReason,
  operationFailure,
} from "../testing/windows-capability.ts";
import { redactFile } from "./redaction.ts";

// Rows recorded from the Go redaction code on Windows; the file names the commit
// and Go version. Only the two fixture paths vary between runs.
const recorded = JSON.parse(
  readFileSync(
    new URL("./fixtures/redaction-windows-native.json", import.meta.url),
    "utf8",
  ),
) as {
  rows: { target: "locked" | "pipe"; Error: string; NativeCodes: number[] }[];
};

test(
  "negative: Windows redaction preserves actual Go sharing and pipe-busy errors",
  { skip: process.platform !== "win32", timeout: 180_000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "agentics-redaction-native-"));
    const locked = join(dir, "locked-stream");
    const pipe = `\\\\.\\pipe\\agentics-redaction-${randomBytes(16).toString("hex")}`;
    const secret = `fake-${randomBytes(24).toString("hex")}`;
    const bytes = Buffer.from(`prefix ${secret} suffix`);
    writeFileSync(locked, bytes);
    const env: NodeJS.ProcessEnv = {};
    for (const name of [
      "PATH",
      "PATHEXT",
      "SYSTEMROOT",
      "USERPROFILE",
      "LOCALAPPDATA",
      "APPDATA",
      "TEMP",
      "TMP",
      "PSModuleAnalysisCachePath",
    ])
      if (process.env[name] !== undefined) env[name] = process.env[name];
    const fixture = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        fileURLToPath(
          new URL("./vectors/windows-redaction-fixture.ps1", import.meta.url),
        ),
      ],
      { cwd: process.cwd(), env, stdio: "pipe", windowsHide: true },
    );
    const exited = once(fixture, "exit");
    fixture.stdin.on("error", () => {});
    const lines = createInterface({ input: fixture.stdout });
    const iterator = lines[Symbol.asyncIterator]();
    let stderr = "";
    fixture.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const nextLine = async () => {
      const deadline = new Promise<never>((_, reject) => {
        const timer = setTimeout(
          () => reject(new Error("fixture deadline")),
          75_000,
        );
        timer.unref();
      });
      const row = await Promise.race([iterator.next(), deadline]);
      if (row.done) throw new Error(`fixture exited early: ${stderr}`);
      return JSON.parse(row.value);
    };
    try {
      fixture.stdin.write(
        JSON.stringify({
          dir,
          lock: locked,
          pipe,
        }) + "\n",
      );
      const ready = (await nextLine()) as { ready: boolean };
      assert.equal(ready.ready, true);
      assert.deepEqual(
        recorded.rows.map((r) => r.NativeCodes),
        [
          [32, 32],
          [231, 231],
        ],
      );
      // An elevated token with a backup privilege reads a share-none file, so
      // probe Node's own read of the held file before asserting the refusal.
      const lockedProbe = await operationFailure(() => readFileSync(locked));
      const lockedRefused =
        (lockedProbe?.error as NodeJS.ErrnoException | undefined)?.code ===
        "EBUSY";
      for (const [index, name, target] of [
        [0, "locked file", locked],
        [1, "occupied pipe", pipe],
      ] as const) {
        await t.test(
          `actual Go ${name}: read error then failure-note error`,
          {
            skip:
              index === 0
                ? backupSkipReason(
                    lockedRefused,
                    "the share-none holder's read refusal",
                  )
                : false,
          },
          async () => {
            const row = recorded.rows[index]!;
            assert.equal(row.target, index === 0 ? "locked" : "pipe");
            const expected = row.Error.replaceAll(
              index === 0
                ? "__AGENTICS_REDACTION_LOCKED__"
                : "__AGENTICS_REDACTION_PIPE__",
              target,
            );
            assert.equal(expected.split("\n").length, 2);
            assert.ok(
              expected.startsWith(
                `redact ${target}: open ${target}: open ${target}: `,
              ),
            );
            assert.ok(expected.includes(`\nopen ${target}: `));
            await assert.rejects(
              redactFile(target, [{ name: "TOKEN", value: secret }]),
              { message: expected },
            );
          },
        );
      }
    } finally {
      fixture.stdin.end("\n");
      const timer = setTimeout(() => fixture.kill(), 10_000);
      timer.unref();
      try {
        const clean = (await nextLine()) as { clean: boolean };
        assert.equal(clean.clean, true, stderr);
        const [code] = await exited;
        assert.equal(code, 0, stderr);
        t.diagnostic(`fixture PID ${fixture.pid} exited`);
      } finally {
        clearTimeout(timer);
        lines.close();
        if (fixture.pid)
          assert.throws(() => process.kill(fixture.pid!, 0), { code: "ESRCH" });
        assert.ok(readFileSync(locked).equals(bytes), "locked stream changed");
        rmSync(dir, { recursive: true, force: true });
      }
    }
  },
);
