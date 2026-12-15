import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { applyRunSchema } from "./schema.ts";

type Oracle = {
  Rows: { Input: string; Error: string }[];
  NulError: string;
  SharingError: string;
};

test(
  "negative: schema malformed literals, native NUL and sharing diagnostics match Go",
  { timeout: 180_000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "agentics-schema-regressions-"));
    let fixture: ChildProcessWithoutNullStreams | undefined;
    let fixtureExit: Promise<unknown[]> | undefined;
    try {
      const recorded = JSON.parse(
        readFileSync(
          new URL("./fixtures/schema-regressions.json", import.meta.url),
          "utf8",
        ),
      ) as { platforms: Partial<Record<NodeJS.Platform, Oracle>> };
      const native = recorded.platforms[process.platform];
      assert.ok(
        native,
        `missing native schema recording for ${process.platform}`,
      );
      const expand = (value: string) =>
        value.replaceAll("__AGENTICS_SCHEMA_REGRESSION_ROOT__", dir);
      const oracle: Oracle = {
        Rows: native.Rows,
        NulError: expand(native.NulError),
        SharingError: expand(native.SharingError),
      };
      if (process.platform === "win32") {
        const target = join(dir, "codex.schema.json");
        writeFileSync(target, "locked-sentinel");
        const program = `$ErrorActionPreference='Stop';$p=[Console]::In.ReadLine();$f=[System.IO.File]::Open($p,[System.IO.FileMode]::Open,[System.IO.FileAccess]::ReadWrite,[System.IO.FileShare]::None);try{[Console]::Out.WriteLine('READY');[Console]::Out.Flush();$pending=[Console]::In.ReadLineAsync();[void]$pending.Wait(120000)}finally{$f.Dispose()}`;
        fixture = spawn(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            Buffer.from(program, "utf16le").toString("base64"),
          ],
          { stdio: "pipe", windowsHide: true },
        );
        fixtureExit = once(fixture, "exit");
        fixture.stdin.write(target + "\n");
        const ready = await Promise.race([
          once(fixture.stdout, "data"),
          new Promise<never>((_, reject) => {
            const timer = setTimeout(
              () => reject(new Error("fixture readiness timed out")),
              10_000,
            );
            timer.unref();
          }),
        ]);
        assert.match(String(ready[0]), /^READY\s/);
      }
      assert.equal(oracle.Rows.length, 23);
      for (const row of oracle.Rows) {
        await t.test(
          `actual Go malformed ${JSON.stringify(row.Input)}`,
          async () => {
            await assert.rejects(
              applyRunSchema(
                { lane: "claude", stdout: { path: "unused" } },
                Buffer.from(row.Input),
              ),
              { message: row.Error },
            );
          },
        );
      }
      await t.test("actual Go NUL parent diagnostic", async () => {
        await assert.rejects(
          applyRunSchema(
            {
              lane: "codex",
              stdout: { path: join(dir, "bad\0part", "stdout") },
            },
            Buffer.from("{}"),
          ),
          { message: oracle.NulError },
        );
      });
      await t.test(
        "actual Go sharing violation preserves native diagnostic",
        {
          skip:
            process.platform !== "win32"
              ? "native Windows sharing semantics"
              : false,
        },
        async () => {
          assert.match(oracle.SharingError, /being used by another process/);
          await assert.rejects(
            applyRunSchema(
              { lane: "codex", stdout: { path: join(dir, "stdout") } },
              Buffer.from("{}"),
            ),
            { message: oracle.SharingError },
          );
        },
      );
    } finally {
      if (fixture) {
        fixture.stdin.end("\n");
        const timer = setTimeout(() => fixture?.kill(), 10_000);
        timer.unref();
        try {
          await fixtureExit;
        } finally {
          clearTimeout(timer);
        }
        const pid = fixture.pid;
        if (pid)
          assert.throws(
            () => process.kill(pid, 0),
            { code: "ESRCH" },
            "owned sharing fixture must exit",
          );
        assert.equal(
          readFileSync(join(dir, "codex.schema.json"), "utf8"),
          "locked-sentinel",
        );
      }
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
