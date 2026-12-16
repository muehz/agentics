import { spawn } from "node:child_process";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Readers wait for these files to exist and then parse them. Renaming a
// complete file into place keeps a reader from seeing it before its content.
function publish(path: string, value: { pid: number }) {
  writeFileSync(`${path}.tmp`, JSON.stringify(value));
  renameSync(`${path}.tmp`, path);
}

const [role, directory] = process.argv.slice(2) as [string, string];
setTimeout(() => process.exit(124), 20_000);
if (role === "leaf") {
  publish(join(directory, "leaf.json"), { pid: process.pid });
  setInterval(() => {
    if (existsSync(join(directory, "release"))) process.exit(0);
  }, 20);
} else {
  const leaf = spawn(
    process.execPath,
    [import.meta.filename, "leaf", directory],
    {
      cwd: process.cwd(),
      env: process.env,
      windowsHide: true,
      detached: true,
      stdio: "ignore",
    },
  );
  leaf.on("error", () => process.exit(71));
  leaf.unref();
  const ready = setInterval(() => {
    if (existsSync(join(directory, "leaf.json"))) {
      publish(join(directory, "leader.json"), { pid: process.pid });
      clearInterval(ready);
    }
  }, 20);
  setInterval(() => {
    if (
      existsSync(join(directory, "leader-exit")) ||
      existsSync(join(directory, "release"))
    )
      process.exit(0);
  }, 20);
}
