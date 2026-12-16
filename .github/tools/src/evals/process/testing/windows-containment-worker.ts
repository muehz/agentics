import { spawn } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const role = process.argv[2]!;
if (role === "child") {
  setTimeout(() => process.exit(0), 15_000);
} else if (role === "witness") {
  writeFileSync(process.argv[3]!, "started");
  setTimeout(() => process.exit(0), 15_000);
} else if (role === "pre-ack") {
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    try {
      const frame = JSON.parse(line);
      if (frame?.kind !== "data" || frame?.payload?.op !== "registered") return;
      const child = spawn(process.execPath, [import.meta.filename, "child"], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      // The runner polls this marker while the worker runs. Renaming a complete
      // file into place keeps it from reading the marker before its content.
      writeFileSync(
        `${process.argv[3]!}.tmp`,
        JSON.stringify({ childPid: child.pid }),
      );
      renameSync(`${process.argv[3]!}.tmp`, process.argv[3]!);
      child.unref();
    } catch {
      process.exitCode = 65;
    }
  });
  if (process.argv[4] === "barrier")
    process.stdout.write("PREACK_WORKER_READY\n");
  setTimeout(() => process.exit(0), 15_000);
} else if (role === "leaker" || role === "held-leaker") {
  const child = spawn(process.execPath, [import.meta.filename, "child"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  process.stdout.write(
    `${JSON.stringify({ kind: "data", payload: { type: "ready", childPid: child.pid, ...(role === "held-leaker" ? { workerPid: process.pid } : {}) } })}\n`,
    () => {
      // Keep witness acquisition separate from the immediate-exit race case.
      if (role === "held-leaker") setTimeout(() => process.exit(0), 15_000);
      else process.exit(0);
    },
  );
} else if (role === "malformed") {
  process.stdout.write("AGENTICS_FRAME_SENTINEL\n");
  setTimeout(() => process.exit(0), 15_000);
} else if (role === "fragmented") {
  const bytes = Buffer.from(
    '{"kind":"data","payload":"é"}\n{"kind":"data","payload":2}\n',
  );
  const split = bytes.indexOf(0xc3) + 1;
  process.stdout.write(bytes.subarray(0, split));
  setTimeout(() => process.stdout.write(bytes.subarray(split)), 10);
  setTimeout(() => process.exit(0), 15_000);
} else if (role === "oversized") {
  process.stdout.write(Buffer.alloc(65_537, 0x61));
  setTimeout(() => process.exit(0), 15_000);
} else if (role === "invalid-utf8") {
  process.stdout.write(
    Buffer.concat([
      Buffer.from([0xff]),
      Buffer.from("AGENTICS_FRAME_SENTINEL\n"),
    ]),
  );
  setTimeout(() => process.exit(0), 15_000);
} else if (role === "nonfinite") {
  process.stdout.write('{"kind":"data","payload":{"value":1e400}}\n');
  setTimeout(() => process.exit(0), 15_000);
} else if (role === "partial-eof") {
  process.stdout.end('{"kind":"data"');
  setTimeout(() => process.exit(0), 15_000);
} else if (role === "spoof-ready") {
  process.stdout.write('{"kind":"ready","version":1}\n');
  setTimeout(() => process.exit(0), 15_000);
} else if (role === "unknown-envelope") {
  process.stdout.write('{"kind":"unexpected"}\n');
  setTimeout(() => process.exit(0), 15_000);
} else if (role === "registration-capability") {
  process.stdout.write('{"kind":"data","payload":{"op":"register"}}\n');
  setTimeout(() => process.exit(0), 15_000);
} else if (role === "clean-eof") {
  process.stdout.end();
  setTimeout(() => process.exit(0), 15_000);
} else if (role === "broken-pipe") {
  process.stdin.once("close", () =>
    process.stdout.write('{"kind":"data","payload":"stdin-closed"}\n'),
  );
  process.stdin.destroy();
  setTimeout(() => process.exit(0), 15_000);
} else if (role === "valid-crlf") {
  process.stdout.write('{"kind":"data","payload":"crlf"}\r\n');
  setTimeout(() => process.exit(0), 15_000);
} else if (role === "max-frame" || role === "max-frame-crlf") {
  const base = JSON.stringify({ kind: "data", payload: "" });
  const frame = JSON.stringify({
    kind: "data",
    payload: "x".repeat(65_536 - Buffer.byteLength(base)),
  });
  process.stdout.write(`${frame}${role === "max-frame-crlf" ? "\r" : ""}\n`);
  setTimeout(() => process.exit(0), 15_000);
} else if (role === "echo") {
  process.stdout.write('{"kind":"data","payload":"ready"}\n');
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => process.stdout.write(`${line}\n`));
  setTimeout(() => process.exit(0), 15_000);
} else if (role === "burst") {
  process.stdout.write(
    Array.from(
      { length: 33 },
      (_, index) => JSON.stringify({ kind: "data", payload: index }) + "\n",
    ).join(""),
  );
  setTimeout(() => process.exit(0), 15_000);
} else if (role === "silent") {
  setTimeout(() => process.exit(0), 15_000);
} else {
  process.exitCode = 64;
}
