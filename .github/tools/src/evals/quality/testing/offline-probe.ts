import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import promises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Loaded in the disposable CLI process before the registry. Stop even when
// the caller would catch an error and silently fall back to another source.
function observe(inputs: string[]) {
  const allowed = new Set(inputs.map((file) => path.resolve(file)));
  const roots = new Set([...allowed].map((file) => path.dirname(file)));
  const source = fileURLToPath(new URL("../../", import.meta.url));
  const dependencies = fileURLToPath(
    new URL("../../../../../../node_modules/", import.meta.url),
  );
  const rootManifest = fileURLToPath(
    new URL("../../../../../../package.json", import.meta.url),
  );
  function violation(kind: string, name: string): never {
    fs.writeSync(2, `offline violation: ${kind}: ${name}\n`);
    process.exit(91);
  }

  function intercept(api: object, name: string, check: (arg: unknown) => void) {
    const fn = Reflect.get(api, name);
    if (typeof fn !== "function") return;
    Reflect.set(
      api,
      name,
      new Proxy(fn, {
        apply(target, receiver, args) {
          check(args[0]);
          return Reflect.apply(target, receiver, args);
        },
      }),
    );
  }
  for (const api of [fs, promises]) {
    for (const method of [
      "open",
      "readFile",
      "createReadStream",
      "stat",
      "lstat",
      "exists",
      "access",
      "realpath",
      "readlink",
      "opendir",
      "readdir",
      "glob",
    ]) {
      for (const suffix of ["", "Sync"]) {
        intercept(api, method + suffix, (arg) => {
          if (typeof arg === "number") return; // Already observed on open.
          const file = path.resolve(
            arg instanceof URL ? fileURLToPath(arg) : String(arg),
          );
          if (["opendir", "readdir", "glob"].includes(method))
            violation("listing", file);
          // The module loader and Windows' in-process Koffi metadata queries
          // need their code, but no recorded vectors or source-tree fixtures.
          // Koffi's version check also reads its pin from the root manifest,
          // so that one file is allowed by exact path.
          if (file.startsWith(source) && file.endsWith(".ts")) return;
          if (
            file.startsWith(dependencies) &&
            /\.(?:[cm]?js|json|node)$/.test(file)
          )
            return;
          if (file === rootManifest) return;
          if (!allowed.has(file) && !roots.has(file)) violation("read", file);
        });
      }
    }
  }
  for (const method of [
    "spawn",
    "spawnSync",
    "exec",
    "execSync",
    "execFile",
    "execFileSync",
    "fork",
  ]) {
    intercept(childProcess, method, (command) =>
      violation("launch", String(command)),
    );
  }
  syncBuiltinESMExports();
}

if (new URL(import.meta.url).search === "?observe") {
  observe(JSON.parse(process.env.QUALITY_INPUTS!));
}

function snapshot(cwd: string) {
  return fs
    .readdirSync(cwd, { recursive: true, withFileTypes: true })
    .map((entry) => ({
      name: path.join(path.relative(cwd, entry.parentPath), entry.name),
      entry,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map(({ name, entry }) => {
      const file = path.join(cwd, name);
      if (!entry.isFile()) {
        const stat = fs.lstatSync(file, { bigint: true });
        return [name, stat.mode, stat.mtimeNs, null];
      }
      const fd = fs.openSync(
        file,
        fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0),
      );
      try {
        const stat = fs.fstatSync(fd, { bigint: true });
        const digest = stat.isFile()
          ? createHash("sha256").update(fs.readFileSync(fd)).digest("hex")
          : null;
        return [name, stat.mode, stat.mtimeNs, digest];
      } finally {
        fs.closeSync(fd);
      }
    });
}

export function prepareOfflineProbe(cwd: string) {
  const home = path.join(cwd, "home");
  const bin = path.join(cwd, "bin");
  for (const name of [
    ".github/evals/skills.yaml",
    "results/codex.scorecard.json",
    "home/.codex/history.jsonl",
    "suite/cycle.json",
  ]) {
    const file = path.join(cwd, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "offline sentinel", { flag: "wx" });
  }
  fs.mkdirSync(bin);
  for (const provider of [
    "claude",
    "codex",
    "copilot",
    "agy",
    "offline-test-provider",
  ]) {
    const windows = process.platform === "win32";
    fs.writeFileSync(
      path.join(bin, provider + (windows ? ".cmd" : "")),
      windows
        ? "@echo launched>launched.txt\r\nexit /b 92\r\n"
        : "#!/bin/sh\necho launched > launched.txt\nexit 92\n",
      { mode: 0o755 },
    );
  }
  return (args: string[], inputs: string[]) => {
    const before = snapshot(cwd);
    const result = childProcess.spawnSync(
      process.execPath,
      ["--import", import.meta.url + "?observe", ...args],
      {
        cwd,
        env: {
          SystemRoot: process.env.SystemRoot,
          TEMP: process.env.TEMP,
          TMP: process.env.TMP,
          HOME: home,
          USERPROFILE: home,
          PATH: bin,
          QUALITY_INPUTS: JSON.stringify(inputs),
        },
        encoding: "utf8",
        windowsHide: true,
      },
    );
    assert.deepEqual(snapshot(cwd), before, "caller or suite changed");
    assert.ifError(result.error);
    return result;
  };
}
