import { FilesystemError } from "../platform/fs-error.ts";
import {
  loadWindowsKoffi,
  resolveWindowsSystemRoot,
} from "../platform/windows-koffi.ts";
import type { WindowsNativeOptions } from "../platform/windows-lstat.ts";

export class WindowsMkdirCapabilityError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Windows Mkdir unavailable: ${reason}`, options);
    this.name = "WindowsMkdirCapabilityError";
  }
}

/** Create the directory once. Windows inherits security and ignores POSIX mode. */
export function windowsMkdir(
  name: string,
  options: WindowsNativeOptions = {},
): void {
  if (process.platform !== "win32")
    throw new WindowsMkdirCapabilityError("native Windows API required");
  const root = resolveWindowsSystemRoot(options.systemRoot);
  if (!root)
    throw new WindowsMkdirCapabilityError("native creation failed", {
      cause: new Error("absolute SystemRoot is required"),
    });
  let result: { errorCode: number; errorMessage: string };
  try {
    const native = loadWindowsKoffi(root);
    result = native.withCurrentDirectory(options.cwd, () => native.mkdir(name));
  } catch (cause) {
    throw new WindowsMkdirCapabilityError("native creation failed", {
      cause,
    });
  }
  if (result.errorCode === 0) return;
  const cause = Object.assign(new Error(result.errorMessage), {
    nativeCode: result.errorCode,
    errno: result.errorCode,
    operation: "mkdir",
    path: name,
  });
  throw new FilesystemError(
    "mkdir",
    name,
    [2, 3, 53].includes(result.errorCode)
      ? "not-exist"
      : result.errorCode === 5
        ? "permission"
        : "other",
    result.errorMessage,
    { cause },
  );
}
