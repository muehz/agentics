import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { marshal } from "../encoding/json-write.ts";
import { FilesystemError } from "../platform/fs-error.ts";
import { openRoot } from "../storage/root.ts";
import type { RootedOpener } from "../storage/read.ts";
import { maxArtifactBytes } from "./artifacts.ts";
import { toWire, type Binding } from "./bindings.ts";
import { digest } from "./validate.ts";
import { readObservationEvidence } from "./reader.ts";

function fixture() {
  const bank = Buffer.from("## happy\nAssertions:\n- **a:** exact\n");
  const c: Record<string, unknown> = {
    version: 1,
    asset: "skill",
    scenario: "happy",
    bank_sha256: digest(bank),
    files: ["input"],
    turns: ["do"],
    assertions: [{ id: "a", text: "exact" }],
  };
  const inputs = Buffer.from('{"input":"YWJj"}');
  const transcript: Record<string, unknown> = {
    version: 97,
    provider: "other",
    requested_model: "different",
    configuration: "anything",
    asset: "unrelated",
    scenario: "different",
    bank_sha256: "unrelated",
    case_sha256: "",
    inputs_sha256: digest(inputs),
    turns: [{ raw_output: "raw", duration_ms: 0 }],
  };
  const files = new Map<string, Buffer>([
    ["observation.rubric.md", Buffer.from("rubric")],
    ["observation.bank.md", bank],
    ["observation.inputs.json", inputs],
    ["codex.turn-001.stdout", Buffer.from("raw")],
  ]);
  const binding: Binding = {
    rubric_sha256: "",
    case_sha256: "",
    bank_sha256: "",
    inputs_sha256: "",
    transcript_sha256: "",
  };
  const sync = () => {
    files.set("observation.case.json", Buffer.from(JSON.stringify(c)));
    transcript.case_sha256 = digest(files.get("observation.case.json")!);
    files.set("codex.transcript.json", Buffer.from(JSON.stringify(transcript)));
    for (const [name, key] of [
      ["observation.rubric.md", "rubric_sha256"],
      ["observation.case.json", "case_sha256"],
      ["observation.bank.md", "bank_sha256"],
      ["observation.inputs.json", "inputs_sha256"],
      ["codex.transcript.json", "transcript_sha256"],
    ] as const)
      binding[key] = digest(files.get(name)!);
  };
  sync();
  const calls: string[] = [];
  const root: RootedOpener = {
    async open(name) {
      calls.push(name);
      const data = files.get(name);
      if (!data)
        throw new FilesystemError("openat", name, "not-exist", "missing");
      let position = 0;
      return {
        async read(buffer, offset, length) {
          const bytesRead = Math.min(length, data.length - position);
          data.copy(buffer, offset, position, position + bytesRead);
          position += bytesRead;
          return { bytesRead };
        },
        async close() {
          calls.push("close:" + name);
        },
      };
    },
  };
  return { files, binding, root, calls, c, transcript, sync };
}
type Fixture = ReturnType<typeof fixture>;
const run = (
  f: Fixture,
  max = 10000,
  validAsset: ((asset: string) => boolean) | null = () => true,
  provider = "codex",
) => readObservationEvidence(f.root, provider, f.binding, max, validAsset);
function rebind(f: Fixture, name: string, key: keyof Binding) {
  f.binding[key] = digest(f.files.get(name)!);
}
function transcriptBytes(f: Fixture) {
  f.files.set(
    "codex.transcript.json",
    Buffer.from(JSON.stringify(f.transcript)),
  );
  rebind(f, "codex.transcript.json", "transcript_sha256");
}
function artifactFixture(bytes = Buffer.from("abc")) {
  const f = fixture();
  f.c.version = 2;
  f.c.artifacts = [
    { turn: 1, source: "input", path: "outputs/a", assertion_id: "a" },
  ];
  f.transcript.provider = "codex";
  f.transcript.turns = [
    {
      raw_output: "raw",
      artifacts: [
        {
          file: "codex.turn-001.artifact-001.bin",
          source: "input",
          path: "outputs/a",
          assertion_id: "a",
          present: true,
          bytes: bytes.length,
          sha256: digest(bytes),
          matches: bytes.equals(Buffer.from("abc")),
        },
      ],
    },
  ];
  f.files.set("codex.turn-001.artifact-001.bin", bytes);
  f.sync();
  return f;
}

