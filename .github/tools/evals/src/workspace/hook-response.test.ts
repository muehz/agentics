import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeHookResponse } from "./hook-response.ts";

const clean = { exitCode: 0, stderr: Buffer.alloc(0) };
const denial = {
  hookEventName: "PreToolUse",
  permissionDecision: "deny",
};
const blocked = JSON.stringify({
  hookSpecificOutput: {
    ...denial,
    permissionDecisionReason: "Blocked by workspace hook.",
  },
});
const fault = { outcome: "error", reply: blocked };

test("exit zero distinguishes no objection from a sanitized PreToolUse denial", () => {
  assert.deepEqual(
    decodeHookResponse({ ...clean, stdout: Buffer.from(" { }\r\n") }),
    { outcome: "no_objection", reply: "{}" },
  );
  for (const permissionDecisionReason of [undefined, "SECRET 🚫"]) {
    const stdout = Buffer.from(
      JSON.stringify({
        hookSpecificOutput: { ...denial, permissionDecisionReason },
      }),
    );
    assert.deepEqual(decodeHookResponse({ ...clean, stdout }), {
      outcome: "deny",
      reply: blocked,
    });
  }
});

test("stderr or an unsuccessful exit invalidates either response", () => {
  for (const stdout of [
    Buffer.from("{}"),
    Buffer.from(JSON.stringify({ hookSpecificOutput: denial })),
  ]) {
    for (const result of [
      { ...clean, stderr: Buffer.from("SECRET") },
      { ...clean, stderr: Buffer.from("\n") },
      { ...clean, exitCode: 2 },
      { ...clean, exitCode: null },
    ]) {
      assert.deepEqual(decodeHookResponse({ ...result, stdout }), fault);
    }
  }
});

test("unexpected response shapes block without forwarding context or arguments", () => {
  for (const output of [
    null,
    [],
    0,
    "",
    { decision: "allow" },
    { hookSpecificOutput: denial, additionalContext: "SECRET" },
    ...[
      null,
      {},
      { permissionDecision: "deny" },
      { ...denial, hookEventName: "PostToolUse" },
      { ...denial, permissionDecision: "allow" },
      { ...denial, permissionDecision: "ask" },
      { ...denial, permissionDecisionReason: null },
      { ...denial, permissiondecisionreason: "SECRET" },
      { ...denial, updatedInput: { command: "SECRET" } },
      { ...denial, additionalContext: "SECRET" },
    ].map((hookSpecificOutput) => ({ hookSpecificOutput })),
  ]) {
    const stdout = Buffer.from(JSON.stringify(output));
    assert.deepEqual(
      decodeHookResponse({ ...clean, stdout }),
      fault,
      JSON.stringify(output),
    );
  }
});

test("missing, malformed, duplicate or trailing JSON yields a fixed fault", () => {
  for (const text of [
    "",
    "{",
    "{} {}",
    "{} SECRET",
    '{"hookSpecificOutput":{},"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny"}}',
    '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","permissionDecision":"deny"}}',
  ]) {
    const stdout = Buffer.from(text);
    assert.deepEqual(decodeHookResponse({ ...clean, stdout }), fault, text);
  }
});

test("invalid UTF-8 inside the discarded denial reason still invalidates the response", () => {
  const stdout = Buffer.concat([
    Buffer.from(
      '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"',
    ),
    Buffer.from([0xff]),
    Buffer.from('"}}'),
  ]);
  assert.deepEqual(decodeHookResponse({ ...clean, stdout }), fault);
});
