import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  withWindowsContainment,
  type WindowsContainmentMember,
  type WindowsContainmentResult,
} from "./windows-containment.ts";

assert.equal(process.platform, "win32");
assert.equal(
  process.argv.length,
  2,
  "fixed compiler smoke suite takes no selection",
);
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
const evidence = path.join(
  root,
  "docs/specs/2026-11/feature-1097-evaluation-pipeline/temp/s5-compiler-smoke",
  randomUUID(),
);
mkdirSync(evidence, { recursive: true });
const allowedEnvironment = new Set([
  "SYSTEMROOT",
  "WINDIR",
  "PSMODULEANALYSISCACHEPATH",
  "PATH",
  "PATHEXT",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "COMSPEC",
]);
const environment: Record<string, string> = Object.fromEntries(
  (Object.entries(process.env) as [string, string][]).filter(
    ([name, value]) =>
      value !== undefined && allowedEnvironment.has(name.toUpperCase()),
  ),
);
let status;
let baseline: readonly WindowsContainmentMember[] = [];
const identity = (member: WindowsContainmentMember) =>
  `${member.pid}:${member.creationTime}`;
try {
  const result = await withWindowsContainment(
    {
      command: process.execPath,
      args: [
        path.join(
          root,
          ".github/tools/src/evals/compare/shims/shim-suite-worker.ts",
        ),
        "shim-suite",
        evidence,
        "installer-case-07",
      ],
      cwd: root,
      env: environment,
      timeoutMs: 110_000,
    },
    async (control) => {
      const hello = (await control.nextFrame()) as {
        phase: string;
        pid: number;
      };
      assert.equal(hello?.phase, "worker");
      baseline = await control.snapshot();
      assert.ok(baseline.some((member) => member.pid === hello.pid));
      const identities = new Set(baseline.map(identity));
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
      assert.ok(Number.isInteger(done.status));
      status = done.status;
      const after = await control.snapshot();
      writeFileSync(
        path.join(evidence, "post-run.json"),
        JSON.stringify(after, null, 2),
      );
      assert.deepEqual(
        after.filter((member) => !identities.has(identity(member))),
        [],
        "fixture left live owned members",
      );
      return JSON.stringify({ status });
    },
  );
  writeFileSync(
    path.join(evidence, "result.json"),
    JSON.stringify(result, null, 2),
  );
  assert.equal(result.cleanup.confirmedEmpty, true);
  assert.deepEqual(result.cleanup.errors, []);
  for (const key of [
    "startupError",
    "observationError",
    "snapshotError",
    "checkpointError",
  ])
    assert.equal(result[key as keyof WindowsContainmentResult], undefined, key);
  const identities = new Set(baseline.map(identity));
  assert.deepEqual(
    result.survivors?.filter((member) => !identities.has(identity(member))),
    [],
  );
  assert.equal(typeof status, "number");
  process.exitCode = status;
} finally {
  console.log(`evidence=${evidence}`);
}
