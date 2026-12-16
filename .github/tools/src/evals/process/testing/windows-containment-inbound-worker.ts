import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";

const [scenario, inputMarker, descendantMarker] = process.argv.slice(2) as [
  string,
  string,
  string,
];
const frames = {
  "duplicate-exact-forward":
    '{"kind":"data","payload":{"op":"ordinary","op":"registered"}}\n',
  "duplicate-exact-reverse":
    '{"kind":"data","payload":{"op":"registered","op":"ordinary"}}\n',
  "duplicate-case-forward":
    '{"kind":"data","payload":{"op":"ordinary","OP":"registered"}}\n',
  "duplicate-case-reverse":
    '{"kind":"data","payload":{"OP":"registered","op":"ordinary"}}\n',
  "duplicate-escaped":
    '{"kind":"data","payload":{"op":"ordinary","\\u006fp":"registered"}}\n',
  ordinary: '{"kind":"data","payload":{"op":"ordinary","value":"ok"}}\n',
  nested:
    '{"kind":"data","payload":{"op":"ordinary","nested":{"op":"registered","OP":"ordinary"}}}\n',
  "duplicate-non-op":
    '{"kind":"data","payload":{"op":"ordinary","value":1,"value":2}}\n',
};
if (scenario === "sticky") {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 15000)"], {
    detached: true,
    windowsHide: true,
    stdio: "ignore",
  });
  child.unref();
  writeFileSync(descendantMarker, JSON.stringify({ pid: child.pid }));
  let input = Buffer.alloc(0),
    failed = false;
  process.stdin.on("data", (chunk: Buffer) => {
    if (failed) appendFileSync(inputMarker, Buffer.from([1]));
    input = Buffer.concat([input, chunk]);
    for (;;) {
      const index = input.indexOf(10);
      if (index < 0) break;
      const frame = JSON.parse(input.subarray(0, index).toString("utf8")) as {
        payload?: { op?: unknown };
      } | null;
      input = input.subarray(index + 1);
      if (!failed && frame?.payload?.op === "go") {
        failed = true;
        process.stdout.write("INVALID_FRAME_SENTINEL\n");
      }
    }
  });
  process.stdout.write(
    `${JSON.stringify({ kind: "data", payload: { type: "ready", childPid: child.pid } })}\n`,
  );
} else {
  process.stdout.write(frames[scenario as keyof typeof frames]);
}
setTimeout(() => process.exit(0), 15_000);
