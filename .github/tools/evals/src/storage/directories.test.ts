import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {
  fixtureTempDir as tmpdir,
  probeRawNames,
} from "../platform/testing/fs-fixtures.ts";
import { test, type TestContext } from "node:test";
import { mkdirAll } from "./directories.ts";
import { FilesystemError, isNotExist } from "../platform/fs-error.ts";
import { WindowsLstatCapabilityError } from "../platform/windows-lstat.ts";
import { windowsMkdir } from "./windows-mkdir.ts";
import {
  withOwnedAclDeny,
  OwnedAclCapabilityError,
} from "../platform/testing/fs-fixtures.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import {
  backupSkipReason,
  operationFailure,
} from "../testing/windows-capability.ts";

test(
  "negative: POSIX raw path mkdir preserves distinct parent bytes and modes",
  {
    skip:
      process.platform === "win32" ? "POSIX filename byte semantics" : false,
  },
  async (t) => {
    const base = await scratch(t);
    const ts = path.join(base, "raw-ts");
    await fs.mkdir(ts);
    const names = [
      Buffer.from([0xfe]),
      Buffer.from([0xff]),
      Buffer.from([0xe2, 0x82]),
      Buffer.from("�"),
      Buffer.from("😀"),
    ].map((name) => Buffer.concat([name, Buffer.from("-dir/child")]));
    const capability = await probeRawNames(
      base,
      names.map((name) => name.subarray(0, name.indexOf(47))),
    );
    const expectedTree: { Name: string; Mode: number }[] = [];
    for (const [index, name] of names.entries()) {
      const parent = name.subarray(0, name.indexOf(47));
      const supported = capability[index]!.directory === "preserved";
      if (supported) {
        expectedTree.push(
          { Name: parent.toString("base64"), Mode: 0o755 },
          { Name: name.toString("base64"), Mode: 0o755 },
        );
      }
      await t.test(name.toString("hex"), async () => {
        if (!supported) {
          const expectedMessage = Buffer.concat([
            Buffer.from(`mkdir ${ts}/`),
            parent,
            Buffer.from(": illegal byte sequence"),
          ]);
          await assert.rejects(
            mkdirAll(ts + "/" + decodeByteString(name), 0o755),
            (error) => {
              assert.ok(error instanceof Error);
              assert.deepEqual(
                Buffer.from(encodeByteString(error.message)),
                expectedMessage,
              );
              assert.equal(isNotExist(error), false);
              return true;
            },
          );
          return;
        }
        await mkdirAll(ts + "/" + decodeByteString(name), 0o755);
        const info = await fs.stat(
          Buffer.concat([Buffer.from(ts + "/"), name]),
        );
        assert.equal(info.isDirectory(), true);
        assert.equal(info.mode & 0o777, 0o755);
      });
    }
    expectedTree.sort((a, b) =>
      Buffer.compare(
        Buffer.from(a.Name, "base64"),
        Buffer.from(b.Name, "base64"),
      ),
    );
    await t.test(
      "raw directory tree preserves distinct byte names without replacement aliases",
      async () => {
        const actual: { Name: string; Mode: number }[] = [];
        async function walk(relative: Buffer) {
          const directory = Buffer.concat([Buffer.from(ts + "/"), relative]);
          for (const name of (
            await fs.readdir(directory, { encoding: "buffer" })
          ).sort(Buffer.compare)) {
            const rel = relative.length
              ? Buffer.concat([relative, Buffer.from("/"), name])
              : name;
            const info = await fs.stat(
              Buffer.concat([Buffer.from(ts + "/"), rel]),
            );
            actual.push({
              Name: rel.toString("base64"),
              Mode: info.mode & 0o777,
            });
            if (info.isDirectory()) await walk(rel);
          }
        }
        await walk(Buffer.alloc(0));
        assert.deepEqual(actual, expectedTree);
      },
    );
  },
);

import { loadWindowsKoffi } from "../platform/windows-koffi.ts";

