import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { win32 } from "node:path";
import test from "node:test";
import { decodeByteString } from "../encoding/byte-string.ts";
import { fromWindowsPathUnits } from "../platform/fs-path.ts";
import {
  closeFile,
  closeRoot,
  createCandidate,
  linkCandidate,
  loadRootedWindows,
  openRootDir,
  removeAt,
  writeAll,
} from "./view-rooted-windows.ts";

const uses64BitPointers = process.arch === "arm64" || process.arch === "x64";
const rootOptions = { platform: "win32" as const, systemRoot: "C:\\Windows" };
const notWindows =
  process.platform !== "win32" && "requires Windows native handles";

function fixture(
  options: {
    rootPath?: string;
    resolveError?: number;
    missingExport?: string;
    badIoLayout?: boolean;
    setStatus?: number;
    closeStatus?: number;
  } = {},
) {
  // Real layout and pointer decoding with fake calls at the native ABI boundary.
  const koffi = requireKoffi();
  const opens: {
    root: bigint;
    units: number[];
    attributes: number;
    share: number;
    disposition: number;
    options: number;
  }[] = [];
  const sets: { kind: number; handle: bigint; data: Buffer; size: number }[] =
    [];
  const closed: bigint[] = [];
  const libraries: string[] = [];
  const resolutions: string[][] = [];
  let nextHandle = 17n;
  const operations = () =>
    loadRootedWindows({
      ...rootOptions,
      queryFullPaths(paths, { systemRoot } = {}) {
        assert.equal(systemRoot, rootOptions.systemRoot);
        resolutions.push([...paths]);
        return [
          {
            path: options.rootPath ?? "C:\\output",
            errorCode: options.resolveError ?? 0,
            errorMessage: options.resolveError ? "native resolver error" : "",
          },
        ];
      },
      load: () => ({
        ...koffi,
        sizeof(type: Parameters<typeof koffi.sizeof>[0]) {
          const size = koffi.sizeof(type);
          if (
            options.badIoLayout &&
            typeof type === "object" &&
            "members" in type &&
            type.members?.information
          )
            return size + 1;
          return size;
        },
        load(library: string) {
          libraries.push(library);
          return {
            func(_convention: string, name: string) {
              if (name === options.missingExport)
                throw new Error("loader included a private path");
              return (...args: unknown[]) => {
                switch (name) {
                  case "NtCreateFile": {
                    const [output, , attrs, io, , , share, disposition, flags] =
                      args as [
                        Buffer,
                        number,
                        Buffer,
                        Buffer,
                        null,
                        number,
                        number,
                        number,
                        number,
                      ];
                    assert.equal(output.byteLength, 8);
                    assert.equal(attrs.byteLength, 48);
                    assert.equal(io.byteLength, 16);
                    assert.equal(attrs.readUInt32LE(0), 48);
                    const unicode = Buffer.from(
                      koffi.view(attrs.readBigUInt64LE(16), 16),
                    );
                    const length = unicode.readUInt16LE(0);
                    const capacity = unicode.readUInt16LE(2);
                    assert.equal(capacity, length + 2);
                    const value = Buffer.from(
                      koffi.view(unicode.readBigUInt64LE(8), capacity),
                    );
                    assert.equal(value.readUInt16LE(length), 0);
                    opens.push({
                      root: attrs.readBigUInt64LE(8),
                      units: [
                        ...new Uint16Array(
                          value.buffer,
                          value.byteOffset,
                          length / 2,
                        ),
                      ],
                      attributes: attrs.readUInt32LE(24),
                      share,
                      disposition,
                      options: flags,
                    });
                    output.writeBigUInt64LE(nextHandle++);
                    return 0;
                  }
                  case "NtSetInformationFile": {
                    const [handle, io, data, size, kind] = args as [
                      bigint,
                      Buffer,
                      Buffer,
                      number,
                      number,
                    ];
                    assert.equal(io.byteLength, 16);
                    sets.push({ kind, handle, data: Buffer.from(data), size });
                    return options.setStatus ?? 0;
                  }
                  case "NtWriteFile": {
                    const [, , , , io, buffer, size] = args as [
                      bigint,
                      null,
                      null,
                      null,
                      Buffer,
                      Uint8Array,
                      number,
                    ];
                    assert.equal(io.byteLength, 16);
                    assert.equal(buffer.byteLength, size);
                    io.writeBigUInt64LE(BigInt(size), 8);
                    return 0;
                  }
                  case "NtClose": {
                    const [handle] = args as [bigint];
                    closed.push(handle);
                    return handle === 17n ? 0 : (options.closeStatus ?? 0);
                  }
                  default:
                    assert.fail(`unexpected native call ${name}`);
                }
              };
            },
          };
        },
      }),
    });
  return { operations, opens, sets, closed, libraries, resolutions };
}

