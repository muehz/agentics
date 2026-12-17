import { stripTypeScriptTypes } from "node:module";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test, type TestContext } from "node:test";
import { pinnedKoffiVersion } from "../../process/koffi-pin.ts";
import { lookPath } from "../../process/resolve.ts";
import { extractProviderOutput } from "../../provider/response-core.ts";
import {
  installShim,
  installShims,
  mergeShimEnv,
  type ShimLane,
  type InstalledShims,
} from "./install.ts";

const here = dirname(fileURLToPath(import.meta.url));
assert.ok(
  (process.platform === "win32" &&
    process.env.AGENTICS_SHIM_SUITE_CONTAINED === "windows-job") ||
    (process.platform === "linux" &&
      process.env.AGENTICS_SHIM_SUITE_CONTAINED === "linux-namespace" &&
      process.env.AGENTICS_POSIX_LIFECYCLE_CONTAINER === "1"),
  "installer fixture requires fixed owned suite; marker is not ownership proof",
);
const sha = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");
function nativeMembers(): string[] {
  return readdirSync("/proc")
    .filter((n) => /^\d+$/.test(n))
    .flatMap((n) => {
      try {
        const raw = readFileSync(`/proc/${n}/stat`, "utf8"),
          fields = raw.slice(raw.lastIndexOf(")") + 2).split(" ");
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
let baseline: string[] = [];
beforeEach(() => {
  if (process.platform === "linux") baseline = nativeMembers();
});
afterEach((t) => {
  if (process.platform === "linux") {
    const after = nativeMembers();
    t.diagnostic(
      `installer native baseline=${JSON.stringify(baseline)} precleanup=${JSON.stringify(after)}`,
    );
    assert.deepEqual(
      after.filter((m) => !baseline.includes(m)),
      [],
      "installer left new live namespace instances",
    );
  }
});
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "agentics-install-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function hostEnv(): Record<string, string | undefined> {
  if (process.platform !== "win32") return { ...process.env };
  const inherited =
    Object.entries(process.env).find(
      ([name]) => name.toUpperCase() === "PATH",
    )?.[1] ?? "";
  const gitDir = inherited
    .split(delimiter)
    .find((dir) => isAbsolute(dir) && existsSync(join(dir, "git.exe")));
  assert.ok(gitDir, "native Git prerequisite unavailable");
  // Each native Windows candidate is expensive; the fixture supplies a bounded real host lookup environment.
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => name.toUpperCase() !== "PATH",
      ),
    ),
    PATH: gitDir,
  };
}
const find = (name: string, env = hostEnv()) =>
  lookPath(name, { env, platform: process.platform, cwd: process.cwd() });
test("installer prerequisite: actual native lookPath and pinned POSIX access", () => {
  if (process.platform === "linux")
    assert.equal(
      createRequire(import.meta.url)("koffi").version,
      pinnedKoffiVersion(),
    );
  const git = find("git");
  assert.ok(isAbsolute(git));
  assert.equal(statSync(git).isFile(), true);
});
const exe = (installed: InstalledShims, lane = "claude") =>
  join(installed.binDir, process.platform === "win32" ? `${lane}.exe` : lane);
