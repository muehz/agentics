import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDarwinZombieGroup } from "./darwin-zombies.ts";

test("Darwin parser follows Go whitespace rather than JavaScript trim/fields", () => {
  assert.doesNotThrow(() =>
    parseDarwinZombieGroup("\u0085101\u0085101\u0085Z\u0085", 101),
  );
  assert.throws(
    () => parseDarwinZombieGroup("\ufeff101 101 Z", 101),
    /process ID/,
  );
  assert.doesNotThrow(() =>
    parseDarwinZombieGroup("2147483647 2147483647 Z", 2147483647),
  );
});
