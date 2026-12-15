import { createRequire } from "node:module";
import { win32 } from "node:path";
import { windowsPathUnits } from "../platform/fs-path.ts";
import {
  queryWindowsFullPaths,
  WindowsFullPathCapabilityError,
} from "../platform/windows-full-path.ts";
import { KOFFI_VERSION } from "../process/koffi-pin.ts";

type NativeCall = (...args: unknown[]) => number;
type WindowsKoffi = Pick<
  typeof import("koffi"),
  "address" | "offsetof" | "sizeof" | "struct"
> & {
  load(path: string): {
    func(
      convention: string,
      name: string,
      result: string,
      args: string[],
    ): NativeCall;
  };
};

interface Options {
  platform?: NodeJS.Platform;
  load?: () => WindowsKoffi;
  systemRoot?: string;
  queryFullPaths?: typeof queryWindowsFullPaths;
}

/** An owned Windows handle and its diagnostic-only path. */
export interface WindowsViewHandle {
  readonly handle: bigint;
  readonly path: string;
}

const require = createRequire(import.meta.url);
const synchronize = 0x100000;
const synchronousIO = 0x20;
const noFollowFile = 0x200000 | 0x40 | synchronousIO;
const openExisting = 1;
const createExclusive = 2;
const shareReadWrite = 3;
const shareDelete = 4;
const fileLinkInformation = 11;
const fileDispositionInformation = 13;

/** The host cannot provide a required rooted publication operation. */
export class RootedPublicationCapabilityError extends Error {
  constructor(reason: string) {
    super(`Windows rooted publication unavailable: ${reason}`);
    this.name = "RootedPublicationCapabilityError";
  }
}

function loadKoffi(): WindowsKoffi {
  const koffi: typeof import("koffi") = require("koffi");
  if (koffi.version !== KOFFI_VERSION)
    throw new Error("unexpected koffi version");
  return koffi;
}

function fileError(
  code: string,
  message: string,
  syscall: string,
  path: string,
) {
  return Object.assign(new Error(message), { code, syscall, path });
}

function statusError(status: number, syscall: string, path: string) {
  switch (status) {
    case 0xc0000034: // STATUS_OBJECT_NAME_NOT_FOUND
    case 0xc000003a: // STATUS_OBJECT_PATH_NOT_FOUND
      return fileError("ENOENT", "no such file or directory", syscall, path);
    case 0xc0000103: // STATUS_NOT_A_DIRECTORY
      return fileError("ENOTDIR", "not a directory", syscall, path);
    case 0xc0000035: // STATUS_OBJECT_NAME_COLLISION
      return fileError("EEXIST", "file exists", syscall, path);
    default: {
      const ntstatus = `0x${status.toString(16).padStart(8, "0")}`;
      return Object.assign(
        fileError(
          "EIO",
          `native operation failed (NTSTATUS ${ntstatus})`,
          syscall,
          path,
        ),
        { ntstatus },
      );
    }
  }
}

function invalidPath(syscall: string, path: string) {
  return fileError("EINVAL", "invalid argument", syscall, path);
}

function ntPath(path: string): string | undefined {
  if (/^[A-Za-z]:\\/.test(path)) return "\\??\\" + path;
  if (/^\\\\\?\\[A-Za-z]:\\/.test(path)) return "\\??\\" + path.slice(4);
  if (/^\\\\\?\\UNC\\[^\\]+\\[^\\]+(?:\\|$)/i.test(path))
    return "\\??\\UNC\\" + path.slice(8);
  if (/^\\\\[^\\.?][^\\]*\\[^\\]+(?:\\|$)/.test(path))
    return "\\??\\UNC\\" + path.slice(2);
}

function pathUnits(
  path: string,
  syscall: string,
  displayPath: string,
): number[] {
  if (path.includes("\0")) throw invalidPath(syscall, displayPath);
  const units = windowsPathUnits(path);
  // UNICODE_STRING stores byte counts in 16 bits, including the terminator.
  if (units.length === 0 || units.length > 32766)
    throw invalidPath(syscall, displayPath);
  return units;
}

