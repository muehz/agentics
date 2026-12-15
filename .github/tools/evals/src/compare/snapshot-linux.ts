import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import type { SnapshotEntry } from "./snapshot-contract.ts";
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  opendirSync,
  readlinkSync,
  readSync,
  statfsSync,
} from "node:fs";
import { snapshotLimits, type SnapshotLimits } from "./snapshot-contract.ts";
import { resolve } from "node:path";

// Linux asm-generic/fcntl.h; qualified only on x64 and arm64.
const O_PATH = 0x200000;
const nativeChild = (fd: number, name: string) =>
  Buffer.concat([
    Buffer.from("/proc/self/fd/" + fd + "/"),
    Buffer.from(encodeByteString(name)),
  ]);
const procPath = (fd: number) => `/proc/self/fd/${fd}`;

/** Read regular inodes through retained metadata handles; observe link targets without following them. */
export function snapshotLinux(
  root: string,
  exclude: readonly string[],
  limits: SnapshotLimits = snapshotLimits,
  deadline = Date.now() + limits.deadlineMs,
): Map<string, SnapshotEntry> {
  if (
    !["x64", "arm64"].includes(process.arch) ||
    statfsSync("/proc/self/fd").type !== 0x9fa0 ||
    constants.O_NOFOLLOW === undefined ||
    constants.O_DIRECTORY === undefined
  )
    throw new Error(
      "SNAPSHOT_CAPABILITY_UNAVAILABLE: Linux procfs metadata handles required",
    );
  const files = new Map<string, SnapshotEntry>(),
    excluded = new Set([".git", ...exclude]);
  let count = 0,
    total = 0;
  function check(): void {
    if (Date.now() >= deadline) throw new Error("Snapshot deadline exceeded");
  }
  function child(parent: number, name: string): number {
    check();
    if (
      !name ||
      name === "." ||
      name === ".." ||
      name.includes("/") ||
      name.includes("\0")
    )
      throw new Error("Invalid snapshot component");
    return openSync(nativeChild(parent, name), O_PATH | constants.O_NOFOLLOW);
  }
  function walk(fd: number, prefix: string, depth: number): void {
    if (depth > limits.depth) throw new Error("Snapshot depth limit exceeded");
    const names: string[] = [],
      dir = opendirSync(procPath(fd), { encoding: "buffer" as BufferEncoding });
    try {
      for (;;) {
        check();
        const entry = dir.readSync();
        if (!entry) break;
        if (names.length >= limits.entries)
          throw new Error("Snapshot entry limit exceeded");
        names.push(decodeByteString(entry.name as unknown as Buffer));
      }
    } finally {
      dir.closeSync();
    }
    for (const name of names.sort()) {
      const relative = prefix ? `${prefix}/${name}` : name;
      if (excluded.has(relative)) continue;
      if (++count > limits.entries)
        throw new Error("Snapshot entry limit exceeded");
      const meta = child(fd, name);
      try {
        const info = fstatSync(meta, { bigint: true });
        let data: Buffer;
        if (info.isDirectory()) {
          walk(meta, relative, depth + 1);
          continue;
        }
        if (info.isSymbolicLink()) {
          // This is a per-name metadata observation, not an atomic inode snapshot.
          // Even a replacement link supplies only its text, never target contents.
          data = readlinkSync(nativeChild(fd, name), {
            encoding: "buffer",
          });
        } else if (info.isFile()) {
          if (info.size > BigInt(limits.fileBytes))
            throw new Error("Snapshot file limit exceeded");
          // Follow only the trusted procfs reference to an already classified
          // regular inode, keeping its metadata descriptor alive until close.
          const input = openSync(procPath(meta), constants.O_RDONLY);
          try {
            const opened = fstatSync(input, { bigint: true });
            if (
              !opened.isFile() ||
              opened.dev !== info.dev ||
              opened.ino !== info.ino
            )
              throw new Error("Snapshot handle identity changed");
            const chunks: Buffer[] = [];
            let size = 0;
            for (;;) {
              check();
              const buffer = Buffer.allocUnsafe(65536);
              const n = readSync(input, buffer, 0, buffer.length, null);
              if (!n) break;
              size += n;
              if (size > limits.fileBytes || total + size > limits.totalBytes)
                throw new Error("Snapshot byte limit exceeded");
              chunks.push(buffer.subarray(0, n));
            }
            data = Buffer.concat(chunks, size);
          } finally {
            closeSync(input);
          }
        } else continue;
        total += data.length;
        if (total > limits.totalBytes)
          throw new Error("Snapshot byte limit exceeded");
        files.set(relative, {
          kind: info.isSymbolicLink() ? "symlink" : "file",
          bytes: data,
        });
      } finally {
        closeSync(meta);
      }
    }
  }
  let anchor = openSync(
    "/",
    O_PATH | constants.O_NOFOLLOW | constants.O_DIRECTORY,
  );
  try {
    for (const part of resolve(root).split("/").filter(Boolean)) {
      const next = child(anchor, part);
      try {
        if (!fstatSync(next).isDirectory())
          throw new Error(
            "Snapshot ancestor must be a directory without links",
          );
      } catch (error) {
        closeSync(next);
        throw error;
      }
      closeSync(anchor);
      anchor = next;
    }
    walk(anchor, "", 0);
  } finally {
    closeSync(anchor);
  }
  return files;
}
