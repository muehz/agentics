import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, readSync } from "node:fs";
import { createRequire } from "node:module";
import { join, parse, sep } from "node:path";
import { pinnedKoffiVersion } from "../platform/koffi-pin.ts";
import { resolveWindowsSystemRoot } from "../platform/windows-koffi.ts";
import { readBounded, type OpenedFile } from "../storage/read.ts";
import {
  type HookProfile,
  verifyHookProfile,
  HOOK_JSON_LIMIT,
  HOOK_BINARY_LIMIT,
} from "./hook-profile.ts";
import { pathWithin } from "./paths.ts";

interface HookInputOptions {
  env: NodeJS.ProcessEnv;
  hostRepoRoot?: string;
  exportedSourceRoot?: string;
  protectedRoots: readonly string[];
}

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("invalid workspace hook input");
}

// The underlying native failures may include paths and other operator inputs.
function checked<T>(category: string, read: () => T): T {
  try {
    return read();
  } catch {
    throw new Error("invalid workspace hook " + category);
  }
}

function operator(env: NodeJS.ProcessEnv, name: string) {
  const keys = Object.keys(env).filter(
    (k) => (process.platform === "win32" ? k.toUpperCase() : k) === name,
  );
  check(keys.length <= 1);
  return keys.length ? env[keys[0]!] : undefined;
}

type Koffi = typeof import("koffi");
interface InputFile extends OpenedFile {
  stat(): { id: string; size: bigint; modified: bigint };
}
interface Directory {
  id: string;
  child(name: string, last: boolean): Directory;
  file(name: string): InputFile;
  close(): void;
}

const require = createRequire(import.meta.url);

interface DarwinBindings {
  readonly openat: (dirfd: number, path: string, flags: number) => number;
  readonly statfs: (fd: number, buf: Buffer) => number;
  readonly getattr: (
    fd: number,
    attrList: Uint32Array,
    attrBuf: Buffer,
    attrBufSize: number,
    options: number,
  ) => number;
  // Reused only inside synchronous inspect()/stat() calls (never exposed to callers).
  readonly statfsBuf: Buffer;
  readonly agxAttrs: Uint32Array;
  readonly agxAccessBuf: Buffer;
}

let koffiMemo: Koffi | undefined;
let darwinBindingsMemo: DarwinBindings | undefined;

function loadKoffi(): Koffi {
  if (!koffiMemo) {
    const k: Koffi = require("koffi");
    check(k.version === pinnedKoffiVersion());
    koffiMemo = k;
  }
  return koffiMemo;
}

function loadDarwinBindings(): DarwinBindings {
  check(process.platform === "darwin");
  if (!darwinBindingsMemo) {
    const k = loadKoffi();
    const libc = k.load("/usr/lib/libSystem.B.dylib");
    darwinBindingsMemo = {
      openat: libc.func("int openat(int, const char *, int, ...)"),
      statfs: libc.func("int fstatfs(int, void *)"),
      getattr: libc.func(
        "int fgetattrlist(int, void *, void *, size_t, unsigned long)",
      ),
      statfsBuf: Buffer.alloc(4096),
      // ATTR_BIT_MAP_COUNT = 5, ATTR_CMN_USERACCESS = 0x00200000.
      agxAttrs: new Uint32Array([5, 0x00200000, 0, 0, 0, 0]),
      agxAccessBuf: Buffer.alloc(8),
    };
  }
  return darwinBindingsMemo;
}

