import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import { strict as assert } from "node:assert";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import nativeFS from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { probeRawNames } from "../platform/testing/fs-fixtures.ts";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { openRoot } from "./root.ts";
import { readFileBounded, readOpenedFileBounded } from "./read.ts";
import {
  DIRECTORY_OPEN_OP,
  DIRECTORY_READ_OP,
  isNotExist,
} from "../platform/fs-error.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import {
  backupSkipReason,
  operationFailure,
} from "../testing/windows-capability.ts";

test(
  "negative: POSIX raw path root operations retain each filename byte",
  {
    skip:
      process.platform === "win32" ? "POSIX filename byte semantics" : false,
  },
  async (t) => {
    const { base, directory, root } = await fixture(t);
    const names = [
      Buffer.from([0xfe]),
      Buffer.from([0xff]),
      Buffer.from([0xe2, 0x82]),
      Buffer.from("�"),
      Buffer.from("😀"),
    ];
    const native = (name: Uint8Array) =>
      Buffer.concat([Buffer.from(directory + "/"), name]);
    const rawDirectory = Buffer.from([0xfe, 0x2d, 0x64, 0x69, 0x72]);
    const capability = await probeRawNames(base, [...names, rawDirectory]);
    for (const name of names.filter(
      (name) =>
        capability.find((row) => row.name === name.toString("base64"))!.file ===
        "preserved",
    ))
      await fs.writeFile(
        native(name),
        Buffer.from(`bytes:${name.toString("hex")}\n`),
      );
    const rawDirectoryExists = capability.at(-1)!.directory === "preserved";
    const nested = Buffer.concat([rawDirectory, Buffer.from("/leaf")]);
    if (rawDirectoryExists) {
      await fs.mkdir(native(rawDirectory));
      await fs.writeFile(native(nested), "nested raw directory\n");
      await fs.writeFile(
        native(Buffer.concat([rawDirectory, Buffer.from([0x2f, 0xff])])),
        "raw child inside raw root\n",
      );
    }
    await fs.mkdir(path.join(directory, "£-dir"));
    await fs.writeFile(
      path.join(directory, "£-dir", "leaf"),
      "portable nested directory\n",
    );
    await fs.symlink(names[0]!, path.join(directory, "raw-alias"));
    const missingBytes = (op: string, target: Buffer) =>
      Buffer.concat([
        Buffer.from(`${op} `),
        target,
        Buffer.from(": no such file or directory"),
      ]);
    const rows = [
      ...names.map((rawName, index) => {
        const supported = capability[index]!.file === "preserved";
        return {
          name: rawName,
          data: supported
            ? Buffer.from(`bytes:${rawName.toString("hex")}\n`)
            : null,
          file: supported,
          link: false,
          openError: supported ? null : missingBytes("openat", rawName),
          statError: supported ? null : missingBytes("statat", rawName),
          lstatError: supported ? null : missingBytes("statat", rawName),
        };
      }),
      {
        name: nested,
        data: rawDirectoryExists ? Buffer.from("nested raw directory\n") : null,
        file: rawDirectoryExists,
        link: false,
        openError: rawDirectoryExists ? null : missingBytes("openat", nested),
        statError: rawDirectoryExists ? null : missingBytes("statat", nested),
        lstatError: rawDirectoryExists ? null : missingBytes("statat", nested),
      },
      {
        name: Buffer.from("£-dir/leaf"),
        data: Buffer.from("portable nested directory\n"),
        file: true,
        link: false,
        openError: null,
        statError: null,
        lstatError: null,
      },
      {
        name: Buffer.from("raw-alias"),
        data:
          capability[0]!.file === "preserved"
            ? Buffer.from(`bytes:${names[0]!.toString("hex")}\n`)
            : null,
        file: capability[0]!.file === "preserved",
        link: true,
        openError:
          capability[0]!.file === "preserved"
            ? null
            : missingBytes("openat", Buffer.from("raw-alias")),
        statError:
          capability[0]!.file === "preserved"
            ? null
            : missingBytes("statat", Buffer.from("raw-alias")),
        lstatError: null,
      },
    ];
    for (const row of rows)
      await t.test(`open/stat/lstat ${row.name.toString("hex")}`, async () => {
        const name = decodeByteString(row.name);
        const check = async (
          action: () => Promise<unknown>,
          error: Buffer | null,
        ) => {
          if (error === null) return action();
          await assert.rejects(
            action,
            (failure) =>
              failure instanceof Error &&
              Buffer.from(encodeByteString(failure.message)).equals(error),
          );
        };
        if (row.openError === null)
          assert.deepEqual(await readFileBounded(root, name, 1024), row.data);
        else
          await check(async () => {
            const opened = await root.open(name);
            await opened.close();
          }, row.openError);
        if (row.statError === null)
          assert.equal((await root.stat(name)).isFile(), row.file);
        else await check(() => root.stat(name), row.statError);
        if (row.lstatError === null)
          assert.equal((await root.lstat(name)).isSymbolicLink(), row.link);
        else await check(() => root.lstat(name), row.lstatError);
      });
    await t.test("readlink returns the original target bytes", async () => {
      assert.deepEqual(
        Buffer.from(encodeByteString(await root.readlink("raw-alias"))),
        names[0]!,
      );
    });
    await t.test(
      "directory enumeration retains raw names and byte ordering",
      async () => {
        const expectedEntries: { Name: Buffer; Directory: boolean }[] = [
          { Name: Buffer.from("input"), Directory: false },
          { Name: Buffer.from("raw-alias"), Directory: false },
          { Name: Buffer.from("£-dir"), Directory: true },
          ...names
            .filter((_, index) => capability[index]!.file === "preserved")
            .map((rawName) => ({ Name: rawName, Directory: false })),
          ...(rawDirectoryExists
            ? [{ Name: rawDirectory, Directory: true }]
            : []),
        ].sort((a, b) => Buffer.compare(a.Name, b.Name));
        assert.deepEqual(
          (await root.readDir(".")).map((entry) => ({
            Name: Buffer.from(encodeByteString(entry.name)).toString("base64"),
            Directory: entry.isDirectory,
          })),
          expectedEntries.map((entry) => ({
            Name: entry.Name.toString("base64"),
            Directory: entry.Directory,
          })),
        );
      },
    );
    await t.test(
      "a raw directory can be opened as the root itself",
      {
        skip: rawDirectoryExists
          ? false
          : "volume rejects the existing raw root fixture with EILSEQ; invalid-root refusal runs separately",
      },
      async () => {
        const nestedRoot = await openRoot(
          decodeByteString(native(rawDirectory)),
        );
        try {
          assert.deepEqual(
            await readFileBounded(nestedRoot, "leaf", 1024),
            Buffer.from("nested raw directory\n"),
          );
          assert.deepEqual(await nestedRoot.readDir("."), [
            { name: "leaf", isDirectory: false },
            { name: decodeByteString(Buffer.from([0xff])), isDirectory: false },
          ]);
        } finally {
          await nestedRoot.close();
        }
      },
    );
    await t.test("native raw root refusal or successful open", async () => {
      if (!rawDirectoryExists)
        await assert.rejects(
          openRoot(decodeByteString(native(rawDirectory))),
          (error) =>
            error instanceof Error &&
            Buffer.from(encodeByteString(error.message)).equals(
              missingBytes("open", native(rawDirectory)),
            ),
        );
      else {
        const opened = await openRoot(decodeByteString(native(rawDirectory)));
        await opened.close();
      }
    });
  },
);

