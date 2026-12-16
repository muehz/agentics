import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  fixedPattern,
  groupCases,
  coreGroups,
  survivorGroups,
} from "./shim-suite-groups.ts";

assert.equal(process.platform, "win32");
assert.equal(process.argv[2], "shim-suite");
assert.equal(process.argv.length, 5);
const group = process.argv[4]!;
assert.ok(Object.hasOwn(groupCases, group));
const pattern = fixedPattern(group);
const files =
  coreGroups[group]?.files ??
  (survivorGroups.includes(group)
    ? [".github/tools/src/evals/compare/shims/survivors.fixture.ts"]
    : group === "responder"
      ? [".github/tools/src/evals/compare/shims/responder.fixture.ts"]
      : [".github/tools/src/evals/compare/shims/install.fixture.ts"]);
const evidence = process.argv[3]!;
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
const lines = createInterface({ input: process.stdin });
const queued: unknown[] = [];
let waiter: ((payload: unknown) => void) | undefined;
lines.on("line", (line) => {
  const frame = JSON.parse(line) as { kind: unknown; payload: unknown };
  assert.equal(frame.kind, "data");
  if (waiter) {
    const resolve = waiter;
    waiter = undefined;
    resolve(frame.payload);
  } else queued.push(frame.payload);
});
lines.on("close", () => process.exit(0));
const next = (): Promise<unknown> =>
  queued.length
    ? Promise.resolve(queued.shift())
    : new Promise((resolve) => {
        waiter = resolve;
      });
const send = (payload: unknown) =>
  process.stdout.write(`${JSON.stringify({ kind: "data", payload })}\n`);
setTimeout(() => process.exit(124), 100_000);
send({ phase: "worker", pid: process.pid });
assert.deepEqual(await next(), { op: "run" });
const stdout = openSync(path.join(evidence, "stdout.log"), "wx");
const stderr = openSync(path.join(evidence, "stderr.log"), "wx");
let result;
try {
  result = spawnSync(
    process.execPath,
    [
      "--test",
      "--test-reporter=tap",
      "--test-concurrency=1",
      ...(pattern === undefined ? [] : ["--test-name-pattern", pattern]),
      ...files,
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        AGENTICS_SHIM_SUITE_CONTAINED: "windows-job",
        ...(survivorGroups.includes(group)
          ? { AGENTICS_C4_EVIDENCE: evidence }
          : {}),
      },
      timeout: 90_000,
      windowsHide: true,
      stdio: ["ignore", stdout, stderr],
    },
  );
} finally {
  closeSync(stdout);
  closeSync(stderr);
}
send({
  phase: "done",
  status: result.status,
  signal: result.signal,
  errorCode: (result.error as NodeJS.ErrnoException | undefined)?.code ?? null,
});
await next();
