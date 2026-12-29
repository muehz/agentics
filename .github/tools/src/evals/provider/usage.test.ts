import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decodeOutput, parseJsonStream, readOutput } from "./response.ts";
import { acceptedUsage } from "./usage.ts";

const message =
  '{"type":"item.completed","item":{"type":"agent_message","text":"answer","usage":{"input_tokens":77}}}';

test("observed usage counts only Codex completion and preserves retained bytes and warnings", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "evals-usage-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stdoutPath = join(dir, "stdout.json");
  const raw = Buffer.from(
    `{"type":"error","message":"retry"}\n${message}\n` +
      '{"type":"turn.completed","usage":{"input_tokens":9007199254740993,"output_tokens":0,"cached_input_tokens":3,"reasoning_output_tokens":2}}',
  );
  await writeFile(stdoutPath, raw);
  const output = await readOutput({ lane: "codex", stdoutPath });
  assert.deepEqual(await readFile(stdoutPath), raw);
  assert.deepEqual(output, {
    final: Buffer.from("answer"),
    warnings: ["recovered provider error: retry"],
    usage: {
      input_tokens: 9007199254740993n,
      output_tokens: 0n,
      tokens: 9007199254740993n,
      turns: 1n,
    },
  });
});

function codex(extra: string) {
  return decodeOutput(
    { lane: "codex" },
    Buffer.from(`${message}\n{"type":"turn.completed"${extra}}`),
  ).usage;
}

test("observed usage preserves one Codex turn and only independently valid int64 counts", () => {
  assert.deepEqual(codex(""), { turns: 1n });
  for (const invalid of [
    "-1",
    "1.0",
    "1e2",
    "9223372036854775808",
    '"22"',
    "null",
    "true",
    "{}",
    '2,"input_tokens":3',
  ]) {
    assert.deepEqual(
      codex(`,"usage":{"input_tokens":${invalid},"output_tokens":5}`),
      { output_tokens: 5n, turns: 1n },
      invalid,
    );
  }
  assert.deepEqual(
    codex(',"usage":{"input_tokens":5},"usage":{"output_tokens":2}'),
    { turns: 1n },
  );
  assert.deepEqual(
    codex(',"usage":{"input_tokens":9223372036854775807,"output_tokens":1}'),
    { input_tokens: 9223372036854775807n, output_tokens: 1n, turns: 1n },
  );
});

const forged = '{ "usage":{"input_tokens":91}, "num_turns":22 }';
const claude =
  '{"type":"result","subtype":"success","is_error":false,"result":"answer"';

test("observed usage takes Claude cumulative counts and both cache components from the final result", () => {
  const result = `${claude},"structured_output":${forged},"num_turns":3,"usage":{"input_tokens":2,"cache_creation_input_tokens":7,"cache_read_input_tokens":11,"output_tokens":4},"modelUsage":{"opaque":{"input_tokens":44}}}`;
  const stream = [
    '{"type":"system"}',
    '{"type":"assistant","message":{"usage":{"input_tokens":88}}}',
    result,
  ].join("\n");
  for (const raw of [result, stream]) {
    for (const jsonSchema of [undefined, "{}"]) {
      const output = decodeOutput(
        { lane: "claude", jsonSchema },
        Buffer.from(raw),
      );
      assert.deepEqual(output, {
        final: Buffer.from(jsonSchema ? forged : "answer"),
        warnings: [],
        usage: { input_tokens: 20n, output_tokens: 4n, tokens: 24n, turns: 3n },
      });
    }
  }
});

test("observed usage omits Claude input for malformed, duplicate, incomplete or overflowing cache sums", () => {
  for (const fields of [
    '"input_tokens":3,"cache_read_input_tokens":null',
    '"input_tokens":3,"cache_creation_input_tokens":2,"cache_creation_input_tokens":2',
    '"cache_creation_input_tokens":2',
    '"input_tokens":9223372036854775807,"cache_read_input_tokens":1',
  ]) {
    const raw = Buffer.from(
      `${claude},"num_turns":0,"usage":{${fields},"output_tokens":0}}`,
    );
    assert.deepEqual(
      decodeOutput({ lane: "claude" }, raw).usage,
      { output_tokens: 0n, turns: 0n },
      fields,
    );
  }
  const partial = Buffer.from(
    `${claude},"num_turns":2,"num_turns":3,"usage":{"input_tokens":2}}`,
  );
  assert.deepEqual(decodeOutput({ lane: "claude" }, partial).usage, {
    input_tokens: 2n,
  });
});

