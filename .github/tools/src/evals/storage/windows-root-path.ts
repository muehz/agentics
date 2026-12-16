import {
  loadWindowsKoffi,
  resolveWindowsSystemRoot,
} from "../platform/windows-koffi.ts";

export interface WindowsRootPathRequest {
  name: string;
  prefix: readonly string[];
  suffix: readonly string[];
}

export interface WindowsRootPathResult {
  path: string;
  errorCode: number;
  errorMessage: string;
}

export class WindowsRootPathCapabilityError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Windows rooted path cleaning unavailable: ${reason}`, options);
    this.name = "WindowsRootPathCapabilityError";
  }
}

export class WindowsRootPathError extends Error {
  readonly nativeCode: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = "WindowsRootPathError";
    this.nativeCode = code;
  }
}

export function queryWindowsRootPaths(
  requests: readonly WindowsRootPathRequest[],
  options: { systemRoot?: string } = {},
): WindowsRootPathResult[] {
  if (requests.length === 0) return [];
  if (process.platform !== "win32")
    throw new WindowsRootPathCapabilityError("native Windows API required");
  const root = resolveWindowsSystemRoot(options.systemRoot);
  if (!root)
    throw new WindowsRootPathCapabilityError("absolute SystemRoot is required");
  let native;
  try {
    native = loadWindowsKoffi(root);
  } catch (cause) {
    throw new WindowsRootPathCapabilityError("cannot start native cleaner", {
      cause,
    });
  }
  return requests.map(({ name, prefix, suffix }) =>
    native.cleanRootPath(name, prefix, suffix),
  );
}

export function createWindowsRootPathCleaner(
  query = queryWindowsRootPaths,
): (
  name: string,
  prefix?: readonly string[],
  suffix?: readonly string[],
) => string {
  const cache = new Map<string, WindowsRootPathResult>();
  return (name, prefix = [], suffix = []) => {
    const joined = [...prefix, name, ...suffix].join("\\");
    // These components contain no Windows cleanup syntax. Keep terminal dots,
    // spaces, parent segments, Unicode and repeated separators on the native path.
    if (
      /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*(?:[\\/][A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)*$/.test(
        joined,
      )
    )
      return joined.replaceAll("/", "\\");
    const request = { name, prefix, suffix };
    const key = JSON.stringify(request);
    let result = cache.get(key);
    if (!result) {
      result = query([request])[0]!;
      if (cache.size >= 256) cache.delete(cache.keys().next().value!);
      cache.set(key, result);
    }
    if (result.errorCode !== 0)
      throw new WindowsRootPathError(result.errorCode, result.errorMessage);
    const fixedPrefix = "\\\\?\\?";
    if (!result.path.startsWith(fixedPrefix))
      throw new Error("path escapes from parent");
    const relative = result.path.slice(fixedPrefix.length).replace(/^\\/, "");
    return relative || ".";
  };
}
