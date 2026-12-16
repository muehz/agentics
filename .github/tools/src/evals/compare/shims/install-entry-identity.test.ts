import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { win32 } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const entryURL = new URL("./install-entry.fixture.ts", import.meta.url);
const entryPath = fileURLToPath(entryURL);
const entrySource = stripTypeScriptTypes(readFileSync(entryURL, "utf8"));
const expectedNodeName = "AGENTICS_INSTALL_EXPECTED_NODE";
const identityMessage = "copied node executable must match parent expectation";
const missingMessage = "copied node parent expectation required";
const hostNode = "C:\\Program Files\\nodejs\\node.exe";
const copiedNodes = [
  "C:\\fixture root\\node ' $literal `ticks & (copy)%\\node.exe",
  "C:\\fixture #percent%\\space ' $literal ; & (copy)\\node.exe",
];
const target = "C:\\fixture root\\owned-child-install";
const binDir = win32.join(target, "bin");
const wrapper = win32.join(binDir, "codex.exe");
const input = Buffer.from([0, 255, 13, 10]);
const rawArgs = ["exit6", "", "node path literal"];
const sha = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
let bindingIndex = 0;

interface ProgramBindings {
  process: {
    platform: string;
    execPath: string;
    argv: string[];
    env: Record<string, string>;
    stdout: { write(value: string | Uint8Array): void };
    stderr: { write(value: string | Uint8Array): void };
    exitCode?: number;
  };
  readFileSync(path: string | number): Buffer;
  spawnSync(...args: unknown[]): unknown;
  installShim(request: unknown): Promise<unknown>;
  join: typeof win32.join;
}