test("observed usage takes Claude cumulative counts and turns from command_lifecycle-wrapped streams", async (t) => {
  const result = `${claude},"structured_output":${forged},"num_turns":3,"usage":{"input_tokens":2,"cache_creation_input_tokens":7,"cache_read_input_tokens":11,"output_tokens":4},"modelUsage":{"opaque":{"input_tokens":44}}}`;
  const queued =
    '{"type":"command_lifecycle","state":"queued","session_id":"sess-synthetic"}';
  const started =
    '{"type":"command_lifecycle","state":"started","session_id":"sess-synthetic"}';
  const system =
    '{"type":"system","subtype":"init","session_id":"sess-synthetic"}';
  const assistant =
    '{"type":"assistant","message":{"usage":{"input_tokens":88,"output_tokens":99}}}';
  const midLifecycle =
    '{"type":"command_lifecycle","state":"running","session_id":"sess-synthetic"}';
  const completed =
    '{"type":"command_lifecycle","state":"completed","session_id":"sess-synthetic"}';
  const expectedUsage = {
    input_tokens: 20n,
    output_tokens: 4n,
    tokens: 24n,
    turns: 3n,
  };

  const wrappedStreams: readonly [string, string][] = [
    [
      "leading queued/started, mid lifecycle, trailing completed",
      [
        queued,
        started,
        system,
        assistant,
        midLifecycle,
        result,
        completed,
      ].join("\n"),
    ],
    [
      "leading queued/started, mid lifecycle, multiple trailing completed",
      [
        queued,
        started,
        system,
        assistant,
        midLifecycle,
        result,
        completed,
        completed,
      ].join("\n"),
    ],
    [
      "unwrapped leading system with trailing completed",
      [system, assistant, result, completed].join("\n"),
    ],
  ];

  for (const [label, text] of wrappedStreams) {
    const raw = Buffer.from(text);
    for (const jsonSchema of [undefined, "{}"]) {
      await t.test(
        `${label} decodeOutput (${jsonSchema ? "structured" : "free"})`,
        () => {
          const output = decodeOutput({ lane: "claude", jsonSchema }, raw);
          assert.deepEqual(output, {
            final: Buffer.from(jsonSchema ? forged : "answer"),
            warnings: [],
            usage: expectedUsage,
          });
        },
      );
    }
    await t.test(`${label} acceptedUsage (raw)`, () => {
      assert.deepEqual(acceptedUsage("claude", raw), expectedUsage);
    });
    await t.test(`${label} acceptedUsage (parsed)`, () => {
      assert.deepEqual(
        acceptedUsage("claude", raw, parseJsonStream(raw)),
        expectedUsage,
      );
    });
  }
});

