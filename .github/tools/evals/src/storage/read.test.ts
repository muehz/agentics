import { strict as assert } from "node:assert";
import { test } from "node:test";
import { readBounded, readOpenedFileBounded, readFileBounded } from "./read.ts";
import { FilesystemError, isNotExist } from "../platform/fs-error.ts";

function reader(data: string, failure?: Error) {
  let offset = 0;
  const source = Buffer.from(data);
  return {
    get consumed() {
      return offset;
    },
    async read(buffer: Buffer, start: number, length: number, _position: null) {
      if (offset === source.length && failure) throw failure;
      const bytesRead = Math.min(length, source.length - offset, 3);
      source.copy(buffer, start, offset, offset + bytesRead);
      offset += bytesRead;
      return { bytesRead };
    },
  };
}

test("reads empty and exact-limit inputs", async () => {
  assert.equal((await readBounded(reader(""), 8)).length, 0);
  assert.equal(
    (await readBounded(reader("12345678"), 8)).toString(),
    "12345678",
  );
});

test("negative: oversized input has no returned prefix and consumes only limit plus one", async () => {
  const input = reader("123456789more");
  let result: Buffer | undefined;
  await assert.rejects(
    async () => {
      result = await readBounded(input, 8);
    },
    { message: "input exceeds 8-byte limit" },
  );
  assert.equal(result, undefined);
  assert.equal(input.consumed, 9);
});

test("negative: prefix then read failure preserves its cause and returns no data", async () => {
  const failure = new Error("reader failed");
  let result: Buffer | undefined;
  await assert.rejects(
    async () => {
      result = await readBounded(reader("prefix", failure), 8);
    },
    (error) => error === failure,
  );
  assert.equal(result, undefined);
});

test("opened reads close exactly once after success", async () => {
  let closes = 0;
  const handle = {
    ...reader("12345678"),
    async close() {
      closes++;
    },
  };
  assert.equal(
    (await readOpenedFileBounded(handle, "input", 8)).toString(),
    "12345678",
  );
  assert.equal(closes, 1);
});

test("negative: read and close failures return no data and join in operation order", async () => {
  for (const readFailure of [
    undefined,
    new FilesystemError("read", "source", "not-exist", "gone"),
  ]) {
    const closeFailure = new Error("close failed");
    let closes = 0;
    let result: Buffer | undefined;
    const handle = {
      ...reader("prefix", readFailure),
      async close() {
        closes++;
        throw closeFailure;
      },
    };
    await assert.rejects(
      async () => {
        result = await readOpenedFileBounded(handle, "input", 8);
      },
      (error: unknown) => {
        assert.ok(error instanceof Error);
        if (readFailure) {
          assert.ok(error instanceof AggregateError);
          assert.equal(
            error.message,
            "read input: read source: gone\nclose input: close failed",
          );
          assert.equal(error.errors[0].cause, readFailure);
          assert.equal(error.errors[1].cause, closeFailure);
          assert.equal(isNotExist(error), true);
        } else {
          assert.equal(error.message, "close input: close failed");
          assert.equal(error.cause, closeFailure);
          assert.equal(isNotExist(error), false);
        }
        return true;
      },
    );
    assert.equal(result, undefined);
    assert.equal(closes, 1);
  }
});

test("negative: oversized opened file closes once with the read label", async () => {
  let closes = 0;
  await assert.rejects(
    readOpenedFileBounded(
      {
        ...reader("123456789"),
        async close() {
          closes++;
        },
      },
      "input",
      8,
    ),
    { message: "read input: input exceeds 8-byte limit" },
  );
  assert.equal(closes, 1);
});

test("rooted reads open once and never close the caller's root", async () => {
  let opens = 0;
  let closes = 0;
  const root = {
    async open(name: string) {
      assert.equal(name, "input");
      opens++;
      return {
        ...reader("data"),
        async close() {
          closes++;
        },
      };
    },
    async close() {
      assert.fail("root belongs to caller");
    },
  };
  assert.equal((await readFileBounded(root, "input", 8)).toString(), "data");
  assert.equal(opens, 1);
  assert.equal(closes, 1);
});

test("negative: open errors preserve openat wrapper and identity", async () => {
  const original = new FilesystemError("openat", "input", "not-exist", "gone");
  await assert.rejects(
    readFileBounded(
      {
        async open() {
          throw original;
        },
      },
      "input",
      8,
    ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "open input: openat input: gone");
      assert.equal(error.cause, original);
      assert.equal(isNotExist(error), true);
      return true;
    },
  );
});
