import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import childProcess, { spawnSync } from "node:child_process";
import { test, type TestContext } from "node:test";
import {
  fixtureTempDir,
  probeRawNames,
  createFixtureTree,
  inspectFixtureTree,
  createWindowsSymlinkUnits,
  withWindowsHandle,
  withOwnedAclDeny,
  OwnedAclCapabilityError,
  isSymlinkCapabilityError,
  createPosixFixtureTree,
  inspectPosixFixtureTree,
  readPosixFixtureFile,
  removePosixFixtureTree,
  runWithFdLimit,
  windowsDriveEnvironment,
  withWindowsDriveEnvironment,
} from "./fs-fixtures.ts";
import {
  backupSkipReason,
  operationFailure,
} from "../../testing/windows-capability.ts";

test("only native symlink capability failures permit an alias omission", () => {
  for (const nativeCode of [5, 50, 1314])
    assert.equal(
      isSymlinkCapabilityError(
        Object.assign(new Error("native failure"), { nativeCode }),
      ),
      true,
    );
  for (const error of [
    new Error("timeout"),
    Object.assign(new Error("malformed"), { nativeCode: "1314" }),
    Object.assign(new Error("invalid name"), { nativeCode: 123 }),
    Object.assign(new Error("flags"), { nativeCode: 87 }),
  ])
    assert.equal(isSymlinkCapabilityError(error), false);
});

test(
  "raw-name capability is volume-local, exact and only classifies EILSEQ",
  { skip: process.platform === "win32" },
  async (t) => {
    const base = await scratch(t);
    await fs.writeFile(path.join(base, "sentinel"), "unchanged");
    const names = [
      Buffer.from([0xfe]),
      Buffer.from([0xff]),
      Buffer.from([0xe2, 0x82]),
    ];
    const observed = await probeRawNames(base, names);
    assert.deepEqual(
      observed.map((row) => row.name),
      names.map((name) => name.toString("base64")),
    );
    for (const row of observed) {
      assert.ok(["preserved", "EILSEQ"].includes(row.file));
      assert.ok(["preserved", "EILSEQ"].includes(row.directory));
      assert.ok(["preserved", "EILSEQ"].includes(row.symlink));
    }
    assert.deepEqual(await probeRawNames(base, [Buffer.from("£")]), [
      {
        name: "wqM=",
        file: "preserved",
        directory: "preserved",
        symlink: "preserved",
      },
    ]);
    const write = fs.writeFile.bind(fs);
    const rejectedWrite = t.mock.method(
      fs,
      "writeFile",
      async (...args: Parameters<typeof fs.writeFile>) => {
        if (Buffer.isBuffer(args[0]))
          throw Object.assign(new Error("native refusal"), { code: "EILSEQ" });
        return write(...args);
      },
    );
    assert.deepEqual(await probeRawNames(base, [Buffer.from("£")]), [
      {
        name: "wqM=",
        file: "EILSEQ",
        directory: "preserved",
        symlink: "preserved",
      },
    ]);
    rejectedWrite.mock.restore();
    const denied = Object.assign(new Error("not a filename capability"), {
      code: "EACCES",
    });
    t.mock.method(fs, "writeFile", async () => {
      throw denied;
    });
    await assert.rejects(
      probeRawNames(base, names),
      (error) => error === denied,
    );
    t.mock.restoreAll();
    assert.deepEqual(await fs.readdir(base), ["sentinel"]);
    assert.equal(
      await fs.readFile(path.join(base, "sentinel"), "utf8"),
      "unchanged",
    );
  },
);

