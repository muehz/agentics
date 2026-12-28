import assert from "node:assert/strict";
import { test } from "node:test";
import { buildArgv, claudeStdin } from "./argv.ts";
import { extractProviderOutput } from "./response-core.ts";
import {
  continueConversation,
  openConversation,
  type Conversation,
} from "./session.ts";
import {
  ProviderTransportError,
  type Lane,
  type ProviderRequest,
} from "./types.ts";

const none = Buffer.alloc(0);
const events = (...lines: object[]) =>
  Buffer.from(lines.map((line) => JSON.stringify(line)).join("\n") + "\n");

test("a one-turn case is a single conversation on every lane", () => {
  for (const lane of ["claude", "codex", "copilot", "agy"])
    assert.deepEqual(openConversation(lane, 1), { kind: "single" });
});

test("Claude and Copilot start with an id the caller chose and resume it", () => {
  for (const lane of ["claude", "copilot"]) {
    const opened = openConversation(lane, 2, () => "chosen");
    assert.deepEqual(opened, { kind: "start", id: "chosen" });
    const resumed = continueConversation(lane, opened, none);
    assert.deepEqual(resumed, { kind: "resume", id: "chosen" });
    assert.deepEqual(continueConversation(lane, resumed, none), resumed);
  }
});

test("Codex and Antigravity resume the id their first turn reported", () => {
  assert.deepEqual(openConversation("codex", 3), { kind: "start" });
  assert.deepEqual(
    continueConversation(
      "codex",
      { kind: "start" },
      events(
        { type: "item.completed", thread_id: "not-this" },
        { type: "thread.started", thread_id: "019a-thread" },
      ),
    ),
    { kind: "resume", id: "019a-thread" },
  );
  assert.deepEqual(
    continueConversation(
      "agy",
      { kind: "start" },
      events({ event: "init", conversation_id: "conv-7" }),
    ),
    { kind: "resume", id: "conv-7" },
  );
});

for (const lane of ["codex", "agy"] as const) {
  const resumed = { kind: "resume", id: "original" } as const;
  const identity = (id: string) =>
    lane === "codex"
      ? { type: "thread.started", thread_id: id }
      : { event: "init", conversation_id: id };

  test(`${lane} keeps the requested session when a resume omits or repeats its identity`, () => {
    for (const stdout of [
      none,
      events(identity("original"), identity("original")),
    ])
      assert.deepEqual(continueConversation(lane, resumed, stdout), resumed);
  });

  test(`negative: ${lane} rejects a conflicting resume identity even after a matching event`, () => {
    const stdout = events(identity("original"), identity("other"));
    assert.throws(
      () => continueConversation(lane, resumed, stdout),
      (error: unknown) =>
        error instanceof ProviderTransportError &&
        /session id mismatch/i.test(error.message),
    );
  });
}

const claudeInit = (session_id: string) => ({
  type: "system",
  subtype: "init",
  session_id,
});
const claudeResult = (session_id: string) => ({
  type: "result",
  subtype: "success",
  is_error: false,
  session_id,
  result: "Done.",
});
const agyResult = (conversation_id: string) => ({
  status: "SUCCESS",
  conversation_id,
  response: "Done.",
});
const copilotAnswer = { type: "assistant.message", data: { content: "Done." } };
const codexAnswer = events(
  { type: "item.completed", item: { type: "agent_message", text: "Done." } },
  { type: "turn.completed" },
);

test("session checks ignore unrelated fields and payloads in successful responses", () => {
  const resumed = { kind: "resume", id: "chosen" } as const;
  for (const [lane, stdout] of [
    [
      "copilot",
      events(
        { type: "session.start", DATA: { sessionID: "chosen" } },
        { type: "tool.execution_complete", data: { sessionId: "other" } },
        copilotAnswer,
        { Type: "result", exitCode: 0 },
      ),
    ],
    [
      "codex",
      Buffer.concat([
        events({
          type: "turn.started",
          event: "thread.started",
          thread_id: "other",
        }),
        codexAnswer,
      ]),
    ],
    [
      "agy",
      events({
        ...agyResult("chosen"),
        type: "result",
        result: agyResult("other"),
      }),
    ],
    [
      "claude",
      events({
        ...claudeResult("chosen"),
        structured_output: { session_id: "other" },
      }),
    ],
  ] as const) {
    assert.equal(extractProviderOutput(lane, stdout).final.toString(), "Done.");
    assert.deepEqual(continueConversation(lane, resumed, stdout), resumed);
  }
});