function windowsVolume(k: Koffi, drive: string) {
  const system = resolveWindowsSystemRoot();
  check(system && k.sizeof("void *") === 8);
  const kernel = k.load(join(system, "System32", "kernel32.dll"));
  const nt = k.load(join(system, "System32", "ntdll.dll"));
  const query = kernel.func(
    "uint32_t QueryDosDeviceW(const char16_t *, void *, uint32_t)",
  );
  const info = kernel.func("int GetFileInformationByHandle(uintptr_t, void *)");
  const fileType = kernel.func("uint32_t GetFileType(uintptr_t)");
  const close = kernel.func("int CloseHandle(uintptr_t)");
  const read = kernel.func(
    "int ReadFile(uintptr_t, void *, uint32_t, void *, void *)",
  );
  const create = nt.func(
    "uint32_t NtCreateFile(void *, uint32_t, void *, void *, void *, uint32_t, uint32_t, uint32_t, uint32_t, void *, uint32_t)",
  );

  // Resolve only the drive letter. Anchor to the actual local volume, excluding
  // mapped drives, SUBST directories and arbitrary device namespaces.
  const device = Buffer.alloc(2048);
  check(query(drive.slice(0, 2), device, device.length / 2));
  const volume = device.toString("utf16le").split("\0")[0]!;
  check(/^\\Device\\HarddiskVolume\d+$/i.test(volume));

  function open(parent: bigint, name: string, access: number, flags: number) {
    // x64 OBJECT_ATTRIBUTES and UNICODE_STRING share one backing store so the
    // two interior pointers remain live through the synchronous NT call.
    const length = name.length * 2;
    check(length <= 65532);
    const attributes = Buffer.alloc(64 + length + 2);
    attributes.writeUInt32LE(48);
    attributes.writeBigUInt64LE(parent, 8);
    attributes.writeBigUInt64LE(k.address(attributes.subarray(48)), 16);
    attributes.writeUInt32LE(0x40, 24); // OBJ_CASE_INSENSITIVE
    attributes.writeUInt16LE(length, 48);
    attributes.writeUInt16LE(length + 2, 50);
    attributes.writeBigUInt64LE(k.address(attributes.subarray(64)), 56);
    attributes.write(name, 64, "utf16le");
    const out = Buffer.alloc(8);
    // FILE_OPEN_REPARSE_POINT on every component. Deny delete sharing.
    check(
      create(
        out,
        access,
        attributes,
        Buffer.alloc(16),
        null,
        0,
        flags === 1 ? 3 : 1,
        1,
        0x200000 | flags,
        null,
        0,
      ) === 0,
    );
    return out.readBigUInt64LE();
  }
  function inspect(handle: bigint, directory: boolean) {
    const data = Buffer.alloc(52);
    check(fileType(handle) === 1 && info(handle, data));
    // BY_HANDLE_FILE_INFORMATION. Exclude devices and all reparse tags.
    check((data.readUInt32LE() & 0x450) === (directory ? 0x10 : 0));
    const index = data.readBigUInt64LE(44);
    check(index !== 0n);
    const id = data.readUInt32LE(28) + "-" + index;
    return { id, data };
  }
  function file(parent: bigint, name: string): InputFile {
    // Request FILE_EXECUTE on the image itself. Require synchronous regular file reads.
    const handle = open(
      parent,
      name,
      0x100081 | (name === "agx.exe" ? 0x20 : 0),
      0x60,
    );
    return {
      stat() {
        const { id, data } = inspect(handle, false);
        check(data.readUInt32LE(40) === 1);
        const size =
          (BigInt(data.readUInt32LE(32)) << 32n) +
          BigInt(data.readUInt32LE(36));
        return { id, size, modified: data.readBigUInt64LE(20) };
      },
      async read(buffer, offset, length) {
        const count = Buffer.alloc(4);
        check(read(handle, buffer.subarray(offset), length, count, null));
        return { bytesRead: count.readUInt32LE() };
      },
      async close() {
        check(close(handle));
      },
    };
  }
  function directory(parent: bigint, name: string, last = false): Directory {
    const handle = open(parent, name, last ? 0x81 : 0x80, 1);
    try {
      const { id } = inspect(handle, true);
      return {
        id,
        child: (part, last) => directory(handle, part, last),
        file: (name) => file(handle, name),
        close: () => check(close(handle)),
      };
    } catch (e) {
      close(handle);
      throw e;
    }
  }
  return directory(0n, volume + "\\");
}

