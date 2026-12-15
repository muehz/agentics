import { windowsAdapter } from "../windows.ts";

const [target, directory, cwd] = process.argv.slice(2) as [
  string,
  string,
  string,
];
process.stdin.resume();
await new Promise((resolve) => process.stdin.once("end", resolve));

const spec = {
  command: process.execPath,
  args: [target, "quiet", directory],
  cwd,
  env: { SYSTEMROOT: (process.env.SYSTEMROOT ?? process.env.SystemRoot)! },
  stdout: { capture: 1024 },
  stderr: { capture: 1024 },
  timeoutMs: 8000,
  cleanupTimeoutMs: 2000,
};
const exits = [];
for (let run = 0; run < 10; run++) {
  const child = await windowsAdapter.launch(spec, {
    stdout: "pipe",
    stderr: "pipe",
  });
  child.stdout!.resume();
  child.stderr!.resume();
  try {
    exits.push(await child.exit);
    await child.killTree({
      naturalExit: true,
      deadlineMs: performance.now() + spec.cleanupTimeoutMs,
    });
  } finally {
    await child.killTree().catch(() => {});
  }
}
process.stdout.write(JSON.stringify(exits));
