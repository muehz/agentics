/** Compare progress runs with fresh delivery identities but the same retained evidence. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { DeliveryAttempt, TurnDelivery } from "../../runs/receipts.ts";
import type { SnapshotEntry } from "../snapshot-contract.ts";

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * Check the links against the original bytes before masking timestamps or IDs.
 * Both linked files remain in the comparison, including the independent hashes
 * of staged messages and provider output.
 */
export function normalizeDelivery(
  files: Map<string, string> | Map<string, SnapshotEntry>,
  encoding: BufferEncoding = "utf8",
): void {
  const runs = new Map<string, number>();
  const messages = new Set<string>();
  const bytes = (name: string) => {
    const entry = files.get(name);
    assert.ok(entry !== undefined, name);
    return typeof entry === "string"
      ? Buffer.from(entry, encoding)
      : entry.bytes;
  };
  const hash = (name: string) =>
    createHash("sha256").update(bytes(name)).digest("hex");
  function replace(name: string, key: string, text: string) {
    assert.ok(!files.has(key), key);
    const entry = files.get(name)!;
    files.delete(name);
    if (typeof entry === "string")
      (files as Map<string, string>).set(
        key,
        Buffer.from(text).toString(encoding),
      );
    else
      (files as Map<string, SnapshotEntry>).set(key, {
        ...entry,
        bytes: Buffer.from(text),
      });
  }

  for (const name of [...files.keys()].sort()) {
    if (!name.endsWith(".delivery.json")) continue;
    const text = bytes(name).toString();
    const { run, attempt, lane, turns } = JSON.parse(
      text,
    ) as DeliveryAttempt & { turns: TurnDelivery[] };
    assert.match(run, /^run-/);
    assert.match(run.slice(4), uuid);
    assert.match(attempt, /^attempt-/);
    assert.match(attempt.slice(8), uuid);
    const stem = name.slice(0, -".delivery.json".length);
    assert.ok(stem.endsWith(lane + "." + attempt), name);
    const base = stem.slice(0, -attempt.length);
    if (!runs.has(run)) runs.set(run, runs.size);
    const mask = (value: string) =>
      value
        .replace(JSON.stringify(run), '"<RUN-' + runs.get(run) + '>"')
        .replace(JSON.stringify(attempt), '"<ATTEMPT>"');
    const grade = stem + ".delivery-grade.json";
    if (files.has(grade)) {
      const raw = bytes(grade).toString();
      const binding = JSON.parse(raw) as DeliveryAttempt & {
        deliveryDigest: string;
        scorecardDigest: string;
      };
      assert.equal(binding.run, run);
      assert.equal(binding.attempt, attempt);
      assert.equal(binding.lane, lane);
      assert.equal(binding.deliveryDigest, hash(name), "delivery digest");
      assert.equal(
        binding.scorecardDigest,
        hash(base + "scorecard.json"),
        "scorecard digest",
      );
      replace(
        grade,
        base + "<ATTEMPT>.delivery-grade.json",
        mask(raw)
          .replace(binding.deliveryDigest, "<DELIVERY>")
          .replace(binding.scorecardDigest, "<SCORECARD>"),
      );
    }
    let normalized = mask(text);
    for (const { messageId } of turns) {
      if (messageId === undefined) continue;
      assert.match(messageId, uuid);
      assert.ok(!messages.has(messageId), "reused message ID");
      messages.add(messageId);
      normalized = normalized.replace(JSON.stringify(messageId), '"<MESSAGE>"');
    }
    replace(name, base + "<ATTEMPT>.delivery.json", normalized);
  }
}
