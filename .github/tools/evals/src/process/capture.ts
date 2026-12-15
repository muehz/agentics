import type { Readable } from "node:stream";

export interface CapturedOutput {
  readonly done: Promise<void>;
  bytes(): Buffer;
  destroy(): void;
}

/** Owns one capture pipe while retaining only its bounded byte prefix. */
export function captureOutput(
  stream: Readable,
  limit: number,
  overflow: () => void,
  error: (cause: unknown) => void,
): CapturedOutput {
  const chunks: Buffer[] = [];
  let size = 0;
  let exceeded = false;
  let settled = false;
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  const finish = () => {
    if (settled) return;
    settled = true;
    stream.removeListener("data", data);
    stream.removeListener("end", finish);
    stream.removeListener("close", closed);
    resolveDone();
  };
  const failed = (cause: unknown) => {
    if (settled) return;
    error(cause);
    destroy();
  };
  const closed = () => {
    if (!stream.readableEnded)
      failed(new Error("capture stream closed before EOF"));
    else finish();
  };
  const data = (chunk: Buffer | Uint8Array | string) => {
    if (settled) return;
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    const remaining = limit - size;
    const keep = Math.min(remaining, bytes.length);
    if (keep > 0) {
      chunks.push(Buffer.from(bytes.subarray(0, keep)));
      size += keep;
    }
    if (bytes.length > remaining && !exceeded) {
      exceeded = true;
      overflow();
    }
  };
  const destroy = () => {
    finish();
    try {
      stream.destroy();
    } catch (cause) {
      error(cause);
    }
  };

  // Keep the error listener after completion so a late destroy error cannot
  // become unhandled or change the detached terminal observation.
  stream.on("error", failed);
  stream.on("end", finish);
  stream.on("close", closed);
  stream.on("data", data);
  if (stream.errored) failed(stream.errored);
  else if (stream.readableEnded) finish();
  else if (stream.destroyed) closed();
  return {
    done,
    bytes: () => Buffer.concat(chunks, size),
    destroy,
  };
}
