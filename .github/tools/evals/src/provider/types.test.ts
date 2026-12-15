import assert from "node:assert/strict";
import test from "node:test";

import { classifyFailure, ProviderTransportError } from "./types.ts";

test("classifies the provider's own deadline as timeout", () => {
  assert.deepEqual(classifyFailure({ timedOut: true, cancelled: false }), {
    failure: "timeout",
    cancelled: false,
  });
});

test("parent cancellation wins over a simultaneous provider timeout", () => {
  assert.deepEqual(classifyFailure({ timedOut: true, cancelled: true }), {
    failure: undefined,
    cancelled: true,
  });
});

test("classifies launch errors and nonzero exits as process failures", () => {
  assert.equal(
    classifyFailure({ timedOut: false, cancelled: false, exitCode: 3 }).failure,
    "process",
  );
  assert.equal(
    classifyFailure({
      timedOut: false,
      cancelled: false,
      launchError: new Error("spawn failed"),
    }).failure,
    "process",
  );
});

test("leaves a successful zero exit unclassified", () => {
  assert.deepEqual(
    classifyFailure({ timedOut: false, cancelled: false, exitCode: 0 }),
    {
      failure: undefined,
      cancelled: false,
    },
  );
});

test("negative: a null launch error remains a successful result", () => {
  assert.deepEqual(
    classifyFailure({
      timedOut: false,
      cancelled: false,
      launchError: null,
      exitCode: 0,
    }),
    { failure: undefined, cancelled: false },
  );
});

test("marks unparsable provider output as a transport error", () => {
  const error = new ProviderTransportError("x");

  assert.equal(error.failure, "transport");
  assert.equal(error.message, "x");
  assert.ok(error instanceof Error);
});