test(
  "negative: POSIX raw path DT_UNKNOWN keeps names, disappearance and native error order",
  {
    skip:
      process.platform === "win32" ? "POSIX filename byte semantics" : false,
  },
  async (t) => {
    for (const profile of ["portable UTF8", "physical invalid UTF8"] as const)
      await t.test(profile, async (t) => {
        const { base, directory, root } = await fixture(t);
        const capability = await probeRawNames(base, [
          Buffer.from([0xfe]),
          Buffer.from([0xff]),
          Buffer.from([0xe2, 0x82]),
        ]);
        if (
          profile === "physical invalid UTF8" &&
          capability.some((row) => row.file === "EILSEQ")
        ) {
          t.skip(
            "volume rejects the physical FE/FF/truncated DT_UNKNOWN fixtures with EILSEQ; portable multibyte DT_UNKNOWN scenarios run separately",
          );
          return;
        }
        const raw =
          profile === "portable UTF8" ? Buffer.from("£") : Buffer.from([0xfe]);
        const deniedName =
          profile === "portable UTF8" ? Buffer.from("¥") : Buffer.from([0xff]);
        const missingName =
          profile === "portable UTF8" ? Buffer.from("¢") : Buffer.from([0xfd]);
        await fs.writeFile(
          Buffer.concat([Buffer.from(directory + "/"), raw]),
          "raw entry",
        );
        const truncated =
          profile === "portable UTF8"
            ? Buffer.from("€")
            : Buffer.from([0xe2, 0x82]);
        await fs.writeFile(
          Buffer.concat([Buffer.from(directory + "/"), truncated]),
          "truncated raw entry",
        );
        await fs.mkdir(path.join(directory, raw.toString("latin1")));
        await fs.writeFile(path.join(directory, "after"), "ordinary entry");
        const deniedDirectory = path.join(base, "denied-probe");
        await fs.mkdir(deniedDirectory);
        await fs.writeFile(
          Buffer.concat([Buffer.from(deniedDirectory + "/"), deniedName]),
          "denied entry",
        );
        await fs.chmod(base, 0o755);
        await fs.chmod(deniedDirectory, 0);
        const script = `const path = require('node:path'); const {getDirent} = require('internal/fs/utils'); const [directory, denied] = process.argv.slice(1); const [raw,missing,deniedName,truncated]=${JSON.stringify([raw, missingName, deniedName, truncated].map((name) => [...name]))}; const query = (directory, name, latin1 = true) => new Promise(resolve => getDirent(directory, latin1 ? Buffer.from(name).toString('latin1') : Buffer.from(name), 0, (error, entry) => resolve(error ? {Code:error.code, Syscall:error.syscall, Message:error.message, Path:Buffer.from(error.path).toString('base64'), BufferPath:Buffer.isBuffer(error.path), Recovered:Buffer.from(path.basename(String(error.path)),'latin1').toString('base64')} : {Name:(Buffer.isBuffer(entry.name)?entry.name:Buffer.from(entry.name,'latin1')).toString('base64'), BufferName:Buffer.isBuffer(entry.name), Directory:entry.isDirectory()}))); (async()=>{const rows = [await query(directory,raw,false), await query(directory,missing), await query(denied,deniedName), await query(denied,raw), await query(directory,truncated), await query(directory,raw)]; process.stdout.write(JSON.stringify(rows));})().catch(error=>{console.error(error);process.exitCode=1});`;
        let probe: ReturnType<typeof spawnSync>;
        try {
          probe = spawnSync(
            process.execPath,
            ["--expose-internals", "-e", script, directory, deniedDirectory],
            {
              encoding: "utf8",
              timeout: 5000,
              killSignal: "SIGKILL",
              ...(process.getuid!() === 0 ? { uid: 65534, gid: 65534 } : {}),
            },
          );
        } finally {
          await fs.chmod(deniedDirectory, 0o755);
        }
        if (
          probe.error &&
          (probe.error as NodeJS.ErrnoException).code === "EPERM"
        ) {
          t.skip("test host cannot launch the unprivileged native lstat probe");
          return;
        }
        assert.equal(probe.status, 0, String(probe.stderr));
        assert.throws(() => process.kill(probe.pid, 0), { code: "ESRCH" });
        const native = JSON.parse(String(probe.stdout)) as {
          Name?: string;
          BufferName?: boolean;
          Code?: string;
          Syscall?: string;
          Message?: string;
          Path?: string;
          BufferPath?: boolean;
          Recovered?: string;
          Directory?: boolean;
        }[];
        assert.equal(native[0]!.BufferName, true);
        assert.equal(native[0]!.Name, raw.toString("base64"));
        assert.deepEqual(
          native
            .slice(1, 5)
            .map((row) => [row.Code, row.Syscall, row.Recovered]),
          [
            ["ENOENT", "lstat", missingName.toString("base64")],
            ["EACCES", "lstat", deniedName.toString("base64")],
            ["EACCES", "lstat", raw.toString("base64")],
            ["ENOENT", "lstat", truncated.toString("base64")],
          ],
        );
        assert.equal(
          native[5]!.Directory,
          true,
          "Node's implicit Latin1 stat sees a different directory; Root must inspect the original raw filename",
        );
        assert.equal(native[5]!.Name, raw.toString("base64"));
        t.diagnostic(
          `actual DT_UNKNOWN native error path Buffer flags: ${native
            .slice(1, 5)
            .map((row) => row.BufferPath)
            .join(",")}`,
        );
        const failure = (index: number) =>
          Object.assign(new Error(native[index]!.Message), {
            code: native[index]!.Code,
            syscall: native[index]!.Syscall,
            path: Buffer.from(native[index]!.Path!, "base64").toString("utf8"),
          });
        for (const scenario of [
          "success",
          "disappearance",
          "implicit raw success",
          "denial",
        ] as const)
          await t.test(scenario, async () => {
            const original = fs.opendir.bind(fs);
            const missing = failure(1),
              first = failure(2),
              later = failure(3);
            const entry = {
              name: raw.toString("latin1"),
              isDirectory: () => true,
            };
            const ordinary = { name: "input", isDirectory: () => false };
            const after = { name: "after", isDirectory: () => false };
            const events =
              scenario === "success"
                ? [entry, ordinary]
                : scenario === "disappearance"
                  ? [ordinary, missing, after]
                  : scenario === "implicit raw success"
                    ? [ordinary, failure(4)]
                    : [ordinary, first, later];
            let reads = 0,
              closes = 0;
            t.mock.method(
              fs,
              "opendir",
              async (...args: Parameters<typeof fs.opendir>) => {
                const dir = await original(...args),
                  close = dir.close.bind(dir);
                t.mock.method(dir, "read", async () => {
                  reads++;
                  const next = events.shift();
                  if (next instanceof Error) throw next;
                  return next ?? null;
                });
                t.mock.method(dir, "close", async () => {
                  closes++;
                  await close();
                });
                return dir;
              },
            );
            if (scenario === "denial") {
              const lstat = fs.lstat.bind(fs);
              const deniedPath = Buffer.concat([
                Buffer.from(directory + "/"),
                deniedName,
              ]);
              t.mock.method(
                fs,
                "lstat",
                async (...args: Parameters<typeof fs.lstat>) => {
                  const name = args[0];
                  const bytes =
                    typeof name === "string"
                      ? Buffer.from(encodeByteString(name))
                      : Buffer.isBuffer(name)
                        ? name
                        : undefined;
                  if (bytes?.equals(deniedPath)) throw first;
                  return lstat(...args);
                },
              );
            }
            try {
              if (scenario === "denial") {
                const expected = Buffer.concat([
                  Buffer.from(`fstatat ${directory}/./`),
                  deniedName,
                  Buffer.from(": permission denied"),
                ]);
                await assert.rejects(
                  root.readDir("."),
                  (error: unknown) =>
                    error instanceof Error &&
                    error.cause === first &&
                    Buffer.from(encodeByteString(error.message)).equals(
                      expected,
                    ),
                );
                assert.equal(
                  reads,
                  2,
                  "the first native failure must stop before the later byte-sorted entry",
                );
              } else {
                assert.deepEqual(
                  (await root.readDir(".")).map((value) => ({
                    name: Buffer.from(encodeByteString(value.name)).toString(
                      "base64",
                    ),
                    directory: value.isDirectory,
                  })),
                  (scenario === "disappearance"
                    ? [Buffer.from("after"), Buffer.from("input")]
                    : [
                        Buffer.from("input"),
                        scenario === "implicit raw success" ? truncated : raw,
                      ]
                  ).map((name) => ({
                    name: name.toString("base64"),
                    directory: false,
                  })),
                );
                assert.equal(reads, scenario === "disappearance" ? 4 : 3);
              }
              assert.equal(closes, 1);
            } finally {
              t.mock.restoreAll();
            }
          });
      });
  },
);

test("root following stat and sorted directory entries borrow root lifetime", async (t) => {
  const { root, directory } = await fixture(t);
  await fs.mkdir(path.join(directory, "z"));
  await fs.mkdir(path.join(directory, "a"));
  assert.equal((await root.stat("input")).isFile(), true);
  assert.deepEqual(await root.readDir("."), [
    { name: "a", isDirectory: true },
    { name: "input", isDirectory: false },
    { name: "z", isDirectory: true },
  ]);
  assert.equal((await root.stat(".")).isDirectory(), true);
});

