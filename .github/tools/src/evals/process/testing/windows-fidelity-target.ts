import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [role, directory, ...args] = process.argv.slice(2) as [
  string,
  string,
  ...string[],
];
const lifetime = setTimeout(() => process.exit(124), 15_000);
writeFileSync(join(directory, "target-executed"), role);
const finish = (value: unknown) => {
  clearTimeout(lifetime);
  process.stdout.write(JSON.stringify(value) + "\n", () => process.exit(0));
};
if (role === "exit") {
  clearTimeout(lifetime);
  process.exit(Number(args[0]!));
} else if (role === "stdin") {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of process.stdin) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  finish({ bytes, sha256: hash.digest("hex") });
} else if (role === "output") {
  const stdout = Buffer.alloc(3 * 1024 * 1024);
  const stderr = Buffer.alloc(stdout.length);
  for (let i = 0; i < stdout.length; i++) {
    stdout[i] = i % 251;
    stderr[i] = 255 - (i % 251);
  }
  await Promise.all([
    new Promise<void>((resolve, reject) =>
      process.stdout.write(stdout, (error) =>
        error ? reject(error) : resolve(),
      ),
    ),
    new Promise<void>((resolve, reject) =>
      process.stderr.write(stderr, (error) =>
        error ? reject(error) : resolve(),
      ),
    ),
  ]);
  clearTimeout(lifetime);
  process.exit(0);
} else if (role === "argv") {
  finish({ args, cwd: process.cwd() });
} else if (role === "length") {
  finish({
    length: args[0]!.length,
    sha256: createHash("sha256").update(args[0]!).digest("hex"),
  });
} else if (role === "writer") {
  const bytes = Buffer.alloc(4096, 0x61);
  process.stdout.write(bytes);
  // The worker waits for this file to exist and then parses it. Renaming a
  // complete file into place keeps it from reading the file before its content.
  writeFileSync(
    join(directory, "writer.json.tmp"),
    JSON.stringify({ pid: process.pid }),
  );
  renameSync(
    join(directory, "writer.json.tmp"),
    join(directory, "writer.json"),
  );
  setInterval(() => {
    if (existsSync(join(directory, "release"))) process.exit(0);
    process.stdout.write(bytes);
  }, 20);
} else if (role === "writer-leader") {
  const writer = spawn(
    process.execPath,
    [import.meta.filename, "writer", directory],
    {
      cwd: process.cwd(),
      env: process.env,
      detached: true,
      windowsHide: true,
      stdio: ["ignore", "inherit", "inherit"],
    },
  );
  writer.on("error", () => process.exit(71));
  writer.unref();
  setInterval(() => {
    if (existsSync(join(directory, "leader-exit"))) process.exit(0);
  }, 20);
} else process.exit(64);
