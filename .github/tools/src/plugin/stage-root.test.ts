import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs, {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { cacheRoot } from "./common.ts";
import {
  INVALID_ROOT,
  LOCK_NAME,
  STAGE_NAME,
  UNOWNED_LEAF,
  checkOwnedLeaf,
  enterCache,
  formatSize,
  pathKey,
  resolveStageRoot,
  verifyStage,
  type ResolvedStageRoot,
} from "./stage.ts";

const isWindows = process.platform === "win32";

function temporary(t: TestContext): string {
  const dir = realpathSync.native(
    mkdtempSync(path.join(os.tmpdir(), "agentics-stage-root-")),
  );
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A plain directory standing in for the checkout, with a sentinel the rules must never touch. */
function fakeRepo(dir: string, sentinel = "sentinel"): string {
  mkdirSync(path.dirname(path.join(dir, sentinel)), { recursive: true });
  writeFileSync(path.join(dir, sentinel), "do not change");
  return dir;
}

// A junction needs no privilege on Windows, unlike a directory symlink.
function linkDirectory(target: string, link: string): void {
  symlinkSync(target, link, isWindows ? "junction" : "dir");
}

function createdPaths(
  cache: string,
  platform: NodeJS.Platform,
): Record<string, boolean> {
  // A UNC path cannot be created by a local mkdir, and probing one on Windows waits on a network lookup.
  if (isWindows && /^[\\/]{2}/.test(cache)) return {};
  const api = platform === "win32" ? path.win32 : path.posix;
  const paths = [
    cache,
    api.join(cache, "agentics"),
    api.join(cache, STAGE_NAME),
    api.join(cache, LOCK_NAME),
  ];
  return Object.fromEntries(paths.map((p) => [p, present(p)]));
}

// Below a regular file POSIX reports ENOTDIR instead of ENOENT; either way nothing is there.
function present(p: string): boolean {
  try {
    return lstatSync(p, { throwIfNoEntry: false }) !== undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return false;
    throw error;
  }
}

/** Asserts the root is rejected with the shared message and that the cache, tool cache, stage and lock are unchanged. */
function assertRejected(
  cache: string,
  options: { repoRoot?: string; platform?: NodeJS.Platform } = {},
): void {
  const platform = options.platform ?? process.platform;
  const before = createdPaths(cache, platform);
  const result = resolveStageRoot({ cacheRoot: cache, ...options });
  assert.equal(result.ok, false, `accepted ${JSON.stringify(cache)}`);
  assert.equal(!result.ok && result.message, INVALID_ROOT);
  assert.deepEqual(createdPaths(cache, platform), before, cache);
}

function assertAbsent(...paths: string[]): void {
  for (const p of paths)
    assert.equal(lstatSync(p, { throwIfNoEntry: false }), undefined, p);
}

function resolved(cache: string, repoRoot: string): ResolvedStageRoot {
  const result = resolveStageRoot({ cacheRoot: cache, repoRoot });
  assert.ok(result.ok, `rejected ${cache}`);
  return result;
}

test("stage root: rejects an empty or relative root", (t) => {
  const repo = fakeRepo(temporary(t));
  for (const platform of ["linux", "win32"] as const)
    for (const cache of ["", ".", "relative-cache"])
      assertRejected(cache, { repoRoot: repo, platform });
  // An empty XDG_CACHE_HOME counts as unset, so HOME decides the root.
  const home = temporary(t);
  const result = resolveStageRoot({
    env: { XDG_CACHE_HOME: "", HOME: home },
    repoRoot: repo,
  });
  assert.ok(result.ok);
  assert.equal(result.physical, path.join(home, ".cache"));
});

test("stage root: rejects POSIX filesystem roots", () => {
  for (const cache of ["/", "/.cache", "/.cache/", "//", "/.cache//"])
    assertRejected(cache, { platform: "linux" });
});

test("stage root: rejects Windows roots and unanchored paths", () => {
  for (const cache of [
    "C:\\",
    "C:/",
    "c:\\.cache",
    "C:\\.CACHE\\",
    "\\\\server\\share",
    "\\\\server\\share\\",
    "\\\\server\\share\\.cache",
    "C:cache",
    "\\cache",
    "\\\\?\\C:\\cache",
  ])
    assertRejected(cache, { platform: "win32" });
});

test("stage root: rejects dot components without normalizing them", () => {
  for (const cache of ["/a/./b", "/a/../b", "/a/.", "/a/.."])
    assertRejected(cache, { platform: "linux" });
  for (const cache of ["C:\\a\\..\\b", "C:\\a\\.", "C:/a/../b"])
    assertRejected(cache, { platform: "win32" });
});

test("stage root: strips trailing separators before resolving", (t) => {
  const dir = temporary(t);
  const repo = fakeRepo(path.join(dir, "repo"));
  const result = resolved(`${dir}/cache///`, repo);
  assert.equal(result.physical, path.join(dir, "cache"));
  assert.deepEqual(result.missing, ["cache"]);
  assert.equal(result.stageDir, path.join(dir, "cache", STAGE_NAME));
});

test("stage root: path keys fold case on win32 and keep it on posix", () => {
  assert.equal(pathKey("C:\\Users\\Cache", "win32"), "c:\\users\\cache");
  assert.equal(pathKey("C:/Users/Cache", "win32"), "c:\\users\\cache");
  assert.equal(pathKey("/Users/Cache", "linux"), "/Users/Cache");
  assert.equal(pathKey("/Users/Cache", "darwin"), "/Users/Cache");
});

test("stage root: rejects a cache equal to or inside the repository", (t) => {
  const repo = fakeRepo(temporary(t));
  assertRejected(repo, { repoRoot: repo });
  assertRejected(path.join(repo, "cache"), { repoRoot: repo });
  assert.equal(
    readFileSync(path.join(repo, "sentinel"), "utf8"),
    "do not change",
  );
});

// oracle: TestStageRejectsDerivedStageContainingCheckout
test("stage root: rejects derived stage containing checkout", (t) => {
  for (const layout of [[STAGE_NAME], [STAGE_NAME, "checkout"]]) {
    const cache = temporary(t);
    const repo = fakeRepo(path.join(cache, ...layout));
    assertRejected(cache, { repoRoot: repo });
    assert.equal(
      readFileSync(path.join(repo, "sentinel"), "utf8"),
      "do not change",
    );
    assertAbsent(path.join(cache, LOCK_NAME));
  }
});

// oracle: TestStageRejectsUnsafeCacheWithoutMutation
test("stage root: rejects unsafe cache without mutation", (t) => {
  const repo = fakeRepo(temporary(t), path.join(STAGE_NAME, "sentinel"));
  const outside = temporary(t);
  const alias = path.join(outside, "alias");
  linkDirectory(repo, alias);
  for (const cache of [
    ".",
    "relative-cache",
    repo,
    path.join(repo, "cache"),
    alias,
    `${outside}/../${path.basename(outside)}/alias`,
  ]) {
    assertRejected(cache, { repoRoot: repo });
    assert.equal(
      readFileSync(path.join(repo, STAGE_NAME, "sentinel"), "utf8"),
      "do not change",
    );
  }
});

test("stage root: accepts a repository elsewhere under the cache", (t) => {
  const cache = temporary(t);
  const repo = fakeRepo(path.join(cache, "checkout"));
  const result = resolved(cache, repo);
  assert.equal(result.physical, cache);
  assert.deepEqual(result.missing, []);
  assert.equal(result.repo, repo);
});

test("stage root: resolves a linked directory ancestor to its physical path", (t) => {
  const dir = temporary(t);
  const repo = fakeRepo(path.join(dir, "repo"));
  mkdirSync(path.join(dir, "real"));
  linkDirectory(path.join(dir, "real"), path.join(dir, "link"));
  const result = resolved(path.join(dir, "link", "cache"), repo);
  assert.equal(result.ancestor, path.join(dir, "real"));
  assert.equal(result.physical, path.join(dir, "real", "cache"));
  assert.deepEqual(result.missing, ["cache"]);
});

test("stage root: rejects a path component that is a regular file", (t) => {
  const dir = temporary(t);
  const repo = fakeRepo(path.join(dir, "repo"));
  writeFileSync(path.join(dir, "file"), "x");
  assertRejected(path.join(dir, "file"), { repoRoot: repo });
  assertRejected(path.join(dir, "file", "cache"), { repoRoot: repo });
});

test(
  "stage root: rejects a dangling symlink component",
  { skip: isWindows ? "POSIX only: dangling symlinks need privilege" : false },
  (t) => {
    const dir = temporary(t);
    const repo = fakeRepo(path.join(dir, "repo"));
    symlinkSync(path.join(dir, "nowhere"), path.join(dir, "dangling"));
    assertRejected(path.join(dir, "dangling"), { repoRoot: repo });
    assertRejected(path.join(dir, "dangling", "cache"), { repoRoot: repo });
    assertAbsent(path.join(dir, "nowhere"));
  },
);

/**
 * Whether the temporary volume resolves a path spelled in another case, which Windows and macOS APFS do by default
 * and most Linux filesystems do not. The probe spells the whole path in upper case, as the test below does.
 */
function caseSensitiveSkip(): string | false {
  const probe = realpathSync.native(
    mkdtempSync(path.join(os.tmpdir(), "agentics-stage-case-")),
  );
  try {
    return existsSync(probe.toUpperCase())
      ? false
      : "case-sensitive volume: the temporary directory does not resolve in another case";
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

test(
  "stage root: rejects a differently cased alias of the repository",
  { skip: caseSensitiveSkip() },
  (t) => {
    const repo = fakeRepo(temporary(t));
    assertRejected(repo.toUpperCase(), { repoRoot: repo });
    assertRejected(path.join(repo.toLowerCase(), "cache"), { repoRoot: repo });
  },
);

function shortNameSkip(): string | false {
  if (!isWindows) return "Windows only: 8.3 short names";
  const probe = realpathSync.native(
    mkdtempSync(path.join(os.tmpdir(), "agentics-stage-83-")),
  );
  try {
    mkdirSync(path.join(probe, "longdirectoryname"));
    return existsSync(path.join(probe, "LONGDI~1"))
      ? false
      : "Windows only: no 8.3 short names on the temp volume";
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

test(
  "stage root: rejects an 8.3 short-name alias whose stage holds the repository",
  { skip: shortNameSkip() },
  (t) => {
    const dir = temporary(t);
    const long = path.join(dir, "longdirectoryname");
    const repo = fakeRepo(path.join(long, STAGE_NAME));
    const short = path.join(dir, "LONGDI~1");
    assert.ok(existsSync(short), short);
    assertRejected(short, { repoRoot: repo });
  },
);

test("stage root: rejects the root when the repository does not resolve", (t) => {
  const dir = temporary(t);
  assertRejected(path.join(dir, "cache"), {
    repoRoot: path.join(dir, "no-such-repo"),
  });
});

test("stage root: accepts the default root under HOME", (t) => {
  const home = temporary(t);
  const repo = fakeRepo(temporary(t));
  for (const result of [
    resolveStageRoot({ cacheRoot: cacheRoot({ HOME: home }), repoRoot: repo }),
    resolveStageRoot({ env: { HOME: home }, repoRoot: repo }),
  ]) {
    assert.ok(result.ok);
    assert.equal(result.stageDir, path.join(home, ".cache", STAGE_NAME));
    assert.equal(result.toolCacheDir, path.join(home, ".cache", "agentics"));
  }
  assertAbsent(path.join(home, ".cache"));
});

test("stage root: entry with create makes each missing component", (t) => {
  const dir = temporary(t);
  const repo = fakeRepo(path.join(dir, "repo"));
  const root = resolved(path.join(dir, "missing cache", "nested"), repo);
  assert.deepEqual(root.missing, ["missing cache", "nested"]);
  const entry = enterCache(root, { create: true });
  assert.deepEqual(entry, { status: "ok", path: root.physical });
  assert.ok(lstatSync(root.physical).isDirectory());
  assert.deepEqual(readdirSync(root.physical), []);
});

test("stage root: entry without create reports a missing cache", (t) => {
  const dir = temporary(t);
  const repo = fakeRepo(path.join(dir, "repo"));
  const root = resolved(path.join(dir, "missing", "nested"), repo);
  assert.deepEqual(enterCache(root, { create: false }), { status: "missing" });
  assertAbsent(path.join(dir, "missing"));
});

test("stage root: entry rejects a component that became a link", (t) => {
  const dir = temporary(t);
  const repo = fakeRepo(path.join(dir, "repo"));
  const target = path.join(dir, "target");
  mkdirSync(target);
  writeFileSync(path.join(target, "keep"), "keep");
  const root = resolved(path.join(dir, "cache", "nested"), repo);
  linkDirectory(target, path.join(dir, "cache"));
  for (const create of [true, false]) {
    const entry = enterCache(root, { create });
    assert.deepEqual(entry, { status: "failed", message: INVALID_ROOT });
  }
  assert.deepEqual(readdirSync(target), ["keep"]);
});

test("stage root: entry rejects a component that became a file", (t) => {
  // The file is an intermediate component in one layout and the cache itself in the other.
  for (const parts of [["cache", "nested"], ["cache"]]) {
    const dir = temporary(t);
    const repo = fakeRepo(path.join(dir, "repo"));
    const root = resolved(path.join(dir, ...parts), repo);
    writeFileSync(path.join(dir, "cache"), "file");
    for (const create of [true, false])
      assert.deepEqual(enterCache(root, { create }), {
        status: "failed",
        message: INVALID_ROOT,
      });
    assert.equal(readFileSync(path.join(dir, "cache"), "utf8"), "file");
  }
});

test("stage root: leaf check accepts a missing or directory leaf", (t) => {
  const cache = temporary(t);
  assert.deepEqual(checkOwnedLeaf(cache), { ok: true });
  mkdirSync(path.join(cache, STAGE_NAME));
  assert.deepEqual(checkOwnedLeaf(cache), { ok: true });
});

test("stage root: leaf check rejects a file or linked leaf", (t) => {
  const fileCache = temporary(t);
  writeFileSync(path.join(fileCache, STAGE_NAME), "file");
  assert.deepEqual(checkOwnedLeaf(fileCache), {
    ok: false,
    message: UNOWNED_LEAF,
  });

  const linkCache = temporary(t);
  const target = temporary(t);
  writeFileSync(path.join(target, "keep"), "keep");
  linkDirectory(target, path.join(linkCache, STAGE_NAME));
  assert.deepEqual(checkOwnedLeaf(linkCache), {
    ok: false,
    message: UNOWNED_LEAF,
  });
  assert.deepEqual(readdirSync(target), ["keep"]);
  assert.equal(readFileSync(path.join(target, "keep"), "utf8"), "keep");
});

test("stage root: sibling directory sharing repo prefix is allowed and symlink resolving to root is rejected", (t) => {
  const dir = temporary(t);
  const repo = fakeRepo(path.join(dir, "repo"));
  // A sibling whose name starts with `repo` must NOT be treated as inside `repo`.
  const sibling = resolved(path.join(dir, "repo-cache"), repo);
  assert.equal(sibling.physical, path.join(dir, "repo-cache"));

  // Multiple consecutive slashes and trailing slashes normalize cleanly.
  const messy = resolved(`${dir}//sub///cache///`, repo);
  assert.deepEqual(messy.missing, ["sub", "cache"]);
  assert.equal(messy.physical, path.join(dir, "sub", "cache"));

  if (!isWindows) {
    // A symlink inside a non-root directory resolving to `/` or `/.cache` is caught after realpath.
    const toRoot = path.join(dir, "to-root");
    symlinkSync("/", toRoot);
    assertRejected(toRoot, { repoRoot: repo });
    assertRejected(path.join(toRoot, ".cache"), { repoRoot: repo });
  }
});

test("stage root: win32 drive, UNC, device, dot, and long-path rules via mocked fs", (t) => {
  const dirs = new Set([
    "c:\\",
    "c:\\users",
    "c:\\repo",
    "\\\\server\\share",
    "\\\\server\\share\\",
    "\\\\server\\share\\base",
    "\\\\s\\sh",
    "\\\\s\\sh\\",
  ]);
  const realpaths = new Map<string, string>([
    ["c:\\users", "\\\\?\\C:\\Users"],
    ["c:\\repo", "\\\\?\\C:\\Repo"],
    ["\\\\server\\share", "\\\\?\\UNC\\server\\share"],
    ["\\\\server\\share\\", "\\\\?\\UNC\\server\\share"],
    ["\\\\server\\share\\base", "\\\\?\\UNC\\server\\share\\base"],
    ["\\\\s\\sh", "\\\\?\\UNC\\s\\sh"],
    ["\\\\s\\sh\\", "\\\\?\\UNC\\s\\sh"],
  ]);
  const norm = (p: string) =>
    p
      .replaceAll("/", "\\")
      .replace(/\\+$/, (m, off) => (off <= 2 ? m : ""))
      .toLowerCase();
  const fakeStat = (isDir: boolean) =>
    ({
      isDirectory: () => isDir,
      isSymbolicLink: () => false,
      isFile: () => !isDir,
    }) as unknown as fs.Stats;
  const enoent = () => Object.assign(new Error("ENOENT"), { code: "ENOENT" });

  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  t.mock.method(fs, "statSync", (p: fs.PathLike) => {
    const key = norm(String(p));
    if (dirs.has(key)) return fakeStat(true);
    throw enoent();
  });
  t.mock.method(
    fs,
    "lstatSync",
    (p: fs.PathLike, opts?: { throwIfNoEntry?: boolean }) => {
      const s = String(p);
      if (s.includes("eperm-dir"))
        throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      if (s.includes("enotdir-child"))
        throw Object.assign(new Error("ENOTDIR"), { code: "ENOTDIR" });
      const key = norm(s);
      if (dirs.has(key)) return fakeStat(true);
      if (opts?.throwIfNoEntry === false) return undefined;
      throw enoent();
    },
  );
  t.mock.method(fs.realpathSync, "native", (p: fs.PathLike) => {
    const key = norm(String(p));
    const mapped = realpaths.get(key);
    if (mapped) return mapped;
    if (dirs.has(key)) return String(p);
    throw enoent();
  });
  syncBuiltinESMExports();

  // Valid drive path with backslashes, forward slashes, and trailing slashes; strips `\\?\` prefix.
  const winDrive = resolveStageRoot({
    cacheRoot: "C:\\Users\\me\\cache\\\\",
    repoRoot: "C:\\Repo",
    platform: "win32",
  });
  assert.ok(winDrive.ok);
  assert.equal(winDrive.ancestor, "C:\\Users");
  assert.deepEqual(winDrive.missing, ["me", "cache"]);
  assert.equal(winDrive.physical, "C:\\Users\\me\\cache");
  assert.equal(winDrive.repo, "C:\\Repo");

  const winForward = resolveStageRoot({
    cacheRoot: "C:/Users/me/cache///",
    repoRoot: "C:/Repo",
    platform: "win32",
  });
  assert.ok(winForward.ok);
  assert.equal(winForward.physical, "C:\\Users\\me\\cache");

  // Valid UNC path (multi-char and 1-char server/share, forward & backward slashes); strips `\\?\UNC\` prefix.
  for (const unc of [
    "\\\\server\\share\\base\\cache",
    "//server/share/base/cache/",
    "\\\\s\\sh\\cache",
  ]) {
    const res = resolveStageRoot({
      cacheRoot: unc,
      repoRoot: "C:\\Repo",
      platform: "win32",
    });
    assert.ok(res.ok, unc);
    assert.ok(res.physical.startsWith("\\\\"), res.physical);
  }

  // Rejected Windows roots, device paths, bad drives, bad UNC, dot components, and non-ENOTDIR errors.
  for (const bad of [
    "C:\\",
    "C:/",
    "C:\\.cache",
    "C:\\.CACHE\\\\",
    "1:\\Users\\cache",
    "C:Users\\cache",
    "\\Users\\cache",
    "\\\\?\\C:\\Users\\cache",
    "\\\\.\\C:\\Users\\cache",
    "//?/C:/Users/cache",
    "//./C:/Users/cache",
    "\\\\server\\share",
    "\\\\server\\share\\",
    "\\\\server\\share\\.cache",
    "\\\\server\\share\\.cache\\",
    "\\\\server\\\\share\\cache",
    "C:\\Users\\..\\cache",
    "C:\\Users\\.\\cache",
    "C:/Users/../cache",
    "C:\\Users\\eperm-dir\\cache",
  ]) {
    const res = resolveStageRoot({
      cacheRoot: bad,
      repoRoot: "C:\\Repo",
      platform: "win32",
    });
    assert.equal(res.ok, false, `expected rejection for ${bad}`);
  }

  // ENOTDIR on a missing component is treated as absent so the walk reaches the parent directory.
  const enotdirRes = resolveStageRoot({
    cacheRoot: "C:\\Users\\enotdir-child",
    repoRoot: "C:\\Repo",
    platform: "win32",
  });
  assert.ok(enotdirRes.ok);
  assert.deepEqual(enotdirRes.missing, ["enotdir-child"]);
});

test("stage root: enterCache detects removed ancestor, re-pointed ancestor, and mismatched physical path", (t) => {
  const dir = temporary(t);
  const repo = fakeRepo(path.join(dir, "repo"));
  const base = path.join(dir, "base");
  mkdirSync(base);
  const root = resolved(path.join(base, "sub"), repo);

  // Ancestor removed after resolution.
  rmSync(base, { recursive: true });
  assert.deepEqual(enterCache(root, { create: true }), {
    status: "failed",
    message: INVALID_ROOT,
  });

  // Ancestor replaced by a symlink pointing to a different directory.
  const other = path.join(dir, "other");
  mkdirSync(other);
  linkDirectory(other, base);
  assert.deepEqual(enterCache(root, { create: true }), {
    status: "failed",
    message: INVALID_ROOT,
  });

  // Tampered resolved.physical disagrees with ancestor + missing.
  rmSync(base, { recursive: true });
  mkdirSync(base);
  assert.deepEqual(
    enterCache(
      { ...root, physical: path.join(dir, "somewhere-else") },
      { create: true },
    ),
    { status: "failed", message: INVALID_ROOT },
  );
});

test("formatSize formats zero, negative, sub-10 decimals, 10 boundary, promotion, and gigabytes", () => {
  assert.equal(formatSize(-5), "0");
  assert.equal(formatSize(0), "0");
  assert.equal(formatSize(1), "0.1K");
  assert.equal(formatSize(1024), "1.0K");
  assert.equal(formatSize(9.9 * 1024), "9.9K");
  // 9.95K rounds up to 10.0, which must drop the decimal to "10K".
  assert.equal(formatSize(Math.ceil(9.95 * 1024)), "10K");
  assert.equal(formatSize(10 * 1024), "10K");
  assert.equal(formatSize(1023 * 1024), "1023K");
  // 1023K + 1 rounds up to 1024K and promotes to 1.0M.
  assert.equal(formatSize(1023 * 1024 + 1), "1.0M");
  assert.equal(formatSize(1024 * 1024), "1.0M");
  assert.equal(formatSize(1024 * 1024 * 1024), "1.0G");
  assert.equal(formatSize(2048 * 1024 * 1024 * 1024), "2048G");
});

test("verifyStage validates required files, manifest records, digests, and POSIX execute bits", (t) => {
  const binaries = [
    "agx-darwin-amd64",
    "agx-darwin-arm64",
    "agx-linux-amd64",
    "agx-linux-arm64",
    "agx-windows-amd64.exe",
    "agx-windows-arm64.exe",
  ];
  const makeStage = () => {
    const dir = temporary(t);
    const repo = path.join(dir, "repo");
    const stage = path.join(dir, "stage");
    const hash = createHash("sha256").update("bin").digest("hex");
    for (const root of [repo, stage]) {
      for (const rel of [
        ".claude-plugin/marketplace.json",
        ".agents/plugins/marketplace.json",
        ".antigravity-plugin/plugin.json",
        "hooks/run-hook.cmd",
        "hooks/fetch-hook.ps1",
      ]) {
        mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        writeFileSync(path.join(root, rel), "ok\n");
      }
      mkdirSync(path.join(root, "hooks/bin"), { recursive: true });
      for (const name of binaries) {
        writeFileSync(path.join(root, "hooks/bin", name), "bin", {
          mode: 0o755,
        });
      }
      writeFileSync(
        path.join(root, "hooks/SHA256SUMS"),
        binaries.map((n) => `${hash}  bin/${n}\n`).join(""),
      );
    }
    return { repo, stage, hash };
  };

  // Valid stage with no trailing newline, leading spaces/tabs, and uppercase hex passes.
  {
    const { repo, stage, hash } = makeStage();
    writeFileSync(
      path.join(stage, "hooks/SHA256SUMS"),
      binaries.map((n) => `  ${hash.toUpperCase()} \t bin/${n}`).join("\n"),
    );
    const lines: string[] = [];
    assert.equal(
      verifyStage(repo, stage, {
        platform: process.platform,
        write: (l) => lines.push(l),
      }),
      true,
    );
    assert.deepEqual(lines, []);
  }

  // Missing hooks/SHA256SUMS fails cleanly without throwing.
  {
    const { repo, stage } = makeStage();
    rmSync(path.join(stage, "hooks/SHA256SUMS"));
    const lines: string[] = [];
    assert.equal(
      verifyStage(repo, stage, { write: (l) => lines.push(l) }),
      false,
    );
    assert.ok(lines.some((l) => l.includes("is missing hooks/SHA256SUMS.")));
  }

  // Malformed (1-field, 3-field, empty), unexpected, duplicate, and missing entries report exact semicolon list.
  {
    const { repo, stage, hash } = makeStage();
    writeFileSync(
      path.join(stage, "hooks/SHA256SUMS"),
      [
        "onlyonefield",
        `${hash}  bin/agx-darwin-amd64  extra`,
        `${hash}  bin/agx-unknown`,
        `${hash}  bin/agx-darwin-arm64`,
        `${hash}  bin/agx-darwin-arm64`,
        "",
      ].join("\n") + "\n",
    );
    const lines: string[] = [];
    assert.equal(
      verifyStage(repo, stage, { write: (l) => lines.push(l) }),
      false,
    );
    assert.ok(
      lines.some((l) =>
        l.includes(
          ": hooks/SHA256SUMS is not the six contract entries: malformed line 1;malformed line 2;unexpected entry bin/agx-unknown;duplicate entry bin/agx-darwin-arm64;malformed line 6",
        ),
      ),
      lines.join(""),
    );
    assert.ok(
      lines.some((l) =>
        l.includes(": hooks/SHA256SUMS has no entry for bin/agx-linux-amd64."),
      ),
      lines.join(""),
    );
  }

  // Staged binary missing when present in repo fails; absent in both succeeds.
  {
    const { repo, stage } = makeStage();
    rmSync(path.join(stage, "hooks/bin/agx-linux-amd64"));
    const lines: string[] = [];
    assert.equal(
      verifyStage(repo, stage, { write: (l) => lines.push(l) }),
      false,
    );
    assert.ok(
      lines.some((l) => l.includes(": hooks/bin/agx-linux-amd64 is missing.")),
    );
    rmSync(path.join(repo, "hooks/bin/agx-linux-amd64"));
    assert.equal(verifyStage(repo, stage, { write: () => {} }), true);
  }

  // Digest mismatch and non-executable binary on POSIX fail; win32 ignores execute bits.
  if (!isWindows) {
    const { repo, stage } = makeStage();
    chmodSync(path.join(stage, "hooks/bin/agx-linux-amd64"), 0o644);
    const lines: string[] = [];
    assert.equal(
      verifyStage(repo, stage, {
        platform: "linux",
        write: (l) => lines.push(l),
      }),
      false,
    );
    assert.ok(
      lines.some((l) =>
        l.includes(": hooks/bin/agx-linux-amd64 is not executable."),
      ),
    );
    assert.equal(
      verifyStage(repo, stage, { platform: "win32", write: () => {} }),
      true,
    );
  }
});