test("retained reader returns exact wire integers and bytes without later observation validation", async () => {
  const f = fixture();
  f.files.set(
    "codex.transcript.json",
    Buffer.from(
      JSON.stringify(f.transcript).replace(
        '"duration_ms":0',
        '"duration_ms":9223372036854775807',
      ),
    ),
  );
  rebind(f, "codex.transcript.json", "transcript_sha256");
  const value = await run(f);
  assert.deepEqual(Object.keys(value), ["case", "transcript", "inputs"]);
  assert.equal(value.transcript.turns![0]!.duration_ms, 9223372036854775807n);
  assert.equal(value.transcript.version, 97);
  assert.equal(value.transcript.provider, "other");
  assert.deepEqual(value.inputs, f.files.get("observation.inputs.json"));
  assert.ok(Buffer.isBuffer(value.inputs));
  assert.deepEqual(
    f.calls.filter((s) => !s.startsWith("close:")),
    [
      "observation.rubric.md",
      "observation.case.json",
      "observation.bank.md",
      "codex.transcript.json",
      "observation.inputs.json",
      "codex.turn-001.stdout",
    ],
  );
  await run(f);
});

test("null transcript turns and null retained input map succeed without turn-count validation", async () => {
  const f = fixture();
  f.transcript.turns = null;
  f.files.set("observation.inputs.json", Buffer.from("null"));
  f.transcript.inputs_sha256 = digest(Buffer.from("null"));
  f.sync();
  assert.equal((await run(f)).transcript.turns, null);
  assert.ok(!f.calls.some((s) => s.endsWith(".stdout")));
  f.files.set("codex.transcript.json", Buffer.from("null"));
  rebind(f, "codex.transcript.json", "transcript_sha256");
  await assert.rejects(run(f), {
    message: "observation transcript case binding mismatch",
  });
});

const digestCases = [
  ["observation.rubric.md", "rubric"],
  ["observation.case.json", "case"],
  ["observation.bank.md", "bank"],
  ["codex.transcript.json", "transcript"],
  ["observation.inputs.json", "inputs"],
] as const;
for (const [name, label] of digestCases)
  test("negative: tampered " + label + " bytes", async () => {
    const f = fixture();
    f.files.set(name, Buffer.from("tampered"));
    await assert.rejects(run(f), {
      message: `observation ${label} digest mismatch`,
    });
  });

test("negative: both independent inputs bindings and transcript case binding are required", async () => {
  for (const change of [
    "transcript inputs",
    "binding inputs",
    "case",
  ] as const) {
    const f = fixture();
    if (change === "transcript inputs") {
      f.transcript.inputs_sha256 = "wrong";
      transcriptBytes(f);
    }
    if (change === "binding inputs") f.binding.inputs_sha256 = "wrong";
    if (change === "case") {
      f.transcript.case_sha256 = "wrong";
      transcriptBytes(f);
      f.files.set("observation.inputs.json", Buffer.from("bad"));
    }
    await assert.rejects(run(f), {
      message:
        change === "case"
          ? "observation transcript case binding mismatch"
          : "observation inputs digest mismatch",
    });
  }
});

test("negative: provider portability precedes every read", async () => {
  const f = fixture();
  await assert.rejects(
    run(f, 10000, () => true, "../codex"),
    { message: 'unsafe portable path "../codex"' },
  );
  assert.deepEqual(f.calls, []);
});

test("negative: bank read precedes case decoding and valid case precedes transcript open", async () => {
  const f = fixture();
  f.files.set("observation.case.json", Buffer.from("{"));
  rebind(f, "observation.case.json", "case_sha256");
  f.files.set("observation.bank.md", Buffer.from("wrong"));
  await assert.rejects(run(f), { message: "observation bank digest mismatch" });
  rebind(f, "observation.bank.md", "bank_sha256");
  await assert.rejects(run(f), {
    message: "observation case JSON: unexpected end of JSON input",
  });
  assert.ok(!f.calls.includes("codex.transcript.json"));
});

test("negative: transcript strict decoding precedes case binding and input reads", async () => {
  for (const input of [
    '{"case_sha256":"wrong","unknown":0}',
    '{"case_sha256":"wrong","version":1.0}',
    '{"case_sha256":"wrong","turns":[],"turns":[]}',
  ]) {
    const f = fixture();
    f.files.set("codex.transcript.json", Buffer.from(input));
    rebind(f, "codex.transcript.json", "transcript_sha256");
    await assert.rejects(
      run(f),
      (e: Error) =>
        !e.message.includes("binding mismatch") &&
        /unknown field|cannot unmarshal|duplicate JSON/.test(e.message),
    );
    assert.ok(!f.calls.includes("observation.inputs.json"));
  }
});

