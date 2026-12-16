import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { runManaged, type ManagedSpec } from "../process/index.ts";
import {
  runHookBridge,
  type HookBridgeContext,
} from "../workspace/hook-bridge.ts";
import { HOOK_BINARY_LIMIT } from "../workspace/hook-profile.ts";
import { blockingHookReply } from "../workspace/hook-response.ts";

// Minimal synthetic native image for offline hook tests. Never executed:
// keeps fixture binaries tiny even when the host Node executable exceeds
// HOOK_BINARY_LIMIT (128 MiB).
export function offlineHookImage(
  platform: NodeJS.Platform = process.platform,
): Buffer {
  const image = Buffer.alloc(512);
  if (platform === "win32") {
    const pe = 64;
    const optional = 112;
    const table = pe + 24 + optional;
    image.writeUInt16LE(0x5a4d, 0);
    image.writeUInt32LE(pe, 0x3c);
    image.writeUInt32LE(0x4550, pe);
    image.writeUInt16LE(0x8664, pe + 4);
    image.writeUInt16LE(1, pe + 6);
    image.writeUInt16LE(optional, pe + 20);
    image.writeUInt16LE(0x0002, pe + 22);
    image.writeUInt16LE(0x020b, pe + 24);
    image.writeUInt32LE(0x1000, pe + 40);
    image.writeUInt16LE(3, pe + 24 + 68);
    image.writeUInt32LE(0x1000, table + 12);
    image.writeUInt32LE(64, table + 16);
    image.writeUInt32LE(256, table + 20);
    image.writeUInt32LE(0x20000000, table + 36);
    return image;
  }
  const commands = [
    [0x19, 72],
    [0x80000028, 24, 400],
    [0x32, 24, 1, 0x000b0000],
  ];
  image.writeUInt32LE(0xfeedfacf, 0);
  image.writeUInt32LE(0x0100000c, 4);
  image.writeUInt32LE(2, 12);
  image.writeUInt32LE(commands.length, 16);
  let offset = 32;
  for (const words of commands) {
    words.forEach((value, index) =>
      image.writeUInt32LE(value, offset + index * 4),
    );
    offset += words[1]!;
  }
  image.writeUInt32LE(offset - 32, 20);
  image.writeBigUInt64LE(BigInt(image.length), 32 + 48);
  image.writeUInt32LE(5, 32 + 60);
  return image;
}

export function writeOfflineHookImage(
  dest: string,
  platform: NodeJS.Platform = process.platform,
): Buffer {
  const image = offlineHookImage(platform);
  writeFileSync(dest, image, { mode: 0o700 });
  if (process.platform !== "win32") chmodSync(dest, 0o700);
  return image;
}

function digest(path: string) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.size > HOOK_BINARY_LIMIT) throw new Error();
    return createHash("sha256").update(readFileSync(fd)).digest("hex");
  } finally {
    closeSync(fd);
  }
}

// Only the test double can replace the helper with the inert runtime and a fixed script.
export function sandboxDouble(context: HookBridgeContext) {
  return async (spec: ManagedSpec) => {
    const windows = process.platform === "win32";
    const binary = join(context.privateDir, windows ? "agx.exe" : "agx");
    const expectedDigest = createHash("sha256")
      .update(offlineHookImage(windows ? "win32" : "darwin"))
      .digest("hex");
    const profile =
      spec.args[spec.args.indexOf('default_permissions="eval_workspace"') + 2];
    const fixed = ["codex", "pre-tool"];
    if (
      spec.command !== process.execPath ||
      context.binary !== binary ||
      spec.cwd !== context.repoDir ||
      spec.env?.HOME !== context.guardHome ||
      spec.env?.USERPROFILE !== context.guardHome ||
      spec.args[0] !== "sandbox" ||
      spec.args[1] !== (windows ? "windows" : "macos") ||
      !spec.args.includes("--ignore-user-config") ||
      !spec.args.includes("--ignore-rules") ||
      !profile?.includes('":workspace_roots"={"."="read",".git"="read"}') ||
      !profile.includes(JSON.stringify(context.privateDir) + '="none"') ||
      !profile.includes(JSON.stringify(context.guardHome) + '="write"') ||
      !profile.includes(JSON.stringify(binary) + '="read"') ||
      !spec.args.includes(
        "permissions.eval_workspace.network={enabled=false}",
      ) ||
      !isDeepStrictEqual(spec.args, [
        ...context.sandbox.args,
        "--",
        binary,
        ...fixed,
      ]) ||
      digest(binary) !== expectedDigest
    )
      throw new Error("unexpected fixture request");
    return runManaged({
      ...spec,
      command: process.execPath,
      args: [join(import.meta.dirname, "hook-guard-double.ts"), ...fixed],
    });
  };
}

if (import.meta.main) {
  let reply: string = blockingHookReply;
  try {
    const root = dirname(process.env.CODEX_HOME!);
    const context: HookBridgeContext = JSON.parse(
      readFileSync(join(root, "turn.json"), "utf8"),
    );
    if (
      process.argv[2] !==
        join(import.meta.dirname, "../workspace/hook-bridge.ts") ||
      context.repoDir !== process.cwd() ||
      root !== context.privateDir
    )
      throw new Error();
    if (context.turn === 2)
      writeFileSync(
        join(root, "bridge-owners"),
        JSON.stringify([process.ppid, process.pid]),
      );
    reply = (
      await runHookBridge(context, process.stdin, sandboxDouble(context))
    ).reply;
  } catch {
    process.exitCode = 1;
  }
  process.stdout.write(reply);
}
