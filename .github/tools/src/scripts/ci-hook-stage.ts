// Stage the exact plugin inputs used by a Git installation. Never copy a working
// directory, developer overlay or a runtime from the published plugin archive.
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { gunzipSync } from "node:zlib";
import { HOOK_BINARIES, pluginTarballName } from "../release/assets.ts";
import { git } from "../release/github.ts";
import { SHIPPED_RECORD } from "../release/runtime-record.ts";
import { isLocalTarPath, tarEntries } from "../release/tar.ts";
import { MANIFESTS, readBlobsBatch } from "../release/version.ts";
import type { PublishedHooks } from "./ci-published-hooks.ts";

/** One invocation of the trusted compatibility runner, with its entire child environment. */
export interface HookStage {
  root: string;
  env: NodeJS.ProcessEnv;
  phase: "cold" | "offline";
}

/** In-process fixture controls. Live jobs never derive these from the environment. */
export interface HookFixture {
  releaseUrl: string;
  windowsX64?: boolean;
}

function sha256(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Verify the compressed asset before parsing it. No archive path becomes a filesystem path. */
export function windowsLauncher(
  tag: string,
  bytes: Buffer,
  digest: string,
): Buffer {
  if (sha256(bytes) !== digest)
    throw new Error("plugin archive digest mismatch");
  let archive: Buffer;
  try {
    archive = gunzipSync(bytes);
  } catch {
    throw new Error("invalid gzip plugin archive");
  }
  const prefix = `agentics-plugin-${tag}/`;
  let launcher: Buffer | undefined;
  let lastBodyEnd = 0;
  for (const { name, typeflag, body } of tarEntries(archive)) {
    lastBodyEnd = body.byteOffset - archive.byteOffset + body.length;
    if (!name.startsWith(prefix))
      throw new Error("wrong plugin archive prefix");
    if (!isLocalTarPath(name) || name.includes("//") || name.includes("/./"))
      throw new Error("invalid plugin archive path");
    if (typeflag === "5" && name.endsWith("/")) continue;
    if ((typeflag !== "0" && typeflag !== "\0") || name.endsWith("/"))
      throw new Error("expected a regular plugin archive file");
    if (name !== prefix + "bin/agx.exe") continue;
    if (launcher) throw new Error("duplicate bin/agx.exe");
    if (!body.length) throw new Error("empty bin/agx.exe");
    launcher = body;
  }
  if (!launcher) throw new Error("missing bin/agx.exe");
  // tarEntries stops at the first zero block. A release has a single tar
  // stream with full padding and two end blocks, never another archive.
  if (
    archive.length % 512 !== 0 ||
    archive.length - lastBodyEnd < 1024 ||
    !archive.subarray(lastBodyEnd).every((byte) => byte === 0)
  )
    throw new Error("invalid plugin tar ending");
  return launcher;
}

const executables = ["bin/agx", "hooks/run-hook.cmd"];
const paths = [
  ...MANIFESTS.map(({ path }) => path),
  "hooks.json",
  "hooks/hooks.claude.json",
  "hooks/hooks.copilot.json",
  "hooks/hooks.codex.json",
  "hooks/fetch-hook.ps1",
  ...executables,
];

async function copyCandidate(
  { root, sha, shipped }: PublishedHooks,
  plugin: string,
) {
  // Read blob IDs directly. git archive can apply export-ignore or transform bytes.
  const listing = await git(root, ["ls-tree", "-z", sha, "--", ...paths]);
  const entries = listing.split("\0");
  const files = paths.map((path) => {
    const mode = executables.includes(path) ? "100755" : "100644";
    const entry = entries.find((line) => line.endsWith("\t" + path));
    const match = entry && /^(\d+) blob ([0-9a-f]+)\t/.exec(entry);
    if (!match || match[1] !== mode)
      throw new Error(`${path}: expected regular mode ${mode}`);
    return { path, mode, oid: match[2]! };
  });
  const blobs = await readBlobsBatch(
    root,
    files.map((file) => file.oid),
  );
  for (const [i, { path, mode }] of files.entries()) {
    const blob = blobs?.[i];
    if (!blob?.ok) throw new Error(`${path}: unavailable candidate blob`);
    const dest = join(plugin, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, blob.data, { mode: mode === "100755" ? 0o700 : 0o600 });
  }
  writeFileSync(join(plugin, SHIPPED_RECORD), shipped);
}

function environment(stage: string, root: string, fixture?: HookFixture) {
  const dir = (name: string) => {
    const path = join(stage, name);
    mkdirSync(path);
    return path;
  };
  const home = dir("home");
  const temp = dir("temp");
  // Only inherit what the system shells and PowerShell need. In particular
  // avoid shell startup files, guard overrides, credentials and release URLs.
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    TMPDIR: temp,
    TEMP: temp,
    TMP: temp,
    XDG_CACHE_HOME: dir("cache"),
    XDG_DATA_HOME: dir("data"),
    APPDATA: dir("roaming"),
    LOCALAPPDATA: dir("local"),
    PLUGIN_ROOT: root,
    CLAUDE_PLUGIN_ROOT: root,
    COPILOT_PLUGIN_ROOT: root,
    PLUGIN_DATA: dir("codex"),
    CLAUDE_PLUGIN_DATA: dir("claude"),
    COPILOT_PLUGIN_DATA: dir("copilot"),
  };
  if (process.platform === "win32") {
    for (const key of [
      "SystemRoot",
      "WINDIR",
      "ComSpec",
      "PATHEXT",
      "PROCESSOR_ARCHITECTURE",
      "PROCESSOR_ARCHITEW6432",
      "PROCESSOR_IDENTIFIER",
    ])
      env[key] = process.env[key];
  }
  if (fixture) {
    if (
      !/^http:\/\/127\.0\.0\.1:\d{1,5}(?:\/[A-Za-z0-9._-]+)*$/.test(
        fixture.releaseUrl,
      )
    )
      throw new Error("fixture release URL must use loopback");
    env.AGX_RELEASE_URL = fixture.releaseUrl;
  }
  return env;
}