test("root enumeration sorts by UTF-8 bytes and returns fresh entry objects", async (t) => {
  const { root, directory } = await fixture(t);
  await fs.mkdir(path.join(directory, "\u{10000}"));
  await fs.mkdir(path.join(directory, "\ue000"));
  const entries = await root.readDir(".");
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ["input", "\ue000", "\u{10000}"],
  );
  entries[0]!.name = "changed";
  assert.deepEqual(
    (await root.readDir(".")).map((entry) => entry.name),
    ["input", "\ue000", "\u{10000}"],
  );
});

test("negative: rooted directory paths obey fs.ValidPath before native lookup", async (t) => {
  const { root } = await fixture(t);
  for (const name of [
    "",
    "../x",
    "a/../b",
    "/",
    "a//b",
    "a/",
    "./a",
    "\ud800",
    ...(process.platform === "win32" ? ["a\\b"] : []),
  ])
    await assert.rejects(root.readDir(name), {
      message: `readdir ${name}: invalid argument`,
    });
  await assert.rejects(
    root.stat("missing"),
    (error) =>
      error instanceof Error &&
      error.message.startsWith("statat missing:") &&
      isNotExist(error),
  );
});

test("negative: following stat resolves aliases, refuses escapes and preserves original-name errors", async (t) => {
  const { directory, root } = await fixture(t);
  if (!(await symlink(t, "input", path.join(directory, "alias")))) return;
  assert.equal((await root.stat("alias")).isFile(), true);
  assert.equal((await root.stat("alias")).isSymbolicLink(), false);
  await fs.symlink("../outside", path.join(directory, "escape"));
  await assert.rejects(root.stat("escape"), {
    message: "statat escape: path escapes from parent",
  });
  await fs.symlink("missing", path.join(directory, "broken"));
  await assert.rejects(
    root.stat("broken"),
    (error) =>
      error instanceof Error &&
      error.message.startsWith("statat broken:") &&
      isNotExist(error),
  );
  await fs.symlink("loop", path.join(directory, "loop"));
  await assert.rejects(root.stat("loop"), {
    message: "statat loop: too many levels of symbolic links",
  });
  await assert.rejects(
    root.stat("input/"),
    (error) =>
      error instanceof Error && error.message.startsWith("statat input/:"),
  );
  assert.equal((await root.stat("input")).isFile(), true);
});

test("negative: following stat rejects a deterministic component replacement", async (t) => {
  const { directory, root } = await fixture(t);
  const lstat = fs.lstat.bind(fs);
  let seen = 0;
  t.mock.method(fs, "lstat", async (...args: Parameters<typeof fs.lstat>) => {
    const info = await lstat(...args);
    if (String(args[0]) === path.join(directory, "input") && ++seen === 1) {
      await fs.rename(
        path.join(directory, "input"),
        path.join(directory, "old"),
      );
      await fs.writeFile(path.join(directory, "input"), "replacement");
    }
    return info;
  });
  await assert.rejects(root.stat("input"), {
    message: "statat input: path changed during rooted open",
  });
  t.mock.restoreAll();
  assert.equal((await root.stat("input")).isFile(), true);
});

test(
  "root metadata and enumeration match native Root.FS including non-directory errors",
  { timeout: 90000 },
  async (t) => {
    const { directory, root } = await fixture(t);
    await fs.mkdir(path.join(directory, "empty"));
    await fs.mkdir(path.join(directory, "z"));
    await fs.mkdir(path.join(directory, "a"));
    const hasAlias = await symlink(
      t,
      "a",
      path.join(directory, "alias"),
      "dir",
    );
    const win = process.platform === "win32";
    if (win) {
      await fs.symlink(
        path.join(directory, "a"),
        path.join(directory, "junction"),
        "junction",
      );
    }
    const rootEntries = [
      { isDirectory: true, name: "a" },
      ...(hasAlias ? [{ isDirectory: false, name: "alias" }] : []),
      { isDirectory: true, name: "empty" },
      { isDirectory: false, name: "input" },
      ...(win ? [{ isDirectory: false, name: "junction" }] : []),
      { isDirectory: true, name: "z" },
    ];
    const notFound = win
      ? "The system cannot find the file specified."
      : "no such file or directory";
    const badPath = win
      ? "The system cannot find the path specified."
      : "not a directory";
    const rows: {
      name: string;
      readError?: string;
      statError?: string;
      entries?: { isDirectory: boolean; name: string }[];
      info?: boolean[];
    }[] = [
      { name: ".", entries: rootEntries, info: [false, true, false, false] },
      { name: "empty", entries: [], info: [false, true, false, false] },
      {
        name: "input",
        info: [true, false, false, false],
        // Enumerating a regular file fails while opening the directory stream, not while reading it.
        readError: `${win ? "readdir" : DIRECTORY_OPEN_OP} ${path.join(directory, "input")}: ${badPath}`,
      },
      {
        name: "missing",
        readError: `openat missing: ${notFound}`,
        statError: `statat missing: ${notFound}`,
      },
      {
        name: "input/child",
        readError: `openat input/child: ${badPath}`,
        statError: `statat input/child: ${badPath}`,
      },
      {
        name: "a/../z",
        info: [false, true, false, false],
        readError: "readdir a/../z: invalid argument",
      },
      {
        name: "a/",
        info: [false, true, false, false],
        readError: "readdir a/: invalid argument",
      },
      {
        name: "./a",
        info: [false, true, false, false],
        readError: "readdir ./a: invalid argument",
      },
      {
        name: "a//b",
        readError: "readdir a//b: invalid argument",
        statError: `statat a//b: ${notFound}`,
      },
      {
        name: "",
        readError: "readdir : invalid argument",
        statError: "statat : empty path",
      },
      {
        name: "a\\b",
        readError: win
          ? "readdir a\\b: invalid argument"
          : `openat a\\b: ${notFound}`,
        statError: `statat a\\b: ${notFound}`,
      },
      ...(hasAlias
        ? [{ name: "alias", entries: [], info: [false, true, false, false] }]
        : []),
    ];
    for (const row of rows) {
      const name = row.name;
      if (row.readError)
        await assert.rejects(root.readDir(name), { message: row.readError });
      else assert.deepEqual(await root.readDir(name), row.entries, name);
      if (row.statError)
        await assert.rejects(root.stat(name), { message: row.statError });
      else {
        const info = await root.stat(name);
        assert.deepEqual(
          [
            info.isFile(),
            info.isDirectory(),
            info.isSymbolicLink(),
            info.isIrregular(),
          ],
          row.info,
          name,
        );
      }
    }
  },
);

test(
  "negative: POSIX enumeration stats known types, skips disappearance and ignores close failure",
  { skip: process.platform === "win32" },
  async (t) => {
    const { directory, root } = await fixture(t);
    await fs.mkdir(path.join(directory, "folder"));
    const original = fs.opendir.bind(fs);
    const lstat = fs.lstat.bind(fs);
    let closes = 0;
    t.mock.method(
      fs,
      "opendir",
      async (...args: Parameters<typeof fs.opendir>) => {
        const dir = await original(...args);
        const read = dir.read.bind(dir),
          close = dir.close.bind(dir);
        t.mock.method(dir, "read", async () => {
          const entry = await read();
          if (entry?.name === "input")
            await fs.unlink(path.join(directory, "input"));
          return entry;
        });
        t.mock.method(dir, "close", async () => {
          closes++;
          await close();
          throw new Error("close failed");
        });
        return dir;
      },
    );
    let childStats = 0;
    t.mock.method(fs, "lstat", async (...args: Parameters<typeof fs.lstat>) => {
      if (String(args[0]) === path.join(directory, "folder")) childStats++;
      return lstat(...args);
    });
    assert.deepEqual(await root.readDir("."), [
      { name: "folder", isDirectory: true },
    ]);
    assert.ok(childStats > 0);
    assert.equal(closes, 1);
    assert.equal((await root.stat("folder")).isDirectory(), true);
  },
);