function darwinVolume() {
  const { openat, statfs, getattr, statfsBuf, agxAttrs, agxAccessBuf } =
    loadDarwinBindings();
  function inspect(fd: number) {
    const st = fstatSync(fd, { bigint: true });
    // Clear f_flags before the synchronous fstatfs call so stale bits cannot persist.
    statfsBuf.writeUInt32LE(0, 64);
    // Darwin arm64 statfs.f_flags at offset 64, MNT_LOCAL.
    check(st.ino !== 0n && statfs(fd, statfsBuf) === 0);
    const flags = statfsBuf.readUInt32LE(64);
    check(flags & 0x1000);
    if (st.isFile()) check(!(flags & 4)); // MNT_NOEXEC
    return st;
  }
  function file(parent: number, name: string): InputFile {
    const fd = openat(
      parent,
      name,
      constants.O_NOFOLLOW | constants.O_NONBLOCK | 0x1000000,
    );
    check(fd >= 0);
    return {
      stat() {
        const st = inspect(fd);
        check(st.isFile() && st.nlink === 1n);
        if (name === "agx") {
          // ATTR_CMN_USERACCESS reports effective access to this open file.
          agxAccessBuf.fill(0);
          check(
            st.mode & 0o111n &&
              getattr(fd, agxAttrs, agxAccessBuf, agxAccessBuf.length, 0) ===
                0 &&
              agxAccessBuf.readUInt32LE() === 8 &&
              agxAccessBuf.readUInt32LE(4) & constants.X_OK,
          );
        }
        return {
          id: st.dev + "-" + st.ino,
          size: st.size,
          modified: st.mtimeNs,
        };
      },
      async read(buffer, offset, length) {
        return { bytesRead: readSync(fd, buffer, offset, length, null) };
      },
      async close() {
        closeSync(fd);
      },
    };
  }
  function directory(parent: number, name: string): Directory {
    const fd = openat(
      parent,
      name,
      constants.O_NOFOLLOW | constants.O_DIRECTORY | 0x1000000,
    );
    check(fd >= 0);
    try {
      const st = inspect(fd);
      check(st.isDirectory());
      return {
        id: st.dev + "-" + st.ino,
        child: (part) => directory(fd, part),
        file: (name) => file(fd, name),
        close: () => closeSync(fd),
      };
    } catch (e) {
      closeSync(fd);
      throw e;
    }
  }
  return directory(-2, "/"); // AT_FDCWD
}

function openDirectory(raw: string) {
  const windows = process.platform === "win32";
  const path = windows ? raw.replaceAll("/", "\\") : raw;
  check(windows ? /^[A-Za-z]:\\/.test(path) : /^\/(?!\/)/.test(path));
  const volume = parse(path).root;
  const parts = path.slice(volume.length).split(sep);
  if (!parts.at(-1)) parts.pop();
  for (const name of parts)
    check(
      name &&
        name !== "." &&
        name !== ".." &&
        !/[:\0\ud800-\udfff]/u.test(name) &&
        (!windows || !/[. ]$/.test(name)),
    );
  let dir = windows ? windowsVolume(loadKoffi(), volume) : darwinVolume();
  try {
    const ancestors = [dir.id];
    for (const [i, part] of parts.entries()) {
      const parent = dir;
      dir = parent.child(part, i === parts.length - 1);
      parent.close();
      ancestors.push(dir.id);
    }
    return {
      dir,
      location: { path: join(volume, ...parts), id: dir.id, ancestors },
    };
  } catch (e) {
    dir.close();
    throw e;
  }
}

function identity(path: string) {
  const { dir, location } = openDirectory(path);
  dir.close();
  return location;
}

type Location = ReturnType<typeof identity>;

function separate(root: Location, other: Location) {
  check(
    !root.ancestors.includes(other.id) && !other.ancestors.includes(root.id),
  );
  const a = root.path.normalize().toLowerCase(),
    b = other.path.normalize().toLowerCase();
  check(!pathWithin(a, b) && !pathWithin(b, a));
}

