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

const hash = (s: string) => createHash("sha256").update(s).digest("hex");

function replayLine(
  messageId: string,
  content: string,
  sessionId?: string,
): string {
  return (
    JSON.stringify({
      type: "user",
      uuid: messageId,
      ...(sessionId !== undefined && { session_id: sessionId }),
      message: { role: "user", content },
      parent_tool_use_id: null,
      isReplay: true,
    }) +
    '\n{"type":"result","subtype":"success","is_error":false,"result":"ok"}'
  );
}

function replayFixture(
  options: {
    chunked?: boolean;
    includeReplay?: boolean;
    tamperTurn2Session?: boolean;
    s1Session?: string;
    s2Session?: string;
  } = {},
) {
  const identity = {
    run: "run-" + randomUUID(),
    attempt: "attempt-" + randomUUID(),
    lane: "claude",
  };
  const stem = "out/claude." + identity.attempt;
  const name = stem + ".delivery.json";
  const grade = stem + ".delivery-grade.json";
  const card = "out/claude.scorecard.json";
  const includeReplay = options.includeReplay ?? true;
  const s1Session = options.s1Session ?? randomUUID();
  const s1Turn1Id = randomUUID();
  const s1Turn2Id = randomUUID();
  const s2Turn1Id = randomUUID();

  const s1Turn1Out = includeReplay
    ? replayLine(s1Turn1Id, "turn 1", s1Session)
    : '{"type":"result","subtype":"success","is_error":false,"result":"ok"}';
  const s1Turn2Out = includeReplay
    ? replayLine(
        s1Turn2Id,
        "turn 2",
        options.tamperTurn2Session ? randomUUID() : s1Session,
      )
    : '{"type":"result","subtype":"success","is_error":false,"result":"ok"}';
  const s2Turn1Out = includeReplay
    ? replayLine(s2Turn1Id, "case 2", options.s2Session)
    : '{"type":"result","subtype":"success","is_error":false,"result":"ok"}';

  const s1Turn1Path = options.chunked
    ? "out/chunks/chunk-01/claude.stdout"
    : "out/claude.stdout";
  const s1Turn2Path = options.chunked
    ? "out/chunks/chunk-01/claude.turn-002.stdout"
    : "out/claude.turn-002.stdout";
  const s2Turn1Path = options.chunked
    ? "out/chunks/chunk-02/claude.stdout"
    : "out/claude.case-002.turn-001.stdout";

  const turns = [
    {
      caseId: "s1",
      turn: 1,
      messageId: s1Turn1Id,
      stdoutDigest: hash(s1Turn1Out),
      receipt: includeReplay
        ? { status: "confirmed", digest: hash("turn 1") }
        : { status: "unconfirmed" },
      ...(options.chunked && { opening: { chunk: "chunk-01" } }),
    },
    {
      caseId: "s1",
      turn: 2,
      messageId: s1Turn2Id,
      stdoutDigest: hash(s1Turn2Out),
      receipt: includeReplay
        ? { status: "confirmed", digest: hash("turn 2") }
        : { status: "unconfirmed" },
    },
    {
      caseId: "s2",
      turn: 1,
      messageId: s2Turn1Id,
      stdoutDigest: hash(s2Turn1Out),
      receipt: includeReplay
        ? { status: "confirmed", digest: hash("case 2") }
        : { status: "unconfirmed" },
      ...(options.chunked && { opening: { chunk: "chunk-02" } }),
    },
  ];
  const text = JSON.stringify({ ...identity, turns }, null, 2) + "\n";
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
    [s1Turn1Path, s1Turn1Out],
    [s1Turn2Path, s1Turn2Out],
    [s2Turn1Path, s2Turn1Out],
  ]);
  return {
    files,
    name,
    s1Turn1Path,
    s1Turn2Path,
    s2Turn1Path,
    s1Turn1Id,
    s1Turn2Id,
    s2Turn1Id,
  };
}

