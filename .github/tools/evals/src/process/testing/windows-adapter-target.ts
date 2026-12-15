import { spawn } from "node:child_process";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Readers wait for these files to exist and then parse them. Renaming a
// complete file into place keeps a reader from seeing it before its content.
function publish(path: string, value: unknown) {
  writeFileSync(`${path}.tmp`, JSON.stringify(value));
  renameSync(`${path}.tmp`, path);
}

const [role, dir] = process.argv.slice(2) as [string, string];
setTimeout(() => process.exit(124), 15_000);
if (role === "quiet") {
  process.stdout.write("target stdout\n");
  process.stderr.write("target stderr\n");
  process.exitCode = 23;
  setImmediate(() => process.exit(23));
} else if (role === "leaf") {
  publish(join(dir, "leaf.json"), { pid: process.pid });
  const release = setInterval(() => {
    if (existsSync(join(dir, "release"))) {
      clearInterval(release);
      process.exit(0);
    }
  }, 25);
} else if (role === "live" || role === "tree" || role === "held-tree") {
  if (role === "tree") {
    const child = spawn(process.execPath, [import.meta.filename, "leaf", dir], {
      cwd: process.cwd(),
      env: process.env,
      detached: true,
      windowsHide: true,
      stdio: "ignore",
    });
    child.on("error", () => process.exit(71));
    child.unref();
  }
  if (role === "held-tree") {
    const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
    const file = quote(join(dir, "held.txt"));
    const marker = quote(join(dir, "leaf.json"));
    const pending = quote(join(dir, "leaf.json.tmp"));
    const holder = [
      "$ErrorActionPreference = 'Stop'",
      `$file = [IO.File]::Open(${file},[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::Read)`,
      "try {",
      `  [IO.File]::WriteAllText(${pending},('{"pid":' + $PID + '}'))`,
      `  [IO.File]::Move(${pending},${marker})`,
      "  Start-Sleep -Seconds 20",
      "} finally { $file.Dispose() }",
    ].join("\n");
    const shell = join(
      process.env.SYSTEMROOT!,
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    const child = spawn(
      shell,
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(holder, "utf16le").toString("base64"),
      ],
      { windowsHide: true, stdio: ["ignore", "ignore", "inherit"] },
    );
    child.on("error", () => process.exit(71));
    child.on("exit", (code) => {
      if (code !== 0) process.exit(72);
    });
  }
  const ready = setInterval(() => {
    if (role !== "live" && !existsSync(join(dir, "leaf.json"))) return;
    clearInterval(ready);
    publish(join(dir, "target.json"), { pid: process.pid });
  }, 25);
  const release = setInterval(() => {
    if (existsSync(join(dir, "leader-exit"))) {
      clearInterval(release);
      process.exit(0);
    }
    if (existsSync(join(dir, "release"))) process.exit(0);
  }, 25);
} else {
  process.exit(64);
}
