import { spawn } from "node:child_process";
import { renameSync, writeFileSync, writeSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { closeInheritedPipe } from "./windows-containment-native-worker.ts";

const [scenario, descendantPath] = process.argv.slice(2);
if (
  (scenario !== "invalid-control" && scenario !== "broken-pipe") ||
  !descendantPath
)
  throw new Error("outbound fixture requires a scenario and descendant path");

const worker = fileURLToPath(
  new URL("./windows-containment-worker.ts", import.meta.url),
);
const child = spawn(process.execPath, [worker, "child"], {
  stdio: "ignore",
  windowsHide: true,
});
if (child.pid === undefined)
  throw new Error("owned descendant failed to start");
child.unref();

// Publish the complete PID record atomically because the runner polls it.
writeFileSync(`${descendantPath}.tmp`, JSON.stringify({ pid: child.pid }), {
  mode: 0o600,
});
renameSync(`${descendantPath}.tmp`, descendantPath);
if (scenario === "broken-pipe") closeInheritedPipe("stdin");
writeSync(1, '{"kind":"data","payload":{"status":"ready"}}\n');
setTimeout(() => process.exit(0), 15_000);