test("normalizes verified replayed Claude messageId, session_id and stdoutDigest across turns, cases and chunks", () => {
  for (const chunked of [false, true]) {
    const first = replayFixture({ chunked });
    const second = replayFixture({ chunked });
    normalizeDelivery(first.files);
    normalizeDelivery(second.files);
    assert.deepEqual(first.files, second.files);

    const delivery = JSON.parse(
      first.files.get("out/claude.<ATTEMPT>.delivery.json")!,
    ) as { turns: { messageId: string; stdoutDigest: string }[] };
    for (const turn of delivery.turns) {
      assert.equal(turn.messageId, "<MESSAGE>");
      assert.equal(turn.stdoutDigest, "<STDOUT>");
    }
    assert.ok(first.files.get(first.s1Turn1Path)!.includes('"<MESSAGE>"'));
    assert.ok(first.files.get(first.s1Turn1Path)!.includes('"<SESSION>"'));
    assert.ok(!first.files.get(first.s1Turn1Path)!.includes(first.s1Turn1Id));
    assert.ok(first.files.get(first.s1Turn2Path)!.includes('"<MESSAGE>"'));
    assert.ok(first.files.get(first.s1Turn2Path)!.includes('"<SESSION>"'));
    assert.ok(first.files.get(first.s2Turn1Path)!.includes('"<MESSAGE>"'));
  }
});

test("keeps real stdoutDigest when stdout does not contain the messageId", () => {
  const sample = replayFixture({ includeReplay: false });
  const rawDigest = hash(sample.files.get(sample.s1Turn1Path)!);
  normalizeDelivery(sample.files);
  const delivery = JSON.parse(
    sample.files.get("out/claude.<ATTEMPT>.delivery.json")!,
  ) as { turns: { messageId: string; stdoutDigest: string }[] };
  assert.equal(delivery.turns[0]!.messageId, "<MESSAGE>");
  assert.equal(delivery.turns[0]!.stdoutDigest, rawDigest);
});

test("negative: tampered stdout or mismatched stdoutDigest throws before masking", () => {
  const tamperedStdout = replayFixture();
  tamperedStdout.files.set(
    tamperedStdout.s1Turn1Path,
    tamperedStdout.files.get(tamperedStdout.s1Turn1Path)! + " ",
  );
  assert.throws(() => normalizeDelivery(tamperedStdout.files), /stdout digest/);

  const tamperedChunkStdout = replayFixture({ chunked: true });
  tamperedChunkStdout.files.set(
    tamperedChunkStdout.s2Turn1Path,
    '{"type":"result","subtype":"success","is_error":false,"result":"forged"}',
  );
  assert.throws(
    () => normalizeDelivery(tamperedChunkStdout.files),
    /stdout digest/,
  );

  const mismatchedDigest = replayFixture();
  const deliveryRaw = mismatchedDigest.files.get(mismatchedDigest.name)!;
  const parsed = JSON.parse(deliveryRaw) as {
    turns: { stdoutDigest: string }[];
  };
  parsed.turns[1]!.stdoutDigest = "0".repeat(64);
  const updatedDelivery = JSON.stringify(parsed, null, 2) + "\n";
  mismatchedDigest.files.set(mismatchedDigest.name, updatedDelivery);
  const gradePath = mismatchedDigest.name.replace(
    ".delivery.json",
    ".delivery-grade.json",
  );
  const gradeObj = JSON.parse(mismatchedDigest.files.get(gradePath)!) as {
    deliveryDigest: string;
  };
  gradeObj.deliveryDigest = hash(updatedDelivery);
  mismatchedDigest.files.set(gradePath, JSON.stringify(gradeObj));
  assert.throws(
    () => normalizeDelivery(mismatchedDigest.files),
    /stdout digest/,
  );
});

test("negative: mismatched session_id across turns of one conversation throws", () => {
  const sample = replayFixture({ tamperTurn2Session: true });
  assert.throws(() => normalizeDelivery(sample.files), /session ID mismatch/);
});

test("negative: non-UUID session_id in replay line throws", () => {
  const sample = replayFixture({ s1Session: "not-a-uuid" });
  assert.throws(() => normalizeDelivery(sample.files), {
    name: "AssertionError",
    message: /not-a-uuid/,
  });
});

test("negative: reused session_id across distinct conversations throws", () => {
  const shared = randomUUID();
  const sample = replayFixture({ s1Session: shared, s2Session: shared });
  assert.throws(() => normalizeDelivery(sample.files), /reused session ID/);
});