function created(installed: InstalledShims) {
  assert.ok(isAbsolute(installed.binDir));
  assert.equal(
    existsSync(installed.binDir),
    true,
    "installer must create binDir",
  );
  assert.ok(
    installed.env.AGENTICS_EVAL_SHIM_DIR,
    "record directory projection required",
  );
  assert.ok(isAbsolute(installed.env.AGENTICS_EVAL_SHIM_DIR));
  assert.equal(
    statSync(installed.env.AGENTICS_EVAL_SHIM_DIR).isDirectory(),
    true,
  );
}
function execute(
  t: TestContext,
  installed: InstalledShims,
  lane: string,
  args: readonly string[],
  input: Buffer,
  extra: Record<string, string> = {},
) {
  created(installed);
  const command = exe(installed, lane);
  assert.ok(
    existsSync(command),
    "installed wrapper required before fixture launch",
  );
  const cwd = join(dirname(installed.binDir), "work");
  mkdirSync(cwd, { recursive: true });
  const result = spawnSync(command, args, {
    cwd,
    env: { ...installed.env, ...extra },
    input,
    timeout: 10000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  assert.equal(
    result.error,
    undefined,
    "wrapper startup failure is not a behavioral assertion",
  );
  assert.equal(result.signal, null);
  t.diagnostic(
    `installer owned native direct-child pid=${result.pid} exit=${result.status}`,
  );
  return result;
}

test("installer resources, default three lanes and exact vendor-free PATH via actual lookPath", async (t) => {
  const dir = fixture(t),
    env = hostEnv(),
    git = dirname(find("git", env)),
    installed = await installShims(dir, { env });
  created(installed);
  assert.equal(installed.binDir, join(dir, "bin"));
  assert.equal(installed.env.AGENTICS_EVAL_SHIM_DIR, join(dir, "records"));
  const system = Object.entries(env).find(
    ([k]) => k.toUpperCase() === "SYSTEMROOT",
  )?.[1];
  const expected = [
    installed.binDir,
    dirname(process.execPath),
    git,
    ...(process.platform === "win32" ? [join(system!, "System32")] : []),
  ];
  assert.deepEqual(installed.env.PATH!.split(delimiter), expected);
  for (const lane of ["claude", "codex", "copilot"])
    assert.equal(find(lane, installed.env), exe(installed, lane));
});
test("negative: shim PATH hides real CLIs and leaves host env unchanged", async (t) => {
  const dir = fixture(t),
    decoy = join(dir, "host-decoy");
  mkdirSync(decoy);
  const name = process.platform === "win32" ? "codex.exe" : "codex";
  writeFileSync(join(decoy, name), "host decoy must never execute", {
    mode: 0o755,
  });
  const host = hostEnv();
  const env = {
      ...host,
      PATH: decoy + delimiter + (host.PATH ?? ""),
    },
    before = { ...env };
  assert.equal(find("codex", env), join(decoy, name));
  const installed = await installShims(join(dir, "shim"), {
    lanes: ["claude"],
    env,
  });
  assert.deepEqual(env, before);
  created(installed);
  assert.equal(
    installed.env.PATH!.split(delimiter).includes(decoy),
    false,
    "host PATH leaked",
  );
  assert.throws(
    () => find("codex", installed.env),
    /executable file not found/,
  );
  assert.equal(existsSync(exe(installed, "codex")), false);
});
test("negative: private extra-directory seam rejects omitted-lane exposure exactly", async (t) => {
  const dir = fixture(t),
    decoy = join(dir, "extra");
  mkdirSync(decoy);
  writeFileSync(
    join(decoy, process.platform === "win32" ? "codex.exe" : "codex"),
    "never execute",
    { mode: 0o755 },
  );
  await assert.rejects(
    installShims(
      join(dir, "shim"),
      { lanes: ["claude"], env: hostEnv() },
      { extraDirectories: () => [decoy] },
    ),
    { message: `shim PATH would expose a real codex in ${decoy}` },
  );
});
test("mergeShimEnv sets every patch name, preserves inputs/unrelated names and native case policy", () => {
  const base = Object.freeze({
      Path: "old",
      pAtH: "other",
      PATH: "third",
      Unrelated: "kept",
      Alpha_Mixed: "original",
    }),
    patch = Object.freeze({
      PATH: "new",
      AGENTICS_EVAL_SHIM_DIR: "records",
      Alpha_Mixed: "updated",
    });
  const result = mergeShimEnv(base, patch);
  assert.notEqual(result, base);
  assert.equal(result.PATH, "new");
  assert.equal(result.AGENTICS_EVAL_SHIM_DIR, "records");
  assert.equal(result.Unrelated, "kept");
  assert.equal(result.Alpha_Mixed, "updated");
  assert.deepEqual(base, {
    Path: "old",
    pAtH: "other",
    PATH: "third",
    Unrelated: "kept",
    Alpha_Mixed: "original",
  });
  assert.deepEqual(patch, {
    PATH: "new",
    AGENTICS_EVAL_SHIM_DIR: "records",
    Alpha_Mixed: "updated",
  });
  assert.deepEqual(
    Object.keys(result)
      .filter((n) => n.toUpperCase() === "PATH")
      .sort(),
    process.platform === "win32" ? ["PATH"] : ["PATH", "Path", "pAtH"].sort(),
  );
});
test("record directory override is honored without mutating supplied env", async (t) => {
  const dir = fixture(t),
    override = join(dir, "custom-records"),
    env = Object.freeze({ ...hostEnv(), AGENTICS_EVAL_SHIM_DIR: override });
  const installed = await installShims(join(dir, "shim"), {
    lanes: ["claude"],
    env,
  });
  created(installed);
  assert.equal(installed.env.AGENTICS_EVAL_SHIM_DIR, override);
  assert.equal(env.AGENTICS_EVAL_SHIM_DIR, override);
  const result = execute(
    t,
    installed,
    "claude",
    ["--model", "fixture"],
    Buffer.from(""),
  );
  assert.equal(result.status, 0);
  assert.equal(
    readdirSync(override).some((n) => n.endsWith(".record.json")),
    true,
  );
});
test("real shim wrapper preserves 1MiB binary stdin/raw argv/env case without warning", async (t) => {
  const dir = fixture(t),
    installed = await installShims(dir, { lanes: ["claude"], env: hostEnv() });
  const input = Buffer.concat([
      Buffer.from([0, 255, 0xe2, 0x82, 13, 10]),
      Buffer.alloc(1024 * 1024, 120),
    ]),
    args = [
      "--model",
      "m",
      "",
      "b c",
      "Edit(./outputs/**)",
      'windows.sandbox="elevated"',
      "tail\\\\",
    ];
  const result = execute(t, installed, "claude", args, input, {
    Alpha_Mixed: "1",
  });
  assert.equal(result.status, 0);
  assert.equal(result.stderr.length, 0);
  assert.equal(
    JSON.parse(extractProviderOutput("claude", result.stdout).final.toString())
      .model,
    "m",
  );
  const names = readdirSync(installed.env.AGENTICS_EVAL_SHIM_DIR!).filter((n) =>
    n.endsWith(".record.json"),
  );
  assert.equal(names.length, 1);
  const record = JSON.parse(
    readFileSync(
      join(installed.env.AGENTICS_EVAL_SHIM_DIR!, names[0]!),
      "utf8",
    ),
  );
  assert.equal(record.stdinSha256, sha(input));
  assert.deepEqual(record.argv, args);
  assert.equal(record.env.Alpha_Mixed, "1");
  assert.deepEqual(
    Object.keys(record.env).filter((n) => n.toUpperCase() === "ALPHA_MIXED"),
    ["Alpha_Mixed"],
  );
  assert.equal(record.env.PATH, installed.env.PATH);
});
test("real wrapper relays script native exit9 after recording", async (t) => {
  const dir = fixture(t),
    script = join(dir, "script.json");
  writeFileSync(
    script,
    JSON.stringify({
      rules: [{ match: "", responses: [{ mode: "exit", code: 9 }] }],
    }),
  );
  const installed = await installShims(join(dir, "shim"), {
    lanes: ["claude"],
    env: { ...hostEnv(), AGENTICS_EVAL_SHIM_SCRIPT: script },
  });
  const result = execute(t, installed, "claude", [], Buffer.alloc(0));
  assert.equal(result.status, 9);
  assert.equal(result.stdout.length, 0);
  assert.equal(result.stderr.length, 0);
});
for (const extension of [".mjs", ".ts"])
  test(`custom ${extension} entry literal path/raw stdio/env/native exit6`, async (t) => {
    const dir = fixture(t),
      entryDir = join(
        dir,
        "space ' $AGENTICS_EVAL_LITERAL `ticks ; (paren) & percent%",
      );
    mkdirSync(entryDir);
    const entry = join(entryDir, "entry ' $literal `data ;" + extension);
    const source = join(here, "install-entry.fixture.ts");
    if (extension === ".mjs") {
      writeFileSync(entry, stripTypeScriptTypes(readFileSync(source, "utf8")));
    } else {
      copyFileSync(source, entry);
    }
    const installed = await installShim({
      dir: join(dir, "shim"),
      lane: "codex",
      entry,
      env: hostEnv(),
    });
    const input = Buffer.concat([
        Buffer.from([0, 255, 13, 10]),
        Buffer.alloc(1024 * 1024, 65),
      ]),
      args = [
        "exit6",
        "",
        'quoted "value"',
        "Edit(./outputs/**)",
        "b c",
        'windows.sandbox="elevated"',
        "trail\\",
      ];
    const result = execute(t, installed, "codex", args, input, {
      Alpha_Mixed: "1",
      AGENTICS_EVAL_LITERAL: "MUST_NOT_EXPAND",
    });
    assert.equal(result.status, 6);
    assert.deepEqual(
      result.stdout.subarray(0, 4),
      Buffer.from([0, 255, 13, 10]),
    );
    assert.deepEqual(result.stderr, Buffer.from("err\r\n"));
    const data = JSON.parse(result.stdout.subarray(4).toString());
    assert.deepEqual(data, {
      argv: ["codex", ...args],
      inputSha256: sha(input),
      alpha: "1",
      alphaNames: ["Alpha_Mixed"],
      path: installed.env.PATH,
    });
    assert.equal(existsSync(join(dir, "MUST_NOT_EXPAND")), false);
  });
test("POSIX installed wrapper native form and executable permissions", async (t) => {
  if (process.platform === "win32") {
    t.skip("shim form differs by platform");
    return;
  }
  const installed = await installShims(fixture(t), {
    lanes: ["claude"],
    env: hostEnv(),
  });
  created(installed);
  const name = exe(installed);
  const fd = openSync(name, "r");
  try {
    assert.equal(fstatSync(fd).mode & 0o111, 0o111);
    assert.ok(readFileSync(fd, "utf8").startsWith("#!/bin/sh\n"));
  } finally {
    closeSync(fd);
  }
  assert.equal(existsSync(name + ".cmd"), false);
});
test("Windows real PE/sidecars use absolute data paths and common compiled binary", async (t) => {
  if (process.platform !== "win32") {
    t.skip("shim form differs by platform");
    return;
  }
  const dir = fixture(t),
    installed = await installShims(dir, { env: hostEnv() });
  created(installed);
  let hash: string | undefined;
  for (const lane of ["claude", "codex", "copilot"]) {
    const name = exe(installed, lane),
      bytes = readFileSync(name);
    assert.equal(bytes.subarray(0, 2).toString(), "MZ");
    assert.equal(existsSync(join(installed.binDir, lane + ".cmd")), false);
    const config = JSON.parse(
      readFileSync(join(installed.binDir, lane + ".shim.json"), "utf8"),
    );
    assert.equal(config.node, process.execPath);
    assert.equal(config.entry, join(here, "shim.ts"));
    assert.equal(bytes.includes(Buffer.from(config.entry, "utf16le")), false);
    assert.equal(bytes.includes(Buffer.from(config.node, "utf16le")), false);
    if (hash) assert.equal(sha(bytes), hash);
    hash = sha(bytes);
  }
});
for (const [label, request, error] of [
  [
    "wrong lane",
    { lane: "wrong", entry: join(here, "install-entry.fixture.ts") },
    "shim lane invalid",
  ],
  [
    "relative entry",
    { lane: "claude", entry: "relative.mjs" },
    "shim entry must be absolute .mjs or .ts",
  ],
  [
    "wrong entry extension",
    { lane: "claude", entry: join(here, "entry.cmd") },
    "shim entry must be absolute .mjs or .ts",
  ],
] as const)
  test(`negative: ${label} rejected before creating compiler/wrapper resources`, async (t) => {
    const dir = fixture(t),
      before = readdirSync(dir);
    await assert.rejects(
      installShim({
        dir,
        lane: request.lane as ShimLane,
        entry: request.entry,
        env: hostEnv(),
      }),
      { message: error },
    );
    if (label === "wrong lane")
      await assert.rejects(
        installShims(dir, {
          lanes: [request.lane as ShimLane],
          env: hostEnv(),
        }),
        { message: error },
      );
    assert.deepEqual(readdirSync(dir), before);
  });
test("negative: relative record projection/extra directory rejected before resources", async (t) => {
  const dir = fixture(t);
  await assert.rejects(
    installShims(dir, {
      env: { ...hostEnv(), AGENTICS_EVAL_SHIM_DIR: "relative-records" },
    }),
    { message: "shim record directory must be absolute" },
  );
  assert.deepEqual(readdirSync(dir), []);
  await assert.rejects(
    installShims(
      dir,
      { env: hostEnv() },
      { extraDirectories: () => ["relative-bin"] },
    ),
    { message: "shim extra directory must be absolute" },
  );
  assert.deepEqual(readdirSync(dir), []);
});
test("quoted literal node executable path is used by the installed wrapper", async (t) => {
  const dir = fixture(t),
    installed = await installShims(join(dir, "prerequisite"), {
      lanes: ["claude"],
      env: hostEnv(),
    });
  created(installed);
  const nodeDir = join(
    dir,
    process.platform === "win32"
      ? "node ' $literal `ticks & (copy)%"
      : "node ' $literal `ticks ; (copy)",
  );
  mkdirSync(nodeDir);
  const node = join(
    nodeDir,
    process.platform === "win32" ? "node.exe" : "node",
  );
  copyFileSync(process.execPath, node);
  const target = join(dir, "owned-child-install");
  const result = spawnSync(
    node,
    [
      join(here, "install-entry.fixture.ts"),
      "--owned-node-path-control",
      target,
    ],
    {
      env: { ...hostEnv(), AGENTICS_INSTALL_EXPECTED_NODE: node },
      timeout: 20000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    },
  );
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  t.diagnostic(
    `quoted node native direct-child pid=${result.pid} exit=${result.status}`,
  );
  assert.equal(result.status, 0, result.stderr?.toString());
  assert.equal(result.stdout.toString(), "quoted node control passed\n");
});

test("negative: PATH delimiter in a projected bin directory is refused before resources", async (t) => {
  const dir = fixture(t),
    projected = join(dir, "bad" + delimiter + "projection");
  mkdirSync(projected);
  await assert.rejects(installShims(projected, { env: hostEnv() }), {
    message: "shim PATH directory cannot contain delimiter",
  });
  assert.deepEqual(readdirSync(projected), []);
});
