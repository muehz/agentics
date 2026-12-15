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
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { createInterface } from "node:readline";
import { withWindowsContainment } from "../../process/testing/windows-containment.ts";
import { test, type TestContext } from "node:test";
import { encodeVendorOutput } from "./vendor-output.ts";

const here = dirname(fileURLToPath(import.meta.url)),
  root = resolve(here, "../../..");
assert.ok(
  (process.platform === "win32" &&
    process.env.AGENTICS_SHIM_SUITE_CONTAINED === "windows-job") ||
    (process.platform === "linux" &&
      process.env.AGENTICS_POSIX_LIFECYCLE_CONTAINER === "1" &&
      process.env.AGENTICS_SHIM_SUITE_CONTAINED === "linux-namespace"),
  "use the fixed owned responder runner",
);
const sha = (b: string | Buffer) =>
  createHash("sha256").update(b).digest("hex");
const input = Buffer.from([0x61, 0xff, 0x62]);
type Row = {
  pid: number;
  lane: string;
  callIndex: number;
  argv: string[];
  env: Record<string, string>;
  cwdFiles: { path: string; sha256: string }[];
  stdinSha256: string;
};
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "agentics-responder-"));
  const cwd = join(dir, "cwd"),
    records = join(dir, "records"),
    module = join(dir, "respond # % ' .mjs"),
    watch = join(dir, "watch.jsonl");
  mkdirSync(cwd);
  mkdirSync(records);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env: Record<string, string> = {};
  for (const name of [
    "SYSTEMROOT",
    "WINDIR",
    "PATH",
    "PATHEXT",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
  ]) {
    const entry = Object.entries(process.env).find(
      ([key, v]) => key.toUpperCase() === name && v !== undefined,
    );
    if (entry) env[name] = entry[1]!;
  }
  Object.assign(env, {
    AGENTICS_EVAL_SHIM_DIR: records,
    AGENTICS_EVAL_SHIM_RESPONDER: module,
    OTHER_NAME: "1",
    AGENTICS_EVAL_SHIM_MODE: "m1",
    AGENTICS_EVAL_QUEUE_STATE: join(dir, "queue"),
  });
  const set = (body: string) => writeFileSync(module, body);
  const rows = (): Row[] =>
    readdirSync(records)
      .filter((n) => /^\w+-\d+\.record\.json$/.test(n))
      .map((n) => JSON.parse(readFileSync(join(records, n), "utf8")));
  const raw = () =>
    readdirSync(records)
      .filter((n) => n.endsWith(".record.json"))
      .map((n) => readFileSync(join(records, n), "utf8"))
      .join("\n");
  const options = (
    patch: Record<string, string | undefined> = {},
    lane = "claude",
    argv: string[] = [],
  ) => ({
    cwd,
    env: { ...env, ...patch },
    args: [
      "--disable-warning=ExperimentalWarning",
      join(here, "shim.ts"),
      lane,
      ...argv,
    ],
  });
  function run(
    patch: Record<string, string | undefined> = {},
    lane = "claude",
    argv: string[] = [],
  ) {
    const o = options(patch, lane, argv);
    const r = spawnSync(process.execPath, o.args, {
      ...o,
      input,
      encoding: "utf8",
      timeout: 8000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    });
    assert.equal(r.error, undefined, "setup/timeout is not behavioral RED");
    assert.equal(r.signal, null);
    const record = rows().find((row) => row.pid === r.pid);
    assert.ok(record, "actual invocation record must be reached");
    t.diagnostic(
      `actual shim pid=${r.pid} record=${record.lane}:${record.callIndex} exit=${r.status}`,
    );
    return r;
  }
  async function concurrent() {
    const o = options({ AGENTICS_EVAL_SHIM_WATCH: watch });
    const child = spawn(process.execPath, o.args, { ...o, windowsHide: true });
    child.stdout.resume();
    child.stderr.resume();
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    return await new Promise<number | null>((accept, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => {
        if (signal) reject(new Error(`native signal ${signal}`));
        else accept(code);
      });
    });
  }
  const watchRows = () =>
    readFileSync(watch, "utf8")
      .trimEnd()
      .split("\n")
      .map((s) => JSON.parse(s));
  return {
    dir,
    cwd,
    records,
    module,
    watch,
    env,
    set,
    run,
    rows,
    raw,
    concurrent,
    watchRows,
  };
}
function ok(
  r: { status: number | null; stdout: string; stderr: string },
  stdout: string | Buffer = "",
  code = 0,
  stderr = "",
) {
  assert.equal(r.status, code);
  assert.equal(
    r.stdout,
    Buffer.isBuffer(stdout) ? stdout.toString("utf8") : stdout,
  );
  assert.equal(r.stderr, stderr);
}
function failure(
  r: ReturnType<ReturnType<typeof fixture>["run"]>,
  message: string,
) {
  ok(r, "", 70, message + "\n");
}

