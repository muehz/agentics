import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { startManaged } from "./index.ts";

// oracle: TestWindowsNilEmptyFilteredEnvCmdErrAndErrDot (NUL environment; a pre-set cmd.Err and a nil, inherited Env are not covered because ManagedSpec has no Err field and requires an env object)
// oracle: TestWindowsBatchSupportedRoundTripAndRejectsMetacharactersBeforeCreate (NUL environment)
test(
  "negative: Windows managed start rejects a NUL environment value before launching",
  {
    skip:
      process.platform !== "win32" && "the Windows adapter requires Windows",
    timeout: 30_000,
  },
  async () => {
    const result = await startManaged({
      command: process.execPath,
      args: ["-e", ""],
      cwd: tmpdir(),
      env: { BAD: "a\0b" },
      stdout: { capture: 1024 },
      stderr: { capture: 1024 },
      timeoutMs: 20_000,
      cleanupTimeoutMs: 5000,
    }).wait();
    assert.deepEqual(result.errors, [
      "windows job launcher failed: invalid invocation",
    ]);
    assert.equal(result.launcherPid, null, "a launcher was started");
    assert.equal(result.targetPid, null);
    assert.equal(result.exitCode, null);
  },
);
