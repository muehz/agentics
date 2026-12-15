import { spawn } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";

const [scenario, , descendantPath] = process.argv.slice(2) as [
  string,
  string,
  string,
];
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
let pending = Buffer.alloc(0),
  sent = false;
process.stdin.on("data", (chunk: Buffer) => {
  pending = Buffer.concat([pending, chunk]);
  for (;;) {
    const index = pending.indexOf(10);
    if (index < 0) break;
    const frame = JSON.parse(pending.subarray(0, index).toString("utf8"));
    pending = pending.subarray(index + 1);
    if (scenario === "overflow" && sent && frame?.payload?.op === "emit33") {
      process.stdout.write(
        `${JSON.stringify({ kind: "data", payload: { value: 33 } })}\n`,
      );
      continue;
    }
    if (sent || frame?.payload?.op !== "go") continue;
    sent = true;
    if (scenario === "rejected") {
      process.stdout.write("SYNTHETIC_SENTINEL", () => process.exit(0));
    } else {
      const count = scenario === "overflow" ? 32 : 2;
      for (let value = 1; value <= count; value++)
        process.stdout.write(
          `${JSON.stringify({ kind: "data", payload: { value } })}\n`,
        );
    }
  }
});
setTimeout(() => process.exit(0), 15000);
