// Lookup and quoting rules adapted from Go 1.27.3 os/exec, filepath and syscall
// (Go BSD license; see THIRD_PARTY_NOTICES.md).
import { posix } from "node:path";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { FilesystemError } from "../platform/fs-error.ts";
import { posixErrnoText, posixNodeErrorText } from "../platform/errno.ts";
import {
  quoteDiagnostic,
  simpleFoldKey,
  toLower,
  toUpper,
} from "../encoding/text.ts";
import {
  windowsStat,
  windowsVolumeLength,
  WindowsLstatCapabilityError,
  WindowsStatPlan,
  type WindowsLstatInfo,
  type WindowsNativeOptions,
} from "../platform/windows-lstat.ts";
import {
  windowsBase,
  windowsIsAbs,
  windowsJoin,
} from "../platform/windows-path.ts";
import {
  windowsSameFile,
  WindowsFileIdentityCapabilityError,
} from "../platform/windows-file-identity.ts";
import {
  windowsSystemDirectory,
  WindowsSystemDirectoryCapabilityError,
} from "../platform/windows-system-directory.ts";
import {
  effectiveExecutableAccess,
  statExecutablePath,
  openLookupDirectory,
  PosixAccessCapabilityError,
} from "./posix-access.ts";

export interface LookupContext {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  readonly cwd?: string;
}

export interface ExecutableMetadata {
  readonly mode: number;
  readonly uid: number;
  readonly gid: number;
  readonly isDirectory: boolean;
}

/** Per-call native seams; lookupCwd belongs to the parent, never the child. */
export interface ResolveOverrides {
  stat?: (
    path: string,
    context: LookupContext,
    fd?: number,
  ) => ExecutableMetadata;
  access?: (path: Uint8Array, fd?: number) => number;
  openDirectory?: (path: Uint8Array) => { readonly fd: number; close(): void };
  sameFile?: (left: string, right: string, context: LookupContext) => boolean;
  systemDirectory?: () => string;
  lookupCwd?: string;
  /** Native Windows Stat transport; ignored when stat is supplied. */
  windowsNative?: Pick<WindowsNativeOptions, "run" | "systemRoot">;
}

export const ErrDot = Object.freeze(
  new Error("cannot run executable found relative to current directory"),
);

/** The required GODEBUG stack decision or diagnostic marker is unavailable. */
export class GodebugBisectCapabilityError extends Error {
  readonly code = "ERR_GODEBUG_BISECT_CAPABILITY";
  readonly pattern: string;

  constructor(pattern: string) {
    super(
      `GODEBUG execerrdot requires unavailable Go call-stack identity for pattern ${quoteDiagnostic(pattern)}`,
    );
    this.name = "GodebugBisectCapabilityError";
    this.pattern = pattern;
  }
}
const notFound = {
  posix: Object.freeze(new Error("executable file not found in $PATH")),
  windows: Object.freeze(new Error("executable file not found in %PATH%")),
};
const permission = Object.freeze(new Error("permission denied"));
const notExist = Object.freeze(new Error("file does not exist"));

/** Executable lookup failure, including the candidate path for ErrDot. */
export class ExecutableLookupError extends Error {
  readonly originalName: string;
  readonly resolvedPath: string;
  readonly errDot: boolean;
  readonly code: string;

  constructor(name: string, cause: Error, resolvedPath = "") {
    super(`exec: ${quoteDiagnostic(name)}: ${cause.message}`, { cause });
    this.name = "ExecutableLookupError";
    this.originalName = name;
    this.resolvedPath = resolvedPath;
    this.errDot = cause === ErrDot;
    this.code = this.errDot
      ? "ERR_EXEC_DOT"
      : cause === notFound.posix || cause === notFound.windows
        ? "ERR_EXEC_NOT_FOUND"
        : "ERR_EXEC_LOOKUP";
  }
}

