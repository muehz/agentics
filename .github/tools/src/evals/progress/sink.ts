import * as nodeFs from "node:fs";
import * as path from "node:path";

import { encodeProgressLine, type ProgressEvent } from "./events.ts";

/**
 * The verb's stderr stream. Declared structurally so the progress layer does
 * not import the CLI layer; the verbs' `Io.stderr` is assignable.
 */
export interface ProgressWriter {
  write(chunk: string | Uint8Array): unknown;
}

/** What the sink needs from the verb that opens it. */
export interface ProgressContext {
  /** The verb name written as `run` and used in the stderr report prefix. */
  verb: string;
  /** Directory a relative target resolves against. */
  cwd: string;
  stderr: ProgressWriter;
}

/** The descriptor operations the sink uses; a test seam defaulting to `node:fs`. */
export interface ProgressFs {
  openSync(path: string, flags: string, mode: number): number;
  writeSync(fd: number, buffer: Uint8Array): number;
  closeSync(fd: number): void;
}

/**
 * An observational sink. `emit` and `close` never throw: the stream must not
 * change the run it describes.
 */
export interface ProgressSink {
  emit(event: ProgressEvent): void;
  close(): void;
}

/** The sink used when no target is set; it touches nothing. */
export const noopSink: ProgressSink = {
  emit() {},
  close() {},
};

const defaultFs: ProgressFs = {
  openSync: (file, flags, mode) => nodeFs.openSync(file, flags, mode),
  writeSync: (fd, buffer) => nodeFs.writeSync(fd, buffer),
  closeSync: (fd) => nodeFs.closeSync(fd),
};

/** The part of a Node writable stream that reports a write failing later. */
interface AsyncWriter {
  write(
    chunk: string | Uint8Array,
    done: (error?: Error | null) => void,
  ): unknown;
  once(event: "error", listener: (error: unknown) => void): unknown;
}

// `Io.stderr` is typed as a plain writer, but in production it is
// `process.stderr`, so the stream is recognised at run time.
function isAsyncWriter(
  writer: ProgressWriter,
): writer is ProgressWriter & AsyncWriter {
  return typeof (writer as Partial<AsyncWriter>).once === "function";
}

/**
 * Writes one chunk to the verb's stderr. A Node stream reports a failed write,
 * such as stderr on a full device or a closed pipe, after `write` returns:
 * first through the write's callback, then as an `error` event, and an
 * `error` event nobody listens to ends the process. Only a failure of this
 * write consumes the event, so a failure of the verb's own stderr output still
 * ends the process as it does without the stream. `claim` returns true only
 * the first time, keeping at most one listener per sink.
 */
function writeStderr(
  stderr: ProgressWriter,
  chunk: string,
  claim: () => boolean,
  failed: (error: unknown) => void,
): void {
  if (!isAsyncWriter(stderr)) {
    stderr.write(chunk);
    return;
  }
  stderr.write(chunk, (error) => {
    if (error === undefined || error === null) return;
    if (claim()) stderr.once("error", () => {});
    failed(error);
  });
}

function messageOf(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/\r?\n/g, " ");
}

/**
 * Opens the progress stream. No target (undefined or empty) returns the no-op
 * sink, `-` writes to the verb's stderr, and any other target is opened for
 * append relative to `context.cwd`. The first failure to open, serialize,
 * write, or close is reported once on stderr and then the sink drops events
 * silently.
 */
export function openProgress(
  target: string | undefined,
  context: ProgressContext,
  fsOps: ProgressFs = defaultFs,
): ProgressSink {
  if (target === undefined || target === "") return noopSink;

  let failed = false;
  let closed = false;
  let fd: number | undefined;
  let claimed = false;
  const claim = (): boolean => {
    if (claimed) return false;
    claimed = true;
    return true;
  };

  const fail = (error: unknown): void => {
    if (failed) return;
    failed = true;
    try {
      writeStderr(
        context.stderr,
        `evals ${context.verb}: progress: ${messageOf(error)}\n`,
        claim,
        () => {},
      );
    } catch {
      // The report itself must never change the run.
    }
  };

  if (target !== "-") {
    try {
      fd = fsOps.openSync(path.resolve(context.cwd, target), "a", 0o600);
    } catch (error) {
      fail(error);
    }
  }

  const writeLine = (line: string): void => {
    if (target === "-") {
      writeStderr(context.stderr, line, claim, fail);
      return;
    }
    if (fd === undefined) return;
    const bytes = Buffer.from(line, "utf8");
    let offset = 0;
    while (offset < bytes.length) {
      const written = fsOps.writeSync(fd, bytes.subarray(offset));
      if (written <= 0) throw new Error("short write: no bytes written");
      offset += written;
    }
  };

  return {
    emit(event) {
      if (failed || closed) return;
      try {
        writeLine(
          `${encodeProgressLine(context.verb, event, () => new Date())}\n`,
        );
      } catch (error) {
        fail(error);
      }
    },
    close() {
      if (closed) return;
      closed = true;
      if (fd === undefined) return;
      const open = fd;
      fd = undefined;
      try {
        fsOps.closeSync(open);
      } catch (error) {
        fail(error);
      }
    },
  };
}
