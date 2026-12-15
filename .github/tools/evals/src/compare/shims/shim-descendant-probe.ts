import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import type { RawShimRecord } from "./records.ts";

type Operation = { op: unknown };
type Descendant = Extract<RawShimRecord, { role: "descendant" }>;

const [scenario, dir] = process.argv.slice(2) as [string, string];
assert.equal(process.argv.length, 4);
assert.ok(dir);
const here = dirname(fileURLToPath(import.meta.url));
const records = join(dir, "records");
if (scenario === "positive-child") {
  const pid = process.pid,
    heartbeat = `descendant-${pid}.hb`;
  const end = Date.now() + 20_000;
  try {
    writeFileSync(
      join(records, `descendant-${pid}.record.json`),
      JSON.stringify({
        role: "descendant",
        lane: "claude",
        parentPid: process.ppid,
        pid,
        heartbeat,
      }),
      { flag: "wx" },
    );
    writeFileSync(join(records, `descendant-${pid}.pid`), String(pid), {
      flag: "wx",
    });
    for (;;) {
      if (Date.now() >= end || existsSync(join(records, "release"))) break;
      writeFileSync(join(records, heartbeat), String(Date.now()));
      await delay(100);
    }
  } catch {
    /* Removal/write failure ends this bounded positive control. */
  }
  process.exit(0);
}
assert.ok(
  [
    "positive-leak",
    "positive-release",
    "positive-remove",
    "candidate-exit",
    "candidate-sleep",
    "candidate-leak",
    "candidate-release",
    "candidate-remove",
  ].includes(scenario),
);
const positive = scenario.startsWith("positive-");
setTimeout(() => process.exit(124), 25_000).unref();
const lines = createInterface({ input: process.stdin });
const queue: Operation[] = [];
let waiter: ((payload: Operation) => void) | undefined;
lines.on("line", (line) => {
  const frame = JSON.parse(line) as { kind: unknown; payload: Operation };
  assert.equal(frame.kind, "data");
  if (waiter) {
    const accept = waiter;
    waiter = undefined;
    accept(frame.payload);
  } else queue.push(frame.payload);
});
lines.on("close", () => process.exit(0));
const next = (): Promise<Operation> =>
  queue.length
    ? Promise.resolve(queue.shift()!)
    : new Promise((accept) => {
        waiter = accept;
      });
const send = (payload: unknown) =>
  process.stdout.write(JSON.stringify({ kind: "data", payload }) + "\n");
send({ phase: "boot", pid: process.pid });
assert.deepEqual(await next(), { op: "run" });
mkdirSync(records);
const cwd = join(dir, "cwd");
mkdirSync(cwd);
function descendant() {
  const names = readdirSync(records).filter((name) =>
    /^descendant-\d+\.record\.json$/.test(name),
  );
  if (names.length !== 1) return null;
  try {
    const record = JSON.parse(
      readFileSync(join(records, names[0]!), "utf8"),
    ) as Descendant;
    const pidFile = Number(
      readFileSync(join(records, `descendant-${record.pid}.pid`), "utf8"),
    );
    return {
      ...record,
      complete:
        record.role === "descendant" &&
        pidFile === record.pid &&
        record.heartbeat === `descendant-${record.pid}.hb` &&
        existsSync(join(records, record.heartbeat)),
    };
  } catch {
    return null;
  }
}
let status: number | null = null,
  signal: NodeJS.Signals | null = null,
  stdout = "",
  stderr = "",
  atOutput: ReturnType<typeof descendant> = null;
const args = positive
  ? [fileURLToPath(import.meta.url), "positive-child", dir]
  : [
      "--disable-warning=ExperimentalWarning",
      join(here, "shim.ts"),
      "claude",
      "--model",
      "fixture",
    ];
if (!positive)
  writeFileSync(
    join(dir, "script.json"),
    JSON.stringify({
      rules: [
        {
          match: "",
          responses: [
            scenario === "candidate-sleep"
              ? { mode: "sleep", ms: 3000, descendant: true }
              : { mode: "raw", stdout: "ready", descendant: true },
          ],
        },
      ],
    }),
  );
const child = spawn(process.execPath, args, {
  cwd,
  env: {
    ...process.env,
    AGENTICS_EVAL_SHIM_DIR: records,
    AGENTICS_EVAL_SHIM_SCRIPT: join(dir, "script.json"),
    GH_TOKEN: "fake-phaseB-token",
  },
  detached: positive && process.platform === "win32",
  stdio: positive ? ["ignore", "ignore", "ignore"] : ["pipe", "pipe", "pipe"],
  windowsHide: true,
});
const exited = new Promise<void>((accept, reject) => {
  child.once("error", reject);
  child.once("exit", (code, sig) => {
    status = code;
    signal = sig;
  });
  child.once("close", accept);
});
if (!positive) {
  child.stdout!.on("data", (bytes) => {
    if (atOutput === null) atOutput = descendant();
    stdout += bytes;
  });
  child.stderr!.on("data", (bytes) => {
    stderr += bytes;
  });
  child.stdin!.on("error", () => {});
  child.stdin!.end(
    'asset must be exactly "skills/docs/SKILL.md"\nScenario heading: happy\nConfiguration: with_skill. Report this exact configuration.\n',
  );
}
send({ phase: "started", shimPid: positive ? process.pid : child.pid });
const limit = Date.now() + 2000;
while (!descendant()?.complete && status === null && Date.now() < limit)
  await delay(10);
if (!positive && scenario !== "candidate-sleep") await exited;
const shimRecords = () =>
  readdirSync(records)
    .filter((n) => !n.startsWith("descendant-") && n.endsWith(".record.json"))
    .map(
      (n) =>
        JSON.parse(readFileSync(join(records, n), "utf8")) as RawShimRecord,
    );
const observation = () => ({
  phase: "observation",
  positive,
  shimPid: positive ? process.pid : child.pid,
  status,
  signal,
  stdout,
  stderr,
  descendant: descendant(),
  atOutput,
  shimRecords: positive ? [] : shimRecords(),
});
send(observation());
for (;;) {
  const message = await next();
  assert.ok(message && Object.keys(message).length === 1);
  if (message.op === "wait") {
    if (!positive) await exited;
    send(observation());
  } else if (message.op === "release") {
    if (existsSync(records)) writeFileSync(join(records, "release"), "");
    send({ phase: "released" });
  } else if (message.op === "remove") {
    assert.equal(dirname(records), dir);
    rmSync(records, { recursive: true });
    send({ phase: "removed" });
  } else if (message.op === "done") {
    send({ phase: "done" });
    lines.close();
    break;
  } else assert.fail("unexpected fixed probe operation");
}
