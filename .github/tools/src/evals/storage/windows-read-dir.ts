import {
  loadWindowsKoffi,
  resolveWindowsSystemRoot,
} from "../platform/windows-koffi.ts";
import { fromWindowsPathUnits } from "../platform/fs-path.ts";

interface DirectoryRecord {
  name: string;
  attributes: number;
  tag: number;
}

interface ReadDirQueryOptions {
  systemRoot?: string;
  limit?: number;
  unboundedResponse?: boolean;
}

export class WindowsReadDirCapabilityError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Windows directory enumeration unavailable: ${reason}`, options);
    this.name = "WindowsReadDirCapabilityError";
  }
}

export class WindowsReadDirError extends Error {
  readonly nativeCode: number;
  readonly operation: "openat" | "readdir" | "GetFileInformationByHandleEx";
  constructor(
    code: number,
    operation: WindowsReadDirError["operation"],
    message: string,
  ) {
    super(message);
    this.name = "WindowsReadDirError";
    this.nativeCode = code;
    this.operation = operation;
  }
}

function queryReadDirKoffi(
  name: string,
  options: ReadDirQueryOptions,
): {
  entries: DirectoryRecord[];
  volume: bigint | null;
  id: bigint | null;
} {
  if (
    options.limit !== undefined &&
    (!Number.isSafeInteger(options.limit) ||
      options.limit < 1 ||
      options.limit > 0x7fffffff)
  )
    throw new RangeError(
      `directory limit must be a positive 32-bit integer, got ${String(options.limit)}`,
    );
  if (name.includes("\0"))
    throw new WindowsReadDirError(536870951, "openat", "invalid argument");
  if (process.platform !== "win32")
    throw new WindowsReadDirCapabilityError("native Windows API required");
  const root = resolveWindowsSystemRoot(options.systemRoot);
  if (!root)
    throw new WindowsReadDirCapabilityError("absolute SystemRoot is required");
  let native;
  try {
    native = loadWindowsKoffi(root);
  } catch (cause) {
    throw new WindowsReadDirCapabilityError("cannot start native query", {
      cause,
    });
  }
  let raw;
  try {
    raw = native.readDir(name, options.limit ?? 0);
  } catch (cause) {
    throw new WindowsReadDirCapabilityError("invalid response", { cause });
  }
  if (raw.errorCode !== 0)
    throw new WindowsReadDirError(
      raw.errorCode,
      raw.operation || "GetFileInformationByHandleEx",
      raw.errorMessage,
    );
  return {
    entries: raw.entries.map((entry) => ({
      name: fromWindowsPathUnits(entry.nameUnits),
      attributes: entry.attributes,
      tag: entry.tag,
    })),
    volume: raw.volume,
    id: raw.id,
  };
}

/** Internal checked-root adapter; callers keep physical names out of their API. */
export function queryWindowsReadDir(
  name: string,
  options: ReadDirQueryOptions = {},
): {
  entries: DirectoryRecord[];
  volume: bigint | null;
  id: bigint | null;
} {
  return queryReadDirKoffi(name, options);
}

/** Async wrapper around `queryWindowsReadDir` for async callers. */
export async function queryWindowsReadDirAsync(
  name: string,
  options: ReadDirQueryOptions = {},
): Promise<{
  entries: DirectoryRecord[];
  volume: bigint | null;
  id: bigint | null;
}> {
  return queryReadDirKoffi(name, options);
}
