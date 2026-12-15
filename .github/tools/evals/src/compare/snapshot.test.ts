import assert from "node:assert/strict";
import fs from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { spawn, spawnSync } from "node:child_process";
import { snapshotTree } from "./snapshot.ts";
import { snapshotSkip } from "./testing/snapshot.ts";
import { canSymlink } from "./fixture.ts";
import { canonicalTmpdir } from "./testing/tmp.ts";

function fixture(t: { after(fn: () => void): void }): string {
  const root = fs.mkdtempSync(join(canonicalTmpdir(), "snapshot-native-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test(
  "native snapshot separates regular envelope bytes from raw link metadata",
  { skip: snapshotSkip },
  (t) => {
    if (!canSymlink()) return t.skip("file symlink creation unavailable");
    const root = fixture(t);
    fs.symlinkSync("missing", join(root, "link"), "file");
    const target = fs.readlinkSync(join(root, "link"));
    fs.writeFileSync(join(root, "envelope"), `symlink -> ${target}`);
    const files = snapshotTree(root);
    assert.deepEqual(files.get("link"), {
      kind: "symlink",
      bytes: Buffer.from(target),
    });
    assert.deepEqual(files.get("envelope"), {
      kind: "file",
      bytes: Buffer.from(`symlink -> ${target}`),
    });
  },
);

test(
  "Windows link metadata capture makes no connection to its pipe target",
  { skip: process.platform !== "win32", timeout: 15000 },
  async (t) => {
    if (!canSymlink()) return t.skip("file symlink creation unavailable");
    const root = fixture(t),
      receipt = join(root, "receipt");
    const pipe = `\\\\.\\pipe\\agentics-snapshot-test-${process.pid}-${Date.now()}`;
    const server = spawn(
      process.execPath,
      [
        "-e",
        `
const fs=require('node:fs'), net=require('node:net');
const server=net.createServer(socket=>{fs.appendFileSync(process.argv[2],'connected\\n');socket.end();});
server.listen(process.argv[1],()=>process.stdout.write('ready\\n'));
`,
        pipe,
        receipt,
      ],
      { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    const timer = setTimeout(() => server.kill(), 10000);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.once("exit", () =>
          reject(new Error("pipe fixture exited before readiness")),
        );
        server.stdout.once("data", () => resolve());
      });
      fs.symlinkSync(pipe, join(root, "link"), "file");
      let files:
        Map<string, import("./snapshot-contract.ts").SnapshotEntry> | undefined;
      let failure: unknown;
      try {
        files = snapshotTree(root);
      } catch (error) {
        failure = error;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(
        fs.existsSync(receipt),
        false,
        "snapshot connected to a link target",
      );
      if (failure) throw failure;
      assert.equal(
        files?.get("link")?.bytes.toString(),
        `${fs.readlinkSync(join(root, "link"))}`,
      );
    } finally {
      clearTimeout(timer);
      server.kill();
      if (server.exitCode === null)
        await new Promise((resolve) => server.once("exit", resolve));
    }
  },
);

test(
  "snapshot retains binary bytes, empty files and nested git names",
  { skip: snapshotSkip },
  (t) => {
    const root = fixture(t);
    fs.mkdirSync(join(root, "nested", ".git"), { recursive: true });
    fs.writeFileSync(
      join(root, "nested", ".git", "data"),
      Buffer.from([0, 255, 10]),
    );
    fs.writeFileSync(join(root, "empty"), "");
    const files = snapshotTree(root);
    assert.deepEqual(
      files.get("nested/.git/data")?.bytes,
      Buffer.from([0, 255, 10]),
    );
    assert.equal(files.get("empty")?.bytes.length, 0);
    assert.equal(snapshotTree(root, { exclude: ["nested"] }).size, 1);
    fs.writeFileSync(join(root, "empty"), "handles released");
  },
);

test(
  "snapshot records outside links without reading their targets",
  { skip: snapshotSkip },
  (t) => {
    if (!canSymlink()) return t.skip("file symlink creation unavailable");
    const root = fixture(t),
      outside = fixture(t);
    fs.writeFileSync(join(outside, "secret"), "must not read");
    const target = join(outside, "secret");
    fs.symlinkSync(target, join(root, "link"), "file");
    fs.symlinkSync(join(outside, "absent"), join(root, "broken"), "file");
    const files = snapshotTree(root);
    assert.equal(
      files.get("link")?.bytes.toString(),
      `${fs.readlinkSync(join(root, "link"))}`,
    );
    assert.equal(
      files.get("broken")?.bytes.toString(),
      `${fs.readlinkSync(join(root, "broken"))}`,
    );
    assert.equal(files.size, 2);
  },
);

test(
  "Windows link metadata preserves explicit namespace spelling",
  { skip: process.platform !== "win32" },
  (t) => {
    if (!canSymlink()) return t.skip("file symlink creation unavailable");
    const root = fixture(t);
    fs.writeFileSync(join(root, "file"), "data");
    const target = `\\\\?\\${join(root, "file")}`;
    fs.symlinkSync(target, join(root, "explicit"), "file");
    assert.equal(
      snapshotTree(root).get("explicit")?.bytes.toString(),
      `${fs.readlinkSync(join(root, "explicit"))}`,
    );
  },
);

test(
  "snapshot rejects root paths traversing directory links",
  { skip: snapshotSkip },
  (t) => {
    const root = fixture(t),
      outside = fixture(t);
    fs.mkdirSync(join(outside, "sub"));
    try {
      fs.symlinkSync(
        outside,
        join(root, "alias"),
        process.platform === "win32" ? "junction" : "dir",
      );
    } catch (error) {
      if (
        ["EPERM", "EACCES"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        return t.skip("directory links unavailable");
      throw error;
    }
    fs.writeFileSync(join(outside, "sub", "control"), "ok");
    assert.equal(
      snapshotTree(join(outside, "sub")).get("control")?.bytes.toString(),
      "ok",
    );
    assert.throws(
      () => snapshotTree(join(root, "alias", "sub")),
      /SNAPSHOT_ANCESTOR:/,
    );
  },
);

test(
  "oversized files fail without leaking handles or returning partial evidence",
  { skip: snapshotSkip },
  (t) => {
    const root = fixture(t),
      file = join(root, "large");
    const fd = fs.openSync(file, "w");
    try {
      fs.ftruncateSync(fd, 64 * 1024 * 1024 + 1);
    } finally {
      fs.closeSync(fd);
    }
    assert.throws(() => snapshotTree(root), /SNAPSHOT_FILE_LIMIT:/);
    fs.rmSync(file);
    fs.writeFileSync(join(root, "small"), "ok");
    assert.equal(snapshotTree(root).get("small")?.bytes.toString(), "ok");
  },
);

import { decodeByteString } from "../encoding/byte-string.ts";

test(
  "negative: Windows snapshot preserves native surrogate names",
  { skip: process.platform !== "win32" },
  (t) => {
    const root = fixture(t);
    const script =
      '$r=$env:S4_PROBE_ROOT; [IO.File]::WriteAllText((Join-Path $r ([string][char]0xdcfe + ".txt")),"surrogate"); [IO.File]::WriteAllText((Join-Path $r ([string][char]0xfffd + ".txt")),"replacement")';
    const child = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-Command", script],
      { encoding: "utf8", env: { ...process.env, S4_PROBE_ROOT: root } },
    );
    assert.equal(child.status, 0, child.stderr);
    const result = snapshotTree(root);
    assert.deepEqual(
      result.get(
        decodeByteString(
          Buffer.from([0xed, 0xb3, 0xbe, 0x2e, 0x74, 0x78, 0x74]),
        ),
      ),
      { kind: "file", bytes: Buffer.from("surrogate") },
    );
    assert.deepEqual(result.get("�.txt"), {
      kind: "file",
      bytes: Buffer.from("replacement"),
    });
    assert.equal(result.size, 2);
    const excluded = snapshotTree(root, {
      exclude: [
        decodeByteString(
          Buffer.from([0xed, 0xb3, 0xbe, 0x2e, 0x74, 0x78, 0x74]),
        ),
      ],
    });
    assert.equal(excluded.size, 1);
    assert.equal(excluded.get("�.txt")?.bytes.toString(), "replacement");
  },
);

test(
  "negative: Windows snapshot preserves native surrogate link target bytes",
  { skip: process.platform !== "win32" },
  (t) => {
    if (!canSymlink()) return t.skip("file symlink creation unavailable");
    const root = fixture(t);
    const script = `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class LinkProbe { [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool CreateSymbolicLinkW(string link, string target, int flags); }'; $target=[string][char]0xdcfe + '.txt'; if (-not [LinkProbe]::CreateSymbolicLinkW((Join-Path $env:S4_PROBE_ROOT 'link'), $target, 2)) { exit 1 }`;
    const child = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-Command", script],
      {
        encoding: "utf8",
        env: { ...process.env, S4_PROBE_ROOT: root },
      },
    );
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(snapshotTree(root).get("link"), {
      kind: "symlink",
      bytes: Buffer.from([0xed, 0xb3, 0xbe, 0x2e, 0x74, 0x78, 0x74]),
    });
  },
);

test(
  "negative: snapshot retains distinct raw filename and link bytes",
  { skip: process.platform !== "linux" || snapshotSkip },
  (t) => {
    const root = fixture(t);
    const names = [Buffer.from([0xfe]), Buffer.from([0xff]), Buffer.from("�")];
    for (const [i, name] of names.entries())
      fs.writeFileSync(
        Buffer.concat([Buffer.from(root + "/"), name]),
        "value-" + i,
      );
    fs.symlinkSync(names[0]!, join(root, "alias"));
    const result = snapshotTree(root);
    for (const [i, name] of names.entries())
      assert.deepEqual(result.get(decodeByteString(name)), {
        kind: "file",
        bytes: Buffer.from("value-" + i),
      });
    assert.deepEqual(result.get("alias"), { kind: "symlink", bytes: names[0] });
  },
);