function requireKoffi(): typeof import("koffi") {
  return createRequire(import.meta.url)("koffi");
}

const mockOptions = {
  skip: !uses64BitPointers && "test fixture describes the 64-bit native ABI",
};

test(
  "rooted windows publication: missing exports fail before opening any handle",
  mockOptions,
  () => {
    const calls = fixture({ missingExport: "NtSetInformationFile" });
    assert.throws(calls.operations, {
      name: "RootedPublicationCapabilityError",
      message: /NtSetInformationFile/,
    });
    assert.deepEqual(calls.opens, []);
    assert.deepEqual(calls.resolutions, []);
  },
);

test(
  "rooted windows publication: rejects an incompatible IO status layout before opening",
  mockOptions,
  () => {
    const calls = fixture({ badIoLayout: true });
    assert.throws(calls.operations, {
      name: "RootedPublicationCapabilityError",
      message: /incompatible IO_STATUS_BLOCK layout/,
    });
    assert.deepEqual(calls.opens, []);
    assert.deepEqual(calls.resolutions, []);
  },
);

test(
  "rooted windows publication: forwards rooted UTF-16 names and layout",
  mockOptions,
  () => {
    const lone = fromWindowsPathUnits([0xd800]);
    const calls = fixture({ rootPath: `\\\\?\\C:\\output${lone}` });
    const windows = calls.operations();
    const root = windows.openRootDir("output");
    const candidate = windows.createCandidate(root, `tmp${lone}`);
    assert.equal(windows.writeAll(candidate, Buffer.from("body")), 4);
    windows.closeFile(candidate);
    assert.equal(
      windows.linkCandidate(root, `tmp${lone}`, `view${lone}`),
      undefined,
    );
    windows.removeAt(root, `tmp${lone}`);
    windows.closeRoot(root);

    const [rootOpen, ...leaves] = calls.opens;
    assert.deepEqual(calls.libraries, ["C:\\Windows\\System32\\ntdll.dll"]);
    assert.deepEqual(calls.resolutions, [["output"]]);
    assert.deepEqual(
      rootOpen?.units,
      [..."\\??\\C:\\output"].map((c) => c.charCodeAt(0)).concat(0xd800),
    );
    assert.equal(rootOpen?.root, 0n);
    assert.equal(rootOpen?.share, 3);
    assert.equal((rootOpen?.options ?? 0) & 0x1, 0x1);
    assert.equal(leaves.length, 3);
    for (const open of leaves) {
      assert.equal(open.root, 17n);
      assert.equal(open.attributes & 2, 0);
      assert.deepEqual(open.units, [116, 109, 112, 0xd800]);
      assert.equal(open.options & 0x00200040, 0x00200040);
    }
    assert.deepEqual(
      leaves.map((entry) => entry.disposition),
      [2, 1, 1],
    );
    const [link, removal] = calls.sets;
    assert.ok(link && removal);
    assert.equal(link.kind, 11);
    assert.equal(link.size, link.data.length);
    assert.equal(link.size % 8, 0);
    assert.equal(link.data.readUInt8(0), 0);
    assert.equal(link.data.readBigUInt64LE(8), 17n);
    assert.equal(link.data.readUInt32LE(16), 10);
    assert.equal(link.data.readUInt16LE(28), 0xd800);
    assert.deepEqual(removal, {
      kind: 13,
      handle: 20n,
      data: Buffer.from([1]),
      size: 1,
    });
    assert.deepEqual(calls.closed, [18n, 19n, 20n, 17n]);
  },
);

test(
  "rooted windows publication: preserves extended UNC namespace",
  mockOptions,
  () => {
    const calls = fixture({ rootPath: "\\\\?\\UNC\\host\\share\\dir" });
    const windows = calls.operations();
    const root = windows.openRootDir("input");
    try {
      assert.equal(
        String.fromCharCode(...(calls.opens[0]?.units ?? [])),
        "\\??\\UNC\\host\\share\\dir",
      );
    } finally {
      windows.closeRoot(root);
    }
  },
);

test(
  "rooted windows publication: rejects path resolution errors before a native open",
  mockOptions,
  () => {
    const calls = fixture({ resolveError: 123 });
    const windows = calls.operations();
    assert.throws(() => windows.openRootDir("input"), {
      code: "EINVAL",
      syscall: "open",
      path: "input",
      nativeCode: 123,
    });
    assert.deepEqual(calls.opens, []);
    assert.throws(() => windows.openRootDir("in\0put"), { code: "EINVAL" });
    assert.deepEqual(calls.resolutions, [["input"]]);
  },
);

