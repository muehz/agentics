import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { windowsReadBounded, windowsWriteFile } from "./windows-native-io.ts";
import { runOwnedProcess } from "../testing/owned-process.ts";

// Recorded on Windows with Go 1.27.4 for ERROR_FILE_NOT_FOUND (2).
const missing = "The system cannot find the file specified.";

test(
  "negative: Windows empty paths report native file-not-found errors before launch",
  { skip: process.platform !== "win32", timeout: 120_000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "agentics-native-empty-"));
    const root = fileURLToPath(new URL("../../../../..", import.meta.url));
    try {
      let readPid: number | undefined;
      let writePid: number | undefined;
      await t.test("empty read", async () => {
        await assert.rejects(
          windowsReadBounded("", 16 << 20, {
            onSpawn: (pid) => {
              readPid = pid;
            },
          }),
          (error: Error) => {
            assert.equal(error.message, `open : open : ${missing}`);
            assert.ok(error.cause instanceof Error);
            assert.equal(
              (error.cause.cause as { nativeCode?: number })?.nativeCode,
              2,
            );
            return true;
          },
        );
      });
      await t.test("empty write", async () => {
        await assert.rejects(
          windowsWriteFile("", Buffer.from("synthetic"), {
            onSpawn: (pid) => {
              writePid = pid;
            },
          }),
          (error: Error) => {
            assert.equal(error.message, `open : ${missing}`);
            assert.equal(
              (error.cause as { nativeCode?: number })?.nativeCode,
              2,
            );
            return true;
          },
        );
      });
      await t.test(
        "empty redaction reports the read error before the failure-note error",
        async () => {
          const worker = join(dir, "redact-worker.mjs");
          const module = pathToFileURL(
            join(root, ".github/tools/src/evals/provider/redaction.ts"),
          ).href;
          writeFileSync(
            worker,
            `import { redactFile } from ${JSON.stringify(module)};
try {
  await redactFile("", [{ name: "FAKE", value: "synthetic-credential" }]);
} catch (error) {
  const failures = error.cause.errors;
  process.stdout.write(JSON.stringify({
    message: error.message,
    failures: failures.map(({ message }) => message),
    nativeCodes: failures.map((failure) => (failure.cause.cause ?? failure.cause).nativeCode),
  }));
}
`,
          );
          const redaction = await runOwnedProcess(process.execPath, [worker], {
            cwd: root,
            timeoutMs: 70_000,
          });
          assert.equal(redaction.exitCode, 0, redaction.stderr.toString());
          assert.equal(redaction.signal, null);
          assert.equal(redaction.provenance.exited, true);
          assert.throws(() => process.kill(redaction.provenance.pid, 0), {
            code: "ESRCH",
          });
          const result: unknown = JSON.parse(redaction.stdout.toString());
          t.diagnostic(
            `owned redaction worker ${redaction.provenance.pid} exited`,
          );
          assert.deepEqual(result, {
            message: `redact : open : open : ${missing}\nopen : ${missing}`,
            failures: [`open : open : ${missing}`, `open : ${missing}`],
            nativeCodes: [2, 2],
          });
        },
      );
      for (const pid of [readPid, writePid])
        if (pid !== undefined)
          assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
      t.diagnostic(
        `empty read/write observed helper PIDs: ${readPid ?? "none"}, ${writePid ?? "none"}`,
      );
      assert.equal(readPid, undefined, "empty read must not start a helper");
      assert.equal(writePid, undefined, "empty write must not start a helper");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
