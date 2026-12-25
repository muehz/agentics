import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { marshal, sortedMap } from "../encoding/json-write.ts";
import { encodeByteString } from "../encoding/byte-string.ts";
import { ActionIndex } from "./actions.ts";
import {
  ErrQuoteAbsent,
  InventoryError,
  toWire,
  type Transcript,
} from "./bindings.ts";
import {
  digest,
  strictJSON,
  decodeCase,
  bankAssertions,
  scenarioBankAssertions,
  validateCitation,
} from "./validate.ts";

const bank = Buffer.from("## happy\nAssertions:\n- **a:** exact text\n");
function caseText(changes: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 1,
    asset: "skill",
    scenario: "happy",
    bank_sha256: digest(bank),
    files: ["input"],
    turns: ["do"],
    assertions: [{ id: "a", text: "exact text" }],
    ...changes,
  });
}
function transcript(
  raw = '{"type":"item.completed","item":{"type":"command_execution","id":"one","command":"echo ok","status":"completed","exit_code":0,"aggregated_output":"ok"}}',
): Transcript {
  return strictJSON(
    Buffer.from(
      JSON.stringify({
        provider: "codex",
        turns: [{ assistant: "the exact quote", raw_output: raw }],
      }),
    ),
    "Transcript",
  );
}
function cite(changes: Record<string, unknown> = {}): Buffer {
  return Buffer.from(
    JSON.stringify({
      turn: 1,
      quote: "exact quote",
      reason: "because",
      ...changes,
    }),
  );
}
function message(action: () => unknown): string {
  try {
    action();
    return "";
  } catch (error) {
    return (error as Error).message;
  }
}

