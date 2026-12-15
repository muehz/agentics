import { spawn } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";

const [scenario, descendantPath, lastFramePath] = process.argv.slice(2) as [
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
let input = Buffer.alloc(0),
  count = 0;
function emit(onWritten?: () => void) {
  count++;
  process.stdout.write(
    `${JSON.stringify({ kind: "data", payload: { value: count, sentinel: "CHECKPOINT_HISTORY_SENTINEL" } })}\n`,
    onWritten,
  );
}
process.stdin.on("data", (chunk: Buffer) => {
  input = Buffer.concat([input, chunk]);
  for (;;) {
    const index = input.indexOf(10);
    if (index < 0) break;
    const frame = JSON.parse(input.subarray(0, index).toString("utf8"));
    input = input.subarray(index + 1);
    if (frame?.payload?.op === "next") emit();
    else if (scenario === "queue" && frame?.payload?.op === "burst")
      for (let i = 0; i < 32; i++) emit();
    else if (scenario === "queue" && frame?.payload?.op === "last")
      emit(() => writeFileSync(lastFramePath, "emitted"));
    else if (frame?.payload?.op === "probe")
      process.stdout.write('{"kind":"data","payload":{"ack":"probe"}}\n');
  }
});
setTimeout(() => process.exit(0), 15000);
