import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { actions, ActionIndex } from "./actions.ts";
import {
  ErrQuoteAbsent,
  InventoryError,
  toWire,
  type Transcript,
} from "./bindings.ts";
import { marshal } from "../encoding/json-write.ts";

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
const fields =
  '"id":"a","command":"echo x","status":"completed","exit_code":0,"aggregated_output":"é😀"';
function event(item = `{"type":"command_execution",${fields}}`) {
  return `{"type":"item.completed","item":${item}}`;
}
function failure(raw: string, message: string | RegExp) {
  assert.throws(
    () => actions(transcript(raw), 1),
    typeof message === "string"
      ? { message }
      : (error) => error instanceof Error && message.test(error.message),
  );
}

// Go TestObservationActionsRetainCommandMetadata.
test("actions retain completed and failed command metadata", () => {
  const raw = [
    '{"type":"thread.started","thread_id":"synthetic"}',
    event(
      '{"type":"command_execution","id":"cmd-1","command":"read synthetic.txt","status":"completed","exit_code":0,"aggregated_output":"α\\n"}',
    ),
    event(
      '{"type":"command_execution","id":"cmd-2","command":"false","status":"failed","exit_code":7,"aggregated_output":""}',
    ),
    event('{"type":"agent_message","text":"I ran another command"}'),
    '{"type":"turn.completed"}',
  ].join("\n");
  assert.deepEqual(actions(transcript(raw), 1), [
    {
      event: 2,
      id: "cmd-1",
      command: "read synthetic.txt",
      status: "completed",
      exit_code: 0,
      output_bytes: Buffer.byteLength("α\n"),
      output_sha256: createHash("sha256").update("α\n").digest("hex"),
    },
    {
      event: 3,
      id: "cmd-2",
      command: "false",
      status: "failed",
      exit_code: 7,
      output_bytes: 0,
      output_sha256: createHash("sha256").update("").digest("hex"),
    },
  ]);
});

// Go TestObservationActionsPreserveDeclinedCommands.
test("actions retain declined commands and their negative exit code", () => {
  const raw = event(
    '{"type":"command_execution","id":"d","command":"denied synthetic command","status":"declined","exit_code":-1,"aggregated_output":""}',
  );
  assert.deepEqual(actions(transcript(raw), 1), [
    {
      event: 1,
      id: "d",
      command: "denied synthetic command",
      status: "declined",
      exit_code: -1,
      output_bytes: 0,
      output_sha256: createHash("sha256").update("").digest("hex"),
    },
  ]);
});

test("negative: action ordinals count every stream value", () => {
  const raw = `null{"type":"message"}${event()}${event()}`;
  const result = actions(transcript(raw), 1);
  assert.deepEqual(
    result.map((a) => a.event),
    [3, 4],
  );
  assert.equal(result[0]!.output_bytes, Buffer.byteLength("é😀"));
  assert.equal(
    result[0]!.output_sha256,
    createHash("sha256").update("é😀").digest("hex"),
  );
  assert.deepEqual(actions(transcript("x", "claude"), 1), []);
  assert.throws(() => actions(transcript("", "claude"), 0), {
    message: "observation actions turn out of range",
  });
});

test("negative: required command fields and raw integer exit codes", () => {
  for (const changed of [
    fields.replace('"id":"a",', ""),
    fields.replace('"id":"a"', '"id":"\u2003"'),
    fields.replace('"exit_code":0,', ""),
    fields.replace('"status":"completed"', '"status":"running"'),
    fields.replace('"aggregated_output":"é😀"', '"aggregated_output":null'),
  ]) {
    failure(
      `{}${event(`{"type":"command_execution",${changed}}`)}`,
      "observation command event 2 missing or invalid required fields",
    );
  }
  for (const code of [
    "1.0",
    "1e0",
    '"0"',
    "true",
    "{}",
    "[]",
    "9223372036854775808",
    "-9223372036854775809",
  ]) {
    failure(
      event(
        `{"type":"command_execution",${fields.replace('"exit_code":0', `"exit_code":${code}`)}}`,
      ),
      "observation command event 1 invalid exit code",
    );
  }
  for (const [code, expected] of [
    ["null", null],
    ["-1", -1],
    ["9223372036854775807", 9223372036854775807n],
  ] as const) {
    assert.equal(
      actions(
        transcript(
          event(
            `{"type":"command_execution",${fields.replace('"exit_code":0', `"exit_code":${code}`)}}`,
          ),
        ),
        1,
      )[0]!.exit_code,
      expected,
    );
  }
});

