import assert from "node:assert/strict";
import { test } from "node:test";
import { validateInboundFrame } from "./windows-containment-json.ts";

test("negative: raw inbound duplicate op keys are rejected before parse", () => {
  for (const payload of [
    '{"op":"ordinary","op":"registered"}',
    '{"op":"registered","op":"ordinary"}',
    '{"op":"ordinary","OP":"registered"}',
    '{"OP":"registered","op":"ordinary"}',
    '{"op":"ordinary","\\u006fp":"registered"}',
  ])
    assert.throws(
      () => validateInboundFrame(`{"kind":"data","payload":${payload}}`),
      { code: "INVALID_JSON" },
    );
  assert.doesNotThrow(() =>
    validateInboundFrame(
      '{"kind":"data","payload":{"op":"ordinary","value":1,"value":2}}',
    ),
  );
  assert.doesNotThrow(() =>
    validateInboundFrame(
      '{"kind":"data","payload":{"op":"ordinary","nested":{"op":"registered","OP":"ordinary"}}}',
    ),
  );
});
