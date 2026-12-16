import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import {
  encodeHookPath,
  requireHookReview,
  verifyHookProfile,
  workspaceHookDefinition,
} from "./hook-profile.ts";

const bridge = join(import.meta.dirname, "hook-bridge.ts");
const command = '"' + process.execPath + '" "' + bridge + '"';
const definition =
  '{"hooks":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":' +
  JSON.stringify(command) +
  ',"timeout":25}]}]}}';
const identity = { key: "opaque/Ω/1", trustedHash: "provider:v1/opaque" };
const binary = Buffer.from([0, 1, 255]);

function digest(bytes: Uint8Array | string) {
  return createHash("sha256").update(bytes).digest("hex");
}

function inputs(
  review = Buffer.from(JSON.stringify(identity)),
  overrides: Record<string, unknown> = {},
) {
  const config = Buffer.from(
    JSON.stringify({
      version: 1,
      provider: "codex",
      platform: "win32",
      event: "PreToolUse",
      matcher: "*",
      binarySha256: digest(binary),
      definitionSha256: digest(definition),
      reviewSha256: digest(review),
      ...overrides,
    }),
  );
  return {
    config,
    configSha256: digest(config),
    review,
    binary,
    platform: "win32" as const,
  };
}

test("a matching operator profile pins one immutable synchronous 25-second registration", () => {
  const profile = verifyHookProfile(inputs());
  assert.ok(profile, "expected an accepted profile");
  assert.equal(profile.definition, definition);
  assert.equal(workspaceHookDefinition(), definition);
  assert.deepEqual(profile.review, identity);
  assert.ok(Object.isFrozen(profile));
  assert.ok(Object.isFrozen(profile.review));
});

test("hook.json must be bounded, strict and exactly match the host and fixed metadata", () => {
  const input = inputs();
  const error = { message: "invalid workspace hook configuration" };
  for (const overrides of [
    { version: "1" },
    { version: 2 },
    { version: { text: "1" } },
    { provider: "other" },
    { platform: "darwin" },
    { event: "PostToolUse" },
    { matcher: "Bash" },
    { matcher: undefined },
    { matcher: ["*"] },
    { command: "PRIVATE_COMMAND" },
    { timeout: 1 },
    { async: true },
    { extra: "PRIVATE_FIELD" },
  ]) {
    assert.throws(() => verifyHookProfile(inputs(undefined, overrides)), error);
  }
  const raw = input.config.toString();
  const padded = raw.padEnd(16 * 1024);
  for (const config of [
    Buffer.alloc(0),
    Buffer.from("null"),
    Buffer.from("[]"),
    Buffer.from(raw.replace('"version":1', '"version":1.0')),
    Buffer.from('{"version":1,' + raw.slice(1)),
    Buffer.from(raw + "{}"),
    Buffer.from(padded + " "),
    Buffer.from("\ufeff" + raw),
    Buffer.concat([Buffer.from([255]), input.config]),
  ]) {
    assert.throws(
      () =>
        verifyHookProfile({ ...input, config, configSha256: digest(config) }),
      error,
    );
  }
  assert.throws(
    () =>
      verifyHookProfile({
        ...inputs(undefined, { platform: "linux" }),
        platform: "linux",
      }),
    error,
  );
  assert.equal(
    verifyHookProfile({
      ...input,
      config: Buffer.from(padded),
      configSha256: digest(padded),
    }).platform,
    "win32",
  );
  assert.equal(
    verifyHookProfile({
      ...inputs(undefined, { platform: "darwin" }),
      platform: "darwin",
    }).platform,
    "darwin",
  );
});