test("negative: synchronous asset callback exceptions propagate unchanged", async () => {
  const f = fixture(),
    sentinel = new Error("asset predicate");
  await assert.rejects(
    run(f, 10000, () => {
      throw sentinel;
    }),
    (e) => e === sentinel,
  );
  await assert.rejects(run(f, 10000, null), {
    message: "observation case asset is unsafe",
  });
});

test("negative: bounded reads include stdout and discard partial results", async () => {
  const f = fixture(),
    limit = 1024;
  f.files.set("codex.turn-001.stdout", Buffer.from("x".repeat(limit)));
  f.sync();
  await assert.rejects(run(f, limit), {
    message: "observation raw transcript mismatch at turn 1",
  });
  f.files.set("codex.turn-001.stdout", Buffer.alloc(limit + 1));
  await assert.rejects(run(f, limit), {
    message: "read codex.turn-001.stdout: input exceeds 1024-byte limit",
  });
  await assert.rejects(run(f, 1), {
    message: "read observation.rubric.md: input exceeds 1-byte limit",
  });
});

test("raw stdout equality preserves BOM, CRLF, empty and multibyte bytes", async () => {
  for (const raw of ["", "\ufeffraw", "raw\r\n", "é𐂀\ufffd"]) {
    const f = fixture();
    f.transcript.turns = [{ raw_output: raw }];
    f.files.set("codex.turn-001.stdout", Buffer.from(raw));
    f.sync();
    await run(f);
  }
});

test("negative: malformed raw stdout bytes cannot match genuine replacement runes", async () => {
  for (const data of [
    Buffer.from([0xfe]),
    Buffer.from([0xff]),
    Buffer.from([0xe2, 0x82]),
  ]) {
    const f = fixture();
    f.transcript.turns = [{ raw_output: data.toString("utf8") }];
    f.files.set("codex.turn-001.stdout", data);
    f.sync();
    await assert.rejects(run(f), {
      message: "observation raw transcript mismatch at turn 1",
    });
  }
  const f = fixture();
  f.transcript.turns = [{ raw_output: "raw" }, { raw_output: "second" }];
  f.files.set("codex.turn-002.stdout", Buffer.from("wrong"));
  f.sync();
  await assert.rejects(run(f), {
    message: "observation raw transcript mismatch at turn 2",
  });
  assert.ok(
    f.calls.indexOf("close:codex.turn-001.stdout") <
      f.calls.indexOf("codex.turn-002.stdout"),
  );
});

test("negative: retained artifacts precede stdout and use transcript provider for filenames", async () => {
  const f = artifactFixture();
  f.files.set("codex.turn-001.artifact-001.bin", Buffer.from("bad"));
  f.files.set("codex.turn-001.stdout", Buffer.from("bad"));
  await assert.rejects(run(f), {
    message: "observation artifact digest or size mismatch",
  });
  assert.ok(!f.calls.includes("codex.turn-001.stdout"));
  const valid = artifactFixture();
  valid.files.set(
    "reader.transcript.json",
    valid.files.get("codex.transcript.json")!,
  );
  valid.files.set("reader.turn-001.stdout", Buffer.from("raw"));
  await run(valid, 10000, () => true, "reader");
  assert.ok(valid.calls.includes("codex.turn-001.artifact-001.bin"));
  assert.ok(valid.calls.includes("reader.turn-001.stdout"));
});

test("artifact validation is awaited before stdout opening", async () => {
  const f = artifactFixture();
  const original = f.root.open.bind(f.root);
  let release!: () => void, observed!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    observed = resolve;
  });
  f.root.open = async (name) => {
    const handle = await original(name);
    if (!name.endsWith(".bin")) return handle;
    return {
      ...handle,
      async read(...args) {
        observed();
        await gate;
        return handle.read(...args);
      },
    };
  };
  const reading = run(f);
  await started;
  assert.ok(!f.calls.includes("codex.turn-001.stdout"));
  release();
  await reading;
});

test("negative: artifact own byte limits are independent of reader maxBytes", async () => {
  const f = artifactFixture(Buffer.alloc(20000));
  await run(f, 10000);
  const oversized = artifactFixture(Buffer.alloc(maxArtifactBytes + 1));
  await assert.rejects(run(oversized, maxArtifactBytes + 1000), {
    message:
      "observation artifact retained bytes: read codex.turn-001.artifact-001.bin: input exceeds 1048576-byte limit",
  });
});

