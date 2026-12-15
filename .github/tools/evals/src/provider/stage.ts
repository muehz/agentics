import { randomBytes } from "node:crypto";
import path from "node:path";
import { encodeByteString, decodeByteString } from "../encoding/byte-string.ts";
import { compareBytes } from "../encoding/text.ts";
import { windowsBase, windowsClean } from "../platform/windows-path.ts";
import {
  openStageParent,
  joinStageErrors,
  type StageParent,
  type StageRetry,
  type StageDestination,
  type OwnedStage,
} from "./stage-root.ts";
import { openStageSource, type StageSource } from "./stage-source.ts";
import { tempDirectory } from "./temp-directory.ts";

export interface StageOverrides extends StageRetry {
  tempDir?: () => Promise<string>;
  name?: () => string;
  openSource?: (path: string) => Promise<StageSource>;
  openParent?: (path: string) => Promise<StageParent>;
  /**
   * Optional root-relative slash-path replacements written in place of the
   * corresponding regular source file during staging. Source symlink and
   * regular-file checks still run before any override is written.
   */
  fileOverrides?: ReadonlyMap<string, Uint8Array>;
  /**
   * Optional root-relative slash paths omitted from the staged copy (for
   * example `_eval/rubric.md` in subject workspaces). Source symlink and
   * regular-file checks still run before any file is omitted.
   */
  omitFiles?: ReadonlySet<string>;
}
export interface StagedPacket {
  readonly dir: string;
  release(): Promise<void>;
}

export async function stagePacket(
  packet: string,
  overrides: StageOverrides = {},
): Promise<StagedPacket> {
  let source: StageSource | undefined;
  let parent: StageParent | undefined;
  let owned: OwnedStage | undefined;
  let dest: StageDestination | undefined;
  const failures: unknown[] = [];
  const attempt = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (e) {
      failures.push(e);
    }
  };
  let directory = "";
  let name = "";
  let prefix = "";
  try {
    source = await (overrides.openSource ?? openStageSource)(packet);
    directory = await (overrides.tempDir ?? tempDirectory)();
    parent = await (overrides.openParent ?? openStageParent)(directory);
    name = (overrides.name ?? stageName)();
    if (!/^agentics-evals-stage-[A-Z2-7]{26}$/.test(name))
      throw new Error("invalid stage name");
    owned = await parent.createDirectoryExclusive(name);
    await owned.verify();
    dest = await owned.openDestination();
    const leaf = nativeBase(nativeClean(packet));
    const slash =
      process.platform === "win32" ? packet.replaceAll("\\", "/") : packet;
    prefix = nativeJoin(
      slash.includes("/controls/") ? "controls/isolated" : "current",
      leaf,
    );
    const walk = async (rel: string): Promise<void> => {
      const info = await source!.lstat(rel);
      if (info.isSymbolicLink())
        throw new Error(`packet contains symlink ${rel}`);
      const target = nativeJoin(
        prefix,
        process.platform === "win32" ? rel.replaceAll("/", "\\") : rel,
      );
      if (info.isDirectory()) {
        await dest!.mkdirAll(target, 0o700);
        const entries = [...(await source!.readDir(rel))].sort((a, b) =>
          compareBytes(a.name, b.name),
        );
        for (const entry of entries)
          await walk(rel === "." ? entry.name : `${rel}/${entry.name}`);
        return;
      }
      if (!info.isFile() || info.isIrregular())
        throw new Error(`packet contains non-regular file ${rel}`);
      if (overrides.omitFiles?.has(rel)) return;
      const override = overrides.fileOverrides?.get(rel);
      if (override !== undefined) {
        let output:
          Awaited<ReturnType<StageDestination["createExclusive"]>> | undefined;
        const local: unknown[] = [];
        try {
          output = await dest!.createExclusive(target, 0o600);
          for (let offset = 0; offset < override.length;) {
            const slice = offset === 0 ? override : override.subarray(offset);
            const written = await output.write(slice);
            if (written.error != null) throw written.error;
            if (written.bytesWritten <= 0) throw new Error("short write");
            offset += written.bytesWritten;
          }
        } catch (e) {
          local.push(e);
        }
        if (output)
          try {
            await output.close();
          } catch (e) {
            local.push(e);
          }
        if (local.length) throw joinStageErrors(local);
        return;
      }
      const input = await source!.openRegular(rel);
      let output:
        Awaited<ReturnType<StageDestination["createExclusive"]>> | undefined;
      const local: unknown[] = [];
      try {
        output = await dest!.createExclusive(target, 0o600);
        const buffer = Buffer.alloc(32 * 1024);
        for (;;) {
          const read = await input.read(buffer, 0, buffer.length, null);
          if (read.bytesRead > 0) {
            const written = await output.write(
              buffer.subarray(0, read.bytesRead),
            );
            if (written.error != null) throw written.error;
            if (written.bytesWritten !== read.bytesRead)
              throw new Error("short write");
          }
          if (read.error != null) throw read.error;
          if (read.bytesRead === 0) break;
        }
      } catch (e) {
        local.push(e);
      }
      try {
        await input.close();
      } catch (e) {
        local.push(e);
      }
      if (output)
        try {
          await output.close();
        } catch (e) {
          local.push(e);
        }
      if (local.length) throw joinStageErrors(local);
    };
    await walk(".");
    await dest.verify();
  } catch (e) {
    failures.push(e);
  }
  if (source) await attempt(() => source!.close());
  if (dest) await attempt(() => dest!.close());
  const release = async () => {
    const errors: unknown[] = [];
    if (owned)
      try {
        await owned.removeOwnedTree(overrides);
      } catch (e) {
        errors.push(e);
      }
    if (parent)
      try {
        await parent.close();
      } catch (e) {
        errors.push(e);
      }
    if (errors.length) throw joinStageErrors(errors);
  };
  if (failures.length) {
    await attempt(release);
    throw joinStageErrors(failures);
  }
  return { dir: nativeJoin(directory, name, prefix), release };
}

function stageName(): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  return (
    "agentics-evals-stage-" +
    [...randomBytes(26)].map((n) => alphabet[n & 31]).join("")
  );
}

function nativeClean(input: string): string {
  if (process.platform !== "win32")
    return path.posix.normalize(input).replace(/\/$/, "") || "/";
  return windowsClean(decodeByteString(encodeByteString(input)));
}
function nativeBase(input: string): string {
  if (process.platform !== "win32") return path.posix.basename(input) || "/";
  return windowsBase(decodeByteString(encodeByteString(input)));
}
// Preserve staging's separator after a drive-only directory, per spec rule 3.
function nativeJoin(...parts: string[]): string {
  return nativeClean(parts.filter(Boolean).join(path.sep));
}