function stat(path: string) {
  return lstatSync(path, { throwIfNoEntry: false });
}

/** Run cold and then offline with the same private cache, validating the host bytes after each phase. */
export async function stageHooks(
  verified: PublishedHooks,
  download: (id: number) => Promise<Buffer>,
  dispatch: (stage: HookStage) => Promise<void>,
  fixture?: HookFixture,
) {
  const { version, tag, shipped, assets } = verified;
  const windows = fixture?.windowsX64 || process.platform === "win32";
  const arch =
    fixture?.windowsX64 || process.arch === "x64" ? "amd64" : process.arch;
  const host = `agx-${windows ? "windows" : process.platform}-${arch}${windows ? ".exe" : ""}`;
  const index = HOOK_BINARIES.indexOf(host);
  if (index < 0) throw new Error(`${tag}: unsupported host ${host}`);
  const digest = shipped.toString("latin1").split("\n")[index]!.slice(0, 64);
  const temp = realpathSync(tmpdir());
  const rel = relative(realpathSync(verified.root), temp);
  if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep))
    throw new Error("hook stage must be outside the checkout");
  const stage = mkdtempSync(join(temp, "agentics-hooks-"));
  try {
    const root = join(stage, "plugin");
    const env = environment(stage, root, fixture);
    await copyCandidate(verified, root);
    if (windows) {
      const name = pluginTarballName(tag);
      const asset = assets.get(name)!;
      let archive: Buffer;
      try {
        archive = await download(asset.id);
      } catch {
        throw new Error(`${name} asset unavailable`);
      }
      writeFileSync(
        join(root, "bin/agx.exe"),
        windowsLauncher(tag, archive, asset.digest),
      );
    }
    const cacheRoot = windows
      ? env.LOCALAPPDATA!
      : process.platform === "darwin"
        ? join(env.HOME!, "Library/Caches")
        : env.XDG_CACHE_HOME!;
    const cache = join(cacheRoot, "agentics", version, digest, host);
    const installed = join(root, "hooks/bin", host);
    if (stat(installed) || stat(cache))
      throw new Error("expected a cold installation without a runtime");
    for (const phase of ["cold", "offline"] as const) {
      const child = { ...env };
      if (phase === "offline") child.AGX_NO_FETCH = "1";
      await dispatch({ root, env: child, phase });
      if (stat(installed))
        throw new Error(`${phase}: unexpected installed runtime`);
      const file = stat(cache);
      if (
        !file?.isFile() ||
        file.nlink !== 1 ||
        (!windows && !(file.mode & 0o100))
      )
        throw new Error(`${phase}: missing regular executable cache entry`);
      if (realpathSync(cache) !== cache)
        throw new Error(`${phase}: linked cache directory`);
      if (sha256(readFileSync(cache)) !== digest)
        throw new Error(`${phase}: cache digest mismatch`);
    }
  } catch (error) {
    throw new Error(
      `${tag} ${host}: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
  }
}