test(
  "rooted windows publication: commits the link before reporting close failure",
  mockOptions,
  () => {
    const calls = fixture({ closeStatus: 0xc0000008 });
    const windows = calls.operations();
    const root = windows.openRootDir("output");
    try {
      assert.deepEqual(
        windows.linkCandidate(root, "candidate", "view")?.cleanupError,
        Object.assign(
          new Error("native operation failed (NTSTATUS 0xc0000008)"),
          {
            code: "EIO",
            syscall: "close",
            path: "candidate",
            ntstatus: "0xc0000008",
          },
        ),
      );
      assert.equal(calls.sets.length, 1);
    } finally {
      windows.closeRoot(root);
    }
    assert.deepEqual(calls.closed, [18n, 17n]);
  },
);

test(
  "rooted windows publication: preserves link failure before internal close failure",
  mockOptions,
  () => {
    const calls = fixture({ setStatus: 0xc0000035, closeStatus: 0xc0000008 });
    const windows = calls.operations();
    const root = windows.openRootDir("output");
    try {
      assert.throws(
        () => windows.linkCandidate(root, "candidate", "view"),
        (error: unknown) => {
          assert.ok(error instanceof AggregateError);
          assert.equal(error.errors.length, 2);
          assert.equal(error.errors[0]?.code, "EEXIST");
          assert.equal(error.errors[1]?.syscall, "close");
          assert.equal(error.errors[1]?.ntstatus, "0xc0000008");
          return true;
        },
      );
    } finally {
      windows.closeRoot(root);
    }
    assert.deepEqual(calls.closed, [18n, 17n]);
  },
);

function exercisePublication(directory: string, candidate: string) {
  const root = openRootDir(directory);
  try {
    const file = createCandidate(root, candidate);
    try {
      assert.equal(writeAll(file, Buffer.from("viewer body")), 11);
      assert.throws(() => closeFile(createCandidate(root, candidate)), {
        code: "EEXIST",
      });
    } finally {
      closeFile(file);
    }
    assert.equal(linkCandidate(root, candidate, "view.html"), undefined);
    assert.throws(() => linkCandidate(root, candidate, "view.html"), {
      code: "EEXIST",
    });
    assert.equal(
      readFileSync(win32.join(directory, "view.html"), "utf8"),
      "viewer body",
    );
    removeAt(root, candidate);
    assert.deepEqual(readdirSync(directory), ["view.html"]);
  } finally {
    closeRoot(root);
  }
}

test(
  "rooted windows publication: exclusive drive publication and removal",
  { skip: notWindows },
  () => {
    const directory = mkdtempSync(
      win32.join(tmpdir(), "agentics-rooted-view-"),
    );
    try {
      exercisePublication(directory, "candidate.tmp");
      assert.throws(
        () => closeRoot(openRootDir(win32.join(directory, "missing"))),
        { code: "ENOENT" },
      );
      assert.throws(
        () => closeRoot(openRootDir(win32.join(directory, "view.html"))),
        { code: "ENOTDIR" },
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test(
  "rooted windows publication: an unpaired native UTF-16 unit round-trips",
  { skip: notWindows },
  () => {
    const directory = mkdtempSync(
      win32.join(tmpdir(), "agentics-rooted-view-"),
    );
    try {
      const name = fromWindowsPathUnits([0x66, 0xd800]);
      const root = openRootDir(directory);
      try {
        closeFile(createCandidate(root, name));
        assert.deepEqual(
          readdirSync(directory, { encoding: "buffer" }).map(decodeByteString),
          [name],
        );
        removeAt(root, name);
        assert.deepEqual(readdirSync(directory), []);
      } finally {
        closeRoot(root);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test(
  "rooted windows unc: publishes through an accessible administrative share",
  { skip: notWindows },
  (t) => {
    const directory = mkdtempSync(
      win32.join(tmpdir(), "agentics-rooted-view-"),
    );
    try {
      if (!/^[A-Za-z]:\\/.test(directory))
        return t.skip("temporary directory has no drive share");
      const unc = `\\\\localhost\\${directory[0]}$\\${directory.slice(3)}`;
      try {
        statSync(unc);
      } catch (cause) {
        const code = (cause as NodeJS.ErrnoException).code;
        if (
          code === "ENOENT" ||
          code === "EACCES" ||
          code === "EPERM" ||
          code === "UNKNOWN"
        )
          return t.skip(`administrative share inaccessible (${code})`);
        throw cause;
      }
      exercisePublication(unc, "candidate.tmp");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
