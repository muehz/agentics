import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { snapshotLimits } from "./snapshot-contract.ts";
import { snapshotWindows } from "./snapshot-windows.ts";
import { snapshotWindowsEnvironment } from "./snapshot-windows.ts";
import { fileURLToPath } from "node:url";

test(
  "Windows transports typed nested native failures without interpreting messages",
  { skip: process.platform !== "win32" },
  (t) => {
    const root = fs.mkdtempSync(join(tmpdir(), "snapshot-errors-"));
    const source = fs.readFileSync(
      fileURLToPath(new URL("./snapshot-windows.ps1", import.meta.url)),
      "utf8",
    );
    const original = childProcess.spawnSync;
    let helper = join(root, "worker.ps1");
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
      fs.rmSync(root, { recursive: true, force: true });
    });
    t.mock.method(
      childProcess,
      "spawnSync",
      (command: string, args: string[], options: { env: NodeJS.ProcessEnv }) =>
        Reflect.apply(original, childProcess, [
          command,
          args,
          {
            ...options,
            env: { ...options.env, AGENTICS_SNAPSHOT_SOURCE: helper },
          },
        ]),
    );
    syncBuiltinESMExports();
    for (const code of [
      "SNAPSHOT_IDENTITY",
      "SNAPSHOT_CAPABILITY_UNAVAILABLE",
    ]) {
      fs.writeFileSync(
        helper,
        source.replace(
          "limits=requestLimits;",
          `limits=requestLimits; if (root != null) { var failure=new IOException("secret ancestor must file limit NTSTATUS DEADBEEF"); failure.Data["snapshotCode"]="${code}"; failure.Data["nativeCode"]="NTSTATUS_C0000022"; throw new Exception("secret source", failure); }`,
        ),
      );
      assert.throws(
        () => snapshotWindows(root, []),
        (error: unknown) => {
          assert.equal(
            (error as Error).message,
            `${code}: ${code === "SNAPSHOT_IDENTITY" ? "regular-file handle identity changed" : "qualified filesystem primitives unavailable"} (NTSTATUS_C0000022)`,
          );
          return true;
        },
      );
    }
    fs.writeFileSync(
      helper,
      source.replace("using System;", "invalid C# secret source"),
    );
    assert.throws(
      () => snapshotWindows(root, []),
      /^Error: SNAPSHOT_NATIVE: native filesystem operation failed$/,
    );
  },
);

test(
  "Windows worker does not require permission to execute script files",
  { skip: process.platform !== "win32" },
  (t) => {
    const root = fs.mkdtempSync(join(tmpdir(), "snapshot-policy-"));
    fs.writeFileSync(join(root, "file"), "data");
    const original = childProcess.spawnSync;
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
      fs.rmSync(root, { recursive: true, force: true });
    });
    t.mock.method(
      childProcess,
      "spawnSync",
      (command: string, args: string[], options: object) => {
        return Reflect.apply(original, childProcess, [
          command,
          ["-ExecutionPolicy", "Restricted", ...args],
          options,
        ]);
      },
    );
    syncBuiltinESMExports();
    assert.equal(
      snapshotWindows(root, []).get("file")?.bytes.toString(),
      "data",
    );
  },
);

test(
  "Windows worker applies structured limits and the shared deadline",
  { skip: process.platform !== "win32" },
  (t) => {
    const root = fs.mkdtempSync(join(tmpdir(), "snapshot-limits-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.mkdirSync(join(root, "nested"));
    fs.writeFileSync(join(root, "nested", "file"), "abc");
    function capture(
      limits: import("./snapshot-contract.ts").SnapshotLimits = snapshotLimits,
      deadline = Date.now() + snapshotLimits.deadlineMs,
    ) {
      return snapshotWindows(root, [], { limits, deadline });
    }
    assert.equal(capture().get("nested/file")?.bytes.toString(), "abc");
    for (const [limits, code] of [
      [{ ...snapshotLimits, depth: 0 }, "SNAPSHOT_DEPTH_LIMIT"],
      [{ ...snapshotLimits, entries: 1 }, "SNAPSHOT_ENTRY_LIMIT"],
      [{ ...snapshotLimits, fileBytes: 2 }, "SNAPSHOT_FILE_LIMIT"],
      [{ ...snapshotLimits, totalBytes: 2 }, "SNAPSHOT_BYTE_LIMIT"],
    ] as const)
      assert.throws(() => capture(limits), new RegExp(code + ":"));
    assert.throws(
      () => capture(snapshotLimits, Date.now() - 1),
      /SNAPSHOT_TIMEOUT:/,
    );
  },
);

const reportsNothing = (): string | undefined => undefined;
const hostReporting =
  (values: Record<string, string>) =>
  (name: string): string | undefined =>
    values[name];

function expectedSnapshotEnvironment(): Record<string, string> {
  return {
    SystemRoot: "C:\\Windows",
    WINDIR: "C:\\Windows",
    PATH: "C:\\Windows\\System32",
    AGENTICS_SNAPSHOT_SOURCE: fileURLToPath(
      new URL("./snapshot-windows.ps1", import.meta.url),
    ),
    ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
    ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
  };
}

test("snapshot PowerShell child environment is today's entries when the host reports nothing", () => {
  const environment = snapshotWindowsEnvironment("C:\\Windows", reportsNothing);
  assert.deepEqual(environment, expectedSnapshotEnvironment());
  assert.match(environment.AGENTICS_SNAPSHOT_SOURCE!, /snapshot-windows\.ps1$/);
});

test("snapshot PowerShell child environment forwards the host's PSMODULEANALYSISCACHEPATH", () => {
  assert.deepEqual(
    snapshotWindowsEnvironment(
      "C:\\Windows",
      hostReporting({ PSMODULEANALYSISCACHEPATH: "C:\\cache\\analysis" }),
    ),
    {
      ...expectedSnapshotEnvironment(),
      PSModuleAnalysisCachePath: "C:\\cache\\analysis",
    },
  );
});

test("negative: snapshot PowerShell child environment adds no other host variable", () => {
  const host = hostReporting({
    PSMODULEPATH: "C:\\modules",
    USERPROFILE: "C:\\Users\\someone",
    ANTHROPIC_API_KEY: "secret",
  });
  assert.deepEqual(
    Object.keys(snapshotWindowsEnvironment("C:\\Windows", host)),
    Object.keys(expectedSnapshotEnvironment()),
  );
});
