import assert from "node:assert/strict";
import * as path from "node:path";
import test from "node:test";

import { runEnd } from "./events.ts";
import {
  digestDirectories,
  openProgressOutside,
  overlapMessage,
  overlapsOutput,
} from "./outside.ts";
import { noopSink, type ProgressSink } from "./sink.ts";

const posix = path.posix;
const win32 = path.win32;

test("negative: a target inside the directory overlaps it", () => {
  assert.equal(overlapsOutput("out/p.jsonl", "/w", "/w/out", posix), true);
  assert.equal(overlapsOutput("/w/out/a/b.jsonl", "/x", "/w/out", posix), true);
  assert.equal(overlapsOutput("/w/out/..p", "/x", "/w/out", posix), true);
});

test("negative: the directory itself and its parents overlap it", () => {
  assert.equal(overlapsOutput("/w/out", "/x", "/w/out", posix), true);
  assert.equal(overlapsOutput("/w/out/", "/x", "/w/out", posix), true);
  assert.equal(overlapsOutput("/w", "/x", "/w/out/a", posix), true);
  assert.equal(overlapsOutput("..", "/w/out/a", "/w/out/a", posix), true);
});

test("a sibling, a shared prefix, and a relative directory do not overlap", () => {
  assert.equal(overlapsOutput("/w/out2/p", "/x", "/w/out", posix), false);
  assert.equal(overlapsOutput("/w/p.jsonl", "/x", "/w/out", posix), false);
  assert.equal(overlapsOutput("../p.jsonl", "/w/out", "/w/out", posix), false);
  assert.equal(overlapsOutput("p.jsonl", "/w", "out", posix), false);
  assert.equal(overlapsOutput("out/p.jsonl", "/w", "out", posix), true);
});

test("negative: win32 paths compare without case and with either separator", () => {
  assert.equal(
    overlapsOutput("c:/OUT/p.jsonl", "D:\\w", "C:\\Out", win32),
    true,
  );
  assert.equal(overlapsOutput("C:\\Out", "D:\\w", "c:\\out", win32), true);
  assert.equal(overlapsOutput("D:\\Out\\p", "D:\\w", "C:\\Out", win32), false);
});

test("stderr and an unset target never overlap", () => {
  assert.equal(overlapsOutput("-", "/w", "/w", posix), false);
  assert.equal(overlapsOutput("", "/w", "/w", posix), false);
  assert.equal(overlapsOutput("/w/p", "/w", "", posix), false);
});

function capture() {
  const chunks: string[] = [];
  return {
    chunks,
    write(chunk: string | Uint8Array) {
      chunks.push(String(chunk));
    },
  };
}

test("negative: an overlapping target is not opened and is reported once", () => {
  const stderr = capture();
  let opened = 0;
  const cwd = path.resolve("w");
  const sink = openProgressOutside(
    "out/progress.jsonl",
    { verb: "queue", cwd, stderr },
    [path.join(cwd, "other"), path.join(cwd, "out")],
    () => {
      opened++;
      return noopSink;
    },
  );
  sink.emit(runEnd({ outcome: "ok", durationMs: 0, exit: 0 }));
  sink.close();
  assert.equal(opened, 0);
  assert.equal(sink, noopSink);
  assert.deepEqual(stderr.chunks, [
    "evals queue: progress: file is one of the run's directories, inside one, or above one\n",
  ]);
  assert.equal(
    overlapMessage,
    "file is one of the run's directories, inside one, or above one",
  );
});

test("a target outside every directory opens as it did", () => {
  const stderr = capture();
  const cwd = path.resolve("w");
  const opened: unknown[][] = [];
  const real: ProgressSink = { emit() {}, close() {} };
  const context = { verb: "cycle", cwd, stderr };
  const sink = openProgressOutside(
    "progress.jsonl",
    context,
    [path.join(cwd, "out")],
    (target, given) => {
      opened.push([target, given]);
      return real;
    },
  );
  assert.equal(sink, real);
  assert.deepEqual(opened, [["progress.jsonl", context]]);
  assert.deepEqual(stderr.chunks, []);
});

test("a report that cannot be written does not throw", () => {
  const cwd = path.resolve("w");
  const sink = openProgressOutside(
    path.join(cwd, "out"),
    {
      verb: "cycle",
      cwd,
      stderr: {
        write() {
          throw new Error("closed");
        },
      },
    },
    [path.join(cwd, "out")],
  );
  assert.equal(sink, noopSink);
});

test("the digest directories are the walked entries of the skill digest", () => {
  assert.deepEqual(
    digestDirectories(path.join("r"), [
      "skills/alpha/references",
      "evals/fixtures/alpha",
    ]),
    [
      path.join("r", "skills", "alpha", "references"),
      path.join("r", "evals", "fixtures", "alpha"),
    ],
  );
});