test("observed usage returns undefined without throwing for malformed or invalidly framed Claude streams", async (t) => {
  const queued = '{"type":"command_lifecycle","state":"queued"}';
  const started = '{"type":"command_lifecycle","state":"started"}';
  const completed = '{"type":"command_lifecycle","state":"completed"}';
  const system = '{"type":"system","subtype":"init"}';
  const assistant =
    '{"type":"assistant","message":{"usage":{"input_tokens":88,"output_tokens":99}}}';
  const validResult = `${claude},"structured_output":${forged},"num_turns":3,"usage":{"input_tokens":2,"cache_creation_input_tokens":7,"cache_read_input_tokens":11,"output_tokens":4}}`;
  const usageFields =
    '"subtype":"success","is_error":false,"result":"answer","num_turns":3,"usage":{"input_tokens":2,"cache_creation_input_tokens":7,"cache_read_input_tokens":11,"output_tokens":4}';

  const rejected: readonly [string, string][] = [
    ["single result + broken JSON", `${validResult}\n{broken`],
    ["single result + trailing completed", `${validResult}\n${completed}`],
    ["single result + second result", `${validResult}\n${validResult}`],
    ["lifecycle-only queued + started", `${queued}\n${started}`],
    ["missing system: queued + result", `${queued}\n${validResult}`],
    [
      "missing system: queued + started + result + completed",
      `${queued}\n${started}\n${validResult}\n${completed}`,
    ],
    [
      "missing system: queued + duplicate type system + result + completed",
      `${queued}\n{"type":"system","type":"system"}\n${validResult}\n${completed}`,
    ],
    [
      "out-of-phase leading completed before system + result",
      `${completed}\n${system}\n${validResult}`,
    ],
    [
      "wrapped syntax error after result",
      `${queued}\n${system}\n${validResult}\n{broken`,
    ],
    [
      "wrapped syntax error after trailing completed",
      `${queued}\n${system}\n${validResult}\n${completed}\n{broken`,
    ],
    [
      "extra non-wrapper after wrapped result",
      `${queued}\n${system}\n${validResult}\n{"type":"other"}`,
    ],
    [
      "extra non-wrapper after unwrapped result",
      `${system}\n${validResult}\n{"type":"other"}`,
    ],
    [
      "second result in wrapped stream",
      `${queued}\n${system}\n${validResult}\n${validResult}`,
    ],
    [
      "second result before trailing completed",
      `${queued}\n${system}\n${validResult}\n${validResult}\n${completed}`,
    ],
    [
      "trailing cancelled state",
      `${queued}\n${system}\n${validResult}\n{"type":"command_lifecycle","state":"cancelled"}`,
    ],
    [
      "trailing queued state",
      `${queued}\n${system}\n${validResult}\n${queued}`,
    ],
    [
      "trailing started state",
      `${queued}\n${system}\n${validResult}\n${started}`,
    ],
    [
      "trailing missing state",
      `${queued}\n${system}\n${validResult}\n{"type":"command_lifecycle"}`,
    ],
    [
      "trailing non-string state",
      `${queued}\n${system}\n${validResult}\n{"type":"command_lifecycle","state":1}`,
    ],
    [
      "trailing duplicate state",
      `${queued}\n${system}\n${validResult}\n{"type":"command_lifecycle","state":"completed","state":"completed"}`,
    ],
    [
      "trailing duplicate type",
      `${queued}\n${system}\n${validResult}\n{"type":"command_lifecycle","type":"command_lifecycle","state":"completed"}`,
    ],
    [
      "missing result: system + assistant + completed",
      `${queued}\n${system}\n${assistant}\n${completed}`,
    ],
    [
      "missing result: duplicate other/result type",
      `${queued}\n${system}\n{"type":"other","type":"result",${usageFields}}\n${completed}`,
    ],
    [
      "missing result: duplicate result/result type",
      `${queued}\n${system}\n{"type":"result","type":"result",${usageFields}}\n${completed}`,
    ],
    [
      "missing result: case-folded TYPE",
      `${queued}\n${system}\n{"type":"bad","TYPE":"result",${usageFields}}\n${completed}`,
    ],
  ];

  for (const [label, text] of rejected) {
    const raw = Buffer.from(text);
    await t.test(`${label} (raw)`, () => {
      assert.equal(acceptedUsage("claude", raw), undefined);
    });
    await t.test(`${label} (parsed)`, () => {
      assert.equal(
        acceptedUsage("claude", raw, parseJsonStream(raw)),
        undefined,
      );
    });
  }
});

