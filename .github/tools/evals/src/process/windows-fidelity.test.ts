import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { withWindowsContainment } from "./testing/windows-containment.ts";

interface Frame {
  phase: string;
  pid?: number;
  targetPid?: number;
  message?: string;
  actual?: unknown;
  expected?: unknown;
  args?: string[];
  rows?: {
    expected: number;
    direct: { exitCode: number | null; signal: string | null };
    managed: { exitCode: number | null; signal: string | null };
  }[];
  exitCode?: number;
  stdout?: string;
  executed?: boolean;
  failure?: string;
  statusSeen?: boolean;
  statusDirectories?: string[];
  before?: number;
  after?: number;
}
const worker = fileURLToPath(
  new URL("./testing/windows-fidelity-worker.ts", import.meta.url),
);
const scenarios = [
  "exit",
  "stdin",
  "stdin-eof",
  "output",
  "env-exact",
  "env-duplicate",
  "env-omitted",
  "env-empty",
  "env-root-supplied",
  "env-root-empty",
  "argv",
  "batch",
  "batch-unsafe",
  "length",
  "length-reject",
  "writer",
];
for (const scenario of scenarios) {
  // oracle: TestWindowsProcessStateBridgePreservesRawExitError (exit scenario)
  // oracle: TestWindowsExactJSONArgCwdEnvOracle (argv, env-exact and env-duplicate scenarios; a distinct argv0 is not covered because ManagedSpec has no argv0)
  // oracle: TestWindowsNilEmptyFilteredEnvCmdErrAndErrDot (env-empty and env-omitted scenarios; a pre-set cmd.Err and a nil, inherited Env are not covered because ManagedSpec has no Err field and requires an env object)
  // oracle: TestWindowsBatchSupportedRoundTripAndRejectsMetacharactersBeforeCreate (stdin, batch and batch-unsafe scenarios)
  test(
    `negative: Windows fidelity ${scenario}`,
    {
      skip:
        process.platform !== "win32" &&
        "the Job launcher needs Windows PowerShell and kernel32",
      timeout: 70_000,
    },
    async (t) => {
      const cwd = tmpdir();
      const directory = await mkdtemp(join(cwd, "agentics-windows-fidelity-"));
      let cleaned = false;
      let failure: unknown;
      try {
        const env = Object.fromEntries(
          Object.entries(process.env).filter(([key]) =>
            [
              "SYSTEMROOT",
              "WINDIR",
              "PATH",
              "PSMODULEANALYSISCACHEPATH",
            ].includes(key.toUpperCase()),
          ),
        );
        const result = await withWindowsContainment(
          {
            command: process.execPath,
            args: [worker, scenario, directory, cwd],
            cwd,
            env: { ...env, TEMP: directory, TMP: directory },
            timeoutMs: 60_000,
          },
          async (control) => {
            try {
              const hello = (await control.nextFrame()) as Frame;
              assert.equal(hello.phase, "worker");
              assert.ok(hello.pid);
              const identity = (member: {
                pid: number;
                creationTime: string;
              }) => `${member.pid}:${member.creationTime}`;
              const before = await control.snapshot();
              const baseline = new Set(before.map(identity));
              assert.equal(before.length, baseline.size);
              assert.ok(before.some((member) => member.pid === hello.pid));
              await control.send('{"op":"run"}');
              let frame = (await control.nextFrame()) as Frame;
              assert.notEqual(
                frame.phase,
                "failed",
                frame.message ?? "fidelity worker failed",
              );
              if (scenario === "writer") {
                assert.equal(frame.phase, "writer");
                const members = await control.snapshot();
                assert.ok(
                  members.some((member) => member.pid === frame.pid),
                  "detached writer must be witnessed alive before target exit",
                );
                assert.ok(
                  members.some((member) => member.pid === frame.targetPid),
                );
                await control.send('{"op":"finish"}');
                frame = (await control.nextFrame()) as Frame;
              }
              assert.equal(
                frame.phase,
                "done",
                frame.message ?? "fidelity scenario did not complete",
              );
              if (scenario === "exit") {
                assert.equal(frame.rows?.length, 7);
                for (const row of frame.rows!) {
                  assert.equal(row.direct.exitCode, row.expected);
                  assert.deepEqual(
                    row.managed,
                    row.direct,
                    `Windows native exit ${row.expected} was changed by the launcher`,
                  );
                }
              } else if (scenario === "batch") {
                assert.equal(frame.exitCode, 5);
                assert.equal(frame.stdout, "safe value\r\n");
                assert.equal(frame.executed, true);
              } else if (scenario === "batch-unsafe") {
                assert.match(
                  frame.failure ?? "",
                  /batch argument contains unsupported shell metacharacter/,
                );
                assert.equal(frame.executed, false);
                assert.deepEqual(frame.statusDirectories, []);
              } else if (scenario === "length-reject") {
                assert.match(
                  frame.failure ?? "",
                  /command line is too long/,
                  "oversized native command line must be rejected explicitly before launch",
                );
                assert.equal(
                  frame.statusSeen,
                  false,
                  "oversized native command line created launcher status metadata",
                );
                assert.equal(frame.executed, false);
                assert.deepEqual(frame.statusDirectories, []);
              } else if (scenario === "writer") {
                assert.equal(frame.exitCode, 0);
                assert.ok((frame.before ?? 0) > 0);
                assert.equal(
                  frame.after,
                  frame.before,
                  "detached writer continued writing after target exit",
                );
              } else {
                assert.deepEqual(
                  frame.actual,
                  frame.expected,
                  scenario === "env-duplicate"
                    ? "case-insensitive environment duplicates must keep the last entry and its spelling"
                    : scenario === "env-omitted" || scenario === "env-empty"
                      ? "Go critical environment must add missing host SYSTEMROOT"
                      : `Windows ${scenario} bytes or values changed in transport`,
                );
                if (scenario === "argv")
                  assert.deepEqual(
                    (frame.actual as { args: string[] }).args,
                    frame.args,
                  );
              }
              const newMembers = async () =>
                (await control.snapshot()).filter(
                  (member) => !baseline.has(identity(member)),
                );
              let members = await newMembers();
              if (scenario === "length-reject" || scenario === "batch-unsafe") {
                // Executable lookup runs before argument validation. Its
                // Windows console helper may still be exiting.
                const deadline = performance.now() + 2000;
                while (members.length && performance.now() < deadline) {
                  await delay(20);
                  members = await newMembers();
                }
              }
              assert.deepEqual(
                members,
                [],
                "Windows fidelity run left a new live Job member before outer cleanup",
              );
              return '{"ok":true}';
            } catch (error) {
              failure = error;
              throw error;
            }
          },
        );
        cleaned = result.cleanup.confirmedEmpty;
        assert.equal(
          cleaned,
          true,
          "outer Job must confirm every fidelity fixture process exited",
        );
        assert.deepEqual(result.cleanup.errors, []);
        t.diagnostic(`outer Job cleanup confirmed for ${scenario}`);
        if (failure) throw failure;
        assert.equal(result.startupError, undefined);
        assert.equal(result.observationError, undefined);
        assert.equal(result.snapshotError, undefined);
        assert.deepEqual(result.observation, { ok: true });
      } finally {
        if (cleaned)
          await rm(directory, {
            recursive: true,
            force: true,
            maxRetries: 10,
            retryDelay: 100,
          });
      }
    },
  );
}