const metadata = {
  directory: false,
  symlink: false,
  operation: "",
  errorCode: 0,
  invalidArgument: false,
  errorMessage: "",
};
function nativeMock(
  t: TestContext,
  query: (request: { name: string; operation: string }) => object,
) {
  if (process.platform !== "win32") return;
  const root = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  assert.ok(root, "Windows SystemRoot is required");
  const native = loadWindowsKoffi(root);
  t.mock.method(
    native,
    "lstat",
    (name: string, operation: string) =>
      query({ name, operation }) as ReturnType<typeof native.lstat>,
  );
  t.mock.method(
    native,
    "mkdir",
    (name: string) =>
      query({ name, operation: "mkdir" }) as ReturnType<typeof native.mkdir>,
  );
}
function absent(operation: string) {
  return {
    ...metadata,
    operation,
    errorCode: 3,
    errorMessage: "The system cannot find the path specified.",
  };
}

test(
  "negative: Windows capability failures stop creation and retain failed Mkdir evidence",
  { skip: process.platform !== "win32" },
  async (t) => {
    const calls: string[] = [];
    let postFailure = false;
    nativeMock(t, ({ operation }) => {
      calls.push(operation);
      if (!postFailure) throw new Error("bridge unavailable");
      if (operation === "Stat") return absent(operation);
      if (operation === "mkdir")
        return { errorCode: 123, errorMessage: "native syntax" };
      throw new Error("postfailure unavailable");
    });
    await assert.rejects(mkdirAll("leaf", 0o755), WindowsLstatCapabilityError);
    assert.deepEqual(calls, ["Stat"]);
    calls.length = 0;
    postFailure = true;
    await assert.rejects(mkdirAll("leaf", 0o755), (error) => {
      assert.ok(error instanceof WindowsLstatCapabilityError);
      assert.ok(error.cause instanceof AggregateError);
      assert.ok(error.cause.errors[0] instanceof FilesystemError);
      assert.equal(error.cause.errors[0].detail, "native syntax");
      assert.equal(
        (error.cause.errors[0].cause as { nativeCode: number }).nativeCode,
        123,
      );
      return true;
    });
    assert.deepEqual(calls, ["Stat", "mkdir", "Lstat"]);
  },
);