test("observed usage reads only Antigravity's plain or wrapped result, including a total without a full split", () => {
  const result = `{"status":"SUCCESS","response":"answer","structured_output":${forged},"num_turns":1,"usage":{"input_tokens":7,"total_tokens":10,"cached_tokens":8,"thinking_tokens":12}}`;
  const stream = [
    '{"event":"step_update","usage":{"input_tokens":300}}',
    `{"event":"result","result":${result},"num_turns":22,"usage":{"output_tokens":9}}`,
  ].join("\n");
  for (const raw of [result, stream]) {
    for (const outputSchemaPath of [undefined, "schema.json"]) {
      const output = decodeOutput(
        { lane: "agy", outputSchemaPath },
        Buffer.from(raw),
      );
      assert.deepEqual(output, {
        final: Buffer.from(outputSchemaPath ? forged : "answer"),
        warnings: [],
        usage: { input_tokens: 7n, tokens: 10n, turns: 1n },
      });
    }
  }
});

test("observed usage withholds only invalid or contradictory whole-call totals", () => {
  function agy(fields: string) {
    const raw = Buffer.from(
      `{"status":"SUCCESS","response":"answer","usage":{${fields}}}`,
    );
    return decodeOutput({ lane: "agy" }, raw).usage;
  }
  assert.deepEqual(agy('"input_tokens":10,"total_tokens":5'), {
    input_tokens: 10n,
  });
  assert.deepEqual(agy('"output_tokens":10,"total_tokens":5'), {
    output_tokens: 10n,
  });
  const split = '"input_tokens":10,"output_tokens":2';
  for (const invalid of [
    "11",
    "13",
    "null",
    "1.2e1",
    '12,"total_tokens":12',
    "9223372036854775808",
  ]) {
    assert.deepEqual(
      agy(`${split},"total_tokens":${invalid}`),
      { input_tokens: 10n, output_tokens: 2n },
      invalid,
    );
  }
  assert.deepEqual(agy(split), {
    input_tokens: 10n,
    output_tokens: 2n,
    tokens: 12n,
  });
  assert.deepEqual(agy('"total_tokens":0'), { tokens: 0n });
});

test("observed usage omits ambiguous terminal metadata without disturbing accepted answers", () => {
  const agy = '{"status":"SUCCESS","response":"answer","num_turns":2}';
  for (const [lane, raw] of [
    [
      "agy",
      `{"event":"step_update","event":"result","result":${agy},"num_turns":9}`,
    ],
    ["agy", `{"event":"result","result":{},"result":${agy}}`],
    ["claude", `${claude},"is_error":false,"num_turns":2}`],
    [
      "claude",
      `${claude},"Usage":{"input_tokens":2},"structured_output":${forged}}`,
    ],
    [
      "codex",
      `${message}\n{"type":"other","type":"turn.completed","usage":{"input_tokens":7}}`,
    ],
  ] as const) {
    assert.deepEqual(
      decodeOutput({ lane }, Buffer.from(raw)),
      {
        final: Buffer.from("answer"),
        warnings: [],
      },
      raw,
    );
  }
});

test("observed usage treats integer -0 as zero like retained costs", () => {
  assert.deepEqual(codex(',"usage":{"input_tokens":-0,"output_tokens":0}'), {
    input_tokens: 0n,
    output_tokens: 0n,
    tokens: 0n,
    turns: 1n,
  });
});

function copilot(events: string[], fields = "") {
  const raw = Buffer.from(
    [
      ...events,
      '{"type":"assistant.message","data":{"content":"answer","usage":{"inputTokens":77}}}',
      `{"type":"result","exitCode":0${fields}}`,
    ].join("\n"),
  );
  const output = decodeOutput({ lane: "copilot" }, raw);
  assert.deepEqual(output.final, Buffer.from("answer"));
  return output.usage;
}

const start = '{"type":"assistant.turn_start","data":{"turnId":"a"}}';
const end = '{"type":"assistant.turn_end","data":{"turnId":"a"}}';
const totalOnly = ',"usage":{"totalTokens":7,"premiumRequests":3}';

