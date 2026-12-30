import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { indentJson } from "../../encoding/json-indent.ts";
import { marshal } from "../../encoding/json-write.ts";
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
  leadingSystem = false,
): string {
  const prefix = leadingSystem
    ? JSON.stringify({
        type: "system",
        subtype: "init",
        ...(sessionId !== undefined && { session_id: sessionId }),
      }) + "\n"
    : "";
  const result = JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    ...(leadingSystem && sessionId !== undefined && { session_id: sessionId }),
    result: "ok",
  });
  return (
    prefix +
    JSON.stringify({
      type: "user",
      uuid: messageId,
      ...(sessionId !== undefined && { session_id: sessionId }),
      message: { role: "user", content },
      parent_tool_use_id: null,
      isReplay: true,
    }) +
    "\n" +
    result
  );
}

function replayFixture(
  options: {
    chunked?: boolean;
    includeReplay?: boolean;
    leadingSystem?: boolean;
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
  const leadingSystem = options.leadingSystem ?? false;
  const s1Session = options.s1Session ?? randomUUID();
  const s1Turn1Id = randomUUID();
  const s1Turn2Id = randomUUID();
  const s2Turn1Id = randomUUID();

  const s1Turn1Out = includeReplay
    ? replayLine(s1Turn1Id, "turn 1", s1Session, leadingSystem)
    : '{"type":"result","subtype":"success","is_error":false,"result":"ok"}';
  const s1Turn2Out = includeReplay
    ? replayLine(
        s1Turn2Id,
        "turn 2",
        options.tamperTurn2Session ? randomUUID() : s1Session,
        leadingSystem,
      )
    : '{"type":"result","subtype":"success","is_error":false,"result":"ok"}';
  const s2Turn1Out = includeReplay
    ? replayLine(s2Turn1Id, "case 2", options.s2Session, leadingSystem)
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
    s1Session,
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

test("normalizes Claude replay and enforces session_id checks when system-init precedes the replay", () => {
  const first = replayFixture({ leadingSystem: true });
  const second = replayFixture({ leadingSystem: true });
  normalizeDelivery(first.files);
  normalizeDelivery(second.files);
  assert.deepEqual(first.files, second.files);
  assert.ok(!first.files.get(first.s1Turn1Path)!.includes(first.s1Session));
  assert.ok(!first.files.get(first.s1Turn2Path)!.includes(first.s1Session));

  const mismatched = replayFixture({
    leadingSystem: true,
    tamperTurn2Session: true,
  });
  assert.throws(
    () => normalizeDelivery(mismatched.files),
    /session ID mismatch/,
  );

  const badUuid = replayFixture({
    leadingSystem: true,
    s1Session: "not-a-uuid",
  });
  assert.throws(() => normalizeDelivery(badUuid.files), {
    name: "AssertionError",
    message: /not-a-uuid/,
  });

  const shared = randomUUID();
  const reused = replayFixture({
    leadingSystem: true,
    s1Session: shared,
    s2Session: shared,
  });
  assert.throws(() => normalizeDelivery(reused.files), /reused session ID/);
});

function singleTurnStdoutFixture(stdout: string, messageId: string) {
  const identity = {
    run: "run-" + randomUUID(),
    attempt: "attempt-" + randomUUID(),
    lane: "claude",
  };
  const stem = "out/claude." + identity.attempt;
  const name = stem + ".delivery.json";
  const grade = stem + ".delivery-grade.json";
  const card = "out/claude.scorecard.json";
  const stdoutPath = "out/claude.stdout";
  const text =
    JSON.stringify(
      {
        ...identity,
        turns: [
          {
            caseId: "s1",
            turn: 1,
            messageId,
            stdoutDigest: hash(stdout),
            receipt: { status: "confirmed", digest: hash("turn 1") },
          },
        ],
      },
      null,
      2,
    ) + "\n";
  return {
    files: new Map([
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
      [stdoutPath, stdout],
    ]),
    stdoutPath,
  };
}

test("negative: malformed, duplicate, nested, or non-top-level replay events do not mask session_id", () => {
  const messageId = randomUUID();
  const sessionId = randomUUID();
  const validReplay = JSON.stringify({
    type: "user",
    uuid: messageId,
    session_id: sessionId,
    message: { role: "user", content: "turn 1" },
    parent_tool_use_id: null,
    isReplay: true,
  });
  const cases = [
    ["leading malformed JSON", `{broken\n${validReplay}\n`],
    ["trailing malformed JSON", `${validReplay}\n{broken`],
    [
      "duplicate keys on replay",
      `{"type":"user","uuid":"${messageId}","session_id":"${sessionId}","session_id":"${sessionId}","parent_tool_use_id":null,"isReplay":true}\n`,
    ],
    ["duplicate replay events", `${validReplay}\n${validReplay}\n`],
    [
      "nested replay object",
      JSON.stringify({
        type: "assistant",
        nested: JSON.parse(validReplay),
      }) + "\n",
    ],
    [
      "non-null parent_tool_use_id",
      JSON.stringify({
        type: "user",
        uuid: messageId,
        session_id: sessionId,
        message: { role: "user", content: "turn 1" },
        parent_tool_use_id: "toolu_1",
        isReplay: true,
      }) + "\n",
    ],
  ] as const;

  for (const [label, stdout] of cases) {
    const sample = singleTurnStdoutFixture(stdout, messageId);
    normalizeDelivery(sample.files);
    const out = sample.files.get(sample.stdoutPath)!;
    assert.ok(
      out.includes(sessionId),
      `${label}: expected session_id to remain unmasked`,
    );
    assert.ok(
      !out.includes('"<SESSION>"'),
      `${label}: unexpected <SESSION> mask`,
    );
    assert.ok(
      out.includes(messageId),
      `${label}: expected messageId to remain unmasked`,
    );
    assert.ok(
      !out.includes('"<MESSAGE>"'),
      `${label}: unexpected <MESSAGE> mask`,
    );
  }
});

test("masks only top-level replay uuid and matching lifecycle/replay session_id while preserving nested fields and formatting", () => {
  const messageId = randomUUID();
  const sessionId = randomUUID();
  const rawLines = [
    `{  "type" : "command_lifecycle" , "state" : "queued" , "session_id" : "${sessionId}"  }`,
    `{ "type": "system", "subtype": "init", "session_id": "${sessionId}", "note": "${messageId}", "alt_session": "${sessionId}", "meta": { "uuid": "${messageId}", "session_id": "${sessionId}" } }`,
    `{  "type": "user", "uuid" : "${messageId}", "session_id" : "${sessionId}", "message": { "role": "user", "content": "${messageId} ${sessionId}" }, "parent_tool_use_id": null, "isReplay": true }`,
    `{ "type": "result", "subtype": "success", "is_error": false, "session_id": "${sessionId}", "result": "${messageId} ${sessionId}", "meta": { "uuid": "${messageId}", "session_id": "${sessionId}" } }`,
    `{ "type": "command_lifecycle", "state": "completed", "session_id": "${sessionId}" }`,
  ];
  const stdout = rawLines.join("\r\n") + "\r\n";
  const expected =
    [
      `{  "type" : "command_lifecycle" , "state" : "queued" , "session_id" : "<SESSION>"  }`,
      `{ "type": "system", "subtype": "init", "session_id": "<SESSION>", "note": "${messageId}", "alt_session": "${sessionId}", "meta": { "uuid": "${messageId}", "session_id": "${sessionId}" } }`,
      `{  "type": "user", "uuid" : "<MESSAGE>", "session_id" : "<SESSION>", "message": { "role": "user", "content": "${messageId} ${sessionId}" }, "parent_tool_use_id": null, "isReplay": true }`,
      `{ "type": "result", "subtype": "success", "is_error": false, "session_id": "<SESSION>", "result": "${messageId} ${sessionId}", "meta": { "uuid": "${messageId}", "session_id": "${sessionId}" } }`,
      `{ "type": "command_lifecycle", "state": "completed", "session_id": "<SESSION>" }`,
    ].join("\r\n") + "\r\n";

  const sample = singleTurnStdoutFixture(stdout, messageId);
  normalizeDelivery(sample.files);
  assert.equal(sample.files.get(sample.stdoutPath), expected);
});

test("negative: different nested payloads stay distinguishable even when echoing session or message IDs", () => {
  const build = (
    messageId: string,
    sessionId: string,
    nestedUuid: string,
    nestedSession: string,
  ) =>
    [
      JSON.stringify({
        type: "command_lifecycle",
        state: "queued",
        session_id: sessionId,
      }),
      JSON.stringify({
        type: "system",
        subtype: "init",
        session_id: sessionId,
        meta: { uuid: nestedUuid, session_id: nestedSession },
      }),
      JSON.stringify({
        type: "user",
        uuid: messageId,
        session_id: sessionId,
        message: { role: "user", content: "turn 1" },
        parent_tool_use_id: null,
        isReplay: true,
      }),
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        session_id: sessionId,
        result: nestedSession,
      }),
      JSON.stringify({
        type: "command_lifecycle",
        state: "completed",
        session_id: sessionId,
      }),
    ].join("\n") + "\n";

  const msgA = randomUUID();
  const sessA = randomUUID();
  const runA = singleTurnStdoutFixture(
    build(msgA, sessA, "fixed-id", sessA),
    msgA,
  );
  const msgB = randomUUID();
  const sessB = randomUUID();
  const runB = singleTurnStdoutFixture(
    build(msgB, sessB, "fixed-id", "<SESSION>"),
    msgB,
  );
  normalizeDelivery(runA.files);
  normalizeDelivery(runB.files);
  assert.notDeepEqual(runA.files, runB.files);

  const msgNestedA = randomUUID();
  const sessNestedA = randomUUID();
  const nestedRunA = singleTurnStdoutFixture(
    build(msgNestedA, sessNestedA, msgNestedA, "fixed-session"),
    msgNestedA,
  );
  const msgNestedB = randomUUID();
  const sessNestedB = randomUUID();
  const nestedRunB = singleTurnStdoutFixture(
    build(msgNestedB, sessNestedB, "<MESSAGE>", "fixed-session"),
    msgNestedB,
  );
  normalizeDelivery(nestedRunA.files);
  normalizeDelivery(nestedRunB.files);
  assert.notDeepEqual(nestedRunA.files, nestedRunB.files);

  const msgC = randomUUID();
  const sessC = randomUUID();
  const sameA = singleTurnStdoutFixture(
    build(msgC, sessC, "fixed-id", "fixed-session"),
    msgC,
  );
  const msgD = randomUUID();
  const sessD = randomUUID();
  const sameB = singleTurnStdoutFixture(
    build(msgD, sessD, "fixed-id", "fixed-session"),
    msgD,
  );
  normalizeDelivery(sameA.files);
  normalizeDelivery(sameB.files);
  assert.deepEqual(sameA.files, sameB.files);
});

