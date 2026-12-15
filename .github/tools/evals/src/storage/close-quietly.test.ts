import assert from "node:assert/strict";
import test from "node:test";
import { closeQuietly } from "./close-quietly.ts";
import type { Root } from "./root.ts";

const rootClosing = (close: () => Promise<void>): Root =>
  ({ close }) as unknown as Root;

test("closeQuietly closes the root once", async () => {
  let closed = 0;
  await closeQuietly(
    rootClosing(async () => {
      closed++;
    }),
  );
  assert.equal(closed, 1);
});

test("negative: closeQuietly discards a close failure", async () => {
  await assert.doesNotReject(
    closeQuietly(
      rootClosing(async () => {
        throw new Error("close failed");
      }),
    ),
  );
});