test("observed usage counts distinct ordered Copilot turns, ignoring child, tool and API events", () => {
  const noise = [
    '{"type":"assistant.turn_start","agentId":"child","data":{"turnId":"b"}}',
    '{"type":"assistant.turn_end","data":{"agentId":"child","turnId":"b"}}',
    '{"type":"assistant.turn_start","data":{"parentToolCallId":"tool","turnId":"a"}}',
    '{"type":"assistant.turn_end","agentId":"child","data":{"turnId":"other"}}',
    '{"type":"assistant.turn_end","DATA":{"AGENTID":"child","turnId":"other"}}',
    '{"type":"tool.execution_start","data":{"turnId":"tool","usage":{"inputTokens":33}}}',
    '{"type":"assistant.usage","data":{"inputTokens":123,"outputTokens":456}}',
  ];
  assert.equal(copilot(noise), undefined);
  assert.deepEqual(copilot(noise, totalOnly), { tokens: 7n });
  assert.deepEqual(
    copilot(
      [
        start,
        start,
        ...noise,
        end,
        end,
        start.replace('"a"', '"second"'),
        end.replace('"a"', '"second"'),
      ],
      totalOnly,
    ),
    { tokens: 7n, turns: 2n },
  );
});

test("observed usage deduplicates equivalent Copilot endpoints regardless of whitespace and object order", () => {
  const nested = "[".repeat(9000) + "null" + "]".repeat(9000);
  const events = [
    start,
    '{ "data" : { "turnId" : "a" }, "type" : "assistant.turn_start" }',
    `{"type":"assistant.turn_end","data":{"turnId":"a","extra":[{"n":9007199254740993,"value":${nested}},true]}}`,
    `{"data":{"extra":[{"value":${nested},"n":9007199254740993}, true], "turnId":"a"}, "type":"assistant.turn_end"}`,
  ];
  assert.deepEqual(copilot(events, totalOnly), { tokens: 7n, turns: 1n });
});

test("observed usage rejects ambiguous or conflicting Copilot endpoint metadata without rounding numbers", () => {
  const withExtra = (extra: string) =>
    `{"type":"assistant.turn_end","data":{"turnId":"a","extra":${extra}}}`;
  for (const [a, b] of [
    ["9007199254740992", "9007199254740993"],
    ["[1,2]", "[2,1]"],
    ['{"x":1,"x":1}', '{"x":1,"x":1}'],
    ['{"x":1,"y":1}', '{"x":1,"x":1}'],
  ] as const) {
    assert.deepEqual(copilot([start, withExtra(a), withExtra(b)], totalOnly), {
      tokens: 7n,
    });
  }
});

test("observed usage omits all Copilot turns on unmatched, blank or contradictory root endpoints", () => {
  for (const extra of [
    [start.replace('"a"', '"open"')],
    [end.replace('"a"', '"orphan"')],
    [end.replace('"a"', '"b"'), start.replace('"a"', '"b"')],
    [start.replace('"a"', '"  "'), end.replace('"a"', '"  "')],
    ['{"type":"assistant.turn_start","data":{}}'],
    ['{"type":"assistant.turn_start","type":"other","data":{"turnId":"b"}}'],
    ['{"type":"assistant.turn_end","data":{"turnId":"a","turnId":"a"}}'],
    [
      '{"type":"assistant.turn_end","data":{"turnId":"a","status":"different"}}',
    ],
    ['{"type":"assistant.turn_start","id":"different","data":{"turnId":"a"}}'],
  ]) {
    assert.deepEqual(
      copilot([start, end, ...extra], totalOnly),
      { tokens: 7n },
      extra.join("\n"),
    );
  }
});

test("observed usage requires nonblank Copilot turn IDs and matches them exactly", () => {
  assert.deepEqual(copilot([start.replace('"a"', '" a "'), end], totalOnly), {
    tokens: 7n,
  });
  const blank = '"\\u0085"';
  const events = [
    start,
    end,
    start.replace('"a"', blank),
    end.replace('"a"', blank),
  ];
  assert.deepEqual(copilot(events, totalOnly), { tokens: 7n });
});

function shutdown(metrics: string) {
  return `{"type":"session.shutdown","data":{"shutdownType":"routine","modelMetrics":{${metrics}}}}`;
}
const models =
  '"__proto__":{"usage":{"inputTokens":2,"outputTokens":0,"cacheReadTokens":8}},' +
  '"vendor/any:1":{"usage":{"inputTokens":3,"outputTokens":4,"reasoningTokens":9}}';
