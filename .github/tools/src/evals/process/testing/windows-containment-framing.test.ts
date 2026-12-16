import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ContainmentFrameError,
  ContainmentFrames,
} from "./windows-containment-framing.ts";

const bytes = (value: string) => Buffer.from(value);
const ready = '{"kind":"ready","version":1}\n';
const code = (expected: string) => (error: unknown) =>
  error instanceof ContainmentFrameError && error.code === expected;

test("fragmented UTF-8 and coalesced frames remain ordered", () => {
  const parser = new ContainmentFrames();
  const input = bytes(
    `${ready}{"kind":"data","payload":"é"}\n{"kind":"data","payload":2}\n`,
  );
  const split = input.indexOf(0xc3) + 1;
  parser.push(input.subarray(0, split));
  parser.push(input.subarray(split));
  assert.deepEqual(parser.take(), { kind: "ready" });
  assert.deepEqual(parser.take(), { kind: "data", payload: "é" });
  assert.deepEqual(parser.take(), { kind: "data", payload: 2 });
});

test("negative: frame limit includes CR and accepts its exact boundary", () => {
  const parser = new ContainmentFrames();
  parser.push(bytes(ready));
  parser.take();
  const base = JSON.stringify({ kind: "data", payload: "" });
  const frame = JSON.stringify({
    kind: "data",
    payload: "x".repeat(65_536 - Buffer.byteLength(base)),
  });
  parser.push(bytes(`${frame}\n`));
  assert.equal(
    (parser.take() as { payload: string }).payload.length,
    65_536 - Buffer.byteLength(base),
  );
  assert.throws(
    () => parser.push(bytes(`${frame}\r\n`)),
    code("FRAME_TOO_LARGE"),
  );
});

test("negative: malformed frame categories are distinct and sanitized", () => {
  for (const [input, expected] of [
    [Buffer.from([0xff, 10]), "INVALID_UTF8"],
    [bytes("fixture-data\n"), "INVALID_JSON"],
    [bytes("\ufeff{}\n"), "INVALID_JSON"],
    [bytes('{"kind":"unknown"}\n'), "UNEXPECTED_ENVELOPE"],
    [bytes('{"kind":"ready","version":2}\n'), "UNEXPECTED_ENVELOPE"],
    [bytes('{"kind":"data","payload":1}\n'), "UNEXPECTED_ENVELOPE"],
  ] as const) {
    const parser = new ContainmentFrames();
    assert.throws(
      () => parser.push(input),
      (error) => {
        assert.ok(code(expected)(error));
        assert.ok(error instanceof Error);
        assert.equal(error.message.includes("fixture-data"), false);
        return true;
      },
    );
  }
});

test("negative: duplicate readiness, partial EOF, closed channel and queue overflow fail", () => {
  const duplicate = new ContainmentFrames();
  duplicate.push(bytes(ready));
  assert.throws(
    () => duplicate.push(bytes(ready)),
    code("UNEXPECTED_ENVELOPE"),
  );
  const partial = new ContainmentFrames();
  partial.push(bytes('{"kind":'));
  assert.throws(() => partial.end(), code("TRUNCATED_FRAME"));
  const ended = new ContainmentFrames();
  ended.end();
  assert.throws(() => ended.take(), code("CHANNEL_CLOSED"));
  const full = new ContainmentFrames();
  full.push(bytes(ready));
  full.push(bytes('{"kind":"data","payload":1}\n'.repeat(31)));
  assert.throws(
    () => full.push(bytes('{"kind":"data","payload":2}\n')),
    code("QUEUE_OVERFLOW"),
  );
});
