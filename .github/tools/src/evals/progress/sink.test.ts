import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

import { laneEnd, runEnd, runStart, type ProgressEvent } from "./events.ts";
import { noopSink, openProgress, type ProgressFs } from "./sink.ts";
import { validateProgressLine } from "./validate.ts";

const win32 = process.platform === "win32";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "agentics-sink-"));
}

function capture(): {
  chunks: string[];
  write(chunk: string | Uint8Array): void;
} {
  const chunks: string[] = [];
  return {
    chunks,
    write(chunk) {
      chunks.push(
        typeof chunk === "string" ? chunk : Buffer.from(chunk).toString(),
      );
    },
  };
}

function lineEvent(n: number): ProgressEvent {
  return runEnd({ outcome: "ok", durationMs: n, exit: 0 });
}

function context(
  cwd: string,
  stderr: { write(chunk: string): unknown } = capture(),
) {
  return { verb: "cycle", cwd, stderr };
}

test("emit appends three lines after pre-existing content", () => {
  const dir = tempDir();
  const file = path.join(dir, "p.jsonl");
  fs.writeFileSync(file, "before\n");
  const stderr = capture();
  const sink = openProgress(file, context(dir, stderr));
  sink.emit(runStart({ scenarios: ["a"], configurations: ["c"], lanes: [] }));
  sink.emit(lineEvent(1));
  sink.emit(lineEvent(2));
  sink.close();
  const lines = fs.readFileSync(file, "utf8").split("\n");
  assert.equal(lines.length, 5);
  assert.equal(lines[0], "before");
  assert.equal(lines[4], "");
  for (const line of lines.slice(1, 4)) {
    assert.deepEqual(validateProgressLine(line), []);
    assert.equal(JSON.parse(line).run, "cycle");
  }
  assert.deepEqual(stderr.chunks, []);
});

