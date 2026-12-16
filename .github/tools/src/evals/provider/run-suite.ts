import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  withWindowsContainment,
  type WindowsContainmentMember,
} from "../process/testing/windows-containment.ts";
import {
  providerGroups,
  providerCases,
  retainedReaderCases,
} from "./run-suite-probe.ts";

assert.equal(process.platform, "win32");
assert.ok(
  process.argv.length === 2 ||
    (process.argv.length === 3 &&
      ["--model-display", "--retained-reader"].includes(process.argv[2]!)),
  "closed provider suite accepts only --model-display or --retained-reader",
);
assert.equal(new Set(providerGroups).size, providerGroups.length);
assert.equal(providerGroups.length, 9);
assert.equal(retainedReaderCases.length, 11);
assert.equal(new Set(retainedReaderCases).size, 11);
const groups =
  process.argv[2] === "--model-display"
    ? ["model-display"]
    : process.argv[2] === "--retained-reader"
      ? ["retained-reader"]
      : providerGroups;
const selectedProviders = groups.filter(
  (name) => name !== "retained-reader",
).length;
const selectedReaders = groups.includes("retained-reader") ? 11 : 0;
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);
const evidence = path.join(
  root,
  "docs/specs/2026-11/feature-1097-evaluation-pipeline/temp/s5-provider-binding-red/windows",
  randomUUID(),
);
mkdirSync(evidence, { recursive: true });
writeFileSync(
  path.join(evidence, "manifest.json"),
  JSON.stringify(
    {
      selection: process.argv[2] ?? "provider",
      groups,
      cases: providerCases,
      retainedReaderCases,
      counts: {
        provider: {
          registered: 9,
          selected: selectedProviders,
          filteredOut: 9 - selectedProviders,
        },
        retainedReader: {
          registered: 11,
          selected: selectedReaders,
          filteredOut: 11 - selectedReaders,
        },
        selected: selectedProviders + selectedReaders,
        expectedSkipped: 0,
        expectedNamePatternFiltered: 0,
      },
    },
    null,
    2,
  ),
);
const allowed = new Set([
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
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    (entry): entry is [string, string] =>
      entry[1] !== undefined && allowed.has(entry[0].toUpperCase()),
  ),
);
const identity = (member: WindowsContainmentMember) =>
  `${member.pid}:${member.creationTime}`;
for (const group of groups) {
  const directory = path.join(evidence, group);
  mkdirSync(directory);
  let baseline: readonly WindowsContainmentMember[] = [];
  let status: number | undefined;
  try {
    const result = await withWindowsContainment(
      {
        command: process.execPath,
        args: [
          path.join(
            root,
            ".github/tools/src/evals/provider/run-suite-worker.ts",
          ),
          directory,
          group,
        ],
        cwd: root,
        env,
        timeoutMs: 110_000,
      },
      async (control) => {
        const hello = (await control.nextFrame()) as {
          phase: string;
          pid: number;
          group: string;
        };
        assert.equal(hello?.phase, "worker");
        assert.equal(hello.group, group);
        baseline = await control.snapshot();
        assert.ok(baseline.some((m) => m.pid === hello.pid));
        const owned = new Set(baseline.map(identity));
        writeFileSync(
          path.join(directory, "baseline.json"),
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
          path.join(directory, "post-run.json"),
          JSON.stringify(after, null, 2),
        );
        assert.deepEqual(
          after.filter((m) => !owned.has(identity(m))),
          [],
          "provider group left owned members before teardown",
        );
        const tap = readFileSync(path.join(directory, "stdout.log"), "utf8");
        const counts = Object.fromEntries(
          ["tests", "pass", "fail", "cancelled", "skipped", "todo"].map(
            (name) => {
              const match = tap.match(
                new RegExp(`^# ${name} (\\d+)\\r?$`, "m"),
              );
              return [name, match ? Number(match[1]) : null];
            },
          ),
        );
        const selected = group === "retained-reader" ? 11 : 1;
        writeFileSync(
          path.join(directory, "counts.json"),
          JSON.stringify({ group, selected, actual: counts }, null, 2),
        );
        if (status === 0) {
          assert.equal(counts.tests, selected);
          assert.equal(counts.pass, selected);
          for (const name of ["fail", "cancelled", "skipped", "todo"])
            assert.equal(counts[name], 0, name);
        }
        return JSON.stringify({ status, group });
      },
    );
    writeFileSync(
      path.join(directory, "result.json"),
      JSON.stringify(result, null, 2),
    );
    assert.equal(result.cleanup.confirmedEmpty, true);
    assert.deepEqual(result.cleanup.errors, []);
    for (const key of [
      "startupError",
      "observationError",
      "snapshotError",
      "checkpointError",
    ] as const)
      assert.equal(result[key], undefined, key);
    const owned = new Set(baseline.map(identity));
    assert.deepEqual(
      result.survivors?.filter((m) => !owned.has(identity(m))),
      [],
    );
    assert.equal(typeof status, "number");
    if (status !== 0) process.exitCode = status;
  } finally {
    console.log(`provider group=${group} evidence=${directory}`);
  }
}