test("matching Claude and Antigravity result ids preserve the resumed conversation", () => {
  const resumed = { kind: "resume", id: "chosen" } as const;
  for (const [lane, stdout] of [
    ["claude", events(claudeInit("chosen"), claudeResult("chosen"))],
    ["claude", events(claudeResult("chosen"))],
    [
      "agy",
      events(
        { event: "init", conversation_id: "chosen" },
        { event: "result", result: agyResult("chosen") },
      ),
    ],
    ["agy", events(agyResult("chosen"))],
  ] as const)
    assert.deepEqual(continueConversation(lane, resumed, stdout), resumed);
});

for (const [lane, shape, stdout] of [
  [
    "claude",
    "initialization",
    events(claudeInit("other"), claudeResult("chosen")),
  ],
  [
    "claude",
    "stream result",
    events(claudeInit("chosen"), claudeResult("other")),
  ],
  ["claude", "standalone result", events(claudeResult("other"))],
  [
    "agy",
    "stream result",
    events(
      { event: "init", conversation_id: "chosen" },
      { event: "result", result: agyResult("other") },
    ),
  ],
  ["agy", "standalone result", events(agyResult("other"))],
  [
    "agy",
    "standalone result with a type field",
    events({ type: "result", ...agyResult("other") }),
  ],
  [
    "copilot",
    "case-folded result",
    events(copilotAnswer, { Type: "result", sessionId: "other", exitCode: 0 }),
  ],
  [
    "copilot",
    "repeated start data",
    Buffer.from(
      '{"TYPE":"session.start","Data":{"SessionID":"other"},"data":{"sessionId":"chosen"}}' +
        events(copilotAnswer, { type: "result", exitCode: 0 }),
    ),
  ],
  [
    "copilot",
    "repeated result fields",
    Buffer.from(
      events(copilotAnswer) +
        '{"type":"ignored","Type":"result","type":null,"sessionId":"other","sessionId":"chosen","exitCode":0}',
    ),
  ],
  [
    "codex",
    "case-folded thread start",
    Buffer.from(
      '{"type":"ignored","TYPE":"thread.started","type":null,"THREAD_ID":"other"}' +
        codexAnswer,
    ),
  ],
  [
    "codex",
    "repeated thread id",
    Buffer.from(
      '{"type":"thread.started","thread_id":"other","thread_id":"chosen"}' +
        codexAnswer,
    ),
  ],
  [
    "claude",
    "case-folded result id",
    events({ ...claudeResult("chosen"), SESSION_ID: "other" }),
  ],
  [
    "agy",
    "repeated result object",
    Buffer.from(
      '{"event":"result","result":{"conversation_id":"other"},"result":{"status":"SUCCESS","response":"Done.","conversation_id":"chosen"}}',
    ),
  ],
  [
    "agy",
    "result wrapper",
    events({
      event: "result",
      conversation_id: "other",
      result: agyResult("chosen"),
    }),
  ],
] as const)
  test(`negative: ${lane} rejects a successful ${shape} with a conflicting session id`, () => {
    assert.equal(extractProviderOutput(lane, stdout).final.toString(), "Done.");
    const conversation = { kind: "resume", id: "chosen" } as const;
    assert.throws(
      () => continueConversation(lane, conversation, stdout),
      (error: unknown) =>
        error instanceof ProviderTransportError &&
        /session id mismatch/i.test(error.message),
    );
  });

test("single turns require consistent reported ids but need no resume handle", () => {
  const single = { kind: "single" } as const;
  for (const [lane, first, other] of [
    ["claude", claudeInit("first"), { type: "result", SESSION_ID: "other" }],
    [
      "codex",
      { type: "thread.started", thread_id: "first" },
      { type: "thread.started", thread_id: "other" },
    ],
    ["agy", { event: "init", conversation_id: "first" }, agyResult("other")],
    [
      "copilot",
      { type: "session.start", data: { sessionId: "first" } },
      { type: "result", sessionId: "other" },
    ],
  ] as const) {
    for (const stdout of [none, events(first, first)])
      assert.deepEqual(continueConversation(lane, single, stdout), single);
    assert.throws(
      () => continueConversation(lane, single, events(first, other)),
      /session id mismatch/,
    );
  }
  for (const id of ["", null, 42])
    assert.throws(
      () =>
        continueConversation(
          "claude",
          single,
          events({ type: "result", session_id: id }),
        ),
      /invalid session id/,
    );
});