test("responder exact invocation and original byte snapshots", (t) => {
  const f = fixture(t);
  mkdirSync(join(f.cwd, "b"));
  writeFileSync(join(f.cwd, "b", "c.md"), "c");
  writeFileSync(join(f.cwd, "a.md"), Buffer.from([0, 255]));
  f.set(
    `import assert from 'node:assert/strict'; export default function(i){assert.deepEqual(Object.keys(i).sort(),['lane','argv','cwd','cwdFiles','stdin','env','pid','callIndex'].sort());assert.deepEqual(i.env,{...process.env});assert.deepEqual(i.argv,['raw','--json-schema','{}']);assert.deepEqual(i.cwdFiles,['a.md','b/c.md']);assert.equal(i.cwd,process.cwd());assert.equal(i.stdin,'a�b');assert.equal(i.pid,process.pid);assert.equal(i.lane,'claude');return {stdout:'receipt:'+i.callIndex}}`,
  );
  for (let n = 0; n < 2; n++)
    ok(f.run({}, "claude", ["raw", "--json-schema", "{}"]), `receipt:${n}`);
  for (const row of f.rows()) {
    assert.equal(row.stdinSha256, sha(input));
    assert.deepEqual(row.cwdFiles, [
      { path: "a.md", sha256: sha(Buffer.from([0, 255])) },
      { path: "b/c.md", sha256: sha("c") },
    ]);
  }
});
test("responder frozen envelopes and invocation copy isolation", (t) => {
  const f = fixture(t),
    text = '{"answer":"héllo"}';
  writeFileSync(join(f.cwd, "original"), "before");
  for (const lane of ["claude", "codex", "copilot"] as const) {
    writeFileSync(join(f.dir, "payload.json"), JSON.stringify({ text }));
    f.set(
      "import { readFileSync } from 'node:fs'; export default () => JSON.parse(readFileSync(new URL('./payload.json', import.meta.url), 'utf8'));",
    );
    ok(
      f.run({}, lane, ["--json-schema", "{}"]),
      encodeVendorOutput(lane, text, ["--json-schema", "{}"]),
    );
  }
  const decoy = join(f.dir, "decoy");
  f.env.AGENTICS_EVAL_SHIM_WATCH = f.watch;
  writeFileSync(join(f.dir, "payload.json"), JSON.stringify({ decoy, text }));
  f.set(
    "import { readFileSync } from 'node:fs'; const cfg = JSON.parse(readFileSync(new URL('./payload.json', import.meta.url), 'utf8')); export default i=>{i.argv.splice(0);i.cwdFiles.splice(0,99,'forged');for(const k of ['DIR','WATCH','RESPONDER'])i.env['AGENTICS_EVAL_SHIM_'+k]=cfg.decoy;return {text:cfg.text,files:{'copy.txt':'safe'}}}",
  );
  ok(
    f.run({}, "claude", ["--json-schema", "{}"]),
    encodeVendorOutput("claude", text, ["--json-schema", "{}"]),
  );
  const row = f
    .rows()
    .filter((r) => r.lane === "claude")
    .at(-1)!;
  assert.deepEqual(row.argv, ["--json-schema", "{}"]);
  assert.deepEqual(row.cwdFiles, [{ path: "original", sha256: sha("before") }]);
  assert.equal(row.env.AGENTICS_EVAL_SHIM_DIR, f.records);
  assert.equal(row.env.AGENTICS_EVAL_SHIM_WATCH, f.watch);
  assert.equal(row.env.AGENTICS_EVAL_SHIM_RESPONDER, f.module);
  assert.equal(f.watchRows().length, 1);
  assert.equal(existsSync(decoy), false);
  assert.equal(readFileSync(join(f.cwd, "copy.txt"), "utf8"), "safe");
});
test("responder wins over unreadable or malformed script and advances selection", (t) => {
  const f = fixture(t);
  f.set(`export default i=>({stdout:String(i.callIndex)})`);
  const script = join(f.dir, "bad.json");
  writeFileSync(script, "{");
  for (const [n, p] of [script, join(f.dir, "missing")].entries())
    ok(f.run({ AGENTICS_EVAL_SHIM_SCRIPT: p }), String(n));
});
test("responder raw empty stdout stderr exit and finite delay", (t) => {
  const f = fixture(t);
  f.set(
    `export default ()=>({stdout:'raw',text:'ignored',stderr:'err',exit:4,delayMs:200})`,
  );
  const start = performance.now();
  ok(f.run(), "raw", 4, "err");
  assert.ok(performance.now() - start >= 200);
  for (const body of [`{stdout:'',text:'ignored'}`, `{}`]) {
    f.set(`export default ()=>(${body})`);
    ok(f.run());
  }
});
test("responder writes checked new existing and nested plain files", (t) => {
  const f = fixture(t);
  writeFileSync(join(f.cwd, "old"), "original");
  f.set(`export default ()=>({files:{old:'changed','outputs/a.txt':'x'}})`);
  ok(f.run());
  assert.equal(readFileSync(join(f.cwd, "old"), "utf8"), "changed");
  assert.equal(readFileSync(join(f.cwd, "outputs/a.txt"), "utf8"), "x");
  assert.deepEqual(f.rows()[0]!.cwdFiles, [
    { path: "old", sha256: sha("original") },
  ]);
});
test("responder lexical file escapes and duplicate targets fail before effects", (t) => {
  const f = fixture(t);
  const paths = [
    "../outside",
    join(f.dir, "cwd-sibling", "a"),
    "",
    process.platform === "win32" ? "C:relative" : "a/../b",
    ...(process.platform === "win32" ? ["x:y"] : []),
  ];
  for (const p of paths) {
    writeFileSync(
      join(f.dir, "payload.json"),
      JSON.stringify({
        delayMs: 600000,
        descendant: true,
        files: { [p]: "bad" },
      }),
    );
    f.set(
      "import { readFileSync } from 'node:fs'; export default () => JSON.parse(readFileSync(new URL('./payload.json', import.meta.url), 'utf8'));",
    );
    failure(f.run(), `shim responder file outside cwd: ${p}`);
    assert.equal(
      readdirSync(f.records).some((n) => n.startsWith("descendant-")),
      false,
    );
  }
  f.set(`export default ()=>({files:{'a/b':'one','a//b':'two'}})`);
  failure(f.run(), "shim responder file outside cwd: a//b");
  assert.equal(existsSync(join(f.cwd, "a")), false);
});
test("responder post snapshot links and unsupported targets are refused", (t) => {
  const f = fixture(t);
  const outside = join(f.dir, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "sentinel"), "safe");
  writeFileSync(
    join(f.dir, "payload.json"),
    JSON.stringify({
      outside,
      type: process.platform === "win32" ? "junction" : "dir",
    }),
  );
  f.set(
    "import {readFileSync,symlinkSync} from 'node:fs';import {join} from 'node:path';const cfg=JSON.parse(readFileSync(new URL('./payload.json',import.meta.url),'utf8'));export default i=>{symlinkSync(cfg.outside,join(i.cwd,'link'),cfg.type);return {files:{'link/sentinel':'bad'}}}",
  );
  failure(f.run(), "shim cwd capability unavailable");
  assert.equal(readFileSync(join(outside, "sentinel"), "utf8"), "safe");
  rmSync(join(f.cwd, "link"));
  if (process.platform === "win32")
    for (const p of ["NUL.txt", "a.", "a ", "file:stream", "COM0"]) {
      writeFileSync(
        join(f.dir, "payload.json"),
        JSON.stringify({ files: { [p]: "bad" } }),
      );
      f.set(
        "import { readFileSync } from 'node:fs'; export default () => JSON.parse(readFileSync(new URL('./payload.json', import.meta.url), 'utf8'));",
      );
      failure(f.run(), "shim cwd capability unavailable");
    }
});
test("responder validates complete finite plain return shape", (t) => {
  const f = fixture(t);
  for (const expression of [
    "null",
    "[]",
    "{unknown:1}",
    "{text:undefined}",
    "{text:null}",
    "{stdout:1}",
    "{stderr:Promise.resolve('x')}",
    "{exit:256}",
    "{exit:-1}",
    "{exit:1.5}",
    "{delayMs:NaN}",
    "{delayMs:Infinity}",
    "{delayMs:-1}",
    "{delayMs:0.5}",
    "{delayMs:2147483648}",
    "{descendant:1}",
    "{files:{x:1}}",
    "{files:[]}",
    "Object.create({text:'x'})",
    "{[Symbol('x')]:1}",
    "{get text(){throw Error('getter')}}",
    "Object.defineProperty({},'text',{value:'x'})",
    "{files:{get x(){return 'x'}}}",
    "{files:Object.create({x:'x'})}",
  ]) {
    f.set(`export default ()=>(${expression})`);
    failure(f.run(), "shim responder failed: invalid responder response");
  }
});
test("responder synchronous boom uses exact failure contract", (t) => {
  const f = fixture(t);
  f.set(`export default ()=>{throw Error('boom')}`);
  failure(f.run(), "shim responder failed: boom");
});
test("responder awaits async success rejection and validates resolved response", (t) => {
  const f = fixture(t);
  f.set(
    `let calls=0;export default async()=>{await Promise.resolve();if(++calls!==1)throw Error('twice');return {stdout:'awaited'}}`,
  );
  ok(f.run(), "awaited");
  f.set(`export default async()=>{throw Error('rejected')}`);
  failure(f.run(), "shim responder failed: rejected");
  f.set(`export default async()=>null`);
  failure(f.run(), "shim responder failed: invalid responder response");
});
test("responder escaped local file URL and load export refusals", (t) => {
  const f = fixture(t);
  f.set(`export default ()=>({stdout:'escaped'})`);
  ok(f.run(), "escaped");
  for (const p of [
    "relative.mjs",
    "https://example.invalid/a",
    "data:text/javascript,export default 1",
  ]) {
    failure(
      f.run({ AGENTICS_EVAL_SHIM_RESPONDER: p }),
      "shim responder failed: responder path must be absolute",
    );
  }
  failure(
    f.run({ AGENTICS_EVAL_SHIM_RESPONDER: join(f.dir, "missing.mjs") }),
    "shim responder failed: cannot load responder",
  );
  f.set(`export default 1`);
  failure(f.run(), "shim responder failed: invalid responder export");
});
test("responder thrown value renderer survives getters proxies and coercion", (t) => {
  const f = fixture(t);
  for (const [value, message] of [
    ["'plain'", "plain"],
    ["42", "42"],
    ["null", "null"],
    [
      "Object.defineProperty(new Error(),'message',{get(){throw 1}})",
      "unprintable error",
    ],
    ["{toString(){throw 1}}", "unprintable error"],
    ["new Proxy({}, {get(){throw 1}})", "unprintable error"],
  ]) {
    f.set(`export default ()=>{throw ${value}}`);
    failure(f.run(), `shim responder failed: ${message}`);
  }
});
test("watch sequential concurrent complete scalar lines correlate records", async (t) => {
  const f = fixture(t);
  f.set(`export default ()=>({})`);
  for (let n = 0; n < 2; n++) ok(f.run({ AGENTICS_EVAL_SHIM_WATCH: f.watch }));
  assert.deepEqual(
    await Promise.all([f.concurrent(), f.concurrent(), f.concurrent()]),
    [0, 0, 0],
  );
  const rows = f.rows();
  assert.equal(rows.length, 5);
  const lines = f.watchRows();
  assert.equal(lines.length, 5);
  for (const line of lines) {
    assert.deepEqual(
      Object.keys(line).sort(),
      ["lane", "pid", "argv0", "callIndex"].sort(),
    );
    const row = rows.find((r) => r.pid === line.pid)!;
    assert.ok(row);
    assert.equal(line.lane, row.lane);
    assert.equal(line.callIndex, row.callIndex);
    assert.equal(line.argv0, process.execPath);
  }
});
test("watch failure follows masked record and prevents all response effects", (t) => {
  const f = fixture(t),
    marker = join(f.dir, "imported");
  writeFileSync(join(f.dir, "payload.json"), JSON.stringify({ marker }));
  f.set(
    "import {readFileSync,writeFileSync} from 'node:fs';const cfg=JSON.parse(readFileSync(new URL('./payload.json',import.meta.url),'utf8'));writeFileSync(cfg.marker,'bad');export default ()=>({descendant:true,files:{bad:'bad'}})",
  );
  failure(
    f.run(
      {
        AGENTICS_EVAL_SHIM_WATCH: f.dir,
        AGENTICS_EVAL_SHIM_COPILOT_VERSION: "v",
      },
      "copilot",
      ["--version"],
    ),
    "shim operation failed",
  );
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(join(f.cwd, "bad")), false);
  assert.equal(
    readdirSync(f.records).some((n) => n.startsWith("descendant-")),
    false,
  );
});
test("copilot exact version preserves empty and raw values with watch", (t) => {
  const f = fixture(t);
  for (const v of ["", " 1.2.3 \nraw"]) {
    ok(
      f.run(
        {
          AGENTICS_EVAL_SHIM_RESPONDER: "",
          AGENTICS_EVAL_SHIM_WATCH: f.watch,
          AGENTICS_EVAL_SHIM_COPILOT_VERSION: v,
        },
        "copilot",
        ["--version"],
      ),
      v + "\n",
    );
  }
  assert.equal(f.watchRows().length, 2);
});
test("version precedes responder and malformed script after watch", (t) => {
  const f = fixture(t),
    marker = join(f.dir, "imported");
  writeFileSync(join(f.dir, "payload.json"), JSON.stringify({ marker }));
  f.set(
    "import {readFileSync,writeFileSync} from 'node:fs';const cfg=JSON.parse(readFileSync(new URL('./payload.json',import.meta.url),'utf8'));writeFileSync(cfg.marker,'bad');throw Error('must not load');",
  );
  const script = join(f.dir, "bad.json");
  writeFileSync(script, "{");
  ok(
    f.run(
      {
        AGENTICS_EVAL_SHIM_WATCH: f.watch,
        AGENTICS_EVAL_SHIM_SCRIPT: script,
        AGENTICS_EVAL_SHIM_COPILOT_VERSION: "v",
      },
      "copilot",
      ["--version"],
    ),
    "v\n",
  );
  assert.equal(existsSync(marker), false);
  assert.equal(f.watchRows().length, 1);
});
test("version wrong lane extra argv alias and unset remain inactive", (t) => {
  const f = fixture(t);
  f.set(`export default ()=>({stdout:'normal'})`);
  for (const [lane, args] of [
    ["claude", ["--version"]],
    ["codex", ["--version"]],
    ["copilot", ["--version", "extra"]],
    ["copilot", ["-v"]],
  ] as const)
    ok(
      f.run({ AGENTICS_EVAL_SHIM_COPILOT_VERSION: "v" }, lane, [...args]),
      "normal",
    );
  ok(f.run({}, "copilot", ["--version"]), "normal");
});
test("MODE is raw data and empty controls remain inactive", (t) => {
  const f = fixture(t);
  f.set(
    `import assert from 'node:assert/strict';export default i=>{assert.deepEqual(i.env,{...process.env});assert.equal(i.env.AGENTICS_EVAL_SHIM_MODE,'m1');return {stdout:'data'}}`,
  );
  ok(f.run(), "data");
  const script = join(f.dir, "script.json");
  writeFileSync(
    script,
    JSON.stringify({
      rules: [{ match: "", responses: [{ mode: "raw", stdout: "script" }] }],
    }),
  );
  ok(
    f.run(
      {
        AGENTICS_EVAL_SHIM_RESPONDER: "",
        AGENTICS_EVAL_SHIM_WATCH: "",
        AGENTICS_EVAL_SHIM_SCRIPT: script,
      },
      "codex",
    ),
    "script",
  );
});
test("negative: responder records and watch conceal generated credentials", (t) => {
  const f = fixture(t);
  const fake = randomBytes(24).toString("hex"),
    token = randomBytes(24).toString("hex");
  Object.assign(f.env, {
    ANTHROPIC_API_KEY: fake,
    GH_TOKEN: token,
    AGENTICS_EVAL_SHIM_WATCH: f.watch,
  });
  for (const answer of [
    "return {stdout:'checked'}",
    "throw Error('fixed')",
    "return null",
  ]) {
    f.set(
      `import assert from 'node:assert/strict';export default i=>{assert.deepEqual(i.env,{...process.env});assert.equal(i.env.ANTHROPIC_API_KEY,process.env.ANTHROPIC_API_KEY);assert.equal(i.env.GH_TOKEN,process.env.GH_TOKEN);${answer}}`,
    );
    const r = f.run();
    const raw = f.raw();
    for (const secret of [fake, token])
      assert.equal(
        raw.includes(secret),
        false,
        "generated credential leaked in actual raw record",
      );
    assert.equal(f.rows().at(-1)!.env.ANTHROPIC_API_KEY, "[MASKED]");
    assert.equal(f.rows().at(-1)!.env.GH_TOKEN, "[MASKED]");
    if (answer.startsWith("throw")) failure(r, "shim responder failed: fixed");
    else if (answer === "return null")
      failure(r, "shim responder failed: invalid responder response");
    else ok(r, "checked");
    const watch = readFileSync(f.watch, "utf8");
    for (const secret of [fake, token])
      assert.equal(watch.includes(secret), false);
    for (const row of f.watchRows())
      assert.deepEqual(
        Object.keys(row).sort(),
        ["lane", "pid", "argv0", "callIndex"].sort(),
      );
  }
});

