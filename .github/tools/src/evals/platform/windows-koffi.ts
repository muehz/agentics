import { createRequire } from "node:module";
import { win32 } from "node:path";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { fromWindowsPathUnits, windowsPathUnits } from "./fs-path.ts";
import { pinnedKoffiVersion } from "./koffi-pin.ts";
import { windowsIsAbs } from "./windows-path.ts";

const require = createRequire(import.meta.url);

type NativeCall = (...args: unknown[]) => unknown;
interface NativeLibrary {
  func(name: string, result: string, parameters: string[]): NativeCall;
}
interface KoffiModule {
  version: string;
  sizeof(type: string): number;
  address(value: Buffer): bigint;
  view(pointer: bigint, length: number): ArrayBuffer;
  load(path: string): NativeLibrary;
}

interface ProviderIoFaults {
  writeLimit?: number;
  read?: number;
  write?: number;
  close?: number;
  zeroWrite?: boolean;
  transportAfterOpen?: boolean;
  console?: boolean;
}

interface ProviderIoResult {
  openCode: number;
  ioCode: number;
  closeCode: number;
  data: Buffer;
}

export interface WindowsKoffiBindings {
  readonly pointerSize: number;
  readonly invalidHandle: bigint;
  readonly modernLongPaths: boolean;
  formatMessage(code: number): string;
  preparePathUnits(name: string): number[];
  readFileInfo(
    name: string,
  ):
    | { ok: true; attributes: number; tag: number }
    | { ok: false; errorCode: number; errorMessage: string };
  readDir(
    name: string,
    limit: number,
  ): {
    entries: { nameUnits: number[]; attributes: number; tag: number }[];
    volume: bigint | null;
    id: bigint | null;
    errorCode: number;
    operation: "" | "openat" | "readdir" | "GetFileInformationByHandleEx";
    errorMessage: string;
  };
  publication(
    operation: "rename" | "link",
    source: string,
    destination: string,
  ): { code: number; message: string };
  cleanRootPath(
    name: string,
    prefix: readonly string[],
    suffix: readonly string[],
  ): { path: string; errorCode: number; errorMessage: string };
  mkdir(name: string): { errorCode: number; errorMessage: string };
  isDosDeviceName(name: string): boolean;
  isLocalFixedDrivePath(name: string): boolean;
  isLocalFixedPlainDirectory(name: string): boolean;
  fullPath(name: string): {
    path: string;
    errorCode: number;
    errorMessage: string;
  };
  lstat(
    name: string,
    operation: string,
    follow: boolean,
  ): {
    directory: boolean;
    symlink: boolean;
    operation: string;
    errorCode: number;
    invalidArgument: boolean;
    errorMessage: string;
  };
  sameFile(left: string, right: string): boolean;
  systemDirectory(): {
    directory: string;
    errorCode: number;
    errorMessage: string;
  };
  providerIo(
    name: string,
    payload: Uint8Array | undefined,
    maxReadBytes: number,
  ): ProviderIoResult | null;
  providerIoDirect(
    units: readonly number[],
    byteLength: number,
    absolute: boolean,
    payload: Uint8Array | undefined,
    maxReadBytes: number,
    faults?: ProviderIoFaults,
  ): ProviderIoResult;
  assignSelfToKillOnCloseJob(): void;
  readProcessTimes(
    pids: readonly number[],
  ): Map<
    number,
    { creationTime: string; state: "live" } | "absent" | "unresolved"
  >;
  withCurrentDirectory<T>(cwd: string | undefined, fn: () => T): T;
}

/** Validates and returns an absolute drive-qualified Windows SystemRoot, or null. */
export function resolveWindowsSystemRoot(systemRoot?: string): string | null {
  const root = systemRoot ?? process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!root || !win32.isAbsolute(root) || !win32.parse(root).root.includes(":"))
    return null;
  return root;
}

const cachedByRoot = new Map<string, WindowsKoffiBindings>();
// Reused only inside synchronous readDir (never exposed to callers).
const readDirScratch = Buffer.alloc(65536);

function utf16z(units: readonly number[]): Buffer {
  const len = units.length;
  const buffer = Buffer.allocUnsafe((len + 1) * 2);
  for (let i = 0; i < len; i++) buffer.writeUInt16LE(units[i]!, i * 2);
  buffer.writeUInt16LE(0, len * 2);
  return buffer;
}

function utf16zPath(name: string): Buffer {
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdfff) {
      return utf16z(windowsPathUnits(name));
    }
  }
  return Buffer.from(name + "\0", "utf16le");
}

function readUtf16Units(
  buffer: Buffer,
  count: number,
  byteOffset = 0,
): number[] {
  return Array.from({ length: count }, (_, i) =>
    buffer.readUInt16LE(byteOffset + i * 2),
  );
}

function writePointer(
  buffer: Buffer,
  offset: number,
  value: bigint,
  pointerSize: number,
): void {
  if (pointerSize === 8) buffer.writeBigUInt64LE(value, offset);
  else buffer.writeUInt32LE(Number(value & 0xffffffffn), offset);
}

function readPointer(
  buffer: Buffer,
  offset: number,
  pointerSize: number,
): bigint {
  return pointerSize === 8
    ? buffer.readBigUInt64LE(offset)
    : BigInt(buffer.readUInt32LE(offset));
}

function isSepUnit(unit: number): boolean {
  return unit === 92 || unit === 47; // '\\' or '/'
}

/**
 * Split a Windows path's UTF-16 code units into parent directory and leaf name,
 * mirroring .NET's `Path.GetDirectoryName` / `Path.GetFileName` without losing
 * unpaired surrogates.
 */
function splitWindowsUnits(units: readonly number[]): {
  dir: number[];
  leaf: number[];
} {
  let end = units.length;
  let lastSep = -1;
  for (let i = end - 1; i >= 0; i--) {
    if (isSepUnit(units[i]!)) {
      lastSep = i;
      break;
    }
  }
  if (lastSep < 0) return { dir: [], leaf: [...units] };
  const leaf = units.slice(lastSep + 1);
  // Preserve leading drive/device root slash (e.g. C:\foo -> C:\, \\?\C:\foo -> \\?\C:\).
  let dirEnd = lastSep;
  while (dirEnd > 0 && isSepUnit(units[dirEnd - 1]!)) dirEnd--;
  if (dirEnd >= 2 && units[dirEnd - 1] === 58)
    return { dir: units.slice(0, dirEnd + 1), leaf };
  if (dirEnd === 0) return { dir: units.slice(0, lastSep + 1), leaf };
  return { dir: units.slice(0, dirEnd), leaf };
}

function utf8LengthOfUtf16Units(units: readonly number[]): number {
  let bytes = 0;
  for (let i = 0; i < units.length; i++) {
    const c = units[i]!;
    if (
      c >= 0xd800 &&
      c <= 0xdbff &&
      i + 1 < units.length &&
      units[i + 1]! >= 0xdc00 &&
      units[i + 1]! <= 0xdfff
    ) {
      bytes += 4;
      i++;
    } else {
      bytes += c < 128 ? 1 : c < 2048 ? 2 : 3;
    }
  }
  return bytes;
}

