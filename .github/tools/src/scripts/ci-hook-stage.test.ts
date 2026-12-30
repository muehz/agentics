import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { git } from "../conformance/testing/git-checkout.ts";
import { HOOK_BINARIES, pluginTarballName } from "../release/assets.ts";
import { ASSET_TAG as tag, assetDigest } from "../release/testing/assets.ts";
import { commitFiles, promotionRepo } from "../release/testing/support.ts";
import { stageHooks, windowsLauncher } from "./ci-hook-stage.ts";
import type { PublishedHooks } from "./ci-published-hooks.ts";

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

interface TarEntrySpec {
  name: string;
  typeflag: string;
  body?: Buffer;
}

function buildTar(
  entries: readonly TarEntrySpec[],
  trailer = Buffer.alloc(1024),
): Buffer {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    const body = entry.body ?? Buffer.alloc(0);
    const header = Buffer.alloc(512);
    header.write(entry.name, 0, 100, "utf8");
    header.write("0000755\0", 100, 8, "latin1");
    header.write("0000000\0", 108, 8, "latin1");
    header.write("0000000\0", 116, 8, "latin1");
    header.write(
      body.length.toString(8).padStart(11, "0") + "\0",
      124,
      12,
      "latin1",
    );
    header.write("00000000000\0", 136, 12, "latin1");
    header.fill(0x20, 148, 156);
    header[156] = entry.typeflag.charCodeAt(0);
    header.write("ustar\0", 257, 6, "latin1");
    header.write("00", 263, 2, "latin1");
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += header[i]!;
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "latin1");
    chunks.push(header);
    if (body.length > 0) {
      chunks.push(body);
      const pad = (512 - (body.length % 512)) % 512;
      if (pad > 0) chunks.push(Buffer.alloc(pad));
    }
  }
  chunks.push(trailer);
  return Buffer.concat(chunks);
}

test("windowsLauncher extracts bin/agx.exe and rejects tampered or malformed archives", () => {
  const prefix = `agentics-plugin-${tag}/`;
  const exeBytes = Buffer.from("MZ-windows-launcher-payload");
  // Valid archive: directory entry (typeflag "5"), NUL-typeflag file ("\0"), and regular bin/agx.exe ("0")
  // with exact 1024-byte zero trailer (tests exact >= 1024 boundary).
  const validTar = buildTar([
    { name: `${prefix}bin/`, typeflag: "5" },
    { name: `${prefix}README.md`, typeflag: "\0", body: Buffer.from("hi") },
    { name: `${prefix}bin/agx.exe`, typeflag: "0", body: exeBytes },
  ]);
  const validGz = gzipSync(validTar);
  const validDigest = sha256(validGz);
  assert.deepEqual(windowsLauncher(tag, validGz, validDigest), exeBytes);

  // Digest mismatch and invalid gzip.
  assert.throws(
    () => windowsLauncher(tag, validGz, "0".repeat(64)),
    /plugin archive digest mismatch/,
  );
  const notGzip = Buffer.from("plain text");
  assert.throws(
    () => windowsLauncher(tag, notGzip, sha256(notGzip)),
    /invalid gzip plugin archive/,
  );

  // Archive entry validation errors.
  const badCases: ReadonlyArray<[string, Buffer, RegExp]> = [
    [
      "wrong prefix",
      buildTar([{ name: "other/bin/agx.exe", typeflag: "0", body: exeBytes }]),
      /wrong plugin archive prefix/,
    ],
    [
      "double slash path",
      buildTar([
        { name: `${prefix}bin//agx.exe`, typeflag: "0", body: exeBytes },
      ]),
      /invalid plugin archive path/,
    ],
    [
      "dot segment path",
      buildTar([
        { name: `${prefix}bin/./agx.exe`, typeflag: "0", body: exeBytes },
      ]),
      /invalid plugin archive path/,
    ],
    [
      "symlink entry",
      buildTar([
        { name: `${prefix}bin/link`, typeflag: "2" },
        { name: `${prefix}bin/agx.exe`, typeflag: "0", body: exeBytes },
      ]),
      /expected a regular plugin archive file/,
    ],
    [
      "regular file ending with slash",
      buildTar([
        { name: `${prefix}bin/dir/`, typeflag: "0" },
        { name: `${prefix}bin/agx.exe`, typeflag: "0", body: exeBytes },
      ]),
      /expected a regular plugin archive file/,
    ],
    [
      "directory entry without trailing slash",
      buildTar([
        { name: `${prefix}bin`, typeflag: "5" },
        { name: `${prefix}bin/agx.exe`, typeflag: "0", body: exeBytes },
      ]),
      /expected a regular plugin archive file/,
    ],
    [
      "duplicate bin/agx.exe",
      buildTar([
        { name: `${prefix}bin/agx.exe`, typeflag: "0", body: exeBytes },
        { name: `${prefix}bin/agx.exe`, typeflag: "0", body: exeBytes },
      ]),
      /duplicate bin\/agx\.exe/,
    ],
    [
      "empty bin/agx.exe",
      buildTar([{ name: `${prefix}bin/agx.exe`, typeflag: "0" }]),
      /empty bin\/agx\.exe/,
    ],
    [
      "missing bin/agx.exe",
      buildTar([
        { name: `${prefix}README.md`, typeflag: "0", body: Buffer.from("hi") },
      ]),
      /missing bin\/agx\.exe/,
    ],
    [
      "short zero trailer (< 1024 bytes)",
      buildTar(
        [{ name: `${prefix}bin/agx.exe`, typeflag: "0", body: exeBytes }],
        Buffer.alloc(512),
      ),
      /invalid plugin tar ending/,
    ],
    [
      "non-512-aligned tar",
      buildTar(
        [{ name: `${prefix}bin/agx.exe`, typeflag: "0", body: exeBytes }],
        Buffer.alloc(1025),
      ),
      /invalid plugin tar ending/,
    ],
    [
      "non-zero trailing byte after end block",
      buildTar(
        [{ name: `${prefix}bin/agx.exe`, typeflag: "0", body: exeBytes }],
        Buffer.concat([
          Buffer.alloc(1024),
          Buffer.from([1]),
          Buffer.alloc(511),
        ]),
      ),
      /invalid plugin tar ending/,
    ],
  ];
  for (const [label, tar, pattern] of badCases) {
    const gz = gzipSync(tar);
    assert.throws(() => windowsLauncher(tag, gz, sha256(gz)), pattern, label);
  }
});