async function scratch(t: TestContext) {
  const base = await fs.mkdtemp(path.join(tmpdir(), "agentics-directories-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  return base;
}

test(
  "negative: native denied-create fails with permission error without changing owned scratch contents",
  { skip: process.platform !== "win32" },
  async (t) => {
    const base = await scratch(t),
      parent = path.join(base, "deny-create");
    await fs.mkdir(parent);
    const resolvedBase = await fs.realpath(base),
      resolvedParent = await fs.realpath(parent);
    assert.equal(path.dirname(resolvedParent), resolvedBase);
    assert.equal(path.basename(resolvedParent), "deny-create");
    try {
      await withOwnedAclDeny(
        { name: resolvedParent, rights: "CreateDirectories" },
        async () => {
          // An elevated token with a backup privilege can create under the
          // deny. Probe the engine's own create on a separate name, and remove
          // what it made so the final listing is unchanged.
          const probeName = resolvedParent + "\\gate-probe";
          const probe = await operationFailure(() => windowsMkdir(probeName));
          if (probe === undefined) await fs.rmdir(probeName);
          const denied =
            probe?.error instanceof FilesystemError &&
            probe.error.kind === "permission" &&
            (probe.error.cause as { nativeCode?: number } | undefined)
              ?.nativeCode === 5;
          const target = resolvedParent + "\\child";
          const matches = (error: unknown) => {
            assert.ok(error instanceof FilesystemError);
            assert.equal(error.message, `mkdir ${target}: Access is denied.`);
            assert.equal(error.detail, "Access is denied.");
            assert.equal(error.kind, "permission");
            assert.equal((error.cause as { nativeCode: number }).nativeCode, 5);
            return true;
          };
          await t.test(
            "engine create is denied and leaves the scratch tree unchanged",
            {
              skip: backupSkipReason(
                denied,
                "the CreateDirectories deny for the engine's create",
              ),
            },
            async () => {
              assert.throws(() => windowsMkdir(target), matches);
              await assert.rejects(mkdirAll(target, 0o755), matches);
              assert.deepEqual(await fs.readdir(resolvedParent), []);
            },
          );
        },
      );
    } catch (error) {
      if (error instanceof OwnedAclCapabilityError) {
        t.skip("owned ACL setup unsupported: " + error.message);
        return;
      }
      throw error;
    }
  },
);

test(
  "negative: native CreateDirectory handles Unicode cwd and long raw spellings",
  { skip: process.platform !== "win32" },
  async (t) => {
    const base = await scratch(t),
      ts = path.join(base, "ts-😀");
    const long = "long/" + "a".repeat(140) + "/" + "b".repeat(140);
    await fs.mkdir(ts);
    await fs.mkdir(path.join(ts, "exists"));
    await fs.writeFile(path.join(ts, "file"), "sentinel");
    await fs.mkdir(path.join(ts, long), { recursive: true });
    const wtf8Name = decodeByteString(Buffer.from([0x77, 0xed, 0xa0, 0x80]));
    const cases: readonly {
      name: string;
      error: string;
      detail: string;
      code: number;
    }[] = [
      { name: "ordinary", error: "", detail: "", code: 0 },
      {
        name: "exists",
        error:
          "mkdir exists: Cannot create a file when that file already exists.",
        detail: "Cannot create a file when that file already exists.",
        code: 183,
      },
      {
        name: "file",
        error:
          "mkdir file: Cannot create a file when that file already exists.",
        detail: "Cannot create a file when that file already exists.",
        code: 183,
      },
      {
        name: "missing/child",
        error:
          "mkdir missing/child: The system cannot find the path specified.",
        detail: "The system cannot find the path specified.",
        code: 3,
      },
      {
        name: "bad<name",
        error:
          "mkdir bad<name: The filename, directory name, or volume label syntax is incorrect.",
        detail:
          "The filename, directory name, or volume label syntax is incorrect.",
        code: 123,
      },
      {
        name: "bad:name",
        error: "mkdir bad:name: The directory name is invalid.",
        detail: "The directory name is invalid.",
        code: 267,
      },
      {
        name: "bad\0name",
        error: "mkdir bad\0name: invalid argument",
        detail: "invalid argument",
        code: 536870951,
      },
      {
        name: "",
        error: "mkdir : The system cannot find the path specified.",
        detail: "The system cannot find the path specified.",
        code: 3,
      },
      { name: "./raw-dot", error: "", detail: "", code: 0 },
      { name: "trailing/", error: "", detail: "", code: 0 },
      { name: "trailing-dot.", error: "", detail: "", code: 0 },
      { name: "trailing-space ", error: "", detail: "", code: 0 },
      { name: "é-😀", error: "", detail: "", code: 0 },
      { name: wtf8Name, error: "", detail: "", code: 0 },
      { name: long + "/leaf", error: "", detail: "", code: 0 },
    ];
    const previous = process.cwd();
    process.chdir(ts);
    try {
      for (const row of cases) {
        if (row.error)
          assert.throws(
            () => windowsMkdir(row.name),
            (error) => {
              assert.ok(error instanceof FilesystemError);
              assert.equal(error.message, row.error);
              assert.equal(error.detail, row.detail);
              assert.equal(
                (error.cause as { nativeCode: number }).nativeCode,
                row.code,
              );
              return true;
            },
          );
        else windowsMkdir(row.name);
      }
    } finally {
      process.chdir(previous);
    }
    const created = (await fs.readdir(ts, { encoding: "buffer" }))
      .map((entry) => entry.toString("hex"))
      .sort();
    const expectedTop = [
      Buffer.from("exists"),
      Buffer.from("file"),
      Buffer.from("long"),
      Buffer.from("ordinary"),
      Buffer.from("raw-dot"),
      Buffer.from("trailing"),
      Buffer.from("trailing-dot"),
      Buffer.from("trailing-space"),
      Buffer.from("é-😀"),
      Buffer.from([0x77, 0xed, 0xa0, 0x80]),
    ]
      .map((entry) => entry.toString("hex"))
      .sort();
    assert.deepEqual(created, expectedTop);
    assert.equal(await fs.readFile(path.join(ts, "file"), "utf8"), "sentinel");
    assert.equal(
      (await fs.stat(path.join(ts, long, "leaf"))).isDirectory(),
      true,
    );
  },
);

test("negative: native mkdirAll errors, raw parent state, modes and aliases", async (t) => {
  const base = await scratch(t),
    ts = path.join(base, "ts");
  await fs.mkdir(ts);
  await fs.mkdir(path.join(ts, "existing"), { mode: 0o750 });
  await fs.writeFile(path.join(ts, "file"), Buffer.from([0, 255, 13, 10]));
  await fs.mkdir(path.join(ts, "sentinel"));
  await fs.writeFile(path.join(ts, "sentinel/_eval"), "renderer sentinel");
  let links = true;
  try {
    await fs.symlink("existing", path.join(ts, "dir-alias"), "dir");
    await fs.symlink("file", path.join(ts, "file-alias"), "file");
    await fs.symlink("absent", path.join(ts, "dangling"), "file");
  } catch (error) {
    if (
      process.platform === "win32" &&
      (error as NodeJS.ErrnoException).code === "EPERM"
    )
      links = false;
    else throw error;
  }
  const win = process.platform === "win32";
  const prefix = (rel: string) => ts + path.sep + rel;
  type MkdirRow = {
    Name: string;
    Error: string;
    Op: string;
    Path: string;
    Code: number;
    Missing: boolean;
  };
  const ok = (Name: string): MkdirRow => ({
    Name,
    Error: "",
    Op: "",
    Path: "",
    Code: 0,
    Missing: false,
  });
  const fail = (
    Name: string,
    target: string,
    detail: string,
    Code: number,
    Missing: boolean,
  ): MkdirRow => ({
    Name,
    Error: `mkdir ${target}: ${detail}`,
    Op: "mkdir",
    Path: target,
    Code,
    Missing,
  });
  const notDirDetail = win
    ? "The system cannot find the path specified."
    : "not a directory";
  const notDirCode = win ? 3 : 20;
  const rows: MkdirRow[] = [
    ok("new/a/b"),
    ok("existing"),
    fail("file", prefix("file"), notDirDetail, notDirCode, win),
    fail("file/child", prefix("file"), notDirDetail, notDirCode, win),
    fail(
      "missing/../file/child",
      prefix("missing/../file"),
      win ? "The system cannot find the path specified." : "file exists",
      win ? 3 : 17,
      win,
    ),
    ok("raw-dot/./child"),
    ok("trailing///"),
    fail(
      "sentinel/_eval/child",
      prefix("sentinel/_eval"),
      notDirDetail,
      notDirCode,
      win,
    ),
    ok("back\\slash/child"),
    fail(
      "",
      "",
      win
        ? "The system cannot find the path specified."
        : "no such file or directory",
      win ? 3 : 2,
      true,
    ),
  ];
  if (links) {
    rows.push(
      ok("dir-alias/child"),
      fail(
        "file-alias/child",
        prefix("file-alias"),
        notDirDetail,
        notDirCode,
        win,
      ),
      fail(
        "dangling/child",
        prefix("dangling"),
        win
          ? "Cannot create a file when that file already exists."
          : "file exists",
        win ? 183 : 17,
        false,
      ),
    );
  } else
    t.diagnostic(
      "native alias controls unavailable: Windows symlink creation denied",
    );
  for (const row of rows) {
    const name = row.Name ? ts + path.sep + row.Name : "";
    if (row.Error)
      await assert.rejects(mkdirAll(name, 0o711), (error: Error) => {
        assert.equal(error.message, row.Error);
        assert.ok(error instanceof FilesystemError);
        assert.equal(error.op, row.Op);
        assert.equal(error.path, row.Path);
        assert.equal(isNotExist(error), row.Missing);
        if (["file", "file/child", "sentinel/_eval/child"].includes(row.Name)) {
          assert.equal((error.cause as NodeJS.ErrnoException).errno, row.Code);
          assert.equal(row.Code, win ? 3 : 20);
        }
        return true;
      });
    else await mkdirAll(name, 0o711);
  }
  const expectedDirs = [
    "new/a/b",
    "raw-dot/child",
    "trailing",
    ...(win ? ["back/slash/child"] : ["back\\slash/child"]),
    ...(links ? ["existing/child"] : []),
  ];
  for (const rel of expectedDirs) {
    const info = await fs.stat(path.join(ts, rel));
    assert.equal(info.isDirectory(), true, rel);
    if (!win) assert.equal(info.mode & 0o777, 0o711, rel);
  }
  if (!win)
    assert.equal(
      (await fs.stat(path.join(ts, "existing"))).mode & 0o777,
      0o750,
    );
  assert.deepEqual(
    await fs.readFile(path.join(ts, "file")),
    Buffer.from([0, 255, 13, 10]),
  );
  assert.equal(
    await fs.readFile(path.join(ts, "sentinel/_eval"), "utf8"),
    "renderer sentinel",
  );
});

test("native volume vectors preserve raw parent recursion without namespace IO", async (t) => {
  const win = process.platform === "win32";
  const single = (Name: string) => ({ Name, Stat: [Name], Mkdir: [Name] });
  const rows: { Name: string; Stat: string[]; Mkdir: string[] }[] = [
    single(""),
    single("."),
    {
      Name: "plain/child",
      Stat: ["plain/child", "plain"],
      Mkdir: ["plain", "plain/child"],
    },
    {
      Name: "a//b/./c///",
      Stat: ["a//b/./c///", "a//b/.", "a//b", "a/"],
      Mkdir: ["a/", "a//b", "a//b/.", "a//b/./c///"],
    },
    {
      Name: "a/../b/child",
      Stat: ["a/../b/child", "a/../b", "a/..", "a"],
      Mkdir: ["a", "a/..", "a/../b", "a/../b/child"],
    },
    single("C:child"),
    single("C:\\child"),
    single("1:\\child"),
    win
      ? {
          Name: "é:\\child",
          Stat: ["é:\\child", "é:"],
          Mkdir: ["é:", "é:\\child"],
        }
      : single("é:\\child"),
    single("\\child"),
    single("\\\\host\\share\\child"),
    win
      ? single("//host/share/child")
      : {
          Name: "//host/share/child",
          Stat: ["//host/share/child", "//host/share", "//host", "/"],
          Mkdir: ["/", "//host", "//host/share", "//host/share/child"],
        },
    single("\\\\?\\C:\\child"),
    single("\\\\.\\UNC\\host\\share\\child"),
    single("\\??\\C:\\child"),
    single("\\\\?\\UNC\\host\\share\\child"),
    win
      ? {
          Name: "\\\\?\\UNC\\host\\..\\child",
          Stat: [
            "\\\\?\\UNC\\host\\..\\child",
            "\\\\?\\UNC\\host\\..",
            "\\\\?\\UNC\\host",
          ],
          Mkdir: [
            "\\\\?\\UNC\\host",
            "\\\\?\\UNC\\host\\..",
            "\\\\?\\UNC\\host\\..\\child",
          ],
        }
      : single("\\\\?\\UNC\\host\\..\\child"),
    win
      ? {
          Name: "\\\\..\\share\\child",
          Stat: ["\\\\..\\share\\child", "\\\\..\\share", "\\\\..", "\\"],
          Mkdir: ["\\", "\\\\..", "\\\\..\\share", "\\\\..\\share\\child"],
        }
      : single("\\\\..\\share\\child"),
    win
      ? {
          Name: "\\\\?\\C:\\\\nested\\child",
          Stat: [
            "\\\\?\\C:\\\\nested\\child",
            "\\\\?\\C:\\\\nested",
            "\\\\?\\C:\\",
          ],
          Mkdir: [
            "\\\\?\\C:\\",
            "\\\\?\\C:\\\\nested",
            "\\\\?\\C:\\\\nested\\child",
          ],
        }
      : single("\\\\?\\C:\\\\nested\\child"),
    single("\\\\?\\C:"),
    single("\\\\?"),
    single("\\??"),
    single("\\\\host\\share"),
    win
      ? {
          Name: "//host//share/child",
          Stat: ["//host//share/child", "//host//share"],
          Mkdir: ["//host//share", "//host//share/child"],
        }
      : {
          Name: "//host//share/child",
          Stat: ["//host//share/child", "//host//share", "//host/", "/"],
          Mkdir: ["/", "//host/", "//host//share", "//host//share/child"],
        },
  ];
  for (const row of rows)
    await t.test(row.Name || "empty", async (t) => {
      const stat: string[] = [],
        mkdir: string[] = [];
      nativeMock(t, ({ operation, name }) => {
        if (operation === "Stat") {
          stat.push(name);
          return absent(operation);
        }
        assert.equal(operation, "mkdir", "Lstat follows only a failed Mkdir");
        mkdir.push(name);
        return { errorCode: 0, errorMessage: "" };
      });
      t.mock.method(fs, "stat", async (name: string) => {
        stat.push(name);
        throw new Error("stat fails");
      });
      t.mock.method(fs, "mkdir", async (name: string) => {
        mkdir.push(name);
      });
      t.mock.method(fs, "lstat", async () => {
        assert.fail("Lstat follows only a failed Mkdir");
      });
      await mkdirAll(row.Name, 0o755);
      assert.deepEqual(stat, row.Stat);
      assert.deepEqual(mkdir, row.Mkdir);
    });
});

test("negative: mkdir ordering ignores Stat errors and preserves Mkdir cause over Lstat failure", async (t) => {
  const calls: string[] = [],
    statError = new Error("stat denial"),
    mkdirError = Object.assign(new Error("mkdir denied"), { code: "EACCES" }),
    lstatError = new Error("lstat denial");
  nativeMock(t, ({ operation, name }) => {
    if (operation === "Stat") {
      calls.push(`stat ${name}`);
      return name === "parent"
        ? { ...metadata, directory: true }
        : absent(operation);
    }
    if (operation === "mkdir") {
      calls.push(`mkdir ${name} 449`);
      return { errorCode: 5, errorMessage: "mkdir denied" };
    }
    calls.push(`lstat ${name}`);
    return absent(operation);
  });
  t.mock.method(fs, "stat", async (name: string) => {
    calls.push(`stat ${name}`);
    if (name === "parent") return { isDirectory: () => true };
    throw statError;
  });
  t.mock.method(
    fs,
    "mkdir",
    async (name: string, options: { mode: number }) => {
      calls.push(`mkdir ${name} ${options.mode}`);
      throw mkdirError;
    },
  );
  t.mock.method(fs, "lstat", async (name: string) => {
    calls.push(`lstat ${name}`);
    throw lstatError;
  });
  await assert.rejects(mkdirAll("parent/child", 0o701), (error: Error) => {
    assert.ok(error instanceof FilesystemError);
    if (process.platform === "win32") {
      assert.equal((error.cause as { nativeCode: number }).nativeCode, 5);
      assert.equal(error.detail, "mkdir denied");
    } else assert.equal(error.cause, mkdirError);
    assert.equal(error.op, "mkdir");
    assert.equal(error.path, "parent/child");
    return true;
  });
  assert.deepEqual(calls, [
    "stat parent/child",
    "stat parent",
    "mkdir parent/child 449",
    "lstat parent/child",
  ]);
});

test("failed Mkdir is suppressed only when Lstat reports a directory", async (t) => {
  let mkdir = 0,
    lstat = 0;
  nativeMock(t, ({ operation }) => {
    if (operation === "Stat") return absent(operation);
    if (operation === "mkdir") {
      mkdir++;
      return { errorCode: 183, errorMessage: "exists" };
    }
    lstat++;
    return { ...metadata, directory: true };
  });
  t.mock.method(fs, "stat", async () => {
    throw new Error("absent");
  });
  t.mock.method(fs, "mkdir", async () => {
    mkdir++;
    throw Object.assign(new Error("exists"), { code: "EEXIST" });
  });
  t.mock.method(fs, "lstat", async () => {
    lstat++;
    return { isDirectory: () => true };
  });
  await mkdirAll("leaf", 0o700);
  assert.equal(mkdir, 1);
  assert.equal(lstat, 1);
});

test("existing directory returns without touching its mode or ancestors", async (t) => {
  const calls: string[] = [];
  nativeMock(t, ({ operation, name }) => {
    assert.equal(
      operation,
      "Stat",
      "successful Stat must not use Mkdir or Lstat",
    );
    calls.push(name);
    return { ...metadata, directory: true };
  });
  t.mock.method(fs, "stat", async (name: string) => {
    calls.push(name);
    return { isDirectory: () => true };
  });
  t.mock.method(fs, "mkdir", async () =>
    assert.fail("existing directory must not be recreated"),
  );
  t.mock.method(fs, "lstat", async () =>
    assert.fail("successful Stat must not use Lstat"),
  );
  await mkdirAll("raw/../existing/", 0o700);
  assert.deepEqual(calls, ["raw/../existing/"]);
});

test(
  "negative: native Windows mkdir retains distinct CreateDirectory errors and unchanged input state",
  { skip: process.platform !== "win32" },
  async (t) => {
    const base = await scratch(t),
      ts = path.join(base, "native-ts");
    await fs.mkdir(ts);
    const rows: readonly {
      Name: string;
      Detail: string;
      Code: number;
      Missing: boolean;
      Permission: boolean;
      Succeeds?: boolean;
    }[] = [
      {
        Name: "bad<name",
        Detail:
          "The filename, directory name, or volume label syntax is incorrect.",
        Code: 123,
        Missing: false,
        Permission: false,
      },
      {
        Name: "bad|name",
        Detail:
          "The filename, directory name, or volume label syntax is incorrect.",
        Code: 123,
        Missing: false,
        Permission: false,
      },
      {
        Name: "bad:name",
        Detail: "The directory name is invalid.",
        Code: 267,
        Missing: false,
        Permission: false,
      },
      {
        Name: "bad\0name",
        Detail: "invalid argument",
        Code: 536870951,
        Missing: false,
        Permission: false,
      },
      {
        Name: "NUL",
        Detail: "The system cannot find the path specified.",
        Code: 3,
        Missing: true,
        Permission: false,
      },
      {
        Name: "sentinel",
        Detail: "The system cannot find the path specified.",
        Code: 3,
        Missing: true,
        Permission: false,
      },
      {
        Name: "",
        Detail: "The system cannot find the path specified.",
        Code: 3,
        Missing: true,
        Permission: false,
      },
      {
        Name: "existing",
        Detail: "",
        Code: 0,
        Missing: false,
        Permission: false,
        Succeeds: true,
      },
    ];
    for (const [index, row] of rows.entries())
      await t.test(
        row.Name ? JSON.stringify(row.Name) : "empty path",
        async () => {
          const caseRoot = path.join(ts, String(index));
          await fs.mkdir(caseRoot);
          await fs.mkdir(path.join(caseRoot, "existing"));
          await fs.writeFile(
            path.join(caseRoot, "sentinel"),
            Buffer.from([0, 255, 13, 10]),
          );
          const argument = row.Name ? caseRoot + path.sep + row.Name : "";
          try {
            if (row.Succeeds) await mkdirAll(argument, 0o755);
            else
              await assert.rejects(
                mkdirAll(argument, 0o755),
                (error: Error) => {
                  assert.equal(
                    error.message,
                    `mkdir ${argument}: ${row.Detail}`,
                  );
                  assert.ok(error instanceof FilesystemError);
                  assert.equal(error.op, "mkdir");
                  assert.equal(error.path, argument);
                  assert.equal(error.detail, row.Detail);
                  assert.equal(
                    error.kind,
                    row.Missing
                      ? "not-exist"
                      : row.Permission
                        ? "permission"
                        : "other",
                  );
                  assert.equal(isNotExist(error), row.Missing);
                  assert.ok(error.cause instanceof Error);
                  const cause = error.cause as Error & {
                    nativeCode?: number;
                    errno?: number;
                  };
                  assert.equal(cause.nativeCode ?? cause.errno, row.Code);
                  return true;
                },
              );
          } finally {
            assert.deepEqual((await fs.readdir(caseRoot)).sort(), [
              "existing",
              "sentinel",
            ]);
            assert.deepEqual(
              await fs.readFile(path.join(caseRoot, "sentinel")),
              Buffer.from([0, 255, 13, 10]),
            );
          }
        },
      );
  },
);
