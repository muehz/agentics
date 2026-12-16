import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { startManaged } from "../managed.ts";

const [scenario, directory, cwd, adapterPath] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
];
const { windowsAdapter } = (await import(
  pathToFileURL(adapterPath) as unknown as string
)) as typeof import("../windows.ts");
const lines = createInterface({ input: process.stdin });
const queue: unknown[] = [];
let waiting: ((payload: unknown) => void) | undefined;
lines.on("line", (line) => {
  const { payload } = JSON.parse(line);
  if (!waiting) queue.push(payload);
  else {
    const resolve = waiting;
    waiting = undefined;
    resolve(payload);
  }
});
lines.on("close", () => process.exit(0));
const next = () =>
  queue.length
    ? Promise.resolve(queue.shift())
    : new Promise((resolve) => {
        waiting = resolve;
      });
const send = (payload: unknown) =>
  process.stdout.write(JSON.stringify({ kind: "data", payload }) + "\n");
const lifetime = setTimeout(() => process.exit(124), 20_000);
send({ phase: "worker", pid: process.pid });
await next();
const out = openSync(join(directory, "stdout.txt"), "wx");
const err = openSync(join(directory, "stderr.txt"), "wx");
const cancellation = new AbortController();
const reason = new Error("Windows startup fixture cancelled");
const marker = join(directory, "target-executed");
const postReady = scenario === "post-ready";
const descendantMarker = join(directory, "descendant-held");
const systemRoot = (process.env.SYSTEMROOT ?? process.env.SystemRoot)!;
const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const heldFile = quote(join(directory, "held.txt"));
const pendingMarker = quote(`${descendantMarker}.tmp`);
const holder = [
  "$ErrorActionPreference = 'Stop'",
  `$file = [IO.File]::Open(${heldFile},[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::Read)`,
  "try {",
  `  [IO.File]::WriteAllText(${pendingMarker},[string]$PID)`,
  `  [IO.File]::Move(${pendingMarker},${quote(descendantMarker)})`,
  "  Start-Sleep -Seconds 20",
  "} finally { $file.Dispose() }",
].join("\n");
const powerShell = join(
  systemRoot!,
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);
const targetCode = [
  `require('node:fs').writeFileSync(${JSON.stringify(marker)},'executed')`,
  ...(postReady
    ? [
        `const args=${JSON.stringify(["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(holder, "utf16le").toString("base64")])}`,
        `require('node:child_process').spawn(${JSON.stringify(powerShell)},args,{stdio:'ignore',windowsHide:true})`,
      ]
    : []),
  `setTimeout(()=>process.exit(0),${postReady ? 20_000 : 5000})`,
].join(";\n");
const spec = {
  command: process.execPath,
  args: ["-e", targetCode],
  cwd,
  env: {
    SYSTEMROOT: systemRoot!,
    TEMP: directory,
    TMP: directory,
    ...(process.env.PSModuleAnalysisCachePath === undefined
      ? {}
      : { PSModuleAnalysisCachePath: process.env.PSModuleAnalysisCachePath }),
  },
  stdout: { file: out },
  stderr: { file: err },
  timeoutMs: 15_000,
  // The injected startup hold lasts four seconds. Cleanup must finish
  // well before the hold ends even on the two-CPU Windows runner.
  cleanupTimeoutMs: 2000,
  signal: cancellation.signal,
};
let command;
let pending;
let heldDirectory;
try {
  if (scenario === "direct" || postReady)
    pending = windowsAdapter.launch(
      spec,
      { stdout: out, stderr: err },
      cancellation.signal,
    );
  else {
    command = startManaged(spec, windowsAdapter);
    pending = command.wait();
  }
  void pending.catch(() => {});
  const deadline = performance.now() + 8000;
  while (!heldDirectory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (
        entry.isDirectory() &&
        entry.name.startsWith("agentics-eval-job-") &&
        (postReady
          ? existsSync(descendantMarker)
          : existsSync(join(directory, entry.name, "startup-held")))
      )
        heldDirectory = join(directory, entry.name);
    }
    assert.ok(
      performance.now() < deadline,
      "launcher did not reach its Job-owned startup hold",
    );
    if (!heldDirectory) await delay(20);
  }
  send({
    phase: "held",
    launchJsonPresent: existsSync(join(heldDirectory, "launch.json")),
    targetStarted: existsSync(marker),
    descendantPid: postReady
      ? Number(readFileSync(descendantMarker, "utf8"))
      : undefined,
  });
  await next();
  const causeAt = performance.now();
  if (postReady)
    writeFileSync(join(directory, "reject-startup"), "reject", { flag: "wx" });
  else if (scenario === "stop") void command!.stop();
  else cancellation.abort(reason);
  let result;
  let exactReason = false;
  let startupDiagnostic;
  if (scenario === "direct" || postReady) {
    try {
      const child = (await pending) as import("../types.ts").ManagedChild;
      await child.killTree();
      await child.exit;
    } catch (error) {
      exactReason = postReady
        ? error instanceof Error &&
          (error as Error).message ===
            "windows job launcher failed: fixture post-ready rejection"
        : error === reason;
      if (postReady && !exactReason)
        startupDiagnostic =
          error instanceof AggregateError
            ? error.errors.map((failure) => failure.message).join("; ")
            : String(error);
    }
  } else result = await pending;
  send({
    phase: "done",
    causeToResultMs: performance.now() - causeAt,
    cleanupTimeoutMs: spec.cleanupTimeoutMs,
    result,
    exactReason,
    message: startupDiagnostic,
    targetStarted: existsSync(marker),
    statusRemoved: !existsSync(heldDirectory),
  });
  await next();
} catch (error) {
  send({ phase: "failed", message: (error as Error).message });
  await next();
} finally {
  if (command) await command.stop();
  closeSync(out);
  closeSync(err);
  clearTimeout(lifetime);
  lines.close();
}