async function readInput(
  dir: Directory,
  name: string,
  category: string,
  limit: number,
) {
  try {
    const file = dir.file(name);
    try {
      const before = file.stat();
      check(before.size > 0n && before.size <= limit);
      const bytes = await readBounded(file, Number(before.size));
      const after = file.stat();
      check(
        before.id === after.id &&
          before.modified === after.modified &&
          before.size === after.size &&
          after.size === BigInt(bytes.length),
      );
      return bytes.buffer.byteLength === bytes.length
        ? bytes
        : privateCopy(bytes);
    } finally {
      await file.close();
    }
  } catch {
    throw new Error("invalid workspace hook " + category);
  }
}

// Buffer.from may expose unrelated small buffers through its pooled ArrayBuffer.
function privateCopy(bytes: Buffer) {
  const copy = Buffer.alloc(bytes.length);
  bytes.copy(copy);
  return copy;
}

function checkPE(image: Buffer) {
  check(image.readUInt16LE() === 0x5a4d);
  const pe = image.readUInt32LE(0x3c);
  check(
    pe >= 64 &&
      image.readUInt32LE(pe) === 0x4550 &&
      image.readUInt16LE(pe + 4) === 0x8664,
  );
  const count = image.readUInt16LE(pe + 6);
  const optional = image.readUInt16LE(pe + 20);
  const flags = image.readUInt16LE(pe + 22);
  const table = pe + 24 + optional;
  // IMAGE_FILE_EXECUTABLE_IMAGE, not a DLL. Require PE32+ and a mapped
  // entry point in an executable section backed by bytes from this image.
  check(
    (flags & 0x2002) === 2 &&
      optional >= 112 &&
      image.readUInt16LE(pe + 24) === 0x20b,
  );
  check(count > 0 && count <= 96 && table + count * 40 <= image.length);
  const subsystem = image.readUInt16LE(pe + 24 + 68);
  check(subsystem === 2 || subsystem === 3); // Windows GUI or console
  const entry = image.readUInt32LE(pe + 40);
  let executable = false;
  for (let i = 0; i < count; i++) {
    const section = table + 40 * i;
    const offset = entry - image.readUInt32LE(section + 12);
    const size = image.readUInt32LE(section + 16);
    check(image.readUInt32LE(section + 20) + size <= image.length);
    if (
      offset >= 0 &&
      offset < size &&
      image.readUInt32LE(section + 36) & 0x20000000
    )
      executable = true;
  }
  check(entry && executable);
}

function checkMachO(image: Buffer) {
  // Thin little-endian 64-bit arm64 MH_EXECUTE.
  check(
    image.readUInt32LE() === 0xfeedfacf &&
      image.readUInt32LE(4) === 0x0100000c &&
      image.readUInt32LE(12) === 2,
  );
  const count = image.readUInt32LE(16);
  const end = 32 + image.readUInt32LE(20);
  check(end <= image.length);
  let macTarget = false;
  let cursor = 32,
    executable = false,
    entry = false;
  for (let i = 0; i < count; i++) {
    const command = image.readUInt32LE(cursor);
    const size = image.readUInt32LE(cursor + 4);
    check(size >= 8 && size % 8 === 0 && cursor + size <= end);
    if (command === 0x32) {
      // LC_BUILD_VERSION, PLATFORM_MACOS
      check(
        !macTarget &&
          size >= 24 &&
          image.readUInt32LE(cursor + 8) === 1 &&
          image.readUInt32LE(cursor + 12) > 0 &&
          size === 24 + 8 * image.readUInt32LE(cursor + 20),
      );
      macTarget = true;
    } else if (command === 0x24) {
      // LC_VERSION_MIN_MACOSX
      check(!macTarget && size === 16 && image.readUInt32LE(cursor + 8) > 0);
      macTarget = true;
    } else {
      // Reject competing legacy iOS, tvOS or watchOS constraints too.
      check(command !== 0x25 && command !== 0x2f && command !== 0x30);
    }
    if (command === 0x19) {
      // LC_SEGMENT_64
      check(size >= 72);
      const length = image.readBigUInt64LE(cursor + 48);
      check(image.readBigUInt64LE(cursor + 40) + length <= image.length);
      if (length && image.readUInt32LE(cursor + 60) & 4) executable = true;
    }
    if (
      (command === 0x80000028 &&
        size === 24 &&
        image.readBigUInt64LE(cursor + 8) < image.length) ||
      (command === 5 && size >= 288)
    )
      entry = true; // LC_MAIN or LC_UNIXTHREAD
    cursor += size;
  }
  check(cursor === end && executable && entry && macTarget);
}