test("the sink stamps the verb and a whole-second UTC timestamp", () => {
  const dir = tempDir();
  const file = path.join(dir, "p.jsonl");
  const sink = openProgress(file, { ...context(dir), verb: "queue" });
  sink.emit(lineEvent(5));
  sink.close();
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(parsed.run, "queue");
  assert.match(parsed.ts, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
});

test("target - writes whole lines to the stderr writer and nothing else", () => {
  const dir = tempDir();
  const stderr = capture();
  const sink = openProgress("-", context(dir, stderr));
  sink.emit(lineEvent(1));
  sink.emit(lineEvent(2));
  sink.close();
  assert.equal(stderr.chunks.length, 2);
  for (const chunk of stderr.chunks) {
    assert.ok(chunk.endsWith("\n"));
    assert.equal(chunk.indexOf("\n"), chunk.length - 1);
    assert.deepEqual(validateProgressLine(chunk.slice(0, -1)), []);
  }
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("a relative target resolves against the context cwd", () => {
  const dir = tempDir();
  const sink = openProgress("rel.jsonl", context(dir));
  sink.emit(lineEvent(1));
  sink.close();
  assert.equal(
    fs.readFileSync(path.join(dir, "rel.jsonl"), "utf8").split("\n").length,
    2,
  );
  assert.equal(fs.existsSync(path.resolve("rel.jsonl")), false);
});

for (const target of [undefined, ""]) {
  test(`no target ${JSON.stringify(target)}: no open, no file, no output`, () => {
    const dir = tempDir();
    const stderr = capture();
    const calls: string[] = [];
    const seam: ProgressFs = {
      openSync: () => (calls.push("open"), 3),
      writeSync: () => (calls.push("write"), 0),
      closeSync: () => void calls.push("close"),
    };
    const sink = openProgress(target, context(dir, stderr), seam);
    sink.emit(lineEvent(1));
    sink.close();
    assert.deepEqual(calls, []);
    assert.deepEqual(stderr.chunks, []);
    assert.deepEqual(fs.readdirSync(dir), []);
  });
}

test("noopSink touches nothing", () => {
  noopSink.emit(lineEvent(1));
  noopSink.close();
});

test("negative: a target in a missing directory reports once and later emits are silent", () => {
  const dir = tempDir();
  const stderr = capture();
  const sink = openProgress(
    path.join(dir, "missing", "p.jsonl"),
    context(dir, stderr),
  );
  sink.emit(lineEvent(1));
  for (let i = 0; i < 10; i += 1) sink.emit(lineEvent(i));
  sink.close();
  const lines = stderr.chunks.join("").split("\n").filter(Boolean);
  assert.equal(lines.length, 1, `expected 1 stderr line, got ${lines.length}`);
  assert.ok(lines[0]?.startsWith("evals cycle: progress: "), lines[0] ?? "");
});

test("negative: a target that is a directory reports exactly once", () => {
  const dir = tempDir();
  const stderr = capture();
  let reason = "";
  try {
    const fd = fs.openSync(dir, "a");
    try {
      fs.writeSync(fd, "x");
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    reason = (error as Error).message;
  }
  assert.notEqual(reason, "", "this host appended to a directory");
  const sink = openProgress(dir, context(dir, stderr));
  sink.emit(lineEvent(1));
  for (let i = 0; i < 10; i += 1) sink.emit(lineEvent(i));
  sink.close();
  assert.deepEqual(stderr.chunks, [`evals cycle: progress: ${reason}\n`]);
});

test("a write failure after a good open reports once and keeps earlier lines", () => {
  const dir = tempDir();
  const file = path.join(dir, "p.jsonl");
  const stderr = capture();
  let writes = 0;
  let closes = 0;
  const seam: ProgressFs = {
    openSync: fs.openSync,
    closeSync(fd) {
      closes += 1;
      fs.closeSync(fd);
    },
    writeSync(fd, buffer) {
      writes += 1;
      if (writes > 2) throw new Error("EBADF: bad file descriptor, write");
      return fs.writeSync(fd, buffer);
    },
  };
  const sink = openProgress(file, context(dir, stderr), seam);
  for (let i = 0; i < 6; i += 1) sink.emit(lineEvent(i));
  sink.close();
  assert.equal(writes, 3);
  assert.equal(closes, 1);
  assert.deepEqual(stderr.chunks, [
    "evals cycle: progress: EBADF: bad file descriptor, write\n",
  ]);
  const lines = fs.readFileSync(file, "utf8").split("\n");
  assert.equal(lines.length, 3);
  for (const line of lines.slice(0, 2)) {
    assert.deepEqual(validateProgressLine(line), []);
  }
});

test("each emit makes exactly one write holding one complete line", () => {
  const dir = tempDir();
  const file = path.join(dir, "p.jsonl");
  const chunks: Buffer[] = [];
  const seam: ProgressFs = {
    openSync: fs.openSync,
    closeSync: fs.closeSync,
    writeSync(fd, buffer) {
      chunks.push(Buffer.from(buffer));
      return fs.writeSync(fd, buffer);
    },
  };
  const sink = openProgress(file, context(dir), seam);
  sink.emit(lineEvent(1));
  sink.emit(
    laneEnd({
      scenario: "s",
      configuration: "c",
      lane: "claude",
      model: "m",
      outcome: "ok",
      durationMs: 3,
    }),
  );
  sink.close();
  assert.equal(chunks.length, 2);
  for (const chunk of chunks) {
    const text = chunk.toString();
    assert.ok(text.endsWith("\n"));
    assert.equal(text.indexOf("\n"), text.length - 1);
    JSON.parse(text);
  }
});

test("a short write is continued until every byte is written", () => {
  const dir = tempDir();
  const file = path.join(dir, "p.jsonl");
  const seam: ProgressFs = {
    openSync: fs.openSync,
    closeSync: fs.closeSync,
    writeSync: (fd, buffer) => fs.writeSync(fd, buffer.subarray(0, 5)),
  };
  const sink = openProgress(file, context(dir), seam);
  sink.emit(lineEvent(7));
  sink.close();
  const lines = fs.readFileSync(file, "utf8").split("\n");
  assert.equal(lines.length, 2);
  assert.deepEqual(validateProgressLine(lines[0] ?? ""), []);
});

test("negative: a zero-byte write is reported rather than looping forever", () => {
  const dir = tempDir();
  const stderr = capture();
  let calls = 0;
  const seam: ProgressFs = {
    openSync: fs.openSync,
    closeSync: fs.closeSync,
    writeSync: () => {
      calls += 1;
      if (calls > 3) throw new Error("write retried after a zero-byte result");
      return 0;
    },
  };
  const sink = openProgress(
    path.join(dir, "p.jsonl"),
    context(dir, stderr),
    seam,
  );
  sink.emit(lineEvent(1));
  sink.close();
  assert.equal(calls, 1);
  assert.deepEqual(stderr.chunks, [
    "evals cycle: progress: short write: no bytes written\n",
  ]);
});

test("an event that cannot be serialized is reported once, never thrown", () => {
  const dir = tempDir();
  const file = path.join(dir, "p.jsonl");
  const stderr = capture();
  const sink = openProgress(file, context(dir, stderr));
  // A bigint serializes as an exact integer, so a cycle is what cannot.
  const cycle: Record<string, unknown> = {};
  cycle["self"] = cycle;
  const bad = {
    ...lineEvent(1),
    durationMs: cycle,
  } as unknown as ProgressEvent;
  assert.doesNotThrow(() => sink.emit(bad));
  sink.emit(lineEvent(2));
  sink.close();
  assert.equal(stderr.chunks.length, 1);
  assert.ok(stderr.chunks[0]?.startsWith("evals cycle: progress: "));
  assert.equal(fs.readFileSync(file, "utf8"), "");
});

test("a stderr writer that throws never escapes", () => {
  const dir = tempDir();
  const stderr = {
    write(): never {
      throw new Error("stderr closed");
    },
  };
  const sink = openProgress(
    path.join(dir, "missing", "p.jsonl"),
    context(dir, stderr),
  );
  assert.doesNotThrow(() => sink.emit(lineEvent(1)));
  assert.doesNotThrow(() => sink.close());
  const live = openProgress("-", context(dir, stderr));
  assert.doesNotThrow(() => live.emit(lineEvent(1)));
  assert.doesNotThrow(() => live.emit(lineEvent(2)));
});

test("target - reports a failing stderr write at most once", () => {
  const dir = tempDir();
  let reports = 0;
  const stderr = {
    write(chunk: string | Uint8Array): void {
      if (String(chunk).startsWith("evals cycle: progress: ")) {
        reports += 1;
        return;
      }
      throw new Error("pipe broken");
    },
  };
  const sink = openProgress("-", context(dir, stderr));
  for (let i = 0; i < 5; i += 1) sink.emit(lineEvent(i));
  assert.equal(reports, 1);
});

test("emit after close and a second close are silent no-ops", () => {
  const dir = tempDir();
  const file = path.join(dir, "p.jsonl");
  const stderr = capture();
  const closes: number[] = [];
  const seam: ProgressFs = {
    openSync: fs.openSync,
    writeSync: fs.writeSync,
    closeSync(fd) {
      closes.push(fd);
      fs.closeSync(fd);
    },
  };
  const sink = openProgress(file, context(dir, stderr), seam);
  sink.emit(lineEvent(1));
  sink.close();
  sink.emit(lineEvent(2));
  sink.close();
  assert.equal(closes.length, 1);
  assert.equal(fs.readFileSync(file, "utf8").split("\n").length, 2);
  assert.deepEqual(stderr.chunks, []);
});

test("close never closes a descriptor for target -", () => {
  const dir = tempDir();
  const calls: string[] = [];
  const seam: ProgressFs = {
    openSync: () => (calls.push("open"), 3),
    writeSync: () => (calls.push("write"), 0),
    closeSync: () => void calls.push("close"),
  };
  const stderr = capture();
  const sink = openProgress("-", context(dir, stderr), seam);
  sink.emit(lineEvent(1));
  sink.close();
  sink.emit(lineEvent(2));
  assert.deepEqual(calls, []);
  assert.equal(stderr.chunks.length, 1);
});

test("a close failure is reported once", () => {
  const dir = tempDir();
  const stderr = capture();
  const seam: ProgressFs = {
    openSync: fs.openSync,
    writeSync: fs.writeSync,
    closeSync(fd) {
      fs.closeSync(fd);
      throw new Error("EIO: i/o error, close");
    },
  };
  const sink = openProgress(
    path.join(dir, "p.jsonl"),
    context(dir, stderr),
    seam,
  );
  sink.close();
  sink.close();
  assert.deepEqual(stderr.chunks, [
    "evals cycle: progress: EIO: i/o error, close\n",
  ]);
});

test("a multi-line error message is reported as one stderr line", () => {
  const dir = tempDir();
  const stderr = capture();
  const seam: ProgressFs = {
    openSync() {
      throw new Error("first\r\nsecond\nthird");
    },
    writeSync: fs.writeSync,
    closeSync: fs.closeSync,
  };
  openProgress(path.join(dir, "p.jsonl"), context(dir, stderr), seam);
  assert.deepEqual(stderr.chunks, [
    "evals cycle: progress: first second third\n",
  ]);
});

test("the report carries the verb name", () => {
  const dir = tempDir();
  const stderr = capture();
  openProgress(path.join(dir, "no", "p"), {
    verb: "dispatch",
    cwd: dir,
    stderr,
  });
  assert.ok(stderr.chunks[0]?.startsWith("evals dispatch: progress: "));
});

test("a file is opened for append with mode 0600", () => {
  const dir = tempDir();
  const opens: unknown[][] = [];
  const seam: ProgressFs = {
    openSync(...args) {
      opens.push(args);
      return fs.openSync(...args);
    },
    writeSync: fs.writeSync,
    closeSync: fs.closeSync,
  };
  const sink = openProgress("p.jsonl", context(dir), seam);
  sink.close();
  assert.deepEqual(opens, [[path.join(dir, "p.jsonl"), "a", 0o600]]);
});

test(
  "a created file is mode 0600 and an existing one keeps its mode",
  { skip: win32 && "Windows ignores POSIX mode bits" },
  () => {
    const dir = tempDir();
    const created = path.join(dir, "new.jsonl");
    openProgress(created, context(dir)).close();
    assert.equal(fs.statSync(created).mode & 0o777, 0o600);
    const existing = path.join(dir, "old.jsonl");
    fs.writeFileSync(existing, "");
    fs.chmodSync(existing, 0o644);
    openProgress(existing, context(dir)).close();
    assert.equal(fs.statSync(existing).mode & 0o777, 0o644);
  },
);

/**
 * A stderr stream that fails as Node's does on a full device or a closed
 * pipe: `write` returns normally, the write's callback receives the error on
 * a later tick, and the stream then emits it once as an `error` event. Later
 * writes fail through their callback only, as on a destroyed stream.
 */
class FailingStream extends EventEmitter {
  readonly chunks: string[] = [];
  private broken = false;
  write(
    chunk: string | Uint8Array,
    done?: (error?: Error | null) => void,
  ): boolean {
    this.chunks.push(String(chunk));
    const first = !this.broken;
    this.broken = true;
    process.nextTick(() => {
      if (!first) {
        done?.(new Error("Cannot call write after a stream was destroyed"));
        return;
      }
      const error = new Error("ENOSPC: no space left on device, write");
      done?.(error);
      process.nextTick(() => this.emit("error", error));
    });
    return true;
  }
}

/** A stream whose writes all succeed, calling back as Node's do. */
class WorkingStream extends EventEmitter {
  readonly chunks: string[] = [];
  write(
    chunk: string | Uint8Array,
    done?: (error?: Error | null) => void,
  ): boolean {
    this.chunks.push(String(chunk));
    process.nextTick(() => done?.(null));
    return true;
  }
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("negative: target - stops after an asynchronous stderr error and reports once", async () => {
  const dir = tempDir();
  const stderr = new FailingStream();
  const sink = openProgress("-", context(dir, stderr));
  sink.emit(lineEvent(1));
  await settle();
  sink.emit(lineEvent(2));
  sink.emit(lineEvent(3));
  sink.close();
  await settle();
  assert.equal(stderr.chunks.length, 2);
  assert.deepEqual(validateProgressLine(stderr.chunks[0]!.slice(0, -1)), []);
  assert.equal(
    stderr.chunks[1],
    "evals cycle: progress: ENOSPC: no space left on device, write\n",
  );
  assert.equal(stderr.listenerCount("error"), 0);
});

test("negative: a file target's report to a failing stderr never raises", async () => {
  const dir = tempDir();
  const stderr = new FailingStream();
  const sink = openProgress(
    path.join(dir, "missing", "p.jsonl"),
    context(dir, stderr),
  );
  sink.emit(lineEvent(1));
  sink.close();
  await settle();
  assert.equal(stderr.chunks.length, 1);
  assert.ok(stderr.chunks[0]?.startsWith("evals cycle: progress: ENOENT"));
  assert.equal(stderr.listenerCount("error"), 0);
});

test("negative: a stderr error for the last line arrives after close and is consumed", async () => {
  const dir = tempDir();
  const stderr = new FailingStream();
  const sink = openProgress("-", context(dir, stderr));
  sink.emit(lineEvent(1));
  sink.close();
  await settle();
  assert.equal(stderr.chunks.length, 2);
  assert.equal(stderr.listenerCount("error"), 0);
});

test("negative: while stderr works the sink leaves its error events alone", async () => {
  const dir = tempDir();
  const stderr = new WorkingStream();
  for (let i = 0; i < 20; i += 1) {
    const sink = openProgress("-", context(dir, stderr));
    sink.emit(lineEvent(i));
    sink.close();
  }
  await settle();
  assert.equal(stderr.chunks.length, 20);
  for (const chunk of stderr.chunks) {
    assert.deepEqual(validateProgressLine(chunk.slice(0, -1)), []);
  }
  // The verb's own failing write must still end the process as it does
  // without the stream, so nothing may be listening for it.
  assert.equal(stderr.listenerCount("error"), 0);
});

test("negative: a sink on a stream that already failed adds at most one listener", async () => {
  const dir = tempDir();
  const stderr = new FailingStream();
  stderr.once("error", () => {});
  stderr.write("earlier output\n");
  await settle();
  const sink = openProgress("-", context(dir, stderr));
  sink.emit(lineEvent(1));
  await settle();
  sink.emit(lineEvent(2));
  sink.close();
  await settle();
  assert.equal(stderr.chunks.length, 3);
  assert.equal(
    stderr.chunks[2],
    "evals cycle: progress: Cannot call write after a stream was destroyed\n",
  );
  assert.equal(stderr.listenerCount("error"), 1);
});
