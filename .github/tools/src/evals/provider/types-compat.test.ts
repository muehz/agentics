import assert from "node:assert/strict";
import test from "node:test";
import type { ProviderResult } from "./types.ts";

test("negative: provider results retain named redaction counts", () => {
  const result = {
    stdoutPath: "stdout",
    stderrPath: "stderr",
    exitCode: 0,
    cancelled: false,
    durationMs: 1,
    redactions: [{ name: "FAKE_CREDENTIAL", count: 2 }],
    errors: [],
  } satisfies ProviderResult;
  assert.deepEqual(result.redactions, [{ name: "FAKE_CREDENTIAL", count: 2 }]);
});
