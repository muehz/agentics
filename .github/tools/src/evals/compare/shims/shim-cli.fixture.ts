import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { extractProviderOutput } from "../../provider/response-core.ts";
import { AssetKind } from "../../results/kind.ts";
import { parseScorecardForAsset } from "../../results/provider-output.ts";
import { encodeVendorOutput } from "./vendor-output.ts";

const here = dirname(fileURLToPath(import.meta.url));
const contained =
  (process.platform === "win32" &&
    process.env.AGENTICS_SHIM_SUITE_CONTAINED === "windows-job") ||
  (process.platform === "linux" &&
    process.env.AGENTICS_SHIM_SUITE_CONTAINED === "linux-namespace" &&
    process.env.AGENTICS_POSIX_LIFECYCLE_CONTAINER === "1");
assert.ok(
  contained,
  "shim CLI tests require the owned fixed-suite runner; a marker alone is not qualification evidence",
);
const live = new Set<number>();
function nativeNamespaceMembers(): string[] {
  return readdirSync("/proc")
    .filter((n) => /^\d+$/.test(n))
    .flatMap((n) => {
      try {
        const raw = readFileSync(`/proc/${n}/stat`, "utf8");
        const fields = raw.slice(raw.lastIndexOf(")") + 2).split(" ");
        return fields[0] === "Z" ? [] : [`${n}:${fields[19]}`];
      } catch (cause) {
        if (
          ["ENOENT", "ESRCH"].includes(
            (cause as NodeJS.ErrnoException).code ?? "",
          )
        )
          return [];
        throw cause;
      }
    })
    .sort();
}
let nativeBaseline: string[] = [];
beforeEach(() => {
  if (process.platform === "linux") nativeBaseline = nativeNamespaceMembers();
});
afterEach((t) => {
  assert.deepEqual(
    [...live],
    [],
    "direct fixture children must have observed native exits before the next test",
  );
  if (process.platform === "linux") {
    const after = nativeNamespaceMembers();
    t.diagnostic(
      `namespace native baseline=${JSON.stringify(nativeBaseline)} precleanup=${JSON.stringify(after)}`,
    );
    assert.deepEqual(
      after.filter((id) => !nativeBaseline.includes(id)),
      [],
      "new live namespace instances survived the test",
    );
  }
});
const sha = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
const prompt = (
  asset = "skills/docs/SKILL.md",
  scenario = "happy",
  configuration = "with_skill",
) =>
  `asset must be exactly "${asset}"\nScenario heading: decoy\nscenario must be exactly "${scenario}"\nConfiguration: ${configuration}. Report this exact configuration.\n`;