function capability(error: unknown): boolean {
  return (
    error instanceof PosixAccessCapabilityError ||
    error instanceof WindowsLstatCapabilityError ||
    error instanceof WindowsFileIdentityCapabilityError ||
    error instanceof WindowsSystemDirectoryCapabilityError
  );
}

function envValue(context: LookupContext, name: string): string | undefined {
  if (context.platform !== "win32") return context.env[name];
  const key = toUpper(name);
  for (const [candidate, value] of Object.entries(context.env))
    if (value !== undefined && toUpper(candidate) === key) return value;
  return undefined;
}

type BisectTree = boolean | { zero: BisectTree; one: BisectTree };

function setBisectSuffix(
  tree: BisectTree,
  bits: bigint,
  width: number,
  result: boolean,
): BisectTree {
  // Residual bits cannot match an empty mask.
  if (width === 0) return bits === 0n ? result : tree;
  const node = typeof tree === "boolean" ? { zero: tree, one: tree } : tree;
  if ((bits & 1n) === 0n)
    node.zero = setBisectSuffix(node.zero, bits >> 1n, width - 1, result);
  else node.one = setBisectSuffix(node.one, bits >> 1n, width - 1, result);
  return node.zero === node.one ? node.zero : node;
}

// An invalid matcher enables every ID. A reduced low-bit trie recognizes
// constant compound patterns without consulting a call-stack hash.
function parseBisect(
  pattern: string,
): { quiet: boolean; enabled: boolean; tree: BisectTree } | undefined {
  if (!pattern) return undefined;
  let remaining = pattern;
  let quiet = false;
  if (remaining.startsWith("q")) {
    quiet = true;
    remaining = remaining.slice(1);
    if (!remaining) return undefined;
  }
  while (remaining.startsWith("v")) {
    quiet = false;
    remaining = remaining.slice(1);
    if (!remaining) return undefined;
  }
  let enabled = true;
  while (remaining.startsWith("!")) {
    enabled = !enabled;
    remaining = remaining.slice(1);
    if (!remaining) return undefined;
  }
  if (remaining === "n") {
    enabled = !enabled;
    remaining = "y";
  }
  const conditions: { bits: bigint; width: number; result: boolean }[] = [];
  let result = true;
  let bits = 0n;
  let start = 0;
  let digitWidth = 1;
  for (let i = 0; i <= remaining.length; i++) {
    const char = i < remaining.length ? remaining[i]! : "-";
    if (i === start && digitWidth === 1 && char === "x") {
      start = i + 1;
      digitWidth = 4;
      continue;
    }
    if (char === "y") {
      if (i + 1 < remaining.length && /[01]/.test(remaining[i + 1]!))
        return undefined;
      bits = 0n;
    } else if (char === "+" || char === "-") {
      if (char === "+" && !result) return undefined;
      if (i > 0) {
        let width = (i - start) * digitWidth;
        if (width <= 0 || width > 64) return undefined;
        if (remaining[start] === "y") width = 0;
        conditions.push({ bits, width, result });
      } else if (char === "-") {
        conditions.push({ bits: 0n, width: 0, result: true });
      }
      bits = 0n;
      result = char === "+";
      start = i + 1;
      digitWidth = 1;
    } else {
      if (!(digitWidth === 4 ? /^[0-9a-fA-F]$/ : /^[01]$/).test(char))
        return undefined;
      bits = BigInt.asUintN(
        64,
        (bits << BigInt(digitWidth)) | BigInt(parseInt(char, 16)),
      );
    }
  }
  let tree: BisectTree = false;
  for (const condition of conditions)
    tree = setBisectSuffix(
      tree,
      condition.bits,
      condition.width,
      condition.result,
    );
  return { quiet, enabled, tree };
}