test("negative: reader preserves open/read/close wrapper causes and borrowed root remains usable", async () => {
  for (const kind of ["open", "read", "close"] as const) {
    const f = fixture(),
      sentinel = new Error(kind + " failure");
    const original = f.root.open.bind(f.root);
    f.root.open = async (name) => {
      if (kind === "open") throw sentinel;
      const handle = await original(name);
      return {
        ...handle,
        async read(...args) {
          if (kind === "read") throw sentinel;
          return handle.read(...args);
        },
        async close() {
          if (kind === "close") throw sentinel;
          return handle.close();
        },
      };
    };
    await assert.rejects(
      run(f),
      (e: Error & { cause?: unknown }) =>
        e.message === `${kind} observation.rubric.md: ${sentinel.message}` &&
        e.cause === sentinel,
    );
    f.root.open = original;
    await run(f);
  }
});

test("real rooted reader borrows root across repeated reads", async () => {
  const f = fixture(),
    directory = mkdtempSync(join(tmpdir(), "agentics-retained-root-"));
  try {
    for (const [name, bytes] of f.files)
      writeFileSync(join(directory, name), bytes);
    const root = await openRoot(directory);
    try {
      for (let i = 0; i < 2; i++)
        assert.deepEqual(
          (
            await readObservationEvidence(
              root,
              "codex",
              f.binding,
              10000,
              () => true,
            )
          ).inputs,
          f.files.get("observation.inputs.json"),
        );
      assert.equal((await root.stat("observation.case.json")).isFile(), true);
    } finally {
      await root.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test(
  "negative: reader matches recorded returned bytes, deliberate boundaries and competing errors",
  { timeout: 120000 },
  async () => {
    const fixtures: Fixture[] = [
      fixture(),
      artifactFixture(),
      artifactFixture(Buffer.alloc(20000)),
    ];
    const add = (change: (f: Fixture) => void) => {
      const f = fixture();
      change(f);
      fixtures.push(f);
    };
    for (const [name] of digestCases)
      add((f) => {
        f.files.set(name, Buffer.from("tampered"));
      });
    add((f) => {
      f.transcript.case_sha256 = "wrong";
      transcriptBytes(f);
      f.files.set("observation.inputs.json", Buffer.from("bad"));
    });
    add((f) => {
      f.transcript.inputs_sha256 = "wrong";
      transcriptBytes(f);
    });
    add((f) => {
      f.files.set("observation.case.json", Buffer.from("{"));
      rebind(f, "observation.case.json", "case_sha256");
      f.files.set("observation.bank.md", Buffer.from("bad"));
    });
    add((f) => {
      f.c.version = 3;
      f.sync();
      f.files.set("codex.transcript.json", Buffer.from("bad"));
    });
    add((f) => {
      f.transcript.turns = null;
      f.files.set("observation.inputs.json", Buffer.from("null"));
      f.transcript.inputs_sha256 = digest(Buffer.from("null"));
      f.sync();
    });
    for (const raw of ["", "\ufeffraw\r\n", "é𐂀\ufffd"])
      add((f) => {
        f.transcript.turns = [{ raw_output: raw }];
        f.files.set("codex.turn-001.stdout", Buffer.from(raw));
        f.sync();
      });
    for (const byte of [0xfe, 0xff])
      add((f) => {
        f.transcript.turns = [{ raw_output: "\ufffd" }];
        f.files.set("codex.turn-001.stdout", Buffer.from([byte]));
        f.sync();
      });
    add((f) => {
      f.files.set(
        "codex.transcript.json",
        Buffer.from(
          JSON.stringify(f.transcript).replace(
            '"duration_ms":0',
            '"duration_ms":9223372036854775807',
          ),
        ),
      );
      rebind(f, "codex.transcript.json", "transcript_sha256");
    });
    const badArtifact = artifactFixture();
    badArtifact.files.set(
      "codex.turn-001.artifact-001.bin",
      Buffer.from("bad"),
    );
    badArtifact.files.set("codex.turn-001.stdout", Buffer.from("bad"));
    fixtures.push(badArtifact);
    const expected = JSON.parse(
      readFileSync(
        new URL(
          "./fixtures/recorded-cases/reader-boundaries.json",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    for (const [i, f] of fixtures.entries()) {
      const actual = { Error: "", Case: "", Transcript: "", Inputs: "" };
      try {
        const v = await run(f);
        actual.Case = marshal(toWire("Case", v.case));
        actual.Transcript = marshal(toWire("Transcript", v.transcript));
        actual.Inputs = v.inputs.toString("hex");
      } catch (e) {
        actual.Error = (e as Error).message;
      }
      assert.deepEqual(actual, expected[i], `recorded reader case ${i}`);
    }
  },
);