type Member = {
  pid: number;
  creationTime: string;
  state?: string;
  ppid?: number;
  group?: number;
};
type Descendant = {
  pid: number;
  parentPid: number;
  role: string;
  lane: string;
  heartbeat: string;
  complete: boolean;
};
type Observation = {
  phase: string;
  positive: boolean;
  shimPid: number;
  status: number | null;
  signal: string | null;
  readyMs: number;
  marker: boolean;
  watch: unknown[];
  variants: { name: string; status: number | null; stderr: string }[];
  stdout: string;
  stderr: string;
  descendant: Descendant | null;
  atOutput: Descendant | null;
  shimRecords: { role: string; pid: number; env: Record<string, string> }[];
};
type Control = {
  send(payload: string): Promise<void>;
  nextFrame(): Promise<unknown>;
  snapshot(): Promise<readonly Member[]>;
};
function procMembers(): Member[] {
  return readdirSync("/proc")
    .filter((n) => /^\d+$/.test(n))
    .flatMap((n) => {
      try {
        const raw = readFileSync(`/proc/${n}/stat`, "utf8"),
          fields = raw.slice(raw.lastIndexOf(")") + 2).split(" ");
        return [
          {
            pid: Number(n),
            creationTime: fields[19]!,
            state: fields[0],
            ppid: Number(fields[1]),
            group: Number(fields[2]),
          },
        ];
      } catch (cause) {
        if (
          ["ENOENT", "ESRCH"].includes(
            (cause as NodeJS.ErrnoException).code ?? "",
          )
        )
          return [];
        throw cause;
      }
    });
}
const live = (members: readonly Member[]) =>
  members.filter((m) => m.state !== "Z");
