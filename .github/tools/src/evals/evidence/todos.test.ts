import assert from "node:assert/strict";
import { test } from "node:test";
import type { Transcript } from "./bindings.ts";
import { todoLists } from "./todos.ts";

function transcript(raw: string, provider = "codex"): Transcript {
  return {
    inputs_sha256: "",
    version: 1,
    provider,
    requested_model: "",
    configuration: "",
    asset: "",
    scenario: "",
    case_sha256: "",
    bank_sha256: "",
    turns: [{ user: "", assistant: "", raw_output: raw, duration_ms: 0 }],
  };
}
const list = (items: string, phase = "item.completed", id = "item_1") =>
  `{"type":"${phase}","item":{"id":"${id}","type":"todo_list","items":${items}}}`;

test("todo lists keep each completed list in stream order, not its earlier states", () => {
  const raw = [
    '{"type":"turn.started"}',
    list('[{"text":"Alpha","completed":false}]', "item.started"),
    list('[{"text":"Alpha","completed":true}]', "item.updated"),
    '{"type":"item.completed","item":{"id":"item_2","type":"agent_message","text":"done"}}',
    list(
      '[{"text":"Alpha","completed":true},{"text":"skip: no group","completed":false}]',
    ),
    '{"type":"turn.completed"}',
  ].join("\n");
  assert.deepEqual(todoLists(transcript(raw), 1), [
    {
      event: 5,
      id: "item_1",
      items: [
        { text: "Alpha", completed: true },
        { text: "skip: no group", completed: false },
      ],
    },
  ]);
});

test("negative: a turn without the tool and a non-Codex provider have no lists", () => {
  const raw =
    '{"type":"item.completed","item":{"id":"i","type":"agent_message","text":"x"}}';
  assert.deepEqual(todoLists(transcript(raw), 1), []);
  assert.deepEqual(todoLists(transcript(list("[]"), "claude"), 1), []);
});

test("negative: malformed todo entries are refused, not silently dropped", () => {
  for (const [items, pattern] of [
    ['[{"text":"A","completed":"yes"}]', /entry missing or invalid/],
    ['[{"completed":true}]', /entry missing or invalid/],
    ['{"text":"A"}', /missing or invalid required fields/],
  ] as const)
    assert.throws(() => todoLists(transcript(list(items)), 1), pattern);
  assert.throws(
    () => todoLists(transcript(list("[]", "item.completed", " ")), 1),
    /missing or invalid required fields/,
  );
  assert.throws(() => todoLists(transcript(list("[]")), 2), /out of range/);
});

const claudeTurn = (lines: object[]) =>
  lines.map((line) => JSON.stringify(line)).join("\n");
const use = (id: string, name: string, input: object) => ({
  type: "assistant",
  message: { content: [{ type: "tool_use", id, name, input }] },
});
const done = (id: string, content: unknown, is_error = false) => ({
  type: "user",
  message: {
    content: [{ type: "tool_result", tool_use_id: id, content, is_error }],
  },
});

test("Claude task lists replay successful TaskCreate and TaskUpdate results", () => {
  const raw = claudeTurn([
    { type: "system", subtype: "init" },
    use("a", "TaskCreate", { subject: "Alpha", description: "x" }),
    done("a", "Task #1 created successfully: Alpha"),
    use("b", "TaskCreate", { subject: "skip: no group", description: "x" }),
    done("b", [
      { type: "text", text: "Task #2 created successfully: skip: no group" },
    ]),
    use("c", "TaskUpdate", { taskId: "1", status: "in_progress" }),
    done("c", "Updated task #1 status"),
    use("d", "TaskUpdate", { taskId: "2", status: "completed" }),
    done("d", "denied", true),
    use("e", "TaskCreate", { subject: "Gone", description: "x" }),
    done("e", "Task #3 created successfully: Gone"),
    use("f", "TaskUpdate", { taskId: "3", status: "deleted" }),
    done("f", "Updated task #3 deleted"),
    { type: "result", subtype: "success", is_error: false, result: "ok" },
  ]);
  assert.deepEqual(todoLists(transcript(raw, "claude"), 1), [
    {
      event: 13,
      id: "claude-tasks",
      items: [
        { text: "Alpha", completed: false, status: "in_progress" },
        { text: "skip: no group", completed: false, status: "pending" },
      ],
    },
  ]);
});

test("a Claude stream is recognised whatever the order and spacing of its first event", () => {
  const rest = claudeTurn([
    use("a", "TaskCreate", { subject: "Alpha", description: "x" }),
    done("a", "Task #1 created successfully: Alpha"),
  ]);
  for (const first of [
    '{ "subtype":"init", "type":"system" }',
    '  {"type": "system", "subtype": "init"}',
  ])
    assert.deepEqual(
      todoLists(transcript(`${first}\n${rest}`, "claude"), 1),
      [
        {
          event: 3,
          id: "claude-tasks",
          items: [{ text: "Alpha", completed: false, status: "pending" }],
        },
      ],
      first,
    );
});

test("negative: Claude output that is not a stream has no list", () => {
  for (const raw of [
    JSON.stringify({ type: "result", subtype: "success", result: "ok" }),
    "not json",
    "",
  ])
    assert.deepEqual(todoLists(transcript(raw, "claude"), 1), [], raw);
});