test("review.json accepts only two opaque identities from strict bounded UTF-8 JSON", () => {
  const raw = JSON.stringify(identity);
  const padded = raw.padEnd(raw.length + 16 * 1024 - Buffer.byteLength(raw));
  for (const review of [
    Buffer.alloc(0),
    Buffer.from("null"),
    Buffer.from("[]"),
    Buffer.from(raw + "{}"),
    Buffer.from(padded + " "),
    Buffer.from("\ufeff" + raw),
    Buffer.from('{"k\\u0065y":"PRIVATE_KEY",' + raw.slice(1)),
    Buffer.from('{"trust":true,' + raw.slice(1)),
    Buffer.from(raw.replace("opaque", "\\ud800")),
    Buffer.concat([
      Buffer.from('{"key":"'),
      Buffer.from([255]),
      Buffer.from('","trustedHash":"x"}'),
    ]),
    ...[
      { key: null },
      { key: 1 },
      { trustedHash: [] },
      { key: "" },
      { trustedHash: "  " },
      { key: undefined },
      { trustedHash: undefined },
    ].map((overrides) =>
      Buffer.from(JSON.stringify({ ...identity, ...overrides })),
    ),
  ]) {
    assert.throws(() => verifyHookProfile(inputs(review)), {
      message: "invalid workspace hook review",
    });
  }
  assert.deepEqual(
    verifyHookProfile(inputs(Buffer.from(padded))).review,
    identity,
  );
});

test("all pins must be lowercase SHA-256 of the exact input bytes", () => {
  const input = inputs();
  for (const configSha256 of [
    input.configSha256.toUpperCase(),
    "",
    "0".repeat(64),
  ]) {
    assert.throws(() => verifyHookProfile({ ...input, configSha256 }), {
      message: "invalid workspace hook configuration",
    });
  }
  assert.throws(
    () =>
      verifyHookProfile({
        ...input,
        config: Buffer.concat([input.config, Buffer.from("\n")]),
      }),
    { message: "invalid workspace hook configuration" },
  );
  for (const [name, pin, reason] of [
    ["binarySha256", digest(binary), "binary"],
    ["reviewSha256", digest(input.review), "review"],
    ["definitionSha256", digest(definition), "definition"],
  ] as const) {
    for (const invalid of [pin.toUpperCase(), null, "a".repeat(64)]) {
      assert.throws(
        () => verifyHookProfile(inputs(undefined, { [name]: invalid })),
        { message: "invalid workspace hook " + reason },
      );
    }
  }
  assert.throws(
    () =>
      verifyHookProfile({
        ...input,
        review: Buffer.concat([input.review, Buffer.from(" ")]),
      }),
    { message: "invalid workspace hook review" },
  );
  assert.throws(
    () => verifyHookProfile({ ...input, binary: Buffer.from([0, 1, 254]) }),
    { message: "invalid workspace hook binary" },
  );
  const empty = Buffer.alloc(0);
  assert.throws(
    () =>
      verifyHookProfile({
        ...inputs(undefined, { binarySha256: digest(empty) }),
        binary: empty,
      }),
    { message: "invalid workspace hook binary" },
  );
  const profile = verifyHookProfile(input);
  assert.equal(profile.binarySha256, digest(binary));
  assert.equal(profile.definitionSha256, digest(definition));
  assert.equal(profile.reviewSha256, digest(input.review));
});

test("matching pins still require an exact independently discovered review on every check", () => {
  const profile = verifyHookProfile(inputs());
  requireHookReview(profile, { ...identity });
  for (const changed of [
    { ...identity, key: "PRIVATE_OTHER" },
    { ...identity, trustedHash: identity.trustedHash.toUpperCase() },
    { ...identity, key: identity.key + " " },
    null,
    undefined,
  ]) {
    assert.throws(() => requireHookReview(profile, changed), {
      message: "invalid workspace hook review",
    });
  }
});

test("command paths allow spaces and reject relative, network and shell syntax", () => {
  const path = join(import.meta.dirname, "Program Files", "node");
  assert.equal(encodeHookPath(path), '"' + path + '"');
  for (const invalid of [
    "node",
    "../node",
    "C:node",
    "//host/share/node",
    "\\\\host\\share\\node",
    path + ":stream",
    path + "\\",
    path + "/",
    ...[
      '"',
      "'",
      "$",
      "%",
      "!",
      "&",
      "|",
      "^",
      "<",
      ">",
      ";",
      "(",
      ")",
      String.fromCharCode(96),
      "\r",
      "\n",
      "\0",
    ].map((c) => path + c + "PRIVATE_PATH"),
  ]) {
    assert.throws(() => encodeHookPath(invalid), {
      message: "invalid workspace hook definition",
    });
  }
});
