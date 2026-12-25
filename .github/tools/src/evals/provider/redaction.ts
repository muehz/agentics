import { open as openFile } from "node:fs/promises";
import type { Redaction } from "../evidence/bindings.ts";
import { fromNodeError, FilesystemError } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { posixNodeErrorText } from "../platform/errno.ts";
import { encodeByteString } from "../encoding/byte-string.ts";
import { readOpenedFileBounded, type OpenedFile } from "../storage/read.ts";
import type { EnvSecret } from "./environment.ts";
import { windowsReadBounded, windowsWriteFile } from "./windows-native-io.ts";

export const maxRawOutputBytes = 16 << 20;

export function redactSecrets(
  data: Uint8Array,
  secrets: readonly EnvSecret[],
): { data: Buffer; redactions: Redaction[] } {
  const input = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const sorted = secrets
    .map((secret, index) => ({
      index,
      value: Buffer.from(encodeByteString(secret.value)),
      marker: Buffer.concat([
        Buffer.from("[REDACTED:"),
        Buffer.from(encodeByteString(secret.name)),
        Buffer.from("]"),
      ]),
    }))
    .filter((candidate) => candidate.value.length >= 8)
    // Longest value wins at the same offset; break equal-length ties by
    // original secret index so duplicate values keep first-seen precedence.
    .sort((a, b) => b.value.length - a.value.length || a.index - b.index);

  // Deduplicate identical secret byte values (later entries can never win).
  const candidates: typeof sorted = [];
  for (const candidate of sorted) {
    if (
      !candidates.some(
        (existing) =>
          existing.value.length === candidate.value.length &&
          existing.value.equals(candidate.value),
      )
    ) {
      candidates.push(candidate);
    }
  }

  if (candidates.length === 0 || input.length < 8) {
    return { data: Buffer.from(input), redactions: [] };
  }

  // Native Buffer.indexOf multi-secret scan: track each candidate's earliest
  // match at or after `cursor`, refreshing only candidates behind `cursor`.
  const nextPos: number[] = [];
  let bestIdx = -1;
  let bestPos = input.length;
  for (let k = 0; k < candidates.length; k++) {
    const pos = input.indexOf(candidates[k]!.value, 0);
    nextPos.push(pos);
    if (pos !== -1 && pos < bestPos) {
      bestPos = pos;
      bestIdx = k;
    }
  }

  if (bestIdx === -1) {
    return { data: Buffer.from(input), redactions: [] };
  }

  const counts = Array.from({ length: secrets.length }, () => 0);
  const parts: Buffer[] = [];
  let start = 0;
  while (bestIdx !== -1) {
    const selected = candidates[bestIdx]!;
    if (bestPos > start) parts.push(input.subarray(start, bestPos));
    parts.push(selected.marker);
    counts[selected.index]!++;
    const cursor = bestPos + selected.value.length;
    start = cursor;

    bestIdx = -1;
    bestPos = input.length;
    for (let k = 0; k < candidates.length; k++) {
      let pos = nextPos[k]!;
      if (pos === -1) continue;
      if (pos < cursor) {
        pos = input.indexOf(candidates[k]!.value, cursor);
        nextPos[k] = pos;
      }
      if (pos !== -1 && pos < bestPos) {
        bestPos = pos;
        bestIdx = k;
      }
    }
  }
  if (start < input.length) parts.push(input.subarray(start));
  return {
    data: Buffer.concat(parts),
    redactions: secrets.flatMap((secret, index) =>
      counts[index] ? [{ name: secret.name, count: counts[index]! }] : [],
    ),
  };
}

interface RedactionOverrides {
  open?: (path: string) => Promise<OpenedFile>;
  overwrite?: (path: string, data: Uint8Array) => Promise<void>;
  openForWrite?: (path: string) => Promise<WritableFile>;
}

