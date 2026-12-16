import assert from "node:assert/strict";
import { test } from "node:test";

import {
  backupSkipReason,
  hasBackupPrivilege,
  operationFailure,
  operationFails,
  parseBackupPrivilege,
} from "./windows-capability.ts";

const header = `PRIVILEGES INFORMATION\r
----------------------\r
\r
Privilege Name                Description                          State   \r
============================= ==================================== ========\r
`;
const change =
  "SeChangeNotifyPrivilege       Bypass traverse checking             Enabled \r\n";
const shutdown =
  "SeShutdownPrivilege           Shut down the system                 Disabled\r\n";
const backupOn =
  "SeBackupPrivilege             Back up files and directories        Enabled \r\n";
const backupOff =
  "SeBackupPrivilege             Back up files and directories        Disabled\r\n";
const restoreOn =
  "SeRestorePrivilege            Restore files and directories        Enabled \r\n";
const restoreOff =
  "SeRestorePrivilege            Restore files and directories        Disabled\r\n";

test("parseBackupPrivilege reads an enabled backup privilege", () => {
  assert.equal(
    parseBackupPrivilege(header + change + backupOn + shutdown),
    true,
  );
});

test("parseBackupPrivilege reads an enabled restore privilege", () => {
  assert.equal(
    parseBackupPrivilege(header + change + backupOff + restoreOn),
    true,
  );
});

test("negative: parseBackupPrivilege reads disabled backup and restore privileges as absent", () => {
  assert.equal(
    parseBackupPrivilege(header + change + backupOff + restoreOff),
    false,
  );
});

test("negative: parseBackupPrivilege reads a token without either privilege as absent", () => {
  assert.equal(parseBackupPrivilege(header + change + shutdown), false);
  assert.equal(parseBackupPrivilege(""), false);
});

test("negative: parseBackupPrivilege ignores an enabled privilege whose name only contains Backup", () => {
  const other =
    "SeBackupPrivilegeExtra        Something else                       Enabled \r\n";
  assert.equal(parseBackupPrivilege(header + other), false);
});

test("hasBackupPrivilege answers a stable boolean and is false off Windows", () => {
  const first = hasBackupPrivilege();
  assert.equal(typeof first, "boolean");
  assert.equal(hasBackupPrivilege(), first);
  if (process.platform !== "win32") assert.equal(first, false);
});

test("operationFails is true for a throw and for a rejection", async () => {
  assert.equal(
    await operationFails(() => {
      throw new Error("sync");
    }),
    true,
  );
  assert.equal(
    await operationFails(() => Promise.reject(new Error("async"))),
    true,
  );
});

test("negative: operationFails is false for a return and for a resolution", async () => {
  assert.equal(await operationFails(() => 1), false);
  assert.equal(await operationFails(() => undefined), false);
  assert.equal(await operationFails(() => Promise.resolve("done")), false);
});

test("operationFailure returns the thrown or rejected value and nothing on success", async () => {
  const thrown = new Error("sync");
  assert.deepEqual(
    await operationFailure(() => {
      throw thrown;
    }),
    { error: thrown },
  );
  const rejected = new Error("async");
  assert.deepEqual(await operationFailure(() => Promise.reject(rejected)), {
    error: rejected,
  });
  assert.equal(await operationFailure(() => 1), undefined);
});

test("backupSkipReason skips only when the token is privileged and the denial was not enforced", () => {
  const reason = backupSkipReason(false, "the read denial", true);
  assert.equal(typeof reason, "string");
  assert.match(reason as string, /the read denial/);
  assert.match(reason as string, /SeBackupPrivilege/);
});

test("negative: backupSkipReason never skips an enforced denial or an unprivileged token", () => {
  assert.equal(backupSkipReason(true, "x", true), false);
  assert.equal(backupSkipReason(true, "x", false), false);
  assert.equal(backupSkipReason(false, "x", false), false);
});
