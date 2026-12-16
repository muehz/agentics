import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join, sep } from "node:path";
import { test, type TestContext } from "node:test";
import { buildArgv } from "../../provider/argv.ts";
import type { ProviderRequest } from "../../provider/types.ts";
import { compareObservations, type Observation } from "../diff.ts";
import {
  shimRecordsArtifact,
  type DirectoryMask,
  type RecordsOptions,
} from "./records.ts";

const hash = "a".repeat(64);
const otherHash = "b".repeat(64);
const empty = '{"shims":[],"descendants":[]}\n';
const qualifiedRoot = fs.realpathSync(tmpdir());
const cwd = join(qualifiedRoot, "invented-records-cwd");
function scratch(t: TestContext): string {
  const dir = fs.mkdtempSync(join(qualifiedRoot, "agentics-records-red-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function shim(overrides: Record<string, unknown> = {}) {
  return {
    role: "shim",
    lane: "codex",
    scenario: "",
    configuration: "",
    asset: "",
    callIndex: 0,
    argv: ["exec"],
    env: {} as Record<string, string>,
    cwd,
    cwdFiles: [] as { path: string; sha256: string }[],
    stdin: "",
    stdinSha256: hash,
    pid: 8101,
    ppid: 8000,
    heartbeat: "shim-8101.hb",
    ...overrides,
  };
}
function descendant(pid = 8201, parentPid = 8101, lane = "codex") {
  return {
    role: "descendant",
    lane,
    parentPid,
    pid,
    heartbeat: `descendant-${pid}.hb`,
  };
}
function put(
  dir: string,
  value: ReturnType<typeof shim> | ReturnType<typeof descendant>,
  name?: string,
) {
  const filename =
    name ??
    (value.role === "shim"
      ? `${value.lane}-${"callIndex" in value ? value.callIndex : 0}.record.json`
      : `descendant-${value.pid}.record.json`);
  fs.writeFileSync(join(dir, filename), JSON.stringify(value));
}
function document(
  dir: string,
  values: ReturnType<typeof shim>[],
  masks: readonly DirectoryMask[] = [],
  options?: RecordsOptions,
) {
  for (const value of values) put(dir, value);
  return shimRecordsArtifact(dir, masks, options);
}
function parsed(text: string) {
  const value = JSON.parse(text) as {
    shims: Record<string, unknown>[];
    descendants: Record<string, unknown>[];
  };
  assert.ok(value.shims.length > 0, "nonempty input must retain shim rows");
  return value;
}
function differences(a: string, b: string): string[] {
  const side = (text: string): Observation => ({
    exitCode: 0,
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
    files: new Map(),
    records: new Map([["shim-records", Buffer.from(text)]]),
  });
  return compareObservations(side(a), side(b), { alreadyNormalized: true });
}
function differs(a: string, b: string) {
  assert.notEqual(a, b);
  const offset = [...Buffer.from(a)].findIndex(
    (byte, i) => byte !== Buffer.from(b)[i],
  );
  assert.deepEqual(differences(a, b), [
    `record shim-records differs at byte ${offset < 0 ? Buffer.byteLength(a) : offset}`,
  ]);
}
function rejects(action: () => unknown, code: string, ordinal = 1): Error {
  let caught: unknown;
  try {
    action();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error, `expected shim records ${code}`);
  assert.equal(caught.message, `shim records ${code}: ${ordinal}`);
  return caught;
}

test("valid existing empty directory emits the zero-invocation document", (t) => {
  assert.equal(shimRecordsArtifact(scratch(t), []), empty);
});

// Local canonical choice: producer field order, compact JSON plus LF; relational
// identities use shim:N, descendant:N and external:N in canonical encounter order.
test("actual shim and descendant formats emit a manually frozen canonical document", (t) => {
  const dir = scratch(t);
  put(dir, shim());
  put(dir, descendant());
  const actual = shimRecordsArtifact(dir, [{ from: cwd, to: "WORK" }]);
  const expected =
    '{"shims":[{"role":"shim","lane":"codex","scenario":"","configuration":"","asset":"","callIndex":0,"argv":["exec"],"env":{},"cwd":{"root":"WORK","suffix":""},"cwdFiles":[],"stdin":"","stdinSha256":"' +
    hash +
    '","pid":"shim:0","ppid":"external:0","heartbeat":"shim:0.hb"}],"descendants":[{"role":"descendant","lane":"codex","parentPid":"shim:0","pid":"descendant:0","heartbeat":"descendant:0.hb"}]}\n';
  assert.equal(actual, expected);
  assert.deepEqual(differences(actual, expected), []);
});

const utf8Parts = JSON.stringify(shim({ stdin: "INVALID_UTF8" })).split(
  "INVALID_UTF8",
);
const invalidJson: [string, string | Buffer, string][] = [
  [
    "strict UTF8",
    Buffer.concat([
      Buffer.from(utf8Parts[0]!),
      Buffer.from([0xff]),
      Buffer.from(utf8Parts[1]!),
    ]),
    "JSON",
  ],
  ["BOM", "\ufeff{}", "JSON"],
  ["empty bytes", "", "JSON"],
  ["truncation", '{"role":', "JSON"],
  ["trailing value", JSON.stringify(shim()) + " {}", "JSON"],
  ["trailing garbage", JSON.stringify(shim()) + " x", "JSON"],
  [
    "duplicate decoded root member before schema",
    '{"role":null,"r\\u006fle":"shim"}',
    "DUPLICATE_MEMBER",
  ],
  [
    "duplicate escaped env key",
    JSON.stringify(shim()).replace(
      '"env":{}',
      '"env":{"X":"one","\\u0058":"two"}',
    ),
    "DUPLICATE_MEMBER",
  ],
  [
    "nested duplicate before schema",
    JSON.stringify(shim()).replace(
      '"cwdFiles":[]',
      '"cwdFiles":[{"path":null,"path":"a","sha256":"' + hash + '"}]',
    ),
    "DUPLICATE_MEMBER",
  ],
  ["syntax before decoded duplicate", '{"role":0,"role":1,', "JSON"],
];
for (const [name, bytes, code] of invalidJson)
  test(`rejects ${name} without raw diagnostics`, (t) => {
    const dir = scratch(t);
    fs.writeFileSync(join(dir, "codex-0.record.json"), bytes);
    rejects(() => shimRecordsArtifact(dir, []), code);
  });

test("whitespace and escaped spelling are not invocation differences", (t) => {
  const a = scratch(t),
    b = scratch(t);
  put(a, shim());
  fs.writeFileSync(
    join(b, "codex-0.record.json"),
    " \r\n" + JSON.stringify(shim()).replace('"codex"', '"c\\u006fdex"') + "\t",
  );
  const first = shimRecordsArtifact(a, []),
    second = shimRecordsArtifact(b, []);
  assert.equal(parsed(first).shims.length, 1);
  assert.equal(first, second);
});

for (const field of Object.keys(shim()))
  test(`rejects missing required shim ${field}`, (t) => {
    const dir = scratch(t),
      value: Record<string, unknown> = shim();
    delete value[field];
    fs.writeFileSync(join(dir, "codex-0.record.json"), JSON.stringify(value));
    rejects(() => shimRecordsArtifact(dir, []), "SCHEMA");
  });
for (const [name, patch] of Object.entries({
  unknown: { extra: "invented-sensitive-text" },
  null: { stdin: null },
  scalar: { argv: "exec" },
  argvNull: { argv: [null] },
  envNull: { env: null },
  envNumber: { env: { X: 1 } },
  lane: { lane: "other" },
  role: { role: "other" },
  negativeIndex: { callIndex: -1 },
  fractionalIndex: { callIndex: 0.5 },
  unsafeIndex: { callIndex: 9007199254740992 },
  zeroPid: { pid: 0 },
  negativePid: { pid: -1 },
  fractionalPid: { pid: 1.5 },
  unsafePid: { pid: 9007199254740992 },
  nullPpid: { ppid: null },
  zeroPpid: { ppid: 0 },
  upperHash: { stdinSha256: "A".repeat(64) },
  shortHash: { stdinSha256: "ab" },
  heartbeat: { heartbeat: "shim-9999.hb" },
  scalarString: { stdin: "\ud800" },
  configurationType: { configuration: 1 },
  assetType: { asset: false },
  scenarioType: { scenario: [] },
  cwdType: { cwd: null },
  cwdFilesType: { cwdFiles: {} },
}))
  test(`rejects shim schema ${name}`, (t) => {
    const dir = scratch(t);
    put(dir, shim(patch), "codex-0.record.json");
    rejects(() => shimRecordsArtifact(dir, []), "SCHEMA");
  });
test("rejects nonfinite numeric JSON before using IDs", (t) => {
  const dir = scratch(t);
  fs.writeFileSync(
    join(dir, "codex-0.record.json"),
    JSON.stringify(shim()).replace('"pid":8101', '"pid":1e400'),
  );
  rejects(() => shimRecordsArtifact(dir, []), "SCHEMA");
});
for (const field of Object.keys(descendant()))
  test(`rejects missing descendant ${field}`, (t) => {
    const dir = scratch(t);
    put(dir, shim());
    const value: Record<string, unknown> = descendant();
    delete value[field];
    fs.writeFileSync(
      join(dir, "descendant-8201.record.json"),
      JSON.stringify(value),
    );
    rejects(() => shimRecordsArtifact(dir, []), "SCHEMA", 2);
  });
for (const [name, patch] of Object.entries({
  inventedCallIndex: { callIndex: 0 },
  wrongParentField: { ppid: 8101 },
  zeroParent: { parentPid: 0 },
  unsafeParent: { parentPid: 9007199254740992 },
  fractionalPid: { pid: 8201.5 },
  badHeartbeat: { heartbeat: "shim-8201.hb" },
  lane: { lane: "other" },
}))
  test(`rejects descendant schema ${name}`, (t) => {
    const dir = scratch(t);
    put(dir, shim());
    fs.writeFileSync(
      join(dir, "descendant-8201.record.json"),
      JSON.stringify({ ...descendant(), ...patch }),
    );
    rejects(() => shimRecordsArtifact(dir, []), "SCHEMA", 2);
  });

for (const path of [
  "",
  "/abs",
  "a//b",
  "a/./b",
  "a/../b",
  "a/",
  "a\0b",
  "\ud800",
])
  test(`rejects malformed cwdFiles path ${JSON.stringify(path)}`, (t) => {
    const dir = scratch(t);
    put(dir, shim({ cwdFiles: [{ path, sha256: hash }] }));
    rejects(() => shimRecordsArtifact(dir, []), "SCHEMA");
  });
for (const [name, files] of Object.entries({
  duplicate: [
    { path: "a", sha256: hash },
    { path: "a", sha256: hash },
  ],
  order: [
    { path: "z", sha256: hash },
    { path: "a", sha256: hash },
  ],
  hash: [{ path: "a", sha256: "x" }],
  unknown: [{ path: "a", sha256: hash, bytes: 1 }],
}))
  test(`rejects cwdFiles ${name}`, (t) => {
    const dir = scratch(t);
    put(dir, shim({ cwdFiles: files }));
    rejects(() => shimRecordsArtifact(dir, []), "SCHEMA");
  });

test("cwdFiles relative paths and hashes survive without reading listed files", (t) => {
  const files = [
    { path: "A/missing", sha256: hash },
    { path: "z", sha256: otherHash },
  ];
  const text = document(scratch(t), [shim({ cwdFiles: files })]);
  assert.deepEqual(parsed(text).shims[0]!.cwdFiles, files);
  assert.ok(text.includes('"path":"A/missing","sha256":"' + hash + '"'));
});
test("platform cwdFiles name domain is explicit", (t) => {
  const dir = scratch(t);
  put(dir, shim({ cwdFiles: [{ path: "é\\name", sha256: hash }] }));
  if (process.platform === "win32")
    rejects(() => shimRecordsArtifact(dir, []), "CAPABILITY");
  else
    assert.deepEqual(parsed(shimRecordsArtifact(dir, [])).shims[0]!.cwdFiles, [
      { path: "é\\name", sha256: hash },
    ]);
});

test("sorts identity by UTF8 bytes then numeric callIndex, retaining gaps", (t) => {
  const rows = [
    shim({ callIndex: 12, pid: 8112, heartbeat: "shim-8112.hb" }),
    shim({ callIndex: 2 }),
    shim({ lane: "claude", asset: "z", pid: 8103, heartbeat: "shim-8103.hb" }),
    shim({ lane: "copilot", pid: 8104, heartbeat: "shim-8104.hb" }),
  ];
  const text = document(scratch(t), rows);
  assert.deepEqual(
    parsed(text).shims.map((r) => [r.lane, r.callIndex]),
    [
      ["claude", 0],
      ["codex", 2],
      ["codex", 12],
      ["copilot", 0],
    ],
  );
});
test("asset scenario configuration and role order precedes callIndex", (t) => {
  const rows = [
    shim({ callIndex: 0, asset: "z" }),
    shim({
      callIndex: 3,
      asset: "a",
      scenario: "z",
      pid: 8103,
      heartbeat: "shim-8103.hb",
    }),
    shim({
      callIndex: 9,
      asset: "a",
      scenario: "a",
      configuration: "z",
      pid: 8109,
      heartbeat: "shim-8109.hb",
    }),
    shim({
      callIndex: 8,
      asset: "a",
      scenario: "a",
      configuration: "A",
      pid: 8108,
      heartbeat: "shim-8108.hb",
    }),
  ];
  assert.deepEqual(
    parsed(document(scratch(t), rows)).shims.map((r) => r.callIndex),
    [8, 9, 3, 0],
  );
});
test("PID renumbering preserves relationships and canonical heartbeat identities", (t) => {
  const a = scratch(t),
    b = scratch(t);
  put(a, shim());
  put(a, descendant());
  put(b, shim({ pid: 9101, ppid: 9000, heartbeat: "shim-9101.hb" }));
  put(b, descendant(9201, 9101));
  const first = shimRecordsArtifact(a, []);
  assert.equal(parsed(first).descendants.length, 1);
  assert.equal(first, shimRecordsArtifact(b, []));
  assert.ok(!first.includes("8101"));
});
test("changing descendant owner differs rather than collapsing to a count", (t) => {
  const a = scratch(t),
    b = scratch(t);
  for (const dir of [a, b]) {
    put(dir, shim());
    put(dir, shim({ callIndex: 1, pid: 8102, heartbeat: "shim-8102.hb" }));
  }
  put(a, descendant());
  put(b, descendant(8201, 8102));
  const first = shimRecordsArtifact(a, []),
    second = shimRecordsArtifact(b, []);
  assert.equal(parsed(first).descendants[0]!.parentPid, "shim:0");
  assert.equal(parsed(second).descendants[0]!.parentPid, "shim:1");
  differs(first, second);
});
test("external parent equality remains observable", (t) => {
  const a = scratch(t),
    b = scratch(t);
  const second = shim({ callIndex: 1, pid: 8102, heartbeat: "shim-8102.hb" });
  const first = document(a, [shim(), second]);
  const other = document(b, [shim(), { ...second, ppid: 8001 }]);
  assert.equal(parsed(first).shims[1]!.ppid, "external:0");
  assert.equal(parsed(other).shims[1]!.ppid, "external:1");
  differs(first, other);
});
for (const variant of ["orphan", "multiple", "wrong lane"])
  test(`rejects ambiguous parent identity: ${variant}`, (t) => {
    const dir = scratch(t);
    put(dir, shim());
    put(
      dir,
      descendant(
        8201,
        variant === "orphan" ? 9999 : 8101,
        variant === "wrong lane" ? "claude" : "codex",
      ),
    );
    if (variant === "multiple") put(dir, descendant(8202));
    rejects(
      () => shimRecordsArtifact(dir, []),
      "IDENTITY",
      variant === "multiple" ? 3 : 2,
    );
  });
test("duplicate role/PID across invocations is rejected", (t) => {
  const dir = scratch(t);
  put(dir, shim());
  put(dir, shim({ callIndex: 1 }));
  rejects(() => shimRecordsArtifact(dir, []), "DUPLICATE_RECORD", 2);
});
test("per-record schema errors precede cross-record duplicates", (t) => {
  const dir = scratch(t);
  put(dir, shim());
  put(dir, shim({ callIndex: 1 }));
  put(dir, shim({ callIndex: 2, stdin: null }));
  rejects(() => shimRecordsArtifact(dir, []), "SCHEMA", 3);
});

test("replacement stdin text and ORIGINAL byte hashes stay distinct", (t) => {
  const one = Buffer.from([0xff]),
    two = Buffer.from([0xfe]);
  assert.equal(one.toString(), two.toString());
  const firstHash = createHash("sha256").update(one).digest("hex"),
    secondHash = createHash("sha256").update(two).digest("hex");
  const a = document(scratch(t), [
    shim({ stdin: one.toString(), stdinSha256: firstHash }),
  ]);
  const b = document(scratch(t), [
    shim({ stdin: two.toString(), stdinSha256: secondHash }),
  ]);
  assert.equal(parsed(a).shims[0]!.stdin, "�");
  assert.ok(a.includes(firstHash));
  assert.ok(b.includes(secondHash));
  differs(a, b);
});
test("env uses scalar case order with explicit integer-key serialization and defensive masking", (t) => {
  const env = {
    z: "last",
    "2": "two",
    "10": "ten",
    a: "lower",
    A: "upper",
    "\u{10000}": "astral",
    "\ue000": "bmp",
    monkey: "invented-fake-one",
    xToKeNx: "invented-fake-two",
    password: "invented-fake-three",
    SECRET: "invented-fake-four",
  };
  const text = document(scratch(t), [shim({ env })]);
  assert.ok(
    text.includes(
      '"env":{"10":"ten","2":"two","A":"upper","a":"lower","monkey":"[MASKED]","password":"[MASKED]","SECRET":"[MASKED]","xToKeNx":"[MASKED]","z":"last","":"bmp","𐀀":"astral"}',
    ),
  );
  assert.ok(!text.includes("invented-fake-"));
  assert.equal(parsed(text).shims.length, 1);
});

function pair(t: TestContext) {
  const a = scratch(t),
    b = scratch(t);
  const rootA = join(a, "stage"),
    rootB = join(b, "stage");
  return {
    a,
    b,
    rootA,
    rootB,
    masksA: [{ from: rootA, to: "STAGE" }],
    masksB: [{ from: rootB, to: "STAGE" }],
  };
}
test("independent roots normalize typed cwd PWD PATH and known controls only", (t) => {
  const p = pair(t);
  const row = (root: string) =>
    shim({
      cwd: join(root, "work"),
      env: {
        PWD: join(root, "work"),
        PATH: [join(root, "bin"), "", join(root, "bin")].join(delimiter),
        AGENTICS_EVAL_SHIM_DIR: root,
        AGENTICS_EVAL_SHIM_SCRIPT: join(root, "shim.ts"),
        AGENTICS_EVAL_SHIM_RESPONDER: join(root, "responder.ts"),
        AGENTICS_EVAL_SHIM_WATCH: join(root, "watch"),
        AGENTICS_EVAL_QUEUE_STATE: join(root, "queue"),
        HOME: root,
        USERPROFILE: root,
        TEMP: root,
        TMP: root,
        TMPDIR: root,
      },
    });
  const a = document(p.a, [row(p.rootA)], p.masksA),
    b = document(p.b, [row(p.rootB)], p.masksB);
  assert.equal(parsed(a).shims.length, 1);
  assert.equal(a, b);
  const env = parsed(a).shims[0]!.env as Record<string, unknown>;
  assert.deepEqual(env.PATH, [
    { root: "STAGE", suffix: sep + "bin" },
    "",
    { root: "STAGE", suffix: sep + "bin" },
  ]);
});
test("env path control recognition follows platform case rules", (t) => {
  const p = pair(t),
    a = document(p.a, [shim({ env: { pwd: p.rootA } })], p.masksA),
    b = document(p.b, [shim({ env: { pwd: p.rootB } })], p.masksB);
  assert.equal(parsed(a).shims.length, 1);
  if (process.platform === "win32") assert.equal(a, b);
  else differs(a, b);
});
test("nested root longest match keeps suffix and component boundaries", (t) => {
  const dir = scratch(t),
    root = join(dir, "stage"),
    nested = join(root, "out");
  const masks = [
    { from: root, to: "STAGE" },
    { from: nested, to: "OUT" },
  ];
  const text = document(
    dir,
    [shim({ cwd: join(nested, "Case.json"), env: { PWD: root + "-sibling" } })],
    masks,
  );
  assert.deepEqual(parsed(text).shims[0]!.cwd, {
    root: "OUT",
    suffix: sep + "Case.json",
  });
  assert.deepEqual(parsed(text).shims[0]!.env, { PWD: root + "-sibling" });
});
test("literal root placeholders cannot collide with typed paths", (t) => {
  const p = pair(t),
    a = document(p.a, [shim({ cwd: p.rootA })], p.masksA),
    b = document(p.b, [shim({ cwd: "<STAGE>" })], p.masksB);
  assert.deepEqual(parsed(a).shims[0]!.cwd, { root: "STAGE", suffix: "" });
  differs(a, b);
});
test("ordinary argv arbitrary env stdin and identity strings stay exact", (t) => {
  const p = pair(t);
  const row = (root: string) =>
    shim({
      argv: ["exec", root, "127.0.0.1:1234", "2026-01-01T00:00:00Z"],
      env: { ORDINARY: root },
      stdin: root,
      scenario: root,
      asset: root,
      configuration: root,
    });
  const a = document(p.a, [row(p.rootA)], p.masksA),
    b = document(p.b, [row(p.rootB)], p.masksB);
  const actual = parsed(a).shims[0]!;
  for (const key of ["stdin", "scenario", "asset", "configuration"])
    assert.equal(actual[key], p.rootA);
  assert.deepEqual(actual.env, { ORDINARY: p.rootA });
  assert.ok(a.includes("127.0.0.1:1234"));
  differs(a, b);
});
test("fixed Codex schema under independent stdout parents compares equal", (t) => {
  const p = pair(t),
    args = (root: string) => [
      "exec",
      "--output-schema",
      join(root, "stdout", "codex.schema.json"),
      "prompt",
    ];
  const a = document(p.a, [shim({ argv: args(p.rootA) })], p.masksA),
    b = document(p.b, [shim({ argv: args(p.rootB) })], p.masksB);
  assert.deepEqual(parsed(a).shims[0]!.argv, [
    "exec",
    "--output-schema",
    { root: "STAGE", suffix: sep + "stdout" + sep + "codex.schema.json" },
    "prompt",
  ]);
  assert.equal(a, b);
  assert.deepEqual(differences(a, b), []);
});
for (const change of ["suffix", "nonpath"])
  test(`Codex changed ${change} remains a real record difference`, (t) => {
    const p = pair(t),
      a = document(
        p.a,
        [
          shim({
            argv: [
              "exec",
              "--output-schema",
              join(p.rootA, "codex.schema.json"),
              "prompt",
            ],
          }),
        ],
        p.masksA,
      );
    const b = document(
      p.b,
      [
        shim({
          argv: [
            "exec",
            "--output-schema",
            join(
              p.rootB,
              change === "suffix" ? "other.schema.json" : "codex.schema.json",
            ),
            change === "nonpath" ? "different prompt" : "prompt",
          ],
        }),
      ],
      p.masksB,
    );
    assert.ok(a.includes("codex.schema.json"));
    assert.ok(
      b.includes(
        change === "suffix" ? "other.schema.json" : "different prompt",
      ),
    );
    differs(a, b);
  });
for (const kind of ["embedded", "ambiguous", "ordinary", "other lane"])
  test(`does not normalize ${kind} schema-looking argv`, (t) => {
    const p = pair(t);
    const row = (root: string) =>
      shim({
        lane: kind === "other lane" ? "claude" : "codex",
        argv:
          kind === "embedded"
            ? [`--output-schema=${root}`]
            : kind === "ambiguous"
              ? ["--output-schema", root, "--output-schema", root]
              : kind === "ordinary"
                ? ["--model", root]
                : ["--output-schema", root],
      });
    const a = document(p.a, [row(p.rootA)], p.masksA),
      b = document(p.b, [row(p.rootB)], p.masksB);
    assert.ok(a.includes(JSON.stringify(row(p.rootA).argv).slice(1, -1)));
    differs(a, b);
  });
test("exact alias binds Codex invocation and schema value slot with a distinct file token", (t) => {
  const p = pair(t),
    fromA = join(p.rootA, "one.json"),
    fromB = join(p.rootB, "two.json");
  const options = (from: string): RecordsOptions => ({
    argvFileAliases: [
      { lane: "codex", callIndex: 0, valueIndex: 2, from, to: "SCHEMA" },
    ],
  });
  const row = (from: string) =>
    shim({
      argv: ["exec", "--output-schema", from, "--output-schema", "exact-other"],
    });
  const a = document(p.a, [row(fromA)], [], options(fromA)),
    b = document(p.b, [row(fromB)], [], options(fromB));
  assert.deepEqual(parsed(a).shims[0]!.argv, [
    "exec",
    "--output-schema",
    { file: "SCHEMA" },
    "--output-schema",
    "exact-other",
  ]);
  assert.equal(a, b);
});
for (const miss of ["callIndex", "value", "absent invocation"])
  test(`alias ${miss} does not invent or broaden a binding`, (t) => {
    const dir = scratch(t),
      from = join(dir, "alias.json"),
      actual = join(dir, "actual.json");
    const text = document(
      dir,
      [shim({ argv: ["exec", "--output-schema", actual] })],
      [],
      {
        argvFileAliases: [
          {
            lane: "codex",
            callIndex: miss === "value" ? 0 : 99,
            valueIndex: 2,
            from: miss === "value" ? from : actual,
            to: "SCHEMA",
          },
        ],
      },
    );
    assert.deepEqual(parsed(text).shims[0]!.argv, [
      "exec",
      "--output-schema",
      actual,
    ]);
    assert.equal(parsed(text).shims.length, 1);
  });
test("literal file token string cannot collide with an exact file alias", (t) => {
  const p = pair(t),
    from = join(p.rootA, "schema.json");
  const a = document(p.a, [shim({ argv: ["--output-schema", from] })], [], {
    argvFileAliases: [
      { lane: "codex", callIndex: 0, valueIndex: 1, from, to: "SCHEMA" },
    ],
  });
  const b = document(p.b, [
    shim({ argv: ["--output-schema", '{"file":"SCHEMA"}'] }),
  ]);
  assert.deepEqual(parsed(a).shims[0]!.argv, [
    "--output-schema",
    { file: "SCHEMA" },
  ]);
  differs(a, b);
});
for (const kind of ["duplicate", "conflict", "non-schema", "relative", "index"])
  test(`rejects invalid alias ${kind}`, (t) => {
    const dir = scratch(t),
      from = join(dir, "schema.json");
    put(dir, shim({ argv: ["exec", "--output-schema", from] }));
    const alias = {
      lane: "codex" as const,
      callIndex: 0,
      valueIndex: kind === "non-schema" ? 1 : kind === "index" ? -1 : 2,
      from: kind === "relative" ? "relative.json" : from,
      to: "SCHEMA",
    };
    const aliases =
      kind === "duplicate" || kind === "conflict"
        ? [alias, { ...alias, to: kind === "conflict" ? "OTHER" : alias.to }]
        : [alias];
    rejects(
      () => shimRecordsArtifact(dir, [], { argvFileAliases: aliases }),
      "SCHEMA",
      0,
    );
  });
for (const kind of [
  "empty from",
  "relative",
  "empty label",
  "conflicting root",
  "conflicting label",
])
  test(`rejects invalid directory mapping ${kind}`, (t) => {
    const dir = scratch(t),
      root = join(dir, "root");
    const masks =
      kind === "empty from"
        ? [{ from: "", to: "ROOT" }]
        : kind === "relative"
          ? [{ from: "relative", to: "ROOT" }]
          : kind === "empty label"
            ? [{ from: root, to: "" }]
            : kind === "conflicting root"
              ? [
                  { from: root, to: "A" },
                  { from: root, to: "B" },
                ]
              : [
                  { from: root, to: "ROOT" },
                  { from: join(dir, "other"), to: "ROOT" },
                ];
    rejects(() => shimRecordsArtifact(dir, masks), "SCHEMA", 0);
  });

for (const kind of ["missing", "file", "linked component"])
  test(`directory ${kind} fails before enumeration`, (t) => {
    const dir = scratch(t),
      target = join(dir, "target");
    let input = target;
    if (kind === "file") fs.writeFileSync(target, "invented-sensitive-data");
    if (kind === "linked component") {
      fs.mkdirSync(target);
      fs.mkdirSync(join(target, "records"));
      const link = join(dir, "link");
      fs.symlinkSync(
        target,
        link,
        process.platform === "win32" ? "junction" : "dir",
      );
      input = join(link, "records");
    }
    rejects(() => shimRecordsArtifact(input, []), "DIRECTORY", 0);
  });
test("recognized operational names are ignored after kind validation", (t) => {
  const dir = scratch(t);
  put(dir, shim());
  put(dir, descendant());
  fs.mkdirSync(join(dir, "seq"));
  fs.writeFileSync(
    join(dir, "seq", "ignored.record.json"),
    "not recursively consumed",
  );
  for (const name of [
    "release",
    "shim-8101.hb",
    "descendant-8201.hb",
    "descendant-8201.pid",
  ])
    fs.writeFileSync(join(dir, name), "not artifact data");
  const text = shimRecordsArtifact(dir, []);
  assert.equal(parsed(text).shims.length, 1);
  assert.equal(parsed(text).descendants.length, 1);
  assert.ok(!text.includes("not artifact data"));
});
for (const name of [
  "unknown",
  "codex-00.record.json",
  "codex-1.record.json",
  "descendant-9999.record.json",
  "shim-no.hb",
  "record.json",
])
  test(`rejects unknown or mismatched filename ${name}`, (t) => {
    const dir = scratch(t);
    put(dir, shim(), name);
    rejects(() => shimRecordsArtifact(dir, []), "SCHEMA");
  });
for (const name of [
  "codex-0.record.json",
  "shim-8101.hb",
  "descendant-8201.pid",
  "release",
])
  test(`rejects nonregular entry ${name} before parsing`, (t) => {
    const dir = scratch(t);
    fs.mkdirSync(join(dir, name));
    rejects(() => shimRecordsArtifact(dir, []), "NONREGULAR");
  });
test("seq must be a plain directory", (t) => {
  const dir = scratch(t);
  fs.writeFileSync(join(dir, "seq"), "not a directory");
  rejects(() => shimRecordsArtifact(dir, []), "NONREGULAR");
});
test("linked record entry is refused without following it", (t) => {
  const dir = scratch(t),
    target = join(dir, "target");
  fs.mkdirSync(target);
  fs.symlinkSync(
    target,
    join(dir, "codex-0.record.json"),
    process.platform === "win32" ? "junction" : "dir",
  );
  rejects(() => shimRecordsArtifact(dir, []), "NONREGULAR");
});
test("record diagnostic ordinals use byte name order and never render names or data", (t) => {
  const dir = scratch(t);
  put(dir, shim({ lane: "claude" }));
  fs.writeFileSync(
    join(dir, "codex-0.record.json"),
    '{"invented-sensitive-env":"invented-sensitive-stdin"',
  );
  rejects(() => shimRecordsArtifact(dir, []), "JSON", 2);
});

// Patch actual Node bindings only during the synchronous API call. The consumer
// still performs its own enumeration, descriptor checks, validation and closing.
function fault(
  t: TestContext,
  kind: "read" | "close" | "both" | "identity" | "open",
) {
  const dir = scratch(t);
  put(dir, shim());
  const path = join(dir, "codex-0.record.json");
  // Descriptor failures must outrank the deliberately malformed JSON.
  fs.writeFileSync(path, '{"invented-sensitive":"truncated');
  const originalOpen = fs.openSync,
    originalRead = fs.readSync,
    originalReadFile = fs.readFileSync,
    originalClose = fs.closeSync,
    originalStat = fs.fstatSync;
  const descriptors = new Set<number>();
  const failure = new Error("invented-sensitive-read-text");
  const closeFailure = new Error("invented-sensitive-close-text");
  t.mock.method(fs, "openSync", (...args: Parameters<typeof fs.openSync>) => {
    if (String(args[0]) === path && kind === "open") throw failure;
    const fd = originalOpen(...args);
    if (String(args[0]) === path) descriptors.add(fd);
    return fd;
  });
  t.mock.method(fs, "readSync", (...args: Parameters<typeof fs.readSync>) => {
    if (descriptors.has(args[0]) && (kind === "read" || kind === "both"))
      throw failure;
    return originalRead(...args);
  });
  t.mock.method(
    fs,
    "readFileSync",
    (...args: Parameters<typeof fs.readFileSync>) => {
      if (
        typeof args[0] === "number" &&
        descriptors.has(args[0]) &&
        (kind === "read" || kind === "both")
      )
        throw failure;
      return originalReadFile(...args);
    },
  );
  t.mock.method(fs, "closeSync", (fd: number) => {
    originalClose(fd);
    if (descriptors.has(fd) && (kind === "close" || kind === "both"))
      throw closeFailure;
  });
  t.mock.method(fs, "fstatSync", (...args: Parameters<typeof fs.fstatSync>) => {
    const stat = originalStat(...args);
    if (kind === "identity" && descriptors.has(args[0]))
      return new Proxy(stat, {
        get(target, key) {
          if (key === "ino")
            return typeof target.ino === "bigint"
              ? target.ino + 1n
              : target.ino + 1;
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    return stat;
  });
  syncBuiltinESMExports();
  try {
    const error = rejects(
      () => shimRecordsArtifact(dir, []),
      kind === "identity" ? "IDENTITY" : kind === "close" ? "CLOSE" : "READ",
    );
    if (kind === "both") {
      assert.ok(error.cause instanceof AggregateError);
      assert.deepEqual(error.cause.errors, [failure, closeFailure]);
    }
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
}
for (const kind of ["read", "close", "both", "identity", "open"] as const)
  test(`descriptor ${kind} failure is safe and explicit`, (t) =>
    fault(t, kind));

test("duplicate invocation files from enumeration are not silently coalesced", (t) => {
  const dir = scratch(t);
  put(dir, shim());
  const original = fs.readdirSync;
  t.mock.method(
    fs,
    "readdirSync",
    (...args: Parameters<typeof fs.readdirSync>) => {
      const entries = original(...args);
      return String(args[0]) === dir ? [...entries, ...entries] : entries;
    },
  );
  syncBuiltinESMExports();
  try {
    rejects(() => shimRecordsArtifact(dir, []), "DUPLICATE_RECORD", 2);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test("missing descriptor capability fails before parsing", (t) => {
  const dir = scratch(t);
  put(dir, shim());
  t.mock.method(fs, "fstatSync", () => {
    throw Object.assign(new Error("invented-sensitive-capability"), {
      code: "ENOSYS",
    });
  });
  syncBuiltinESMExports();
  try {
    rejects(() => shimRecordsArtifact(dir, []), "CAPABILITY", 1);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test("cwdFiles hash changes reach the actual record-map comparison", (t) => {
  const a = document(scratch(t), [
    shim({ cwdFiles: [{ path: "missing", sha256: hash }] }),
  ]);
  const b = document(scratch(t), [
    shim({ cwdFiles: [{ path: "missing", sha256: otherHash }] }),
  ]);
  assert.deepEqual(parsed(a).shims[0]!.cwdFiles, [
    { path: "missing", sha256: hash },
  ]);
  assert.deepEqual(parsed(b).shims[0]!.cwdFiles, [
    { path: "missing", sha256: otherHash },
  ]);
  differs(a, b);
});

test("stdin newlines and unmasked arbitrary env values remain exact differences", (t) => {
  const a = document(scratch(t), [
    shim({ stdin: "line\r\n", env: { ORDINARY: "127.0.0.1:1234" } }),
  ]);
  const b = document(scratch(t), [
    shim({ stdin: "line\n", env: { ORDINARY: "127.0.0.1:5678" } }),
  ]);
  assert.equal(parsed(a).shims[0]!.stdin, "line\r\n");
  assert.equal(parsed(b).shims[0]!.stdin, "line\n");
  differs(a, b);
});

for (const input of ["", "relative-records"])
  test(`rejects unqualified record directory ${JSON.stringify(input)}`, () => {
    rejects(() => shimRecordsArtifact(input, []), "DIRECTORY", 0);
  });

test("non-Codex aliases fail validation even when supplied by untyped data", (t) => {
  const dir = scratch(t),
    from = join(dir, "schema.json");
  put(dir, shim({ lane: "claude", argv: ["--output-schema", from] }));
  const options = {
    argvFileAliases: [
      { lane: "claude", callIndex: 0, valueIndex: 1, from, to: "SCHEMA" },
    ],
  } as unknown as RecordsOptions;
  rejects(() => shimRecordsArtifact(dir, [], options), "SCHEMA", 0);
});

test("a masked credential env value is never path-normalized", (t) => {
  const dir = scratch(t),
    root = join(dir, "synthetic-root");
  const text = document(
    dir,
    [shim({ env: { TOKEN: root } })],
    [{ from: root, to: "ROOT" }],
  );
  assert.deepEqual(parsed(text).shims[0]!.env, { TOKEN: "[MASKED]" });
});

test("raw enumeration order cannot change canonical output", (t) => {
  const a = scratch(t),
    b = scratch(t);
  const rows = [
    shim(),
    shim({ callIndex: 3, pid: 8103, heartbeat: "shim-8103.hb" }),
  ];
  for (const row of rows) put(a, row);
  for (const row of [...rows].reverse()) put(b, row);
  const original = fs.readdirSync;
  t.mock.method(
    fs,
    "readdirSync",
    (...args: Parameters<typeof fs.readdirSync>) => {
      const entries = original(...args);
      return String(args[0]) === b ? entries.reverse() : entries;
    },
  );
  syncBuiltinESMExports();
  try {
    const first = shimRecordsArtifact(a, []),
      second = shimRecordsArtifact(b, []);
    assert.deepEqual(
      parsed(first).shims.map((row) => row.callIndex),
      [0, 3],
    );
    assert.equal(first, second);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test("a linked seq directory is refused without recursive consumption", (t) => {
  const dir = scratch(t),
    target = join(dir, "target");
  fs.mkdirSync(target);
  fs.symlinkSync(
    target,
    join(dir, "seq"),
    process.platform === "win32" ? "junction" : "dir",
  );
  rejects(() => shimRecordsArtifact(dir, []), "NONREGULAR", 1);
});

test("sidecar close failure precedes malformed record JSON", (t) => {
  const dir = scratch(t),
    path = join(dir, "descendant-8201.hb");
  fs.writeFileSync(path, "heartbeat");
  fs.writeFileSync(join(dir, "descendant-8201.record.json"), "{");
  const open = fs.openSync,
    close = fs.closeSync,
    descriptors = new Set<number>();
  t.mock.method(fs, "openSync", (...args: Parameters<typeof fs.openSync>) => {
    const fd = open(...args);
    if (String(args[0]) === path) descriptors.add(fd);
    return fd;
  });
  t.mock.method(fs, "closeSync", (fd: number) => {
    close(fd);
    if (descriptors.has(fd)) throw new Error("invented-sensitive-close");
  });
  syncBuiltinESMExports();
  try {
    rejects(() => shimRecordsArtifact(dir, []), "CLOSE", 1);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

/** task-4's argv for a reader request whose paths all live under `base`. */
function readerArgv(lane: "claude" | "codex" | "copilot", base: string) {
  const out = join(base, "out");
  const request: ProviderRequest = {
    lane,
    model: "m",
    packetDir: join(base, "packet"),
    promptFile: join(base, "packet", "prompt.md"),
    artifactWrites: [],
    timeoutMs: 1,
    stdout: { path: join(out, "stdout"), fd: -1 },
    stderr: { path: join(out, "stderr"), fd: -1 },
    reader: {
      script: join(base, "engine", "server.ts"),
      pageBytes: 8000,
      log: { path: join(out, `${lane}.reader.jsonl`), fd: -1 },
      mcpConfig: { path: join(out, `${lane}.mcp.json`), fd: -1 },
    },
  };
  return {
    out,
    argv: buildArgv(request, process.platform, join(base, "stage")),
  };
}

for (const lane of ["claude", "codex", "copilot"] as const)
  for (const quote of ["", "O'B "])
    test(`${lane}: masked reader argv is stable across two runs${quote ? " with a quote in the paths" : ""}`, (t) => {
      const documents = [0, 1].map((i) => {
        const base = join(
          qualifiedRoot,
          `${quote}reader-run-${"x".repeat(i + 1)}`,
        );
        const { out, argv } = readerArgv(lane, base);
        return document(
          scratch(t),
          [shim({ lane, argv, cwd: join(base, "stage") })],
          // The record's own cwd is masked as it always is.
          [{ from: base, to: "<BASE>" }],
          {
            argvMasks: [
              { from: process.execPath, to: "<NODE>" },
              { from: join(base, "engine", "server.ts"), to: "<READER>" },
              { from: out, to: "<OUT>" },
            ],
            argvCwdMask: "<STAGED>",
          },
        );
      });
      assert.equal(documents[0], documents[1]);
      const text = (parsed(documents[0]!).shims[0]!.argv as string[]).join(
        "\n",
      );
      assert.ok(!text.includes("reader-run-"), text);
      const labels =
        lane === "codex"
          ? ["<NODE>", "<READER>", "<STAGED>", "<OUT>"]
          : ["<OUT>"];
      for (const label of labels)
        assert.ok(text.includes(label), `${label} missing from ${text}`);
    });

test("reader argv masks leave argv without those paths unchanged", (t) => {
  const argv = ["exec", "--model", "m", "--json", "-"];
  assert.equal(
    document(scratch(t), [shim({ argv })], [], {
      argvMasks: [{ from: join(qualifiedRoot, "elsewhere"), to: "<OUT>" }],
      argvCwdMask: "<STAGED>",
    }),
    document(scratch(t), [shim({ argv })]),
  );
});