const routine = shutdown(models);

test("observed usage fills only absent Copilot splits from all opaque shutdown models", () => {
  const child = routine.replace('"data":', '"agentId":"child","data":');
  assert.deepEqual(copilot([child, routine]), {
    input_tokens: 5n,
    output_tokens: 4n,
    tokens: 9n,
  });
  assert.deepEqual(
    copilot([routine], ',"usage":{"inputTokens":0,"totalTokens":4}'),
    {
      input_tokens: 0n,
      output_tokens: 4n,
      tokens: 4n,
    },
  );
  assert.deepEqual(
    copilot([routine], ',"usage":{"outputTokens":1,"totalTokens":5}'),
    {
      input_tokens: 5n,
      output_tokens: 1n,
    },
  );
  assert.deepEqual(
    copilot([routine], ',"usage":{"inputTokens":10,"outputTokens":0}'),
    {
      input_tokens: 10n,
      output_tokens: 0n,
      tokens: 10n,
    },
  );
  assert.deepEqual(copilot([], ',"usage":{"inputTokens":10,"totalTokens":5}'), {
    input_tokens: 10n,
  });
});

test("observed usage requires complete independent Copilot model sums within int64", () => {
  for (const metrics of [
    models.replace('"inputTokens":2,', ""),
    models.replace('"inputTokens":2', '"inputTokens":2,"inputTokens":2'),
    models.replace('"inputTokens":2', '"inputTokens":2e1'),
    models.replace('"inputTokens":2', '"inputTokens":9223372036854775807'),
  ]) {
    assert.deepEqual(
      copilot([shutdown(metrics)]),
      { output_tokens: 4n },
      metrics,
    );
  }
  assert.deepEqual(
    copilot([
      shutdown(models.replace('"outputTokens":4', '"outputTokens":null')),
    ]),
    { input_tokens: 5n },
  );
});

test("observed usage ignores ambiguous, child, resumed or nonroutine Copilot shutdown summaries", () => {
  for (const events of [
    [routine, routine],
    [routine, '{"type":"session.resume"}'],
    [routine, '{"type":"other","type":"session.shutdown"}'],
    [routine.replace('"routine"', '"error"')],
    [routine.replace('"data":{', '"data":{"parentToolCallId":"tool",')],
    [routine.replace('"data":{', '"data":{"agentId":"child",')],
    [routine.replace('"data":{', '"data":{"agentId":"child","AGENTID":"",')],
    [routine.replace('"modelMetrics":', '"modelMetrics":{},"modelMetrics":')],
    [shutdown("")],
    [shutdown(models.replace("vendor/any:1", "__proto__"))],
    [shutdown(models + ',"missing":{}')],
    [shutdown(models.replace('"usage":', '"usage":{},"usage":'))],
  ]) {
    assert.deepEqual(
      copilot(events, totalOnly),
      { tokens: 7n },
      events.join("\n"),
    );
  }
});

test("observed usage never repairs invalid Copilot fields or ambiguous terminal usage from shutdown", () => {
  for (const value of [
    "null",
    '"7"',
    "-1",
    "1.0",
    "9223372036854775808",
    '1,"inputTokens":2',
  ]) {
    assert.deepEqual(
      copilot([routine], `,"usage":{"inputTokens":${value}}`),
      { output_tokens: 4n },
      value,
    );
  }
  for (const value of ["null", "[]", '{"inputTokens":7},"usage":{}']) {
    assert.deepEqual(
      copilot([start, end, routine], `,"usage":${value}`),
      { turns: 1n },
      value,
    );
  }
  assert.equal(copilot([routine], ',"agentId":"child"' + totalOnly), undefined);
  assert.deepEqual(
    copilot(
      [
        '{"type":"result","TYPE":"other","exitCode":0,"usage":{"totalTokens":77}}',
      ],
      totalOnly,
    ),
    { tokens: 7n },
  );
});
