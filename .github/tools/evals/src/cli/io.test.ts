import assert from "node:assert/strict";
import { test } from "node:test";
import { processIo } from "./io.ts";
import { fakeIo } from "./testing/fake-io.ts";

test("fakeIo records mixed writes in order and separately", () => {
  const io = fakeIo({ cwd: "/repo", env: { KEY: "value" } });
  io.stdout.write("one");
  io.stdout.write(new Uint8Array([0x20, 0x74, 0x77, 0x6f]));
  io.stderr.write(new Uint8Array([0xc3]));
  io.stderr.write(new Uint8Array([0xa9]));
  assert.deepEqual(io.stdoutBytes, Buffer.from("one two"));
  assert.equal(io.stdoutText, "one two");
  assert.deepEqual(io.stderrBytes, Buffer.from("é"));
  assert.equal(io.stderrText, "é");
  assert.equal(io.cwd, "/repo");
  assert.equal(io.env.KEY, "value");
});

test("processIo wires the process and aborts on SIGINT", () => {
  const before = new Set(process.listeners("SIGINT"));
  const io = processIo();
  const added = process
    .listeners("SIGINT")
    .filter((listener) => !before.has(listener));
  try {
    assert.equal(added.length, 1);
    assert.equal(io.cwd, process.cwd());
    assert.equal(io.env, process.env);
    assert.equal(io.signal.aborted, false);
    process.emit("SIGINT", "SIGINT");
    assert.equal(io.signal.aborted, true);
  } finally {
    for (const listener of added) process.removeListener("SIGINT", listener);
  }
});

test("negative: processIo aborts on SIGINT with the cause Go's signal context carries", () => {
  const before = new Set(process.listeners("SIGINT"));
  const io = processIo();
  const added = process
    .listeners("SIGINT")
    .filter((listener) => !before.has(listener));
  try {
    process.emit("SIGINT", "SIGINT");
    assert.ok(io.signal.reason instanceof Error);
    assert.equal(io.signal.reason.message, "interrupt signal received");
  } finally {
    for (const listener of added) process.removeListener("SIGINT", listener);
  }
});
