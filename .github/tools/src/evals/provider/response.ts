import { open as openFile } from "node:fs/promises";
import {
  isClaudeCommandLifecycle,
  isClaudeSystemEvent,
} from "../evidence/claude-stream.ts";
import { posixNodeErrorText } from "../platform/errno.ts";
import { fromNodeError, FilesystemError } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import type { UsageCounts } from "../results/usage.ts";
import { readFileBounded, type RootedOpener } from "../storage/read.ts";
import { maxRawOutputBytes } from "./redaction.ts";
import {
  detectAgyCompaction,
  extractAgyStructuredOutput,
  extractClaudeStructuredOutput,
  extractProviderOutput,
  parseJsonStream,
  type ParsedJsonStream,
} from "./response-core.ts";
import { ProviderTransportError } from "./types.ts";
import { acceptedUsage } from "./usage.ts";
import { windowsReadBounded } from "./windows-native-io.ts";

export {
  detectAgyCompaction,
  extractAgyStructuredOutput,
  extractClaudeStructuredOutput,
  extractProviderOutput,
  parseJsonStream,
  type ParsedJsonStream,
};

export interface ReadOutputRequest {
  lane: string;
  stdoutPath: string;
  jsonSchema?: string;
  outputSchemaPath?: string;
  /**
   * When true on the `claude` lane, requires `--output-format json` stdout to
   * contain a single standalone JSON result document and rejects `stream-json`
   * transcripts. Ignored for other lanes.
   */
  claudeSingleDocument?: boolean;
}

function nativeError(op: string, path: string, cause: unknown): unknown {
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

const retainedFiles: RootedOpener = {
  async open(path) {
    let file;
    try {
      file = await openFile(nodeFsPath(path), "r");
    } catch (cause) {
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
  },
};

/** Reads bounded retained stdout bytes without parsing the provider answer. */
export async function readRetainedStdout(path: string): Promise<Buffer> {
  return process.platform === "win32"
    ? await windowsReadBounded(path, maxRawOutputBytes)
    : await readFileBounded(retainedFiles, path, maxRawOutputBytes);
}

type OutputOptions = Omit<ReadOutputRequest, "stdoutPath">;

function selectAnswer(
  request: OutputOptions,
  raw: Uint8Array,
  parsed?: ParsedJsonStream,
) {
  if (
    request.lane === "claude" &&
    request.jsonSchema !== undefined &&
    request.jsonSchema !== ""
  )
    return { final: extractClaudeStructuredOutput(raw, parsed), warnings: [] };
  if (
    request.lane === "agy" &&
    ((request.outputSchemaPath !== undefined &&
      request.outputSchemaPath !== "") ||
      (request.jsonSchema !== undefined && request.jsonSchema !== ""))
  )
    return { final: extractAgyStructuredOutput(raw, parsed), warnings: [] };
  return extractProviderOutput(request.lane, raw, parsed);
}

function enforceClaudeSingleDocument(
  stream: ParsedJsonStream | undefined,
): void {
  if (stream === undefined || stream.values.length === 0) return;
  const first = stream.values[0]!;
  if (
    !isClaudeSystemEvent(first) &&
    !isClaudeCommandLifecycle(first, "leading")
  ) {
    return;
  }
  if (stream.values.length > 1 || stream.error !== undefined) {
    throw new ProviderTransportError("expected one result document");
  }
}

/** Select the answer and optional measurements from the same bounded stdout bytes. */
export function decodeOutput(
  request: OutputOptions,
  raw: Uint8Array,
  parsed?: ParsedJsonStream,
): { final: Buffer; warnings: string[]; usage?: UsageCounts } {
  const stream =
    parsed ??
    (request.lane === "claude" ||
    request.lane === "codex" ||
    request.lane === "copilot" ||
    request.lane === "agy"
      ? parseJsonStream(raw)
      : undefined);
  if (request.lane === "claude" && request.claudeSingleDocument) {
    enforceClaudeSingleDocument(stream);
  }
  const answer = selectAnswer(request, raw, stream);
  const usage = acceptedUsage(request.lane, raw, stream);
  return usage ? { ...answer, usage } : answer;
}

/** Decodes retained stdout bytes with `readOutput`'s transport error wrapping. */
export function decodeRetainedOutput(
  request: OutputOptions,
  raw: Uint8Array,
  parsed?: ParsedJsonStream,
) {
  try {
    return decodeOutput(request, raw, parsed);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new ProviderTransportError(
      `invalid ${request.lane} output: ${message}`,
      { cause },
    );
  }
}

/** Selects the provider answer from its bounded retained stdout file. */
export async function readOutput(request: ReadOutputRequest) {
  const raw = await readRetainedStdout(request.stdoutPath);
  return decodeRetainedOutput(request, raw);
}
