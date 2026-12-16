import { nodeFsPath } from "../platform/fs-path.ts";
import fs from "node:fs/promises";
import { fromNodeError, FilesystemError } from "../platform/fs-error.ts";
import {
  windowsStat,
  windowsLstat,
  windowsVolumeLength,
  WindowsLstatCapabilityError,
} from "../platform/windows-lstat.ts";
import { encodeByteString } from "../encoding/byte-string.ts";
import { windowsMkdir, WindowsMkdirCapabilityError } from "./windows-mkdir.ts";

// The Windows volume parser counts bytes and admits non-letter drive prefixes.
// Device UNC prefixes include the host/share; a parent component invalidates them.
function volumeLength(directory: string): number {
  if (process.platform !== "win32") return 0;
  return windowsVolumeLength(directory);
}

/** Creates missing ancestors first, preserving original spellings and failures. */
export async function mkdirAll(directory: string, perm: number): Promise<void> {
  let info;
  try {
    info =
      process.platform === "win32"
        ? windowsStat(directory)
        : await fs.stat(nodeFsPath(directory));
  } catch (error) {
    if (error instanceof WindowsLstatCapabilityError) throw error;
    // Any remaining metadata error leaves directory creation to the native call.
  }
  if (info) {
    if (info.isDirectory()) return;
    const windows = process.platform === "win32";
    const detail = windows
      ? "The system cannot find the path specified."
      : "not a directory";
    const cause = Object.assign(new Error(detail), {
      code: "ENOTDIR",
      errno: windows ? 3 : 20,
    });
    throw new FilesystemError(
      "mkdir",
      directory,
      windows ? "not-exist" : "other",
      detail,
      { cause },
    );
  }
  const separator = (character: string) =>
    character === "/" || (process.platform === "win32" && character === "\\");
  let end = directory.length - 1;
  while (end >= 0 && separator(directory[end]!)) end--;
  while (end >= 0 && !separator(directory[end]!)) end--;
  const parent = directory.slice(0, Math.max(0, end));
  if (encodeByteString(parent).length > volumeLength(directory))
    await mkdirAll(parent, perm);
  try {
    if (process.platform === "win32") windowsMkdir(directory);
    else await fs.mkdir(nodeFsPath(directory), { mode: perm });
  } catch (cause) {
    if (cause instanceof WindowsMkdirCapabilityError) throw cause;
    try {
      const info =
        process.platform === "win32"
          ? windowsLstat(directory)
          : await fs.lstat(nodeFsPath(directory));
      if (info.isDirectory()) return;
    } catch (error) {
      if (error instanceof WindowsLstatCapabilityError)
        throw new WindowsLstatCapabilityError("post-Mkdir query failed", {
          cause: new AggregateError(
            [cause, error],
            "Mkdir and metadata query failed",
          ),
        });
      // Preserve Mkdir's error if its post-failure directory probe fails.
    }
    if (cause instanceof FilesystemError) throw cause;
    throw fromNodeError("mkdir", directory, cause as NodeJS.ErrnoException);
  }
}
