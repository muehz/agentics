import { spawn } from "node:child_process";
import {
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const [mode, directory, stdoutCount = "0", stderrCount = "0"] =
  process.argv.slice(2) as [string, string, string?, string?];
const source = fileURLToPath(import.meta.url);
const release = path.join(directory, "release");
const lifetime = setTimeout(() => process.exit(70), 6000);

function identity() {
  const stat = readFileSync("/proc/self/stat", "utf8");
  return {
    pid: process.pid,
    startTime: stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[19],
  };
}

function pattern(name: "stdout" | "stderr", length: number) {
  const seed = Buffer.from(
    name === "stdout" ? "stdout-0123456789\n" : "stderr-9876543210\n",
  );
  const bytes = Buffer.alloc(length);
  for (let index = 0; index < length; index++)
    bytes[index] = seed[index % seed.length]!;
  return bytes;
}

function write(fd: number, bytes: Buffer) {
  for (let offset = 0; offset < bytes.length;) {
    const count = writeSync(fd, bytes, offset, bytes.length - offset);
    if (count <= 0) throw new Error("fixture write made no progress");
    offset += count;
  }
}

if (mode === "leaf") {
  write(1, Buffer.from("leaf holds capture pipe\n"));
  // The test parses this file once it exists. Renaming a complete file into
  // place keeps it from reading the file before its content.
  const leaf = path.join(directory, "leaf.json");
  writeFileSync(`${leaf}.tmp`, JSON.stringify(identity()));
  renameSync(`${leaf}.tmp`, leaf);
  const heartbeat = () => {
    try {
      if (existsSync(release)) process.exit(0);
      writeFileSync(path.join(directory, "leaf.hb"), "alive");
    } catch {
      process.exit(0);
    }
  };
  heartbeat();
  setInterval(heartbeat, 25);
} else if (mode === "group" || mode === "session") {
  const child = spawn(process.execPath, [source, "leaf", directory], {
    cwd: tmpdir(),
    env: { ...process.env },
    detached: mode === "session",
    stdio: ["ignore", 1, 2],
  });
  child.on("error", (error) => {
    throw error;
  });
  child.unref();
  const until = performance.now() + 2500;
  while (!existsSync(path.join(directory, "leaf.json"))) {
    if (performance.now() >= until) throw new Error("capture leaf not ready");
    await delay(10);
  }
  writeFileSync(
    path.join(directory, "leader.json"),
    JSON.stringify(identity()),
  );
  clearTimeout(lifetime);
  process.exit(0);
} else {
  writeFileSync(
    path.join(directory, "leader.json"),
    JSON.stringify(identity()),
  );
  const stdout = pattern("stdout", Number(stdoutCount));
  const stderr = pattern("stderr", Number(stderrCount));
  if (mode === "dual") {
    for (
      let offset = 0;
      offset < Math.max(stdout.length, stderr.length);
      offset += 32768
    ) {
      write(1, stdout.subarray(offset, offset + 32768));
      write(2, stderr.subarray(offset, offset + 32768));
    }
  } else {
    write(1, stdout);
    write(2, stderr);
  }
  clearTimeout(lifetime);
  if (mode === "linger") setTimeout(() => process.exit(0), 1000);
  else process.exit(0);
}
