import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  withWindowsContainment,
  type WindowsContainmentMember,
} from "../process/testing/windows-containment.ts";

assert.equal(
  process.platform,
  "win32",
  "use the stdin container mode on Linux",
);
assert.equal(
  process.argv.length,
  2,
  "this entrypoint runs only the stdin suite",
);
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);
const evidence = path.join(
  root,
  "docs/specs/2026-11/feature-1097-evaluation-pipeline/temp/s5-stdin-native",
  randomUUID(),
);
mkdirSync(evidence, { recursive: true });
const environment: Record<string, string> = {};
for (const name of [
  "SYSTEMROOT",
  "WINDIR",
  "PATH",
  "PATHEXT",
  "TEMP",
  "TMP",
  "TMPDIR",
  "USERPROFILE",
  "HOME",
]) {
  const entry = Object.entries(process.env).find(
    ([key, value]) => key.toUpperCase() === name && value !== undefined,
  );
  if (entry) environment[name] = entry[1]!;
}
let baseline: readonly WindowsContainmentMember[] = [];
let status: number | undefined;
const identity = (member: WindowsContainmentMember) =>
  `${member.pid}:${member.creationTime}`;
try {
  const result = await withWindowsContainment(
    {
      command: process.execPath,
      args: [
        path.join(
          root,
          ".github/tools/src/evals/provider/stdin-suite-worker.ts",
        ),
        "stdin-suite",
        evidence,
      ],
      cwd: root,
      env: environment,
      timeoutMs: 110_000,
    },
    async (control) => {
      try {
        const hello = (await control.nextFrame()) as {
          phase: string;
          pid: number;
        };
        assert.equal(hello?.phase, "worker");
        assert.ok(Number.isInteger(hello.pid) && hello.pid > 0);
        baseline = await control.snapshot();
        const identities = new Set(baseline.map(identity));
        assert.equal(identities.size, baseline.length);
        assert.ok(baseline.some((member) => member.pid === hello.pid));
        writeFileSync(
          path.join(evidence, "baseline.json"),
          JSON.stringify(baseline, null, 2),
        );
        await control.send(JSON.stringify({ op: "run" }));
        const done = (await control.nextFrame()) as {
          phase: string;
          errorCode: string | null;
          signal: string | null;
          status: number;
        };
        assert.equal(done?.phase, "done");
        assert.equal(done.errorCode, null);
        assert.equal(done.signal, null);
        assert.ok(Number.isInteger(done.status) && done.status >= 0);
        status = done.status;
        const members = await control.snapshot();
        writeFileSync(
          path.join(evidence, "post-run.json"),
          JSON.stringify(members, null, 2),
        );
        assert.deepEqual(
          members.filter((member) => !identities.has(identity(member))),
          [],
          "stdin suite left new live Job members",
        );
        return JSON.stringify({
          status,
          baseline: baseline.length,
          members: members.length,
        });
      } catch (error) {
        writeFileSync(
          path.join(evidence, "observation-error.txt"),
          String(error),
        );
        throw error;
      }
    },
  );
  writeFileSync(
    path.join(evidence, "result.json"),
    JSON.stringify(result, null, 2),
  );
  assert.equal(
    result.cleanup.confirmedEmpty,
    true,
    "owned Job cleanup unconfirmed",
  );
  assert.deepEqual(result.cleanup.errors, []);
  assert.equal(result.startupError, undefined);
  assert.equal(result.observationError, undefined);
  assert.equal(result.snapshotError, undefined);
  assert.equal(result.checkpointError, undefined);
  const identities = new Set(baseline.map(identity));
  assert.deepEqual(
    result.survivors?.filter((member) => !identities.has(identity(member))),
    [],
    "stdin suite left new live Job members before cleanup",
  );
  assert.equal(typeof status, "number");
  process.stdout.write(
    `stdin suite exit=${status}; owned Job cleanup confirmed empty\n`,
  );
  process.exitCode = status;
} catch (error) {
  process.stderr.write(`${error}\n`);
  process.exitCode = 1;
} finally {
  process.stdout.write(`evidence=${evidence}\n`);
}
