import { spawn } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";

const [scenario, descendantPath] = process.argv.slice(2) as [string, string];
const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 15000)"], {
  detached: true,
  windowsHide: true,
  stdio: "ignore",
});
child.unref();
// The runner polls this file while the worker runs. Renaming a complete file
// into place keeps the runner from reading it after creation but before content.
writeFileSync(`${descendantPath}.tmp`, JSON.stringify({ pid: child.pid }));
renameSync(`${descendantPath}.tmp`, descendantPath);
let input = Buffer.alloc(0),
  answered = false;
process.stdin.on("data", (chunk: Buffer) => {
  input = Buffer.concat([input, chunk]);
  for (;;) {
    const index = input.indexOf(10);
    if (index < 0) break;
    const frame = JSON.parse(input.subarray(0, index).toString("utf8"));
    input = input.subarray(index + 1);
    if (!answered && frame?.payload?.op === "go") {
      answered = true;
      if (scenario === "sticky") process.stdout.write("OUTBOUND_SENTINEL\n");
      else if (scenario === "valid")
        process.stdout.write('{"kind":"data","payload":{"ack":"go"}}\n');
    }
    if (
      (scenario === "pending" || scenario === "gate-invalid") &&
      frame?.payload?.op === "ordinary"
    )
      process.stdout.write('{"kind":"data","payload":{"ack":"ordinary"}}\n');
  }
});
setTimeout(() => process.exit(0), 15000);