test("stageHooks validates fixture URLs, stages Windows launcher and env, and verifies cold/offline cache entries", async (t) => {
  const hostName =
    process.platform === "win32"
      ? `agx-windows-${process.arch === "x64" ? "amd64" : process.arch}.exe`
      : `agx-${process.platform}-${process.arch === "x64" ? "amd64" : process.arch}`;
  const hostPayload = Buffer.from("staged-runtime-bytes");
  const hostDigest = sha256(hostPayload);
  const shipped = HOOK_BINARIES.map(
    (name) =>
      `${name === hostName || name === "agx-windows-amd64.exe" ? hostDigest : assetDigest(name)}  bin/${name}\n`,
  ).join("");

  const root = promotionRepo(shipped);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  commitFiles(
    root,
    {
      "hooks.json": "{}\n",
      "hooks/hooks.claude.json": "{}\n",
      "hooks/hooks.copilot.json": "{}\n",
      "hooks/hooks.codex.json": "{}\n",
      "hooks/fetch-hook.ps1": "# fetch\n",
      "bin/agx": "#!/bin/sh\n",
      "hooks/run-hook.cmd": "#!/bin/sh\n",
    },
    "add plugin hook files",
  );
  git(root, "update-index", "--chmod=+x", "bin/agx", "hooks/run-hook.cmd");
  git(root, "commit", "-q", "-m", "mark executables");
  const sha = git(root, "rev-parse", "HEAD").trim();

  const prefix = `agentics-plugin-${tag}/`;
  const launcherBytes = Buffer.from("MZ-fake-launcher");
  const tarballGz = gzipSync(
    buildTar([
      { name: `${prefix}bin/agx.exe`, typeflag: "0", body: launcherBytes },
    ]),
  );
  const tarballName = pluginTarballName(tag);
  const assets = new Map([
    [tarballName, { id: 99, digest: sha256(tarballGz) }],
  ]);

  const verified: PublishedHooks = {
    root,
    sha,
    version: tag.slice(1),
    tag,
    publishedAt: "2026-05-10T10:00:00Z",
    shipped: Buffer.from(shipped, "latin1"),
    assets,
  };

  // Fixture releaseUrl must match exact anchored loopback pattern.
  for (const badUrl of [
    "https://127.0.0.1:8080/rel",
    "prefixhttp://127.0.0.1:8080/rel",
    "http://127.0.0.1:8080/bad!",
  ]) {
    await assert.rejects(
      () =>
        stageHooks(
          verified,
          async () => tarballGz,
          async () => {},
          { releaseUrl: badUrl },
        ),
      /fixture release URL must use loopback/,
      badUrl,
    );
  }

  // Native host cold + offline cycle succeeds, checks Windows env inheritance on win32,
  // and passes AGX_NO_FETCH=1 only in offline phase.
  const seenPhases: string[] = [];
  const seenNoFetch: (string | undefined)[] = [];
  let capturedEnv: NodeJS.ProcessEnv | undefined;
  let capturedStageRoot = "";
  await stageHooks(
    verified,
    async (id) => {
      assert.equal(id, 99);
      return tarballGz;
    },
    async ({ root: stageRoot, env, phase }) => {
      seenPhases.push(phase);
      seenNoFetch.push(env.AGX_NO_FETCH);
      capturedEnv = env;
      capturedStageRoot = stageRoot;
      const cacheBase =
        process.platform === "win32"
          ? env.LOCALAPPDATA!
          : process.platform === "darwin"
            ? join(env.HOME!, "Library/Caches")
            : env.XDG_CACHE_HOME!;
      const cacheFile = join(
        cacheBase,
        "agentics",
        verified.version,
        hostDigest,
        hostName,
      );
      if (phase === "cold") {
        mkdirSync(dirname(cacheFile), { recursive: true });
        writeFileSync(cacheFile, hostPayload, { mode: 0o700 });
      }
    },
    { releaseUrl: "http://127.0.0.1:8080/release/v1" },
  );
  assert.deepEqual(seenPhases, ["cold", "offline"]);
  assert.deepEqual(seenNoFetch, [undefined, "1"]);
  assert.equal(
    capturedEnv?.AGX_RELEASE_URL,
    "http://127.0.0.1:8080/release/v1",
  );
  if (process.platform === "win32") {
    assert.equal(capturedEnv?.SystemRoot, process.env.SystemRoot);
    assert.equal(capturedEnv?.ComSpec, process.env.ComSpec);
    assert.equal(capturedEnv?.PATHEXT, process.env.PATHEXT);
  }
  // Stage directory is removed in finally.
  assert.equal(existsSync(dirname(capturedStageRoot)), false);

  // Forced windowsX64 fixture exercises Windows launcher download error and unexpected installed runtime.
  await assert.rejects(
    () =>
      stageHooks(
        verified,
        async () => {
          throw new Error("network down");
        },
        async () => {},
        { releaseUrl: "http://127.0.0.1:8080", windowsX64: true },
      ),
    new RegExp(`${tarballName} asset unavailable`),
  );

  await assert.rejects(
    () =>
      stageHooks(
        verified,
        async () => tarballGz,
        async ({ root: stageRoot }) => {
          const installed = join(stageRoot, "hooks/bin/agx-windows-amd64.exe");
          mkdirSync(dirname(installed), { recursive: true });
          writeFileSync(installed, hostPayload);
        },
        { releaseUrl: "http://127.0.0.1:8080", windowsX64: true },
      ),
    /cold: unexpected installed runtime/,
  );

  // Missing cache entry and cache digest mismatch both fail cleanly.
  await assert.rejects(
    () =>
      stageHooks(
        verified,
        async () => tarballGz,
        async () => {},
        { releaseUrl: "http://127.0.0.1:8080", windowsX64: true },
      ),
    /cold: missing regular executable cache entry/,
  );

  await assert.rejects(
    () =>
      stageHooks(
        verified,
        async () => tarballGz,
        async ({ env }) => {
          const cacheFile = join(
            env.LOCALAPPDATA!,
            "agentics",
            verified.version,
            hostDigest,
            "agx-windows-amd64.exe",
          );
          mkdirSync(dirname(cacheFile), { recursive: true });
          writeFileSync(cacheFile, Buffer.from("wrong-bytes"));
        },
        { releaseUrl: "http://127.0.0.1:8080", windowsX64: true },
      ),
    /cold: cache digest mismatch/,
  );
});
