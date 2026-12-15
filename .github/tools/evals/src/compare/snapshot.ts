import type { SnapshotEntry } from "./snapshot-contract.ts";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { snapshotLimits, snapshotResponse } from "./snapshot-contract.ts";
import { snapshotDarwin } from "./snapshot-darwin.ts";
import { snapshotWindows } from "./snapshot-windows.ts";

/** Capture files and link metadata without opening link targets or special files. */
export function snapshotTree(
  root: string,
  options: { exclude?: readonly string[] } = {},
): Map<string, SnapshotEntry> {
  if (process.platform === "win32")
    return snapshotWindows(root, options.exclude ?? []);
  if (process.platform === "linux") {
    const result = spawnSync(
      process.execPath,
      [
        "--disable-warning=ExperimentalWarning",
        fileURLToPath(new URL("./snapshot-linux-worker.ts", import.meta.url)),
      ],
      {
        input: JSON.stringify({
          root,
          exclude: options.exclude ?? [],
          limits: snapshotLimits,
          deadline: Date.now() + snapshotLimits.deadlineMs,
        }),
        encoding: "utf8",
        timeout: snapshotLimits.deadlineMs,
        maxBuffer: 360 * 1024 * 1024,
        env: {},
      },
    );
    return snapshotResponse(result);
  }
  if (process.platform === "darwin")
    return snapshotDarwin(root, options.exclude ?? []);
  throw new Error(
    `SNAPSHOT_CAPABILITY_UNAVAILABLE: no qualified snapshot backend for ${process.platform}`,
  );
}
