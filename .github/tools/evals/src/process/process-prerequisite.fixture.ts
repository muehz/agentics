import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

assert.equal(
  process.env.AGENTICS_PREREQUISITE_CONTAINED,
  process.platform === "win32" ? "windows-job" : "linux-namespace",
);
const probe = fileURLToPath(
  new URL("./testing/process-prerequisite-probe.ts", import.meta.url),
);
for (const mode of [
  "facade",
  "trace-linux",
  "pipe-linux",
  "close-linux",
  "startup-linux",
  "reader-linux",
  "invalid-linux",
  "invalid-output-linux",
  "abort-windows",
  "status-windows",
]) {
  test(
    `actual process prerequisite ${mode}`,
    {
      timeout: 30_000,
      skip:
        (mode.endsWith("linux") && process.platform !== "linux") ||
        (mode.endsWith("windows") && process.platform !== "win32")
          ? "operation boundary belongs to the other native platform"
          : false,
    },
    () => {
      const child = spawnSync(process.execPath, [probe, mode], {
        timeout: 25_000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      assert.equal(child.error, undefined);
      assert.equal(child.status, 0, child.stderr.toString());
      const record = JSON.parse(child.stdout.toString());
      console.log(JSON.stringify(record));
      assert.equal(record.borrowedUsable, true);
      assert.equal(record.result.cleanupTimedOut, false);
      assert.deepEqual(
        record.statusLeases,
        [],
        "owned status leases must be removed after settlement",
      );
      if (["facade", "trace-linux", "pipe-linux"].includes(mode)) {
        const expected = Buffer.from("exact borrowed bytes\r\n");
        assert.deepEqual(record.result.errors, []);
        assert.equal(record.result.exitCode, 0);
        assert.deepEqual(JSON.parse(record.result.stdout), {
          bytes: expected.length,
          sha256: createHash("sha256").update(expected).digest("hex"),
        });
      }
      if (
        mode === "trace-linux" ||
        mode === "pipe-linux" ||
        mode === "close-linux"
      ) {
        const beforeLoad = record.trace.slice(
          0,
          record.trace.findIndex((e: { op: string }) => e.op === "native-load"),
        );
        const validations = beforeLoad.filter(
          (e: { op: string }) => e.op === "validate",
        );
        assert.equal(
          validations.length,
          mode === "trace-linux" ? 3 : 1,
          "all numeric descriptors must validate before native loading",
        );
        const firstDup = record.trace.find(
          (e: { op: string }) => e.op === "fcntl",
        );
        assert.equal(
          firstDup.fd,
          validations[0].fd,
          "borrowed stdin must duplicate FIRST",
        );
        assert.equal(firstDup.minimum, 3);
        assert.ok(firstDup.result > 2);
        const resourceOps = record.trace.filter(
          (e: { op: string }) =>
            e.op === "fcntl" || e.op === "pipe2" || e.op === "open",
        );
        assert.equal(
          resourceOps[0],
          firstDup,
          "no output pipe/open may precede borrowed stdin duplicate",
        );
        assert.equal(record.readersClosed, true);
      }
      if (mode === "close-linux") {
        assert.equal(record.injected, true);
        assert.equal(
          record.reused,
          true,
          "SETUP_GATE: exact native duplicate not reacquired",
        );
        assert.equal(record.sentinelSurvived, true);
        assert.equal(record.closeAttempts, 1);
        assert.equal(record.result.causeIdentity, true);
        assert.match(
          record.result.errors.join("\n"),
          /owned native input duplicate close sentinel/,
        );
      }
      if (mode === "startup-linux") {
        assert.equal(record.result.exitCode, null);
        assert.match(record.result.errors.join("\n"), /ENOENT/);
        assert.equal(record.readersClosed, true);
        assert.equal(record.readerCount, 2);
      }
      if (mode === "invalid-linux" || mode === "invalid-output-linux") {
        assert.match(record.result.errors.join("\n"), /EBADF/);
        assert.equal(record.result.exitCode, null);
        assert.ok(record.trace.length > 0);
        assert.ok(
          record.trace.every((e: { op: string }) => e.op === "validate"),
          "closed numeric stdio must fail before native loading, opens, duplicates or pipes",
        );
      }
      if (mode === "reader-linux") {
        assert.match(
          record.result.errors.join("\n"),
          /injected failure before second pipe adoption/,
        );
        assert.equal(record.readersClosed, true);
        assert.equal(record.readerCount, 2);
        assert.equal(record.nativePids.length, 1);
      }
      if (mode === "abort-windows" || mode === "status-windows") {
        assert.ok(
          record.trace.some((e: { op: string }) => e.op === "status-written"),
        );
        if (mode === "abort-windows")
          assert.equal(record.result.cancelled, true);
        else assert.equal(record.result.causeIdentity, true);
      }
    },
  );
}