test("digest, valid version 1 and version 2 cases", () => {
  assert.equal(
    digest(Buffer.from("abc")),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  assert.equal(
    decodeCase(Buffer.from(caseText()), bank, () => true).version,
    1,
  );
  const v2 = caseText({
    version: 2,
    artifacts: [
      { turn: 1, source: "input", path: "outputs/result", assertion_id: "a" },
    ],
  });
  assert.equal(
    decodeCase(Buffer.from(v2), bank, () => true).artifacts?.length,
    1,
  );
});

test("negative: actual case rejects duplicate, unknown and trailing input independently", () => {
  const valid = caseText();
  for (const [input, expected] of [
    [
      valid.replace('"version":1', '"version":1,"version":1'),
      'duplicate JSON property "version"',
    ],
    [
      valid.replace('"version":1', '"version":1,"extra":0'),
      'json: unknown field "extra"',
    ],
    [valid + " {}", "expected exactly one JSON value"],
  ])
    assert.equal(
      message(() => decodeCase(Buffer.from(input!), bank, () => true)),
      "observation case JSON: " + expected,
    );
});

test("negative: case validation order, inventory, paths and Go lowercase", () => {
  for (const [changes, expected] of [
    [{ version: 3 }, "observation case version must be 1 or 2"],
    [{ asset: "../x" }, "observation case asset is unsafe"],
    [{ scenario: "a/b" }, "observation case scenario is unsafe"],
    [{ bank_sha256: "bad" }, "observation bank digest mismatch"],
    [{ turns: [] }, "observation case requires 1..32 turns"],
    [{ turns: Array(33).fill("a") }, "observation case requires 1..32 turns"],
    [{ turns: ["\u0085"] }, "observation case blank turn"],
    [{ files: ["_eval/x"] }, 'observation case forbidden file "_eval/x"'],
    [{ files: ["PROMPT.md"] }, 'observation case forbidden file "PROMPT.md"'],
    [{ files: ["İ", "i"] }, 'observation case duplicate file "i"'],
    [{ files: ["Σ", "σ"] }, 'observation case duplicate file "σ"'],
    [{ files: ["K", "k"] }, 'observation case duplicate file "k"'],
    [{ assertions: [] }, "observation assertion inventory mismatch"],
    [
      { assertions: [{ id: "a", text: "wrong" }] },
      'observation assertion text mismatch for "a"',
    ],
  ] as const)
    assert.equal(
      message(() =>
        decodeCase(Buffer.from(caseText(changes)), bank, () => true),
      ),
      expected,
    );
  assert.equal(
    message(() => decodeCase(Buffer.from(caseText()), bank, null)),
    "observation case asset is unsafe",
  );
  for (const files of [
    ["ς", "σ"],
    ["ſ", "s"],
  ])
    assert.doesNotThrow(() =>
      decodeCase(Buffer.from(caseText({ files })), bank, () => true),
    );
  assert.doesNotThrow(() =>
    decodeCase(Buffer.from(caseText({ turns: ["\ufeff"] })), bank, () => true),
  );
  const two = Buffer.from(
    "## happy\nAssertions:\n- **a:** exact text\n- **b:** other\n",
  );
  assert.equal(
    message(() =>
      decodeCase(
        Buffer.from(
          caseText({
            bank_sha256: digest(two),
            assertions: [
              { id: "a", text: "exact text" },
              { id: "a", text: "exact text" },
            ],
          }),
        ),
        two,
        () => true,
      ),
    ),
    'observation duplicate assertion "a"',
  );
});

test("negative: bank inventory, fences, continuation, CRLF and declaration boundaries", () => {
  const text =
    "## happy\nAssertions:\n- **a:** one\n  two\n```\n- **hidden:** no\n```\n  dropped\n- **b:** three\nArtifacts:\n  ignored\n";
  const expected = new Map([
    ["a", "one two"],
    ["b", "three"],
  ]);
  assert.deepEqual(bankAssertions(Buffer.from(text), "happy"), expected);
  assert.deepEqual(
    bankAssertions(Buffer.from(text.replaceAll("\n", "\r\n")), "happy"),
    expected,
  );
  assert.equal(
    scenarioBankAssertions(Buffer.from("## happy\n"), "happy", false),
    null,
  );
  assert.deepEqual(
    scenarioBankAssertions(
      Buffer.from("## happy\nAssertions:\n"),
      "happy",
      false,
    ),
    new Map(),
  );
  for (const [text, expected] of [
    ["## other\n## other\n", 'observation duplicate bank section "other"'],
    [
      "## happy\nAssertions:\nAssertions:",
      "observation duplicate Assertions section",
    ],
    [
      "## happy\nAssertions:\n- **a:** one\n- **a:** two",
      'observation duplicate bank assertion "a"',
    ],
    [
      "## happy\nAssertions:\n- **a** text",
      "observation malformed bank assertion",
    ],
    [
      "## happy\nAssertions:\n- ** :** text",
      "observation malformed bank assertion",
    ],
    [
      "## happy\nAssertions:\n- **a:** \u0085",
      "observation malformed bank assertion",
    ],
  ])
    assert.equal(
      message(() => scenarioBankAssertions(Buffer.from(text!), "happy", false)),
      expected,
    );
  assert.equal(
    message(() =>
      bankAssertions(Buffer.from("## happy\nAssertions:\n"), "happy"),
    ),
    "observation bank scenario assertions missing",
  );
  const sub = Buffer.from(
    "## happy\n### first\nAssertions:\n- **a:** one\n### second\nAssertions:\n- **b:** two",
  );
  assert.deepEqual(
    scenarioBankAssertions(sub, "happy", true),
    new Map([
      ["a", "one"],
      ["b", "two"],
    ]),
  );
  assert.equal(
    message(() => scenarioBankAssertions(sub, "happy", false)),
    "observation duplicate Assertions section",
  );
});

test("a citation may reference a recorded todo list, but not a nonexistent event", () => {
  const t = transcript(
    '{"type":"item.completed","item":{"type":"command_execution","id":"one","command":"echo ok","status":"completed","exit_code":0,"aggregated_output":"ok"}}\n' +
      '{"type":"item.completed","item":{"id":"two","type":"todo_list","items":[{"text":"Step 1","completed":true}]}}',
  );
  const idx = new ActionIndex(t);
  assert.doesNotThrow(() =>
    validateCitation(
      cite({
        actions: [
          { turn: 1, event: 1 },
          { turn: 1, event: 2 },
        ],
      }),
      t,
      idx,
    ),
  );
  assert.equal(
    message(() =>
      validateCitation(cite({ actions: [{ turn: 1, event: 3 }] }), t, idx),
    ),
    "observation citation action event not found",
  );
});

test("negative: citations preserve quote identity, delayed action errors and cached failure precedence", () => {
  const t = transcript();
  const idx = new ActionIndex(t);
  assert.doesNotThrow(() =>
    validateCitation(cite({ actions: [{ turn: 1, event: 1 }] }), t, idx),
  );
  assert.doesNotThrow(() =>
    validateCitation(Buffer.from(JSON.stringify(cite().toString())), t, idx),
  );
  for (const actions of [null, {}, 42, [{ turn: "bad" }]])
    assert.throws(
      () => validateCitation(cite({ quote: "absent", actions }), t, idx),
      (error) => error === ErrQuoteAbsent,
    );
  for (const [changes, expected] of [
    [{ turn: 0 }, "observation citation turn out of range"],
    [{ quote: "\u0085" }, "observation citation empty quote"],
    [{ reason: " " }, "observation citation empty reason"],
    [{ actions: null }, "observation citation actions must be an array"],
    [
      { actions: [{ turn: 0, event: 1 }] },
      "observation citation action turn out of range",
    ],
    [
      { actions: [{ turn: 1, event: 2 }] },
      "observation citation action event not found",
    ],
    [
      {
        actions: [
          { turn: 1, event: 1 },
          { turn: 1, event: 1 },
        ],
      },
      "observation citation duplicate action reference",
    ],
  ] as const)
    assert.equal(
      message(() => validateCitation(cite(changes), t, idx)),
      expected,
    );
  const bad = transcript("{");
  const cached = new ActionIndex(bad);
  for (const event of ["9223372036854775807", "-9223372036854775808", "1"]) {
    const error = message(() =>
      validateCitation(
        Buffer.from(
          `{"turn":1,"quote":"exact quote","reason":"ok","actions":[{"turn":1,"event":${event}}]}`,
        ),
        bad,
        cached,
      ),
    );
    assert.equal(
      error,
      "observation citation action evidence: observation actions event 1 JSON: unexpected EOF",
    );
  }
  assert.equal(cached.decodeCount(), 1);
});

// Go TestCitationPreservesQuoteSentinel also checks wrapped InventoryError identity.
test("citation action errors preserve the InventoryError cause instance", (t) => {
  const tr = transcript();
  const index = new ActionIndex(tr);
  const inventory = new InventoryError("inventory");
  const lookup = t.mock.method(index, "action", () => {
    throw inventory;
  });
  try {
    assert.throws(
      () =>
        validateCitation(cite({ actions: [{ turn: 1, event: 1 }] }), tr, index),
      (error) => {
        assert.ok(error instanceof Error);
        assert.notEqual(error, inventory);
        assert.equal(
          error.message,
          "observation citation action evidence: inventory",
        );
        assert.ok(error.cause instanceof InventoryError);
        assert.equal(error.cause.message, "inventory");
        assert.equal(error.cause, inventory);
        return true;
      },
    );
  } finally {
    lookup.mock.restore();
  }
});

test("typed zero values, nullable slices, pointers and exact signed integers", () => {
  const c = strictJSON(Buffer.from("null"), "Case");
  assert.equal(c.version, 0);
  assert.equal(c.asset, "");
  assert.equal(c.files, null);
  assert.equal(
    message(() => decodeCase(Buffer.from("null"), bank, () => true)),
    "observation case version must be 1 or 2",
  );
  assert.deepEqual(
    strictJSON(Buffer.from('{"files":[null],"assertions":[null]}'), "Case")
      .assertions,
    [{ id: "", text: "" }],
  );
  assert.deepEqual(strictJSON(Buffer.from('{"files":[]}'), "Case").files, []);
  const t = strictJSON(
    Buffer.from(
      '{"version":9223372036854775807,"turns":[{"duration_ms":-9223372036854775808,"redactions":[{"count":9007199254740993}],"artifacts":[{"bytes":-9007199254740993,"present":null,"matches":false}]}]}',
    ),
    "Transcript",
  );
  assert.equal(t.version, 9223372036854775807n);
  assert.equal(t.turns![0]!.duration_ms, -9223372036854775808n);
  assert.equal(t.turns![0]!.redactions![0]!.count, 9007199254740993n);
  assert.equal(t.turns![0]!.artifacts![0]!.bytes, -9007199254740993n);
  assert.equal(t.turns![0]!.artifacts![0]!.present, null);
  assert.equal(t.turns![0]!.artifacts![0]!.matches, false);
});

// Expected messages were generated by Go's evidence.StrictJSON into
// *[]evidence.Artifact and **evidence.Binding.
test("negative: artifact lists and bindings decode strictly with Go diagnostics", () => {
  const artifacts = (text: string) =>
    strictJSON(Buffer.from(text), "Artifact[]");
  const binding = (text: string) => strictJSON(Buffer.from(text), "Binding");
  for (const [text, expected] of [
    [
      '[{"bytes":"x"}]',
      "json: cannot unmarshal string into Go struct field .0.bytes of type int",
    ],
    [
      '[{"bytes":1.5}]',
      "json: cannot unmarshal number 1.5 into Go struct field .0.bytes of type int",
    ],
    [
      '[{"present":1}]',
      "json: cannot unmarshal number into Go struct field .0.present of type bool",
    ],
    ['[{"zz":1}]', 'json: unknown field "zz"'],
    [
      "{}",
      "json: cannot unmarshal object into Go value of type []evidence.Artifact",
    ],
    ['[{"file":"a","File":"b"}]', 'duplicate JSON property "File"'],
    ["[] []", "expected exactly one JSON value"],
  ] as const)
    assert.equal(
      message(() => artifacts(text)),
      expected,
      text,
    );
  for (const [text, expected] of [
    ['{"zz":1}', 'json: unknown field "zz"'],
    [
      '{"rubric_sha256":1}',
      "json: cannot unmarshal number into Go struct field .rubric_sha256 of type string",
    ],
    [
      "[]",
      "json: cannot unmarshal array into Go value of type evidence.Binding",
    ],
  ] as const)
    assert.equal(
      message(() => binding(text)),
      expected,
      text,
    );

  assert.equal(artifacts("null"), null);
  assert.deepEqual(artifacts("[]"), []);
  const [zero] = artifacts("[null]")!;
  assert.equal(zero!.present, null);
  assert.equal(zero!.matches, null);
  const [big] = artifacts('[{"FILE":"f","bytes":9007199254740993}]')!;
  assert.equal(big!.file, "f");
  assert.equal(big!.bytes, 9007199254740993n);
  assert.equal(binding("null"), null);
  assert.deepEqual(binding('{"RUBRIC_SHA256":"x","case_sha256":null}'), {
    rubric_sha256: "x",
    inputs_sha256: "",
    case_sha256: "",
    transcript_sha256: "",
    bank_sha256: "",
  });
});

test("negative: JSON surrogate replacement cannot match raw bank bytes", () => {
  for (const [bytes, expected] of [
    [Buffer.from([0xff]), 'observation assertion text mismatch for "a"'],
    [Buffer.from("\ufffd"), ""],
  ] as const) {
    const rawBank = Buffer.concat([
      Buffer.from("## happy\nAssertions:\n- **a:** "),
      bytes,
      Buffer.from("\n"),
    ]);
    const input = caseText({
      bank_sha256: digest(rawBank),
      assertions: [{ id: "a", text: "sentinel" }],
    }).replace("sentinel", "\\udcff");
    assert.equal(
      strictJSON(Buffer.from(input), "Case").assertions![0]!.text,
      "\ufffd",
    );
    assert.equal(
      message(() => decodeCase(Buffer.from(input), rawBank, () => true)),
      expected,
    );
  }
});

test("raw assertion continuations retain bytes while fenced bytes stay excluded", () => {
  const rawBank = Buffer.concat([
    Buffer.from("## happy\nAssertions:\n- **a:** "),
    Buffer.from([0xff]),
    Buffer.from("\n  "),
    Buffer.from([0xfe]),
    Buffer.from("\n```\n"),
    Buffer.from([0xff]),
    Buffer.from("\n```\n  ignored\n"),
  ]);
  assert.deepEqual(
    encodeByteString(bankAssertions(rawBank, "happy").get("a")!),
    Buffer.from([0xff, 0x20, 0xfe]),
  );
});

type Request = {
  Kind:
    "Case" | "Transcript" | "decode" | "bank" | "bank-required" | "citation";
  Input?: string;
  Bank?: string;
  BankBytes?: string;
  Transcript?: string;
  Scenario?: string;
  Sub?: boolean;
};

test(
  "negative: raw bank bytes preserve recorded assertion identity and JSON map output",
  { timeout: 120000 },
  () => {
    const prefix = Buffer.from("## happy\nAssertions:\n- **a:** ");
    const malformed = Buffer.concat([
      prefix,
      Buffer.from([0xff]),
      Buffer.from("\n"),
    ]);
    const genuine = Buffer.concat([prefix, Buffer.from("\ufffd\n")]);
    const idLine = (id: Buffer, text: string) =>
      Buffer.concat([
        Buffer.from("- **"),
        id,
        Buffer.from(":** " + text + "\n"),
      ]);
    const header = Buffer.from("## happy\nAssertions:\n");
    const distinct = Buffer.concat([
      header,
      idLine(Buffer.from([0xff]), "ff"),
      idLine(Buffer.from([0xfe]), "fe"),
      idLine(Buffer.from("\ufffd"), "genuine"),
    ]);
    const duplicate = Buffer.concat([
      header,
      idLine(Buffer.from([0xff]), "one"),
      idLine(Buffer.from([0xff]), "two"),
    ]);
    const malformedHeaders = Buffer.concat([
      Buffer.from("## "),
      Buffer.from([0xff]),
      Buffer.from("\n## "),
      Buffer.from([0xfe]),
      Buffer.from("\n"),
      bank,
    ]);
    const repeatedHeader = Buffer.concat([
      Buffer.from("## "),
      Buffer.from([0xff]),
      Buffer.from("\n## "),
      Buffer.from([0xff]),
      Buffer.from("\n"),
    ]);
    const wrongHeader = Buffer.concat([
      Buffer.from("## "),
      Buffer.from([0xff]),
      Buffer.from("\nAssertions:\n- **a:** text\n"),
    ]);
    const requests: Request[] = [];
    for (const bytes of [malformed, genuine]) {
      const Input = caseText({
        bank_sha256: digest(bytes),
        assertions: [{ id: "a", text: "\ufffd" }],
      });
      requests.push({
        Kind: "decode",
        Input,
        BankBytes: bytes.toString("base64"),
      });
      requests.push({
        Kind: "bank-required",
        Scenario: "happy",
        BankBytes: bytes.toString("base64"),
      });
    }
    for (const bytes of [
      distinct,
      duplicate,
      malformedHeaders,
      repeatedHeader,
      wrongHeader,
    ])
      requests.push({
        Kind: "bank-required",
        Scenario: bytes === wrongHeader ? "\ufffd" : "happy",
        BankBytes: bytes.toString("base64"),
      });
    // Earlier semantic errors still win; malformed bank bytes are not blanket-invalid.
    requests.push({
      Kind: "decode",
      Input: caseText({ version: 3, bank_sha256: digest(malformed) }),
      BankBytes: malformed.toString("base64"),
    });
    requests.push({
      Kind: "decode",
      Input: caseText({ bank_sha256: "wrong" }),
      BankBytes: malformed.toString("base64"),
    });
    const expected = JSON.parse(
      readFileSync(
        new URL(
          "./fixtures/recorded-cases/raw-bank-assertions.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { Error: string; Value: string }[];
    assert.equal(
      expected[0]!.Error,
      'observation assertion text mismatch for "a"',
    );
    assert.equal(expected[2]!.Error, "");
    assert.equal(expected[4]!.Value, '{"�":"genuine","�":"fe","�":"ff"}');
    assert.equal(
      expected[5]!.Error,
      'observation duplicate bank assertion "\\xff"',
    );
    assert.equal(
      expected[7]!.Error,
      'observation duplicate bank section "\\xff"',
    );
    const differences: unknown[] = [];
    for (const [i, request] of requests.entries()) {
      const bytes = Buffer.from(request.BankBytes!, "base64");
      let Value = "";
      const Error = message(() => {
        if (request.Kind === "decode")
          Value = marshal(
            toWire(
              "Case",
              decodeCase(Buffer.from(request.Input!), bytes, () => true),
            ),
          );
        else {
          const result = bankAssertions(bytes, request.Scenario!);
          Value = marshal(sortedMap(Object.fromEntries(result)));
          if (i === 4) {
            assert.equal(result.size, 3);
            assert.equal(result.get("\ufffd"), "genuine");
          }
        }
      });
      if (
        Error !== expected[i]!.Error ||
        (!Error && Value !== expected[i]!.Value)
      )
        differences.push({
          i,
          actual: { Error, Value },
          expected: expected[i],
        });
    }
    assert.deepEqual(differences, []);
  },
);
test(
  "typed decoding and validators match recorded results",
  { timeout: 120000 },
  (t) => {
    const requests: Request[] = [];
    const add = (Kind: Request["Kind"], Input: string) =>
      requests.push({ Kind, Input });
    const values = [
      "null",
      '"x"',
      "true",
      "{}",
      "[]",
      "1",
      "1.0",
      "1e0",
      "-0",
      "9007199254740993",
      "-9007199254740993",
      "9223372036854775807",
      "-9223372036854775808",
      "9223372036854775808",
      "-9223372036854775809",
      '{"text":"1"}',
    ];
    for (const Kind of ["Case", "Transcript"] as const) {
      for (const value of values) add(Kind, value);
      for (const input of [
        "{}",
        '{"version":null}',
        '{"VERSION":1,"AſſET":"ok"}',
        '{"bankSHA256":"x"}',
        '{"bank_sha256":"x"}',
        '{"asset":false,"extra":0}',
        '{"extra":0,"asset":false}',
        '{"9":0,"2":0}',
        '{"version":false,"2":0}',
        '{"2":0,"version":false}',
      ])
        add(Kind, input);
    }
    for (const value of values) {
      for (const field of [
        "version",
        "asset",
        "files",
        "turns",
        "assertions",
        "artifacts",
      ])
        add("Case", `{"${field}":${value}}`);
      for (const input of [
        `{"files":[${value}]}`,
        `{"assertions":[${value}]}`,
        `{"assertions":[{"id":${value}}]}`,
        `{"artifacts":[{"turn":${value}}]}`,
      ])
        add("Case", input);
      for (const input of [
        `{"version":${value}}`,
        `{"turns":[${value}]}`,
        `{"turns":[{"duration_ms":${value}}]}`,
        `{"turns":[{"redactions":[{"count":${value}}]}]}`,
        `{"turns":[{"artifacts":[{"bytes":${value},"present":null,"matches":false}]}]}`,
        `{"turns":[{"artifacts":[{"present":${value}}]}]}`,
      ])
        add("Transcript", input);
    }
    for (const input of [
      '{"assertions":[{"id":false,"extra":0}]}',
      '{"assertions":[{"extra":0,"id":false}]}',
      '{"assertions":[{"ID":"x","id":"y"}]}',
      '{"turns":[null,"x"]}',
      '{"artifacts":[null]}',
      '{"files":[null,""]}',
    ])
      add("Case", input);
    for (const input of [
      '{"turns":[{"assistant":false,"extra":0}]}',
      '{"turns":[{"extra":0,"assistant":false}]}',
      '{"turns":[{"redactions":[{"NAME":"a","name":"b"}]}]}',
      '{"turns":[{"redactions":[{"NAME":"a","name":null,"COUNT":4,"count":null}]}]}',
      '{"turns":[{"redactions":[{"NAME":false,"name":"ok"}]}]}',
      '{"turns":[{"artifacts":[{"bytes":false,"extra":0}]}]}',
      '{"turns":[{"redactions":[null]}]}',
      '{"turns":[]}',
    ])
      add("Transcript", input);
    const tr = marshal(toWire("Transcript", transcript()));
    for (const value of values) {
      for (const field of ["turn", "quote", "reason", "actions"])
        requests.push({
          Kind: "citation",
          Transcript: tr,
          Input:
            `{"turn":1,"quote":"exact quote","reason":"ok"${field === "turn" || field === "quote" || field === "reason" ? "" : `,"${field}":${value}`}}`.replace(
              field === "turn"
                ? '"turn":1'
                : field === "quote"
                  ? '"quote":"exact quote"'
                  : field === "reason"
                    ? '"reason":"ok"'
                    : "NEVER",
              `"${field}":${value}`,
            ),
        });
      requests.push({
        Kind: "citation",
        Transcript: tr,
        Input: `{"turn":1,"quote":"exact quote","reason":"ok","actions":[{"turn":1,"event":${value}}]}`,
      });
    }
    for (const Input of [
      "null",
      "[]",
      "1",
      '"bad"',
      '"{}" {}',
      '"{}" INVALID',
      '"\\q"',
      '"\\uZZZZ"',
      '"unclosed',
      '{"turn":1,"quote":"absent","reason":"ok","actions":[{"event":false}]}',
      '{"turn":1,"quote":"exact quote","reason":"ok","actions":[null]}',
      '{"turn":1,"quote":"exact quote","reason":"ok","actions":[{"extra":0,"event":false}]}',
      '{"turn":1,"quote":"exact quote","reason":"ok","actions":[{"event":false,"extra":0}]}',
    ])
      requests.push({ Kind: "citation", Transcript: tr, Input });
    for (const files of [
      ["İ", "i"],
      ["ς", "σ"],
      ["ſ", "s"],
      ["K", "k"],
    ])
      requests.push({
        Kind: "decode",
        Input: caseText({ files }),
        Bank: bank.toString(),
      });
    for (const Input of [
      caseText(),
      caseText({
        version: 2,
        artifacts: [
          {
            turn: 1,
            source: "input",
            path: "outputs/result",
            assertion_id: "a",
          },
        ],
      }),
      caseText({ turns: Array(32).fill("x") }),
    ])
      requests.push({ Kind: "decode", Input, Bank: bank.toString() });
    for (const Input of [
      JSON.stringify(cite().toString()),
      "\u0085" + cite().toString() + "\u0085",
      JSON.stringify(cite().toString()) + "\u0085",
      '"{}" ]',
      '"{}" \'',
      '"{}" é',
      '"\\uD800"',
      '"\\uD800\\uDC00"',
    ])
      requests.push({ Kind: "citation", Transcript: tr, Input });
    for (const Kind of ["Case", "Transcript"] as const)
      for (const Input of [
        '{"version":false,"VERSION":1}',
        '{"version":false} [',
        '{"version":false} INVALID',
        '{"assertions":[{"iD":1,"ID":2}]}',
      ])
        add(Kind, Input);
    for (const field of [
      "ASSET",
      "AſſET",
      "Asset",
      "a_s_s_e_t",
      "bankSHA256",
      "bank-sha256",
      "BANK_SHA256",
    ])
      add("Case", `{"${field}":"x"}`);
    for (const Input of [
      '{"turns":[{"redactions":[{"name":"a","NAME":"b"}]}]}',
      '{"turns":[{"redactions":[{"count":false,"COUNT":4}]}]}',
      '{"turns":[{"redactions":[{"unknown":0,"count":false}]}]}',
      '{"turns":[{"redactions":[{"count":false,"unknown":0}]}]}',
      '{"turns":[{"redactions":[{"9":0,"2":0}]}]}',
      '{"turns":[{"artifacts":[{"bytes":1.0,"present":false}]}]}',
    ])
      add("Transcript", Input);
    for (const Bank of [
      "## happy\n",
      "## happy\nAssertions:\n",
      bank.toString(),
      bank.toString().replaceAll("\n", "\r\n"),
      "## no\n## no\n",
      "## happy\nAssertions:\n- **a:** one\n```\nx\n```\n  two",
    ])
      requests.push({ Kind: "bank", Bank, Scenario: "happy" });
    const results = JSON.parse(
      readFileSync(
        new URL(
          "./fixtures/recorded-cases/typed-decoding-and-validation.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { Error: string; Value: string }[];
    assert.equal(results.length, requests.length);
    assert.ok(
      requests.length >= 400,
      `only ${requests.length} recorded validation cases`,
    );
    t.diagnostic(`${requests.length} recorded validation cases`);
    const mismatches: unknown[] = [];
    for (const [i, r] of requests.entries()) {
      let value = "";
      const error = message(() => {
        const bytes = Buffer.from(r.Input ?? "");
        if (r.Kind === "Case")
          value = marshal(toWire("Case", strictJSON(bytes, "Case")));
        else if (r.Kind === "Transcript")
          value = marshal(
            toWire("Transcript", strictJSON(bytes, "Transcript")),
          );
        else if (r.Kind === "decode")
          value = marshal(
            toWire(
              "Case",
              decodeCase(bytes, Buffer.from(r.Bank!), () => true),
            ),
          );
        else if (r.Kind === "citation") {
          const t = strictJSON(Buffer.from(r.Transcript!), "Transcript");
          validateCitation(bytes, t, new ActionIndex(t));
          value = "null";
        } else {
          const result = scenarioBankAssertions(
            Buffer.from(r.Bank!),
            r.Scenario!,
            r.Sub ?? false,
          );
          value =
            result === null
              ? "null"
              : JSON.stringify(Object.fromEntries([...result].sort()));
        }
      });
      if (
        error !== results[i]!.Error ||
        (!error && value !== results[i]!.Value)
      )
        mismatches.push({
          request: r,
          actual: { error, value },
          expected: results[i],
        });
    }
    assert.deepEqual(mismatches, []);
  },
);

test("multi-citation todo validation memoizes per turn and invalidates on raw_output or provider mutation", () => {
  const events = [
    '{"type":"item.completed","item":{"type":"command_execution","id":"c1","command":"echo 1","status":"completed","exit_code":0,"aggregated_output":"1"}}',
    '{"type":"item.completed","item":{"id":"t1","type":"todo_list","items":[{"text":"A","completed":true}]}}',
    '{"type":"item.completed","item":{"id":"t2","type":"todo_list","items":[{"text":"B","completed":false}]}}',
    '{"type":"item.completed","item":{"id":"t3","type":"todo_list","items":[{"text":"C","completed":true}]}}',
  ].join("\n");
  const t = transcript(events);
  const idx = new ActionIndex(t);

  // Repeated citations against the same turn hit the memoized todo index.
  for (let i = 0; i < 4; i++) {
    assert.doesNotThrow(() =>
      validateCitation(
        cite({
          actions: [
            { turn: 1, event: 1 },
            { turn: 1, event: 2 },
            { turn: 1, event: 3 },
            { turn: 1, event: 4 },
          ],
        }),
        t,
        idx,
      ),
    );
  }
  assert.equal(
    message(() =>
      validateCitation(cite({ actions: [{ turn: 1, event: 5 }] }), t, idx),
    ),
    "observation citation action event not found",
  );

  // Mutating raw_output must invalidate the cached todo set for that turn.
  t.turns![0]!.raw_output =
    '{"type":"item.completed","item":{"type":"command_execution","id":"c1","command":"echo 1","status":"completed","exit_code":0,"aggregated_output":"1"}}';
  assert.equal(
    message(() =>
      validateCitation(
        cite({ actions: [{ turn: 1, event: 2 }] }),
        t,
        new ActionIndex(t),
      ),
    ),
    "observation citation action event not found",
  );

  // Mutating provider away from codex must also invalidate the cached todo set.
  t.turns![0]!.raw_output = events;
  assert.doesNotThrow(() =>
    validateCitation(
      cite({ actions: [{ turn: 1, event: 2 }] }),
      t,
      new ActionIndex(t),
    ),
  );
  t.provider = "claude";
  assert.equal(
    message(() =>
      validateCitation(
        cite({ actions: [{ turn: 1, event: 2 }] }),
        t,
        new ActionIndex(t),
      ),
    ),
    "observation citation action event not found",
  );
});
