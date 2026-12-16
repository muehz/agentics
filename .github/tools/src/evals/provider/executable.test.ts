import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ExecutableLookupError } from "../process/resolve.ts";
import {
  ClaudeBatchShimError,
  claudeBatchShimError,
  resolveProviderExecutable,
} from "./executable.ts";

test("resolveProviderExecutable returns non-claude and non-shim executables unchanged", () => {
  assert.equal(
    resolveProviderExecutable(
      "codex",
      { platform: "win32", env: {}, cwd: "C:\\work" },
      () => "C:\\npm\\codex.cmd",
    ),
    "C:\\npm\\codex.cmd",
  );
  assert.equal(
    resolveProviderExecutable(
      "claude",
      { platform: "win32", env: {}, cwd: "C:\\work" },
      () => "C:\\bin\\claude.exe",
    ),
    "C:\\bin\\claude.exe",
  );
  assert.equal(
    resolveProviderExecutable(
      "claude",
      { platform: "linux", env: {}, cwd: "/work" },
      () => "/usr/local/bin/claude.cmd",
    ),
    "/usr/local/bin/claude.cmd",
  );
});

test("resolveProviderExecutable prefers native claude.exe when claude resolves to a Windows batch shim", () => {
  const calls: string[] = [];
  const resolved = resolveProviderExecutable(
    "claude",
    { platform: "win32", env: {}, cwd: "C:\\work" },
    (name) => {
      calls.push(name);
      if (name === "claude") return "C:\\npm\\claude.cmd";
      if (name === "claude.exe")
        return "C:\\Users\\dev\\.local\\bin\\claude.exe";
      throw new Error(`unexpected lookup: ${name}`);
    },
  );
  assert.equal(resolved, "C:\\Users\\dev\\.local\\bin\\claude.exe");
  assert.deepEqual(calls, ["claude", "claude.exe"]);
});

test("negative: resolveProviderExecutable fails closed when only a Windows claude batch shim exists", () => {
  assert.throws(
    () =>
      resolveProviderExecutable(
        "claude",
        { platform: "win32", env: {}, cwd: "C:\\work" },
        (name) => {
          if (name === "claude") return "C:\\npm\\claude.cmd";
          throw new ExecutableLookupError(
            name,
            new Error("executable file not found in %PATH%"),
          );
        },
      ),
    (error: unknown) =>
      error instanceof ClaudeBatchShimError &&
      error.executable === "C:\\npm\\claude.cmd" &&
      error.message === claudeBatchShimError("C:\\npm\\claude.cmd"),
  );
});

test("negative: resolveProviderExecutable propagates non-lookup errors from the claude.exe fallback probe", () => {
  const nativeFailure = new Error("native capability failure");
  assert.throws(
    () =>
      resolveProviderExecutable(
        "claude",
        { platform: "win32", env: {}, cwd: "C:\\work" },
        (name) => {
          if (name === "claude") return "C:\\npm\\claude.cmd";
          throw nativeFailure;
        },
      ),
    (error: unknown) => error === nativeFailure,
  );
});

test(
  "resolveProviderExecutable finds claude.exe behind claude.cmd on real Windows PATH and refuses shim-only PATH",
  { skip: process.platform !== "win32" },
  (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), "agentics-claude-shim-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const shimDir = path.join(dir, "npm");
    const nativeDir = path.join(dir, "native");
    mkdirSync(shimDir, { recursive: true });
    mkdirSync(nativeDir, { recursive: true });
    const shim = path.join(shimDir, "claude.cmd");
    const nativeExe = path.join(nativeDir, "claude.exe");
    writeFileSync(shim, "@echo off\r\n");
    writeFileSync(nativeExe, "");

    const envBase = {
      ...process.env,
      PATHEXT: ".CMD;.EXE",
    };

    const resolved = resolveProviderExecutable("claude", {
      env: { ...envBase, PATH: `${shimDir};${nativeDir}` },
      platform: "win32",
      cwd: dir,
    });
    assert.equal(resolved.toLowerCase(), nativeExe.toLowerCase());

    assert.throws(
      () =>
        resolveProviderExecutable("claude", {
          env: { ...envBase, PATH: shimDir },
          platform: "win32",
          cwd: dir,
        }),
      (error: unknown) =>
        error instanceof ClaudeBatchShimError &&
        error.executable.toLowerCase() === shim.toLowerCase(),
    );
  },
);