/** Format validation is separate from host admission and digest verification. */
export function verifyHookImage(
  platform: HookProfile["platform"],
  binary: Buffer,
) {
  checked("binary", () => {
    if (platform === "win32") checkPE(binary);
    else {
      check(platform === "darwin");
      checkMachO(binary);
    }
  });
}

export interface HookInputs {
  readonly sourceRoot: string;
  readonly profile: HookProfile;
  copyBytes(): { binary: Buffer; config: Buffer; review: Buffer };
  assertSeparate(...roots: string[]): void;
}

/** Call only for an opted-in packet. Supply all existing packet, fixture,
 * working and output directories as protectedRoots. Check newly generated
 * attempt directories with assertSeparate before installing any bytes. */
export async function loadHookInputs({
  env,
  hostRepoRoot,
  exportedSourceRoot,
  protectedRoots,
}: HookInputOptions): Promise<HookInputs> {
  const sources = checked("source root", () => {
    const supplied = operator(env, "AGENTICS_EVAL_WORKSPACE_SOURCE_ROOT");
    const sourceRoot = hostRepoRoot ?? supplied;
    check(sourceRoot);
    check(
      (process.platform === "win32" && process.arch === "x64") ||
        (process.platform === "darwin" && process.arch === "arm64"),
    );
    const source = identity(sourceRoot);
    if (hostRepoRoot && supplied !== undefined)
      check(identity(supplied).id === source.id);
    return {
      source,
      exported:
        exportedSourceRoot !== undefined
          ? identity(exportedSourceRoot)
          : undefined,
    };
  });
  const { dir, location } = checked("root", () => {
    const root = operator(env, "AGENTICS_EVAL_WORKSPACE_HOOK_ROOT");
    check(root);
    return openDirectory(root);
  });
  function assertSeparate(...paths: string[]) {
    checked("root", () => {
      for (const path of paths) separate(location, identity(path));
    });
  }
  try {
    checked("root", () => {
      separate(location, sources.source);
      if (sources.exported) separate(location, sources.exported);
    });
    assertSeparate(...protectedRoots);
    const configSha256 = checked("configuration", () => {
      const pin = operator(env, "AGENTICS_EVAL_WORKSPACE_HOOK_SHA256");
      check(pin && /^[a-f0-9]{64}$/.test(pin));
      return pin;
    });
    const config = await readInput(
      dir,
      "hook.json",
      "configuration",
      HOOK_JSON_LIMIT,
    );
    if (createHash("sha256").update(config).digest("hex") !== configSha256)
      throw new Error("invalid workspace hook configuration");
    const review = await readInput(
      dir,
      "review.json",
      "review",
      HOOK_JSON_LIMIT,
    );
    const name = process.platform === "win32" ? "agx.exe" : "agx";
    const binary = await readInput(dir, name, "binary", HOOK_BINARY_LIMIT);
    const profile = verifyHookProfile({ config, configSha256, review, binary });
    verifyHookImage(profile.platform, binary);
    return Object.freeze({
      sourceRoot: sources.source.path,
      profile,
      assertSeparate,
      copyBytes: () => ({
        config: privateCopy(config),
        review: privateCopy(review),
        binary: privateCopy(binary),
      }),
    });
  } finally {
    checked("root", dir.close);
  }
}
