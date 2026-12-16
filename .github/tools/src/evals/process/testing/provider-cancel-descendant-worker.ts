import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { installShims, mergeShimEnv } from "../../compare/shims/install.ts";
import { runProvider } from "../../provider/index.ts";
import { loadWindowsNative } from "../windows-native.ts";
import { witnessWindowsCompletion } from "./windows-completion-witness.ts";
import type { ProviderResult } from "../../provider/types.ts";

type DescendantRecord = {
  pid: number;
  parentPid: number;
  role: string;
  lane: string;
  heartbeat: string;
  creationTime?: string;
};
type Witness =
  | ReturnType<typeof observeLinux>
  | ReturnType<ReturnType<typeof windowsWitness>>;
type Diagnostic = (observation: string) => void;

const terminal = (state: string) => ["Z", "X", "x"].includes(state);

function linuxIdentity(pid: number) {
  let record;
  try {
    record = readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code === "ENOENT" ||
      (error as NodeJS.ErrnoException).code === "ESRCH"
    )
      return undefined;
    throw error;
  }
  // The name field can contain spaces and parentheses.
  const end = record.lastIndexOf(") ");
  assert.ok(
    record.startsWith(`${pid} (`) && end > 0,
    "malformed proc stat header",
  );
  const fields = record
    .slice(end + 2)
    .trim()
    .split(" ");
  const [state, parentPid, pgrp] = fields as [
    string,
    string,
    string,
    ...string[],
  ];
  const starttime = fields[19]!;
  assert.match(state, /^[RSDZTtXxKWPI]$/, "malformed proc stat state");
  assert.match(parentPid, /^[0-9]+$/, "malformed proc stat parent");
  assert.match(pgrp, /^[1-9][0-9]*$/, "malformed proc stat process group");
  assert.match(starttime, /^[0-9]+$/, "malformed proc stat start time");
  return {
    pid,
    parentPid: Number(parentPid),
    pgrp: Number(pgrp),
    starttime,
    state,
  };
}

function observeLinux(record: DescendantRecord) {
  const before = linuxIdentity(record.pid);
  const leader = linuxIdentity(record.parentPid);
  assert.ok(before && leader, "published descendant or leader already gone");
  assert.equal(before.parentPid, leader.pid, "descendant parent mismatch");
  assert.equal(
    before.pgrp,
    leader.pid,
    "descendant did not join the owned group",
  );
  assert.equal(leader.pgrp, leader.pid, "shim is not the owned group leader");
  assert.ok(
    !terminal(before.state) && !terminal(leader.state),
    "published process already terminal",
  );
  return {
    before,
    snapshot() {
      const after = linuxIdentity(before.pid);
      const sameObject = after?.starttime === before.starttime;
      if (sameObject)
        assert.equal(
          after!.pgrp,
          before.pgrp,
          "descendant group identity changed",
        );
      return { after, live: sameObject && !terminal(after!.state) };
    },
    release() {},
  };
}

function windowsWitness() {
  const native = loadWindowsNative();
  // The native binding also validates the drive-local System32 root.
  const root = process.env.SYSTEMROOT;
  const koffi = createRequire(import.meta.url)("koffi");
  const kernel32 = koffi.load(path.join(root!, "System32", "kernel32.dll"));
  const deleteFile = kernel32.func("DeleteFileW", "int32_t", ["str16"]);
  const getLastError = kernel32.func("GetLastError", "uint32_t", []);
  return (record: DescendantRecord, held: string) => {
    const handle = native.openMember(BigInt(record.pid));
    try {
      const creationTime = native.creationTime(handle).toString();
      assert.equal(
        native.processId(handle),
        BigInt(record.pid),
        "descendant handle PID mismatch",
      );
      assert.equal(
        creationTime,
        record.creationTime,
        "descendant handle creation time mismatch",
      );
      assert.equal(
        native.waitZero(handle),
        false,
        "published descendant already signaled",
      );
      assert.equal(
        deleteFile(held),
        0,
        "live descendant did not deny deletion",
      );
      assert.equal(getLastError(), 32, "expected ERROR_SHARING_VIOLATION");
      assert.equal(
        native.waitZero(handle),
        false,
        "descendant exited during deletion probe",
      );
      return {
        before: { pid: record.pid, creationTime, deletionError: 32 },
        snapshot() {
          return { live: !native.waitZero(handle) };
        },
        release: () => native.close(handle),
      };
    } catch (error) {
      native.close(handle);
      throw error;
    }
  };
}