const identity = (member: Member) => `${member.pid}:${member.creationTime}`;
type Receipt = {
  baseline: readonly Member[];
  started: readonly Member[];
  before: readonly Member[];
  after: readonly Member[];
  precleanup: readonly Member[];
  end: readonly Member[];
  observation: Observation;
  afterWait: Observation;
  ended: boolean;
};
async function observe(
  control: Control,
  scenario: string,
  trace: Partial<Receipt>,
): Promise<Receipt> {
  const boot = (await control.nextFrame()) as { phase: string; pid: number };
  assert.equal(boot.phase, "boot");
  const baseline = await control.snapshot();
  trace.baseline = baseline;
  assert.ok(baseline.some((m) => m.pid === boot.pid));
  await control.send(JSON.stringify({ op: "run" }));
  const positive = (await control.nextFrame()) as {
    phase: string;
    pid: number;
    complete: boolean;
  };
  assert.equal(positive.phase, "control");
  assert.equal(positive.complete, true, "standalone control readiness missing");
  const positiveMembers = await control.snapshot();
  const positiveMember = positiveMembers.find((m) => m.pid === positive.pid);
  assert.ok(
    positiveMember,
    "actual standalone descendant absent from native census",
  );
  Object.assign(trace, { positive, positiveMembers });
  await control.send(JSON.stringify({ op: "observe" }));
  const startedFrame = (await control.nextFrame()) as {
    phase: string;
    shimPid: number;
  };
  assert.equal(startedFrame.phase, "started");
  const started = await control.snapshot();
  trace.started = started;
  const observation = (await control.nextFrame()) as Observation;
  assert.equal(observation.phase, "observation");
  const before = await control.snapshot();
  Object.assign(trace, { observation, before });
  await control.send(JSON.stringify({ op: "wait" }));
  const afterWait = (await control.nextFrame()) as Observation;
  assert.equal(afterWait.phase, "observation");
  await delay(130);
  const after = await control.snapshot();
  Object.assign(trace, { afterWait, after });
  // Preserve positive leak evidence before the cooperative request or terminal Job/namespace teardown.
  const precleanup = await control.snapshot();
  trace.precleanup = precleanup;
  if (scenario !== "leak") {
    await control.send(JSON.stringify({ op: "release" }));
    assert.equal(
      ((await control.nextFrame()) as { phase: string }).phase,
      "released",
    );
  }
  let end = await control.snapshot();
  const target = observation.descendant?.pid;
  if (scenario !== "leak" && target) {
    const deadline = Date.now() + 2500;
    while (live(end).some((m) => m.pid === target) && Date.now() < deadline) {
      await delay(30);
      end = await control.snapshot();
    }
  }
  const ended =
    target !== undefined && !live(end).some((m) => m.pid === target);
  Object.assign(trace, { end, ended });
  return {
    baseline,
    started,
    before,
    after,
    precleanup,
    end,
    observation,
    afterWait,
    ended,
  };
}
async function run(t: TestContext, scenario: string): Promise<Receipt> {
  const operationStart = performance.now();
  const observationEnd = operationStart + 10000;
  const ownershipEnd = operationStart + 15000;
  const dir = mkdtempSync(join(tmpdir(), "agentics-shim-desc-"));
  const env: Record<string, string> = {};
  for (const name of [
    "SYSTEMROOT",
    "WINDIR",
    "PATH",
    "PATHEXT",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
  ]) {
    const e = Object.entries(process.env).find(
      ([k, v]) => k.toUpperCase() === name && v !== undefined,
    );
    if (e) env[name] = e[1]!;
  }
  let receipt: Receipt | undefined;
  const trace: Partial<Receipt> = {};
  const args = [join(here, "responder-probe.ts"), scenario, dir];
  if (process.platform === "win32") {
    const result = await withWindowsContainment(
      {
        command: process.execPath,
        args,
        cwd: root,
        env,
        timeoutMs: 15000,
        observationTimeoutMs: 10000,
      },
      async (control) => {
        receipt = await observe(control, scenario, trace);
        return JSON.stringify(receipt);
      },
    );
    t.diagnostic(JSON.stringify({ scenario, trace, receipt, result }));
    assert.equal(result.cleanup.confirmedEmpty, true);
    assert.deepEqual(result.cleanup.errors, []);
    for (const field of [
      "startupError",
      "observationError",
      "snapshotError",
      "checkpointError",
    ] as const)
      assert.equal(result[field], undefined, `native probe ${field}`);
    assert.ok(receipt, "native observation missing");
    if (scenario === "leak" && receipt.observation.descendant)
      assert.ok(
        result.survivors?.some(
          (m) => m.pid === receipt!.observation.descendant?.pid,
        ),
        "positive survivor missing from held precleanup result",
      );
    rmSync(dir, { recursive: true, force: true });
    return receipt;
  }
  const outerBaseline = live(procMembers());
  const child = spawn(process.execPath, args, {
    cwd: root,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr.on("data", () => {});
  child.stdin.on("error", () => {});
  let exit: { code: number | null; signal: string | null } | undefined;
  const closed = new Promise<void>((accept, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => {
      exit = { code, signal };
      accept();
    });
  });
  const queue: unknown[] = [];
  let waiter: ((value: unknown) => void) | undefined;
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    const frame = JSON.parse(line);
    assert.equal(frame.kind, "data");
    if (waiter) {
      const accept = waiter;
      waiter = undefined;
      accept(frame.payload);
    } else queue.push(frame.payload);
  });
  let cleaning = false;
  const control: Control = {
    send: async (payload) => {
      child.stdin.write(
        JSON.stringify({ kind: "data", payload: JSON.parse(payload) }) + "\n",
      );
    },
    nextFrame: async () => {
      const next = queue.length
        ? Promise.resolve(queue.shift())
        : new Promise<unknown>((accept) => {
            waiter = accept;
          });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          next,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("fixed probe frame timeout")),
              Math.max(
                1,
                (cleaning ? ownershipEnd : observationEnd) - performance.now(),
              ),
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    snapshot: async () => procMembers(),
  };
  try {
    receipt = await observe(control, scenario, trace);
  } finally {
    cleaning = true;
    // Linux's positive leak is observed first, then cooperatively released; the outer exact namespace remains terminal authority.
    if (existsSync(join(dir, "records")))
      writeFileSync(join(dir, "records", "release"), "");
    if (existsSync(join(dir, "control-records")))
      writeFileSync(join(dir, "control-records", "release"), "");
    await control.send(JSON.stringify({ op: "done" }));
    assert.equal(
      ((await control.nextFrame()) as { phase: string }).phase,
      "done",
    );
    child.stdin.end();
    await closed;
    assert.deepEqual(exit, { code: 0, signal: null });
    const deadline = Date.now() + Math.max(0, ownershipEnd - performance.now());
    let remaining: Member[];
    do {
      remaining = live(procMembers()).filter(
        (m) => !outerBaseline.some((b) => identity(b) === identity(m)),
      );
      if (!remaining.length) break;
      await delay(30);
    } while (Date.now() < deadline);
    t.diagnostic(
      JSON.stringify({
        scenario,
        trace,
        receipt,
        outerBaseline,
        postcleanup: live(procMembers()),
        cleanupConfirmed: remaining.length === 0,
      }),
    );
    assert.deepEqual(
      remaining,
      [],
      "new live namespace instances remain after cooperative cleanup",
    );
    rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(receipt);
  return receipt;
}
function nativeDescendant(receipt: Receipt) {
  const desc = receipt.observation.descendant;
  assert.ok(
    desc?.complete,
    "candidate descendant readiness record/pid/heartbeat missing",
  );
  assert.equal(desc.role, "descendant");
  assert.equal(desc.lane, "claude");
  assert.equal(desc.parentPid, receipt.observation.shimPid);
  assert.ok(
    !receipt.baseline.some((m) => m.pid === desc.pid),
    "descendant record aliases a baseline member",
  );
  const before = live(receipt.before).find((m) => m.pid === desc.pid);
  assert.ok(before, "descendant not observed natively before cleanup");
  const after = live(receipt.after).find((m) => m.pid === desc.pid);
  assert.ok(after, "same descendant not alive after shim exit");
  assert.equal(
    identity(before),
    identity(after),
    "descendant instance changed",
  );
  assert.ok(
    live(receipt.precleanup).some((m) => identity(m) === identity(before)),
    "positive survivor erased before cleanup",
  );
  return desc;
}