function leafUnits(name: string, syscall: string): number[] {
  if (name === "." || name === ".." || /[\\/:]/.test(name))
    throw invalidPath(syscall, name);
  return pathUnits(name, syscall, name);
}

function writeUnits(destination: Buffer, units: readonly number[]) {
  for (const [index, code] of units.entries())
    destination.writeUInt16LE(code, index * 2);
}

function nativeLayout(koffi: WindowsKoffi) {
  const pointerSize = koffi.sizeof("void *");
  if (pointerSize !== 4 && pointerSize !== 8)
    throw new RootedPublicationCapabilityError("unsupported pointer size");

  const unicode = koffi.struct({
    length: "uint16_t",
    maximumLength: "uint16_t",
    buffer: "void *",
  });
  const attributes = koffi.struct({
    length: "uint32_t",
    root: "void *",
    name: "void *",
    attributes: "uint32_t",
    security: "void *",
    quality: "void *",
  });
  const io = koffi.struct({ status: "uintptr_t", information: "uintptr_t" });
  const link = koffi.struct({
    replace: "uint8_t",
    root: "void *",
    length: "uint32_t",
    name: "uint16_t",
  });
  const layouts = [
    {
      name: "UNICODE_STRING",
      type: unicode,
      size: pointerSize * 2,
      offsets: { buffer: pointerSize },
    },
    {
      name: "OBJECT_ATTRIBUTES",
      type: attributes,
      size: pointerSize * 6,
      offsets: {
        root: pointerSize,
        name: pointerSize * 2,
        attributes: pointerSize * 3,
      },
    },
    {
      name: "IO_STATUS_BLOCK",
      type: io,
      size: pointerSize * 2,
      offsets: { information: pointerSize },
    },
    {
      name: "FILE_LINK_INFORMATION",
      type: link,
      size: pointerSize * (pointerSize === 8 ? 3 : 4),
      offsets: {
        root: pointerSize,
        length: pointerSize * 2,
        name: pointerSize * 2 + 4,
      },
    },
  ];
  for (const { name, type, size, offsets } of layouts) {
    if (
      koffi.sizeof(type) !== size ||
      Object.entries(offsets).some(
        ([field, offset]) => koffi.offsetof(type, field) !== offset,
      )
    )
      throw new RootedPublicationCapabilityError(`incompatible ${name} layout`);
  }

  return {
    pointerSize,
    unicodeSize: koffi.sizeof(unicode),
    attributesSize: koffi.sizeof(attributes),
    ioSize: koffi.sizeof(io),
    linkNameOffset: koffi.offsetof(link, "name"),
    putPointer(buffer: Buffer, offset: number, value: bigint) {
      if (pointerSize === 8) buffer.writeBigUInt64LE(value, offset);
      else buffer.writeUInt32LE(Number(value), offset);
    },
    getPointer(buffer: Buffer, offset = 0): bigint {
      return pointerSize === 8
        ? buffer.readBigUInt64LE(offset)
        : BigInt(buffer.readUInt32LE(offset));
    },
  };
}

