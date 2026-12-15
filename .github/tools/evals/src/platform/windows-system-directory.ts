import { win32 } from "node:path";
import { loadWindowsKoffi, resolveWindowsSystemRoot } from "./windows-koffi.ts";
import type { WindowsNativeOptions } from "./windows-lstat.ts";

export class WindowsSystemDirectoryCapabilityError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Windows system directory unavailable: ${reason}`, options);
    this.name = "WindowsSystemDirectoryCapabilityError";
  }
}

export class WindowsSystemDirectoryError extends Error {
  readonly nativeCode: number;
  constructor(code: number, message: string) {
    super(`GetSystemDirectory: ${message}`);
    this.name = "WindowsSystemDirectoryError";
    this.nativeCode = code;
  }
}

/** Query the native system directory independently of a child environment. */
export function windowsSystemDirectory(
  options: WindowsNativeOptions = {},
): string {
  if (process.platform !== "win32")
    throw new WindowsSystemDirectoryCapabilityError(
      "native Windows API required",
    );
  const root = resolveWindowsSystemRoot(options.systemRoot);
  if (!root)
    throw new WindowsSystemDirectoryCapabilityError("native query failed", {
      cause: new Error("absolute SystemRoot is required"),
    });
  let native;
  try {
    native = loadWindowsKoffi(root);
  } catch (cause) {
    throw new WindowsSystemDirectoryCapabilityError("native query failed", {
      cause,
    });
  }
  const resolved = native.systemDirectory();
  if (resolved.errorCode !== 0)
    throw new WindowsSystemDirectoryError(
      resolved.errorCode,
      resolved.errorMessage,
    );
  if (!resolved.directory || !win32.isAbsolute(resolved.directory))
    throw new WindowsSystemDirectoryCapabilityError(
      "invalid directory response",
    );
  return resolved.directory;
}
