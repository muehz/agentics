import { closeSync, existsSync, openSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join, parse } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { loadWindowsNative } from "../../process/windows-native.ts";
import { pinnedKoffiVersion } from "../../process/koffi-pin.ts";

function holdWindowsFile(file: string) {
  const systemRoot = process.env.SYSTEMROOT;
  if (
    !systemRoot ||
    !isAbsolute(systemRoot) ||
    !/^(?:\\\\\?\\)?[a-z]:[\\/]$/i.test(parse(systemRoot).root)
  )
    throw new Error("absolute SYSTEMROOT required for held file");
  const koffi: typeof import("koffi") = createRequire(import.meta.url)("koffi");
  if (koffi.version !== pinnedKoffiVersion())
    throw new Error("pinned koffi required for held file");
  const kernel32 = koffi.load(join(systemRoot, "System32", "kernel32.dll"));
  const createFile = kernel32.func("CreateFileW", "uintptr_t", [
    "str16",
    "uint32_t",
    "uint32_t",
    "void *",
    "uint32_t",
    "uint32_t",
    "uintptr_t",
  ]);
  const native = loadWindowsNative();
  const self = native.openMember(BigInt(process.pid));
  let creationTime: string;
  try {
    creationTime = native.creationTime(self).toString();
  } finally {
    native.close(self);
  }
  // GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, CREATE_NEW.
  const handle = BigInt(createFile(file, 0xc0000000, 3, null, 1, 0x80, 0));
  if (handle === 0xffffffffffffffffn)
    throw new Error("CreateFileW held file failed");
  return { creationTime, release: () => native.close(handle) };
}

const args = process.argv.slice(2);
const [lane, recordDir, parent, option] = args;
const deadline = performance.now() + 120_000;
let release: (() => void) | undefined;
try {
  const parentPid = Number(parent);
  if (
    (args.length !== 3 && !(args.length === 4 && option === "hold-file")) ||
    !lane ||
    !["claude", "codex", "copilot", "agy"].includes(lane) ||
    !recordDir ||
    !Number.isSafeInteger(parentPid) ||
    parentPid <= 0 ||
    parentPid !== process.ppid
  )
    throw new Error();
  const pid = process.pid,
    heartbeat = `descendant-${pid}.hb`;
  let creationTime: string | undefined;
  if (option === "hold-file") {
    const file = join(recordDir, `descendant-${pid}.held`);
    if (process.platform === "win32") {
      ({ creationTime, release } = holdWindowsFile(file));
    } else {
      const fd = openSync(file, "wx", 0o600);
      release = () => closeSync(fd);
    }
  }
  writeFileSync(
    join(recordDir, `descendant-${pid}.record.json`),
    JSON.stringify({
      role: "descendant",
      lane,
      parentPid,
      pid,
      heartbeat,
      creationTime,
    }),
    { flag: "wx" },
  );
  writeFileSync(join(recordDir, `descendant-${pid}.pid`), String(pid), {
    flag: "wx",
  });
  for (;;) {
    // Release and write failure are cooperative lifetime bounds, not PID signaling authority.
    if (performance.now() >= deadline) break;
    if (existsSync(join(recordDir, "release"))) break;
    writeFileSync(join(recordDir, heartbeat), String(Date.now()));
    await delay(Math.max(0, Math.min(100, deadline - performance.now())));
  }
} catch {
  process.exitCode = 70;
} finally {
  release?.();
}