function allowDot(context: LookupContext): boolean {
  const fields = (envValue(context, "GODEBUG") ?? "").split(",");
  for (let i = fields.length - 1; i >= 0; i--) {
    const field = fields[i]!;
    const equal = field.indexOf("=");
    if (equal >= 0 && field.slice(0, equal) === "execerrdot") {
      const argument = field.slice(equal + 1);
      const hash = argument.indexOf("#");
      if (hash < 0) return argument === "0";
      const value = argument.slice(0, hash);
      const pattern = argument.slice(hash + 1);
      const matcher = parseBisect(pattern);
      if (!matcher) return value === "0";
      if (!matcher.quiet && matcher.tree !== false)
        throw new GodebugBisectCapabilityError(pattern);
      if (value !== "0") return false;
      if (typeof matcher.tree !== "boolean")
        throw new GodebugBisectCapabilityError(pattern);
      return matcher.tree === matcher.enabled;
    }
  }
  return false;
}

// Lexical Windows paths operate on bytes. A multibyte rune before ':' is not
// a drive letter, and malformed path bytes must survive unchanged.
function byteText(value: string): string {
  return Buffer.from(encodeByteString(value)).toString("latin1");
}
function fromByteText(value: string): string {
  return decodeByteString(Buffer.from(value, "latin1"));
}
function normalizeLookupPath(path: string): string {
  return decodeByteString(encodeByteString(path));
}
function joinLookupPath(...elements: string[]): string {
  const joined = windowsJoin(...elements.map(normalizeLookupPath));
  // Lookup also guards \?? followed by a non-separator, per #58's Further Notes.
  return joined.startsWith("\\??") && joined[3] !== "\\"
    ? "\\." + joined
    : joined;
}
function windowsExt(name: string): string {
  const path = byteText(name);
  const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const dot = path.lastIndexOf(".");
  return dot > separator ? fromByteText(path.slice(dot)) : "";
}
function hasExt(name: string): boolean {
  const path = byteText(name);
  return (
    path.lastIndexOf(".") >
    Math.max(
      path.lastIndexOf(":"),
      path.lastIndexOf("/"),
      path.lastIndexOf("\\"),
    )
  );
}
function pathExt(context: LookupContext): string[] {
  const value = envValue(context, "PATHEXT") ?? "";
  return value === ""
    ? [".com", ".exe", ".bat", ".cmd"]
    : toLower(value)
        .split(";")
        .filter(Boolean)
        .map((ext) => (ext.startsWith(".") ? ext : "." + ext));
}
/** Ordered metadata candidates for one unmanaged Windows lookup. */
function windowsCandidates(path: string, exts: readonly string[]): string[] {
  if (!exts.length) return [path];
  return [...(hasExt(path) ? [path] : []), ...exts.map((ext) => path + ext)];
}
function splitWindowsPath(value: string): string[] {
  if (!value) return [];
  const result: string[] = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '"') quoted = !quoted;
    if (value[i] === ";" && !quoted) {
      result.push(value.slice(start, i).replaceAll('"', ""));
      start = i + 1;
    }
  }
  result.push(value.slice(start).replaceAll('"', ""));
  return result;
}

function posixTarget(context: LookupContext) {
  const platform = context.platform;
  if (platform !== "linux" && platform !== "darwin")
    throw new PosixAccessCapabilityError(
      `unsupported ${platform}/${process.arch}`,
    );
  const arch = process.arch;
  if (arch !== "x64" && arch !== "arm64")
    throw new PosixAccessCapabilityError(`unsupported ${platform}/${arch}`);
  return { platform, arch };
}
function errnoError(errno: number, context: LookupContext): Error {
  const text = posixErrnoText(errno, posixTarget(context));
  if (text === undefined)
    throw new PosixAccessCapabilityError("invalid native errno");
  return Object.assign(new Error(text), { errno });
}
function statError(
  path: string,
  error: unknown,
  context: LookupContext,
): Error {
  if (capability(error)) throw error;
  if (error instanceof FilesystemError) return error;
  if (!(error instanceof Error)) throw error;
  const code = (error as NodeJS.ErrnoException).code;
  const text = code
    ? posixNodeErrorText(code, posixTarget(context))
    : undefined;
  if (text === undefined)
    throw new PosixAccessCapabilityError("unmapped stat diagnostic", {
      cause: error,
    });
  return new FilesystemError(
    "stat",
    path,
    code === "ENOENT"
      ? "not-exist"
      : code === "EACCES"
        ? "permission"
        : "other",
    text,
    { cause: error },
  );
}