function readyDescendant(directory: string) {
  const records = readdirSync(directory)
    .map((name) => /^descendant-([1-9][0-9]*)\.pid$/.exec(name))
    .filter(Boolean);
  if (!records.length) return;
  assert.equal(
    records.length,
    1,
    "expected only one descendant in the iteration",
  );
  const [file, pidText] = records[0]!;
  const publishedPid = readFileSync(path.join(directory, file), "utf8");
  if (!publishedPid) return;
  assert.equal(publishedPid, pidText);
  const pid = Number(pidText);
  assert.ok(
    Number.isSafeInteger(pid) && pid <= 0xffffffff,
    "invalid descendant PID",
  );
  const record = JSON.parse(
    readFileSync(path.join(directory, `descendant-${pid}.record.json`), "utf8"),
  ) as DescendantRecord;
  assert.equal(record.pid, pid);
  assert.equal(record.role, "descendant");
  assert.equal(record.lane, "claude");
  assert.ok(
    Number.isSafeInteger(record.parentPid) &&
      record.parentPid > 0 &&
      record.parentPid !== pid,
  );
  assert.equal(record.heartbeat, `descendant-${pid}.hb`);
  const heartbeat = path.join(directory, record.heartbeat);
  if (!existsSync(heartbeat) || !readFileSync(heartbeat, "utf8")) return;
  return record;
}

function cancellationErrors(result: ProviderResult, signal: AbortSignal) {
  assert.equal(result.cancelled, true);
  assert.equal(result.errors[0]?.message, "context canceled");
  assert.equal(result.errors[0]?.cause, signal.reason);
  assert.equal(
    result.errors.filter(
      (error) => error === signal.reason || error.cause === signal.reason,
    ).length,
    1,
  );
  return result.errors
    .slice(1)
    .filter((error) => error.name !== "ProviderTerminalError");
}

async function attempt(
  directory: string,
  env: NodeJS.ProcessEnv,
  observe: (record: DescendantRecord, held: string) => Witness,
  diagnose: Diagnostic,
) {
  const records = path.join(directory, "records");
  const packet = path.join(directory, "packet");
  mkdirSync(records, { recursive: true });
  mkdirSync(packet);
  writeFileSync(path.join(packet, "only.txt"), "packet");
  const promptFile = path.join(directory, "prompt.txt");
  writeFileSync(promptFile, "Scenario heading: cancel descendant\n");
  const stdout = path.join(directory, "retained.stdout");
  const stderr = path.join(directory, "retained.stderr");
  const controller = new AbortController();
  const reason = new DOMException(
    "controlled descendant cancellation",
    "AbortError",
  );
  const windows = process.platform === "win32";
  const cleanupTimeoutMs = windows ? 4000 : 2000;
  const timeoutMs = windows ? 35_000 : 8000;
  const fds = [];
  let staged;
  let witness: Witness | undefined;
  let held;
  let setupError;
  const stopReading = new AbortController();
  let closeError: unknown;
  try {
    fds.push(openSync(stdout, "wx", 0o600));
    fds.push(openSync(stderr, "wx", 0o600));
    const [out, err] = fds;
    const deadline = performance.now() + timeoutMs - 500;
    const observeReady = async () => {
      while (!stopReading.signal.aborted && performance.now() < deadline) {
        const record = readyDescendant(records);
        if (record) {
          held = path.join(records, `descendant-${record.pid}.held`);
          assert.ok(
            existsSync(held),
            "descendant did not publish the held file",
          );
          witness = observe(record, held);
          return;
        }
        await delay(10, undefined, { signal: stopReading.signal });
      }
      if (!stopReading.signal.aborted)
        throw new Error("descendant readiness timed out");
    };
    const readiness = observeReady().then(
      () => {
        if (witness) controller.abort(reason);
      },
      (error) => {
        if (stopReading.signal.aborted) return;
        setupError = error;
        controller.abort(reason);
      },
    );
    let result;
    let observed;
    let removalError;
    const completion = windows ? witnessWindowsCompletion() : undefined;
    try {
      result = await runProvider({
        lane: "claude",
        model: "controlled-model",
        packetDir: packet,
        promptFile,
        artifactWrites: [],
        env: { ...env, AGENTICS_EVAL_SHIM_DIR: records },
        stdout: { path: stdout, fd: out! },
        stderr: { path: stderr, fd: err! },
        timeoutMs,
        cleanupTimeoutMs,
        signal: controller.signal,
        async preExecution(cwd) {
          staged = cwd;
          assert.notEqual(cwd, packet);
        },
      });
      observed = (witness as Witness | undefined)?.snapshot();
      if (observed) {
        try {
          unlinkSync(held!);
        } catch (error) {
          removalError = error;
        }
      }
    } finally {
      completion?.release();
      stopReading.abort();
      await readiness;
    }
    assert.ifError(setupError);
    assert.ok(
      observed,
      `provider returned before readiness: ${result.errors.map((error) => (error as Error).message).join(" | ")}`,
    );
    diagnose(
      JSON.stringify({
        before: witness!.before,
        ...observed,
        removalError: (removalError as NodeJS.ErrnoException | undefined)?.code,
        errors: result.errors.map(({ name, message }) => ({ name, message })),
      }),
    );
    const errors = cancellationErrors(result, controller.signal);
    assert.deepEqual(
      errors,
      [],
      "healthy provider reported an independent error",
    );
    assert.equal(
      observed.live,
      false,
      "live owned descendant at provider return without a distinct cleanup failure",
    );
    assert.ifError(removalError);
    completion?.assertConfirmed();
    for (const fd of fds)
      assert.throws(
        () => fstatSync(fd),
        { code: "EBADF" },
        "caller descriptor closed",
      );
    fds.length = 0;
    assert.ok(
      existsSync(stdout) && existsSync(stderr),
      "retained outputs survive",
    );
    assert.ok(
      staged && !existsSync(staged),
      "private staged directory released",
    );
  } finally {
    (witness as Witness | undefined)?.release();
    for (const fd of fds) {
      try {
        closeSync(fd);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EBADF")
          closeError ??= error;
      }
    }
  }
  if (closeError !== undefined) throw closeError;
}