function createBindings(systemRoot: string): WindowsKoffiBindings {
  const koffi: KoffiModule = require("koffi");
  if (koffi.version !== pinnedKoffiVersion())
    throw new Error(`pinned koffi ${pinnedKoffiVersion()} required`);
  const pointerSize = koffi.sizeof("void *");
  if (pointerSize !== 4 && pointerSize !== 8)
    throw new Error("unsupported pointer size");
  const invalidHandle = pointerSize === 8 ? 0xffffffffffffffffn : 0xffffffffn;

  const system32 = win32.join(systemRoot, "System32");
  const kernel32 = koffi.load(win32.join(system32, "kernel32.dll"));
  const ntdll = koffi.load(win32.join(system32, "ntdll.dll"));

  const getLastError = kernel32.func("GetLastError", "uint32_t", []);
  const setLastError = kernel32.func("SetLastError", "void", ["uint32_t"]);
  const formatMessageW = kernel32.func("FormatMessageW", "uint32_t", [
    "uint32_t",
    "void *",
    "uint32_t",
    "uint32_t",
    "void *",
    "uint32_t",
    "void *",
  ]);
  const createFileW = kernel32.func("CreateFileW", "uintptr_t", [
    "void *",
    "uint32_t",
    "uint32_t",
    "void *",
    "uint32_t",
    "uint32_t",
    "uintptr_t",
  ]);
  const closeHandle = kernel32.func("CloseHandle", "int32_t", ["uintptr_t"]);
  const createJobObjectW = kernel32.func("CreateJobObjectW", "uintptr_t", [
    "void *",
    "void *",
  ]);
  const setInformationJobObject = kernel32.func(
    "SetInformationJobObject",
    "int32_t",
    ["uintptr_t", "int32_t", "void *", "uint32_t"],
  );
  const assignProcessToJobObject = kernel32.func(
    "AssignProcessToJobObject",
    "int32_t",
    ["uintptr_t", "uintptr_t"],
  );
  const getCurrentProcess = kernel32.func("GetCurrentProcess", "uintptr_t", []);
  const getFileType = kernel32.func("GetFileType", "uint32_t", ["uintptr_t"]);
  const getFileAttributesW = kernel32.func("GetFileAttributesW", "uint32_t", [
    "void *",
  ]);
  const getConsoleMode = kernel32.func("GetConsoleMode", "int32_t", [
    "uintptr_t",
    "void *",
  ]);
  const setFileInformationByHandle = kernel32.func(
    "SetFileInformationByHandle",
    "int32_t",
    ["uintptr_t", "int32_t", "void *", "uint32_t"],
  );
  const readFile = kernel32.func("ReadFile", "int32_t", [
    "uintptr_t",
    "void *",
    "uint32_t",
    "void *",
    "void *",
  ]);
  const writeFile = kernel32.func("WriteFile", "int32_t", [
    "uintptr_t",
    "void *",
    "uint32_t",
    "void *",
    "void *",
  ]);
  const getFileAttributesExW = kernel32.func(
    "GetFileAttributesExW",
    "int32_t",
    ["void *", "int32_t", "void *"],
  );
  const findFirstFileW = kernel32.func("FindFirstFileW", "uintptr_t", [
    "void *",
    "void *",
  ]);
  const findClose = kernel32.func("FindClose", "int32_t", ["uintptr_t"]);
  const getFileInformationByHandle = kernel32.func(
    "GetFileInformationByHandle",
    "int32_t",
    ["uintptr_t", "void *"],
  );
  const getFileInformationByHandleEx = kernel32.func(
    "GetFileInformationByHandleEx",
    "int32_t",
    ["uintptr_t", "int32_t", "void *", "uint32_t"],
  );
  const getVolumeInformationByHandleW = kernel32.func(
    "GetVolumeInformationByHandleW",
    "int32_t",
    [
      "uintptr_t",
      "void *",
      "uint32_t",
      "void *",
      "void *",
      "void *",
      "void *",
      "uint32_t",
    ],
  );
  const createHardLinkW = kernel32.func("CreateHardLinkW", "int32_t", [
    "void *",
    "void *",
    "void *",
  ]);
  const createDirectoryW = kernel32.func("CreateDirectoryW", "int32_t", [
    "void *",
    "void *",
  ]);
  const getCurrentDirectoryW = kernel32.func(
    "GetCurrentDirectoryW",
    "uint32_t",
    ["uint32_t", "void *"],
  );
  const setCurrentDirectoryW = kernel32.func(
    "SetCurrentDirectoryW",
    "int32_t",
    ["void *"],
  );
  const getFullPathNameW = kernel32.func("GetFullPathNameW", "uint32_t", [
    "void *",
    "uint32_t",
    "void *",
    "void *",
  ]);
  const getSystemDirectoryW = kernel32.func("GetSystemDirectoryW", "uint32_t", [
    "void *",
    "uint32_t",
  ]);
  const getDriveTypeW = kernel32.func("GetDriveTypeW", "uint32_t", ["void *"]);
  const openProcess = kernel32.func("OpenProcess", "uintptr_t", [
    "uint32_t",
    "int32_t",
    "uint32_t",
  ]);
  const getProcessTimes = kernel32.func("GetProcessTimes", "int32_t", [
    "uintptr_t",
    "void *",
    "void *",
    "void *",
    "void *",
  ]);
  const waitForSingleObject = kernel32.func("WaitForSingleObject", "uint32_t", [
    "uintptr_t",
    "uint32_t",
  ]);

  const rtlGetVersion = ntdll.func("RtlGetVersion", "int32_t", ["void *"]);
  const rtlGetCurrentPeb = ntdll.func("RtlGetCurrentPeb", "uintptr_t", []);
  const rtlIsDosDeviceNameU = ntdll.func("RtlIsDosDeviceName_U", "uint32_t", [
    "void *",
  ]);
  const rtlNtStatusToDosError = ntdll.func(
    "RtlNtStatusToDosError",
    "uint32_t",
    ["uint32_t"],
  );
  const ntOpenFile = ntdll.func("NtOpenFile", "uint32_t", [
    "void *",
    "uint32_t",
    "void *",
    "void *",
    "uint32_t",
    "uint32_t",
  ]);
  const ntSetInformationFile = ntdll.func("NtSetInformationFile", "uint32_t", [
    "uintptr_t",
    "void *",
    "void *",
    "uint32_t",
    "uint32_t",
  ]);

  const lastError = () => Number(getLastError()) >>> 0;

  // Enable long-path awareness on Windows 10 1703+ (build 15063+), matching the
  // manifest used by the PowerShell and .NET helper processes.
  const versionBuf = Buffer.alloc(276);
  versionBuf.writeUInt32LE(276, 0);
  if (Number(rtlGetVersion(versionBuf)) !== 0)
    throw new Error("cannot query Windows version");
  const major = versionBuf.readUInt32LE(4);
  const minor = versionBuf.readUInt32LE(8);
  const build = versionBuf.readUInt32LE(12);
  let modernLongPaths = false;
  if (major > 10 || (major === 10 && (minor > 0 || build >= 15063))) {
    const peb = BigInt(rtlGetCurrentPeb() as number | bigint);
    if (peb === 0n) throw new Error("cannot enable long paths");
    const pebFlags = new Uint8Array(koffi.view(peb, 4));
    pebFlags[3] = pebFlags[3]! | 0x80;
    modernLongPaths = true;
  }

  function formatMessage(code: number): string {
    if (code === 0) return "";
    const out = Buffer.alloc(300 * 2);
    let count = Number(
      formatMessageW(0x3200, null, code, 0x0409, out, 300, null),
    );
    if (count === 0)
      count = Number(formatMessageW(0x3200, null, code, 0, out, 300, null));
    if (count === 0) return `winapi error #${code}`;
    return out.toString("utf16le", 0, count * 2).replace(/[\r\n]+$/, "");
  }

  function currentDirectoryBytes(): number {
    let size = 300;
    for (;;) {
      const buffer = Buffer.alloc(size * 2);
      const count = Number(getCurrentDirectoryW(size, buffer));
      if (count === 0) return 0;
      if (count > size) {
        size = count;
        continue;
      }
      return utf8LengthOfUtf16Units(readUtf16Units(buffer, count));
    }
  }

  function preparePathUnitsFromRaw(
    units: readonly number[],
    byteLength: number,
    absolute: boolean,
  ): number[] {
    if (modernLongPaths) return [...units];
    if (
      units.length >= 4 &&
      ((units[0] === 92 &&
        units[1] === 63 &&
        units[2] === 63 &&
        units[3] === 92) ||
        (isSepUnit(units[0]!) &&
          isSepUnit(units[1]!) &&
          units[2] === 63 &&
          isSepUnit(units[3]!)))
    )
      return [...units];
    const cwdBytes = absolute ? 0 : currentDirectoryBytes();
    const totalLength = byteLength + (absolute ? 0 : cwdBytes + 1);
    if (totalLength < 248 || units.includes(0)) return [...units];
    const device =
      units.length >= 4 &&
      isSepUnit(units[0]!) &&
      isSepUnit(units[1]!) &&
      units[2] === 46 &&
      isSepUnit(units[3]!);
    const unc =
      !device &&
      units.length >= 2 &&
      isSepUnit(units[0]!) &&
      isSepUnit(units[1]!);
    const prefix = unc
      ? [92, 92, 63, 92, 85, 78, 67, 92] // \\?\UNC\
      : device
        ? []
        : [92, 92, 63, 92]; // \\?\
    const inputBuf = utf16z(units);
    let size = totalLength + 1;
    for (;;) {
      const out = Buffer.alloc(size * 2);
      const count = Number(getFullPathNameW(inputBuf, size, out, null));
      if (count === 0) return [...units];
      if (count <= size) {
        const full = readUtf16Units(out, count);
        return [...prefix, ...(unc ? full.slice(2) : full)];
      }
      size = count;
    }
  }

  function preparePathUnits(name: string): number[] {
    const units = windowsPathUnits(name);
    if (modernLongPaths) return units;
    const bytes = encodeByteString(name);
    const absolute = windowsIsAbs(decodeByteString(bytes));
    return preparePathUnitsFromRaw(units, bytes.length, absolute);
  }

  function fullPathFromUnits(units: readonly number[]): {
    units: number[];
    errorCode: number;
    errorMessage: string;
  } {
    const inputBuf = utf16z(units.length === 0 ? [46] : units);
    let capacity = 256;
    for (;;) {
      const out = Buffer.alloc(capacity * 2);
      const count = Number(getFullPathNameW(inputBuf, capacity, out, null));
      if (count === 0) {
        const code = lastError();
        return {
          units: [],
          errorCode: code,
          errorMessage: formatMessage(code),
        };
      }
      if (count < capacity) {
        return {
          units: readUtf16Units(out, count),
          errorCode: 0,
          errorMessage: "",
        };
      }
      capacity = count + 1;
    }
  }

  function readFileInfo(
    name: string,
  ):
    | { ok: true; attributes: number; tag: number }
    | { ok: false; errorCode: number; errorMessage: string } {
    if (name.includes("\0"))
      return {
        ok: false,
        errorCode: 536870951,
        errorMessage: "invalid argument",
      };
    const handle = BigInt(
      createFileW(utf16zPath(name), 0x00120089, 7, null, 3, 0x02200000, 0n) as
        number | bigint,
    );
    if (handle === invalidHandle) {
      const code = lastError();
      return { ok: false, errorCode: code, errorMessage: formatMessage(code) };
    }
    try {
      const info = Buffer.alloc(8);
      if (!getFileInformationByHandleEx(handle, 9, info, 8)) {
        const code = lastError();
        return {
          ok: false,
          errorCode: code,
          errorMessage: formatMessage(code),
        };
      }
      return {
        ok: true,
        attributes: info.readUInt32LE(0),
        tag: info.readUInt32LE(4),
      };
    } finally {
      closeHandle(handle);
    }
  }

  function readDir(name: string, limit: number) {
    const entries: { nameUnits: number[]; attributes: number; tag: number }[] =
      [];
    const handle = BigInt(
      createFileW(utf16zPath(name), 0x00120089, 7, null, 3, 0x02200000, 0n) as
        number | bigint,
    );
    if (handle === invalidHandle) {
      const code = lastError();
      return {
        entries,
        volume: null,
        id: null,
        errorCode: code,
        operation: "openat" as const,
        errorMessage: formatMessage(code),
      };
    }
    try {
      const identityBuf = Buffer.alloc(52);
      let volume: bigint | null = null;
      let id: bigint | null = null;
      if (getFileInformationByHandle(handle, identityBuf)) {
        volume = BigInt(identityBuf.readUInt32LE(28));
        const high = BigInt(identityBuf.readUInt32LE(44));
        const low = BigInt(identityBuf.readUInt32LE(48));
        id = (high << 32n) | low;
      }
      const serial = Buffer.alloc(4);
      const compLen = Buffer.alloc(4);
      const flagsBuf = Buffer.alloc(4);
      let kind = 15;
      if (
        getVolumeInformationByHandleW(
          handle,
          null,
          0,
          serial,
          compLen,
          flagsBuf,
          null,
          0,
        ) &&
        (flagsBuf.readUInt32LE(0) & 0x10000) !== 0 &&
        (flagsBuf.readUInt32LE(0) & 0x1000000) !== 0
      ) {
        kind = 11;
      }
      const buffer = readDirScratch;
      for (;;) {
        if (!getFileInformationByHandleEx(handle, kind, buffer, 65536)) {
          const code = lastError();
          if (code === 18 || (code === 2 && (kind === 11 || kind === 15))) {
            return {
              entries,
              volume,
              id,
              errorCode: 0,
              operation: "" as const,
              errorMessage: "",
            };
          }
          const current = Buffer.alloc(52);
          if (
            getFileInformationByHandle(handle, current) &&
            (current.readUInt32LE(0) & 16) === 0
          ) {
            return {
              entries: [],
              volume,
              id,
              errorCode: 3,
              operation: "readdir" as const,
              errorMessage: formatMessage(3),
            };
          }
          return {
            entries: [],
            volume,
            id,
            errorCode: code,
            operation: "GetFileInformationByHandleEx" as const,
            errorMessage: formatMessage(code),
          };
        }
        const withId = kind === 11 || kind === 10;
        kind = withId ? 10 : 14;
        let offset = 0;
        for (;;) {
          const nameOffset = withId ? 104 : 68;
          if (offset < 0 || offset > 65536 - nameOffset)
            throw new Error("invalid directory record offset");
          const next = buffer.readUInt32LE(offset);
          const length = buffer.readUInt32LE(offset + 60);
          if (
            (length & 1) !== 0 ||
            length > 65536 - offset - nameOffset ||
            (next !== 0 &&
              (next < nameOffset + length || next > 65536 - offset))
          )
            throw new Error("invalid directory record length");
          const nameUnits = readUtf16Units(
            buffer,
            length / 2,
            offset + nameOffset,
          );
          const isDot =
            (nameUnits.length === 1 && nameUnits[0] === 46) ||
            (nameUnits.length === 2 &&
              nameUnits[0] === 46 &&
              nameUnits[1] === 46);
          if (!isDot) {
            entries.push({
              nameUnits,
              attributes: buffer.readUInt32LE(offset + 56),
              tag: buffer.readUInt32LE(offset + 64),
            });
            if (limit > 0 && entries.length >= limit) {
              return {
                entries,
                volume,
                id,
                errorCode: 0,
                operation: "" as const,
                errorMessage: "",
              };
            }
          }
          if (next === 0) break;
          offset += next;
        }
      }
    } finally {
      closeHandle(handle);
    }
  }

  function publicationMessage(code: number): string {
    if (code === 0) return "";
    if (code === 536870942) return "file exists";
    if (code === 536870951) return "invalid argument";
    if (code === 536870954) return "is a directory";
    return formatMessage(code);
  }

  function ntOpenError(status: number): number {
    const unsigned = status >>> 0;
    if (unsigned === 0xc0000035) return 536870942;
    if (unsigned === 0xc00000ba) return 536870954;
    return Number(rtlNtStatusToDosError(unsigned)) >>> 0;
  }

  function publication(
    operation: "rename" | "link",
    source: string,
    destination: string,
  ): { code: number; message: string } {
    const srcUnits = windowsPathUnits(source);
    const dstUnits = windowsPathUnits(destination);
    const runCode = (): number => {
      if (operation === "link") {
        return createHardLinkW(utf16z(dstUnits), utf16z(srcUnits), null)
          ? 0
          : lastError();
      }
      const dstHandle = BigInt(
        createFileW(utf16z(dstUnits), 0, 7, null, 3, 0x02200000, 0n) as
          number | bigint,
      );
      if (dstHandle !== invalidHandle) {
        try {
          const tagBuf = Buffer.alloc(8);
          if (getFileInformationByHandleEx(dstHandle, 9, tagBuf, 8)) {
            const attributes = tagBuf.readUInt32LE(0);
            const tag = tagBuf.readUInt32LE(4);
            if (
              (attributes & 0x10) !== 0 &&
              !((attributes & 0x400) !== 0 && (tag & 0x20000000) !== 0)
            ) {
              const original = BigInt(
                createFileW(utf16z(srcUnits), 0, 7, null, 3, 0x02200000, 0n) as
                  number | bigint,
              );
              if (original === invalidHandle) return lastError();
              closeHandle(original);
              return 536870942;
            }
          }
        } finally {
          closeHandle(dstHandle);
        }
      }
      const srcParts = splitWindowsUnits(srcUnits);
      const dstParts = splitWindowsUnits(dstUnits);
      const oldParent = BigInt(
        createFileW(
          utf16z(srcParts.dir),
          0x100080,
          7,
          null,
          3,
          0x02000000,
          0n,
        ) as number | bigint,
      );
      if (oldParent === invalidHandle) return lastError();
      try {
        const newParent = BigInt(
          createFileW(
            utf16z(dstParts.dir),
            0x100080,
            7,
            null,
            3,
            0x02000000,
            0n,
          ) as number | bigint,
        );
        if (newParent === invalidHandle) return lastError();
        try {
          const oldLeafBuf = utf16z(srcParts.leaf);
          const unicodeSize = pointerSize === 8 ? 16 : 8;
          const unicode = Buffer.alloc(unicodeSize);
          unicode.writeUInt16LE(srcParts.leaf.length * 2, 0);
          unicode.writeUInt16LE(srcParts.leaf.length * 2 + 2, 2);
          writePointer(
            unicode,
            pointerSize === 8 ? 8 : 4,
            koffi.address(oldLeafBuf),
            pointerSize,
          );

          const attrSize = pointerSize === 8 ? 48 : 24;
          const attributes = Buffer.alloc(attrSize);
          attributes.writeUInt32LE(attrSize, 0);
          writePointer(attributes, pointerSize, oldParent, pointerSize);
          writePointer(
            attributes,
            pointerSize * 2,
            koffi.address(unicode),
            pointerSize,
          );
          attributes.writeUInt32LE(0x40, pointerSize * 3);

          const handleOut = Buffer.alloc(pointerSize);
          const io = Buffer.alloc(pointerSize * 2);
          let status =
            Number(
              ntOpenFile(handleOut, 0x110000, attributes, io, 7, 0x00204020),
            ) >>> 0;
          const handle = readPointer(handleOut, 0, pointerSize);
          try {
            if (status !== 0) return ntOpenError(status);
            if (dstParts.leaf.length >= 260) return 536870951;
            const parentOffset = pointerSize;
            const lengthOffset = 2 * pointerSize;
            const nameOffset = lengthOffset + 4;
            const size =
              Math.floor((nameOffset + 520 + pointerSize - 1) / pointerSize) *
              pointerSize;
            const info = Buffer.alloc(size);
            info.writeInt32LE(3, 0);
            writePointer(info, parentOffset, newParent, pointerSize);
            info.writeInt32LE(dstParts.leaf.length * 2, lengthOffset);
            for (let i = 0; i < dstParts.leaf.length; i++)
              info.writeUInt16LE(dstParts.leaf[i]!, nameOffset + i * 2);

            status =
              Number(ntSetInformationFile(handle, io, info, size, 65)) >>> 0;
            if (status === 0) return 0;
            info.writeInt32LE(1, 0);
            status =
              Number(ntSetInformationFile(handle, io, info, size, 10)) >>> 0;
            return status === 0
              ? 0
              : Number(rtlNtStatusToDosError(status)) >>> 0;
          } finally {
            if (handle !== 0n && handle !== invalidHandle) closeHandle(handle);
          }
        } finally {
          closeHandle(newParent);
        }
      } finally {
        closeHandle(oldParent);
      }
    };
    const code = runCode();
    return { code, message: publicationMessage(code) };
  }

  function cleanRootPath(
    name: string,
    prefix: readonly string[],
    suffix: readonly string[],
  ): { path: string; errorCode: number; errorMessage: string } {
    if (name.includes("?"))
      return { path: "", errorCode: 123, errorMessage: formatMessage(123) };
    if (
      name.includes("\0") ||
      prefix.some((part) => part.includes("\0")) ||
      suffix.some((part) => part.includes("\0"))
    )
      return {
        path: "",
        errorCode: 536870951,
        errorMessage: "invalid argument",
      };
    // Build \\?\? + \prefix... + \name + \suffix... in UTF-16 code units.
    const units: number[] = [92, 92, 63, 92, 63];
    for (const part of prefix) {
      units.push(92, ...windowsPathUnits(part));
    }
    units.push(92, ...windowsPathUnits(name));
    for (const part of suffix) {
      units.push(92, ...windowsPathUnits(part));
    }
    const resolved = fullPathFromUnits(units);
    return {
      path:
        resolved.errorCode === 0 ? fromWindowsPathUnits(resolved.units) : "",
      errorCode: resolved.errorCode,
      errorMessage: resolved.errorMessage,
    };
  }

  function mkdir(name: string): { errorCode: number; errorMessage: string } {
    if (name.includes("\0"))
      return { errorCode: 536870951, errorMessage: "invalid argument" };
    const units = preparePathUnits(name);
    if (createDirectoryW(utf16z(units), null))
      return { errorCode: 0, errorMessage: "" };
    const code = lastError();
    return { errorCode: code, errorMessage: formatMessage(code) };
  }

  function isDosDeviceName(name: string): boolean {
    return Number(rtlIsDosDeviceNameU(utf16zPath(name))) !== 0;
  }

  function fullPath(name: string): {
    path: string;
    errorCode: number;
    errorMessage: string;
  } {
    const resolved = fullPathFromUnits(windowsPathUnits(name));
    return {
      path:
        resolved.errorCode === 0 ? fromWindowsPathUnits(resolved.units) : "",
      errorCode: resolved.errorCode,
      errorMessage: resolved.errorMessage,
    };
  }

  function lstatFailure(operation: string, code: number) {
    if (code === 0)
      return {
        directory: false,
        symlink: false,
        operation,
        errorCode: 536870951,
        invalidArgument: true,
        errorMessage: "invalid argument",
      };
    return {
      directory: false,
      symlink: false,
      operation,
      errorCode: code,
      invalidArgument: false,
      errorMessage: formatMessage(code),
    };
  }

  function lstatPredicates(attributes: number, tag: number) {
    const reparse = (attributes & 0x400) !== 0;
    const surrogate = reparse && (tag & 0x20000000) !== 0;
    return {
      directory: !surrogate && (attributes & 0x10) !== 0,
      symlink: reparse && tag === 0xa000000c,
      operation: "",
      errorCode: 0,
      invalidArgument: false,
      errorMessage: "",
    };
  }

  function lstatHandleInfo(handle: bigint): {
    result: ReturnType<typeof lstatPredicates>;
    surrogate: boolean;
  } {
    setLastError(0);
    const kind = Number(getFileType(handle)) >>> 0;
    if (kind === 0)
      return {
        result: lstatFailure("GetFileType", lastError()),
        surrogate: false,
      };
    if (kind === 2 || kind === 3) {
      return {
        result: {
          directory: false,
          symlink: false,
          operation: "",
          errorCode: 0,
          invalidArgument: false,
          errorMessage: "",
        },
        surrogate: false,
      };
    }
    const data = Buffer.alloc(52);
    if (!getFileInformationByHandle(handle, data))
      return {
        result: lstatFailure("GetFileInformationByHandle", lastError()),
        surrogate: false,
      };
    const attributes = data.readUInt32LE(0);
    let tag = 0;
    if ((attributes & 0x400) !== 0) {
      const tags = Buffer.alloc(8);
      if (!getFileInformationByHandleEx(handle, 9, tags, 8))
        return {
          result: lstatFailure("GetFileInformationByHandleEx", lastError()),
          surrogate: false,
        };
      tag = tags.readUInt32LE(4);
    }
    const surrogate = (attributes & 0x400) !== 0 && (tag & 0x20000000) !== 0;
    return { result: lstatPredicates(attributes, tag), surrogate };
  }

  function lstat(name: string, operation: string, follow: boolean) {
    if (name.length === 0) return lstatFailure(operation, 3);
    if (name.includes("\0")) return lstatFailure(operation, 0);
    const prepared = utf16z(preparePathUnits(name));
    const attrBuf = Buffer.alloc(36);
    const ok = Boolean(getFileAttributesExW(prepared, 0, attrBuf));
    const code = ok ? 0 : lastError();
    if (code === 2 || code === 3 || code === 53)
      return lstatFailure("GetFileAttributesEx", code);
    if (ok && (attrBuf.readUInt32LE(0) & 0x400) === 0)
      return lstatPredicates(attrBuf.readUInt32LE(0), 0);
    if (code === 32) {
      const findBuf = Buffer.alloc(592);
      const search = BigInt(
        findFirstFileW(prepared, findBuf) as number | bigint,
      );
      if (search === invalidHandle)
        return lstatFailure("FindFirstFile", lastError());
      try {
        const findAttrs = findBuf.readUInt32LE(0);
        if ((findAttrs & 0x400) === 0) return lstatPredicates(findAttrs, 0);
      } finally {
        findClose(search);
      }
    }
    let handle = BigInt(
      createFileW(prepared, 0, 0, null, 3, 0x02200000, 0n) as number | bigint,
    );
    if (handle === invalidHandle && lastError() === 87) {
      handle = BigInt(
        createFileW(prepared, 0x80000000, 0, null, 3, 0x02200000, 0n) as
          number | bigint,
      );
    }
    if (handle === invalidHandle)
      return lstatFailure("CreateFile", lastError());
    let inspected: ReturnType<typeof lstatHandleInfo>;
    try {
      inspected = lstatHandleInfo(handle);
    } finally {
      closeHandle(handle);
    }
    if (inspected.result.operation === "" && inspected.surrogate && follow) {
      const followed = BigInt(
        createFileW(prepared, 0, 0, null, 3, 0x02000000, 0n) as number | bigint,
      );
      if (followed === invalidHandle)
        return lstatFailure("CreateFile", lastError());
      try {
        return lstatHandleInfo(followed).result;
      } finally {
        closeHandle(followed);
      }
    }
    return inspected.result;
  }

  interface SameIdentity {
    pathUnits?: number[];
    volume: number;
    indexHigh: number;
    indexLow: number;
    tag: number;
  }

  function sameLazy(
    originalUnits: number[],
    absolute: boolean,
  ): SameIdentity | null {
    if (absolute)
      return {
        pathUnits: originalUnits,
        volume: 0,
        indexHigh: 0,
        indexLow: 0,
        tag: 0,
      };
    const inputBuf = utf16z(originalUnits);
    let size = 100;
    for (;;) {
      const out = Buffer.alloc(size * 2);
      const count = Number(getFullPathNameW(inputBuf, size, out, null));
      if (count === 0) return null;
      if (count > size) {
        size = count;
        continue;
      }
      return {
        pathUnits: readUtf16Units(out, count),
        volume: 0,
        indexHigh: 0,
        indexLow: 0,
        tag: 0,
      };
    }
  }

  function sameHandleInfo(handle: bigint): SameIdentity | null {
    const kind = Number(getFileType(handle)) >>> 0;
    if (kind === 0) return null;
    if (kind === 2 || kind === 3)
      return { volume: 0, indexHigh: 0, indexLow: 0, tag: 0 };
    const data = Buffer.alloc(52);
    if (!getFileInformationByHandle(handle, data)) return null;
    const attributes = data.readUInt32LE(0);
    let tag = 0;
    if ((attributes & 0x400) !== 0) {
      const tags = Buffer.alloc(8);
      if (!getFileInformationByHandleEx(handle, 9, tags, 8)) return null;
      tag = tags.readUInt32LE(4);
    }
    return {
      volume: data.readUInt32LE(28),
      indexHigh: data.readUInt32LE(44),
      indexLow: data.readUInt32LE(48),
      tag,
    };
  }

  function sameLstat(original: string): SameIdentity | null {
    if (original.length === 0 || original.includes("\0")) return null;
    const originalUnits = windowsPathUnits(original);
    const absolute = windowsIsAbs(decodeByteString(encodeByteString(original)));
    const prepared = utf16z(preparePathUnits(original));
    const attrBuf = Buffer.alloc(36);
    const ok = Boolean(getFileAttributesExW(prepared, 0, attrBuf));
    const code = ok ? 0 : lastError();
    if (code === 2 || code === 3 || code === 53) return null;
    if (ok && (attrBuf.readUInt32LE(0) & 0x400) === 0)
      return sameLazy(originalUnits, absolute);
    if (code === 32) {
      const findBuf = Buffer.alloc(592);
      const search = BigInt(
        findFirstFileW(prepared, findBuf) as number | bigint,
      );
      if (search === invalidHandle) return null;
      try {
        if ((findBuf.readUInt32LE(0) & 0x400) === 0)
          return sameLazy(originalUnits, absolute);
      } finally {
        findClose(search);
      }
    }
    let handle = BigInt(
      createFileW(prepared, 0, 0, null, 3, 0x02200000, 0n) as number | bigint,
    );
    if (handle === invalidHandle && lastError() === 87) {
      handle = BigInt(
        createFileW(prepared, 0x80000000, 0, null, 3, 0x02200000, 0n) as
          number | bigint,
      );
    }
    if (handle === invalidHandle) return null;
    let result: SameIdentity | null;
    try {
      result = sameHandleInfo(handle);
    } finally {
      closeHandle(handle);
    }
    const lastUnit = originalUnits[originalUnits.length - 1]!;
    if (
      result !== null &&
      (result.tag & 0x20000000) !== 0 &&
      isSepUnit(lastUnit)
    ) {
      const followed = BigInt(
        createFileW(prepared, 0, 0, null, 3, 0x02000000, 0n) as number | bigint,
      );
      if (followed === invalidHandle) return null;
      try {
        return sameHandleInfo(followed);
      } finally {
        closeHandle(followed);
      }
    }
    return result;
  }

  function sameLoad(identity: SameIdentity): boolean {
    if (!identity.pathUnits) return true;
    const handle = BigInt(
      createFileW(utf16z(identity.pathUnits), 0, 0, null, 3, 0x02200000, 0n) as
        number | bigint,
    );
    if (handle === invalidHandle) return false;
    try {
      const data = Buffer.alloc(52);
      if (!getFileInformationByHandle(handle, data)) return false;
      identity.pathUnits = undefined;
      identity.volume = data.readUInt32LE(28);
      identity.indexHigh = data.readUInt32LE(44);
      identity.indexLow = data.readUInt32LE(48);
      return true;
    } finally {
      closeHandle(handle);
    }
  }

  function sameFile(left: string, right: string): boolean {
    const a = sameLstat(left);
    const b = sameLstat(right);
    if (!a || !b || !sameLoad(a) || !sameLoad(b)) return false;
    return (
      a.volume === b.volume &&
      a.indexHigh === b.indexHigh &&
      a.indexLow === b.indexLow
    );
  }

  function systemDirectory(): {
    directory: string;
    errorCode: number;
    errorMessage: string;
  } {
    let size = 260;
    for (;;) {
      const buffer = Buffer.alloc(size * 2);
      const count = Number(getSystemDirectoryW(buffer, size));
      if (count === 0) {
        const code = lastError();
        return {
          directory: "",
          errorCode: code,
          errorMessage: formatMessage(code),
        };
      }
      if (count >= size) {
        size = count + 1;
        continue;
      }
      return {
        directory: fromWindowsPathUnits(readUtf16Units(buffer, count)),
        errorCode: 0,
        errorMessage: "",
      };
    }
  }

  function isLocalFixedDrivePath(name: string): boolean {
    return localFixedDriveUnits(name) !== null;
  }

  function localFixedDriveUnits(name: string): number[] | null {
    if (!name || name.includes("\0")) return null;
    // Exclude NT (\??\) and device (\\.\) namespaces.
    if (name.startsWith("\\??\\") || /^[\\/]{2}\.[\\/]/.test(name)) return null;
    const rawUnits = windowsPathUnits(name);
    let normalizedUnits: number[];
    const extendedDrive = /^[\\/]{2}\?[\\/]([A-Za-z]):[\\/]/.exec(name);
    if (extendedDrive) {
      // Extended \\?\ paths bypass Win32 lexical normalization; keep any . / .. / / out-of-process.
      if (rawUnits.includes(47)) return null;
      const tail = fromWindowsPathUnits(rawUnits.slice(7));
      if (tail.split("\\").some((seg) => seg === "." || seg === ".."))
        return null;
      normalizedUnits = rawUnits.slice(4);
    } else if (/^[\\/]{2}/.test(name)) {
      // Exclude UNC shares (\\server\share, \\?\UNC\...) and other \\?\ devices.
      return null;
    } else {
      const resolved = fullPathFromUnits(rawUnits);
      if (resolved.errorCode !== 0 || resolved.units.length < 3) return null;
      normalizedUnits = resolved.units;
    }
    if (
      normalizedUnits.length < 3 ||
      normalizedUnits[1] !== 58 || // ':'
      normalizedUnits[2] !== 92 // '\'
    )
      return null;
    const code = normalizedUnits[0]!;
    if (!((code >= 65 && code <= 90) || (code >= 97 && code <= 122)))
      return null;
    const letter = String.fromCharCode(code);
    // GetDriveTypeW is a local mount-manager lookup: DRIVE_FIXED (3) and DRIVE_RAMDISK (6)
    // exclude mapped network drives (DRIVE_REMOTE = 4) and removable/optical media.
    const driveType =
      Number(getDriveTypeW(utf16z(windowsPathUnits(`${letter}:\\`)))) >>> 0;
    if (driveType !== 3 && driveType !== 6) return null;
    return normalizedUnits;
  }

  /**
   * Walks every ancestor directory top-down with GetFileAttributesW (which does not
   * follow a reparse point on its final component) so a symlink/junction ancestor
   * pointing to a remote share is detected before any deeper path is probed.
   */
  function hasOnlyLocalPlainAncestors(
    normalizedUnits: readonly number[],
    includeLeaf: boolean,
  ): boolean {
    const segments: number[][] = [];
    let start = 3; // after "X:\"
    for (let i = 3; i <= normalizedUnits.length; i++) {
      if (i === normalizedUnits.length || normalizedUnits[i] === 92) {
        if (i > start) segments.push(normalizedUnits.slice(start, i));
        start = i + 1;
      }
    }
    const limit = includeLeaf ? segments.length : segments.length - 1;
    if (limit <= 0) return true;
    const rootUnits = normalizedUnits.slice(0, 3); // X:\
    const longPrefix = [92, 92, 63, 92]; // \\?\
    let prefix = [...rootUnits];
    for (let i = 0; i < limit; i++) {
      if (i > 0) prefix.push(92);
      prefix.push(...segments[i]!);
      const probeUnits =
        !modernLongPaths && prefix.length >= 248
          ? [...longPrefix, ...prefix]
          : prefix;
      const attrs = Number(getFileAttributesW(utf16z(probeUnits))) >>> 0;
      if (attrs === 0xffffffff) {
        const err = lastError();
        // A missing ancestor cannot be a reparse point redirecting to a remote share.
        if (!includeLeaf && (err === 2 || err === 3)) return true;
        return false;
      }
      // Reject reparse points (symlinks/junctions/mount points), devices, or non-directory ancestors.
      if ((attrs & 0x440) !== 0) return false;
      if ((attrs & 0x10) === 0 && (i < segments.length - 1 || includeLeaf))
        return false;
    }
    return true;
  }

  function isSafeInProcessIoPath(name: string): boolean {
    const normalized = localFixedDriveUnits(name);
    if (!normalized) return false;
    if (isDosDeviceName(name)) return false;
    return hasOnlyLocalPlainAncestors(normalized, false);
  }

  function isLocalFixedPlainDirectory(name: string): boolean {
    const normalized = localFixedDriveUnits(name);
    if (!normalized) return false;
    return hasOnlyLocalPlainAncestors(normalized, true);
  }

  function executeProviderIo(
    preparedUnits: readonly number[],
    payload: Uint8Array | undefined,
    maxReadBytes: number,
    faults: ProviderIoFaults = {},
  ): ProviderIoResult {
    if (preparedUnits.includes(0)) {
      return {
        openCode: 0x20000027,
        ioCode: 0,
        closeCode: 0,
        data: Buffer.alloc(0),
      };
    }
    const preparedBuf = utf16z(preparedUnits);
    const isRead = payload === undefined;
    const flags = isRead ? 0x02000080 : 0x80;
    const access = isRead ? 0x80000000 : 0x40000000;
    const disposition = isRead ? 3 : 4;
    let openCode = 0;
    let ioCode = 0;
    let closeCode = 0;
    let data: Buffer = Buffer.alloc(0);

    const h = BigInt(
      createFileW(preparedBuf, access, 3, null, disposition, flags, 0n) as
        number | bigint,
    );
    const last = lastError();
    if (h === invalidHandle) {
      openCode = last;
      if (!isRead && last === 5) {
        const a = Number(getFileAttributesW(preparedBuf)) >>> 0;
        if (a !== 0xffffffff && (a & 0x10) !== 0) openCode = 0x2000002a;
      }
      return { openCode, ioCode, closeCode, data };
    }

    try {
      const kind = Number(getFileType(h)) >>> 0;
      const kindError = lastError();
      const modeBuf = Buffer.alloc(4);
      if (
        faults.console ||
        ((kind === 2 || (kind === 0 && kindError !== 0)) &&
          getConsoleMode(h, modeBuf))
      )
        openCode = 0xfffffffd;
      if (openCode === 0 && !isRead && last === 183) {
        const zero = Buffer.alloc(8);
        if (!setFileInformationByHandle(h, 6, zero, 8)) {
          const e = lastError();
          const truncateKind = Number(getFileType(h)) >>> 0;
          if (!(e === 87 && (truncateKind === 2 || truncateKind === 3)))
            openCode = e;
        }
      }
      if (openCode === 0 && faults.transportAfterOpen) process.exit(23);
      if (openCode === 0 && isRead && faults.read) {
        ioCode = faults.read;
      } else if (openCode === 0 && isRead) {
        const limit = maxReadBytes + 1;
        const chunks: Buffer[] = [];
        let total = 0;
        let chunkSize = 8192;
        const doneBuf = Buffer.alloc(4);
        while (total < limit) {
          const want = Math.min(chunkSize, limit - total);
          const buf = Buffer.allocUnsafe(want);
          if (!readFile(h, buf, want, doneBuf, null)) {
            const e = lastError();
            if (e === 38 || (e === 109 && Number(getFileType(h)) >>> 0 === 3))
              break;
            if (e === 1) {
              const infoBuf = Buffer.alloc(52);
              if (
                getFileInformationByHandle(h, infoBuf) &&
                (infoBuf.readUInt32LE(0) & 0x10) !== 0
              ) {
                ioCode = 0xfffffffe;
                break;
              }
            }
            ioCode = e;
            break;
          }
          const n = doneBuf.readUInt32LE(0);
          if (n === 0) break;
          chunks.push(n === buf.length ? buf : Buffer.from(buf.subarray(0, n)));
          total += n;
          if (chunkSize < 1048576) chunkSize = Math.min(1048576, chunkSize * 2);
        }
        data =
          chunks.length === 0
            ? Buffer.alloc(0)
            : chunks.length === 1
              ? chunks[0]!
              : Buffer.concat(chunks, total);
      } else if (openCode === 0 && !isRead && faults.write) {
        ioCode = faults.write;
      } else if (openCode === 0 && !isRead) {
        const doneBuf = Buffer.alloc(4);
        let offset = 0;
        while (offset < payload.byteLength) {
          let want = Math.min(1073741824, payload.byteLength - offset);
          if (faults.writeLimit) want = Math.min(want, faults.writeLimit);
          if (faults.zeroWrite) {
            ioCode = 0xffffffff;
            break;
          }
          const slice = Buffer.from(
            payload.buffer,
            payload.byteOffset + offset,
            want,
          );
          if (!writeFile(h, slice, want, doneBuf, null)) {
            ioCode = lastError();
            break;
          }
          const done = doneBuf.readUInt32LE(0);
          if (done === 0) {
            ioCode = 0xffffffff;
            break;
          }
          offset += done;
        }
      }
    } finally {
      if (!closeHandle(h)) closeCode = lastError();
      if (faults.close) closeCode = faults.close;
    }

    return { openCode, ioCode, closeCode, data };
  }

  function providerIo(
    name: string,
    payload: Uint8Array | undefined,
    maxReadBytes: number,
  ): ProviderIoResult | null {
    if (name.includes("\0")) {
      return {
        openCode: 0x20000027,
        ioCode: 0,
        closeCode: 0,
        data: Buffer.alloc(0),
      };
    }
    if (!isSafeInProcessIoPath(name)) return null;
    const preparedUnits = preparePathUnits(name);
    if (preparedUnits.includes(0)) {
      return {
        openCode: 0x20000027,
        ioCode: 0,
        closeCode: 0,
        data: Buffer.alloc(0),
      };
    }
    const preparedBuf = utf16z(preparedUnits);
    const probeAttrs = Number(getFileAttributesW(preparedBuf)) >>> 0;
    if (probeAttrs !== 0xffffffff) {
      // Reparse points (symlinks/junctions) or devices may point at blocking pipes.
      if ((probeAttrs & 0x440) !== 0) return null;
    } else {
      const probeErr = lastError();
      if (
        probeErr !== 2 &&
        probeErr !== 3 &&
        probeErr !== 5 &&
        probeErr !== 32 &&
        probeErr !== 123
      )
        return null;
      if (payload !== undefined && probeErr === 2) {
        const { dir } = splitWindowsUnits(preparedUnits);
        if (dir.length > 0) {
          const parentAttrs = Number(getFileAttributesW(utf16z(dir))) >>> 0;
          if (parentAttrs === 0xffffffff || (parentAttrs & 0x440) !== 0)
            return null;
        }
      }
    }

    return executeProviderIo(preparedUnits, payload, maxReadBytes);
  }

  function providerIoDirect(
    units: readonly number[],
    byteLength: number,
    absolute: boolean,
    payload: Uint8Array | undefined,
    maxReadBytes: number,
    faults?: ProviderIoFaults,
  ): ProviderIoResult {
    const preparedUnits = preparePathUnitsFromRaw(units, byteLength, absolute);
    return executeProviderIo(preparedUnits, payload, maxReadBytes, faults);
  }

  function assignSelfToKillOnCloseJob(): void {
    const job = BigInt(createJobObjectW(null, null) as number | bigint);
    if (job === 0n) throw new Error("cannot create native I/O job");
    const size = pointerSize === 8 ? 144 : 112;
    const limits = Buffer.alloc(size);
    // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE so terminating the worker kills descendants.
    limits.writeInt32LE(0x2000, 16);
    if (!setInformationJobObject(job, 9, limits, size)) {
      closeHandle(job);
      throw new Error("cannot configure native I/O job");
    }
    const self = BigInt(getCurrentProcess() as number | bigint);
    if (!assignProcessToJobObject(job, self)) {
      closeHandle(job);
      throw new Error("cannot own native I/O helper");
    }
  }

  function readProcessTimes(
    pids: readonly number[],
  ): Map<
    number,
    { creationTime: string; state: "live" } | "absent" | "unresolved"
  > {
    const readings = new Map<
      number,
      { creationTime: string; state: "live" } | "absent" | "unresolved"
    >();
    const creationBuf = Buffer.alloc(8);
    const exitBuf = Buffer.alloc(8);
    const kernelBuf = Buffer.alloc(8);
    const userBuf = Buffer.alloc(8);
    for (const pid of pids) {
      let hasSync = true;
      let handle = BigInt(openProcess(0x00101000, 0, pid) as number | bigint);
      if (handle === 0n) {
        const err = lastError();
        if (err === 87) {
          readings.set(pid, "absent");
          continue;
        }
        hasSync = false;
        handle = BigInt(openProcess(0x00001000, 0, pid) as number | bigint);
        if (handle === 0n) {
          readings.set(pid, lastError() === 87 ? "absent" : "unresolved");
          continue;
        }
      }
      try {
        if (hasSync && Number(waitForSingleObject(handle, 0)) >>> 0 === 0) {
          readings.set(pid, "absent");
          continue;
        }
        if (
          !getProcessTimes(handle, creationBuf, exitBuf, kernelBuf, userBuf)
        ) {
          readings.set(pid, "unresolved");
          continue;
        }
        if (exitBuf.readBigUInt64LE(0) !== 0n) {
          readings.set(pid, "absent");
          continue;
        }
        readings.set(pid, {
          creationTime: creationBuf.readBigUInt64LE(0).toString(),
          state: "live",
        });
      } finally {
        closeHandle(handle);
      }
    }
    return readings;
  }

  function currentDirectoryUnits(): number[] {
    let size = 300;
    for (;;) {
      const buf = Buffer.alloc(size * 2);
      const count = Number(getCurrentDirectoryW(size, buf));
      if (count === 0) throw new Error("cannot read native current directory");
      if (count < size) return readUtf16Units(buf, count);
      size = count + 1;
    }
  }

  function withCurrentDirectory<T>(cwd: string | undefined, fn: () => T): T {
    if (cwd === undefined) return fn();
    if (cwd.includes("\0"))
      throw Object.assign(new Error("invalid argument"), { code: "EINVAL" });
    const previous = currentDirectoryUnits();
    if (!setCurrentDirectoryW(utf16zPath(cwd)))
      throw new Error("cannot bind native current directory");
    try {
      return fn();
    } finally {
      setCurrentDirectoryW(utf16z(previous));
    }
  }

  return {
    pointerSize,
    invalidHandle,
    modernLongPaths,
    formatMessage,
    preparePathUnits,
    readFileInfo,
    readDir,
    publication,
    cleanRootPath,
    mkdir,
    isDosDeviceName,
    isLocalFixedDrivePath,
    isLocalFixedPlainDirectory,
    fullPath,
    lstat,
    sameFile,
    systemDirectory,
    providerIo,
    providerIoDirect,
    assignSelfToKillOnCloseJob,
    readProcessTimes,
    withCurrentDirectory,
  };
}

/** Load and cache in-process Win32 bindings for stateless filesystem/path queries. */
export function loadWindowsKoffi(systemRoot: string): WindowsKoffiBindings {
  const key = systemRoot.toLowerCase();
  let bindings = cachedByRoot.get(key);
  if (!bindings) {
    bindings = createBindings(systemRoot);
    cachedByRoot.set(key, bindings);
  }
  return bindings;
}