class LookupFilesystem {
  private directory: { readonly fd: number; close(): void } | undefined;
  private windowsPlan: WindowsStatPlan | undefined;
  readonly context: LookupContext;
  readonly overrides: ResolveOverrides;
  constructor(context: LookupContext, overrides: ResolveOverrides) {
    this.context = context;
    this.overrides = overrides;
  }
  close(): void {
    this.directory?.close();
  }
  private fd(path: string): number | undefined {
    if (this.context.cwd === undefined || path.startsWith("/"))
      return undefined;
    this.directory ??= (this.overrides.openDirectory ?? openLookupDirectory)(
      encodeByteString(this.context.cwd),
    );
    return this.directory.fd;
  }
  /**
   * Plan the ordered Windows candidates this lookup may check so native Stat
   * answers arrive in bounded sequences instead of one launch per candidate.
   */
  planWindows(candidates: readonly string[]): void {
    if (!this.overrides.stat)
      this.windowsPlan = new WindowsStatPlan(candidates, this.nativeOptions());
  }
  private nativeOptions(): WindowsNativeOptions {
    return { ...this.overrides.windowsNative, cwd: this.context.cwd };
  }
  private windowsStat(path: string): WindowsLstatInfo {
    const planned = this.windowsPlan?.next(path);
    if (planned instanceof Error) throw planned;
    return planned ?? windowsStat(path, this.nativeOptions());
  }
  check(path: string): Error | undefined {
    if (this.context.platform === "win32") {
      try {
        const directory = this.overrides.stat
          ? this.overrides.stat(path, this.context).isDirectory
          : this.windowsStat(path).isDirectory();
        return directory ? permission : undefined;
      } catch (error) {
        if (capability(error)) throw error;
        if (!(error instanceof Error)) throw error;
        return error;
      }
    }
    let metadata: ExecutableMetadata;
    let fd: number | undefined;
    try {
      fd = this.fd(path);
      if (!this.overrides.stat && this.context.platform !== process.platform)
        throw new PosixAccessCapabilityError(
          "native Stat requires matching platform",
        );
      metadata = this.overrides.stat
        ? this.overrides.stat(path, this.context, fd)
        : statExecutablePath(encodeByteString(path), fd);
    } catch (error) {
      return statError(path, error, this.context);
    }
    if (metadata.isDirectory) return errnoError(21, this.context);
    if (!this.overrides.access && this.context.platform !== process.platform)
      throw new PosixAccessCapabilityError(
        "native effective access requires matching platform",
      );
    const errno = (this.overrides.access ?? effectiveExecutableAccess)(
      encodeByteString(path),
      fd,
    );
    if (errno === 0) return undefined;
    if (errno === 1 || errno === (this.context.platform === "darwin" ? 78 : 38))
      return metadata.mode & 0o111 ? undefined : permission;
    return errnoError(errno, this.context);
  }
  findWindows(
    path: string,
    exts: readonly string[],
    managed = false,
  ): { path: string; error?: Error } {
    if (!exts.length) {
      const error = this.check(path);
      return error ? { path: "", error } : { path };
    }
    if (!managed) {
      for (const candidate of windowsCandidates(path, exts))
        if (!this.check(candidate)) return { path: candidate };
      return { path: "", error: hasExt(path) ? notExist : notFound.windows };
    }
    const extension = windowsBase(normalizeLookupPath(path)).includes(".");
    if (extension) {
      if (!this.check(path)) return { path };
      if (
        exts.some(
          (ext) => simpleFoldKey(windowsExt(path)) === simpleFoldKey(ext),
        )
      )
        return { path };
    }
    for (const ext of exts)
      if (!this.check(path + ext)) return { path: path + ext };
    return { path: "", error: extension ? notExist : notFound.windows };
  }
  same(left: string, right: string): boolean {
    try {
      return this.overrides.sameFile
        ? this.overrides.sameFile(left, right, this.context)
        : windowsSameFile(left, right, { cwd: this.context.cwd });
    } catch (error) {
      if (capability(error)) throw error;
      return false;
    }
  }
}

