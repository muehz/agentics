import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setupWorktree } from "./setup-worktree-steps.ts";

test("setupWorktree enforces prerequisites, platform commands, and hook verification in-process", (t) => {
  const makeRoot = (engines: { node: string; npm: string }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentics-setup-unit-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ engines }),
    );
    return dir;
  };
  const layout = (dir: string) => ({
    commonDir: path.join(dir, ".git"),
    huskyDir: path.join(dir, ".git", "hooks", "husky"),
    hooksDir: path.join(dir, ".git", "hooks", "husky", "_"),
    hooksPath: path
      .join(dir, ".git", "hooks", "husky", "_")
      .replaceAll("\\", "/"),
  });

  for (const platform of ["linux", "win32"] as const) {
    const root = makeRoot({ node: ">=26.13.1", npm: ">=12.2.2" });
    const l = layout(root);
    const calls: {
      command: string;
      args: string[];
      cwd: string;
      stdio: string;
    }[] = [];
    const accessCalls: { file: string; mode: number }[] = [];
    const out: string[] = [];
    const err: string[] = [];
    const status = setupWorktree({
      root,
      platform,
      nodeVersion: "26.13.1",
      resolveLayout: () => l,
      access: (file, mode) => accessCalls.push({ file, mode }),
      log: (m) => out.push(m),
      error: (m) => err.push(m),
      spawn: (command, args, opts) => {
        calls.push({ command, args, cwd: opts.cwd, stdio: opts.stdio });
        const isNpmVersion =
          (command === "npm" && args[0] === "--version") ||
          (command === "cmd.exe" && args[3] === "npm.cmd --version");
        const isHooksPath =
          command === "git" &&
          args[0] === "config" &&
          args[2] === "core.hooksPath";
        return {
          status: 0,
          signal: null,
          stdout: isNpmVersion
            ? "12.2.2\n"
            : isHooksPath
              ? `${l.hooksPath}\n`
              : "",
          stderr: "",
        };
      },
    });
    assert.equal(status, 0, err.join("\n"));
    assert.deepEqual(err, []);
    assert.deepEqual(out, [
      "Preparing hooks/go",
      "Installing pinned development tools and Git hooks",
      "Agentics worktree dependencies and Git hooks are ready.",
      "For full conformance, run: npm run plugin:validate",
    ]);
    assert.deepEqual(accessCalls, [
      {
        file: path.join(l.hooksDir, "pre-commit"),
        mode: platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK,
      },
    ]);
    assert.equal(calls.length, 6);
    assert.deepEqual(calls[0], {
      command: "git",
      args: ["--version"],
      cwd: root,
      stdio: "inherit",
    });
    if (platform === "win32") {
      assert.deepEqual(calls[1], {
        command: "cmd.exe",
        args: ["/d", "/s", "/c", "npm.cmd --version"],
        cwd: root,
        stdio: "pipe",
      });
      assert.deepEqual(calls[3], {
        command: "cmd.exe",
        args: ["/d", "/s", "/c", "npm.cmd ci --include=dev --ignore-scripts"],
        cwd: root,
        stdio: "inherit",
      });
    } else {
      assert.deepEqual(calls[1], {
        command: "npm",
        args: ["--version"],
        cwd: root,
        stdio: "pipe",
      });
      assert.deepEqual(calls[3], {
        command: "npm",
        args: ["ci", "--include=dev", "--ignore-scripts"],
        cwd: root,
        stdio: "inherit",
      });
    }
    assert.deepEqual(calls[2], {
      command: "go",
      args: ["mod", "download"],
      cwd: path.join(root, "hooks/go"),
      stdio: "inherit",
    });
    assert.deepEqual(calls[4], {
      command: process.execPath,
      args: [".github/tools/src/scripts/install-hooks.ts", "--required"],
      cwd: root,
      stdio: "inherit",
    });
    assert.deepEqual(calls[5], {
      command: "git",
      args: ["config", "--get", "core.hooksPath"],
      cwd: root,
      stdio: "pipe",
    });
  }

  // Node floor failure stops before spawning git.
  {
    const root = makeRoot({ node: ">=26.13.1", npm: ">=12.2.2" });
    let spawned = 0;
    const err: string[] = [];
    const status = setupWorktree({
      root,
      nodeVersion: "26.12.0",
      spawn: () => {
        spawned++;
        return { status: 0, signal: null, stdout: "", stderr: "" };
      },
      error: (m) => err.push(m),
    });
    assert.equal(status, 1);
    assert.equal(spawned, 0);
    assert.match(err[0]!, /Node >=26\.13\.1 required; found 26\.12\.0/);
    assert.match(err[1]!, /Check the prerequisites/);
  }

  // Spawn error, nonzero exit, signal failure, bad npm version, old npm, unsupported npm ranges, and mismatched hooksPath.
  for (const [label, engines, spawn, expected] of [
    [
      "spawn error",
      { node: ">=26.0.0", npm: ">=12.2.2" },
      () => ({
        error: new Error("ENOENT"),
        status: null,
        signal: null,
        stdout: "",
        stderr: "",
      }),
      /Cannot run git: ENOENT/,
    ],
    [
      "signal failure",
      { node: ">=26.0.0", npm: ">=12.2.2" },
      () => ({
        status: null,
        signal: "SIGTERM" as const,
        stdout: "",
        stderr: "killed",
      }),
      /git failed \(SIGTERM\)\. killed/,
    ],
    [
      "nonzero exit",
      { node: ">=26.0.0", npm: ">=12.2.2" },
      () => ({ status: 2, signal: null, stdout: "", stderr: "bad" }),
      /git failed \(2\)\. bad/,
    ],
    [
      "invalid npm version",
      { node: ">=26.0.0", npm: ">=12.2.2" },
      (cmd: string) => ({
        status: 0,
        signal: null,
        stdout: cmd === "npm" ? "v12.2.2\n" : "",
        stderr: "",
      }),
      /npm --version printed "v12\.2\.2", not a version/,
    ],
    [
      "old npm with unsupported compound range",
      { node: ">=26.0.0", npm: ">=12.2.2 || >=13.0.0" },
      (cmd: string) => ({
        status: 0,
        signal: null,
        stdout: cmd === "npm" ? "12.0.0\n" : "",
        stderr: "",
      }),
      /Unsupported npm range ">=12\.2\.2 \|\| >=13\.0\.0": use >=X\.Y\.Z/,
    ],
    [
      "old npm with non->= operator",
      { node: ">=26.0.0", npm: "^12.2.2" },
      (cmd: string) => ({
        status: 0,
        signal: null,
        stdout: cmd === "npm" ? "12.0.0\n" : "",
        stderr: "",
      }),
      /Unsupported npm range "\^12\.2\.2": use >=X\.Y\.Z/,
    ],
    [
      "old npm upgrade hint",
      { node: ">=26.0.0", npm: ">=12.2.2" },
      (cmd: string) => ({
        status: 0,
        signal: null,
        stdout: cmd === "npm" ? "12.2.1\n" : "",
        stderr: "",
      }),
      /npm install --global npm@12\.2\.2/,
    ],
    [
      "mismatched core.hooksPath",
      { node: ">=26.0.0", npm: ">=12.2.2" },
      (cmd: string, args: string[]) => ({
        status: 0,
        signal: null,
        stdout:
          cmd === "npm" && args[0] === "--version"
            ? "12.2.2\n"
            : cmd === "git" && args[0] === "config"
              ? "/wrong/path\n"
              : "",
        stderr: "",
      }),
      /Git hooks were not activated/,
    ],
  ] as const) {
    const root = makeRoot(engines);
    const l = layout(root);
    const err: string[] = [];
    const status = setupWorktree({
      root,
      platform: "linux",
      nodeVersion: "26.13.1",
      resolveLayout: () => l,
      access: () => {},
      log: () => {},
      error: (m) => err.push(m),
      spawn,
    });
    assert.equal(status, 1, label);
    assert.match(err.join("\n"), expected, label);
  }
});
