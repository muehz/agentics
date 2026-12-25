import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import type {
  Artifact,
  ArtifactDeclaration,
  Case,
  Transcript,
} from "./bindings.ts";
import { toWire } from "./bindings.ts";
import { marshal } from "../encoding/json-write.ts";
import {
  artifactName,
  artifactStageName,
  declarationsForTurn,
  validateDeclarations,
  preflightArtifacts,
  validateStoredArtifacts,
  validateArtifactRecords,
  maxArtifacts,
  maxArtifactBytes,
  maxArtifactTotalBytes,
} from "./artifacts.ts";
import { FilesystemError } from "../platform/fs-error.ts";
import type { RootedOpener } from "../storage/read.ts";
import { decodeByteString } from "../encoding/byte-string.ts";

const declaration: ArtifactDeclaration = {
  turn: 1,
  source: "input",
  path: "outputs/a",
  assertion_id: "H-1",
};
function fixture(
  artifacts: ArtifactDeclaration[] | null = [{ ...declaration }],
): Case {
  return {
    version: 2,
    asset: "x",
    scenario: "happy",
    bank_sha256: "",
    files: ["input"],
    turns: ["do"],
    assertions: [{ id: "H-1", text: "equal" }],
    artifacts,
  };
}
function record(
  data = Buffer.from("abc"),
  changes: Partial<Artifact> = {},
): Artifact {
  return {
    file: artifactName("codex", 1, 0),
    source: "input",
    path: "outputs/a",
    assertion_id: "H-1",
    present: true,
    bytes: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
    matches: true,
    ...changes,
  };
}
function rootWith(
  data: Uint8Array | Error,
  calls: string[] = [],
): RootedOpener {
  return {
    async open(name) {
      calls.push(`open:${name}`);
      if (data instanceof Error) throw data;
      let position = 0;
      return {
        async read(buffer, offset, length) {
          const count = Math.min(length, data.length - position);
          buffer.set(data.subarray(position, position + count), offset);
          position += count;
          return { bytesRead: count };
        },
        async close() {
          calls.push("close");
        },
      };
    },
  };
}
const inputs = new Map([["input", Buffer.from("abc")]]);
const name = (i: number) => artifactName("codex", 1, i);
const absent = new FilesystemError("openat", "a", "not-exist", "missing");

test("negative: raw output bytes collide and overlap only at Go lowercase comparison", () => {
  const paths = [0xfe, 0xff].map(
    (byte) => "outputs/" + decodeByteString(Buffer.from([byte])),
  );
  paths.push("outputs/\ufffd");
  for (const left of paths)
    for (const right of paths) {
      const pair = (a: string, b: string) =>
        fixture([
          { ...declaration, path: a },
          { ...declaration, path: b },
        ]);
      assert.throws(() => validateDeclarations(pair(left, right)), {
        message: "observation artifact output path duplicate",
      });
      for (const [a, b] of [
        [left, right + "/child"],
        [left + "/child", right],
      ])
        assert.throws(() => validateDeclarations(pair(a!, b!)), {
          message: "observation artifact output paths overlap",
        });
    }
  assert.doesNotThrow(() =>
    validateDeclarations(
      fixture([
        { ...declaration, path: "outputs/\ud800\udc80" },
        { ...declaration, path: "outputs/\ufffd" },
      ]),
    ),
  );
});

test("exact integer metadata accepts bigint equivalents without rounding", async () => {
  const c = fixture([{ ...declaration, turn: 1n }]);
  assert.deepEqual(declarationsForTurn(c, 1), c.artifacts);
  await assert.doesNotReject(
    validateArtifactRecords(
      rootWith(Buffer.from("abc")),
      c.artifacts,
      [record(undefined, { bytes: 3n })],
      inputs,
      name,
      { bytes: 0 },
    ),
  );
  await assert.doesNotReject(
    validateArtifactRecords(
      rootWith(absent),
      c.artifacts,
      [
        record(undefined, {
          present: false,
          bytes: 0n,
          sha256: "",
          matches: false,
        }),
      ],
      inputs,
      name,
      { bytes: 0 },
    ),
  );
  const total = { bytes: 0 };
  await assert.rejects(
    validateArtifactRecords(
      rootWith(Buffer.from("abc")),
      c.artifacts,
      [record(undefined, { bytes: 9007199254740993n })],
      inputs,
      name,
      total,
    ),
    { message: "observation artifact digest or size mismatch" },
  );
  assert.equal(total.bytes, 3);
});
function transcript(
  provider = "codex",
  artifacts: Artifact[] | null = [record()],
): Transcript {
  return {
    version: 2,
    provider,
    requested_model: "",
    configuration: "",
    asset: "x",
    scenario: "happy",
    inputs_sha256: "",
    case_sha256: "",
    bank_sha256: "",
    turns: [
      { user: "", assistant: "", raw_output: "", duration_ms: 0, artifacts },
    ],
  };
}

