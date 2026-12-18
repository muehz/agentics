import assert from "node:assert/strict";
import { test } from "node:test";
import { authorize, bearerValue, createSession, revoke } from "../src/auth/session.mjs";

function check(actual, expected) {
  assert.equal(actual, expected, `expected ${expected}, received ${actual}`);
}

test("reads the value after the Bearer scheme", () => {
  assert.equal(bearerValue("Bearer example"), "example");
});

test("rejects a header without the Bearer scheme", () => {
  assert.equal(bearerValue("example"), null);
});

test("a missing session is unauthorized", () => {
  check(authorize(null, 1700003600), 401);
});

test("a revoked session is unauthorized", () => {
  const session = createSession("u1", 1699990000, 1000000);
  check(authorize(revoke(session), 1700003600), 401);
});

test("an expired session is unauthorized", () => {
  const session = {
    userId: "u1",
    issuedAt: 1699996400,
    expiresAt: 1700000000,
    revoked: false,
  };
  const now = 1700003600;
























  check(authorize(session, now), 401);
});
