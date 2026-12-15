import { loadWindowsKoffi, resolveWindowsSystemRoot } from "./windows-koffi.ts";
import type { WindowsNativeOptions } from "./windows-lstat.ts";

export class WindowsFileIdentityCapabilityError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Windows file identity unavailable: ${reason}`, options);
    this.name = "WindowsFileIdentityCapabilityError";
  }
}

/** Compare no-follow identities in one native lookup context. Native errors mean false. */
export function windowsSameFile(
  left: string,
  right: string,
  options: WindowsNativeOptions = {},
): boolean {
  if (process.platform !== "win32")
    throw new WindowsFileIdentityCapabilityError("native Windows API required");
  const root = resolveWindowsSystemRoot(options.systemRoot);
  if (!root)
    throw new WindowsFileIdentityCapabilityError("native query failed", {
      cause: new Error("absolute SystemRoot is required"),
    });
  let native;
  try {
    native = loadWindowsKoffi(root);
  } catch (cause) {
    throw new WindowsFileIdentityCapabilityError("native query failed", {
      cause,
    });
  }
  if (options.cwd !== undefined) {
    try {
      return native.withCurrentDirectory(options.cwd, () =>
        native.sameFile(left, right),
      );
    } catch {
      return false;
    }
  }
  return native.sameFile(left, right);
}
