import assert from "node:assert/strict";
import test from "node:test";
import { sendWithRetry } from "../src/client.mjs";

test("sendWithRetry retries until a call succeeds", async () => {
  let calls = 0;
  const result = await sendWithRetry(async () => {
    calls++;
    if (calls < 2) throw new Error("transient");
    return "ok";
  });
  assert.equal(result, "ok");
  assert.equal(calls, 2);
});