test(
  "negative: POSIX enumeration preserves native failure order and drops partial results",
  { skip: process.platform === "win32" },
  async (t) => {
    const { directory, root } = await fixture(t);
    const original = fs.opendir.bind(fs),
      lstat = fs.lstat.bind(fs);
    let closes = 0;
    t.mock.method(
      fs,
      "opendir",
      async (...args: Parameters<typeof fs.opendir>) => {
        const dir = await original(...args),
          close = dir.close.bind(dir);
        const entries = ["input", "z-denied", "a-denied"];
        t.mock.method(dir, "read", async () => {
          const name = entries.shift();
          return name ? { name, isDirectory: () => true } : null;
        });
        t.mock.method(dir, "close", async () => {
          closes++;
          await close();
        });
        return dir;
      },
    );
    const denied = Object.assign(new Error("denied"), { code: "EACCES" });
    t.mock.method(fs, "lstat", async (...args: Parameters<typeof fs.lstat>) => {
      if (String(args[0]).endsWith("-denied")) throw denied;
      return lstat(...args);
    });
    await assert.rejects(
      root.readDir("."),
      (error) =>
        error instanceof Error &&
        error.message ===
          `fstatat ${directory}${path.sep}./z-denied: permission denied` &&
        error.cause === denied,
    );
    assert.equal(closes, 1);
    t.mock.restoreAll();
    assert.equal((await root.stat("input")).isFile(), true);
  },
);

test(
  "negative: POSIX enumeration rechecks target before looking up each child",
  { skip: process.platform === "win32" },
  async (t) => {
    const { directory, root } = await fixture(t);
    await fs.mkdir(path.join(directory, "children"));
    await fs.writeFile(path.join(directory, "children/input"), "old");
    const original = fs.opendir.bind(fs);
    t.mock.method(
      fs,
      "opendir",
      async (...args: Parameters<typeof fs.opendir>) => {
        const dir = await original(...args),
          read = dir.read.bind(dir);
        t.mock.method(dir, "read", async () => {
          const entry = await read();
          if (entry) {
            await fs.rename(
              path.join(directory, "children"),
              path.join(directory, "old"),
            );
            await fs.mkdir(path.join(directory, "children"));
          }
          return entry;
        });
        return dir;
      },
    );
    await assert.rejects(root.readDir("children"), {
      message: `${DIRECTORY_READ_OP} ${directory}${path.sep}children: path changed during rooted open`,
    });
    t.mock.restoreAll();
    assert.equal((await root.stat("input")).isFile(), true);
  },
);

test(
  "negative: POSIX unknown-type and partial read errors keep fstatat versus readdirent labels",
  { skip: process.platform === "win32" },
  async (t) => {
    const { directory, root } = await fixture(t);
    const original = fs.opendir.bind(fs);
    for (const code of ["ENOENT", "EACCES", "EIO"]) {
      let reads = 0,
        closes = 0;
      const cause = Object.assign(new Error("native failure"), {
        code,
        syscall: code === "EIO" ? "readdir" : "lstat",
        path: path.join(directory, "vanished"),
      });
      t.mock.method(
        fs,
        "opendir",
        async (...args: Parameters<typeof fs.opendir>) => {
          const dir = await original(...args),
            close = dir.close.bind(dir);
          t.mock.method(dir, "read", async () => {
            if (++reads === 1) throw cause;
            return null;
          });
          t.mock.method(dir, "close", async () => {
            closes++;
            await close();
          });
          return dir;
        },
      );
      if (code === "ENOENT") assert.deepEqual(await root.readDir("."), []);
      else
        await assert.rejects(
          root.readDir("."),
          (error) =>
            error instanceof Error &&
            error.cause === cause &&
            error.message.startsWith(
              code === "EACCES"
                ? `fstatat ${directory}/./vanished:`
                : `${DIRECTORY_READ_OP} ${directory}/.:`,
            ),
        );
      assert.equal(closes, 1);
      t.mock.restoreAll();
    }
    assert.equal((await root.stat("input")).isFile(), true);
  },
);

import { loadWindowsKoffi } from "../platform/windows-koffi.ts";

const enumerationLimit = 8;

function observeEnumeration(
  t: TestContext,
  onClose: () => void,
  onStart?: () => void,
): () => boolean {
  const root = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  assert.ok(root, "Windows SystemRoot is required");
  const native = loadWindowsKoffi(root);
  const original = native.readDir;
  let completed = false;
  t.mock.method(native, "readDir", (name: string, limit: number) => {
    if (limit !== enumerationLimit) return original(name, limit);
    onStart?.();
    const result = original(name, limit);
    onClose();
    completed = true;
    return result;
  });
  return () => completed;
}

test(
  "negative: Windows enumeration handle identity rejects a swap restored before revalidation",
  { skip: process.platform !== "win32" },
  async (t) => {
    const { directory, root } = await fixture(t);
    const children = path.join(directory, "children"),
      original = path.join(directory, "saved");
    await fs.mkdir(children);
    await fs.writeFile(path.join(children, "original"), "data");
    const completed = observeEnumeration(
      t,
      () => {
        nativeFS.rmdirSync(children);
        nativeFS.renameSync(original, children);
      },
      () => {
        nativeFS.renameSync(children, original);
        nativeFS.mkdirSync(children);
      },
    );
    try {
      await assert.rejects(
        root.readDir("children", { limit: enumerationLimit }),
        {
          message: `readdir ${directory}${path.sep}children: path changed during rooted open`,
        },
      );
      assert.equal(completed(), true);
    } finally {
      t.mock.restoreAll();
    }
    assert.deepEqual(await root.readDir("children"), [
      { name: "original", isDirectory: false },
    ]);
    assert.equal((await root.stat("input")).isFile(), true);
  },
);

test(
  "negative: Windows enumeration snapshot rejects a target replaced after native completion",
  { skip: process.platform !== "win32" },
  async (t) => {
    const { directory, root } = await fixture(t);
    const children = path.join(directory, "children");
    await fs.mkdir(children);
    const completed = observeEnumeration(t, () => {
      nativeFS.renameSync(children, path.join(directory, "saved"));
      nativeFS.mkdirSync(children);
    });
    try {
      await assert.rejects(
        root.readDir("children", { limit: enumerationLimit }),
        {
          message: `readdir ${directory}${path.sep}children: path changed during rooted open`,
        },
      );
      assert.equal(completed(), true);
    } finally {
      t.mock.restoreAll();
    }
    assert.equal((await root.stat("input")).isFile(), true);
  },
);

test(
  "stat on an unwritten POSIX FIFO obtains metadata without opening content",
  { skip: process.platform === "win32", timeout: 10000 },
  async (t) => {
    const { directory, root } = await fixture(t);
    const create = spawnSync("mkfifo", [path.join(directory, "fifo")], {
      encoding: "utf8",
      timeout: 3000,
    });
    assert.equal(create.status, 0, create.stderr);
    const open = fs.open.bind(fs);
    t.mock.method(fs, "open", async (...args: Parameters<typeof fs.open>) => {
      if (String(args[0]).endsWith("fifo"))
        throw new Error("content open forbidden");
      return open(...args);
    });
    const info = await root.stat("fifo");
    assert.deepEqual(
      [
        info.isFile(),
        info.isDirectory(),
        info.isSymbolicLink(),
        info.isIrregular(),
      ],
      [false, false, false, false],
    );
    assert.equal((await root.stat("input")).isFile(), true);
  },
);

test(
  "a POSIX open that a root close interrupts keeps its lease until the file is open",
  { skip: process.platform === "win32" },
  async (t) => {
    const { directory, root } = await fixture(t);
    const lstat = fs.lstat.bind(fs);
    let closing: Promise<void> | undefined;
    t.mock.method(fs, "lstat", (...args: Parameters<typeof fs.lstat>) => {
      closing ??= root.close();
      return lstat(...args);
    });
    const file = await root.open("input");
    await closing;
    assert.equal(file.name, path.join(directory, "input"));
    assert.equal((await file.stat()).isFile(), true);
    await file.close();
    await assert.rejects(root.open("input"), {
      message: "openat input: file already closed",
    });
  },
);

test("root metadata exposes regular and directory predicates without consuming root lifetime", async (t) => {
  const { root } = await fixture(t);
  const info = await root.lstat("input");
  assert.deepEqual(
    [
      info.isFile(),
      info.isDirectory(),
      info.isSymbolicLink(),
      info.isIrregular(),
    ],
    [true, false, false, false],
  );
  assert.equal((await root.lstat(".")).isDirectory(), true);
});