/** Resolve using the parent's supplied environment/cwd without starting a process. */
export function lookPath(
  name: string,
  context: LookupContext,
  overrides: ResolveOverrides = {},
): string {
  const windows = context.platform === "win32";
  const missing = windows ? notFound.windows : notFound.posix;
  if (name === "" || name === "." || name === "..")
    throw new ExecutableLookupError(name, missing);
  const filesystem = new LookupFilesystem(context, overrides);
  try {
    if (!windows) {
      if (name.includes("/")) {
        const error = filesystem.check(name);
        if (error) throw new ExecutableLookupError(name, error);
        return name;
      }
      const path = envValue(context, "PATH") ?? "";
      for (const directory of path ? path.split(":") : []) {
        const candidate = posix.join(directory || ".", name);
        if (!filesystem.check(candidate)) {
          if (!candidate.startsWith("/") && !allowDot(context))
            throw new ExecutableLookupError(name, ErrDot, candidate);
          return candidate;
        }
      }
      throw new ExecutableLookupError(name, missing);
    }
    const extensions = pathExt(context);
    if (/[\\/:]/.test(name)) {
      filesystem.planWindows(windowsCandidates(name, extensions));
      const result = filesystem.findWindows(name, extensions);
      if (result.error) throw new ExecutableLookupError(name, result.error);
      return result.path;
    }
    // Share the paths and candidate builder so the plan and the actual
    // lookup probe paths in the same order.
    const dotPath =
      envValue(context, "NoDefaultCurrentDirectoryInExePath") === undefined
        ? joinLookupPath(".", name)
        : undefined;
    const searchPaths = splitWindowsPath(envValue(context, "PATH") ?? "")
      .filter((directory) => directory !== "")
      .map((directory) => joinLookupPath(directory, name));
    filesystem.planWindows(
      [...(dotPath === undefined ? [] : [dotPath]), ...searchPaths].flatMap(
        (path) => windowsCandidates(path, extensions),
      ),
    );
    let dot: string | undefined;
    if (dotPath !== undefined) {
      const result = filesystem.findWindows(dotPath, extensions);
      if (!result.error) {
        if (allowDot(context)) return result.path;
        dot = result.path;
      }
    }
    for (const searchPath of searchPaths) {
      const result = filesystem.findWindows(searchPath, extensions);
      if (result.error) continue;
      if (dot !== undefined && !filesystem.same(dot, result.path))
        throw new ExecutableLookupError(name, ErrDot, dot);
      if (
        !windowsIsAbs(normalizeLookupPath(result.path)) &&
        !allowDot(context)
      ) {
        dot ??= result.path;
        continue;
      }
      return result.path;
    }
    if (dot !== undefined) throw new ExecutableLookupError(name, ErrDot, dot);
    throw new ExecutableLookupError(name, missing);
  } finally {
    filesystem.close();
  }
}

function unsafe(reason: string): Error {
  return Object.assign(
    new Error(`managed command has unsafe exec.Cmd state: ${reason}`),
    { code: "ERR_UNSAFE_COMMAND" },
  );
}

