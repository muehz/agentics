import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  openSync,
  closeSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import type { RawShimRecord } from "./records.ts";

type Operation = { op: unknown };
type Descendant = Extract<RawShimRecord, { role: "descendant" }>;
type Shim = Extract<RawShimRecord, { role: "shim" }>;

const [scenario, dir] = process.argv.slice(2) as [string, string];
assert.equal(process.argv.length, 4);
assert.ok(["delay-descendant", "leak", "post-start-error"].includes(scenario));
setTimeout(() => process.exit(124), 25000).unref();
const here = dirname(fileURLToPath(import.meta.url)),
  records = join(dir, "records"),
  cwd = join(dir, "cwd"),
  watch = join(dir, "watch"),
  marker = join(dir, "selected");
const lines = createInterface({ input: process.stdin }),
  queue: Operation[] = [];
let waiter: ((payload: Operation) => void) | undefined;
lines.on("line", (line) => {
  const f = JSON.parse(line) as { kind: unknown; payload: Operation };
  assert.equal(f.kind, "data");
  if (waiter) {
    const accept = waiter;
    waiter = undefined;
    accept(f.payload);
  } else queue.push(f.payload);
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
mkdirSync(cwd);
const controlRecords = join(dir, "control-records");
mkdirSync(controlRecords);
const positive = spawn(
  process.execPath,
  [
    "--disable-warning=ExperimentalWarning",
    join(here, "shim-descendant.ts"),
    "claude",
    controlRecords,
    String(process.pid),
  ],
  { env: process.env, stdio: "ignore", windowsHide: true },
);
let controlExit:
  { code: number | null; signal: NodeJS.Signals | null } | undefined;
positive.once("exit", (code, signal) => {
  controlExit = { code, signal };
});
const controlLimit = performance.now() + 2000;
let complete = false;
while (performance.now() < controlLimit) {
  const pid = positive.pid;
  if (
    pid &&
    existsSync(join(controlRecords, `descendant-${pid}.record.json`)) &&
    existsSync(join(controlRecords, `descendant-${pid}.pid`)) &&
    existsSync(join(controlRecords, `descendant-${pid}.hb`))
  ) {
    complete = true;
    break;
  }
  if (controlExit) break;
  await delay(5);
}
send({ phase: "control", pid: positive.pid, complete });
assert.deepEqual(await next(), { op: "observe" });
const startedAt = performance.now();
function descendants() {
  return readdirSync(records)
    .filter((n) => /^descendant-\d+\.record\.json$/.test(n))
    .map((n) => {
      const r = JSON.parse(
        readFileSync(join(records, n), "utf8"),
      ) as Descendant;
      return {
        ...r,
        complete:
          existsSync(join(records, r.heartbeat)) &&
          Number(
            readFileSync(join(records, `descendant-${r.pid}.pid`), "utf8"),
          ) === r.pid,
      };
    });
}
type ProbeState = {
  shimPid: number | undefined;
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  name: string;
};

const variants: ProbeState[] = [];
let last: Awaited<ReturnType<typeof launch>>,
  first: Awaited<ReturnType<typeof launch>>,
  atOutput: ReturnType<typeof descendants>[number] | null = null,
  readyMs = Infinity;
const probeResponderSource =
  "import { readFileSync, writeFileSync } from 'node:fs';\n" +
  "const config = JSON.parse(readFileSync(new URL(import.meta.url.replace(/\\.mjs$/, '.json')), 'utf8'));\n" +
  "export default () => { writeFileSync(config.marker, 'selected'); return config.response; };\n";

async function launch(name: string) {
  const module = join(dir, `respond-${name}.mjs`);
  const response =
    name === "delay"
      ? { descendant: true, delayMs: 3000 }
      : name === "file"
        ? { descendant: true, files: { "blocked/a": "x" } }
        : name === "diagnostic"
          ? { descendant: true, files: { "blocked/a": "x" } }
          : name === "stderr"
            ? { descendant: true, stderr: "ready" }
            : { descendant: true, stdout: "ready" };
  if (name === "file" || name === "diagnostic")
    writeFileSync(join(cwd, "blocked"), "plain");
  writeFileSync(
    join(dir, `respond-${name}.json`),
    JSON.stringify({ marker, response }),
  );
  writeFileSync(module, probeResponderSource);
  const readOnly =
    scenario === "post-start-error" && name !== "file"
      ? openSync(module, "r")
      : undefined;
  const child = spawn(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", join(here, "shim.ts"), "claude"],
    {
      cwd,
      env: {
        ...process.env,
        AGENTICS_EVAL_SHIM_DIR: records,
        AGENTICS_EVAL_SHIM_RESPONDER: module,
        AGENTICS_EVAL_SHIM_WATCH: watch,
      },
      windowsHide: true,
      stdio: [
        "pipe",
        name === "stdout" && readOnly !== undefined ? readOnly : "pipe",
        (name === "stderr" || name === "diagnostic") && readOnly !== undefined
          ? readOnly
          : "pipe",
      ],
    },
  );
  if (readOnly !== undefined) closeSync(readOnly);
  const state: ProbeState = {
    shimPid: child.pid,
    status: null,
    signal: null,
    stdout: "",
    stderr: "",
    name,
  };
  child.stdout?.on("data", (b) => {
    if (atOutput === null) atOutput = descendants().at(-1) ?? null;
    state.stdout += b;
  });
  child.stderr?.on("data", (b) => {
    state.stderr += b;
  });
  child.stdin!.on("error", () => {});
  child.stdin!.end("input");
  const exited = new Promise<void>((accept, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      state.status = code;
      state.signal = signal;
    });
    child.once("close", accept);
  });
  return { state, exited };
}
last = await launch(
  scenario === "delay-descendant"
    ? "delay"
    : scenario === "leak"
      ? "leak"
      : "stdout",
);
first = last;
send({ phase: "started", shimPid: last.state.shimPid });
while (
  !descendants().at(-1)?.complete &&
  last.state.status === null &&
  performance.now() - startedAt < 1000
)
  await delay(5);