test(
  "negative: native Windows held-file metadata requires Go read access",
  { skip: process.platform !== "win32", timeout: 80000 },
  async (t) => {
    const { root, directory } = await fixture(t);
    assert.equal((await root.lstat("input")).isFile(), true);
    await assert.rejects(root.readlink("input"), {
      message:
        "readlinkat input: The file or directory is not a reparse point.",
    });
    const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
    assert.ok(systemRoot && path.win32.isAbsolute(systemRoot));
    // FileStream requests GENERIC_READ with share mode zero and creates no child
    // process. The holder has its own deadline even if its parent disappears.
    const source = String.raw`
$ErrorActionPreference='Stop'
[Console]::InputEncoding=New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
$name=ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$file=[System.IO.File]::Open([string]$name,[System.IO.FileMode]::Open,[System.IO.FileAccess]::Read,[System.IO.FileShare]::None)
try { [Console]::Out.WriteLine($PID); [Console]::Out.Flush(); Start-Sleep -Seconds 75 } finally {$file.Dispose()}
`;
    const child = spawn(
      path.join(
        systemRoot,
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      ),
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(source, "utf16le").toString("base64"),
      ],
      {
        windowsHide: true,
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 75000,
        killSignal: "SIGKILL",
      },
    );
    const exited = new Promise<void>((resolve, reject) => {
      child.once("exit", () => resolve());
      child.once("error", reject);
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    let observedPID: number | undefined;
    try {
      const ready = new Promise<number>((resolve, reject) => {
        let stdout = "";
        const timer = setTimeout(
          () => reject(new Error(`held-file readiness timeout: ${stderr}`)),
          10000,
        );
        child.once("exit", () => {
          clearTimeout(timer);
          reject(new Error(`held-file exited before readiness: ${stderr}`));
        });
        child.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.stdout.on("data", (chunk) => {
          stdout += String(chunk);
          if (stdout.includes("\n")) {
            clearTimeout(timer);
            const pid = Number(stdout.trim());
            if (!Number.isSafeInteger(pid) || pid <= 0)
              reject(new Error(`invalid holder PID: ${stdout}`));
            else resolve(pid);
          }
        });
      });
      child.stdin.end(JSON.stringify(path.join(directory, "input")));
      observedPID = await ready;
      assert.equal(observedPID, child.pid);
      for (const operation of ["lstat", "readlink"] as const)
        await t.test(
          `negative: held ${operation} reports native sharing violation`,
          async (t) => {
            const expected = `${operation === "lstat" ? "statat" : "readlinkat"} input: The process cannot access the file because it is being used by another process.`;
            process.kill(observedPID!, 0);
            // An elevated token with a backup privilege reads the held file's
            // metadata, so probe this operation's own open before asserting it.
            const probe = await operationFailure(() =>
              root[operation]("input"),
            );
            const refused =
              probe?.error instanceof Error && probe.error.message === expected;
            await t.test(
              `the held file refuses ${operation}`,
              {
                skip: backupSkipReason(
                  refused,
                  `the share-none holder's ${operation} refusal`,
                ),
              },
              async () => {
                await assert.rejects(root[operation]("input"), (error) => {
                  assert.ok(error instanceof Error);
                  assert.equal(error.message, expected);
                  assert.equal(isNotExist(error), false);
                  return true;
                });
              },
            );
          },
        );
    } finally {
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
      await exited;
      if (observedPID !== undefined)
        assert.throws(() => process.kill(observedPID!, 0), { code: "ESRCH" });
    }
    assert.equal((await root.lstat("input")).isFile(), true);
    await assert.rejects(root.readlink("input"), {
      message:
        "readlinkat input: The file or directory is not a reparse point.",
    });
  },
);
test("negative: metadata errors preserve operation, native spelling and file-parent absence", async (t) => {
  const { root } = await fixture(t);
  for (const operation of ["lstat", "readlink"] as const) {
    const op = operation === "lstat" ? "statat" : "readlinkat";
    // A missing final name with a trailing slash stays absent rather than
    // resolving to the root's own metadata.
    for (const name of ["missing", "missing/", path.join("input", "child")])
      await assert.rejects(root[operation](name), (error) => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.startsWith(`${op} ${name}: `));
        assert.equal(
          isNotExist(error),
          name.startsWith("missing") || process.platform === "win32",
        );
        return true;
      });
  }
  const handle = await root.open("input");
  await handle.close();
  await assert.rejects(handle.stat(), {
    message:
      process.platform === "win32"
        ? `GetFileType ${handle.name}: The handle is invalid.`
        : `stat ${handle.name}: file already closed`,
  });
});
test("root metadata keeps final links raw but follows intermediate links", async (t) => {
  const { root, directory } = await fixture(t);
  if (!(await symlink(t, "input", path.join(directory, "alias")))) return;
  const info = await root.lstat("alias");
  assert.equal(info.isSymbolicLink(), true);
  assert.equal(info.isFile(), false);
  assert.equal(info.isIrregular(), false);
  assert.equal(await root.readlink("alias"), "input");
  await fs.mkdir(path.join(directory, "dir"));
  await fs.writeFile(path.join(directory, "dir", "leaf"), "ok");
  await fs.symlink("dir", path.join(directory, "diralias"), "dir");
  assert.equal(
    (await root.lstat(path.join("diralias", "leaf"))).isFile(),
    true,
  );
  assert.equal((await root.lstat(`diralias${path.sep}`)).isDirectory(), true);
  if (process.platform === "win32")
    assert.equal(await root.readlink(`diralias${path.sep}`), "dir");
  else
    await assert.rejects(
      root.readlink("diralias/"),
      /readlinkat diralias\/: invalid argument/,
    );
});
test(
  "native Windows junction is irregular, not a symbolic link",
  { skip: process.platform !== "win32" },
  async (t) => {
    const { root, directory } = await fixture(t);
    await fs.mkdir(path.join(directory, "dir"));
    await fs.symlink(
      path.join(directory, "dir"),
      path.join(directory, "junction"),
      "junction",
    );
    const info = await root.lstat("junction");
    assert.equal(info.isIrregular(), true);
    assert.equal(info.isSymbolicLink(), false);
    assert.equal(info.isFile(), false);
    assert.equal(await root.readlink("junction"), path.join(directory, "dir"));
  },
);