test("negative: output that names no usable session id cannot be resumed", () => {
  for (const stdout of [
    none,
    Buffer.from("not json\n"),
    events({ type: "turn.completed" }),
    events({ type: "thread.started" }),
    events({ type: "thread.started", thread_id: "--dangerously" }),
    events({ type: "thread.started", thread_id: "two words" }),
  ])
    assert.throws(
      () => continueConversation("codex", { kind: "start" }, stdout),
      (error: unknown) =>
        error instanceof ProviderTransportError &&
        /reported no session id/.test(error.message),
    );
});

function argv(lane: Lane, conversation?: Conversation): string[] {
  const handle = (path: string) => ({ path, fd: -1 });
  return buildArgv(
    {
      lane,
      model: "model",
      packetDir: "/work",
      promptFile: "/message.md",
      stdout: handle("/out"),
      stderr: handle("/err"),
      artifactWrites: [],
      ...(conversation !== undefined && { conversation }),
    } as unknown as ProviderRequest,
    "linux",
  );
}

const value = (args: readonly string[], flag: string) =>
  args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;

test("Claude keeps a session on disk only for a case with more turns", () => {
  const single = argv("claude", { kind: "single" });
  assert.ok(single.includes("--no-session-persistence"));
  const start = argv("claude", { kind: "start", id: "abc" });
  assert.equal(value(start, "--session-id"), "abc");
  assert.ok(!start.includes("--no-session-persistence"));
  const resume = argv("claude", { kind: "resume", id: "abc" });
  assert.equal(value(resume, "--resume"), "abc");
  assert.ok(!resume.includes("--no-session-persistence"));
  assert.ok(!resume.includes("--session-id"));
});

test("a subject conversation does not load the host's Claude skills; a grader call is unchanged", () => {
  for (const conversation of [
    { kind: "single" },
    { kind: "start", id: "abc" },
    { kind: "resume", id: "abc" },
  ] as const)
    assert.ok(
      argv("claude", conversation).includes("--disable-slash-commands"),
    );
  assert.ok(!argv("claude").includes("--disable-slash-commands"));
});

test("Claude reads a message that begins with a slash behind one newline, and any other message as written", () => {
  const sent = (message: string) =>
    Buffer.from(claudeStdin(Buffer.from(message))).toString();
  assert.equal(sent("/agentics:docs fix it"), "\n/agentics:docs fix it");
  assert.equal(sent("/"), "\n/");
  for (const message of [
    "",
    " /agentics:docs",
    "\n/agentics:docs",
    "Run /agentics:docs",
    "<context>\n/agentics:docs\n</context>",
  ])
    assert.equal(sent(message), message);
});

test("Codex drops --ephemeral for a resumable thread and resumes it by id", () => {
  assert.ok(argv("codex", { kind: "single" }).includes("--ephemeral"));
  const start = argv("codex", { kind: "start" });
  assert.ok(!start.includes("--ephemeral"));
  assert.ok(!start.includes("resume"));
  const resume = argv("codex", { kind: "resume", id: "019a" });
  assert.equal(value(resume, "resume"), "019a");
  assert.equal(resume.at(-1), "-");
  assert.ok(!resume.includes("--ephemeral"));
});

test("Copilot names the session on both its first and later turns", () => {
  for (const kind of ["start", "resume"] as const)
    assert.equal(
      value(argv("copilot", { kind, id: "abc" }), "--session-id"),
      "abc",
    );
  assert.ok(!argv("copilot", { kind: "single" }).includes("--session-id"));
});

test("Antigravity is given a conversation id only once it has reported one", () => {
  assert.ok(!argv("agy", { kind: "start" }).includes("--conversation"));
  assert.equal(
    value(argv("agy", { kind: "resume", id: "conv-7" }), "--conversation"),
    "conv-7",
  );
});