if (descendants().at(-1)?.complete) readyMs = performance.now() - startedAt;
if (scenario !== "delay-descendant") await last.exited;
if (scenario === "post-start-error") {
  variants.push({ ...last.state });
  for (const name of ["stderr", "diagnostic", "file"]) {
    last = await launch(name);
    await last.exited;
    variants.push({ ...last.state });
  }
}
const observation = () => ({
  phase: "observation",
  positive: false,
  ...first.state,
  readyMs,
  marker: existsSync(marker),
  watch: existsSync(watch)
    ? readFileSync(watch, "utf8")
        .trim()
        .split("\n")
        .map((s) => JSON.parse(s))
    : [],
  descendant:
    descendants().find((r) => r.parentPid === first.state.shimPid) ?? null,
  atOutput,
  variants,
  shimRecords: readdirSync(records)
    .filter((n) => /^claude-\d+\.record\.json$/.test(n))
    .map((n) => {
      const r = JSON.parse(readFileSync(join(records, n), "utf8")) as Shim;
      return { role: r.role, pid: r.pid, callIndex: r.callIndex };
    }),
});
send(observation());
for (;;) {
  const message = await next();
  assert.equal(Object.keys(message).length, 1);
  if (message.op === "wait") {
    await first.exited;
    send(observation());
  } else if (message.op === "release") {
    writeFileSync(join(records, "release"), "");
    writeFileSync(join(controlRecords, "release"), "");
    send({ phase: "released" });
  } else if (message.op === "done") {
    writeFileSync(join(controlRecords, "release"), "");
    send({ phase: "done" });
    lines.close();
    break;
  } else assert.fail("unexpected fixed responder operation");
}