test("metadata operations and descriptor errors preserve native semantics", async (t) => {
  const { root, directory } = await fixture(t);
  await fs.mkdir(path.join(directory, "dir"));
  if (!(await symlink(t, "dir", path.join(directory, "link"), "dir"))) return;
  const win = process.platform === "win32";
  if (win)
    await fs.symlink(
      path.join(directory, "dir"),
      path.join(directory, "junction"),
      "junction",
    );
  const sep = path.sep;
  const notLink = win
    ? "The file or directory is not a reparse point."
    : "invalid argument";
  const notDir = win
    ? "The system cannot find the path specified."
    : "not a directory";
  const notFound = win
    ? "The system cannot find the file specified."
    : "no such file or directory";
  const rows: {
    Name: string;
    Op: "lstat" | "readlink" | "closed-stat";
    Flags: boolean[] | null;
    Target: string;
    Error: string;
  }[] = [
    {
      Name: "input",
      Op: "lstat",
      Flags: [true, false, false, false],
      Target: "",
      Error: "",
    },
    {
      Name: "input",
      Op: "readlink",
      Flags: null,
      Target: "",
      Error: `readlinkat input: ${notLink}`,
    },
    {
      Name: "dir",
      Op: "lstat",
      Flags: [false, true, false, false],
      Target: "",
      Error: "",
    },
    {
      Name: "dir",
      Op: "readlink",
      Flags: null,
      Target: "",
      Error: `readlinkat dir: ${notLink}`,
    },
    {
      Name: "link",
      Op: "lstat",
      Flags: [false, false, true, false],
      Target: "",
      Error: "",
    },
    { Name: "link", Op: "readlink", Flags: null, Target: "dir", Error: "" },
    {
      Name: `link${sep}`,
      Op: "lstat",
      Flags: [false, true, false, false],
      Target: "",
      Error: "",
    },
    win
      ? {
          Name: `link${sep}`,
          Op: "readlink",
          Flags: null,
          Target: "dir",
          Error: "",
        }
      : {
          Name: "link/",
          Op: "readlink",
          Flags: null,
          Target: "",
          Error: "readlinkat link/: invalid argument",
        },
    {
      Name: `input${sep}`,
      Op: "lstat",
      Flags: null,
      Target: "",
      Error: `statat input${sep}: ${notDir}`,
    },
    {
      Name: `input${sep}`,
      Op: "readlink",
      Flags: null,
      Target: "",
      Error: `readlinkat input${sep}: ${notDir}`,
    },
    {
      Name: "missing",
      Op: "lstat",
      Flags: null,
      Target: "",
      Error: `statat missing: ${notFound}`,
    },
    {
      Name: "missing",
      Op: "readlink",
      Flags: null,
      Target: "",
      Error: `readlinkat missing: ${notFound}`,
    },
    {
      Name: `input${sep}child`,
      Op: "lstat",
      Flags: null,
      Target: "",
      Error: `statat input${sep}child: ${notDir}`,
    },
    {
      Name: `input${sep}child`,
      Op: "readlink",
      Flags: null,
      Target: "",
      Error: `readlinkat input${sep}child: ${notDir}`,
    },
    {
      Name: `..${sep}outside`,
      Op: "lstat",
      Flags: null,
      Target: "",
      Error: `statat ..${sep}outside: path escapes from parent`,
    },
    {
      Name: `..${sep}outside`,
      Op: "readlink",
      Flags: null,
      Target: "",
      Error: `readlinkat ..${sep}outside: path escapes from parent`,
    },
    ...(win
      ? [
          {
            Name: "junction",
            Op: "lstat" as const,
            Flags: [false, false, false, true],
            Target: "",
            Error: "",
          },
          {
            Name: "junction",
            Op: "readlink" as const,
            Flags: null,
            Target: path.join(directory, "dir"),
            Error: "",
          },
        ]
      : [
          {
            Name: "junction",
            Op: "lstat" as const,
            Flags: null,
            Target: "",
            Error: "statat junction: no such file or directory",
          },
          {
            Name: "junction",
            Op: "readlink" as const,
            Flags: null,
            Target: "",
            Error: "readlinkat junction: no such file or directory",
          },
        ]),
    {
      Name: "",
      Op: "closed-stat",
      Flags: null,
      Target: "",
      Error: win
        ? `GetFileType ${path.join(directory, "input")}: The handle is invalid.`
        : `stat ${path.join(directory, "input")}: file already closed`,
    },
  ];
  for (const row of rows) {
    try {
      if (row.Op === "closed-stat") {
        const f = await root.open("input");
        await f.close();
        await f.stat();
      } else if (row.Op === "lstat") {
        const info = await root.lstat(row.Name);
        assert.deepEqual(
          [
            info.isFile(),
            info.isDirectory(),
            info.isSymbolicLink(),
            info.isIrregular(),
          ],
          row.Flags,
          row.Name,
        );
      } else assert.equal(await root.readlink(row.Name), row.Target, row.Name);
      assert.equal(row.Error, "", `${row.Op} ${row.Name}`);
    } catch (error) {
      assert.ok(error instanceof Error);
      assert.equal(error.message, row.Error, `${row.Op} ${row.Name}`);
    }
  }
});

test("negative: metadata snapshots reject a link replaced during readlink", async (t) => {
  const { root, directory } = await fixture(t);
  if (!(await symlink(t, "input", path.join(directory, "alias")))) return;
  const original = fs.readlink;
  let replaced = false;
  t.mock.method(
    fs,
    "readlink",
    async (...args: Parameters<typeof fs.readlink>) => {
      const target = await original(...args);
      if (args[0] === path.join(directory, "alias") && !replaced) {
        replaced = true;
        await fs.rename(
          path.join(directory, "alias"),
          path.join(directory, "saved-alias"),
        );
        await fs.symlink("../outside", path.join(directory, "alias"));
      }
      return target;
    },
  );
  await assert.rejects(root.readlink("alias"), {
    message: "readlinkat alias: path changed during rooted open",
  });
});

test("negative: metadata snapshots reject a regular file replaced between checks", async (t) => {
  const { root, directory } = await fixture(t);
  const original = fs.lstat;
  let replaced = false;
  t.mock.method(fs, "lstat", async (...args: Parameters<typeof fs.lstat>) => {
    const result = await original(...args);
    if (args[0] === path.join(directory, "input") && !replaced) {
      replaced = true;
      await fs.rename(
        path.join(directory, "input"),
        path.join(directory, "saved-input"),
      );
      await fs.writeFile(path.join(directory, "input"), "replacement");
    }
    return result;
  });
  await assert.rejects(root.lstat("input"), {
    message: "statat input: path changed during rooted open",
  });
});

async function fixture(t: TestContext) {
  // The root opens its native canonical path, so injected paths must use it
  // too. On Windows the runner's TEMP is an 8.3 alias (RUNNER~1) that only the
  // native resolution expands.
  const base = await fs.mkdtemp(
    path.join(nativeFS.realpathSync.native(tmpdir()), "agentics-storage-"),
  );
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const directory = path.join(base, "root");
  await fs.mkdir(directory);
  await fs.writeFile(path.join(directory, "input"), "inside");
  await fs.writeFile(path.join(base, "outside"), "secret");
  const root = await openRoot(directory);
  t.after(() => root.close());
  return { base, directory, root };
}

async function symlink(
  t: TestContext,
  target: string,
  filename: string,
  type: "file" | "dir" = "file",
) {
  try {
    await fs.symlink(target, filename, type);
    return true;
  } catch (error) {
    if (
      ["EPERM", "EACCES", "ENOSYS", "ENOTSUP"].includes(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    ) {
      t.skip(
        `native ${type} symlink capability unavailable: ${(error as NodeJS.ErrnoException).code}`,
      );
      return false;
    }
    throw error;
  }
}

test("negative: rooted reads refuse parent escape without returning outside bytes", async (t) => {
  const { root } = await fixture(t);
  await assert.rejects(readFileBounded(root, "../outside", 20), {
    message: "open ../outside: openat ../outside: path escapes from parent",
  });
});

test("root can be reused and permits directories and nonportable generic names", async (t) => {
  const { root, directory } = await fixture(t);
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await readFileBounded(root, "./input", 6)).toString(),
      "inside",
    );
  const dir = await root.open(".");
  assert.equal((await dir.stat()).isDirectory(), true);
  await dir.close();
  await fs.writeFile(path.join(directory, "com10"), "allowed");
  assert.equal((await readFileBounded(root, "com10", 8)).toString(), "allowed");
  await root.close();
  await assert.rejects(root.open("input"), {
    message: "openat input: file already closed",
  });
});

test("negative: native missing errors retain openat and absence classification", async (t) => {
  const { root } = await fixture(t);
  await assert.rejects(
    readFileBounded(root, "missing", 8),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /^open missing: openat missing: /);
      assert.equal(isNotExist(error), true);
      assert.ok(error.cause instanceof Error);
      assert.equal((error.cause.cause as NodeJS.ErrnoException).code, "ENOENT");
      return true;
    },
  );
});

test("negative: missing parents and regular-file parents use native Go lookup errors", async (t) => {
  const { root } = await fixture(t);
  for (const name of ["absent/child", "input/child", "input/"]) {
    const missing = name.startsWith("absent") || process.platform === "win32";
    const text =
      process.platform === "win32"
        ? "The system cannot find the path specified."
        : missing
          ? "no such file or directory"
          : "not a directory";
    await assert.rejects(readFileBounded(root, name, 8), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, `open ${name}: openat ${name}: ${text}`);
      assert.equal(isNotExist(error), missing);
      return true;
    });
  }
});

test("relative internal file and directory aliases remain readable", async (t) => {
  const { root, directory } = await fixture(t);
  await fs.mkdir(path.join(directory, "sub"));
  await fs.writeFile(path.join(directory, "sub", "nested"), "nested");
  if (!(await symlink(t, "../input", path.join(directory, "sub", "alias"))))
    return;
  if (!(await symlink(t, "sub", path.join(directory, "dir-alias"), "dir")))
    return;
  assert.equal(
    (await readFileBounded(root, "sub/alias", 8)).toString(),
    "inside",
  );
  assert.equal(
    (await readFileBounded(root, "dir-alias/nested", 8)).toString(),
    "nested",
  );
});

