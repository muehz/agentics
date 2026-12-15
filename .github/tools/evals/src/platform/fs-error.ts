import { nodeFsPath } from "./fs-path.ts";
import { statSync } from "node:fs";
import { dirname } from "node:path";

export type FilesystemErrorKind = "not-exist" | "permission" | "other";

/** Synthetic missing-file error, distinct from native failures. */
export const ErrNotExist: Readonly<Error> = Object.freeze(
  new Error("file does not exist"),
);

export class FilesystemError extends Error {
  readonly op: string;
  readonly path: string;
  readonly kind: FilesystemErrorKind;
  readonly detail: string;

  constructor(
    op: string,
    path: string,
    kind: FilesystemErrorKind,
    text: string,
    options?: ErrorOptions,
  ) {
    super(`${op} ${path}: ${text}`, options);
    this.name = "GoFsError";
    this.op = op;
    this.path = path;
    this.kind = kind;
    this.detail = text;
  }
}

export function isNotExist(error: unknown): boolean {
  const seen = new Set<unknown>();
  function visit(value: unknown): boolean {
    if (!(value instanceof Error) || seen.has(value)) return false;
    seen.add(value);
    if (value === ErrNotExist) return true;
    if (value instanceof FilesystemError && value.kind === "not-exist")
      return true;
    if (value instanceof AggregateError && value.errors.some(visit))
      return true;
    return visit(value.cause);
  }
  return visit(error);
}

const posixMessages: Record<string, string> = {
  ENOENT: "no such file or directory",
  ENOTDIR: "not a directory",
  EACCES: "permission denied",
  EEXIST: "file exists",
  EISDIR: "is a directory",
  ELOOP: "too many levels of symbolic links",
};

export function fromNodeError(
  op: string,
  path: string,
  error: NodeJS.ErrnoException,
  platform: NodeJS.Platform = process.platform,
  lookupPath: string = path,
): FilesystemError {
  const code = error.code ?? "";
  const kind: FilesystemErrorKind =
    code === "ENOENT"
      ? "not-exist"
      : code === "EACCES"
        ? "permission"
        : "other";
  let text = posixMessages[code] ?? error.message;
  if (platform === "darwin" && code === "EILSEQ")
    text = "illegal byte sequence";
  if (platform === "win32") {
    if (code === "ENOENT") {
      let missingParent = false;
      try {
        statSync(nodeFsPath(dirname(lookupPath), platform));
      } catch (parentError) {
        missingParent =
          (parentError as NodeJS.ErrnoException).code === "ENOENT";
      }
      text = missingParent
        ? "The system cannot find the path specified."
        : "The system cannot find the file specified.";
    } else if (code === "EEXIST" && (op === "mkdir" || op === "linkat")) {
      text = "Cannot create a file when that file already exists.";
    } else if (code === "EEXIST" && op === "open") {
      text = "The file exists.";
    }
    if (op === "lstat") op = "GetFileAttributesEx";
    else if (op === "stat") op = "CreateFile";
  }
  return new FilesystemError(op, path, kind, text, { cause: error });
}

// macOS diagnostics distinguish opening a directory stream from reading it.
// Other POSIX targets read the descriptor directly and label both "readdirent".
/** The diagnostic operation for a failed directory open. */
export const DIRECTORY_OPEN_OP =
  process.platform === "darwin" ? "fdopendir" : "readdirent";
/** The diagnostic operation for a failed directory read. */
export const DIRECTORY_READ_OP =
  process.platform === "darwin" ? "readdir" : "readdirent";
