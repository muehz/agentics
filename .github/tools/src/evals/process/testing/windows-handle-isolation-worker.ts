import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { windowsAdapter } from "../windows.ts";
import type { ManagedChild, ManagedSpec } from "../types.ts";
import type { Readable } from "node:stream";

const [scenario, directory, cwd] = process.argv.slice(2) as [
  string,
  string,
  string,
];
const target = fileURLToPath(
  new URL("./windows-handle-isolation-target.ts", import.meta.url),
);
const systemRoot = process.env.SYSTEMROOT ?? process.env.SystemRoot;
const lines = createInterface({ input: process.stdin });
const messages = lines[Symbol.asyncIterator]();
const next = async (op: string) => {
  const message = await messages.next();
  assert.equal(message.done, false, "outer witness stopped sending commands");
  assert.deepEqual(JSON.parse(message.value).payload, { op });
};
const send = (payload: unknown) =>
  process.stdout.write(JSON.stringify({ kind: "data", payload }) + "\n");
const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";

function replaceUnique(source: string, anchor: string, replacement: string) {
  assert.equal(
    source.split(anchor).length,
    2,
    `launcher fixture anchor must be unique: ${anchor}`,
  );
  return source.replace(anchor, () => replacement);
}

function publish(run: string, name: string, value: unknown) {
  const pending = quote(join(run, `${name}.tmp`));
  return [
    `    [IO.File]::WriteAllText(${pending},${value})`,
    `    [IO.File]::Move(${pending},${quote(join(run, name))})`,
  ];
}

function sentinelSetup(run: string) {
  return [
    `    $sentinel = [IO.File]::OpenRead(${quote(join(run, "sentinel-data"))})`,
    "    $sentinelHandle = $sentinel.SafeFileHandle.DangerousGetHandle()",
    "    if (-not $targetApi::SetHandleInformation($sentinelHandle,1,1)) { throw 'could not mark fixture sentinel inheritable' }",
    "    $sentinelFlags = [uint32]0",
    "    if (-not $api::GetHandleInformation($sentinelHandle,[ref]$sentinelFlags) -or ($sentinelFlags -band 1) -eq 0) { throw 'fixture sentinel is not inheritable' }",
    "    $sentinelText = if ($pointerSize -eq 8) {",
    "      [BitConverter]::ToUInt64([BitConverter]::GetBytes($sentinelHandle.ToInt64()),0).ToString([Globalization.CultureInfo]::InvariantCulture)",
    "    } else {",
    "      [BitConverter]::ToUInt32([BitConverter]::GetBytes($sentinelHandle.ToInt32()),0).ToString([Globalization.CultureInfo]::InvariantCulture)",
    "    }",
    ...publish(run, "sentinel-handle", "$sentinelText"),
  ];
}

const borrowedFlagSetup = [
  "    function Read-SourceHandleFlags([IntPtr[]]$handles) {",
  "      foreach ($handle in $handles) {",
  "        $flags = [uint32]0",
  "        if (-not $api::GetHandleInformation($handle,[ref]$flags)) { throw 'could not read borrowed handle flags' }",
  "        $flags",
  "      }",
  "    }",
  "    $sources = @($sourceIn,$sourceOut,$sourceErr)",
  "    $beforeFlags = @(Read-SourceHandleFlags $sources)",
];

const withoutHandleList = [
  "    if ([Runtime.InteropServices.Marshal]::ReadInt32($startupInfo,0) -gt $startupSize) {",
  "      [Runtime.InteropServices.Marshal]::WriteIntPtr($startupInfo,$startupSize,[IntPtr]::Zero)",
  "    }",
  "    [Runtime.InteropServices.Marshal]::WriteInt32($startupInfo,0,$startupSize)",
  "    $creationFlags = [uint32]($creationFlags -band (-bnot 0x00080000))",
];

