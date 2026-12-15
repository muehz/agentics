import { writeFile } from "node:fs/promises";
import { posix } from "node:path";
import { posixNodeErrorText } from "../platform/errno.ts";
import { fromNodeError, FilesystemError } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { quoteDiagnostic, toLower } from "../encoding/text.ts";
import {
  createWindowsFullPathResolver,
  windowsPathDir,
} from "../platform/windows-full-path.ts";
import { formatJsonSyntaxError } from "../evidence/json-stream.ts";
import { compactJson, decodeStream } from "./json-stream.ts";
import { windowsWriteFile } from "./windows-native-io.ts";

/** The schema phase needs only the retained output name, even after its handle is closed. */
export interface SchemaRequest {
  lane: string;
  executable?: string;
  stdout?: { path: string };
  jsonSchema?: string;
  outputSchemaPath?: string;
}

/** Reports whether a Windows executable name has a batch-file extension. */
export function batchShim(
  executable: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== "win32") return false;
  const separator = Math.max(
    executable.lastIndexOf("/"),
    executable.lastIndexOf("\\"),
  );
  const dot = executable.lastIndexOf(".");
  const ext = dot > separator ? toLower(executable.slice(dot)) : "";
  return ext === ".cmd" || ext === ".bat";
}

function compactSchema(bytes: Uint8Array): Buffer {
  const text = decodeByteString(bytes);
  try {
    const first = decodeStream(bytes).next();
    if (first.done) throw new SyntaxError("unexpected end of JSON input");
    const start = text.search(/[^ \t\r\n]/);
    const tail = text.slice(start + first.value.raw.length);
    const offset = tail.search(/[^ \t\r\n]/);
    if (offset >= 0) {
      const char = String.fromCodePoint(tail.codePointAt(offset)!);
      const quoted =
        char === "'"
          ? "\\'"
          : char === '"'
            ? '"'
            : quoteDiagnostic(char).slice(1, -1);
      throw new SyntaxError(
        `invalid character '${quoted}' after top-level value`,
      );
    }
    return compactJson(bytes);
  } catch (cause) {
    if (cause instanceof Error && cause.message === "unexpected EOF")
      throw new SyntaxError("unexpected end of JSON input", { cause });
    if (cause instanceof Error) {
      const message = formatJsonSyntaxError(text, cause.message);
      if (message !== cause.message) throw new SyntaxError(message, { cause });
    }
    if (cause instanceof Error && cause.message.endsWith("after array element"))
      throw new SyntaxError(
        cause.message.replace(/after array element$/, "after array value"),
        { cause },
      );
    throw cause;
  }
}

const windowsAbsolute = createWindowsFullPathResolver();

/** Applies generated schema bytes to a request without mutating the input. */
export async function applyRunSchema<T extends SchemaRequest>(
  request: T,
  schema: Uint8Array,
  platform: NodeJS.Platform = process.platform,
  schemaStem = request.lane,
): Promise<T> {
  if (
    !request.stdout ||
    request.outputSchemaPath ||
    request.jsonSchema ||
    schema.length === 0
  )
    return request;
  if (
    request.lane !== "codex" &&
    request.lane !== "agy" &&
    (request.lane !== "claude" || batchShim(request.executable ?? "", platform))
  )
    return request;
  if (request.lane === "claude") {
    try {
      return {
        ...request,
        jsonSchema: decodeByteString(compactSchema(schema)),
      };
    } catch (cause) {
      throw new Error(
        `compact claude scorecard schema: ${cause instanceof Error ? cause.message : String(cause)}`,
        { cause },
      );
    }
  }
  try {
    const parent =
      platform === "win32"
        ? windowsAbsolute(windowsPathDir(request.stdout.path))
        : posix.resolve(
            posix.normalize(
              request.stdout.path.slice(
                0,
                request.stdout.path.lastIndexOf("/") + 1,
              ) || ".",
            ),
          );
    const file =
      parent +
      (parent.endsWith(platform === "win32" ? "\\" : "/")
        ? ""
        : platform === "win32"
          ? "\\"
          : "/") +
      `${schemaStem}.schema.json`;
    try {
      if (process.platform === "win32" && platform === "win32")
        await windowsWriteFile(file, schema);
      else await writeFile(nodeFsPath(file, platform), schema, { mode: 0o644 });
    } catch (cause) {
      if (cause instanceof FilesystemError) throw cause;
      if (cause instanceof Error && "code" in cause) {
        const error = cause as NodeJS.ErrnoException;
        if (
          platform !== "win32" &&
          file.includes("\0") &&
          error.code === "ERR_INVALID_ARG_VALUE"
        )
          throw new FilesystemError("open", file, "other", "invalid argument", {
            cause,
          });
        if (platform === "win32" && error.code === "EISDIR")
          throw new FilesystemError("open", file, "other", "is a directory", {
            cause,
          });
        const operation = error.syscall === "write" ? "write" : "open";
        const detail =
          platform === "win32"
            ? undefined
            : posixNodeErrorText(error.code ?? "");
        if (detail !== undefined) {
          const kind =
            error.code === "ENOENT"
              ? "not-exist"
              : error.code === "EACCES" || error.code === "EPERM"
                ? "permission"
                : "other";
          throw new FilesystemError(operation, file, kind, detail, { cause });
        }
        throw fromNodeError(operation, file, error, platform);
      }
      throw cause;
    }
    return { ...request, outputSchemaPath: file };
  } catch (cause) {
    throw new Error(
      `write ${request.lane} scorecard schema: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
}
