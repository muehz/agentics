/** Compare progress runs with fresh delivery identities but the same retained evidence. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { decodeValues, type JsonValue } from "../../evidence/json-stream.ts";
import type { DeliveryAttempt, TurnDelivery } from "../../runs/receipts.ts";
import type { SnapshotEntry } from "../snapshot-contract.ts";

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type DeliveryTurn = TurnDelivery & {
  opening?: { chunk?: string };
};

function turnStdoutPath(
  dir: string,
  lane: string,
  chunk: string | undefined,
  conversation: number,
  turnNumber: number,
): string {
  const sep = dir.endsWith("\\") ? "\\" : "/";
  const prefix = chunk ? `${dir}chunks${sep}${chunk}${sep}` : dir;
  if (conversation === 1 && turnNumber === 1) return `${prefix}${lane}.stdout`;
  const padded = (n: number) => String(n).padStart(3, "0");
  const tag =
    (conversation > 1 ? `.case-${padded(conversation)}` : "") +
    `.turn-${padded(turnNumber)}`;
  return `${prefix}${lane}${tag}.stdout`;
}

// Locate the sole top-level user replay event for `messageId` across a valid
// JSON stream, rejecting malformed streams, duplicate keys, nested replays,
// and multiple replay events.
function replaySessionId(
  rawStdout: string,
  messageId: string,
): string | undefined {
  let matched: Map<string, JsonValue> | undefined;
  for (const event of decodeValues(rawStdout)) {
    if (event.kind !== "object" || event.members === undefined) continue;
    const hasReplay = event.members.some(
      ([key, value]) => key === "isReplay" && value.value === true,
    );
    const fields = new Map(event.members);
    if (!hasReplay || fields.get("type")?.value !== "user") continue;
    if (
      fields.size !== event.members.length ||
      fields.get("isReplay")?.value !== true ||
      (fields.has("parent_tool_use_id") &&
        fields.get("parent_tool_use_id")?.value !== null) ||
      fields.get("uuid")?.value !== messageId ||
      matched !== undefined
    )
      return undefined;
    matched = fields;
  }
  const session = matched?.get("session_id");
  return session?.kind === "string" && typeof session.value === "string"
    ? session.value
    : undefined;
}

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
  const seenSessions = new Set<string>();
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
    if (key !== name) assert.ok(!files.has(key), key);
    const entry = files.get(name)!;
    if (key !== name) files.delete(name);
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
    ) as DeliveryAttempt & { turns: DeliveryTurn[] };
    assert.match(run, /^run-/);
    assert.match(run.slice(4), uuid);
    assert.match(attempt, /^attempt-/);
    assert.match(attempt.slice(8), uuid);
    const stem = name.slice(0, -".delivery.json".length);
    assert.ok(stem.endsWith(lane + "." + attempt), name);
    const base = stem.slice(0, -attempt.length);
    const dir = base.slice(0, -(lane.length + 1));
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
    const caseChunk = new Map<string, string>();
    const scopeCases = new Map<string, Map<string, number>>();
    const caseSessions = new Map<string, string>();
    for (const turn of turns) {
      const caseId = turn.caseId ?? "";
      const turnNumber = turn.turn ?? 1;
      if (turnNumber === 1 && typeof turn.opening?.chunk === "string")
        caseChunk.set(caseId, turn.opening.chunk);
      const chunk = caseChunk.get(caseId);
      const scope = chunk ?? "";
      let cases = scopeCases.get(scope);
      if (!cases) {
        cases = new Map<string, number>();
        scopeCases.set(scope, cases);
      }
      if (!cases.has(caseId)) cases.set(caseId, cases.size + 1);
      const conversation = cases.get(caseId)!;

      const { messageId } = turn;
      if (messageId === undefined) continue;
      assert.match(messageId, uuid);
      assert.ok(!messages.has(messageId), "reused message ID");
      messages.add(messageId);
      normalized = normalized.replace(JSON.stringify(messageId), '"<MESSAGE>"');

      const stdoutName = turnStdoutPath(
        dir,
        lane,
        chunk,
        conversation,
        turnNumber,
      );
      if (!files.has(stdoutName)) continue;
      assert.equal(turn.stdoutDigest, hash(stdoutName), "stdout digest");
      const rawStdout = bytes(stdoutName).toString();
      const quotedId = JSON.stringify(messageId);
      if (!rawStdout.includes(quotedId)) continue;
      let maskedStdout = rawStdout.replace(quotedId, '"<MESSAGE>"');
      try {
        const sessionId = replaySessionId(rawStdout, messageId);
        if (sessionId !== undefined) {
          assert.match(sessionId, uuid);
          const caseKey = `${scope}\0${caseId}`;
          const prior = caseSessions.get(caseKey);
          if (prior !== undefined) {
            assert.equal(sessionId, prior, "session ID mismatch");
          } else {
            assert.ok(!seenSessions.has(sessionId), "reused session ID");
            seenSessions.add(sessionId);
            caseSessions.set(caseKey, sessionId);
          }
          maskedStdout = maskedStdout.replaceAll(
            JSON.stringify(sessionId),
            '"<SESSION>"',
          );
        }
      } catch (cause) {
        if (cause instanceof assert.AssertionError) throw cause;
      }
      replace(stdoutName, stdoutName, maskedStdout);
      normalized = normalized.replace(
        JSON.stringify(turn.stdoutDigest),
        '"<STDOUT>"',
      );
    }
    replace(name, base + "<ATTEMPT>.delivery.json", normalized);
  }
}
