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
import { expectedJson } from "../testing/binary-expectations.ts";
import {
  inputTree,
  jsonPaths,
  type TreeEntry,
} from "../encoding/vectors/fixture-inputs.ts";
import childProcess from "node:child_process";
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
    const go = path.join(base, "raw-go");
    const ts = path.join(base, "raw-ts");
    await fs.mkdir(go);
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
    const expected = await expectedJson<{
      Rows: { Name: string; Error: string | null; Missing: boolean }[];
      Tree: { Name: string; Mode: number }[];
    }>({
      base,
      id: "storage/directories-raw",
      input: {
        names: names.map((name) => name.toString("base64")),
        mode: 0o755,
        capability,
      },
      trees: { go: inputTree(go), ts: inputTree(ts) },
      controls: { umask: process.umask() },
      paths: { base64: ["Rows.*.Error"] },
    });
    for (const row of expected.Rows) {
      const name = Buffer.from(row.Name, "base64");
      await t.test(name.toString("hex"), async () => {
        if (row.Error !== null) {
          await assert.rejects(
            mkdirAll(ts + "/" + decodeByteString(name), 0o755),
            (error) => {
              assert.ok(error instanceof Error);
              assert.equal(
                error.message,
                decodeByteString(Buffer.from(row.Error!, "base64")).replace(
                  go,
                  ts,
                ),
              );
              assert.equal(isNotExist(error), row.Missing);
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
    await t.test(
      "raw directory tree matches Go without replacement aliases",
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
        assert.deepEqual(actual, expected.Tree);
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

type WithEffects<T> = { report: T; effects: { go: TreeEntry[] } };

test(
  "negative: native denied-create matches Go without changing owned scratch contents",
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
          // what it made so the input tree and the final listing are unchanged.
          const probeName = resolvedParent + "\\gate-probe";
          const probe = await operationFailure(() => windowsMkdir(probeName));
          if (probe === undefined) await fs.rmdir(probeName);
          const denied =
            probe?.error instanceof FilesystemError &&
            probe.error.kind === "permission" &&
            (probe.error.cause as { nativeCode?: number } | undefined)
              ?.nativeCode === 5;
          const target = resolvedParent + "\\child";
          const row = await expectedJson<{
            error: string;
            detail: string;
            code: number;
            permission: boolean;
          }>({
            base,
            id: "storage/directories-denied",
            input: jsonPaths({ text: ["target"] }).encode(
              { target },
              { case: base },
            ),
            trees: inputTree(resolvedParent),
            controls: { deny: "CreateDirectories", principal: "current" },
            paths: { text: ["error"] },
          });
          assert.equal(row.code, 5);
          assert.equal(row.permission, true);
          const matches = (error: unknown) => {
            assert.ok(error instanceof FilesystemError);
            assert.equal(error.message, row.error);
            assert.equal(error.detail, row.detail);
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
          t.diagnostic(`Go/native mkdir errno ${row.code}: ${row.detail}`);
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
  "negative: native CreateDirectory matches Go under Unicode cwd and long raw spellings",
  { skip: process.platform !== "win32" },
  async (t) => {
    const base = await scratch(t),
      go = path.join(base, "go-😀"),
      ts = path.join(base, "ts-😀");
    const long = "long/" + "a".repeat(140) + "/" + "b".repeat(140);
    for (const root of [go, ts]) {
      await fs.mkdir(root);
      await fs.mkdir(path.join(root, "exists"));
      await fs.writeFile(path.join(root, "file"), "sentinel");
      await fs.mkdir(path.join(root, long), { recursive: true });
    }
    const names = [
      "ordinary",
      "exists",
      "file",
      "missing/child",
      "bad<name",
      "bad:name",
      "bad\0name",
      "",
      "./raw-dot",
      "trailing/",
      "trailing-dot.",
      "trailing-space ",
      "é-😀",
      decodeByteString(Buffer.from([0x77, 0xed, 0xa0, 0x80])),
      long + "/leaf",
    ];
    const { report: rows, effects } = await expectedJson<
      WithEffects<{ error: string; detail: string; code: number }[]>
    >({
      base,
      id: "storage/directories-native-cwd",
      input: {
        names: names.map((name) =>
          Buffer.from(encodeByteString(name)).toString("base64"),
        ),
        mode: 0,
      },
      trees: { go: inputTree(go), ts: inputTree(ts) },
      outputTrees: { go: { path: go } },
      paths: { text: ["report.*.error"] },
    });
    const previous = process.cwd();
    process.chdir(ts);
    try {
      for (const [i, row] of rows.entries()) {
        const name = names[i]!;
        if (row.error)
          assert.throws(
            () => windowsMkdir(name),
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
        else windowsMkdir(name);
      }
    } finally {
      process.chdir(previous);
    }
    assert.deepEqual(inputTree(ts), effects.go);
    assert.equal(await fs.readFile(path.join(ts, "file"), "utf8"), "sentinel");
    assert.equal(
      (await fs.stat(path.join(ts, long, "leaf"))).isDirectory(),
      true,
    );
  },
);

test("negative: native Go mkdirAll errors, raw parent state, modes and aliases", async (t) => {
  const base = await scratch(t),
    go = path.join(base, "go"),
    ts = path.join(base, "ts");
  for (const root of [go, ts]) {
    await fs.mkdir(root);
    await fs.mkdir(path.join(root, "existing"), { mode: 0o750 });
    await fs.writeFile(path.join(root, "file"), Buffer.from([0, 255, 13, 10]));
    await fs.mkdir(path.join(root, "sentinel"));
    await fs.writeFile(path.join(root, "sentinel/_eval"), "renderer sentinel");
  }
  let links = true;
  try {
    for (const root of [go, ts]) {
      await fs.symlink("existing", path.join(root, "dir-alias"), "dir");
      await fs.symlink("file", path.join(root, "file-alias"), "file");
      await fs.symlink("absent", path.join(root, "dangling"), "file");
    }
  } catch (error) {
    if (
      process.platform === "win32" &&
      (error as NodeJS.ErrnoException).code === "EPERM"
    )
      links = false;
    else throw error;
  }
  const names = [
    "new/a/b",
    "existing",
    "file",
    "file/child",
    "missing/../file/child",
    "raw-dot/./child",
    "trailing///",
    "sentinel/_eval/child",
    "back\\slash/child",
    "",
  ];
  if (links)
    names.push("dir-alias/child", "file-alias/child", "dangling/child");
  else
    t.diagnostic(
      "native alias controls unavailable: Windows symlink creation denied",
    );
  const { report: rows, effects } = await expectedJson<
    WithEffects<
      {
        Name: string;
        Error: string;
        Op: string;
        Path: string;
        Code: number;
        Missing: boolean;
      }[]
    >
  >({
    base,
    id: "storage/directories-mkdir-all",
    input: { names, mode: 0o711, links },
    trees: jsonPaths({ base64: ["go.*.target", "ts.*.target"] }).encode(
      {
        go: inputTree(go, { modes: process.platform !== "win32" }),
        ts: inputTree(ts, { modes: process.platform !== "win32" }),
      },
      { case: base },
    ),
    controls: { umask: process.umask() },
    outputTrees: { go: { path: go, modes: process.platform !== "win32" } },
    paths: { text: ["report.*.Error", "report.*.Path"] },
  });
  assert.equal(rows.length, names.length);
  for (const row of rows) {
    const name = row.Name ? ts + path.sep + row.Name : "";
    if (row.Error)
      await assert.rejects(mkdirAll(name, 0o711), (error: Error) => {
        assert.equal(error.message, row.Error.replaceAll(go, ts));
        assert.ok(error instanceof FilesystemError);
        assert.equal(error.op, row.Op);
        assert.equal(error.path, row.Path.replaceAll(go, ts));
        assert.equal(isNotExist(error), row.Missing);
        if (["file", "file/child", "sentinel/_eval/child"].includes(row.Name)) {
          assert.equal((error.cause as NodeJS.ErrnoException).errno, row.Code);
          assert.equal(row.Code, process.platform === "win32" ? 3 : 20);
        }
        return true;
      });
    else await mkdirAll(name, 0o711);
  }
  assert.deepEqual(
    inputTree(ts, { modes: process.platform !== "win32" }),
    effects.go,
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

test("Go native volume vectors preserve raw parent recursion without namespace IO", async (t) => {
  const base = await scratch(t);
  const names = [
    "",
    ".",
    "plain/child",
    "a//b/./c///",
    "a/../b/child",
    "C:child",
    "C:\\child",
    "1:\\child",
    "é:\\child",
    "\\child",
    "\\\\host\\share\\child",
    "//host/share/child",
    "\\\\?\\C:\\child",
    "\\\\.\\UNC\\host\\share\\child",
    "\\??\\C:\\child",
    "\\\\?\\UNC\\host\\share\\child",
    "\\\\?\\UNC\\host\\..\\child",
    "\\\\..\\share\\child",
    "\\\\?\\C:\\\\nested\\child",
    "\\\\?\\C:",
    "\\\\?",
    "\\??",
    "\\\\host\\share",
    "//host//share/child",
  ];
  const rows = await expectedJson<
    { Name: string; Stat: string[]; Mkdir: string[] }[]
  >({
    base,
    id: "storage/directories-volume",
    input: { names },
    trees: [],
  });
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
      go = path.join(base, "native-go"),
      ts = path.join(base, "native-ts");
    for (const root of [go, ts]) {
      await fs.mkdir(root);
      await fs.mkdir(path.join(root, "existing"));
      await fs.writeFile(
        path.join(root, "sentinel"),
        Buffer.from([0, 255, 13, 10]),
      );
    }
    const names = [
      "bad<name",
      "bad|name",
      "bad:name",
      "bad\0name",
      "NUL",
      "sentinel",
      "",
      "existing",
    ];
    const { report: rows, effects } = await expectedJson<
      WithEffects<
        {
          Name: string;
          Error: string;
          Detail: string;
          Op: string;
          Path: string;
          Code: number;
          Missing: boolean;
          Permission: boolean;
        }[]
      >
    >({
      base,
      id: "storage/directories-native-errors",
      input: { names, mode: 0o755 },
      trees: { go: inputTree(go), ts: inputTree(ts) },
      outputTrees: { go: { path: go } },
      paths: { text: ["report.*.Error", "report.*.Path"] },
    });
    assert.equal(rows.length, names.length);
    assert.deepEqual(
      rows.slice(0, 3).map((row) => row.Code),
      [123, 123, 267],
    );
    assert.equal(rows[3]!.Detail, "invalid argument");
    t.diagnostic(
      JSON.stringify(
        rows.map(({ Name, Code, Detail, Missing, Permission }) => ({
          Name,
          Code,
          Detail,
          Missing,
          Permission,
        })),
      ),
    );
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
            if (!row.Error) await mkdirAll(argument, 0o755);
            else
              await assert.rejects(
                mkdirAll(argument, 0o755),
                (error: Error) => {
                  assert.equal(
                    error.message,
                    row.Error.replaceAll(go, caseRoot),
                  );
                  assert.ok(error instanceof FilesystemError);
                  assert.equal(error.op, row.Op);
                  assert.equal(error.path, row.Path.replaceAll(go, caseRoot));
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
            const expectedTree = effects.go;
            assert.deepEqual(
              expectedTree
                .filter((entry) => entry.name)
                .map((entry) => Buffer.from(entry.name, "base64").toString())
                .sort(),
              ["existing", "sentinel"],
            );
            assert.equal(
              expectedTree.find(
                (entry) =>
                  entry.name === Buffer.from("sentinel").toString("base64"),
              )?.data,
              Buffer.from([0, 255, 13, 10]).toString("base64"),
            );
          }
        },
      );
  },
);