async function instrumentedAdapter(run: string, mode: string) {
  let launcher = readFileSync(
    new URL("../windows-launcher.ps1", import.meta.url),
    "utf8",
  );
  const useSentinel = mode === "guarded" || mode === "guard-off";
  if (useSentinel || mode === "mutated-flags") {
    const bind = "  $targetApi = $type.CreateType()";
    launcher = replaceUnique(
      launcher,
      bind,
      [
        "  DeclareTarget 'SetHandleInformation' ([bool]) @([IntPtr],[uint32],[uint32])",
        bind,
      ].join("\n"),
    );
  }
  const beforeCopy = "    # Duplicate the borrowed standard handles.";
  launcher = replaceUnique(
    launcher,
    beforeCopy,
    [
      ...(useSentinel ? sentinelSetup(run) : borrowedFlagSetup),
      beforeCopy,
    ].join("\n"),
  );
  const beforeCreate =
    "    # Native target creation uses the prepared startup record.";
  if (useSentinel) {
    const close = "    $closeError = $null";
    launcher = replaceUnique(
      launcher,
      close,
      ["    if ($null -ne $sentinel) { $sentinel.Dispose() }", close].join(
        "\n",
      ),
    );
    if (mode === "guard-off")
      launcher = replaceUnique(
        launcher,
        beforeCreate,
        [...withoutHandleList, beforeCreate].join("\n"),
      );
  } else {
    const toggle =
      mode === "mutated-flags"
        ? [
            "    if (-not $targetApi::SetHandleInformation($sourceIn,1,[uint32]($beforeFlags[0] -bxor 1))) { throw 'could not toggle fixture inherit bit' }",
          ]
        : [];
    launcher = replaceUnique(
      launcher,
      beforeCreate,
      [
        ...toggle,
        "    $afterFlags = @(Read-SourceHandleFlags $sources)",
        "    $flagRecord = '{\"before\":[' + ($beforeFlags -join ',') + '],\"after\":[' + ($afterFlags -join ',') + ']}'",
        ...publish(run, "borrowed-flags.json", "$flagRecord"),
        beforeCreate,
      ].join("\n"),
    );
  }
  const launcherPath = join(run, "launcher.ps1");
  writeFileSync(launcherPath, launcher, { flag: "wx" });
  let adapter = readFileSync(new URL("../windows.ts", import.meta.url), "utf8");
  for (const file of [
    "powershell-environment.ts",
    "resolve.ts",
    "types.ts",
    "windows-job-ledger.ts",
    "windows-native.ts",
    "windows-native-launcher.ts",
    "windows-cleanup.ps1",
  ]) {
    adapter = replaceUnique(
      adapter,
      JSON.stringify(`./${file}`),
      JSON.stringify(new URL(`../${file}`, import.meta.url).href),
    );
  }
  adapter = replaceUnique(
    adapter,
    '"../encoding/text.ts"',
    JSON.stringify(new URL("../../encoding/text.ts", import.meta.url).href),
  );
  adapter = replaceUnique(
    adapter,
    '"./windows-launcher.ps1"',
    JSON.stringify(pathToFileURL(launcherPath).href),
  );
  const adapterPath = join(run, "adapter.ts");
  writeFileSync(adapterPath, adapter, { flag: "wx" });
  return (
    (await import(
      pathToFileURL(adapterPath).href
    )) as typeof import("../windows.ts")
  ).windowsAdapter;
}

function specification(
  args: string[],
  stdout: number,
  stderr: number,
): ManagedSpec {
  return {
    command: process.execPath,
    args: [target, ...args],
    cwd,
    env: { SYSTEMROOT: systemRoot! },
    stdout: { file: stdout },
    stderr: { file: stderr },
    timeoutMs: 15_000,
    cleanupTimeoutMs: 2000,
  };
}

async function settle(child: ManagedChild) {
  const exit = await child.exit;
  await child.killTree({
    naturalExit: true,
    deadlineMs: performance.now() + 2000,
  });
  assert.deepEqual(exit, { exitCode: 0, signal: null });
}

function runDirectory(label: string) {
  const run = join(directory, label);
  mkdirSync(run);
  return run;
}

function readFd(fd: number): string {
  const size = fstatSync(fd).size;
  const buf = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const n = readSync(fd, buf, offset, size - offset, offset);
    if (n === 0) break;
    offset += n;
  }
  return buf.subarray(0, offset).toString("utf8");
}

async function sentinel(label: string) {
  const run = runDirectory(label);
  const marker = randomUUID();
  writeFileSync(join(run, "sentinel-data"), marker, { flag: "wx" });
  const adapter = await instrumentedAdapter(run, label);
  const stdout = join(run, "stdout");
  const stderr = join(run, "stderr");
  const out = openSync(stdout, "wx+");
  const err = openSync(stderr, "wx+");
  let child;
  try {
    child = await adapter.launch(specification(["sentinel", run], out, err), {
      stdout: out,
      stderr: err,
    });
    await settle(child);
    assert.equal(readFd(err), "");
    return { marker, observed: JSON.parse(readFd(out)) };
  } catch (error) {
    throw new Error(`${label}: ${(error as Error).message}\n${readFd(err)}`);
  } finally {
    try {
      if (child) await child.killTree();
    } finally {
      closeSync(out);
      closeSync(err);
    }
  }
}

