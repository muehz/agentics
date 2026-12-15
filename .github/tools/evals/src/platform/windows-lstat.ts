import { loadWindowsKoffi, resolveWindowsSystemRoot } from "./windows-koffi.ts";
import { FilesystemError } from "./fs-error.ts";

export interface WindowsLstatInfo {
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}
interface NativeResult {
  directory: boolean;
  symlink: boolean;
  operation: string;
  errorCode: number;
  invalidArgument: boolean;
  errorMessage: string;
}
export interface WindowsNativeOptions {
  systemRoot?: string;
  cwd?: string;
}

export { windowsPathUnits } from "./fs-path.ts";
export { windowsVolumeLength } from "./windows-path.ts";

export class WindowsLstatCapabilityError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Windows Lstat unavailable: ${reason}`, options);
    this.name = "WindowsLstatCapabilityError";
  }
}

export class WindowsLstatError extends FilesystemError {
  readonly nativeCode: number;
  readonly invalidArgument: boolean;
  constructor(path: string, result: NativeResult) {
    const cause = Object.assign(new Error(result.errorMessage), {
      nativeCode: result.errorCode,
      errno: result.errorCode,
      invalidArgument: result.invalidArgument,
      operation: result.operation,
      path,
    });
    super(
      result.operation,
      path,
      [2, 3, 53].includes(result.errorCode)
        ? "not-exist"
        : result.errorCode === 5
          ? "permission"
          : "other",
      result.errorMessage,
      { cause },
    );
    this.name = "WindowsLstatError";
    this.nativeCode = result.errorCode;
    this.invalidArgument = result.invalidArgument;
  }
}

function windowsKoffiForOptions(options: WindowsNativeOptions) {
  if (process.platform !== "win32")
    throw new WindowsLstatCapabilityError("native Windows API required");
  const root = resolveWindowsSystemRoot(options.systemRoot);
  if (!root)
    throw new WindowsLstatCapabilityError("absolute SystemRoot is required");
  try {
    return loadWindowsKoffi(root);
  } catch (cause) {
    throw new WindowsLstatCapabilityError("cannot start native query", {
      cause,
    });
  }
}

function metadataInfo(value: NativeResult): WindowsLstatInfo {
  return {
    isDirectory: () => value.directory,
    isSymbolicLink: () => value.symlink,
  };
}

/** Observe directory and link flags. A trailing separator requires a directory. */
export function windowsLstat(
  name: string,
  options: WindowsNativeOptions = {},
): WindowsLstatInfo {
  return windowsMetadata(name, "Lstat", /[\\/]$/.test(name), options);
}

/** Observe directory and link flags after following links. */
export function windowsStat(
  name: string,
  options: WindowsNativeOptions = {},
): WindowsLstatInfo {
  return windowsMetadata(name, "Stat", true, options);
}

function windowsMetadata(
  name: string,
  operation: "Stat" | "Lstat",
  follow: boolean,
  options: WindowsNativeOptions,
): WindowsLstatInfo {
  const native = windowsKoffiForOptions(options);
  let value: NativeResult;
  try {
    value = native.withCurrentDirectory(options.cwd, () =>
      native.lstat(name, operation, follow),
    );
  } catch (cause) {
    if (cause instanceof WindowsLstatCapabilityError) throw cause;
    throw new WindowsLstatCapabilityError("native query failed", { cause });
  }
  if (value.operation !== "") throw new WindowsLstatError(name, value);
  return metadataInfo(value);
}

/** Most candidates one native Stat sequence call may cover. */
export const windowsStatBatchLimit = 64;

/** One candidate's Stat answer: its predicates, or its native operation error. */
export type WindowsStatOutcome = WindowsLstatInfo | WindowsLstatError;

function stopsSearch(result: NativeResult): boolean {
  return result.operation === "" && !result.directory;
}

/**
 * Stat 1 to {@link windowsStatBatchLimit} names in order, stopping after the
 * first non-directory success as a lookup consumer would.
 */
export function windowsStatSequence(
  names: readonly string[],
  options: WindowsNativeOptions = {},
): WindowsStatOutcome[] {
  if (names.length < 1 || names.length > windowsStatBatchLimit)
    throw new RangeError(
      `Windows Stat sequence needs 1 to ${windowsStatBatchLimit} names, got ${names.length}`,
    );
  const native = windowsKoffiForOptions(options);
  try {
    return native.withCurrentDirectory(options.cwd, () => {
      const outcomes: WindowsStatOutcome[] = [];
      for (const name of names) {
        const result = native.lstat(name, "Stat", true);
        outcomes.push(
          result.operation === ""
            ? metadataInfo(result)
            : new WindowsLstatError(name, result),
        );
        if (stopsSearch(result)) break;
      }
      return outcomes;
    });
  } catch (cause) {
    if (cause instanceof WindowsLstatCapabilityError) throw cause;
    throw new WindowsLstatCapabilityError("native query failed", { cause });
  }
}

/**
 * Ordered Stat answers for one lookup's planned candidates, fetched lazily in
 * bounded sequences. It lives only as long as its owner; nothing is cached
 * between lookups.
 */
export class WindowsStatPlan {
  readonly #names: readonly string[];
  readonly #options: WindowsNativeOptions;
  #cursor = 0;
  #start = 0;
  #outcomes: WindowsStatOutcome[] = [];

  constructor(names: readonly string[], options: WindowsNativeOptions = {}) {
    this.#names = [...names];
    this.#options = options;
  }

  /**
   * Answer path from its first planned occurrence at or after the cursor, or
   * return undefined so the caller makes its own single query (a path that is
   * not planned at all). A path beyond the fetched answers starts a new sequence
   * at that path, so candidates the consumer skipped after a success are never
   * stat'ed. Callers must ask in planned order and may skip ahead only after a
   * success, which always ends a sequence: a later planned path inside an
   * already fetched sequence is answered from that sequence, which is correct
   * only because lookup never skips within one.
   */
  next(path: string): WindowsStatOutcome | undefined {
    const index = this.#names.indexOf(path, this.#cursor);
    if (index < 0) return undefined;
    if (index >= this.#start + this.#outcomes.length) {
      this.#outcomes = windowsStatSequence(
        this.#names.slice(index, index + windowsStatBatchLimit),
        this.#options,
      );
      this.#start = index;
    }
    this.#cursor = index + 1;
    return this.#outcomes[index - this.#start];
  }
}
