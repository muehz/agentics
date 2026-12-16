import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import type {
  WindowsContainmentControl,
  WindowsContainmentSpec,
} from "./windows-containment.ts";

export async function withWindowsContainment(
  _spec: WindowsContainmentSpec,
  observe: (
    control: Pick<WindowsContainmentControl, "nextFrame" | "snapshot">,
  ) => string | Promise<string>,
) {
  const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},10000)"], {
    windowsHide: true,
    stdio: "ignore",
  });
  await once(child, "spawn");
  try {
    const pid = child.pid!;
    const query =
      "$p = Get-Process -Id ([int]$env:AGENTICS_TEST_CHILD_PID); [Console]::Write($p.StartTime.ToUniversalTime().ToFileTimeUtc())";
    const creationTime = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(query, "utf16le").toString("base64"),
      ],
      {
        env: { ...process.env, AGENTICS_TEST_CHILD_PID: String(pid) },
        timeout: 5000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).toString("utf8");
    const observation = await observe({
      nextFrame: async () => ({ type: "ready", childPid: pid }),
      snapshot: async () =>
        Object.freeze([Object.freeze({ pid, creationTime })]),
    });
    return Object.freeze({
      observation,
      survivors: [{ pid, creationTime }],
      cleanup: {
        confirmedEmpty: false,
        errors: ["injected confirmation unavailable"],
      },
    });
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  }
}