test("retained standalone delivery inputs are verified by digest and normalized across attempts", () => {
  const hash = (data: Buffer) =>
    createHash("sha256").update(data).digest("hex");
  const bank = Buffer.from("## happy\nAssertions:\n- **D-1:** Checks.\n");
  const subjectInput = Buffer.from("%% scenario happy\n%% case\nRequest.\n");
  const prompt = Buffer.from("Prompt text.\n");
  const make = () => {
    const run = "run-" + randomUUID();
    const attempt = "attempt-" + randomUUID();
    const stem = `out/claude.${attempt}`;
    const delivery = Buffer.from(
      JSON.stringify({
        run,
        attempt,
        lane: "claude",
        retainedInputs: true,
        bankDigest: hash(bank),
        inputDigest: hash(subjectInput),
        promptDigest: hash(prompt),
        turns: [],
      }) + "\n",
    );
    const files = new Map<string, string>([
      [stem + ".delivery.json", delivery.toString("latin1")],
      [stem + ".delivery-bank.md", bank.toString("latin1")],
      [stem + ".delivery-subject-input.md", subjectInput.toString("latin1")],
      [stem + ".delivery-prompt.md", prompt.toString("latin1")],
    ]);
    return { stem, files };
  };

  const first = make();
  const second = make();
  normalizeDelivery(first.files, "latin1");
  normalizeDelivery(second.files, "latin1");
  assert.deepEqual(first.files, second.files);
  assert.equal(
    first.files.get("out/claude.<ATTEMPT>.delivery-bank.md"),
    bank.toString("latin1"),
  );

  for (const [suffix, pattern] of [
    [".delivery-bank.md", /bank digest/],
    [".delivery-subject-input.md", /subject input digest/],
    [".delivery-prompt.md", /prompt digest/],
  ] as const) {
    const tampered = make();
    tampered.files.set(tampered.stem + suffix, "wrong");
    assert.throws(() => normalizeDelivery(tampered.files, "latin1"), pattern);
    const missing = make();
    missing.files.delete(missing.stem + suffix);
    assert.throws(() => normalizeDelivery(missing.files, "latin1"));
  }
});