async function observeStdio() {
  const stdinPath = join(directory, "stdin");
  writeFileSync(stdinPath, "ABC", { flag: "wx" });
  const stdoutPath = join(directory, "stdout");
  const stderrPath = join(directory, "stderr");
  const input = openSync(stdinPath, "r");
  const out = openSync(stdoutPath, "wx+");
  const err = openSync(stderrPath, "wx+");
  async function observe(
    label: string,
    stdin: ManagedSpec["stdin"],
    mode = "flags",
  ) {
    const run = runDirectory(label);
    const adapter = await instrumentedAdapter(run, mode);
    let child;
    try {
      child = await adapter.launch(
        { ...specification(["stdio", run], out, err), stdin },
        { stdout: out, stderr: err },
      );
      await settle(child);
      return JSON.parse(readFileSync(join(run, "borrowed-flags.json"), "utf8"));
    } catch (error) {
      throw new Error(`${label}: ${(error as Error).message}\n${readFd(err)}`);
    } finally {
      if (child) await child.killTree();
    }
  }
  try {
    const flags = [
      await observe("first", { file: input }),
      await observe("second", { file: input }),
      await observe("null", undefined),
    ];
    const remainder = Buffer.alloc(1);
    assert.equal(readSync(input, remainder), 1);
    writeSync(out, "caller stdout\n");
    writeSync(err, "caller stderr\n");
    const stdout = readFd(out);
    const stderr = readFd(err);
    const mutated = await observe("mutated", undefined, "mutated-flags");
    return {
      flags,
      mutated,
      remainder: remainder.toString("utf8"),
      stdout,
      stderr,
    };
  } finally {
    closeSync(input);
    closeSync(out);
    closeSync(err);
  }
}

async function readPipe(stream: Readable | null) {
  assert.ok(stream, "launcher did not return its output pipe");
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function concurrent() {
  const active: ManagedChild[] = [];
  async function launch(label: string) {
    const run = runDirectory(label);
    const child = await windowsAdapter.launch(
      specification(["held", run], -1, -1),
      { stdout: "pipe", stderr: "pipe" },
    );
    active.push(child);
    const stdout = readPipe(child.stdout);
    const stderr = readPipe(child.stderr);
    void stdout.catch(() => {});
    void stderr.catch(() => {});
    return { run, child, stdout, stderr };
  }
  async function awaitReady({
    run,
    child,
  }: Awaited<ReturnType<typeof launch>>) {
    const ready = join(run, "ready");
    const deadline = performance.now() + 8000;
    while (!existsSync(ready)) {
      assert.ok(
        performance.now() < deadline,
        "target did not reach the rendezvous",
      );
      await delay(20);
    }
    assert.equal(readFileSync(ready, "utf8"), String(child.targetPid));
  }
  const release = ({ run }: { run: string }) =>
    writeFileSync(join(run, "release"), "", { flag: "wx" });
  try {
    const results = await Promise.allSettled([launch("A"), launch("B")]);
    const [a, b] = results.map((result) => {
      if (result.status === "rejected") throw result.reason;
      return result.value;
    });
    await Promise.all([awaitReady(a!), awaitReady(b!)]);
    send({ phase: "held", aPid: a!.child.targetPid, bPid: b!.child.targetPid });
    await next("release-a");
    release(a!);
    const timeout = new AbortController();
    let stdout;
    try {
      [stdout] = await Promise.race([
        Promise.all([a!.stdout, settle(a!.child)]),
        delay(5000, undefined, { signal: timeout.signal }).then(() => {
          throw new Error(
            "launch A did not reach stdout EOF while launch B was held",
          );
        }),
      ]);
    } finally {
      timeout.abort();
    }
    assert.equal(await a!.stderr, "");
    send({ phase: "first-eof", stdout });
    await next("release-b");
    release(b!);
    await settle(b!.child);
    assert.equal(await b!.stdout, "released\n");
    assert.equal(await b!.stderr, "");
    return {};
  } finally {
    await Promise.all(active.map((child) => child.killTree()));
  }
}

send({ phase: "worker", pid: process.pid });
try {
  await next("run");
  let response;
  if (scenario === "sentinel")
    response = {
      guarded: await sentinel("guarded"),
      control: await sentinel("guard-off"),
    };
  else if (scenario === "stdio") response = await observeStdio();
  else if (scenario === "concurrent") response = await concurrent();
  else throw new Error(`unknown handle isolation scenario ${scenario}`);
  const remaining = readdirSync(directory).filter((file) =>
    file.startsWith("agentics-eval-job-"),
  );
  assert.deepEqual(
    remaining,
    [],
    "launcher status directories must be released",
  );
  send({ phase: "done", ...response });
  await next("finish");
} catch (error) {
  send({ phase: "failed", message: (error as Error).message });
  await messages.next();
} finally {
  lines.close();
}