test("negative: event and item fields use typed ordered assignment", () => {
  const item = `{"type":"command_execution",${fields}}`;
  for (const types of [
    '"type":"skip","TYPE":"item.completed"',
    '"TYPE":"skip","type":"item.completed"',
    '"type":"item.completed","TYPE":null',
  ]) {
    assert.equal(actions(transcript(`{${types},"item":${item}}`), 1).length, 1);
  }
  for (const types of [
    '"type":"item.completed","TYPE":"skip"',
    '"TYPE":"item.completed","type":"skip"',
  ]) {
    assert.deepEqual(actions(transcript(`{${types},"item":${item}}`), 1), []);
  }
  for (const types of [
    '"type":1,"type":"item.completed"',
    '"type":"item.completed","TYPE":1',
  ]) {
    failure(
      `{${types},"item":${item}}`,
      /^observation actions event 1 JSON: json: cannot unmarshal number/,
    );
  }
  for (const types of [
    '"type":"skip","TYPE":"command_execution"',
    '"TYPE":"skip","type":"command_execution"',
    '"type":"command_execution","TYPE":null',
  ]) {
    assert.equal(
      actions(transcript(event(`{${types},${fields}}`)), 1).length,
      1,
    );
  }
  for (const types of [
    '"type":"command_execution","TYPE":"skip"',
    '"TYPE":"command_execution","type":"skip"',
  ]) {
    assert.deepEqual(actions(transcript(event(`{${types},${fields}}`)), 1), []);
  }
  for (const types of [
    '"type":1,"type":"command_execution"',
    '"type":"command_execution","type":1',
  ]) {
    failure(
      event(`{${types},${fields}}`),
      /^observation actions event 1 item: json: cannot unmarshal number/,
    );
  }
  for (const suffix of [
    '"ID":null',
    '"COMMAND":null',
    '"STATUS":null',
    '"AGGREGATED_OUTPUT":null',
  ]) {
    failure(
      event(`{"type":"command_execution",${fields},${suffix}}`),
      "observation command event 1 missing or invalid required fields",
    );
  }
  assert.equal(
    actions(
      transcript(event(`{"type":"command_execution","ID":null,${fields}}`)),
      1,
    )[0]!.id,
    "a",
  );
  for (const members of [`"id":1,${fields}`, `${fields},"ID":1`]) {
    failure(
      event(`{"type":"command_execution",${members}}`),
      /^observation command event 1 fields: json: cannot unmarshal number/,
    );
  }
});

test("negative: missing/null/non-object event and item behavior", () => {
  failure(
    '{"type":"item.completed"}',
    "observation actions event 1 item: unexpected end of JSON input",
  );
  assert.deepEqual(actions(transcript("null" + event("null")), 1), []);
  for (const value of ["1", '"x"', "true", "[]"]) {
    failure(value, /^observation actions event 1 JSON: json: cannot unmarshal/);
    failure(
      event(value),
      /^observation actions event 1 item: json: cannot unmarshal/,
    );
  }
});

test("negative: type diagnostics retain the incoming case variant", () => {
  failure(
    event(`{"type":"command_execution",${fields},"ID":1}`),
    "observation command event 1 fields: json: cannot unmarshal number into Go struct field .ID of type string",
  );
  failure(
    event('{"TYPE":1,"type":"command_execution"}'),
    "observation actions event 1 item: json: cannot unmarshal number into Go struct field .TYPE of type string",
  );
});

test("negative: raw item and exit-code duplicates preserve source order", () => {
  const item = `{"type":"command_execution",${fields}}`;
  assert.equal(
    actions(transcript(`{"type":"item.completed","item":1,"ITEM":${item}}`), 1)
      .length,
    1,
  );
  failure(
    `{"type":"item.completed","item":${item},"ITEM":1}`,
    /^observation actions event 1 item: json: cannot unmarshal number/,
  );
  assert.equal(
    actions(
      transcript(
        event(`{"type":"command_execution","EXIT_CODE":1e0,${fields}}`),
      ),
      1,
    )[0]!.exit_code,
    0,
  );
  failure(
    event(`{"type":"command_execution",${fields},"EXIT_CODE":1e0}`),
    "observation command event 1 invalid exit code",
  );
});