interface WritableFile {
  writeFile(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

function nativeError(op: string, path: string, cause: unknown): unknown {
  if (
    process.platform === "win32" &&
    op === "read" &&
    cause instanceof Error &&
    (cause as NodeJS.ErrnoException).code === "EISDIR"
  )
    return new FilesystemError(op, path, "other", "Incorrect function.", {
      cause,
    });
  if (
    cause instanceof Error &&
    typeof (cause as NodeJS.ErrnoException).code === "string"
  ) {
    const code = (cause as NodeJS.ErrnoException).code!;
    const detail = posixNodeErrorText(code);
    if (detail !== undefined) {
      const kind =
        code === "ENOENT"
          ? "not-exist"
          : code === "EACCES" || code === "EPERM"
            ? "permission"
            : "other";
      return new FilesystemError(op, path, kind, detail, { cause });
    }
    return fromNodeError(op, path, cause as NodeJS.ErrnoException);
  }
  return cause;
}

async function openForRead(path: string): Promise<OpenedFile> {
  let file;
  try {
    file = await openFile(nodeFsPath(path), "r");
  } catch (cause) {
    if (
      process.platform === "win32" &&
      cause instanceof Error &&
      ["EPERM", "EACCES"].includes((cause as NodeJS.ErrnoException).code ?? "")
    )
      throw new FilesystemError(
        "open",
        path,
        "permission",
        "Access is denied.",
        {
          cause,
        },
      );
    throw nativeError("open", path, cause);
  }
  return {
    async read(buffer, offset, length, position) {
      try {
        return await file.read(buffer, offset, length, position);
      } catch (cause) {
        throw nativeError("read", path, cause);
      }
    },
    async close() {
      try {
        await file.close();
      } catch (cause) {
        throw nativeError("close", path, cause);
      }
    },
  };
}

async function openNativeForWrite(path: string): Promise<WritableFile> {
  let file;
  try {
    file = await openFile(nodeFsPath(path), "w", 0o600);
  } catch (cause) {
    throw nativeError("open", path, cause);
  }
  return {
    async writeFile(data) {
      try {
        await file.writeFile(data);
      } catch (cause) {
        throw nativeError("write", path, cause);
      }
    },
    async close() {
      try {
        await file.close();
      } catch (cause) {
        throw nativeError("close", path, cause);
      }
    },
  };
}

async function overwriteFile(
  path: string,
  data: Uint8Array,
  openForWrite: (path: string) => Promise<WritableFile>,
): Promise<void> {
  const file = await openForWrite(path);
  let failure: unknown;
  try {
    await file.writeFile(data);
  } catch (error) {
    failure = error;
  }
  try {
    await file.close();
  } catch (error) {
    if (failure === undefined) failure = error;
  }
  if (failure !== undefined) throw failure;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function redactFile(
  path: string,
  secrets: readonly EnvSecret[],
  overrides: RedactionOverrides = {},
): Promise<Redaction[]> {
  if (secrets.length === 0) return [];
  const opener = overrides.open ?? openForRead;
  const openForWrite = overrides.openForWrite ?? openNativeForWrite;
  const overwrite =
    overrides.overwrite ??
    (process.platform === "win32" && !overrides.openForWrite
      ? windowsWriteFile
      : (name: string, bytes: Uint8Array) =>
          overwriteFile(name, bytes, openForWrite));
  let data: Buffer;
  try {
    if (process.platform === "win32" && !overrides.open)
      data = await windowsReadBounded(path, maxRawOutputBytes);
    else {
      let file: OpenedFile;
      try {
        file = await opener(path);
      } catch (cause) {
        throw new Error(`open ${path}: ${message(cause)}`, { cause });
      }
      data = await readOpenedFileBounded(file, path, maxRawOutputBytes);
    }
  } catch (failure) {
    let joined = failure;
    try {
      await overwrite(
        path,
        Buffer.from(
          encodeByteString(`Redaction failed: ${message(failure)}\n`),
        ),
      );
    } catch (writeFailure) {
      joined = new AggregateError(
        [failure, writeFailure],
        `${message(failure)}\n${message(writeFailure)}`,
      );
    }
    throw new Error(`redact ${path}: ${message(joined)}`, { cause: joined });
  }
  const redacted = redactSecrets(data, secrets);
  if (redacted.redactions.length === 0) return [];
  try {
    await overwrite(path, redacted.data);
  } catch (cause) {
    throw new Error(`redact ${path}: ${message(cause)}`, { cause });
  }
  return redacted.redactions;
}
