import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

const fake = () => `fake-${randomBytes(18).toString("hex")}`;
const subject = async () => (await import("./mask.ts")).maskEnv;

for (const name of [
  "ANTHROPIC_API_KEY",
  "xKeYsuffix",
  "GH_TOKEN",
  "github_token",
  "prefixToKeNsuffix",
  "MY_SECRET",
  "prefixSeCrEtsuffix",
  "DB_PASSWORD",
  "prefixPaSsWoRdsuffix",
]) {
  test(`negative: mask credential value for ${name}`, async () => {
    const secret = fake();
    const maskEnv = await subject();
    const result = maskEnv({ [name]: secret, PATH: "/bin" });
    assert.equal(result[name], "[MASKED]", `${name} must be masked`);
    assert.equal(result.PATH, "/bin");
    assert.equal(JSON.stringify(result).includes(secret), false, name);
  });
}

test("preserves unrelated names and values without mutating input", async () => {
  const secret = fake();
  const input = { PATH: "/bin", SIMPLE: "ordinary", MIXED: secret };
  const maskEnv = await subject();
  const result = maskEnv(input);
  assert.notEqual(result, input);
  assert.deepEqual(result, input);
  result.PATH = "/changed";
  assert.equal(input.PATH, "/bin");
});

test("negative: input remains unchanged while every credential is masked", async () => {
  const input = {
    API_KEY: fake(),
    ACCESS_TOKEN: fake(),
    CLIENT_SECRET: fake(),
    DB_PASSWORD: fake(),
    PATH: "/bin",
  };
  const original = { ...input };
  const maskEnv = await subject();
  const result = maskEnv(input);
  assert.deepEqual(input, original);
  assert.deepEqual(result, {
    API_KEY: "[MASKED]",
    ACCESS_TOKEN: "[MASKED]",
    CLIENT_SECRET: "[MASKED]",
    DB_PASSWORD: "[MASKED]",
    PATH: "/bin",
  });
  for (const [name, value] of Object.entries(original)) {
    if (name !== "PATH")
      assert.equal(JSON.stringify(result).includes(value), false, name);
  }
});

test("preserves an own enumerable __proto__ data property", async () => {
  const input = Object.fromEntries([
    ["__proto__", "literal-value"],
    ["TOKEN", fake()],
  ]);
  const maskEnv = await subject();
  const result = maskEnv(input);
  assert.equal(Object.hasOwn(result, "__proto__"), true);
  assert.equal(
    Object.getOwnPropertyDescriptor(result, "__proto__")?.value,
    "literal-value",
  );
  assert.equal(result.TOKEN, "[MASKED]");
  assert.equal(Object.getPrototypeOf(input), Object.prototype);
});
