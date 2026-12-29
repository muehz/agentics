import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  decodeOutput,
  decodeRetainedOutput,
  detectAgyCompaction,
  extractClaudeStructuredOutput,
  extractProviderOutput,
  parseJsonStream,
  readOutput,
} from "./response.ts";
import * as core from "./response-core.ts";
import { maxRawOutputBytes } from "./redaction.ts";
import { ProviderTransportError } from "./types.ts";

const claude =
  '{"type":"result","subtype":"success","is_error":false,"result":"yes"}';
const structured = '{ "z":1e+02, "a" : [ true, null ], "n":-0.0 }';
const both = `{"type":"result","subtype":"success","is_error":false,"result":"free text","structured_output": \n ${structured}\t}`;
const codex =
  '{"type":"item.completed","item":{"type":"agent_message","text":"codex answer"}}\n{"type":"turn.completed"}';
const copilot =
  '{"type":"assistant.message","data":{"content":"copilot answer"}}\n{"type":"result","exitCode":0}';

async function retained<T>(
  raw: string | Buffer,
  run: (path: string) => Promise<T>,
): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "agentics-read-output-"));
  const path = join(dir, "stdout.json");
  const bytes = Buffer.from(raw);
  writeFileSync(path, bytes);
  try {
    return await run(path);
  } finally {
    try {
      assert.deepEqual(
        readFileSync(path),
        bytes,
        "retained stdout was modified",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

test("response module reexports the approved pure extractors", () => {
  assert.equal(extractProviderOutput, core.extractProviderOutput);
  assert.equal(
    extractClaudeStructuredOutput,
    core.extractClaudeStructuredOutput,
  );
});

test("negative: Claude schema output preserves original structured JSON bytes", async () => {
  await retained(both, async (stdoutPath) => {
    const result = await readOutput({
      lane: "claude",
      stdoutPath,
      jsonSchema: "{}",
    });
    assert.deepEqual(result.final, Buffer.from(structured));
    assert.deepEqual(result.warnings, []);
  });
});

test("Claude absent or empty schema selects free text; whitespace selects structured", async () => {
  await retained(both, async (stdoutPath) => {
    for (const jsonSchema of [undefined, "", " \t"]) {
      const result = await readOutput({
        lane: "claude",
        stdoutPath,
        jsonSchema,
      });
      assert.deepEqual(
        result.final,
        Buffer.from(jsonSchema ? structured : "free text"),
      );
      assert.deepEqual(result.warnings, []);
    }
  });
});

test("negative: Codex and Copilot ignore the Claude structured-output selector", async () => {
  for (const [lane, raw, answer] of [
    ["codex", codex, "codex answer"],
    ["copilot", copilot, "copilot answer"],
  ] as const) {
    await retained(raw, async (stdoutPath) => {
      const result = await readOutput({ lane, stdoutPath, jsonSchema: "{}" });
      assert.deepEqual(result.final, Buffer.from(answer));
      assert.deepEqual(result.warnings, []);
    });
  }
});

// oracle: TestCodexRecoveredErrorIsWarning
test("Codex recovered warnings remain in their original order and spelling", async () => {
  const raw =
    '{"type":"error","message":"upstream: "}\n{"type":"error","message":" second "}\n' +
    codex;
  await retained(raw, async (stdoutPath) => {
    const result = await readOutput({ lane: "codex", stdoutPath });
    assert.deepEqual(result.final, Buffer.from("codex answer"));
    assert.deepEqual(result.warnings, [
      "recovered provider error: upstream",
      "recovered provider error:  second ",
    ]);
  });
});

test("retained stdout accepts exactly the 16 MiB bound", async () => {
  const raw = Buffer.alloc(maxRawOutputBytes, 0x20);
  Buffer.from(claude).copy(raw);
  await retained(raw, async (stdoutPath) => {
    const result = await readOutput({ lane: "claude", stdoutPath });
    assert.deepEqual(result.final, Buffer.from("yes"));
  });
});

test("negative: bound plus one fails before parsing and has no provider prefix", async () => {
  const raw = Buffer.alloc(maxRawOutputBytes + 1, 0x20);
  Buffer.from(claude).copy(raw);
  await retained(raw, async (stdoutPath) => {
    await assert.rejects(
      readOutput({ lane: "claude", stdoutPath }),
      (error) => {
        assert.ok(error instanceof Error);
        assert.equal(error instanceof ProviderTransportError, false);
        assert.equal(
          error.message,
          `read ${stdoutPath}: input exceeds ${maxRawOutputBytes}-byte limit`,
        );
        assert.equal(error.message.includes("invalid claude output:"), false);
        return true;
      },
    );
  });
});

test("negative: missing file errors win over unsupported-lane parsing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agentics-output-missing-"));
  const stdoutPath = join(dir, "missing.json");
  try {
    for (const lane of ["claude", "unsupported"]) {
      await assert.rejects(readOutput({ lane, stdoutPath }), (error) => {
        assert.ok(error instanceof Error);
        assert.equal(error instanceof ProviderTransportError, false);
        assert.ok(error.message.startsWith(`open ${stdoutPath}: `));
        assert.equal(error.message.includes("invalid "), false);
        assert.equal(error.message.includes("unsupported provider"), false);
        return true;
      });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("negative: malformed provider output gains exactly one prefix and retains its cause", async () => {
  await retained("{", async (stdoutPath) => {
    await assert.rejects(
      readOutput({ lane: "claude", stdoutPath }),
      (error) => {
        assert.ok(error instanceof ProviderTransportError);
        assert.equal(error.message, "invalid claude output: unexpected EOF");
        assert.ok(error.cause instanceof ProviderTransportError);
        assert.equal(error.cause.message, "unexpected EOF");
        assert.equal(error.message.match(/invalid claude output:/g)?.length, 1);
        return true;
      },
    );
  });
});

test("negative: readable unsupported lane is a prefixed parse failure", async () => {
  await retained(claude, async (stdoutPath) => {
    await assert.rejects(
      readOutput({ lane: "unsupported", stdoutPath }),
      (error) => {
        assert.ok(error instanceof ProviderTransportError);
        assert.equal(
          error.message,
          "invalid unsupported output: unsupported provider",
        );
        assert.ok(error.cause instanceof ProviderTransportError);
        assert.equal(error.cause.message, "unsupported provider");
        return true;
      },
    );
  });
});

test("negative: failed final event exposes neither a partial answer nor warnings", async () => {
  const raw =
    '{"type":"error","message":"recoverable"}\n' +
    codex.replace('{"type":"turn.completed"}', '{"type":"turn.failed"}');
  await retained(raw, async (stdoutPath) => {
    await assert.rejects(readOutput({ lane: "codex", stdoutPath }), (error) => {
      assert.ok(error instanceof ProviderTransportError);
      assert.equal(
        error.message,
        "invalid codex output: provider reported failure",
      );
      assert.equal("final" in error, false);
      assert.equal("warnings" in error, false);
      return true;
    });
  });
});

function envelope(lane: string, final: string): string {
  const quoted = JSON.stringify(final);
  if (lane === "claude")
    return `{"type":"result","subtype":"success","is_error":false,"result":${quoted}}`;
  if (lane === "codex")
    return `{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":${quoted}}}\n{"type":"turn.completed"}\n`;
  return `{"type":"assistant.message","id":"message-id","parentId":"previous-event-id","data":{"content":${quoted}}}\n{"type":"result","exitCode":0}\n`;
}

// oracle: TestProviderOutputShapesFinalTextPreserved
test("each lane returns its last root answer byte for byte", () => {
  const final = ' \r\n```json\n{"evidence":"λ and \\"quotes\\""}\n```\t\n';
  const earlierCodex =
    '{"type":"thread.started","thread_id":"synthetic"}\n{"type":"turn.started"}\n{"type":"item.completed","item":{"type":"agent_message","text":"earlier answer"}}\n{"type":"item.started","item":{"type":"agent_message","text":"incomplete"}}\n';
  const copilot = envelope("copilot", final);
  const terminal = copilot.lastIndexOf('{"type":"result"');
  const ignored =
    '{"type":"assistant.message_delta","data":{"deltaContent":"delta"}}\n{"type":"assistant.message","agentId":"subagent","data":{"content":"wrong top agent"}}\n{"type":"assistant.message","data":{"agentId":"subagent","content":"wrong data agent"}}\n{"type":"assistant.message","data":{"parentToolCallId":"tool","content":"wrong parent tool"}}\n{"type":"subagent.completed","data":{"totalTokens":987}}\n';
  for (const [lane, raw] of [
    ["claude", envelope("claude", final)],
    ["codex", earlierCodex + envelope("codex", final)],
    [
      "copilot",
      '{"type":"session.start","data":{}}\n{"type":"assistant.message","data":{"content":"earlier answer"}}\n' +
        copilot.slice(0, terminal) +
        ignored +
        copilot.slice(terminal),
    ],
  ] as const)
    assert.deepEqual(
      extractProviderOutput(lane, Buffer.from(raw)).final,
      Buffer.from(final),
      lane,
    );
});

// oracle: TestProviderOutputShapesRejectInvalidEnvelopes
test("negative: each lane refuses an invalid envelope without an answer", () => {
  for (const lane of ["claude", "codex", "copilot"]) {
    const valid = envelope(lane, "NONE");
    const cases: Record<string, string> = {
      empty: "",
      null: "null",
      array: "[]",
      plain: "NONE",
      "broken JSON": "{",
      "trailing garbage": valid + "garbage",
      "empty final": envelope(lane, " \n\t"),
      "duplicate completion": valid + valid,
    };
    if (lane === "claude")
      Object.assign(cases, {
        "error status": valid.replace('"is_error":false', '"is_error":true'),
        "failed subtype": valid.replace(
          '"subtype":"success"',
          '"subtype":"error_max_turns"',
        ),
        "missing status":
          '{"type":"result","subtype":"success","result":"NONE"}',
        "missing final":
          '{"type":"result","subtype":"success","is_error":false}',
        "wrong final type": valid.replace('"result":"NONE"', '"result":42'),
      });
    if (lane === "codex")
      Object.assign(cases, {
        "failed turn": valid.replace("turn.completed", "turn.failed"),
        "missing completion": valid.split("\n")[0]!,
        "missing final": '{"type":"turn.completed"}',
        "incomplete final": valid.replace("item.completed", "item.started"),
        "wrong final type": valid.replace('"text":"NONE"', '"text":42'),
      });
    if (lane === "copilot")
      Object.assign(cases, {
        "failed result": valid.replace('"exitCode":0', '"exitCode":1'),
        "missing exit status": valid.replace(',"exitCode":0', ""),
        "missing completion": valid.split("\n")[0]!,
        "missing final": '{"type":"result","exitCode":0}',
        "only subagent": valid.replace(
          '"data":{',
          '"agentId":"child","data":{',
        ),
        "wrong final type": valid.replace('"content":"NONE"', '"content":42'),
      });
    for (const [name, raw] of Object.entries(cases))
      assert.throws(
        () => extractProviderOutput(lane, Buffer.from(raw)),
        ProviderTransportError,
        `${lane}/${name} was accepted`,
      );
  }
});

// oracle: TestCodexUnrecoveredErrorFails
test("negative: a Codex error with no later answer fails without warnings", () => {
  const reconnect =
    '{"type":"error","message":"Reconnecting... 2/5 (workspace routing discovery timed out)"}\n';
  const message = envelope("codex", "NONE").split("\n")[0] + "\n";
  const completion = '{"type":"turn.completed"}\n';
  for (const [name, raw] of Object.entries({
    "error then completion": reconnect + completion,
    "message then error": message + reconnect + completion,
    "error at end": message + reconnect,
  }))
    assert.throws(
      () => extractProviderOutput("codex", Buffer.from(raw)),
      (error) => {
        assert.ok(error instanceof ProviderTransportError, name);
        assert.match(
          error.message,
          /provider reported failure: error event with no later answer/,
          name,
        );
        assert.equal("final" in error, false, name);
        assert.equal("warnings" in error, false, name);
        return true;
      },
    );
});

// oracle: TestClaudeStructuredOutputRequiredWhenSchemaPassed
test("negative: a Claude lane with a schema requires a structured object from a successful result", async () => {
  const card = '{"provider":"claude","scores":{}}';
  const textOnly =
    '{"type":"result","subtype":"success","is_error":false,"result":"prose, not the card"}';
  const splice = (raw: string, value: string) =>
    raw.slice(0, -1) + `,"structured_output":${value}}`;
  await retained(splice(textOnly, card), async (stdoutPath) => {
    const result = await readOutput({
      lane: "claude",
      stdoutPath,
      jsonSchema: '{"type":"object"}',
    });
    assert.deepEqual(result.final, Buffer.from(card));
  });
  for (const [name, raw, want] of [
    ["absent", textOnly, "missing structured_output (absent)"],
    ["null", splice(textOnly, "null"), "missing structured_output (null)"],
    [
      "string",
      splice(textOnly, '"text"'),
      "missing structured_output (string)",
    ],
    [
      "error",
      splice(textOnly.replace('"is_error":false', '"is_error":true'), card),
      "missing successful result",
    ],
  ] as const)
    await retained(raw, async (stdoutPath) => {
      await assert.rejects(
        readOutput({
          lane: "claude",
          stdoutPath,
          jsonSchema: '{"type":"object"}',
        }),
        (error) => {
          assert.ok(error instanceof ProviderTransportError, name);
          assert.ok(error.message.includes(want), `${name}: ${error.message}`);
          return true;
        },
      );
    });
  const plain =
    '{"type":"result","subtype":"success","is_error":false,"result":"TEXT","structured_output":{"a":1}}';
  await retained(plain, async (stdoutPath) => {
    const result = await readOutput({ lane: "claude", stdoutPath });
    assert.deepEqual(result.final, Buffer.from("TEXT"));
  });
});

// oracle: TestCodexRecoveredErrorWarningText
test("negative: a recovered Codex error without text is named alone and a control character is kept raw", async () => {
  const raw =
    '{"type":"error","message":""}\n{"type":"error","message":"bell\\u0007"}\n' +
    codex;
  await retained(raw, async (stdoutPath) => {
    const result = await readOutput({ lane: "codex", stdoutPath });
    assert.deepEqual(result.final, Buffer.from("codex answer"));
    assert.deepEqual(result.warnings, [
      "recovered provider error",
      "recovered provider error: bell\x07",
    ]);
  });
});

test("single-parsed JsonValue stream matches direct parsing across lanes, compaction, and malformed tails", () => {
  const codexRaw = Buffer.from(
    '{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}\n' +
      '{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":5}}\n',
  );
  const codexParsed = parseJsonStream(codexRaw);
  assert.deepEqual(
    decodeOutput({ lane: "codex" }, codexRaw, codexParsed),
    decodeOutput({ lane: "codex" }, codexRaw),
  );

  // Malformed tail after turn.failed must still report provider failure first.
  const failedTail = Buffer.from('{"type":"turn.failed"}\n{broken');
  const failedParsed = parseJsonStream(failedTail);
  assert.throws(
    () => decodeRetainedOutput({ lane: "codex" }, failedTail, failedParsed),
    /invalid codex output: provider reported failure/,
  );

  // Claude trailing garbage after a single result reports expected one result document.
  const claudeTail = Buffer.from(`${claude}{broken`);
  assert.throws(
    () =>
      decodeRetainedOutput(
        { lane: "claude" },
        claudeTail,
        parseJsonStream(claudeTail),
      ),
    /expected one result document/,
  );

  // Agy compaction detection from pre-parsed stream matches raw bytes.
  const agyCompacted = Buffer.from(
    '{"event":"step_update","step_update":{"compacted":true}}\n' +
      '{"event":"result","result":{"status":"SUCCESS","response":"done"}}\n',
  );
  const agyParsed = parseJsonStream(agyCompacted);
  assert.equal(
    detectAgyCompaction(agyCompacted, agyParsed),
    detectAgyCompaction(agyCompacted),
  );
});

test("wrapped Claude stream-json transcripts decode free text and structured output across decodeOutput and decodeRetainedOutput", () => {
  const structuredBytes = '{ "z":1e+02, "a" : [ true, null ], "n":-0.0 }';
  const wrapped = Buffer.from(
    [
      '{"type":"command_lifecycle","state":"queued","session_id":"synthetic-session"}',
      '{"type":"command_lifecycle","state":"started","session_id":"synthetic-session"}',
      '{"type":"system","subtype":"init","session_id":"synthetic-session","tools":["TaskCreate"]}',
      '{"type":"command_lifecycle","state":"mid_step","session_id":"synthetic-session"}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"draft"}]}}',
      `{"type":"result","subtype":"success","is_error":false,"result":"wrapped answer","structured_output": \n ${structuredBytes}\t}`,
      '{"type":"command_lifecycle","state":"completed","session_id":"synthetic-session"}',
    ].join("\n"),
  );
  const parsed = parseJsonStream(wrapped);

  for (const [label, result] of [
    ["decodeOutput(omitted)", decodeOutput({ lane: "claude" }, wrapped)],
    ["decodeOutput(parsed)", decodeOutput({ lane: "claude" }, wrapped, parsed)],
    [
      "decodeRetainedOutput(omitted)",
      decodeRetainedOutput({ lane: "claude" }, wrapped),
    ],
    [
      "decodeRetainedOutput(parsed)",
      decodeRetainedOutput({ lane: "claude" }, wrapped, parsed),
    ],
  ] as const) {
    assert.deepEqual(result.final, Buffer.from("wrapped answer"), label);
    assert.deepEqual(result.warnings, [], label);
  }

  for (const [label, result] of [
    [
      "decodeOutput(schema, omitted)",
      decodeOutput({ lane: "claude", jsonSchema: "{}" }, wrapped),
    ],
    [
      "decodeOutput(schema, parsed)",
      decodeOutput({ lane: "claude", jsonSchema: "{}" }, wrapped, parsed),
    ],
    [
      "decodeRetainedOutput(schema, omitted)",
      decodeRetainedOutput({ lane: "claude", jsonSchema: "{}" }, wrapped),
    ],
    [
      "decodeRetainedOutput(schema, parsed)",
      decodeRetainedOutput(
        { lane: "claude", jsonSchema: "{}" },
        wrapped,
        parsed,
      ),
    ],
  ] as const) {
    assert.deepEqual(result.final, Buffer.from(structuredBytes), label);
    assert.deepEqual(result.warnings, [], label);
  }
});

test("negative: wrapped and invalid Claude command_lifecycle streams fail closed in decodeOutput and decodeRetainedOutput", () => {
  const sys = '{"type":"system","subtype":"init"}';
  const queued = '{"type":"command_lifecycle","state":"queued"}';
  const started = '{"type":"command_lifecycle","state":"started"}';
  const completed = '{"type":"command_lifecycle","state":"completed"}';
  const okResult =
    '{"type":"result","subtype":"success","is_error":false,"result":"ok","structured_output":{"ok":true}}';

  const cases: readonly {
    name: string;
    raw: string;
    message: string;
  }[] = [
    {
      name: "single-doc result + completed lifecycle",
      raw: `${okResult}\n${completed}`,
      message: "expected one result document",
    },
    {
      name: "single-doc result + broken tail",
      raw: `${okResult}\n{broken`,
      message: "expected one result document",
    },
    {
      name: "lifecycle-only",
      raw: `${queued}\n${started}`,
      message: "missing successful result",
    },
    {
      name: "missing-result with completed lifecycle",
      raw: `${sys}\n{"type":"assistant","message":{"content":[{"type":"text","text":"draft"}]}}\n${completed}`,
      message: "missing successful result",
    },
    {
      name: "missing-result duplicate type key",
      raw: `${sys}\n{"type":"other","type":"result","subtype":"success","is_error":false,"result":"ok","structured_output":{"ok":true}}`,
      message: "missing successful result",
    },
    {
      name: "missing-result case-folded type key",
      raw: `${sys}\n{"type":"bad","TYPE":"result","subtype":"success","is_error":false,"result":"ok","structured_output":{"ok":true}}`,
      message: "missing successful result",
    },
    {
      name: "missing-system queued + result",
      raw: `${queued}\n${okResult}`,
      message: "invalid event sequence",
    },
    {
      name: "missing-system queued + duplicate system key",
      raw: `${queued}\n{"type":"other","type":"system"}`,
      message: "invalid event sequence",
    },
    {
      name: "invalid-sequence second result",
      raw: `${queued}\n${sys}\n${okResult}\n${okResult}`,
      message: "invalid event sequence",
    },
    {
      name: "invalid-sequence trailing cancelled",
      raw: `${queued}\n${sys}\n${okResult}\n{"type":"command_lifecycle","state":"cancelled"}`,
      message: "invalid event sequence",
    },
    {
      name: "out-of-phase leading completed",
      raw: `${completed}\n${sys}\n${okResult}`,
      message: "expected one result document",
    },
    {
      name: "standalone duplicate type=system + result",
      raw: `{"type":"other","type":"system"}\n${okResult}`,
      message: "expected one result document",
    },
    {
      name: "mid-stream malformed JSON",
      raw: `${queued}\n${sys}\n{broken`,
      message:
        "invalid character 'b' looking for beginning of object key string",
    },
    {
      name: "trailing malformed literal after wrapped stream",
      raw: `${queued}\n${sys}\n${okResult}\n${completed}\nnulx`,
      message: "invalid character 'x' in literal null (expecting 'l')",
    },
  ];

  for (const item of cases) {
    const raw = Buffer.from(item.raw);
    const parsed = parseJsonStream(raw);
    for (const jsonSchema of [undefined, "{}"]) {
      const req = jsonSchema
        ? { lane: "claude", jsonSchema }
        : { lane: "claude" };
      assert.throws(
        () => decodeOutput(req, raw),
        (error) => {
          assert.ok(error instanceof ProviderTransportError, item.name);
          assert.equal(error.message, item.message, item.name);
          return true;
        },
      );
      assert.throws(
        () => decodeOutput(req, raw, parsed),
        (error) => {
          assert.ok(error instanceof ProviderTransportError, item.name);
          assert.equal(error.message, item.message, item.name);
          return true;
        },
      );
      assert.throws(
        () => decodeRetainedOutput(req, raw),
        (error) => {
          assert.ok(error instanceof ProviderTransportError, item.name);
          assert.equal(
            error.message,
            `invalid claude output: ${item.message}`,
            item.name,
          );
          return true;
        },
      );
      assert.throws(
        () => decodeRetainedOutput(req, raw, parsed),
        (error) => {
          assert.ok(error instanceof ProviderTransportError, item.name);
          assert.equal(
            error.message,
            `invalid claude output: ${item.message}`,
            item.name,
          );
          return true;
        },
      );
    }
  }
});
