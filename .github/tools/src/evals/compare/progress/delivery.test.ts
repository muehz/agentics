import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { normalizeDelivery } from "./delivery.ts";

function fixture(receipt = "unconfirmed") {
  const identity = {
    run: "run-" + randomUUID(),
    attempt: "attempt-" + randomUUID(),
    lane: "claude",
  };
  const stem = "out/claude." + identity.attempt;
  const name = stem + ".delivery.json";
  const grade = stem + ".delivery-grade.json";
  const card = "out/claude.scorecard.json";
  const messageId = randomUUID();
  const text = JSON.stringify({
    ...identity,
    turns: [{ messageId, receipt: { status: receipt } }],
  });
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");
  const files = new Map([
    [name, text],
    [card, "{}"],
    [
      grade,
      JSON.stringify({
        ...identity,
        deliveryDigest: hash(text),
        scorecardDigest: hash("{}"),
        assertionIds: ["H1"],
      }),
    ],
  ]);
  return { files, name, grade, card };
}

test("delivery comparison retains receipt differences across fresh IDs and valid bindings", () => {
  const normalized = (receipt?: string) => {
    const { files } = fixture(receipt);
    normalizeDelivery(files);
    return files;
  };
  assert.deepEqual(normalized(), normalized());
  assert.notDeepEqual(normalized(), normalized("confirmed"));
});

test("progress rejects stale bindings before normalizing either linked file", () => {
  const first = fixture();
  first.files.set(first.name, first.files.get(first.name)! + "\n");
  assert.throws(() => normalizeDelivery(first.files), /delivery digest/);
  const second = fixture();
  second.files.set(second.card, "{}\n");
  assert.throws(() => normalizeDelivery(second.files), /scorecard digest/);
});