test("ACL setup retains its precise unsupported disposition without swallowing action or restoration failure", async (t) => {
  const base = await fs.mkdtemp(
    path.join(fixtureTempDir(), "agentics-acl-capability-"),
  );
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  await assert.rejects(
    withOwnedAclDeny(
      {
        name: base,
        rights: "CreateDirectories",
        native: async () => ({ unsupported: "setter access denied" }),
      },
      async () => assert.fail("unsupported setup ran action"),
    ),
    OwnedAclCapabilityError,
  );
  const failure = new Error("native transport failed");
  await assert.rejects(
    withOwnedAclDeny(
      {
        name: base,
        rights: "CreateDirectories",
        native: async () => {
          throw failure;
        },
      },
      async () => assert.fail(),
    ),
    (error) => error === failure,
  );
  await assert.rejects(
    withOwnedAclDeny(
      {
        name: base,
        rights: "CreateDirectories",
        native: async (_source, request) =>
          (request as { restore: boolean }).restore
            ? { unsupported: "restore denied" }
            : { sddl: "owned-original" },
      },
      async () => {},
    ),
    (error) =>
      error instanceof Error &&
      !(error instanceof OwnedAclCapabilityError) &&
      /restore/.test(error.message),
  );
});

test("fixture bases resolve ambient temporary-directory aliases before root auditing", async (t) => {
  const base = await fs.mkdtemp(path.join(tmpdir(), "agentics-temp-alias-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const actual = path.join(base, "actual"),
    alias = path.join(base, "alias");
  await fs.mkdir(actual);
  await fs.symlink(
    actual,
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  const key = process.platform === "win32" ? "TEMP" : "TMPDIR",
    previous = process.env[key];
  process.env[key] = alias;
  try {
    assert.equal(fixtureTempDir(), await fs.realpath(actual));
    assert.notEqual(fixtureTempDir(), tmpdir());
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
});

test(
  "Windows drive controller passes declared state to real Node and native full-path children",
  { skip: process.platform !== "win32" },
  async (t) => {
    const base = await scratch(t),
      cwd = path.join(base, "日本 cwd");
    await fs.mkdir(cwd);
    const environment = windowsDriveEnvironment();
    assert.equal(Object.keys(environment).length, 26);
    for (let code = 65; code <= 90; code++) {
      const drive = String.fromCharCode(code);
      assert.equal(environment[`=${drive}:`], `${drive}:\\`);
    }
    const original = childProcess.spawnSync;
    await withWindowsDriveEnvironment(environment, async () => {
      const node = spawnSync(
        process.execPath,
        [
          "-e",
          "console.log(JSON.stringify({drives:Object.fromEntries(Array.from({length:26},(_,i)=>{const key='='+String.fromCharCode(65+i)+':';return [key,process.env[key]]})),marker:process.env.AGENTICS_FIXTURE_CONTROL,cwd:process.cwd()}))",
        ],
        {
          cwd,
          encoding: "utf8",
          windowsHide: true,
          timeout: 10000,
          env: {
            ...process.env,
            "=z:": "Z:\\wrong",
            AGENTICS_FIXTURE_CONTROL: "keep",
          },
        },
      );
      assert.equal(node.status, 0, node.stderr);
      assert.deepEqual(JSON.parse(node.stdout), {
        drives: environment,
        marker: "keep",
        cwd,
      });
      const script = String.raw`
$ErrorActionPreference='Stop'
[Console]::InputEncoding=New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class FixtureDriveProbe {
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)] static extern uint GetFullPathNameW(string name,uint size,StringBuilder output,IntPtr part);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)] static extern uint GetEnvironmentVariableW(string name,StringBuilder output,uint size);
 public static string Path(string name){var b=new StringBuilder(32768);uint n=GetFullPathNameW(name,(uint)b.Capacity,b,IntPtr.Zero);if(n==0||n>=b.Capacity)throw new Exception("native full path failure");return b.ToString();}
 public static string EnvironmentValue(string name){var b=new StringBuilder(32768);uint n=GetEnvironmentVariableW(name,b,(uint)b.Capacity);if(n==0||n>=b.Capacity)throw new Exception("native drive environment missing");return b.ToString();}
}
'@
$request=ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$drives=@{}
foreach($letter in 65..90){$key='='+[char]$letter+':';$drives[$key]=[FixtureDriveProbe]::EnvironmentValue($key)}
$paths=@($request.names | ForEach-Object {[FixtureDriveProbe]::Path([string]$_)})
ConvertTo-Json -Depth 4 -Compress -InputObject @{drives=$drives;paths=$paths}
`;
      const drive = path.win32.parse(cwd).root.slice(0, 2);
      const native = childProcess.spawnSync(
        path.join(
          process.env.SystemRoot ?? process.env.SYSTEMROOT!,
          "System32/WindowsPowerShell/v1.0/powershell.exe",
        ),
        [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-EncodedCommand",
          Buffer.from(script, "utf16le").toString("base64"),
        ],
        {
          cwd,
          encoding: "utf8",
          windowsHide: true,
          timeout: 10000,
          maxBuffer: 1024 * 1024,
          input: JSON.stringify({
            names: [`${drive}leaf`, "\\leaf", "Z:leaf"],
          }),
        },
      );
      assert.equal(native.status, 0, native.stderr);
      const actual = JSON.parse(native.stdout);
      assert.deepEqual(actual.drives, environment);
      assert.deepEqual(actual.paths, [
        path.join(cwd, "leaf"),
        `${drive}\\leaf`,
        "Z:\\leaf",
      ]);
    });
    assert.equal(childProcess.spawnSync, original);
    assert.equal(spawnSync, original);
  },
);

test(
  "negative: Windows drive scopes reject overlap and restore both bindings after failure",
  { skip: process.platform !== "win32" },
  async () => {
    const original = childProcess.spawnSync,
      failure = new Error("drive action failed");
    await assert.rejects(
      withWindowsDriveEnvironment(windowsDriveEnvironment(), async () => {
        assert.notEqual(childProcess.spawnSync, original);
        assert.equal(spawnSync, childProcess.spawnSync);
        await assert.rejects(
          withWindowsDriveEnvironment(
            windowsDriveEnvironment(),
            async () => {},
          ),
          /drive environment scope already active/,
        );
        throw failure;
      }),
      (error) => error === failure,
    );
    assert.equal(childProcess.spawnSync, original);
    assert.equal(spawnSync, original);
  },
);

async function scratch(t: TestContext) {
  const base = await fs.mkdtemp(
    path.join(fixtureTempDir(), "agentics-oracle-fixture-"),
  );
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  return base;
}

test("independent fixtures preserve empty directories, binary bytes, modes and raw links", async (t) => {
  const base = await scratch(t);
  const raw = Buffer.from(
    process.platform === "win32" ? "edb3be" : "fe",
    "hex",
  );
  const capability =
    process.platform === "win32"
      ? undefined
      : (await probeRawNames(base, [raw]))[0]!;
  for (const [label, name] of [
    ["portable UTF8", Buffer.from("£")],
    ["physical raw name", raw],
  ] as const)
    await t.test(
      label,
      {
        skip:
          label === "physical raw name" && capability?.file === "EILSEQ"
            ? "volume rejects physical FE file with EILSEQ; portable bytes/modes/link assertions still run"
            : false,
      },
      async () => {
        const root = path.join(base, label);
        await createFixtureTree(root, [
          { kind: "directory", name: Buffer.from("empty"), mode: 0o711 },
          {
            kind: "file",
            name,
            data: Buffer.from([0, 255, 13, 10]),
            mode: 0o640,
          },
          { kind: "symlink", name: Buffer.from("alias"), target: name },
        ]);
        const summary = await inspectFixtureTree(root);
        assert.deepEqual(
          summary.map(({ name, kind }) => [name, kind]),
          [
            [Buffer.from("alias").toString("base64"), "symlink"],
            [Buffer.from("empty").toString("base64"), "directory"],
            [name.toString("base64"), "file"],
          ],
        );
        assert.equal(summary[0]!.target, name.toString("base64"));
        assert.equal(
          summary[2]!.data,
          Buffer.from([0, 255, 13, 10]).toString("base64"),
        );
        if (process.platform !== "win32") {
          assert.equal(summary[1]!.mode, 0o711);
          assert.equal(summary[2]!.mode, 0o640);
        }
        await fs.unlink(path.join(root, "alias"));
        assert.equal(
          (await inspectFixtureTree(root)).length,
          2,
          "removed entries stay absent",
        );
      },
    );
  if (process.platform !== "win32")
    await t.test(
      "raw symlink target bytes do not require a raw directory entry",
      async () => {
        const root = path.join(base, "raw-target");
        await createFixtureTree(root, [
          { kind: "symlink", name: Buffer.from("alias"), target: raw },
        ]);
        assert.equal(
          (await inspectFixtureTree(root))[0]!.target,
          raw.toString("base64"),
        );
      },
    );
});

test("negative: fixture recipes reject escape names before creating any entry", async (t) => {
  const base = await scratch(t);
  const root = path.join(base, "fixture");
  await assert.rejects(
    createFixtureTree(root, [
      { kind: "file", name: Buffer.from("first"), data: Buffer.from("never") },
      {
        kind: "file",
        name: Buffer.from("../outside"),
        data: Buffer.from("never"),
      },
    ]),
    /invalid fixture component/,
  );
  await assert.rejects(fs.lstat(root), { code: "ENOENT" });
  assert.deepEqual(await fs.readdir(base), []);
});

test(
  "Linux fixture recipes apply restrictive directory modes after constructing descendants",
  { skip: process.platform !== "linux" },
  async (t) => {
    const base = await scratch(t);
    for (const [label, create] of [
      ["ordinary", createFixtureTree],
      ["deep", createPosixFixtureTree],
    ] as const) {
      const root = path.join(base, label);
      await create(root, [
        { kind: "directory", name: Buffer.from("locked"), mode: 0o111 },
        {
          kind: "file",
          name: Buffer.from("locked/leaf"),
          data: Buffer.from("locked-data"),
        },
      ]);
      assert.equal(
        (await fs.stat(path.join(root, "locked"))).mode & 0o777,
        0o111,
      );
      if (process.getuid!() !== 0)
        await assert.rejects(
          readPosixFixtureFile(root, Buffer.from("locked/leaf")),
          { code: "EACCES" },
        );
      await fs.chmod(path.join(root, "locked"), 0o700);
      assert.equal(
        (await readPosixFixtureFile(
          root,
          Buffer.from("locked/leaf"),
        ))!.toString(),
        "locked-data",
      );
      await removePosixFixtureTree(root);
    }
  },
);

test("negative: fixture creation refuses an existing symlink parent", async (t) => {
  const base = await scratch(t);
  const root = path.join(base, "fixture"),
    outside = path.join(base, "outside");
  await fs.mkdir(root);
  await fs.mkdir(outside);
  await fs.symlink(
    outside,
    path.join(root, "parent"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await assert.rejects(
    createFixtureTree(root, [
      {
        kind: "file",
        name: Buffer.from("parent/escape"),
        data: Buffer.from("never"),
      },
    ]),
    /fixture parent is not an ordinary directory/,
  );
  assert.deepEqual(await fs.readdir(outside), []);
});

test(
  "native Windows raw symlink targets retain exact UTF16 units and distinct physical names",
  { skip: process.platform !== "win32" },
  async (t) => {
    const base = await scratch(t);
    const raw = Buffer.concat([
      Buffer.from(base + path.sep),
      Buffer.from("edb3be2e6d64", "hex"),
    ]);
    await fs.writeFile(raw, "raw");
    await fs.writeFile(path.join(base, "�.md"), "replacement");
    await createWindowsSymlinkUnits({
      link: path.join(base, "alias"),
      targetUnits: [0xdcfe, 46, 109, 100],
      directory: false,
    });
    assert.deepEqual(
      await fs.readlink(path.join(base, "alias"), { encoding: "buffer" }),
      Buffer.from("edb3be2e6d64", "hex"),
    );
    assert.equal(await fs.readFile(path.join(base, "alias"), "utf8"), "raw");
    assert.equal(
      await fs.readFile(path.join(base, "�.md"), "utf8"),
      "replacement",
    );
    assert.deepEqual(
      (await fs.readdir(base, { encoding: "buffer" }))
        .map((name) => name.toString("hex"))
        .sort(),
      ["616c696173", "edb3be2e6d64", "efbfbd2e6d64"],
    );
  },
);

test(
  "native Windows held handles distinguish share-delete, deny-delete and exclusive read",
  { skip: process.platform !== "win32", timeout: 60_000 },
  async (t) => {
    const base = await scratch(t);
    for (const [label, access, share, holdSource] of [
      ["shared", "readwrite", 7, false],
      ["destination", "read", 3, false],
      ["source", "read", 3, true],
      ["exclusive", "read", 0, false],
    ] as const) {
      await t.test(label, async (t) => {
        const source = path.join(base, label + "-source"),
          target = path.join(base, label + "-target");
        await fs.writeFile(source, "new");
        await fs.writeFile(target, "old");
        let pid = 0;
        await withWindowsHandle(
          { name: holdSource ? source : target, access, share },
          async (held) => {
            pid = held.pid;
            process.kill(pid, 0);
            if (label === "shared") {
              // Node rename uses MoveFileEx, which cannot replace an open destination.
              // Unlink exercises the holder's delete share without using the SUT's NT rename.
              await fs.unlink(target);
            } else if (label === "exclusive") {
              // An elevated token with a backup privilege reads a share-none
              // file, so probe the subject's own read while the holder is live.
              const probe = await operationFailure(() => fs.readFile(target));
              const busy =
                (probe?.error as NodeJS.ErrnoException | undefined)?.code ===
                "EBUSY";
              await t.test(
                "exclusive read is refused",
                {
                  skip: backupSkipReason(
                    busy,
                    "the share-none holder's read refusal",
                  ),
                },
                async () => {
                  await assert.rejects(fs.readFile(target), { code: "EBUSY" });
                },
              );
            } else await assert.rejects(fs.rename(source, target));
            assert.equal(
              (await held.read()).toString(),
              holdSource ? "new" : "old",
            );
          },
        );
        assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
        if (label !== "shared")
          assert.equal(await fs.readFile(target, "utf8"), "old");
      });
    }
  },
);

test(
  "negative: native held-handle cleanup survives callback failure",
  { skip: process.platform !== "win32" },
  async (t) => {
    const base = await scratch(t),
      file = path.join(base, "input");
    await fs.writeFile(file, "input");
    const failure = new Error("owned callback failed");
    let pid = 0;
    await assert.rejects(
      withWindowsHandle(
        { name: file, access: "read", share: 0 },
        async (held) => {
          pid = held.pid;
          throw failure;
        },
      ),
      (error) => error === failure,
    );
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    assert.equal(await fs.readFile(file, "utf8"), "input");
  },
);

test(
  "native ACL denial is live and restored after failure",
  { skip: process.platform !== "win32", timeout: 30_000 },
  async (t) => {
    const base = await scratch(t),
      parent = path.join(base, "deny");
    await fs.mkdir(parent);
    const failure = new Error("callback");
    const denied = (outcome: { error: unknown } | undefined) =>
      ["EPERM", "EACCES"].includes(
        (outcome?.error as NodeJS.ErrnoException | undefined)?.code ?? "",
      );
    await assert.rejects(
      withOwnedAclDeny(
        { name: parent, rights: "CreateDirectories" },
        async () => {
          // An elevated token with a backup privilege can create under the deny.
          // Probe the subject's own create, and remove what it made so the
          // restoration checks below see the tree the test started with.
          const child = path.join(parent, "child");
          const probe = await operationFailure(() => fs.mkdir(child));
          if (probe === undefined) await fs.rmdir(child);
          await t.test(
            "create is denied while the ACE is live",
            {
              skip: backupSkipReason(
                denied(probe),
                "the CreateDirectories deny (the restored-after-failure check cannot observe a denial here)",
              ),
            },
            async () => {
              await assert.rejects(fs.mkdir(child), (error) =>
                ["EPERM", "EACCES"].includes(
                  (error as NodeJS.ErrnoException).code!,
                ),
              );
              assert.deepEqual(await fs.readdir(parent), []);
            },
          );
          throw failure;
        },
      ),
      (error) => error === failure,
    );
    await fs.mkdir(path.join(parent, "child"));
    assert.deepEqual(await fs.readdir(parent), ["child"]);
    const file = path.join(base, "private");
    await fs.writeFile(file, "private");
    await withOwnedAclDeny({ name: file, rights: "ReadData" }, async () => {
      const probe = await operationFailure(() => fs.readFile(file));
      await t.test(
        "read is denied while the ACE is live",
        { skip: backupSkipReason(denied(probe), "the ReadData deny") },
        async () => {
          await assert.rejects(fs.readFile(file), (error) =>
            ["EPERM", "EACCES"].includes(
              (error as NodeJS.ErrnoException).code!,
            ),
          );
        },
      );
    });
    assert.equal(await fs.readFile(file, "utf8"), "private");
  },
);

test(
  "negative: a native holder deadline releases its handle while the action is pending",
  { skip: process.platform !== "win32", timeout: 15_000 },
  async (t) => {
    const base = await scratch(t),
      file = path.join(base, "input");
    await fs.writeFile(file, "input");
    let pid = 0;
    await assert.rejects(
      withWindowsHandle(
        { name: file, access: "read", share: 0, timeoutMs: 4000 },
        async (held) => {
          pid = held.pid;
          return new Promise<void>(() => {});
        },
      ),
      /exceeded its deadline/,
    );
    assert.ok(pid > 0);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    assert.equal(await fs.readFile(file, "utf8"), "input");
  },
);

test(
  "Linux deep fixtures create, inspect, read and remove paths beyond PATH_MAX independently",
  // A loaded hosted runner has needed over 30 s (and up to 60 s under contention) for these deep paths.
  { skip: process.platform !== "linux", timeout: 120_000 },
  async (t) => {
    const base = await scratch(t),
      root = path.join(base, "deep");
    const deep = Buffer.from(Array(22).fill("x".repeat(200)).join("/"));
    const raw = Buffer.concat([deep, Buffer.from([47, 254])]);
    const alias = Buffer.concat([deep, Buffer.from("/alias")]);
    assert.ok(raw.length > 4096);
    await createPosixFixtureTree(root, [
      {
        kind: "file",
        name: raw,
        data: Buffer.from([0, 254, 255]),
        mode: 0o640,
      },
      { kind: "directory", name: Buffer.from("empty"), mode: 0o711 },
      { kind: "symlink", name: alias, target: Buffer.from([254]) },
      {
        kind: "file",
        name: Buffer.from(Array(300).fill("d").join("/") + "/leaf"),
        data: Buffer.from("steps"),
      },
    ]);
    const entries = await inspectPosixFixtureTree(root);
    assert.equal(entries.filter((e) => e.kind === "directory").length, 323);
    assert.deepEqual(
      entries.find((e) => e.name === raw.toString("base64")),
      {
        name: raw.toString("base64"),
        kind: "file",
        data: Buffer.from([0, 254, 255]).toString("base64"),
        mode: 0o640,
      },
    );
    assert.equal(
      entries.find((e) => e.name === alias.toString("base64"))!.target,
      "/g==",
    );
    assert.equal(
      entries.find((e) => e.name === Buffer.from("empty").toString("base64"))!
        .mode,
      0o711,
    );
    assert.deepEqual(
      await readPosixFixtureFile(root, raw),
      Buffer.from([0, 254, 255]),
    );
    assert.equal(
      await readPosixFixtureFile(
        root,
        Buffer.concat([deep, Buffer.from("/absent")]),
      ),
      null,
    );
    await assert.rejects(
      readPosixFixtureFile(root, Buffer.concat([raw, Buffer.from("/child")])),
      { code: "ENOTDIR" },
    );
    await assert.rejects(readPosixFixtureFile(root, alias), { code: "ELOOP" });
    await removePosixFixtureTree(root);
    await assert.rejects(fs.lstat(root), { code: "ENOENT" });
  },
);

test(
  "Linux independent deep reads retain their FD baseline under limit40",
  { skip: process.platform !== "linux", timeout: 30_000 },
  async (t) => {
    const base = await scratch(t),
      root = path.join(base, "fd");
    const name = Buffer.from(Array(96).fill("d").join("/") + "/leaf");
    await createPosixFixtureTree(root, [
      { kind: "file", name, data: Buffer.from("fd-data") },
    ]);
    const helper = fileURLToPath(new URL("./fs-fixtures.ts", import.meta.url));
    const script = `import fs from 'node:fs/promises';import {pathToFileURL} from 'node:url';const {readPosixFixtureFile}=await import(pathToFileURL(process.argv[1]));const root=process.argv[2],name=Buffer.from(process.argv[3],'base64');await readPosixFixtureFile(root,name);const before=(await fs.readdir('/proc/self/fd')).length;for(let i=0;i<64;i++){const bytes=await readPosixFixtureFile(root,name);if(bytes.toString()!=='fd-data')throw Error('wrong bytes')}const after=(await fs.readdir('/proc/self/fd')).length;console.log(JSON.stringify({before,after}));`;
    try {
      const result = await runWithFdLimit({
        command: process.execPath,
        args: [
          "--input-type=module",
          "-e",
          script,
          helper,
          root,
          name.toString("base64"),
        ],
        limit: 40,
        timeoutMs: 25_000,
      });
      assert.equal(result.exitCode, 0, result.stderr.toString());
      const { before, after } = JSON.parse(result.stdout.toString());
      assert.equal(after, before);
    } finally {
      await removePosixFixtureTree(root);
    }
  },
);

test(
  "Linux FD controller execs actual Node with exact argv and a live limit",
  { skip: process.platform !== "linux" },
  async () => {
    const script =
      "const fs=require('node:fs');const line=fs.readFileSync('/proc/self/limits','utf8').split('\\n').find(x=>x.startsWith('Max open files'));console.log(JSON.stringify({line,args:process.argv.slice(1),umask:process.umask()}));process.stderr.write('exact stderr');";
    const result = await runWithFdLimit({
      command: process.execPath,
      args: ["-e", script, "quote' $() space", "日本"],
      limit: 40,
      timeoutMs: 5000,
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.signal, null);
    assert.equal(result.stderr.toString(), "exact stderr");
    const output = JSON.parse(result.stdout.toString());
    assert.match(output.line, /Max open files\s+40\s+40\s+files/);
    assert.deepEqual(output.args, ["quote' $() space", "日本"]);
    assert.equal(output.umask, 0o022);
  },
);

test(
  "negative: Linux FD controller kills only its current owned process on timeout",
  { skip: process.platform !== "linux" },
  async () => {
    let pid = 0;
    await assert.rejects(
      runWithFdLimit({
        command: process.execPath,
        args: [
          "-e",
          "process.stdout.write(String(process.pid));setInterval(()=>{},1000)",
        ],
        limit: 40,
        timeoutMs: 300,
      }),
      (error) => {
        const failure = error as Error & { pid: number };
        assert.match(failure.message, /exceeded.*deadline/);
        pid = failure.pid;
        return true;
      },
    );
    assert.ok(pid > 0);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  },
);
