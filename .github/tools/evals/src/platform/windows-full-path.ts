import { loadWindowsKoffi, resolveWindowsSystemRoot } from "./windows-koffi.ts";
import { windowsCleanNative, windowsDir } from "./windows-path.ts";

export interface WindowsFullPathResult {
  path: string;
  errorCode: number;
  errorMessage: string;
}

interface QueryOptions {
  cwd?: string;
  systemRoot?: string;
}

export class WindowsFullPathCapabilityError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Windows absolute path resolution unavailable: ${reason}`, options);
    this.name = "WindowsFullPathCapabilityError";
  }
}

export class WindowsFullPathError extends Error {
  readonly nativeCode: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = "WindowsFullPathError";
    this.nativeCode = code;
  }
}

/** Resolve names through Windows' native absolute-path API without touching their targets. */
export function queryWindowsFullPaths(
  names: readonly string[],
  options: QueryOptions = {},
): WindowsFullPathResult[] {
  if (names.length === 0) return [];
  if (names.some((name) => name.includes("\0")))
    throw Object.assign(new Error("invalid argument"), { code: "EINVAL" });
  if (options.cwd?.includes("\0"))
    throw Object.assign(new Error("invalid argument"), { code: "EINVAL" });
  if (process.platform !== "win32")
    throw new WindowsFullPathCapabilityError("native Windows API required");
  const systemRoot = resolveWindowsSystemRoot(options.systemRoot);
  if (!systemRoot)
    throw new WindowsFullPathCapabilityError("absolute SystemRoot is required");
  let native;
  try {
    native = loadWindowsKoffi(systemRoot);
  } catch (cause) {
    throw new WindowsFullPathCapabilityError("cannot start native resolver", {
      cause,
    });
  }
  const allAbsolute = names.every((name) =>
    /^(?:[A-Za-z]:[\\/]|[\\/]{2})/.test(name),
  );
  if (
    options.cwd === undefined ||
    (allAbsolute && native.isLocalFixedPlainDirectory(options.cwd))
  ) {
    return names.map((name) => native.fullPath(name));
  }
  try {
    return native.withCurrentDirectory(options.cwd, () =>
      names.map((name) => native.fullPath(name)),
    );
  } catch (cause) {
    throw new WindowsFullPathCapabilityError("native resolver failed", {
      cause,
    });
  }
}

/** Compute the Windows parent spelling, retaining extended and UNC volume boundaries. */
export function windowsPathDir(path: string): string {
  return windowsDir(path);
}

/** Cache only absolute requests: relative paths depend on native per-drive cwd state. */
export function createWindowsFullPathResolver(
  query = queryWindowsFullPaths,
): (name: string, cwd?: string) => string {
  const cache = new Map<string, WindowsFullPathResult>();
  return (name, cwd) => {
    if (name.includes("\0"))
      throw Object.assign(new Error("invalid argument"), { code: "EINVAL" });
    const absolute = /^(?:[A-Za-z]:[\\/]|[\\/]{2})/.test(name);
    let result = absolute ? cache.get(name) : undefined;
    if (!result) {
      result = query([name], { cwd })[0]!;
      if (absolute) {
        if (cache.size >= 256) cache.delete(cache.keys().next().value!);
        cache.set(name, result);
      }
    }
    if (result.errorCode !== 0)
      throw new WindowsFullPathError(result.errorCode, result.errorMessage);
    return windowsCleanNative(result.path);
  };
}
