import {
  loadWindowsKoffi,
  resolveWindowsSystemRoot,
} from "../platform/windows-koffi.ts";

export interface WindowsFileInfo {
  attributes: number;
  tag: number;
}

export class WindowsFileInfoCapabilityError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Windows file metadata unavailable: ${reason}`, options);
    this.name = "WindowsFileInfoCapabilityError";
  }
}

export class WindowsFileInfoError extends Error {
  readonly nativeCode: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = "WindowsFileInfoError";
    this.nativeCode = code;
  }
}

function queryFileInfoKoffi(
  names: readonly string[],
  options: { systemRoot?: string },
): WindowsFileInfo[] {
  if (process.platform !== "win32")
    throw new WindowsFileInfoCapabilityError("native Windows API required");
  const root = resolveWindowsSystemRoot(options.systemRoot);
  if (!root)
    throw new WindowsFileInfoCapabilityError("absolute SystemRoot is required");
  let native;
  try {
    native = loadWindowsKoffi(root);
  } catch (cause) {
    throw new WindowsFileInfoCapabilityError("cannot start native query", {
      cause,
    });
  }
  return names.map((name) => {
    const info = native.readFileInfo(name);
    if (!info.ok)
      throw new WindowsFileInfoError(info.errorCode, info.errorMessage);
    return { attributes: info.attributes, tag: info.tag };
  });
}

export function queryWindowsFileInfo(
  names: readonly string[],
  options: { systemRoot?: string } = {},
): WindowsFileInfo[] {
  if (names.length === 0) return [];
  return queryFileInfoKoffi(names, options);
}

/** Async wrapper around `queryWindowsFileInfo` for async callers. */
export async function queryWindowsFileInfoAsync(
  names: readonly string[],
  options: { systemRoot?: string } = {},
): Promise<WindowsFileInfo[]> {
  if (names.length === 0) return [];
  return queryFileInfoKoffi(names, options);
}