test("negative: a Claude turn without task results has no list", () => {
  const raw = claudeTurn([
    use("a", "TaskCreate", { subject: "Alpha", description: "x" }),
    done("a", "refused", true),
    { type: "result", subtype: "success", is_error: false, result: "ok" },
  ]);
  assert.deepEqual(todoLists(transcript(raw, "claude"), 1), []);
});

test("Claude task lists skip leading, mid-stream, and trailing command_lifecycle wrappers", () => {
  const raw = [
    '{"type":"command_lifecycle","state":"queued"}',
    '{"type":"command_lifecycle","state":"started"}',
    '{"type":"system","subtype":"init"}',
    JSON.stringify(
      use("a", "TaskCreate", { subject: "Alpha", description: "x" }),
    ),
    JSON.stringify(done("a", "Task #1 created successfully: Alpha")),
    '{"type":"command_lifecycle","state":"started"}',
    JSON.stringify(
      use("b", "TaskUpdate", { taskId: "1", status: "in_progress" }),
    ),
    JSON.stringify(done("b", "Updated task #1 status")),
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "ok",
    }),
    '{"type":"command_lifecycle","state":"completed"}',
  ].join("\n");
  assert.deepEqual(todoLists(transcript(raw, "claude"), 1), [
    {
      event: 8,
      id: "claude-tasks",
      items: [{ text: "Alpha", completed: false, status: "in_progress" }],
    },
  ]);
});

test("negative: Claude stream with leading command_lifecycle requires an immediate system event", () => {
  const taskCreateTail = claudeTurn([
    use("a", "TaskCreate", { subject: "Alpha", description: "x" }),
    done("a", "Task #1 created successfully: Alpha"),
  ]);
  const systemAndTaskTail = [
    '{"type":"system","subtype":"init"}',
    taskCreateTail,
  ].join("\n");

  const cases: Array<[string, string]> = [
    [
      "leading lifecycle directly before TaskCreate without system",
      [
        '{"type":"command_lifecycle","state":"queued"}',
        '{"type":"command_lifecycle","state":"started"}',
        taskCreateTail,
      ].join("\n"),
    ],
    [
      "leading lifecycle then non-system event before system and TaskCreate",
      [
        '{"type":"command_lifecycle","state":"queued"}',
        '{"type":"other"}',
        systemAndTaskTail,
      ].join("\n"),
    ],
    [
      "out-of-phase leading command_lifecycle state completed before system",
      [
        '{"type":"command_lifecycle","state":"completed"}',
        systemAndTaskTail,
      ].join("\n"),
    ],
    [
      "malformed leading command_lifecycle missing state before system",
      ['{"type":"command_lifecycle"}', systemAndTaskTail].join("\n"),
    ],
    [
      "malformed leading command_lifecycle with conflicting duplicate state before system",
      [
        '{"type":"command_lifecycle","state":"completed","state":"queued"}',
        systemAndTaskTail,
      ].join("\n"),
    ],
    [
      "malformed leading command_lifecycle with identical duplicate state before system",
      [
        '{"type":"command_lifecycle","state":"queued","state":"queued"}',
        systemAndTaskTail,
      ].join("\n"),
    ],
    [
      "opening system with conflicting duplicate type key",
      ['{"type":"other","type":"system"}', taskCreateTail].join("\n"),
    ],
    [
      "opening system with identical duplicate type key",
      ['{"type":"system","type":"system"}', taskCreateTail].join("\n"),
    ],
    [
      "leading lifecycle before system with conflicting duplicate type key",
      [
        '{"type":"command_lifecycle","state":"queued"}',
        '{"type":"other","type":"system"}',
        taskCreateTail,
      ].join("\n"),
    ],
  ];

  for (const [label, raw] of cases) {
    assert.deepEqual(todoLists(transcript(raw, "claude"), 1), [], label);
  }
});

test("negative: leading command_lifecycle followed by EOF, non-object, malformed JSON, or result returns no list", () => {
  const cases: Array<[string, string]> = [
    [
      "leading lifecycle followed by EOF",
      [
        '{"type":"command_lifecycle","state":"queued"}',
        '{"type":"command_lifecycle","state":"started"}',
      ].join("\n"),
    ],
    [
      "leading lifecycle followed by non-object",
      [
        '{"type":"command_lifecycle","state":"queued"}',
        '{"type":"command_lifecycle","state":"started"}',
        "42",
      ].join("\n"),
    ],
    [
      "leading lifecycle followed by malformed JSON",
      [
        '{"type":"command_lifecycle","state":"queued"}',
        '{"type":"command_lifecycle","state":"started"}',
        "{broken",
      ].join("\n"),
    ],
    [
      "leading lifecycle followed directly by result",
      [
        '{"type":"command_lifecycle","state":"queued"}',
        '{"type":"command_lifecycle","state":"started"}',
        '{"type":"result","subtype":"success","is_error":false,"result":"ok"}',
      ].join("\n"),
    ],
  ];

  for (const [label, raw] of cases) {
    assert.deepEqual(todoLists(transcript(raw, "claude"), 1), [], label);
  }
});
