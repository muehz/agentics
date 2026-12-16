import { decodeByteString } from "../encoding/byte-string.ts";

export interface SnapshotEntry {
  kind: "file" | "symlink";
  bytes: Buffer;
}

/** Resource ceilings shared by the caller and both qualified workers. */
export const snapshotLimits = Object.freeze({
  deadlineMs: 30_000,
  entries: 100_000,
  depth: 128,
  fileBytes: 64 * 1024 * 1024,
  totalBytes: 256 * 1024 * 1024,
});
export type SnapshotLimits = {
  readonly [K in keyof typeof snapshotLimits]: number;
};

// Only fixed diagnostics cross the process boundary. Never forward paths, source,
// CLIXML or arbitrary exception text from the native helper.
export const snapshotMessages = {
  SNAPSHOT_CAPABILITY_UNAVAILABLE:
    "qualified filesystem primitives unavailable",
  SNAPSHOT_ANCESTOR:
    "ancestor must be a directory without links or reparse points",
  SNAPSHOT_FILE_LIMIT: "file limit exceeded",
  SNAPSHOT_BYTE_LIMIT: "total byte limit exceeded",
  SNAPSHOT_ENTRY_LIMIT: "entry limit exceeded",
  SNAPSHOT_DEPTH_LIMIT: "depth limit exceeded",
  SNAPSHOT_IDENTITY: "regular-file handle identity changed",
  SNAPSHOT_TIMEOUT: "snapshot deadline exceeded",
  SNAPSHOT_SPAWN: "snapshot worker could not start",
  SNAPSHOT_PROTOCOL: "invalid snapshot worker response",
  SNAPSHOT_NATIVE: "native filesystem operation failed",
} as const;
export type SnapshotCode = keyof typeof snapshotMessages;

export class SnapshotError extends Error {
  readonly code: SnapshotCode;
  constructor(code: SnapshotCode, nativeCode?: string) {
    super(
      `${code}: ${snapshotMessages[code]}${nativeCode ? ` (${nativeCode})` : ""}`,
    );
    this.code = code;
  }
}

/** Convert worker exceptions to a bounded diagnostic without exposing input data. */
export function snapshotFailure(error: unknown): SnapshotCode {
  const message = error instanceof Error ? error.message : "";
  if (message.includes("SNAPSHOT_CAPABILITY_UNAVAILABLE"))
    return "SNAPSHOT_CAPABILITY_UNAVAILABLE";
  for (const [text, code] of [
    ["ancestor must", "SNAPSHOT_ANCESTOR"],
    ["file limit", "SNAPSHOT_FILE_LIMIT"],
    ["byte limit", "SNAPSHOT_BYTE_LIMIT"],
    ["entry limit", "SNAPSHOT_ENTRY_LIMIT"],
    ["depth limit", "SNAPSHOT_DEPTH_LIMIT"],
    ["handle identity changed", "SNAPSHOT_IDENTITY"],
    ["deadline exceeded", "SNAPSHOT_TIMEOUT"],
  ] as const)
    if (message.includes(text)) return code;
  return "SNAPSHOT_NATIVE";
}

/** Validate the structured response before accepting any evidence. */
export function snapshotResponse(
  result: {
    error?: Error & { code?: string };
    status: number | null;
    stdout: string;
  },
  encodedPaths = false,
): Map<string, SnapshotEntry> {
  if (result.error)
    throw new SnapshotError(
      result.error.code === "ETIMEDOUT" ? "SNAPSHOT_TIMEOUT" : "SNAPSHOT_SPAWN",
    );
  let response: unknown;
  try {
    response = JSON.parse(result.stdout.replace(/^\uFEFF/, ""));
  } catch {
    throw new SnapshotError(
      result.status === 0 ? "SNAPSHOT_PROTOCOL" : "SNAPSHOT_NATIVE",
    );
  }
  if (!response || typeof response !== "object" || Array.isArray(response))
    throw new SnapshotError("SNAPSHOT_PROTOCOL");
  const value = response as {
    error?: unknown;
    nativeCode?: unknown;
    files?: unknown;
  };
  if (
    typeof value.error === "string" &&
    Object.hasOwn(snapshotMessages, value.error)
  )
    throw new SnapshotError(
      value.error as SnapshotCode,
      typeof value.nativeCode === "string" &&
        /^(?:NTSTATUS_[0-9A-F]{8}|ENOENT|EACCES|EPERM|EIO|ENOTDIR|ELOOP|EMFILE|ENFILE|EXDEV|ENOTSUP)$/.test(
          value.nativeCode,
        )
        ? value.nativeCode
        : undefined,
    );
  if (result.status !== 0) throw new SnapshotError("SNAPSHOT_NATIVE");
  if (
    !value.files ||
    typeof value.files !== "object" ||
    Array.isArray(value.files)
  )
    throw new SnapshotError("SNAPSHOT_PROTOCOL");
  const files = new Map<string, SnapshotEntry>();
  for (const [wirePath, entry] of Object.entries(value.files)) {
    let path = wirePath;
    if (encodedPaths) {
      const raw = Buffer.from(wirePath, "base64");
      if (raw.toString("base64") !== wirePath)
        throw new SnapshotError("SNAPSHOT_PROTOCOL");
      path = decodeByteString(raw);
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw new SnapshotError("SNAPSHOT_PROTOCOL");
    const { kind, dataBase64: bytes } = entry as {
      kind?: unknown;
      dataBase64?: unknown;
    };
    if (kind !== "file" && kind !== "symlink")
      throw new SnapshotError("SNAPSHOT_PROTOCOL");
    if (
      typeof bytes !== "string" ||
      !path ||
      path.split("/").some((part) => !part || part === "." || part === "..")
    )
      throw new SnapshotError("SNAPSHOT_PROTOCOL");
    const decoded = Buffer.from(bytes, "base64");
    if (decoded.toString("base64") !== bytes)
      throw new SnapshotError("SNAPSHOT_PROTOCOL");
    if (files.has(path)) throw new SnapshotError("SNAPSHOT_PROTOCOL");
    files.set(path, { kind, bytes: decoded });
  }
  return files;
}