test("negative: bigint version one follows declaration rejection and success rules", () => {
  for (const version of [1, 1n]) {
    assert.doesNotThrow(() =>
      validateDeclarations({ ...fixture(null), version }),
    );
    assert.throws(() => validateDeclarations({ ...fixture(), version }), {
      message: "observation version 1 cannot declare artifacts",
    });
  }
});

test("negative: bigint version two preserves provider rejection before malformed inputs", async () => {
  for (const version of [2, 2n]) {
    await assert.rejects(
      validateStoredArtifacts(
        rootWith(absent),
        { ...fixture(), version },
        transcript("claude"),
        Buffer.from("{"),
      ),
      { message: "observation version 2 supports Codex only" },
    );
    await assert.rejects(
      validateStoredArtifacts(
        rootWith(absent),
        { ...fixture(), version },
        transcript("claude"),
        Buffer.from('{"input":"YWJj"}'),
      ),
      { message: "observation version 2 supports Codex only" },
    );
  }
});

test(
  "negative: direct numeric and bigint artifact versions match recorded version behavior",
  { timeout: 120000 },
  async () => {
    const cases: { c: Case; t: Transcript; inputs: Buffer }[] = [];
    for (const version of [1, 2])
      for (const artifacts of [null, [{ ...declaration }]])
        for (const provider of ["claude", "codex"])
          for (const input of ['{"input":"YWJj"}', "{"])
            cases.push({
              c: { ...fixture(artifacts), version },
              t: { ...transcript(provider), turns: null },
              inputs: Buffer.from(input),
            });
    const results = JSON.parse(
      readFileSync(
        new URL(
          "./fixtures/recorded-cases/artifact-versions.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { Declarations: string; Stored: string }[];
    assert.equal(results.length, cases.length);
    const differences: unknown[] = [];
    for (const [i, { c, t, inputs }] of cases.entries())
      for (const version of [c.version, BigInt(c.version)]) {
        const direct = { ...c, version };
        assert.equal(
          marshal(toWire("Case", direct)),
          marshal(toWire("Case", c)),
        );
        const actual = { Declarations: "", Stored: "" };
        try {
          validateDeclarations(direct);
        } catch (error) {
          actual.Declarations = (error as Error).message;
        }
        try {
          await validateStoredArtifacts(rootWith(absent), direct, t, inputs);
        } catch (error) {
          actual.Stored = (error as Error).message;
        }
        if (
          actual.Declarations !== results[i]!.Declarations ||
          actual.Stored !== results[i]!.Stored
        )
          differences.push({
            i,
            version: String(version),
            representation: typeof version,
            actual,
            expected: results[i],
          });
      }
    assert.deepEqual(differences, []);
  },
);

test("names, limits, turn selection and empty slices", async () => {
  assert.equal(artifactName("codex", 1, 0), "codex.turn-001.artifact-001.bin");
  assert.equal(artifactStageName("capture", 31), "capture.artifact-032.bin");
  assert.equal(maxArtifacts, 32);
  assert.equal(maxArtifactBytes, 1 << 20);
  assert.equal(maxArtifactTotalBytes, 4 << 20);
  assert.deepEqual(
    declarationsForTurn(fixture([declaration, { ...declaration, turn: 2 }]), 2),
    [{ ...declaration, turn: 2 }],
  );
  assert.deepEqual(declarationsForTurn(fixture(null), 1), []);
  validateDeclarations({ ...fixture(null), version: 1 });
  preflightArtifacts(fixture(null), new Map());
  await validateArtifactRecords(rootWith(absent), null, null, new Map(), name, {
    bytes: 0,
  });
});

test("negative: overlapping outputs", () => {
  for (const paths of [
    ["outputs/a", "outputs/a/b"],
    ["outputs/a/b", "outputs/a"],
    ["outputs/A", "outputs/a/b"],
  ]) {
    assert.throws(
      () =>
        validateDeclarations(
          fixture(paths.map((path) => ({ ...declaration, path }))),
        ),
      { message: "observation artifact output paths overlap" },
    );
  }
  validateDeclarations(
    fixture([declaration, { ...declaration, path: "outputs/ab" }]),
  );
});

test("negative: declaration rules preserve their distinct diagnostics", () => {
  const cases: [Case, string][] = [
    [
      { ...fixture(), version: 1 },
      "observation version 1 cannot declare artifacts",
    ],
    [fixture([]), "observation version 2 requires 1..32 artifacts"],
    [
      fixture(Array.from({ length: 33 }, () => declaration)),
      "observation version 2 requires 1..32 artifacts",
    ],
    [
      { ...fixture(), files: ["outputs"] },
      "observation artifact outputs must be absent from supplied files",
    ],
    [
      { ...fixture(), files: ["OuTPuTs/a"] },
      "observation artifact outputs must be absent from supplied files",
    ],
    [
      fixture([{ ...declaration, turn: 0 }]),
      "observation artifact turn out of range",
    ],
    [
      fixture([{ ...declaration, turn: 2 }]),
      "observation artifact turn out of range",
    ],
    [
      fixture([{ ...declaration, source: "missing" }]),
      "observation artifact source must be a supplied file",
    ],
    [
      fixture([{ ...declaration, assertion_id: "unknown" }]),
      "observation artifact assertion ID unknown",
    ],
    [
      fixture([{ ...declaration, path: "data/x" }]),
      "observation artifact output path unsafe",
    ],
    [
      fixture([{ ...declaration, path: "outputs/../a" }]),
      "observation artifact output path unsafe",
    ],
    [
      fixture([declaration, { ...declaration, path: "outputs/A" }]),
      "observation artifact output path duplicate",
    ],
  ];
  for (const [c, message] of cases)
    assert.throws(() => validateDeclarations(c), { message });
  validateDeclarations(
    fixture(
      Array.from({ length: 32 }, (_, i) => ({
        ...declaration,
        path: `outputs/${i}`,
      })),
    ),
  );
});

test("negative: preflight distinguishes missing and empty and counts distinct sources", () => {
  assert.throws(() => preflightArtifacts(fixture(), new Map()), {
    message: "observation artifact source unavailable in configuration",
  });
  preflightArtifacts(fixture(), new Map([["input", Buffer.alloc(0)]]));
  preflightArtifacts(
    fixture(Array.from({ length: 32 }, () => declaration)),
    new Map([["input", Buffer.alloc(maxArtifactBytes)]]),
  );
  assert.throws(
    () =>
      preflightArtifacts(
        fixture(),
        new Map([["input", Buffer.alloc(maxArtifactBytes + 1)]]),
      ),
    { message: "observation artifact source exceeds per-file limit" },
  );
  const declarations = Array.from({ length: 5 }, (_, i) => ({
    ...declaration,
    source: `${i}`,
  }));
  const files = new Map(
    declarations.map((a) => [a.source, Buffer.alloc(maxArtifactBytes)]),
  );
  preflightArtifacts(fixture(declarations.slice(0, 4)), files);
  files.set("4", Buffer.alloc(1));
  assert.throws(() => preflightArtifacts(fixture(declarations), files), {
    message: "observation artifact sources exceed total limit",
  });
});

test("negative: record validation order, nullable metadata, digest and equality", async () => {
  const cases: [Artifact[] | null, string][] = [
    [null, "observation artifact declaration inventory mismatch"],
    [
      [record(undefined, { path: "outputs/wrong", file: "bad" })],
      "observation artifact metadata mismatch",
    ],
    [
      [record(undefined, { present: null })],
      "observation artifact metadata mismatch",
    ],
    [
      [record(undefined, { matches: null })],
      "observation artifact metadata mismatch",
    ],
    [
      [record(undefined, { file: "bad" })],
      "observation artifact retained filename mismatch",
    ],
    [
      [record(undefined, { sha256: "bad" })],
      "observation artifact digest or size mismatch",
    ],
    [
      [record(undefined, { bytes: 2 })],
      "observation artifact digest or size mismatch",
    ],
    [
      [record(undefined, { matches: false })],
      "observation artifact equality mismatch",
    ],
  ];
  for (const [records, message] of cases)
    await assert.rejects(
      validateArtifactRecords(
        rootWith(Buffer.from("abc")),
        [declaration],
        records,
        inputs,
        name,
        { bytes: 0 },
      ),
      { message },
    );
});

test("negative: equality callback is awaited before every read and propagates unchanged", async () => {
  const calls: string[] = [];
  const total = { bytes: 0 };
  await validateArtifactRecords(
    rootWith(Buffer.from("abc"), calls),
    [declaration],
    [record(undefined, { matches: false })],
    inputs,
    name,
    total,
    async (i, r) => {
      assert.equal(i, 0);
      assert.equal(r.matches, false);
      assert.equal(calls.length, 0);
      await Promise.resolve();
      calls.push("equal");
    },
  );
  assert.deepEqual(calls, ["equal", `open:${name(0)}`, "close"]);
  assert.equal(total.bytes, 3);
  const rejection = new Error("capture differs");
  const unopened: string[] = [];
  await assert.rejects(
    validateArtifactRecords(
      rootWith(Buffer.from("abc"), unopened),
      [declaration],
      [record()],
      inputs,
      name,
      { bytes: 0 },
      async () => {
        await Promise.resolve();
        throw rejection;
      },
    ),
    (error) => error === rejection,
  );
  assert.deepEqual(unopened, []);
  let absentCallback = false;
  await validateArtifactRecords(
    rootWith(absent),
    [declaration],
    [
      record(undefined, {
        present: false,
        bytes: 0,
        sha256: "",
        matches: false,
      }),
    ],
    inputs,
    name,
    { bytes: 0 },
    () => {
      absentCallback = true;
    },
  );
  assert.equal(absentCallback, true);
});

test("negative: missing artifacts require classified absence and zero metadata", async () => {
  const missing = record(undefined, {
    present: false,
    bytes: 0,
    sha256: "",
    matches: false,
  });
  await validateArtifactRecords(
    rootWith(absent),
    [declaration],
    [missing],
    inputs,
    name,
    { bytes: 7 },
  );
  for (const failure of [
    Buffer.alloc(0),
    new Error("ENOENT"),
    new FilesystemError("openat", "a", "permission", "denied"),
  ])
    await assert.rejects(
      validateArtifactRecords(
        rootWith(failure),
        [declaration],
        [missing],
        inputs,
        name,
        { bytes: 0 },
      ),
      { message: "observation missing artifact metadata inconsistent" },
    );
  for (const changes of [{ bytes: 1 }, { sha256: "x" }, { matches: true }])
    await assert.rejects(
      validateArtifactRecords(
        rootWith(absent),
        [declaration],
        [{ ...missing, ...changes }],
        inputs,
        name,
        { bytes: 0 },
      ),
      { message: "observation missing artifact metadata inconsistent" },
    );
  await assert.rejects(
    validateArtifactRecords(
      rootWith(absent),
      [declaration],
      [record()],
      inputs,
      name,
      { bytes: 0 },
    ),
    (error) =>
      error instanceof Error &&
      error.message ===
        `observation artifact retained bytes: open ${name(0)}: ${absent.message}` &&
      error.cause instanceof Error &&
      error.cause.cause === absent,
  );
});

test("negative: capture accounting mutates before total, digest and equality errors", async () => {
  for (const changes of [{ sha256: "wrong" }, { matches: false }]) {
    const total = { bytes: 5 };
    await assert.rejects(
      validateArtifactRecords(
        rootWith(Buffer.from("abc")),
        [declaration],
        [record(undefined, changes)],
        inputs,
        name,
        total,
      ),
    );
    assert.equal(total.bytes, 8);
  }
  const data = Buffer.alloc(maxArtifactBytes);
  const files = new Map([["input", data]]);
  const total = { bytes: 0 };
  for (let i = 0; i < 4; i++)
    await validateArtifactRecords(
      rootWith(data),
      [declaration],
      [record(data)],
      files,
      name,
      total,
    );
  assert.equal(total.bytes, maxArtifactTotalBytes);
  await assert.rejects(
    validateArtifactRecords(
      rootWith(Buffer.alloc(1)),
      [declaration],
      [record(Buffer.alloc(1))],
      files,
      name,
      total,
    ),
    { message: "observation artifact captures exceed total limit" },
  );
  assert.equal(total.bytes, maxArtifactTotalBytes + 1);
  await assert.rejects(
    validateArtifactRecords(
      rootWith(Buffer.alloc(maxArtifactBytes + 1)),
      [declaration],
      [record()],
      files,
      name,
      { bytes: 0 },
    ),
    {
      message: `observation artifact retained bytes: read ${name(0)}: input exceeds ${maxArtifactBytes}-byte limit`,
    },
  );
  await validateArtifactRecords(
    rootWith(Buffer.alloc(0)),
    [declaration],
    [record(Buffer.alloc(0))],
    new Map(),
    name,
    { bytes: 0 },
  );
});

test("stored artifact validation decodes inputs and rejects provider first", async () => {
  await assert.rejects(
    validateStoredArtifacts(
      rootWith(absent),
      fixture(),
      transcript("claude"),
      Buffer.from("bad"),
    ),
    { message: "observation version 2 supports Codex only" },
  );
  await validateStoredArtifacts(
    rootWith(Buffer.from("abc")),
    fixture(),
    transcript(),
    Buffer.from('{"input":"YWJj"}'),
  );
});

test("negative: stored captures count repeated sources across transcript turns", async () => {
  const data = Buffer.alloc(maxArtifactBytes);
  const c = fixture(
    Array.from({ length: 5 }, (_, i) => ({
      ...declaration,
      turn: i + 1,
      path: `outputs/${i}`,
    })),
  );
  c.turns = Array(5).fill("do");
  const t = transcript();
  t.turns = c.artifacts!.map((a, i) => ({
    user: "",
    assistant: "",
    raw_output: "",
    duration_ms: 0,
    artifacts: [
      record(data, { path: a.path, file: artifactName("codex", i + 1, 0) }),
    ],
  }));
  const calls: string[] = [];
  const root = rootWith(data, calls);
  const bytes = Buffer.from(JSON.stringify({ input: data.toString("base64") }));
  await validateStoredArtifacts(
    root,
    { ...c, artifacts: c.artifacts!.slice(0, 4) },
    { ...t, turns: t.turns!.slice(0, 4) },
    bytes,
  );
  assert.equal(calls.filter((call) => call.startsWith("open:")).length, 4);
  await assert.rejects(validateStoredArtifacts(root, c, t, bytes), {
    message: "observation artifact captures exceed total limit",
  });
  assert.equal(calls.filter((call) => call.startsWith("open:")).length, 9);
});

test("negative: read and close failures retain causes and never count partial data", async () => {
  for (const operation of ["read", "close"] as const) {
    const cause = new FilesystemError(
      operation,
      "capture",
      "permission",
      "denied",
    );
    let closes = 0;
    const root: RootedOpener = {
      async open() {
        let read = false;
        return {
          async read(buffer) {
            if (operation === "read") throw cause;
            if (read) return { bytesRead: 0 };
            read = true;
            buffer[0] = 1;
            return { bytesRead: 1 };
          },
          async close() {
            closes++;
            if (operation === "close") throw cause;
          },
        };
      },
    };
    const total = { bytes: 4 };
    await assert.rejects(
      validateArtifactRecords(
        root,
        [declaration],
        [record()],
        inputs,
        name,
        total,
      ),
      (error) =>
        error instanceof Error &&
        error.message.startsWith("observation artifact retained bytes: ") &&
        error.cause instanceof Error &&
        error.cause.cause === cause,
    );
    assert.equal(closes, 1);
    assert.equal(total.bytes, 4);
    const missing = record(undefined, {
      present: false,
      bytes: 0,
      sha256: "",
      matches: false,
    });
    await assert.rejects(
      validateArtifactRecords(
        root,
        [declaration],
        [missing],
        inputs,
        name,
        total,
      ),
      { message: "observation missing artifact metadata inconsistent" },
    );
    assert.equal(total.bytes, 4);
  }
});

test("negative: inventory and metadata checks precede callbacks and all opening", async () => {
  const calls: string[] = [];
  const root = rootWith(absent, calls);
  const callback = () => {
    calls.push("callback");
    throw new Error("wrong precedence");
  };
  for (const [records, message] of [
    [[], "observation artifact declaration inventory mismatch"],
    [
      [record(undefined, { source: "wrong", file: "wrong" })],
      "observation artifact metadata mismatch",
    ],
    [
      [record(undefined, { assertion_id: "wrong" })],
      "observation artifact metadata mismatch",
    ],
    [
      [record(undefined, { file: "wrong" })],
      "observation artifact retained filename mismatch",
    ],
  ] as [Artifact[], string][]) {
    await assert.rejects(
      validateArtifactRecords(
        root,
        [declaration],
        records,
        inputs,
        name,
        { bytes: 0 },
        callback,
      ),
      { message },
    );
    assert.deepEqual(calls, []);
  }
  await assert.rejects(
    validateStoredArtifacts(
      root,
      fixture([]),
      transcript(),
      Buffer.from("bad"),
    ),
    {
      message:
        "observation artifact retained inputs: invalid character 'b' looking for beginning of value",
    },
  );
  await assert.rejects(
    validateStoredArtifacts(root, fixture([]), transcript(), Buffer.from("{}")),
    { message: "observation version 2 requires 1..32 artifacts" },
  );
  await assert.rejects(
    validateStoredArtifacts(root, fixture(), transcript(), Buffer.from("{}")),
    { message: "observation artifact source unavailable in configuration" },
  );
  assert.deepEqual(calls, []);
});

test("negative: retained input bytes preserve Go invalid UTF-8 replacement and diagnostics", async () => {
  for (const [raw, key] of [
    [[0xff], "�"],
    [[0xc3], "�"],
    [[0xe1, 0x80], "��"],
    [[0xc0, 0xaf], "��"],
    [[0xed, 0xa0, 0x80], "���"],
    [[0xf4, 0x90, 0x80, 0x80], "����"],
    [[0xef, 0xbf, 0xbd], "�"],
  ] as [number[], string][]) {
    const c = { ...fixture([{ ...declaration, source: key }]), files: [key] };
    const retained = Buffer.concat([
      Buffer.from('{"'),
      Buffer.from(raw),
      Buffer.from('":""}'),
    ]);
    await validateStoredArtifacts(
      rootWith(Buffer.alloc(0)),
      c,
      transcript("codex", [record(Buffer.alloc(0), { source: key })]),
      retained,
    );
  }
  await assert.rejects(
    validateStoredArtifacts(
      rootWith(absent),
      fixture(),
      transcript(),
      Buffer.from([0xff]),
    ),
    {
      message:
        "observation artifact retained inputs: invalid character '\\xff' looking for beginning of value",
    },
  );
});

// Go 1.27.3 json.Unmarshal into map[string][]byte; generated through the Go overlay runner.
const byteMapVectors: [string, string, string | null][] = [
  ["é", "invalid character 'é' looking for beginning of value", null],
  ["😀", "invalid character '😀' looking for beginning of value", null],
  ['"\\é"', 'invalid escape sequence "\\\\\\xc3" in string', null],
  ['{"input":null}é', "invalid character 'é' after top-level value", null],
  [
    '{"x":"\\u123é"}',
    'invalid escape sequence "\\\\u123\\xc3" in string',
    null,
  ],
  ['"\u0001"', "invalid character '\\x01' in string", null],
  ["1.e", "invalid character 'e' in numeric literal", null],
  ["1eX", "invalid character 'X' in numeric literal", null],
  [
    '{"":"!"}',
    "json: cannot unmarshal string into Go value of type []uint8: illegal base64 data at input byte 0",
    null,
  ],
  [
    '{"a/b":[1.0]}',
    "json: cannot unmarshal number 1.0 into .a~1b.0 of type uint8",
    null,
  ],
  [
    '{"a~b":[true]}',
    "json: cannot unmarshal bool into .a~0b.0 of type uint8",
    null,
  ],
  [
    '{"a/b":"!"}',
    "json: cannot unmarshal string into Go struct field .a~1b of type []uint8: illegal base64 data at input byte 0",
    null,
  ],
  [
    '{"a~b":"!"}',
    "json: cannot unmarshal string into Go struct field .a~0b of type []uint8: illegal base64 data at input byte 0",
    null,
  ],
  ["null", "", null],
  ["{}", "", null],
  ['{"input":"YWJj"}', "", "YWJj"],
  ['{"input":[97,98,99]}', "", "YWJj"],
  ['{"input":null}', "", null],
  ['{"input":[]}', "", ""],
  ['{"input":""}', "", ""],
  ['{"input":"AA=="}', "", "AA=="],
  ['{"input":"AB=="}', "", "AA=="],
  ['{"input":"YWJ="}', "", "YWI="],
  ['{"input":"YQ==\\r\\n"}', "", "YQ=="],
  ['{"input":"Y\\r\\nQ=="}', "", "YQ=="],
  [
    '{"input":"YQ"}',
    "json: cannot unmarshal string into Go struct field .input of type []uint8: illegal base64 data at input byte 0",
    null,
  ],
  [
    '{"input":"YQ="}',
    "json: cannot unmarshal string into Go struct field .input of type []uint8: illegal base64 data at input byte 3",
    null,
  ],
  [
    '{"input":"YQ==="}',
    "json: cannot unmarshal string into Go struct field .input of type []uint8: illegal base64 data at input byte 4",
    null,
  ],
  [
    '{"input":"YQ==x"}',
    "json: cannot unmarshal string into Go struct field .input of type []uint8: illegal base64 data at input byte 4",
    null,
  ],
  [
    '{"input":"Y Q=="}',
    "json: cannot unmarshal string into Go struct field .input of type []uint8: illegal base64 data at input byte 1",
    null,
  ],
  [
    '{"input":"YQ-_"}',
    "json: cannot unmarshal string into Go struct field .input of type []uint8: illegal base64 data at input byte 2",
    null,
  ],
  [
    '{"input":"é"}',
    "json: cannot unmarshal string into Go struct field .input of type []uint8: illegal base64 data at input byte 0",
    null,
  ],
  [
    '{"input":"=AAA"}',
    "json: cannot unmarshal string into Go struct field .input of type []uint8: illegal base64 data at input byte 0",
    null,
  ],
  [
    '{"input":"Y=AA"}',
    "json: cannot unmarshal string into Go struct field .input of type []uint8: illegal base64 data at input byte 1",
    null,
  ],
  [
    '{"input":"YQ=A"}',
    "json: cannot unmarshal string into Go struct field .input of type []uint8: illegal base64 data at input byte 2",
    null,
  ],
  [
    '{"input":"YQ=\\nA"}',
    "json: cannot unmarshal string into Go struct field .input of type []uint8: illegal base64 data at input byte 3",
    null,
  ],
  [
    '{"input":"YQ=\\n"}',
    "json: cannot unmarshal string into Go struct field .input of type []uint8: illegal base64 data at input byte 4",
    null,
  ],
  [
    '{"input":"Y\\n"}',
    "json: cannot unmarshal string into Go struct field .input of type []uint8: illegal base64 data at input byte 1",
    null,
  ],
  [
    '{"input":"YWJjY"}',
    "json: cannot unmarshal string into Go struct field .input of type []uint8: illegal base64 data at input byte 4",
    null,
  ],
  [
    '{"input":"YWJj\\nY"}',
    "json: cannot unmarshal string into Go struct field .input of type []uint8: illegal base64 data at input byte 5",
    null,
  ],
  ['{"input":[0,255,null]}', "", "AP8A"],
  [
    '{"input":[-0]}',
    "json: cannot unmarshal number -0 into .input.0 of type uint8",
    "AA==",
  ],
  [
    '{"input":[256]}',
    "json: cannot unmarshal number 256 into .input.0 of type uint8",
    "AA==",
  ],
  [
    '{"input":[-1]}',
    "json: cannot unmarshal number -1 into .input.0 of type uint8",
    "AA==",
  ],
  [
    '{"input":[1.0]}',
    "json: cannot unmarshal number 1.0 into .input.0 of type uint8",
    "AA==",
  ],
  [
    '{"input":[1e0]}',
    "json: cannot unmarshal number 1e0 into .input.0 of type uint8",
    "AA==",
  ],
  [
    '{"input":[18446744073709551616]}',
    "json: cannot unmarshal number 18446744073709551616 into .input.0 of type uint8",
    "AA==",
  ],
  [
    '{"input":[true]}',
    "json: cannot unmarshal bool into .input.0 of type uint8",
    "AA==",
  ],
  [
    '{"input":["YQ=="]}',
    "json: cannot unmarshal string into .input.0 of type uint8",
    "AA==",
  ],
  [
    '{"input":[{}]}',
    "json: cannot unmarshal object into .input.0 of type uint8",
    "AA==",
  ],
  [
    '{"input":[[]]}',
    "json: cannot unmarshal array into .input.0 of type uint8",
    "AA==",
  ],
  [
    '{"input":1}',
    "json: cannot unmarshal number into Go struct field .input of type []uint8",
    null,
  ],
  [
    '{"input":false}',
    "json: cannot unmarshal bool into Go struct field .input of type []uint8",
    null,
  ],
  [
    '{"input":{}}',
    "json: cannot unmarshal object into Go struct field .input of type []uint8",
    null,
  ],
  [
    "[]",
    "json: cannot unmarshal array into Go value of type map[string][]uint8",
    null,
  ],
  [
    '"x"',
    "json: cannot unmarshal string into Go value of type map[string][]uint8",
    null,
  ],
  [
    "true",
    "json: cannot unmarshal bool into Go value of type map[string][]uint8",
    null,
  ],
  [
    "1",
    "json: cannot unmarshal number into Go value of type map[string][]uint8",
    null,
  ],
  [
    '{"input":false,"input":"YWJj"}',
    "json: cannot unmarshal bool into Go struct field .input of type []uint8",
    "YWJj",
  ],
  [
    '{"input":"!","input":"YWJj"}',
    "json: cannot unmarshal string into Go struct field .input of type []uint8: illegal base64 data at input byte 0",
    "YWJj",
  ],
  [
    '{"input":false,"other":"!"}',
    "json: cannot unmarshal bool into Go struct field .input of type []uint8",
    null,
  ],
  [
    '{"input":"!","other":false}',
    "json: cannot unmarshal string into Go struct field .input of type []uint8: illegal base64 data at input byte 0",
    null,
  ],
  [
    '{"input":"wrong","input":null}',
    "json: cannot unmarshal string into Go struct field .input of type []uint8: illegal base64 data at input byte 4",
    null,
  ],
  ['{"input":"YWJj","INPUT":"ZGVm"}', "", "YWJj"],
  ['{"input":"ZGVm","input":"YWJj"}', "", "YWJj"],
  ['{"input":"YWJj","input":null}', "", null],
  ['{"input":[null,98,99],"input":[97,null,99]}', "", "YQBj"],
  [
    '{"input":false,}',
    "invalid character '}' looking for beginning of object key string",
    null,
  ],
  [
    '{"input":false} trailing',
    "invalid character 't' after top-level value",
    null,
  ],
  ["{} {}", "invalid character '{' after top-level value", null],
  ["", "unexpected end of JSON input", null],
  ["{", "unexpected end of JSON input", null],
  ['{"input":', "unexpected end of JSON input", null],
  ['{"input":"x}', "unexpected end of JSON input", null],
  [
    '{"input":[1,]}',
    "invalid character ']' looking for beginning of value",
    null,
  ],
  ['{"input":"\\x"}', "invalid escape sequence `\\x` in string", null],
  [
    '{"input":truX}',
    "invalid character 'X' in literal true (expecting 'e')",
    null,
  ],
  ['{"input":[1 2]}', "invalid character '2' after array element", null],
  [
    '{"input":null "x":1}',
    "invalid character '\"' after object key:value pair",
    null,
  ],
  [
    '{"input":"!","later":[1,]}',
    "invalid character ']' looking for beginning of value",
    null,
  ],
];
test("negative: retained-input Go byte-map oracle covers syntax, types, duplicates and base64", async () => {
  for (const [input, error, expected] of byteMapVectors) {
    if (error) {
      await assert.rejects(
        validateStoredArtifacts(
          rootWith(absent),
          { ...fixture(null), version: 1 },
          { ...transcript(), turns: null },
          Buffer.from(input),
        ),
        { message: "observation artifact retained inputs: " + error },
        input,
      );
    } else if (input === "null" || input === "{}") {
      await validateStoredArtifacts(
        rootWith(absent),
        { ...fixture(null), version: 1 },
        { ...transcript(), turns: null },
        Buffer.from(input),
      );
    } else {
      const data = Buffer.from(expected ?? "", "base64");
      await validateStoredArtifacts(
        rootWith(data),
        fixture(),
        transcript("codex", [record(data)]),
        Buffer.from(input),
      );
    }
  }
});
// Direct Go strings.ToLower oracle controls; EqualFold and full JS lowercase differ.
const casingVectors: [string[], string][] = [
  [["outputs/İ", "outputs/i"], "observation artifact output path duplicate"],
  [["outputs/ſ", "outputs/s"], ""],
  [["outputs/Σ", "outputs/ς"], ""],
  [["outputs/Σ", "outputs/σ"], "observation artifact output path duplicate"],
  [["outputs/İ", "outputs/i/a"], "observation artifact output paths overlap"],
  [["outputs/i/a", "outputs/İ"], "observation artifact output paths overlap"],
  [["outputs/K", "outputs/k"], "observation artifact output path duplicate"],
  [["outputs/Ᲊ", "outputs/ᲊ"], "observation artifact output path duplicate"],
  [["outputs/𐵐", "outputs/𐵰"], "observation artifact output path duplicate"],
];
test("negative: output collisions follow Go simple lowercase rather than EqualFold", () => {
  for (const [paths, error] of casingVectors) {
    const c = fixture(paths.map((path) => ({ ...declaration, path })));
    if (error) assert.throws(() => validateDeclarations(c), { message: error });
    else validateDeclarations(c);
  }
  assert.throws(
    () => validateDeclarations({ ...fixture(), files: ["outputſ"] }),
    {
      message:
        "observation artifact outputs must be absent from supplied files",
    },
  );
  assert.throws(
    () => validateDeclarations({ ...fixture(), files: ["input", "OUTPUTS/İ"] }),
    {
      message:
        "observation artifact outputs must be absent from supplied files",
    },
  );
});

test("negative: stored inputs base64 lookup handles CRLF, padding, escaped keys, and invalid bytes", async () => {
  const payload = Buffer.from([0x00, 0x01, 0xfe, 0xff, 0x7a]);
  const b64 = payload.toString("base64");
  const wrapped = `${b64.slice(0, 4)}\\r\\n${b64.slice(4)}`;
  await validateStoredArtifacts(
    rootWith(payload),
    fixture(),
    transcript("codex", [record(payload)]),
    Buffer.from(`{"\\u0069nput":"${wrapped}"}`),
  );

  for (const [badB64, offset] of [
    ["YWJ!", 3],
    ["YW-j", 2],
    ["YW_j", 2],
    ["YW j", 2],
    ["YW\u0080j", 2],
    ["Y=Jj", 1],
    ["YWJj=", 4],
  ] as const) {
    await assert.rejects(
      validateStoredArtifacts(
        rootWith(payload),
        fixture(),
        transcript("codex", [record(payload)]),
        Buffer.from(JSON.stringify({ input: badB64 })),
      ),
      {
        message: `observation artifact retained inputs: json: cannot unmarshal string into Go struct field .input of type []uint8: illegal base64 data at input byte ${offset}`,
      },
      badB64,
    );
  }
});
