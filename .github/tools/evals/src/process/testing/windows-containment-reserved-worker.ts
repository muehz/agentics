import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";

const [receivedPath, descendantPath, scenario] = process.argv.slice(2) as [
  string,
  string,
  string,
];
let pending = Buffer.alloc(0);
process.stdin.on("data", (chunk: Buffer) => {
  appendFileSync(receivedPath, Buffer.from([1]));
  pending = Buffer.concat([pending, chunk]);
  for (;;) {
    const newline = pending.indexOf(10);
    if (newline < 0) break;
    const line = pending.subarray(0, newline);
    pending = pending.subarray(newline + 1);
    const frame = JSON.parse(line.toString("utf8"));
    if (frame?.payload?.op === "registered") {
      const child = spawn(
        process.execPath,
        ["-e", "setTimeout(() => {}, 15000)"],
        {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        },
      );
      child.unref();
      writeFileSync(descendantPath, JSON.stringify({ pid: child.pid }));
    }
    process.stdout.write(
      `${JSON.stringify({ kind: "data", payload: frame.payload })}\n`,
    );
  }
});
if (scenario === "observer-throw" || scenario === "invalid-observation") {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 15000)"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  writeFileSync(descendantPath, JSON.stringify({ pid: child.pid }));
  process.stdout.write(
    `${JSON.stringify({ kind: "data", payload: { type: "ready", childPid: child.pid } })}\n`,
  );
} else {
  process.stdout.write('{"kind":"data","payload":{"type":"ready"}}\n');
}
setTimeout(() => process.exit(0), 15_000);
