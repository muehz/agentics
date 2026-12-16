import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { providerGroups, retainedReaderPattern } from "./run-suite-probe.ts";

assert.equal(process.platform, "win32");
assert.equal(process.argv.length, 4);
const evidence = process.argv[2]!,
  group = process.argv[3]!;
assert.ok(providerGroups.includes(group) || group === "retained-reader");
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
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
send({ phase: "worker", pid: process.pid, group });
assert.deepEqual(await next(), { op: "run" });
const stdout = openSync(path.join(evidence, "stdout.log"), "wx");
const stderr = openSync(path.join(evidence, "stderr.log"), "wx");
let result;
try {
  result = spawnSync(
    process.execPath,
    [
      "--test",
      "--test-isolation=none",
      "--test-reporter=tap",
      "--test-concurrency=1",
      ...(group === "retained-reader"
        ? [
            "--test-timeout=85000",
            `--test-name-pattern=${retainedReaderPattern}`,
            ".github/tools/src/evals/provider/response.test.ts",
          ]
        : [".github/tools/src/evals/provider/run.fixture.ts"]),
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        AGENTICS_PROVIDER_CONTAINED: "windows-job",
        AGENTICS_PROVIDER_GROUP: group,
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