test("relative aliases may reference the containing directory", async (t) => {
  const { root, directory } = await fixture(t);
  if (!(await symlink(t, ".", path.join(directory, "self"), "dir"))) return;
  const self = await root.open("self");
  assert.equal((await self.stat()).isDirectory(), true);
  await self.close();
});

test(
  "negative: a trailing slash in a POSIX link target requires a directory",
  {
    skip:
      process.platform === "win32" ? "POSIX symlink target semantics" : false,
  },
  async (t) => {
    const { root, directory } = await fixture(t);
    if (!(await symlink(t, "input/", path.join(directory, "slash")))) return;
    await assert.rejects(readFileBounded(root, "slash", 8), {
      message: "open slash: openat slash: not a directory",
    });
  },
);

test("negative: external relative and absolute aliases are refused including intermediate aliases", async (t) => {
  const { base, root, directory } = await fixture(t);
  for (const [name, target] of [
    ["external", "../outside"],
    ["absolute", path.join(directory, "input")],
  ] as const) {
    if (!(await symlink(t, target, path.join(directory, name)))) return;
    await assert.rejects(readFileBounded(root, name, 20), {
      message: `open ${name}: openat ${name}: path escapes from parent`,
    });
  }
  if (!(await symlink(t, "..", path.join(directory, "intermediate"), "dir")))
    return;
  await assert.rejects(readFileBounded(root, "intermediate/outside", 20), {
    message:
      "open intermediate/outside: openat intermediate/outside: path escapes from parent",
  });
  assert.equal(
    (await fs.readFile(path.join(base, "outside"))).toString(),
    "secret",
  );
});

test("negative: a sub-root confines links to its own directory", async (t) => {
  const { root, directory } = await fixture(t);
  await fs.mkdir(path.join(directory, "sub", "inner"), { recursive: true });
  await fs.writeFile(path.join(directory, "sub", "inner", "nested"), "nested");
  if (!(await symlink(t, "../input", path.join(directory, "sub", "sibling"))))
    return;
  if (!(await symlink(t, "inner/nested", path.join(directory, "sub", "own"))))
    return;
  const sub = await root.openRoot!("sub");
  try {
    // The parent root would follow this link; the sub-root refuses it.
    assert.equal(
      (await readFileBounded(root, path.join("sub", "sibling"), 8)).toString(),
      "inside",
    );
    await assert.rejects(readFileBounded(sub, "sibling", 8), {
      message: "open sibling: openat sibling: path escapes from parent",
    });
    await assert.rejects(readFileBounded(sub, "../input", 8), {
      message: "open ../input: openat ../input: path escapes from parent",
    });
    assert.equal((await readFileBounded(sub, "own", 8)).toString(), "nested");
    const file = await sub.open("own");
    assert.equal(file.name, path.join(directory, "sub", "own"));
    await file.close();
  } finally {
    await sub.close();
  }
  // Closing the sub-root leaves the parent open.
  assert.equal((await readFileBounded(root, "input", 8)).toString(), "inside");
  await assert.rejects(root.openRoot!("input"), {
    message: "openat input: not a directory",
  });
});

test("opened file reads the same descriptor after pathname replacement", async (t) => {
  const { root, directory } = await fixture(t);
  const file = await root.open("input");
  await fs.rename(
    path.join(directory, "input"),
    path.join(directory, "original"),
  );
  await fs.writeFile(path.join(directory, "input"), "replacement");
  assert.equal(
    (await readOpenedFileBounded(file, "input", 8)).toString(),
    "inside",
  );
});

test("negative: descriptor identity catches a swap restored before path revalidation", async (t) => {
  const { root, directory, base } = await fixture(t);
  const filename = path.join(directory, "input");
  const saved = path.join(directory, "saved");
  const outside = path.join(base, "outside");
  const originalOpen = fs.open;
  let closes = 0;
  t.mock.method(fs, "open", async (...args: Parameters<typeof fs.open>) => {
    if (args[0] !== filename) return originalOpen(...args);
    await fs.rename(filename, saved);
    await fs.rename(outside, filename);
    const file = await originalOpen(...args);
    const close = file.close.bind(file);
    t.mock.method(file, "close", async () => {
      closes++;
      await close();
    });
    await fs.rename(filename, outside);
    await fs.rename(saved, filename);
    return file;
  });
  let data: Buffer | undefined;
  await assert.rejects(
    async () => {
      data = await readFileBounded(root, "input", 20);
    },
    { message: "open input: openat input: path changed during rooted open" },
  );
  assert.equal(data, undefined);
  assert.equal(closes, 1);
});

test("negative: path revalidation catches replacement after the descriptor was opened", async (t) => {
  const { root, directory } = await fixture(t);
  const filename = path.join(directory, "input");
  const originalOpen = fs.open;
  t.mock.method(fs, "open", async (...args: Parameters<typeof fs.open>) => {
    const file = await originalOpen(...args);
    if (args[0] === filename) {
      await fs.rename(filename, path.join(directory, "saved"));
      await fs.writeFile(filename, "replacement");
    }
    return file;
  });
  await assert.rejects(readFileBounded(root, "input", 20), {
    message: "open input: openat input: path changed during rooted open",
  });
});

test("negative: replaced root is rejected instead of adopting the new namespace", async (t) => {
  const { root, directory, base } = await fixture(t);
  await fs.rename(directory, path.join(base, "old-root"));
  await fs.mkdir(directory);
  await fs.writeFile(path.join(directory, "input"), "replacement");
  await assert.rejects(readFileBounded(root, "input", 20), {
    message: "open input: openat input: path changed during rooted open",
  });
});

test("native parent-component semantics follow Go's host behavior", async (t) => {
  const { root, directory } = await fixture(t);
  await fs.mkdir(path.join(directory, "sub"));
  assert.equal(
    (await readFileBounded(root, "sub/../input", 8)).toString(),
    "inside",
  );
  if (process.platform === "win32")
    assert.equal(
      (await readFileBounded(root, "missing/../input", 8)).toString(),
      "inside",
    );
  else
    await assert.rejects(
      readFileBounded(root, "missing/../input", 8),
      (error) => isNotExist(error),
    );
});

test(
  "native Windows Root preserves Go path-cleaning file bytes and directory identities",
  {
    skip:
      process.platform !== "win32" ? "native Windows path semantics" : false,
  },
  async (t) => {
    const { root, directory } = await fixture(t);
    await fs.mkdir(path.join(directory, "sub"));
    await fs.writeFile(path.join(directory, "sub", "input"), "nested");
    // Native Go 1.27.3 os.Root observations; terminal dots and spaces are not POSIX normalization.
    const cases = [
      { name: "input", target: "input", directory: false },
      { name: "input.", target: "input", directory: false },
      { name: "input ", target: "input", directory: false },
      { name: "input..", target: "input", directory: false },
      { name: "input. ", target: "input", directory: false },
      { name: "missing/../input", target: "input", directory: false },
      { name: "sub.", target: "sub", directory: true },
      { name: "sub ", target: "sub", directory: true },
      { name: ".. ", target: ".", directory: true },
      { name: "...", target: ".", directory: true },
    ];
    for (const expected of cases) {
      await t.test(JSON.stringify(expected.name), async () => {
        await assert.doesNotReject(async () => {
          const file = await root.open(expected.name);
          let consumed = false;
          try {
            const actual = await file.stat({ bigint: true });
            const target = await fs.stat(
              path.join(directory, expected.target),
              { bigint: true },
            );
            assert.equal(actual.isDirectory(), expected.directory);
            assert.equal(actual.isFile(), !expected.directory);
            assert.equal(actual.dev, target.dev);
            assert.equal(actual.ino, target.ino);
            if (!expected.directory) {
              consumed = true;
              assert.equal(
                (
                  await readOpenedFileBounded(file, expected.name, 8)
                ).toString(),
                "inside",
              );
            }
          } finally {
            if (!consumed) await file.close();
          }
        });
      });
    }
  },
);