test("output digest uses decoded UTF-8 bytes including replacement characters", () => {
  for (const [encoded, decoded] of [
    ["\\ud800", "\ufffd"],
    ["\\ud800\\udc00", "𐀀"],
    ["\\u0000", "\0"],
    ["", ""],
  ]) {
    const result = actions(
      transcript(
        event(
          `{"type":"command_execution",${fields.replace("é😀", encoded!)}}`,
        ),
      ),
      1,
    )[0]!;
    assert.equal(result.output_bytes, Buffer.byteLength(decoded!));
    assert.equal(
      result.output_sha256,
      createHash("sha256").update(decoded!).digest("hex"),
    );
  }
});

test("negative: earlier event validation wins over later malformed input", () => {
  failure(
    '{"type":"item.completed"} x',
    "observation actions event 1 item: unexpected end of JSON input",
  );
  failure(
    event('{"type":"command_execution"}') + " x",
    "observation command event 1 missing or invalid required fields",
  );
  failure(
    "x" + event('{"type":"command_execution"}'),
    "observation actions event 1 JSON: invalid character 'x' looking for beginning of value",
  );
  failure(
    event() + " x",
    "observation actions event 2 JSON: invalid character 'x' looking for beginning of value",
  );
});

test("negative: action index caches the same failure and exposes no partial actions", () => {
  const idx = new ActionIndex(transcript(event() + " x"));
  let first: unknown;
  try {
    idx.action(1, 1);
  } catch (error) {
    first = error;
  }
  assert.ok(first instanceof Error);
  for (const lookup of [
    () => idx.action(1, 1),
    () => idx.actions(1),
    () => idx.action(1, 2),
    () => idx.action(1, 999),
  ]) {
    assert.throws(lookup, (error) => error === first);
  }
  assert.equal(idx.decodeCount(), 1);
  const good = new ActionIndex(transcript("{}" + event()));
  assert.equal(good.action(1, 2)?.id, "a");
  assert.equal(good.action(1, 1), undefined);
  assert.equal(good.actions(1).length, 1);
  assert.equal(good.decodeCount(), 1);
  for (let i = 0; i < 2; i++)
    assert.throws(() => good.action(2, 1), {
      message: "observation actions turn out of range",
    });
  assert.equal(good.decodeCount(), 2);
});

test("wire bindings preserve field order, omissions, null slices, and pointer values", () => {
  assert.equal(
    marshal(
      toWire("Case", {
        version: 1,
        asset: "a",
        scenario: "s",
        bank_sha256: "b",
        files: null,
        turns: [],
        assertions: [{ id: "x", text: "y" }],
        artifacts: [],
      }),
    ),
    '{"version":1,"asset":"a","scenario":"s","bank_sha256":"b","files":null,"turns":[],"assertions":[{"id":"x","text":"y"}]}',
  );
  const t = transcript("");
  t.turns![0]!.redactions = [{ name: "TOKEN", count: 2 }];
  t.turns![0]!.artifacts = [
    {
      file: "f",
      source: "s",
      path: "p",
      assertion_id: "a",
      present: false,
      bytes: 0,
      sha256: "",
      matches: null,
    },
  ];
  assert.equal(
    marshal(toWire("Transcript", t)),
    '{"inputs_sha256":"","version":1,"provider":"codex","requested_model":"","configuration":"","asset":"","scenario":"","case_sha256":"","bank_sha256":"","turns":[{"artifacts":[{"file":"f","source":"s","path":"p","assertion_id":"a","present":false,"bytes":0,"sha256":"","matches":null}],"user":"","assistant":"","raw_output":"","duration_ms":0,"redactions":[{"name":"TOKEN","count":2}]}]}',
  );
  assert.equal(
    marshal(
      toWire("Binding", {
        rubric_sha256: "r",
        inputs_sha256: "i",
        case_sha256: "c",
        transcript_sha256: "t",
        bank_sha256: "b",
      }),
    ),
    '{"rubric_sha256":"r","inputs_sha256":"i","case_sha256":"c","transcript_sha256":"t","bank_sha256":"b"}',
  );
  assert.equal(
    marshal(
      toWire("ArtifactDeclaration", {
        turn: 1,
        source: "s",
        path: "p",
        assertion_id: "a",
      }),
    ),
    '{"turn":1,"source":"s","path":"p","assertion_id":"a"}',
  );
  assert.equal(
    ErrQuoteAbsent.message,
    "observation citation quote absent from assistant output",
  );
  assert.equal(new InventoryError("inventory").message, "inventory");
});