/** Runs inside an established Windows Job or Linux PID namespace. */
export async function runCancelDescendant(
  directory: string,
  diagnose: Diagnostic,
) {
  const windows = process.platform === "win32";
  assert.ok(windows || process.platform === "linux");
  let env = { ...process.env };
  if (windows) {
    const git = (process.env.PATH ?? "")
      .split(path.delimiter)
      .find(
        (entry) =>
          path.isAbsolute(entry) && existsSync(path.join(entry, "git.exe")),
      );
    assert.ok(git, "cached Git prerequisite unavailable");
    env = mergeShimEnv(env, { PATH: git });
  }
  const installed = await installShims(path.join(directory, "shims"), {
    lanes: ["claude"],
    env,
  });
  const script = path.join(directory, "scenario.json");
  writeFileSync(
    script,
    JSON.stringify({
      rules: [
        {
          match: "",
          responses: [
            { mode: "sleep", ms: 60_000, descendant: true, holdFile: true },
          ],
        },
      ],
    }),
  );
  const trialEnv = mergeShimEnv(env, {
    ...installed.env,
    ANTHROPIC_API_KEY: "synthetic-descendant-witness",
    AGENTICS_EVAL_SHIM_SCRIPT: script,
  });
  const temp = path.join(directory, "private-temp");
  mkdirSync(temp);
  const priorTemp = {
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    TMPDIR: process.env.TMPDIR,
  };
  for (const key of Object.keys(priorTemp)) process.env[key] = temp;
  try {
    const observe = windows ? windowsWitness() : observeLinux;
    const repetitions = windows ? 1 : 20;
    for (let index = 1; index <= repetitions; index++) {
      const began = performance.now();
      await attempt(
        path.join(directory, String(index)),
        trialEnv,
        observe,
        (observation) => {
          diagnose(`descendant attempt ${index}/${repetitions} ${observation}`);
        },
      );
      if (!windows)
        assert.ok(
          performance.now() - began < 10_000,
          "Linux readiness/cancellation exceeded 10 s",
        );
      assert.deepEqual(
        readdirSync(temp),
        [],
        "private prompt and staged resources released",
      );
    }
  } finally {
    for (const [key, value] of Object.entries(priorTemp)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function worker(directory: string) {
  assert.equal(process.platform, "win32");
  const lines = createInterface({ input: process.stdin });
  const frames = lines[Symbol.asyncIterator]();
  const send = (payload: unknown) =>
    process.stdout.write(`${JSON.stringify({ kind: "data", payload })}\n`);
  const lifetime = setTimeout(() => process.exit(124), 52_000);
  send({ phase: "worker", pid: process.pid });
  const diagnostics: string[] = [];
  try {
    const start = await frames.next();
    assert.deepEqual(JSON.parse(start.value!), {
      kind: "data",
      payload: { op: "run" },
    });
    await runCancelDescendant(directory, (observation) =>
      diagnostics.push(observation),
    );
    send({ phase: "done", diagnostics });
  } catch (error) {
    send({ phase: "failed", diagnostics, message: (error as Error).message });
  } finally {
    await frames.next();
    clearTimeout(lifetime);
    lines.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  void worker(process.argv[2]!).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