test(
  "negative: native Windows Root preserves Go rejection of intermediate special components",
  {
    skip:
      process.platform !== "win32" ? "native Windows path semantics" : false,
  },
  async (t) => {
    const { root, directory } = await fixture(t);
    await fs.mkdir(path.join(directory, "sub"));
    await fs.writeFile(path.join(directory, "sub", "input"), "nested");
    const missingPath = "The system cannot find the path specified.";
    const invalidName =
      "The filename, directory name, or volume label syntax is incorrect.";
    const cases = [
      { name: "input./", text: missingPath, missing: true },
      {
        name: "input /",
        text: "The system cannot find the file specified.",
        missing: true,
      },
      { name: ".../input", text: missingPath, missing: true },
      { name: "sub/.. /input", text: missingPath, missing: true },
      { name: "sub/.../input", text: missingPath, missing: true },
      { name: "input?", text: invalidName, missing: false },
      { name: "sub/?/../input", text: invalidName, missing: false },
    ];
    for (const expected of cases) {
      await t.test(`negative: ${JSON.stringify(expected.name)}`, async () => {
        await assert.rejects(
          readFileBounded(root, expected.name, 8),
          (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.equal(
              error.message,
              `open ${expected.name}: openat ${expected.name}: ${expected.text}`,
            );
            assert.equal(isNotExist(error), expected.missing);
            return true;
          },
        );
      });
    }
  },
);

test(
  "negative: native Windows trailing-separator link target cannot open regular-file bytes",
  {
    skip:
      process.platform !== "win32" ? "native Windows link semantics" : false,
  },
  async (t) => {
    const { root, directory } = await fixture(t);
    const alias = path.join(directory, "alias");
    if (!(await symlink(t, "input/", alias, "file"))) return;
    assert.equal(await fs.readlink(alias), "input\\");
    let data: Buffer | undefined;
    await assert.rejects(
      async () => {
        data = await readFileBounded(root, "alias", 8);
      },
      {
        message:
          "open alias: openat alias: The system cannot find the path specified.",
      },
    );
    assert.equal(data, undefined);
  },
);

test("negative: generic rooting rejects absolute names and empty paths", async (t) => {
  const { root, directory } = await fixture(t);
  const absolute = path.join(directory, "input");
  await assert.rejects(root.open(absolute), {
    message: `openat ${absolute}: path escapes from parent`,
  });
  await assert.rejects(root.open(""), { message: "openat : empty path" });
});

test(
  "negative: native Windows alias terminal slash requires a directory after expansion",
  {
    skip:
      process.platform !== "win32" ? "native Windows link semantics" : false,
  },
  async (t) => {
    const { root, directory } = await fixture(t);
    if (!(await symlink(t, "input", path.join(directory, "alias"), "file")))
      return;
    let data: Buffer | undefined;
    await assert.rejects(
      async () => {
        const file = await root.open("alias/");
        data = await readOpenedFileBounded(file, "alias/", 8);
      },
      {
        message: "openat alias/: The system cannot find the path specified.",
      },
    );
    assert.equal(data, undefined);
  },
);

test(
  "native Windows alias terminal dot still opens the regular file bytes",
  {
    skip:
      process.platform !== "win32" ? "native Windows link semantics" : false,
  },
  async (t) => {
    const { root, directory } = await fixture(t);
    if (!(await symlink(t, "input", path.join(directory, "alias"), "file")))
      return;
    const file = await root.open("alias/.");
    let consumed = false;
    try {
      const actual = await file.stat({ bigint: true });
      const target = await fs.stat(path.join(directory, "input"), {
        bigint: true,
      });
      assert.equal(actual.isFile(), true);
      assert.equal(actual.dev, target.dev);
      assert.equal(actual.ino, target.ino);
      consumed = true;
      assert.equal(
        (await readOpenedFileBounded(file, "alias/.", 8)).toString(),
        "inside",
      );
    } finally {
      if (!consumed) await file.close();
    }
  },
);

test(
  "negative: native Windows missing intermediate alias target reports path-not-found",
  {
    skip:
      process.platform !== "win32" ? "native Windows link semantics" : false,
  },
  async (t) => {
    const { root, directory } = await fixture(t);
    if (
      !(await symlink(
        t,
        "missing/child",
        path.join(directory, "broken"),
        "file",
      ))
    )
      return;
    await assert.rejects(root.open("broken"), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(
        error.message,
        "openat broken: The system cannot find the path specified.",
      );
      assert.equal(isNotExist(error), true);
      return true;
    });
  },
);

test("negative: generic root follows eight aliases but refuses a ninth", async (t) => {
  const { root, directory } = await fixture(t);
  for (let i = 1; i <= 9; i++)
    if (
      !(await symlink(
        t,
        i === 1 ? "input" : `link${i - 1}`,
        path.join(directory, `link${i}`),
      ))
    )
      return;
  assert.equal((await readFileBounded(root, "link8", 8)).toString(), "inside");
  await assert.rejects(readFileBounded(root, "link9", 8), {
    message: "open link9: openat link9: too many levels of symbolic links",
  });
});

test("negative: opening a file as a root refuses it and missing roots preserve absence", async (t) => {
  const { directory } = await fixture(t);
  const filename = path.join(directory, "input");
  await assert.rejects(openRoot(filename), {
    message: `open ${filename}: not a directory`,
  });
  await assert.rejects(openRoot(path.join(directory, "missing")), (error) =>
    isNotExist(error),
  );
});

test("negative: rooted directory reads preserve Go's uncleaned file name and host error", async (t) => {
  const { directory } = await fixture(t);
  await fs.mkdir(path.join(directory, "sub"));
  const root = await openRoot(directory + path.sep);
  t.after(() => root.close());
  const file = await root.open("sub/..");
  const name = directory + path.sep + "sub/..";
  const text =
    process.platform === "win32" ? "Incorrect function." : "is a directory";
  await assert.rejects(
    readOpenedFileBounded(file, "label", 8),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, `read label: read ${name}: ${text}`);
      assert.equal(isNotExist(error), false);
      assert.ok(error.cause instanceof Error);
      assert.ok(error.cause.cause instanceof Error);
      return true;
    },
  );
});

test("negative: closed rooted files preserve read then close errors", async (t) => {
  const { root, directory } = await fixture(t);
  const file = await root.open("./input");
  await file.close();
  const name = directory + path.sep + "./input";
  await assert.rejects(readOpenedFileBounded(file, "label", 8), {
    message: `read label: read ${name}: file already closed\nclose label: close ${name}: file already closed`,
  });
});

test("negative: callers may request read-only open modifiers but cannot create or truncate files", async (t) => {
  const { root, directory } = await fixture(t);
  const originalOpen = fs.open;
  let observed: string | number | undefined;
  t.mock.method(fs, "open", async (...args: Parameters<typeof fs.open>) => {
    if (args[0] === path.join(directory, "input")) observed = args[1];
    return originalOpen(...args);
  });
  const flags =
    constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0);
  const file = await root.open("input", flags);
  await file.close();
  assert.equal(observed, flags);
  await assert.rejects(root.open("input", constants.O_TRUNC), {
    message: "openat input: unsupported open flags",
  });
  assert.equal(
    (await fs.readFile(path.join(directory, "input"))).toString(),
    "inside",
  );
});

test(
  "native POSIX FIFO can be inspected without blocking when the caller requests it",
  { skip: process.platform === "win32" ? "POSIX FIFO capability" : false },
  async (t) => {
    const { directory } = await fixture(t);
    const fifo = path.join(directory, "fifo");
    const create = spawnSync("mkfifo", [fifo], {
      encoding: "utf8",
      timeout: 5000,
    });
    if (
      create.error &&
      (create.error as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      t.skip("mkfifo unavailable");
      return;
    }
    assert.equal(create.status, 0, create.stderr);
    const script = `import { constants } from 'node:fs'; import { openRoot } from ${JSON.stringify(new URL("./root.ts", import.meta.url).href)}; console.log(process.pid); const root = await openRoot(${JSON.stringify(directory)}); const file = await root.open('fifo', constants.O_RDONLY | constants.O_NONBLOCK); console.log((await file.stat()).isFIFO()); await file.close(); await root.close();`;
    const run = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      { encoding: "utf8", timeout: 5000, killSignal: "SIGKILL" },
    );
    const pid = Number(run.stdout.trim().split("\n")[0]);
    if (Number.isSafeInteger(pid) && pid > 0)
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    assert.equal(run.status, 0, `${run.error?.message ?? ""}\n${run.stderr}`);
    assert.equal(run.stdout.trim().split("\n").at(-1), "true");
  },
);