test(
  "negative: responder descendant is ready before delay",
  { timeout: 20000 },
  async (t) => {
    const r = await run(t, "delay-descendant");
    assert.equal(r.afterWait.shimRecords.length, 1, "actual record missing");
    assert.equal(
      r.observation.marker,
      true,
      "responder selection marker missing",
    );
    assert.equal(r.observation.watch.length, 1, "watch missing");
    nativeDescendant(r);
    assert.ok(
      r.observation.readyMs <= 1000,
      "readiness missed one-second bound",
    );
    assert.equal(r.observation.status, null, "shim must still be waiting");
    assert.equal(r.afterWait.status, 0);
    if (process.platform === "linux") {
      const parent = r.before.find((m) => m.pid === r.observation.shimPid),
        child = r.before.find((m) => m.pid === r.observation.descendant!.pid);
      assert.ok(parent && child);
      assert.equal(parent.group, child.group);
    }
  },
);
test(
  "responder deliberate descendant leak retains native positive survivor",
  { timeout: 20000 },
  async (t) => {
    const r = await run(t, "leak");
    assert.equal(r.observation.shimRecords.length, 1);
    assert.equal(r.observation.marker, true);
    assert.equal(r.afterWait.status, 0);
    nativeDescendant(r);
  },
);
test(
  "responder post start output diagnostic and file errors retain cleanup",
  { timeout: 20000 },
  async (t) => {
    const r = await run(t, "post-start-error");
    assert.equal(r.observation.shimRecords.length, 4);
    assert.equal(r.observation.marker, true);
    assert.deepEqual(
      r.observation.variants.map((v) => v.name),
      ["stdout", "stderr", "diagnostic", "file"],
    );
    for (const v of r.observation.variants) {
      assert.equal(v.status, 70, v.name);
      assert.equal(/unhandled|stack|CLIXML/i.test(v.stderr), false);
    }
    nativeDescendant(r);
  },
);
