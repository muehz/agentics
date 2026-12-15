import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseContainmentJson,
  serializeOwnJson,
} from "./windows-containment-json.ts";

const rejected = (code: string) => (error: unknown) =>
  error instanceof Error && "code" in error && error.code === code;

test("negative: duplicate decoded top-level op keys are refused", () => {
  for (const text of [
    '{"op":"ordinary","op":"registered"}',
    '{"op":"ordinary","OP":"registered"}',
    '{"op":"ordinary","\\u006fp":"registered"}',
  ])
    assert.throws(
      () => parseContainmentJson(text, true),
      rejected("INVALID_JSON"),
    );
  assert.equal(
    parseContainmentJson('{"op":"ordinary","nested":{"op":1,"OP":2}}', true)
      .text,
    '{"op":"ordinary","nested":{"op":1,"OP":2}}',
  );
});

test("negative: non-string inputs and reserved operations fail without property access", () => {
  let reads = 0;
  const proxy = new Proxy(
    {},
    {
      get() {
        reads++;
        throw Error("getter");
      },
      ownKeys() {
        reads++;
        throw Error("keys");
      },
    },
  );
  assert.throws(
    () => parseContainmentJson(proxy, true),
    rejected("INVALID_JSON"),
  );
  assert.equal(reads, 0);
  for (const operation of ["register", "REGISTERED", "ReAdY"])
    assert.throws(
      () => parseContainmentJson(`{"op":"${operation}"}`, true),
      rejected("CAPABILITY_UNAVAILABLE"),
    );
  assert.doesNotThrow(() =>
    parseContainmentJson('{"op":{"value":"registered"}}', true),
  );
});

test("negative: canonical expansion, depth and node counts are bounded", () => {
  const expanded =
    '{"op":"ordinary","values":[' + Array(8000).fill("1e-6").join(",") + "]}";
  assert.ok(Buffer.byteLength(expanded) < 65_536);
  assert.throws(
    () => parseContainmentJson(expanded, true),
    rejected("FRAME_TOO_LARGE"),
  );
  assert.throws(
    () => parseContainmentJson("[".repeat(65) + "0" + "]".repeat(65), false),
    rejected("INVALID_JSON"),
  );
  assert.throws(
    () =>
      parseContainmentJson(
        "[" + Array(10_000).fill("0").join(",") + "]",
        false,
      ),
    rejected("INVALID_JSON"),
  );
});

test("negative: non-finite parsed numbers fail rather than changing value", () => {
  assert.equal(parseContainmentJson("1e308", false).value, 1e308);
  for (const text of ["1e400", "-1e400"])
    assert.throws(
      () => parseContainmentJson(text, false),
      rejected("INVALID_JSON"),
    );
  for (const value of [Infinity, -Infinity])
    assert.throws(() => serializeOwnJson(value), rejected("INVALID_JSON"));
});

test("inherited toJSON getters are not invoked and result is deeply frozen", () => {
  let reads = 0;
  const objectDescriptor = Object.getOwnPropertyDescriptor(
    Object.prototype,
    "toJSON",
  );
  const arrayDescriptor = Object.getOwnPropertyDescriptor(
    Array.prototype,
    "toJSON",
  );
  try {
    Object.defineProperty(Object.prototype, "toJSON", {
      configurable: true,
      get() {
        reads++;
        throw Error("getter");
      },
    });
    Object.defineProperty(Array.prototype, "toJSON", {
      configurable: true,
      get() {
        reads++;
        throw Error("getter");
      },
    });
    const parsed = parseContainmentJson(
      '{"op":"ordinary","__proto__":{"owned":true},"nested":[1,{"value":"ok"}]}',
      true,
    );
    const value = parsed.value as {
      __proto__: { owned: boolean };
      nested: unknown[];
    };
    assert.equal(Object.hasOwn(value, "__proto__"), true);
    assert.equal(value.__proto__.owned, true);
    assert.equal(Object.isFrozen(value), true);
    assert.equal(Object.isFrozen(value.nested), true);
    assert.equal(Object.isFrozen(value.nested[1]), true);
    assert.equal(serializeOwnJson(value), parsed.text);
    assert.equal(reads, 0);
  } finally {
    if (objectDescriptor)
      Object.defineProperty(Object.prototype, "toJSON", objectDescriptor);
    else delete (Object.prototype as { toJSON?: unknown }).toJSON;
    if (arrayDescriptor)
      Object.defineProperty(Array.prototype, "toJSON", arrayDescriptor);
    else delete (Array.prototype as { toJSON?: unknown }).toJSON;
  }
});