/** One retained lane and the terminal record that binds it, with fresh identities. */
function terminalFixture(
  options: { separator?: string; outcome?: string } = {},
) {
  const sample = replayFixture({ chunked: true });
  const attempt = "cycle-" + randomUUID();
  const files = new Map<string, string>();
  for (const [name, text] of sample.files)
    files.set(name.replace(/^out\//, "out/happy/"), text);
  files.set("out/cycle.json", `{"started_at":"${randomUUID()}"}\n`);
  const inventory = [...files]
    .map(([name, text]) => ({
      path: name.slice("out/".length),
      digest: hash(text),
    }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  const reference = (suffix: string) => {
    const { path, digest } = inventory.find((file) =>
      file.path.endsWith(suffix),
    )!;
    return { path, digest };
  };
  const delivery = reference(".delivery.json");
  const identity = JSON.parse(files.get("out/" + delivery.path)!) as {
    run: string;
    attempt: string;
  };
  const body = {
    protocol: 1,
    kind: "cycle",
    attempt,
    outcome: options.outcome ?? "complete",
    completedAt: new Date(Date.now() + Math.random() * 1e6).toISOString(),
    metadata: { nodeVersion: "v1.0.0" },
    lanes: [
      {
        scenario: "happy",
        run: identity.run,
        attempt: identity.attempt,
        delivery: { ...delivery, kind: "subject" },
        scorecard: reference("claude.scorecard.json"),
        grade: reference(".delivery-grade.json"),
      },
    ],
    inventory: { digest: hash(marshal(inventory)), files: inventory },
  };
  const seal = (value: typeof body) =>
    indentJson(marshal({ ...value, recordDigest: hash(marshal(value)) })) +
    "\n";
  files.set("out/terminal.json", seal(body));
  const { separator } = options;
  return {
    body,
    seal,
    files:
      separator === undefined
        ? files
        : new Map(
            [...files].map(([name, text]) => [
              name.replaceAll("/", separator),
              text,
            ]),
          ),
  };
}

test("terminal records that differ only in generated identities compare equal", () => {
  for (const separator of ["/", "\\"]) {
    const [first, second] = [
      terminalFixture({ separator }),
      terminalFixture({ separator }),
    ];
    // The harness masks this file itself, so only its bound digest is at issue.
    const cycle = ["out", "cycle.json"].join(separator);
    for (const { files } of [first, second]) {
      normalizeDelivery(files);
      files.delete(cycle);
    }
    assert.deepEqual(first.files, second.files);
    const other = terminalFixture({ separator, outcome: "incomplete" });
    normalizeDelivery(other.files);
    other.files.delete(cycle);
    assert.notDeepEqual(first.files, other.files);
  }
});

test("negative: a terminal record is checked against the original bytes before masking", () => {
  const name = "out/terminal.json";
  const refuse = (
    edit: (sample: ReturnType<typeof terminalFixture>) => void,
    pattern: RegExp,
  ) => {
    const sample = terminalFixture();
    edit(sample);
    assert.throws(() => normalizeDelivery(sample.files), pattern);
  };
  refuse(({ files, body, seal }) => {
    body.inventory.digest = hash("wrong");
    files.set(name, seal(body));
  }, /terminal inventory digest/);
  refuse(({ files, body, seal }) => {
    body.inventory.files[0]!.digest = hash("wrong");
    body.inventory.digest = hash(marshal(body.inventory.files));
    files.set(name, seal(body));
  }, /terminal file digest/);
  refuse(({ files, body, seal }) => {
    files.set(name, seal(body).replace('"complete"', '"incomplete"'));
  }, /terminal record digest/);
  refuse(({ files, body, seal }) => {
    body.lanes[0]!.scorecard.digest = hash("wrong");
    files.set(name, seal(body));
  }, /terminal lane digest/);
  refuse(({ files }) => {
    files.set("out/happy/extra.txt", "x");
  }, /terminal file list/);
  refuse(({ files }) => {
    files.set("out/cycle.json", "{}\n");
  }, /terminal file digest/);
});
