import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  withWindowsContainment,
  type WindowsContainmentMember,
} from "../../process/testing/windows-containment.ts";
import {
  activeGroups,
  survivorGroups,
  groupCases,
  coreGroups,
  assertClosedInventory,
} from "./shim-suite-groups.ts";

assert.equal(process.platform, "win32", "use the shim container mode on Linux");
assert.ok(
  process.argv.length === 2 ||
    (process.argv.length === 3 &&
      ["--responder", "--survivors"].includes(process.argv[2]!)),
  "only fixed --responder or --survivors is accepted",
);
const requestedGroups =
  process.argv[2] === "--survivors"
    ? survivorGroups
    : process.argv[2] === "--responder"
      ? ["responder"]
      : activeGroups;
const requestedTests =
  process.argv[2] === "--survivors"
    ? 6
    : process.argv[2] === "--responder"
      ? 22
      : 125;
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
const evidence = path.join(
  root,
  process.argv[2] === "--survivors"
    ? ".audit/t22-cd-red"
    : "docs/specs/2026-11/feature-1097-evaluation-pipeline/temp/s5-shim-native",
  randomUUID(),
);
mkdirSync(evidence, { recursive: true });
const environment: Record<string, string> = {};
for (const name of [
  "SYSTEMROOT",
  "WINDIR",
  "PSMODULEANALYSISCACHEPATH",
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
const evidenceRoot = evidence;
assertClosedInventory();
async function runGroup(group: string) {
  const evidence = path.join(evidenceRoot, group);
  mkdirSync(evidence, { recursive: true });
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
            ".github/tools/src/evals/compare/shims/shim-suite-worker.ts",
          ),
          "shim-suite",
          evidence,
          group,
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
            "shim suite left new live Job members",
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
      "shim suite left new live Job members before cleanup",
    );
    assert.equal(typeof status, "number");
    process.stdout.write(
      `shim suite exit=${status}; owned Job cleanup confirmed empty\n`,
    );
    const tap = readFileSync(path.join(evidence, "stdout.log"), "utf8");
    if (
      survivorGroups.includes(group) &&
      readFileSync(path.join(evidence, "stderr.log"), "utf8").includes(
        "C4_QUALIFICATION_HELD",
      )
    )
      throw new Error(
        "C4_QUALIFICATION_HELD: focused native setup/ownership unavailable",
      );
    const counts = Object.fromEntries(
      ["tests", "pass", "fail", "skipped", "cancelled"].map((name) => {
        const match = new RegExp(`^# ${name} (\\d+)`, "m").exec(tap);
        assert.ok(match, `missing ${group} ${name} count`);
        return [name, Number(match[1])];
      }),
    );
    const rows = [
      ...tap.matchAll(
        /^(not ok|ok) (\d+) - (.+?)(?: # (SKIP|TODO)(?: (.*))?)?\r?$/gm,
      ),
    ].map((m) => ({
      ok: m[1] === "ok",
      name: m[3]!,
      directive: m[4],
      reason: m[5],
    }));
    assert.equal(rows.length, counts.tests, "incomplete TAP case accounting");
    const expected =
      coreGroups[group]?.cases ??
      (groupCases[group] as readonly string[] | null);
    const selected =
      expected === null
        ? rows
        : rows.filter((row) => expected.includes(row.name));
    const bookkeeping = rows.filter((row) => !selected.includes(row));
    for (const row of bookkeeping)
      assert.ok(
        row.directive === "SKIP" &&
          /name.*(match|pattern)|pattern.*match/i.test(row.reason ?? ""),
        "unexpected unselected case execution",
      );
    assert.equal(
      selected.length,
      expected!.length,
      "fixed suite group incomplete",
    );
    assert.equal(
      new Set(selected.map((row) => row.name)).size,
      selected.length,
      "duplicate case in group",
    );
    if (expected !== null)
      assert.deepEqual(
        selected.map((row) => row.name).sort(),
        [...expected].sort(),
      );
    for (const row of selected)
      if (row.directive)
        assert.ok(
          row.directive === "SKIP" &&
            (row.reason === "shim form differs by platform" ||
              /FIFO fixture is Linux-only/.test(row.reason ?? "")),
          "unexpected selected case skip",
        );
    const logicalCounts = {
      tests: selected.length,
      pass: selected.filter((row) => row.ok && !row.directive).length,
      fail: selected.filter((row) => !row.ok).length,
      skipped: selected.filter((row) => row.directive === "SKIP").length,
      cancelled: counts.cancelled,
    };
    return {
      group,
      status,
      evidence,
      counts: logicalCounts,
      rawCounts: counts,
      patternFilterBookkeeping: bookkeeping.length,
      selected,
      cleanup: result.cleanup,
    };
  } catch (error) {
    process.stderr.write(`${error}\n`);
    return { group, status: 1, evidence, error: String(error) };
  } finally {
    process.stdout.write(`group-evidence=${evidence}\n`);
  }
}
const groups: Awaited<ReturnType<typeof runGroup>>[] = [];
for (const group of requestedGroups) {
  const result = await runGroup(group);
  groups.push(result);
  if (process.argv[2] === "--survivors" && result.error) break;
}
const complete = groups.every((group) => !group.error);
const counts = Object.fromEntries(
  (["tests", "pass", "fail", "skipped", "cancelled"] as const).map((name) => [
    name,
    groups.reduce((n, group) => n + (group.counts?.[name] ?? 0), 0),
  ]),
);
if (complete) {
  assert.equal(counts.tests, requestedTests);
  assert.equal(
    new Set(groups.flatMap((group) => group.selected!.map((row) => row.name)))
      .size,
    requestedTests,
    "logical cases must complete exactly once",
  );
}
writeFileSync(
  path.join(evidenceRoot, "aggregate.json"),
  JSON.stringify({ requestedTests, complete, counts, groups }, null, 2),
);
process.exitCode = groups.some((group) => group.status !== 0) ? 1 : 0;
process.stdout.write(
  `aggregate complete=${complete} ${JSON.stringify(counts)}\nevidence=${evidenceRoot}\n`,
);