/** Resolve and bind rooted Windows file operations before any handle opens. */
export function loadRootedWindows({
  platform = process.platform,
  load = loadKoffi,
  systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT,
  queryFullPaths = queryWindowsFullPaths,
}: Options = {}) {
  if (platform !== "win32")
    throw new RootedPublicationCapabilityError(`unsupported ${platform}`);
  if (
    !systemRoot ||
    !win32.isAbsolute(systemRoot) ||
    !win32.parse(systemRoot).root.includes(":")
  )
    throw new RootedPublicationCapabilityError(
      "absolute SystemRoot is required",
    );

  let koffi: WindowsKoffi;
  let library: ReturnType<WindowsKoffi["load"]>;
  try {
    koffi = load();
    library = koffi.load(win32.join(systemRoot, "System32", "ntdll.dll"));
  } catch {
    throw new RootedPublicationCapabilityError(
      `koffi ${KOFFI_VERSION} or ntdll could not load`,
    );
  }
  const layout = nativeLayout(koffi);
  const { pointerSize, putPointer, getPointer } = layout;
  const pointer = "void *";
  const handle = "uintptr_t";
  const uint = "uint32_t";
  function bind(name: string, parameters: string[]) {
    try {
      return library.func("__stdcall", name, uint, parameters);
    } catch {
      throw new RootedPublicationCapabilityError(`missing ${name} export`);
    }
  }
  const ntCreateFile = bind("NtCreateFile", [
    pointer,
    uint,
    pointer,
    pointer,
    pointer,
    uint,
    uint,
    uint,
    uint,
    pointer,
    uint,
  ]);
  const ntSetInformation = bind("NtSetInformationFile", [
    handle,
    pointer,
    pointer,
    uint,
    uint,
  ]);
  const ntWriteFile = bind("NtWriteFile", [
    handle,
    handle,
    pointer,
    pointer,
    pointer,
    pointer,
    uint,
    pointer,
    pointer,
  ]);
  const ntClose = bind("NtClose", [handle]);

  function create(
    root: bigint,
    units: readonly number[],
    path: string,
    syscall: string,
    access: number,
    sharing: number,
    disposition: number,
    flags: number,
  ): WindowsViewHandle {
    const length = units.length * 2;
    // One backing store keeps both pointed-to buffers alive through NtCreateFile.
    const allocation = Buffer.alloc(
      layout.attributesSize + layout.unicodeSize + length + 2,
    );
    const attributes = allocation.subarray(0, layout.attributesSize);
    const unicode = allocation.subarray(
      layout.attributesSize,
      layout.attributesSize + layout.unicodeSize,
    );
    const name = allocation.subarray(
      layout.attributesSize + layout.unicodeSize,
    );
    writeUnits(name, units);
    unicode.writeUInt16LE(length, 0);
    unicode.writeUInt16LE(length + 2, 2);
    putPointer(unicode, pointerSize, koffi.address(name));
    attributes.writeUInt32LE(layout.attributesSize, 0);
    putPointer(attributes, pointerSize, root);
    putPointer(attributes, pointerSize * 2, koffi.address(unicode));
    attributes.writeUInt32LE(0x40, pointerSize * 3); // OBJ_CASE_INSENSITIVE, no OBJ_INHERIT.
    const opened = Buffer.alloc(pointerSize);
    const status = ntCreateFile(
      opened,
      access | synchronize,
      attributes,
      Buffer.alloc(layout.ioSize),
      null,
      0x80,
      sharing,
      disposition,
      flags,
      null,
      0,
    );
    if (status !== 0) throw statusError(status, syscall, path);
    return { handle: getPointer(opened), path };
  }

  function close(file: WindowsViewHandle) {
    const status = ntClose(file.handle);
    if (status !== 0) throw statusError(status, "close", file.path);
  }

  function changeAndClose(
    file: WindowsViewHandle,
    data: Buffer,
    kind: number,
    syscall: string,
  ): Error | undefined {
    let primary: unknown;
    let failed = false;
    try {
      const status = ntSetInformation(
        file.handle,
        Buffer.alloc(layout.ioSize),
        data,
        data.byteLength,
        kind,
      );
      if (status !== 0) throw statusError(status, syscall, file.path);
    } catch (cause) {
      failed = true;
      primary = cause;
    }
    try {
      close(file);
    } catch (cleanup) {
      if (failed)
        throw Object.assign(
          new AggregateError(
            [primary, cleanup],
            `${String(primary)}\n${String(cleanup)}`,
            { cause: primary },
          ),
          primary,
        );
      return cleanup instanceof Error ? cleanup : new Error(String(cleanup));
    }
    if (failed) throw primary;
  }

  return {
    openRootDir(path: string): WindowsViewHandle {
      if (path.includes("\0")) throw invalidPath("open", path);
      let resolved;
      try {
        [resolved] = queryFullPaths([path], { systemRoot });
      } catch (cause) {
        if (cause instanceof WindowsFullPathCapabilityError)
          throw new RootedPublicationCapabilityError(
            "native full-path resolver could not run",
          );
        throw cause;
      }
      if (!resolved)
        throw new RootedPublicationCapabilityError(
          "native full-path resolver returned no result",
        );
      if (resolved.errorCode !== 0) {
        const code =
          resolved.errorCode === 2 || resolved.errorCode === 3
            ? "ENOENT"
            : resolved.errorCode === 267
              ? "ENOTDIR"
              : resolved.errorCode === 123
                ? "EINVAL"
                : "EIO";
        throw Object.assign(
          fileError(code, resolved.errorMessage, "open", path),
          { nativeCode: resolved.errorCode },
        );
      }
      const absolute = ntPath(resolved.path);
      if (!absolute) throw invalidPath("open", path);
      return create(
        0n,
        pathUnits(absolute, "open", path),
        path,
        "open",
        1,
        shareReadWrite,
        openExisting,
        1 | synchronousIO,
      );
    },
    createCandidate(root: WindowsViewHandle, name: string): WindowsViewHandle {
      const file = create(
        root.handle,
        leafUnits(name, "openat"),
        name,
        "openat",
        2,
        shareReadWrite | shareDelete,
        createExclusive,
        noFollowFile,
      );
      const separator = /[\\/]$/.test(root.path) ? "" : "\\";
      return { handle: file.handle, path: root.path + separator + name };
    },
    writeAll(file: WindowsViewHandle, data: Uint8Array): number {
      let written = 0;
      const io = Buffer.alloc(layout.ioSize);
      while (written < data.byteLength) {
        const chunk = data.subarray(written, written + 0xffffffff);
        const status = ntWriteFile(
          file.handle,
          0n,
          null,
          null,
          io,
          chunk,
          chunk.byteLength,
          null,
          null,
        );
        if (status !== 0) throw statusError(status, "write", file.path);
        const count = getPointer(io, pointerSize);
        if (count > BigInt(chunk.byteLength))
          throw fileError(
            "EIO",
            "invalid native write count",
            "write",
            file.path,
          );
        if (count === 0n) break;
        written += Number(count);
      }
      return written;
    },
    closeFile: close,
    linkCandidate(
      root: WindowsViewHandle,
      candidate: string,
      destination: string,
    ): { cleanupError: Error } | undefined {
      const from = leafUnits(candidate, "linkat");
      const to = leafUnits(destination, "linkat");
      const length = to.length * 2;
      const paddedSize =
        Math.ceil((layout.linkNameOffset + length + 2) / pointerSize) *
        pointerSize;
      const information = Buffer.alloc(paddedSize);
      putPointer(information, pointerSize, root.handle);
      information.writeUInt32LE(length, pointerSize * 2);
      writeUnits(information.subarray(layout.linkNameOffset), to);
      const file = create(
        root.handle,
        from,
        candidate,
        "linkat",
        0x100,
        shareReadWrite | shareDelete,
        openExisting,
        noFollowFile,
      );
      const cleanupError = changeAndClose(
        file,
        information,
        fileLinkInformation,
        "linkat",
      );
      if (cleanupError) return { cleanupError };
    },
    removeAt(root: WindowsViewHandle, name: string): void {
      const file = create(
        root.handle,
        leafUnits(name, "unlinkat"),
        name,
        "unlinkat",
        0x10000,
        shareReadWrite | shareDelete,
        openExisting,
        noFollowFile,
      );
      const closeError = changeAndClose(
        file,
        Buffer.from([1]),
        fileDispositionInformation,
        "unlinkat",
      );
      if (closeError) throw closeError;
    },
    closeRoot: close,
  };
}

let operations: ReturnType<typeof loadRootedWindows> | undefined;
const native = () => (operations ??= loadRootedWindows());

export function openRootDir(path: string): WindowsViewHandle {
  return native().openRootDir(path);
}

export function createCandidate(
  root: WindowsViewHandle,
  name: string,
): WindowsViewHandle {
  return native().createCandidate(root, name);
}

export function writeAll(file: WindowsViewHandle, data: Uint8Array): number {
  return native().writeAll(file, data);
}

export function closeFile(file: WindowsViewHandle): void {
  native().closeFile(file);
}

export function linkCandidate(
  root: WindowsViewHandle,
  candidate: string,
  destination: string,
): { cleanupError: Error } | undefined {
  return native().linkCandidate(root, candidate, destination);
}

export function removeAt(root: WindowsViewHandle, name: string): void {
  native().removeAt(root, name);
}

export function closeRoot(root: WindowsViewHandle): void {
  native().closeRoot(root);
}