type RecordRow = {
  role: string;
  lane: string;
  asset: string;
  scenario: string;
  configuration: string;
  callIndex: number;
  argv: string[];
  env: Record<string, string>;
  cwd: string;
  cwdFiles: { path: string; sha256: string }[];
  stdin: string;
  stdinSha256: string;
  pid: number;
  ppid: number;
  heartbeat: string;
};
type Output = { status: number | null; stdout: Buffer; stderr: Buffer };
type Options = {
  lane?: string;
  args?: readonly string[];
  input?: string | Buffer;
  env?: Record<string, string | undefined>;
  cwd?: string;
};
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "agentics-shim-"));
  const cwd = join(dir, "cwd"),
    records = join(dir, "records"),
    script = join(dir, "script.json");
  mkdirSync(cwd);
  mkdirSync(records);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    AGENTICS_EVAL_SHIM_DIR: records,
  };
  for (const name of Object.keys(env))
    if (
      name.startsWith("AGENTICS_EVAL_SHIM_") &&
      name !== "AGENTICS_EVAL_SHIM_DIR"
    )
      delete env[name as keyof typeof env];
  function run(options: Options = {}): Output {
    const result = spawnSync(
      process.execPath,
      [
        "--disable-warning=ExperimentalWarning",
        join(here, "shim.ts"),
        options.lane ?? "claude",
        ...(options.args ?? ["--model", "fixture"]),
      ],
      {
        cwd: options.cwd ?? cwd,
        env: { ...env, ...options.env },
        input: options.input ?? prompt(),
        timeout: 10000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      },
    );
    assert.equal(
      result.error,
      undefined,
      "fixture startup/timeout is not behavioral RED",
    );
    assert.equal(result.signal, null, "native direct-child exit required");
    t.diagnostic(
      `owned direct child pid=${result.pid} native exit=${result.status}`,
    );
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  }
  function start(options: Options = {}) {
    const child = spawn(
      process.execPath,
      [
        "--disable-warning=ExperimentalWarning",
        join(here, "shim.ts"),
        options.lane ?? "claude",
        ...(options.args ?? ["--model", "fixture"]),
      ],
      {
        cwd: options.cwd ?? cwd,
        env: { ...env, ...options.env },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    const out: Buffer[] = [],
      err: Buffer[] = [];
    if (child.pid) live.add(child.pid);
    child.stdout.on("data", (bytes: Buffer) => out.push(bytes));
    child.stderr.on("data", (bytes: Buffer) => err.push(bytes));
    child.stdin.on("error", () => {});
    child.stdin.end(options.input ?? prompt());
    let exited = false;
    const done = new Promise<Output>((accept, reject) => {
      child.once("error", reject);
      child.once("exit", () => {
        exited = true;
        if (child.pid) live.delete(child.pid);
      });
      child.once("close", (status, signal) => {
        try {
          assert.equal(signal, null);
          accept({
            status,
            stdout: Buffer.concat(out),
            stderr: Buffer.concat(err),
          });
        } catch (e) {
          reject(e);
        }
      });
    });
    return { child, done, exited: () => exited };
  }
  const rows = () =>
    readdirSync(records)
      .filter((n) => n.endsWith(".record.json"))
      .map(
        (n) => JSON.parse(readFileSync(join(records, n), "utf8")) as RecordRow,
      );
  const setScript = (value: unknown) => {
    writeFileSync(script, JSON.stringify(value));
    return { AGENTICS_EVAL_SHIM_SCRIPT: script };
  };
  return { dir, cwd, records, script, run, start, rows, setScript };
}
function rejected(output: Output, message: string) {
  assert.equal(output.status, 70);
  assert.deepEqual(output.stdout, Buffer.alloc(0));
  assert.equal(output.stderr.toString(), `${message}\n`);
}
const rule = (responses: unknown[], match = "") => ({
  rules: [{ match, responses }],
});
function card(output: Output, lane = "claude") {
  assert.equal(output.status, 0);
  assert.equal(output.stderr.length, 0);
  const final = extractProviderOutput(lane, output.stdout).final;
  const value = JSON.parse(final.toString());
  assert.deepEqual(
    output.stdout,
    encodeVendorOutput(lane, final.toString(), []),
  );
  return value;
}

test("negative: required record configuration differs from valid default card", (t) => {
  const f = fixture(t);
  for (const value of [undefined, ""])
    rejected(
      f.run({ env: { AGENTICS_EVAL_SHIM_DIR: value } }),
      "shim record directory required",
    );
  assert.deepEqual(readdirSync(f.cwd), []);
  assert.deepEqual(readdirSync(f.records), []);
});
for (const lane of ["claude", "codex", "copilot"])
  test(`default ${lane} envelope and absent record identity`, (t) => {
    const f = fixture(t),
      output = f.run({ lane, input: "", args: [] }),
      value = card(output, lane);
    assert.equal(value.provider, lane);
    assert.equal(value.model, "fixture");
    assert.equal(value.requested_model, "fixture");
    assert.equal(value.asset, "skills/fixture/SKILL.md");
    assert.equal(value.scenario, "happy");
    assert.equal(value.configuration, "with_skill");
    assert.deepEqual(Object.values(value.scores), [4, 4, 4, 4, 4, 4]);
    assert.equal(value.recommendation, "retest-as-is");
    for (const field of ["evidence", "highest_risk", "top_fix"])
      assert.ok(value[field].trim());
    const [record] = f.rows();
    assert.ok(record);
    assert.equal(record.configuration, "");
    assert.equal(record.asset, "");
    assert.equal(record.scenario, "");
  });
test("exact identity, model and Claude structured splice reach real output", (t) => {
  const f = fixture(t),
    args = ["--model", "M:/Upper", "--json-schema", "{}"];
  const output = f.run({ args }),
    final = extractProviderOutput("claude", output.stdout).final.toString(),
    value = JSON.parse(final);
  assert.equal(output.status, 0);
  assert.equal(value.asset, "skills/docs/SKILL.md");
  assert.equal(value.scenario, "happy");
  assert.equal(value.model, "M:/Upper");
  assert.deepEqual(
    JSON.parse(output.stdout.toString()).structured_output,
    value,
  );
  assert.deepEqual(output.stdout, encodeVendorOutput("claude", final, args));
});
test("raw argv, cwd listing, binary hashes and 1MiB stdin retained", (t) => {
  const f = fixture(t);
  mkdirSync(join(f.cwd, "b"));
  writeFileSync(join(f.cwd, "a.md"), "alpha\r\n");
  writeFileSync(join(f.cwd, "b", "c.bin"), Buffer.from([0, 255, 128]));
  const input = Buffer.concat([
      Buffer.from("\ufeff\r\n\0"),
      Buffer.alloc(1024 * 1024, 120),
    ]),
    args = [
      "",
      "b c",
      "Edit(./outputs/**)",
      'windows.sandbox="elevated"',
      "slash\\tail\\",
    ];
  const result = f.run({ input, args, env: { Alpha_Mixed: "1" } });
  assert.equal(result.status, 0);
  const [r] = f.rows();
  assert.ok(r);
  assert.deepEqual(r.argv, args);
  assert.equal(r.stdin, input.toString());
  assert.equal(r.stdinSha256, sha(input));
  assert.equal(r.cwd, f.cwd);
  assert.equal(r.env.Alpha_Mixed, "1");
  assert.deepEqual(r.cwdFiles, [
    { path: "a.md", sha256: sha("alpha\r\n") },
    { path: "b/c.bin", sha256: sha(Buffer.from([0, 255, 128])) },
  ]);
  assert.equal(r.role, "shim");
  assert.equal(r.lane, "claude");
  assert.equal(r.callIndex, 0);
  assert.ok(r.pid > 0);
  assert.ok(r.ppid > 0);
  assert.equal(r.heartbeat, `shim-${r.pid}.hb`);
});
test("negative: stdin malformed UTF8 replaces each invalid byte while SHA hashes original", (t) => {
  const f = fixture(t),
    input = Buffer.from([0xe2, 0x82, 0x41, 0xff, 0x00, 0x0d, 0x0a]);
  f.run({ input });
  const [r] = f.rows();
  assert.ok(r, "raw stdin record missing");
  assert.equal(r.stdin, "\ufffd\ufffdA\ufffd\0\r\n");
  assert.equal(r.stdinSha256, sha(input));
  assert.notEqual(r.stdinSha256, sha(r.stdin));
});
test("negative: generated credentials masked before record bytes hit disk", (t) => {
  const f = fixture(t),
    secret = () => `fake-${randomBytes(18).toString("hex")}`;
  const env = Object.fromEntries(
    [
      "ANTHROPIC_API_KEY",
      "GH_TOKEN",
      "prefixToKeNsuffix",
      "MY_SECRET",
      "DB_PASSWORD",
    ].map((n) => [n, secret()]),
  );
  f.run({ env: { ...env, Unrelated: "preserved" } });
  const names = readdirSync(f.records).filter((n) =>
    n.endsWith(".record.json"),
  );
  assert.equal(names.length, 1, "masked invocation record required");
  const raw = readFileSync(join(f.records, names[0]!));
  for (const value of Object.values(env))
    assert.equal(raw.includes(value), false, "credential bytes reached disk");
  const [r] = f.rows();
  assert.ok(r);
  for (const name of Object.keys(env)) assert.equal(r.env[name], "[MASKED]");
  assert.equal(r.env.Unrelated, "preserved");
});
test("first matching regex wins and unmatched prompt defaults", (t) => {
  const f = fixture(t),
    env = f.setScript({
      rules: [
        { match: "happy", responses: [{ mode: "raw", stdout: "first" }] },
        { match: "", responses: [{ mode: "exit", code: 7 }] },
      ],
    });
  const output = f.run({ env });
  assert.equal(output.status, 0);
  assert.equal(output.stdout.toString(), "first");
  const g = fixture(t);
  card(
    g.run({
      env: g.setScript(rule([{ mode: "exit", code: 7 }], "never-matches")),
    }),
  );
});
test("negative: every regex validated including unreachable later rule", (t) => {
  const f = fixture(t);
  rejected(
    f.run({
      env: f.setScript({
        rules: [
          { match: "", responses: [{ mode: "raw", stdout: "bad-success" }] },
          { match: "[", responses: [{ mode: "card" }] },
        ],
      }),
    }),
    "shim script invalid regex",
  );
  assert.equal(f.rows().length, 1);
});
const badScripts: [string, unknown][] = [
  ["null root", null],
  ["unknown root", { rules: [], extra: 1 }],
  ["missing rules", {}],
  ["null rules", { rules: null }],
  ["missing match", { rules: [{ responses: [{ mode: "card" }] }] }],
  ["nonstring regex", { rules: [{ match: 1, responses: [{ mode: "card" }] }] }],
  ["empty responses", rule([])],
  ["missing responses", { rules: [{ match: "" }] }],
  ["null response", rule([null])],
  ["unknown mode", rule([{ mode: "bogus" }])],
  ["unknown field", rule([{ mode: "card", extra: 1 }])],
  ["irrelevant field", rule([{ mode: "card", code: 2 }])],
  ["null descendant", rule([{ mode: "card", descendant: null }])],
  ...[-1, 256, 1.5, null, "7"].map(
    (code) =>
      [`invalid exit ${code}`, rule([{ mode: "exit", code }])] as [
        string,
        unknown,
      ],
  ),
  ...[-1, 120001, 1.5, null, "2"].map(
    (ms) =>
      [`invalid sleep ${ms}`, rule([{ mode: "sleep", ms }])] as [
        string,
        unknown,
      ],
  ),
  ["stdout wrong type", rule([{ mode: "raw", stdout: 1 }])],
  ["null stderr", rule([{ mode: "raw", stderr: null }])],
  ["null assertions", rule([{ mode: "card", assertions: null }])],
  [
    "assertion missing passed",
    rule([
      { mode: "card", assertions: [{ id: "a", text: "b", evidence: "c" }] },
    ]),
  ],
  [
    "blank assertion",
    rule([
      {
        mode: "card",
        assertions: [{ id: "a", text: " ", passed: true, evidence: "c" }],
      },
    ]),
  ],
];
for (const [name, value] of badScripts)
  test(`negative: script schema ${name}`, (t) => {
    const f = fixture(t);
    rejected(f.run({ env: f.setScript(value) }), "shim script invalid");
    assert.equal(
      f.rows().length,
      1,
      "script error must preserve invocation record",
    );
  });
for (const [name, bytes] of [
  ["syntax", Buffer.from("{")],
  ["trailing value", Buffer.from("{} {}")],
  ["BOM", Buffer.from('\ufeff{"rules":[]}')],
  [
    "malformed UTF8",
    Buffer.concat([
      Buffer.from('{"rules":[],"'),
      Buffer.from([0xe2, 0x82]),
      Buffer.from('":1}'),
    ]),
  ],
] as const)
  test(`negative: script byte validation ${name}`, (t) => {
    const f = fixture(t);
    writeFileSync(f.script, bytes);
    rejected(
      f.run({ env: { AGENTICS_EVAL_SHIM_SCRIPT: f.script } }),
      "shim script invalid",
    );
    assert.equal(f.rows().length, 1);
  });
test("negative: absent script file fails instead of default success", (t) => {
  const f = fixture(t);
  rejected(
    f.run({ env: { AGENTICS_EVAL_SHIM_SCRIPT: join(f.dir, "absent") } }),
    "shim script invalid",
  );
  assert.equal(f.rows().length, 1);
});
for (const [name, text, expected] of [
  ["last valid", '{"rules":null,"rules":[]}', 0],
  ["last invalid", '{"rules":[],"rules":null}', 70],
  ["escaped valid", '{"rules":null,"rul\\u0065s":[]}', 0],
  ["escaped invalid", '{"rul\\u0065s":[],"rules":null}', 70],
] as const)
  test(`duplicate member order ${name}`, (t) => {
    const f = fixture(t);
    writeFileSync(f.script, text);
    const output = f.run({ env: { AGENTICS_EVAL_SHIM_SCRIPT: f.script } });
    if (expected === 0) card(output);
    else rejected(output, "shim script invalid");
  });
test("negative: responses advance per identity, interleave and exhaust without fallback", (t) => {
  const f = fixture(t),
    env = f.setScript(
      rule([
        { mode: "raw", stdout: "zero" },
        { mode: "raw", stdout: "one" },
      ]),
    );
  for (const [scenario, text] of [
    ["A", "zero"],
    ["B", "zero"],
    ["A", "one"],
  ]) {
    const output = f.run({ env, input: prompt(undefined, scenario) });
    assert.equal(output.status, 0);
    assert.equal(output.stdout.toString(), text);
  }
  rejected(
    f.run({ env, input: prompt(undefined, "A") }),
    "shim script responses exhausted",
  );
  assert.equal(f.rows().length, 4);
});
test(
  "negative: ten concurrent same-identity invocations allocate unique indexes atomically",
  { timeout: 30000 },
  async (t) => {
    const f = fixture(t),
      env = f.setScript(
        rule(
          Array.from({ length: 10 }, (_, n) => ({
            mode: "raw",
            stdout: `response-${n}`,
          })),
        ),
      );
    const outputs = await Promise.all(
      Array.from(
        { length: 10 },
        (_, n) => f.start({ env, input: prompt() + `request-${n}` }).done,
      ),
    );
    for (const output of outputs) assert.equal(output.status, 0);
    const rows = f.rows();
    assert.equal(rows.length, 10);
    assert.deepEqual(
      rows.map((r) => r.callIndex).sort((a, b) => a - b),
      Array.from({ length: 10 }, (_, n) => n),
    );
    assert.equal(new Set(rows.map((r) => r.stdin)).size, 10);
    assert.equal(new Set(outputs.map((o) => o.stdout.toString())).size, 10);
    for (let n = 0; n < 10; n++)
      assert.ok(outputs.some((o) => o.stdout.toString() === `response-${n}`));
  },
);
test("negative: exclusive sequence collisions preserve existing records", (t) => {
  const f = fixture(t);
  mkdirSync(join(f.records, "seq"));
  writeFileSync(join(f.records, "seq", "claude.0"), "");
  const sentinel = Buffer.from("do not overwrite");
  writeFileSync(join(f.records, "claude-0.record.json"), sentinel);
  assert.equal(f.run().status, 0);
  assert.deepEqual(
    readFileSync(join(f.records, "claude-0.record.json")),
    sentinel,
  );
  assert.equal(
    JSON.parse(readFileSync(join(f.records, "claude-1.record.json"), "utf8"))
      .callIndex,
    1,
  );
});
test("negative: non-EEXIST sequence failure is bounded and not success", (t) => {
  const f = fixture(t);
  writeFileSync(join(f.records, "seq"), "not a directory");
  const output = f.run();
  assert.equal(output.status, 70);
  assert.equal(output.stdout.length, 0);
  assert.match(output.stderr.toString(), /^shim .*sequence.*\n$/);
});
test("negative: delimiter-colliding identity tuples never share response history", (t) => {
  const f = fixture(t),
    env = f.setScript(
      rule([
        { mode: "raw", stdout: "first" },
        { mode: "raw", stdout: "second" },
      ]),
    );
  assert.equal(
    f.run({ env, input: prompt("a|b", "c") }).stdout.toString(),
    "first",
  );
  rejected(
    f.run({ env, input: prompt("a", "b|c") }),
    "shim identity collision",
  );
});
for (const [name, value] of [
  ["truncated", "["],
  ["different", JSON.stringify(["other", "happy", "with_skill"])],
] as const)
  test(`negative: identity sidecar ${name}`, (t) => {
    const f = fixture(t);
    mkdirSync(join(f.records, "seq"));
    const key = sha("skills/docs/SKILL.md|happy|with_skill").slice(0, 16);
    writeFileSync(join(f.records, "seq", `claude.${key}.identity.json`), value);
    const output = f.run();
    assert.equal(output.status, 70);
    assert.equal(output.stdout.length, 0);
    assert.notEqual(output.stderr.toString(), "shim implementation pending\n");
    if (name === "different")
      assert.equal(output.stderr.toString(), "shim identity collision\n");
    else assert.match(output.stderr.toString(), /^shim .*identity.*\n$/);
  });
test("exit7 and raw streams preserve records and exact bytes", (t) => {
  const f = fixture(t);
  const output = f.run({ env: f.setScript(rule([{ mode: "exit", code: 7 }])) });
  assert.equal(output.status, 7);
  assert.equal(output.stdout.length, 0);
  assert.equal(output.stderr.length, 0);
  assert.equal(f.rows().length, 1);
  const g = fixture(t),
    raw = g.run({
      env: g.setScript(
        rule([{ mode: "raw", stdout: "out\r\n\0", stderr: "err\n" }]),
      ),
    });
  assert.equal(raw.status, 0);
  assert.equal(raw.stdout.toString(), "out\r\n\0");
  assert.equal(raw.stderr.toString(), "err\n");
  assert.equal(g.rows().length, 1);
});
test("negative: sleep record precedes wait and native exit", async (t) => {
  const f = fixture(t),
    running = f.start({
      env: f.setScript(rule([{ mode: "sleep", ms: 2000 }])),
    });
  try {
    const end = Date.now() + 1500;
    while (!f.rows().length && !running.exited() && Date.now() < end)
      await delay(20);
    assert.equal(f.rows().length, 1, "invocation record must precede sleep");
    assert.equal(
      running.exited(),
      false,
      "direct child already exited instead of sleeping",
    );
    const r = f.rows()[0]!;
    assert.ok(
      existsSync(join(f.records, r.heartbeat)),
      "initial progress file missing",
    );
  } finally {
    await running.done;
  }
  assert.equal((await running.done).status, 0);
});
for (const [name, options, message] of [
  [
    "refused-card",
    { script: rule([{ mode: "refused-card" }]) },
    "shim refused-card capability unavailable",
  ],
] as readonly (readonly [
  string,
  { script: ReturnType<typeof rule> } | { env: Record<string, string> },
  string,
])[])
  test(`negative: PhaseA explicitly refuses ${name} after masked record`, (t) => {
    const f = fixture(t);
    const env = "script" in options ? f.setScript(options.script) : options.env;
    rejected(
      f.run({ ...options, env: { ...env, GH_TOKEN: "fake-deferred-only" } }),
      message,
    );
    assert.equal(f.rows().length, 1);
    assert.equal(f.rows()[0]!.env.GH_TOKEN, "[MASKED]");
    assert.equal(existsSync(join(f.cwd, "must-not-write")), false);
    assert.equal(
      readdirSync(f.records).some((n) => n.startsWith("descendant-")),
      false,
    );
  });
test("MODE alone is uninterpreted and inactive controls do not activate", (t) => {
  const f = fixture(t);
  card(
    f.run({
      env: {
        AGENTICS_EVAL_SHIM_MODE: "arbitrary",
        AGENTICS_EVAL_SHIM_RESPONDER: "",
        AGENTICS_EVAL_SHIM_WATCH: "",
        AGENTICS_EVAL_SHIM_COPILOT_VERSION: "9.9.9",
      },
    }),
  );
});
test("negative: unsupported cwd capability refuses whole listing", (t) => {
  const f = fixture(t),
    cwd = join(f.dir, "unicode-é");
  mkdirSync(cwd);
  rejected(f.run({ cwd }), "shim cwd capability unavailable");
});
test("negative: symlink listing capability refused without following", (t) => {
  const f = fixture(t);
  mkdirSync(join(f.dir, "outside"));
  writeFileSync(join(f.dir, "outside", "secret"), "not to be followed");
  symlinkSync(
    join(f.dir, "outside"),
    join(f.cwd, "link"),
    process.platform === "win32" ? "junction" : "dir",
  );
  rejected(f.run(), "shim cwd capability unavailable");
});

// These additions exercise actual inherited standard handles in the owned runner.
import {
  openSync as openFixtureFd,
  closeSync as closeFixtureFd,
  readSync as readFixtureFd,
} from "node:fs";
for (const failure of ["stdout", "raw-stderr", "diagnostic-stderr"] as const) {
  test(`negative: failed ${failure} handle stays sanitized and exits 70`, (t) => {
    const f = fixture(t);
    const file = join(f.dir, "readonly-output");
    writeFileSync(file, "sentinel");
    const fd = openFixtureFd(file, "r");
    try {
      const output = spawnSync(
        process.execPath,
        [join(here, "shim.ts"), "claude"],
        {
          cwd: f.cwd,
          env: {
            ...process.env,
            AGENTICS_EVAL_SHIM_DIR:
              failure === "diagnostic-stderr" ? "" : f.records,
            ...(failure === "raw-stderr"
              ? f.setScript(
                  rule([{ mode: "raw", stdout: "safe", stderr: "failure" }]),
                )
              : {}),
          },
          input: prompt(),
          stdio: [
            "pipe",
            failure === "stdout" ? fd : "pipe",
            failure === "stdout" ? "pipe" : fd,
          ],
          timeout: 10000,
          windowsHide: true,
        },
      );
      assert.equal(
        output.error,
        undefined,
        "fixture must start before output fails",
      );
      assert.equal(
        output.signal,
        null,
        "actual direct-child exit must be observed",
      );
      assert.equal(
        output.status,
        70,
        "output errors must use sanitized failure exit",
      );
      if (failure === "stdout")
        assert.equal(output.stderr.toString(), "shim operation failed\n");
      const content = Buffer.alloc(64);
      const read = readFixtureFd(fd, content, 0, content.length, 0);
      assert.equal(content.subarray(0, read).toString("utf8"), "sentinel");
      t.diagnostic(
        `owned direct child pid=${output.pid} native exit=${output.status}`,
      );
    } finally {
      closeFixtureFd(fd);
    }
  });
}

test("negative: numeric environment names retain byte order in raw records", (t) => {
  const f = fixture(t);
  assert.equal(f.run({ env: { "2": "two", "10": "ten" } }).status, 0);
  const file = readdirSync(f.records).find((name) =>
    name.endsWith(".record.json"),
  );
  assert.ok(file);
  const raw = readFileSync(join(f.records, file), "utf8");
  assert.equal(JSON.parse(raw).env["2"], "two");
  assert.equal(JSON.parse(raw).env["10"], "ten");
  assert.ok(
    raw.indexOf('"10":"ten"') < raw.indexOf('"2":"two"'),
    "environment members must be byte-sorted before serialization",
  );
});
test("negative: native name domain preserves bytes or rejects entire listing", (t) => {
  const f = fixture(t);
  if (process.platform === "win32") {
    writeFileSync(join(f.cwd, "unicode-é"), "x");
    rejected(f.run(), "shim cwd capability unavailable");
    return;
  }
  for (const name of [
    Buffer.from([0xfe]),
    Buffer.from([0xff]),
    Buffer.from("\ufffd"),
  ])
    writeFileSync(Buffer.concat([Buffer.from(f.cwd + "/"), name]), "distinct");
  assert.equal(readdirSync(f.cwd, { encoding: "buffer" }).length, 3);
  rejected(f.run(), "shim cwd capability unavailable");
});
test("valid POSIX scalar UTF8 names retain byte sort; Windows ASCII is exact", (t) => {
  const f = fixture(t),
    names =
      process.platform === "win32" ? ["Z", "a", "b"] : ["Z", "é", "\ufffd"];
  for (const n of names) writeFileSync(join(f.cwd, n), n);
  assert.equal(f.run().status, 0);
  assert.deepEqual(
    f.rows()[0]!.cwdFiles,
    names
      .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
      .map((path) => ({ path, sha256: sha(path) })),
  );
});
test("scorecard parser accepts the default shim card and rejects a missing rubric score", (t) => {
  // The control supplies every rubric score. The rejection case omits one.
  const otherScores = {
    workflow_completeness: 4,
    reference_utilization: 4,
    output_quality: 4,
    boundary_discipline: 4,
    pressure_resilience: 4,
  };
  const control = {
    provider: "claude",
    model: "fixture",
    asset: "skills/docs/SKILL.md",
    scenario: "happy",
    configuration: "with_skill",
    scores: { routing_accuracy: 4, ...otherScores },
    evidence: "fixture",
    highest_risk: "fixture",
    top_fix: "fixture",
    recommendation: "retest-as-is",
  };
  const expected = {
    artifacts: [],
    observation: null,
    assertions: [],
    claims: [],
    bankFeedback: null,
    durationMs: null,
    tokens: null,
    configuration: control.configuration,
    provider: control.provider,
    requestedModel: control.model,
    reportedModel: control.model,
    asset: control.asset,
    scenario: control.scenario,
    scores: control.scores,
    evidence: '"fixture"',
    highestRisk: control.highest_risk,
    topFix: control.top_fix,
    recommendation: control.recommendation,
  };
  const parse = (bytes: Uint8Array) =>
    parseScorecardForAsset("claude", "fixture", () => AssetKind.Skill, bytes);
  assert.deepEqual(parse(Buffer.from(JSON.stringify(control))), expected);
  assert.throws(
    () =>
      parse(Buffer.from(JSON.stringify({ ...control, scores: otherScores }))),
    { message: "scores.routing_accuracy missing" },
  );

  const actual = fixture(t).run();
  assert.equal(actual.status, 0, actual.stderr.toString());
  assert.equal(actual.stderr.length, 0);
  assert.deepEqual(
    parse(extractProviderOutput("claude", actual.stdout).final),
    {
      ...expected,
      evidence: '"deterministic fixture"',
    },
  );
});

test("negative: existing record without sequence marker is never overwritten", (t) => {
  const f = fixture(t),
    name = join(f.records, "claude-0.record.json");
  const sentinel = Buffer.from("exclusive record sentinel");
  writeFileSync(name, sentinel);
  const result = f.run();
  assert.equal(result.status, 70);
  assert.equal(result.stdout.length, 0);
  assert.deepEqual(readFileSync(name), sentinel);
  assert.match(result.stderr.toString(), /^shim .*record.*\n$/);
});
test("responses index advances across different matched rules of same identity", (t) => {
  const f = fixture(t),
    env = f.setScript({
      rules: [
        {
          match: "first-rule",
          responses: [{ mode: "raw", stdout: "first-zero" }],
        },
        {
          match: "second-rule",
          responses: [
            { mode: "raw", stdout: "wrong-zero" },
            { mode: "raw", stdout: "second-one" },
          ],
        },
      ],
    });
  assert.equal(
    f.run({ env, input: prompt() + "first-rule" }).stdout.toString(),
    "first-zero",
  );
  assert.equal(
    f.run({ env, input: prompt() + "second-rule" }).stdout.toString(),
    "second-one",
  );
});
test("card assertions retained and invalid explicit configuration is not repaired", (t) => {
  const f = fixture(t),
    assertions = [
      {
        id: "A",
        text: "specific assertion",
        passed: false,
        evidence: "synthetic evidence",
      },
    ];
  assert.deepEqual(
    card(f.run({ env: f.setScript(rule([{ mode: "card", assertions }])) }))
      .assertions,
    assertions,
  );
  const g = fixture(t);
  assert.equal(
    card(
      g.run({ input: prompt(undefined, undefined, "invalid_configuration") }),
    ).configuration,
    "invalid_configuration",
  );
});
test("negative: special FIFO listing is refused without opening for data", (t) => {
  if (process.platform !== "linux") {
    t.skip(
      "FIFO fixture is Linux-only; Windows junction refusal is exercised separately",
    );
    return;
  }
  const f = fixture(t),
    result = spawnSync("mkfifo", [join(f.cwd, "fifo")], {
      timeout: 2000,
      windowsHide: true,
    });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0);
  rejected(f.run(), "shim cwd capability unavailable");
});
