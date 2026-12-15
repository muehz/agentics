import assert from "node:assert/strict";
import {
  existsSync,
  readFileSync,
  readSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [scenario, directory] = process.argv.slice(2) as [string, string];

async function observeSentinel() {
  const { default: koffi } = await import("koffi");
  const kernel = koffi.load(
    join(process.env.SYSTEMROOT!, "System32", "kernel32.dll"),
  );
  const getLastError = kernel.func("__stdcall", "GetLastError", "uint32_t", []);
  const getHandleInformation = kernel.func(
    "__stdcall",
    "GetHandleInformation",
    "int32_t",
    ["uintptr_t", "void *"],
  );
  const getFileType = kernel.func("__stdcall", "GetFileType", "uint32_t", [
    "uintptr_t",
  ]);
  const readFile = kernel.func("__stdcall", "ReadFile", "int32_t", [
    "uintptr_t",
    "void *",
    "uint32_t",
    "void *",
    "void *",
  ]);
  const handleText = readFileSync(join(directory, "sentinel-handle"), "utf8");
  assert.match(handleText, /^[1-9][0-9]*$/);
  const handle = BigInt(handleText);
  const flags = Buffer.alloc(4);
  if (!getHandleInformation(handle, flags)) return { error: getLastError() };
  // A reused numeric handle can name an unrelated object. Read only disk files.
  assert.equal(getFileType(handle), 1, "sentinel is not a disk file");
  const bytes = Buffer.alloc(128);
  const count = Buffer.alloc(4);
  assert.ok(
    readFile(handle, bytes, bytes.length, count, null),
    "sentinel read failed",
  );
  return { contents: bytes.subarray(0, count.readUInt32LE()).toString("utf8") };
}

if (scenario === "sentinel") {
  process.stdout.write(JSON.stringify(await observeSentinel()));
} else if (scenario === "stdio") {
  const byte = Buffer.alloc(1);
  const length = readSync(0, byte);
  process.stdout.write(
    length === 0 ? "eof\n" : `read ${byte.toString("utf8")}\n`,
  );
  process.stderr.write("stderr\n");
} else if (scenario === "held") {
  const pending = join(directory, "ready.tmp");
  writeFileSync(pending, String(process.pid), { flag: "wx" });
  renameSync(pending, join(directory, "ready"));
  const release = join(directory, "release");
  const deadline = performance.now() + 15_000;
  while (!existsSync(release)) {
    assert.ok(
      performance.now() < deadline,
      "target release was never signalled",
    );
    await delay(20);
  }
  process.stdout.write("released\n");
} else {
  throw new Error(`unknown handle isolation target mode ${scenario}`);
}