async function runProgram(bindings: ProgramBindings): Promise<unknown> {
  const key = `__installEntryIdentity${++bindingIndex}`;
  const globals = globalThis as typeof globalThis & Record<string, unknown>;
  globals[key] = bindings;
  const access = `globalThis[${JSON.stringify(key)}]`;
  let source = entrySource;
  const replacements = [
    [
      'import { spawnSync } from "node:child_process";',
      `const {spawnSync}=${access};`,
    ],
    [
      'import { readFileSync } from "node:fs";',
      `const {readFileSync}=${access};`,
    ],
    ['import { join } from "node:path";', `const {join}=${access};`],
    [
      'const { installShim } = await import("./install.ts");',
      `const {installShim}=${access};`,
    ],
  ] as const;
  for (const [original, replacement] of replacements) {
    assert.equal(source.split(original).length, 2, original);
    source = source.replace(original, replacement);
  }
  source = source.replaceAll("import.meta.url", JSON.stringify(entryURL.href));
  source = `const process=${access}.process;\n${source}`;
  try {
    await import(
      `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
    );
    return undefined;
  } catch (error) {
    return error;
  } finally {
    delete globals[key];
  }
}

function output() {
  const chunks: Buffer[] = [];
  return {
    write(value: string | Uint8Array) {
      chunks.push(Buffer.from(value));
    },
    bytes: () => Buffer.concat(chunks),
  };
}

async function control(options: {
  expected: string | undefined;
  controlNode: string;
  wrapperNode: string;
  corrupt?: "argv" | "hash";
}) {
  // This binding is the parent fixture's input, independent of either simulated child.
  const parentEnv: Record<string, string> = {
    PATH: "C:\\fixture git",
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
    Unrelated: "literal ' $ ` & %",
  };
  if (options.expected !== undefined)
    parentEnv[expectedNodeName] = options.expected;
  const installedEnv = {
    ...parentEnv,
    PATH: `${binDir};C:\\fixture node;C:\\fixture git;C:\\Windows\\System32`,
  };
  const nestedEnv = { ...installedEnv, Alpha_Mixed: "1" };
  const nestedOut = output();
  const nestedErr = output();
  const nestedProcess: ProgramBindings["process"] = {
    platform: "win32",
    execPath: options.wrapperNode,
    argv: [options.wrapperNode, entryPath, "codex", ...rawArgs],
    env: nestedEnv,
    stdout: nestedOut,
    stderr: nestedErr,
  };
  const forbidden = () => {
    throw new Error("unexpected operation in inert entry binding");
  };
  const nestedError = await runProgram({
    process: nestedProcess,
    readFileSync(fd) {
      assert.equal(fd, 0);
      return input;
    },
    spawnSync: forbidden,
    installShim: forbidden,
    join: win32.join,
  });
  let nestedBytes = nestedOut.bytes();
  if (options.corrupt) {
    const value = JSON.parse(nestedBytes.subarray(4).toString());
    if (options.corrupt === "argv") value.argv[1] = "wrong-raw-argument";
    else value.inputSha256 = "wrong-stdin-hash";
    nestedBytes = Buffer.concat([
      nestedBytes.subarray(0, 4),
      Buffer.from(JSON.stringify(value)),
    ]);
  }
  const events: string[] = [];
  const stdout = output();
  const stderr = output();
  const childProcess: ProgramBindings["process"] = {
    platform: "win32",
    execPath: options.controlNode,
    argv: [options.controlNode, entryPath, "--owned-node-path-control", target],
    env: parentEnv,
    stdout,
    stderr,
  };
  assert.equal(childProcess.argv.length, 4, "existing control arity retained");
  const parentBefore = { ...parentEnv };
  const error = await runProgram({
    process: childProcess,
    readFileSync(file) {
      assert.equal(file, wrapper);
      events.push("wrapper-readable");
      return Buffer.from("MZ inert wrapper");
    },
    async installShim(request) {
      events.push("install");
      assert.deepEqual(request, {
        dir: target,
        lane: "codex",
        entry: entryPath,
        env: parentEnv,
      });
      return { binDir, env: installedEnv };
    },
    spawnSync(command, args, settings) {
      events.push("wrapper");
      assert.equal(command, wrapper);
      assert.deepEqual(args, rawArgs);
      assert.deepEqual(settings, {
        env: nestedEnv,
        input,
        timeout: 10000,
        windowsHide: true,
      });
      return {
        error: undefined,
        signal: null,
        status: nestedError === undefined ? nestedProcess.exitCode : 1,
        stdout: nestedBytes,
        stderr: nestedErr.bytes(),
      };
    },
    join: win32.join,
  });
  assert.deepEqual(parentEnv, parentBefore, "parent input stays unchanged");
  return {
    error,
    nestedError,
    events,
    stdout: stdout.bytes(),
    stderr: stderr.bytes(),
    nestedOut: nestedOut.bytes(),
    nestedErr: nestedErr.bytes(),
    nestedEnv,
  };
}

function diagnostic(
  t: TestContext,
  result: Awaited<ReturnType<typeof control>>,
) {
  t.diagnostic(
    JSON.stringify({
      actualControlAccepted: result.error === undefined,
      actualWrapperEntryAccepted: result.nestedError === undefined,
      events: result.events,
      successStdout: result.stdout.toString(),
    }),
  );
}

for (const copiedNode of copiedNodes) {
  test(`matching parent copied path preserves actual control protocol: ${copiedNode}`, async () => {
    assert.notEqual(copiedNode, hostNode);
    const result = await control({
      expected: copiedNode,
      controlNode: copiedNode,
      wrapperNode: copiedNode,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.nestedError, undefined);
    assert.deepEqual(result.events, ["install", "wrapper-readable", "wrapper"]);
    assert.equal(result.stdout.toString(), "quoted node control passed\n");
    assert.equal(result.stderr.length, 0);
    assert.deepEqual(result.nestedOut.subarray(0, 4), input);
    assert.deepEqual(result.nestedErr, Buffer.from("err\r\n"));
    assert.deepEqual(JSON.parse(result.nestedOut.subarray(4).toString()), {
      argv: ["codex", ...rawArgs],
      inputSha256: sha(input),
      alpha: "1",
      alphaNames: ["Alpha_Mixed"],
      path: result.nestedEnv.PATH,
    });
  });

  test(`negative: actual control rejects host Node against parent copied path: ${copiedNode}`, async (t) => {
    const result = await control({
      expected: copiedNode,
      controlNode: hostNode,
      wrapperNode: copiedNode,
    });
    diagnostic(t, result);
    assert.ok(
      result.error instanceof assert.AssertionError,
      "actual control accepted host Node despite independent parent copied path",
    );
    assert.equal(result.error.code, "ERR_ASSERTION");
    assert.equal(result.error.actual, hostNode);
    assert.equal(result.error.expected, copiedNode);
    assert.match(result.error.message, new RegExp(identityMessage));
  });

  test(`negative: actual control rejects wrapper using host Node: ${copiedNode}`, async (t) => {
    const result = await control({
      expected: copiedNode,
      controlNode: copiedNode,
      wrapperNode: hostNode,
    });
    diagnostic(t, result);
    assert.ok(
      result.error instanceof assert.AssertionError,
      "actual control accepted nested wrapper using host Node",
    );
    assert.equal(result.error.actual, 1);
    assert.equal(result.error.expected, 6);
    assert.ok(result.nestedError instanceof assert.AssertionError);
    assert.equal(result.nestedError.actual, hostNode);
    assert.equal(result.nestedError.expected, copiedNode);
    assert.match(result.nestedError.message, new RegExp(identityMessage));
    assert.equal(result.stdout.length, 0);
  });
}

for (const expected of [undefined, ""]) {
  test(`negative: actual control requires nonempty parent expectation (${String(expected)})`, async (t) => {
    const result = await control({
      expected,
      controlNode: hostNode,
      wrapperNode: hostNode,
    });
    diagnostic(t, result);
    assert.ok(
      result.error instanceof assert.AssertionError,
      "actual control accepted missing parent copied-executable expectation",
    );
    assert.match(result.error.message, new RegExp(missingMessage));
    assert.equal(result.error.code, "ERR_ASSERTION");
  });
}

for (const corrupt of ["argv", "hash"] as const) {
  test(`actual control still rejects corrupted wrapper ${corrupt}`, async () => {
    const copiedNode = copiedNodes[0]!;
    const result = await control({
      expected: copiedNode,
      controlNode: copiedNode,
      wrapperNode: copiedNode,
      corrupt,
    });
    assert.equal(result.nestedError, undefined);
    assert.ok(result.error instanceof assert.AssertionError);
    assert.equal(result.error.code, "ERR_ASSERTION");
    if (corrupt === "argv")
      assert.deepEqual(result.error.actual, [
        "codex",
        "wrong-raw-argument",
        "",
        "node path literal",
      ]);
    else assert.equal(result.error.actual, "wrong-stdin-hash");
    assert.equal(result.stdout.length, 0);
  });
}