/** Managed Windows exact-path resolution, distinct from exec.LookPath. */
export function resolveExecutable(
  name: string,
  cwd: string,
  context: LookupContext,
  overrides: ResolveOverrides = {},
): string {
  if (context.platform !== "win32") return name;
  const filesystem = new LookupFilesystem(context, overrides);
  const extensions = pathExt(context);
  if (windowsIsAbs(normalizeLookupPath(name))) {
    if (!windowsBase(normalizeLookupPath(name)).includes("."))
      throw unsafe(
        `absolute extensionless executable requires resolved Path: ${name}`,
      );
    if (!filesystem.check(name)) return name;
    const result = filesystem.findWindows(name, extensions, true);
    if (!result.error && result.path !== name)
      throw unsafe(`absolute executable requires exact path: ${name}`);
    throw new FilesystemError(
      "lookpath",
      name,
      "not-exist",
      "The system cannot find the file specified.",
    );
  }
  if (/[\\/]/.test(name) || cwd !== "") {
    const rooted = byteText(name).length > 1 && /^[\\/]/.test(name);
    const volume = windowsVolumeLength(name);
    if (
      cwd &&
      (rooted || (volume !== 0 && !windowsIsAbs(normalizeLookupPath(name))))
    )
      throw unsafe(
        "rooted or drive-relative executable with Dir is unsupported",
      );
    const base =
      cwd && volume === 0 && !rooted ? joinLookupPath(cwd, name) : name;
    const result = filesystem.findWindows(base, extensions, true);
    if (result.error)
      throw new FilesystemError(
        "lookpath",
        name,
        result.error === notExist ? "not-exist" : "other",
        result.error.message,
        { cause: result.error },
      );
    return result.path;
  }
  return lookPath(name, context, overrides);
}

/** Windows argv quoting doubles backslashes before quotes and at a quoted end. */
export function escapeWindowsArg(value: string): string {
  if (!value) return '""';
  const space = /[ \t]/.test(value);
  let result = space ? '"' : "";
  let slashes = 0;
  for (const char of value) {
    if (char === '"') {
      result += "\\".repeat(slashes + 1);
      slashes = 0;
    } else if (char === "\\") slashes++;
    else slashes = 0;
    result += char;
  }
  return space ? result + "\\".repeat(slashes) + '"' : result;
}
function batchSafe(value: string): boolean {
  if (/[%!^&|<>"()\r\n]/.test(value)) return false;
  for (const char of value)
    if (char.codePointAt(0)! < 0x20 && char !== "\t") return false;
  return !(/[ \t]/.test(value) && value.endsWith("\\"));
}
function batchQuote(value: string): string {
  return value === "" ? '""' : /[ \t]/.test(value) ? '"' + value + '"' : value;
}

export interface InvocationSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
}
export interface WindowsInvocation {
  readonly application: string;
  readonly commandLine: string;
}

/** Build the native Windows application/command line; args exclude argv0. */
export function buildInvocation(
  spec: InvocationSpec,
  platform: NodeJS.Platform,
  lookupEnv: LookupContext["env"],
  overrides: ResolveOverrides = {},
): WindowsInvocation {
  if (platform !== "win32")
    throw new Error("native command-line construction requires Windows");
  const { command, args } = spec;
  const cwd = spec.cwd ?? "";
  if (/^(?:\\\\|\/\/)/.test(cwd))
    throw unsafe("UNC command Dir is unsupported");
  if (!command) throw new Error("empty executable");
  if (
    !cwd &&
    windowsBase(normalizeLookupPath(command)) === command &&
    !windowsIsAbs(normalizeLookupPath(command))
  )
    throw unsafe("manual bare executable requires resolved Path");
  let application = resolveExecutable(
    command,
    cwd,
    { env: lookupEnv, platform, cwd: overrides.lookupCwd },
    overrides,
  );
  const ext = toLower(windowsExt(application));
  if (ext === ".cmd" || ext === ".bat") {
    for (const value of [application, ...args])
      if (!batchSafe(value))
        throw new Error(
          "batch argument contains unsupported shell metacharacter",
        );
    const interpreter = joinLookupPath(
      (overrides.systemDirectory ?? windowsSystemDirectory)(),
      "cmd.exe",
    );
    const commandLine =
      batchQuote(interpreter) +
      ' /d /v:off /s /c "' +
      [application, ...args].map(batchQuote).join(" ") +
      '"';
    application = interpreter;
    return { application, commandLine };
  }
  return {
    application,
    commandLine: [command, ...args].map(escapeWindowsArg).join(" "),
  };
}
