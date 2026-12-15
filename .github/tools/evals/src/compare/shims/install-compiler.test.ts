import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import type { ManagedResult, ManagedSpec } from "../../process/types.ts";

const systemDirectory = resolve("trusted Windows", "System32");

async function fixture() {
  const home = mkdtempSync(join(tmpdir(), "agentics-compiler-protocol-"));
  const starts: {
    child: EventEmitter;
    spec: ManagedSpec;
    output: string;
    finish: (result: ManagedResult) => void;
  }[] = [];
  const result = (patch: Partial<ManagedResult> = {}): ManagedResult => ({
    exitCode: 70,
    signal: null,
    timedOut: false,
    cancelled: false,
    stopped: false,
    outputLimit: false,
    pipeTimeout: false,
    cleanupTimedOut: false,
    errors: [],
    captured: {},
    launcherPid: 101,
    targetPid: 102,
    ...patch,
  });
  const bindings = {
    windowsSystemDirectory: () => systemDirectory,
    startManaged(spec: ManagedSpec) {
      const child = new EventEmitter();
      let finish!: (result: ManagedResult) => void;
      const wait = new Promise<ManagedResult>((resolve) => {
        finish = resolve;
      });
      starts.push({
        child,
        spec,
        output: join(spec.env.TEMP!, "wrapper.exe"),
        finish,
      });
      child.on("error", () => {});
      child.on("close", (code: number, signal: NodeJS.Signals | null) =>
        finish(result({ exitCode: code, signal })),
      );
      return { wait: () => wait };
    },
  };
  const key = `__compilerProtocol${Math.random().toString(36).slice(2)}`;
  const globals = globalThis as typeof globalThis & Record<string, unknown>;
  globals[key] = bindings;
  const access = `globalThis[${JSON.stringify(key)}]`;
  const url = new URL("./install.ts", import.meta.url);
  let source = stripTypeScriptTypes(readFileSync(url, "utf8"));
  source = source.replace(
    /^import \{ startManaged \} from "[^"\n]+";/m,
    `const {startManaged}=${access};`,
  );
  source = source.replace(
    /^import \{ windowsAdapter \} from "[^"\n]+";/m,
    "const windowsAdapter={};",
  );
  source = source.replace(
    /^import \{ windowsSystemDirectory \} from "[^"\n]+";/m,
    `const {windowsSystemDirectory}=${access};`,
  );
  source = source.replace(
    /from "(\.[^"\n]+)"/g,
    (_match, relative: string) =>
      `from ${JSON.stringify(new URL(relative, url).href)}`,
  );
  source = source.replaceAll("import.meta.url", JSON.stringify(url.href));
  source += "\nexport {compile};";
  const module = (await import(
    `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
  )) as { compile(dir: string): Promise<string> };
  return {
    home,
    starts,
    result,
    compile: () => module.compile(home),
    dispose() {
      delete globals[key];
      rmSync(home, { recursive: true, force: true });
    },
  };
}

test("runs the trusted framework compiler directly as the managed target", async () => {
  const f = await fixture();
  try {
    const pending = f.compile();
    void pending.catch(() => {});
    const { spec } = f.starts[0]!;
    const systemRoot = dirname(systemDirectory);
    const framework = join(
      systemRoot,
      "Microsoft.NET",
      process.arch === "ia32" ? "Framework" : "Framework64",
      "v4.0.30319",
    );
    assert.equal(spec.command, join(framework, "csc.exe"));
    const scratch = spec.env.TEMP;
    assert.ok(scratch);
    const output = join(scratch, "wrapper.exe");
    const source = join(scratch, "wrapper.cs");
    const resources = join(scratch, "empty.obj");
    assert.deepEqual(spec.args, [
      "/nologo",
      "/noconfig",
      "/nostdlib+",
      "/codepage:65001",
      `/win32res:${resources}`,
      "/target:exe",
      "/platform:anycpu",
      `/out:${output}`,
      `/reference:${join(framework, "mscorlib.dll")}`,
      `/reference:${join(framework, "System.dll")}`,
      `/reference:${join(framework, "System.Core.dll")}`,
      `/reference:${join(framework, "System.Web.Extensions.dll")}`,
      source,
    ]);
    assert.match(
      readFileSync(source, "utf8"),
      /public static class AgenticsShim/,
    );
    const coff = readFileSync(resources);
    assert.equal(
      coff.readUInt16LE(0),
      0x014c,
      "resource object machine is I386",
    );
    assert.equal(coff.readUInt16LE(2), 2, "resource object has two sections");
    const directory = coff.readUInt32LE(20 + 20);
    assert.deepEqual(
      coff.subarray(directory, directory + 16),
      Buffer.alloc(16),
    );
    assert.deepEqual(spec.env, {
      SYSTEMROOT: systemRoot,
      WINDIR: systemRoot,
      PATH: systemDirectory,
      TEMP: scratch,
      TMP: scratch,
    });
    assert.equal(spec.stdin, undefined);
    assert.equal(spec.cwd, f.home);
    assert.equal(spec.timeoutMs, 10000);
    assert.equal(spec.cleanupTimeoutMs, 5000);
    writeFileSync(output, "MZ-complete");
    f.starts[0]!.child.emit("close", 0, null);
    assert.equal(await pending, output);
  } finally {
    for (const entry of f.starts) entry.child.emit("close", 70, null);
    f.dispose();
  }
});

test("negative: post-spawn compiler error cannot release cache before closure", async () => {
  const f = await fixture();
  try {
    const first = f.compile();
    let settled = false;
    void first.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    f.starts[0]!.child.emit("error", new Error("termination refused"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    const retry = f.compile();
    void retry.catch(() => {});
    assert.equal(
      settled,
      false,
      "compiler rejected before managed cleanup settled",
    );
    assert.equal(
      f.starts.length,
      1,
      "retry launched while original compiler still owned resources",
    );
    f.starts[0]!.child.emit("close", 70, null);
    await Promise.allSettled([first, retry]);
  } finally {
    for (const entry of f.starts) entry.child.emit("close", 70, null);
    f.dispose();
  }
});

test("negative: unconfirmed compiler cleanup blocks retries and preserves partial output", async () => {
  const f = await fixture();
  try {
    const first = f.compile();
    void first.catch(() => {});
    const entry = f.starts[0]!;
    writeFileSync(entry.output, "partial");
    entry.child.emit("error", new Error("timeout kill failed"));
    entry.finish(
      f.result({
        exitCode: null,
        cleanupTimedOut: true,
        errors: ["cleanup unconfirmed"],
      }),
    );
    await assert.rejects(first);
    const retry = f.compile();
    void retry.catch(() => {});
    assert.equal(
      f.starts.length,
      1,
      "unconfirmed cleanup must retain failed cache entry",
    );
    assert.equal(readFileSync(entry.output, "utf8"), "partial");
    await assert.rejects(retry);
  } finally {
    for (const entry of f.starts) entry.child.emit("close", 70, null);
    f.dispose();
  }
});

async function unconfirmedCause(patch: Partial<ManagedResult>) {
  const f = await fixture();
  try {
    const pending = f.compile();
    void pending.catch(() => {});
    f.starts[0]!.finish(f.result(patch));
    const error = await pending.then(
      () => assert.fail("unconfirmed compile resolved"),
      (error: unknown) => error,
    );
    assert.ok(error instanceof Error);
    assert.equal(error.message, "shim compiler cleanup unconfirmed");
    assert.ok(
      error.cause instanceof Error,
      "unconfirmed compile error must carry an Error cause",
    );
    return error.cause.message;
  } finally {
    for (const entry of f.starts) entry.child.emit("close", 70, null);
    f.dispose();
  }
}

test("unconfirmed compile names an unobserved exit and the adapter's error", async () => {
  const adapterError =
    "Windows Job native operations unavailable: koffi 3.3.8 does not match pinned 3.3.7";
  assert.equal(
    await unconfirmedCause({
      exitCode: null,
      signal: null,
      errors: [adapterError],
    }),
    `exit not observed; ${adapterError}`,
  );
});

test("unconfirmed compile names a cleanup timeout after a clean exit", async () => {
  assert.equal(
    await unconfirmedCause({ exitCode: 0, cleanupTimedOut: true }),
    "cleanup timed out",
  );
});

test("unconfirmed compile lists every unconfirmed part in order", async () => {
  assert.equal(
    await unconfirmedCause({
      exitCode: null,
      signal: null,
      cleanupTimedOut: true,
      pipeTimeout: true,
      errors: ["first adapter error", "second adapter error"],
    }),
    "exit not observed; cleanup timed out; capture pipe timed out; first adapter error; second adapter error",
  );
});

test("confirmed failed compilation removes only owned partial output before retry", async () => {
  const f = await fixture();
  try {
    const first = f.compile();
    void first.catch(() => {});
    const output = f.starts[0]!.output;
    writeFileSync(output, "partial");
    f.starts[0]!.child.emit("close", 70, null);
    await assert.rejects(first);
    assert.equal(
      existsSync(output),
      false,
      "confirmed cleanup must remove installer-owned partial output",
    );
    const retry = f.compile();
    void retry.catch(() => {});
    assert.equal(f.starts.length, 2);
    writeFileSync(f.starts[1]!.output, "MZ-complete");
    f.starts[1]!.child.emit("close", 0, null);
    assert.equal(readFileSync(await retry, "utf8"), "MZ-complete");
  } finally {
    for (const entry of f.starts) entry.child.emit("close", 70, null);
    f.dispose();
  }
});
