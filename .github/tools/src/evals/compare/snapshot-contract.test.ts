import assert from "node:assert/strict";
import { test } from "node:test";
import {
  snapshotFailure,
  snapshotMessages,
  snapshotResponse,
} from "./snapshot-contract.ts";

test("snapshot protocol requires explicit known kinds and canonical binary data", () => {
  for (const entry of [
    "AP8=",
    {},
    { dataBase64: "AP8=" },
    { kind: "directory", dataBase64: "" },
    { kind: "file", dataBase64: "invalid" },
    { kind: "symlink" },
  ]) {
    assert.throws(
      () =>
        snapshotResponse({
          status: 0,
          stdout: JSON.stringify({ files: { entry } }),
        }),
      /SNAPSHOT_PROTOCOL:/,
    );
  }
  for (const kind of ["file", "symlink"] as const) {
    assert.deepEqual(
      snapshotResponse({
        status: 0,
        stdout: JSON.stringify({
          files: { entry: { kind, dataBase64: "AP8=" } },
        }),
      }).get("entry"),
      { kind, bytes: Buffer.from([0, 255]) },
    );
  }
  for (const nativeCode of ["ENOENT", "NTSTATUS_C0000022", "secret path"]) {
    assert.throws(
      () =>
        snapshotResponse({
          status: 1,
          stdout: JSON.stringify({ error: "SNAPSHOT_NATIVE", nativeCode }),
        }),
      new RegExp(
        nativeCode === "secret path" ? "failed$" : `\\(${nativeCode}\\)$`,
      ),
    );
  }
});

test("worker failures preserve only allowlisted diagnostics", () => {
  assert.equal(
    snapshotFailure(new Error("Snapshot handle identity changed")),
    "SNAPSHOT_IDENTITY",
  );
  for (const code of Object.keys(snapshotMessages)) {
    assert.throws(
      () =>
        snapshotResponse({
          status: 1,
          stdout: JSON.stringify({
            error: code,
            message: "secret path and source",
          }),
        }),
      new RegExp(`^Error: ${code}:`),
    );
  }
  for (const [result, code] of [
    [
      {
        status: null,
        stdout: "",
        error: Object.assign(new Error("secret"), { code: "ETIMEDOUT" }),
      },
      "SNAPSHOT_TIMEOUT",
    ],
    [
      { status: null, stdout: "", error: new Error("secret") },
      "SNAPSHOT_SPAWN",
    ],
    [{ status: 1, stdout: "#< CLIXML secret" }, "SNAPSHOT_NATIVE"],
    [{ status: 0, stdout: "invalid secret" }, "SNAPSHOT_PROTOCOL"],
    [
      { status: 0, stdout: '{"files":{"../escape":"YQ=="}}' },
      "SNAPSHOT_PROTOCOL",
    ],
    [
      { status: 0, stdout: '{"files":{"file":"invalid"}}' },
      "SNAPSHOT_PROTOCOL",
    ],
  ] as const) {
    assert.throws(
      () => snapshotResponse(result),
      new RegExp(`^Error: ${code}:`),
    );
  }
  assert.deepEqual(
    snapshotResponse({
      status: 0,
      stdout: '{"files":{"file":{"kind":"file","dataBase64":"AP8="}}}',
    }).get("file"),
    { kind: "file", bytes: Buffer.from([0, 255]) },
  );
});
