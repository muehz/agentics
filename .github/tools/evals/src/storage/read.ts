// FileHandle-style pull reads, not the Node Readable.read(size) stream protocol.
export interface BoundedReader {
  read(
    buffer: Buffer,
    offset: number,
    length: number,
    position: null,
  ): Promise<{ bytesRead: number }>;
}
export interface OpenedFile extends BoundedReader {
  close(): Promise<void>;
}
export interface RootedOpener {
  open(name: string): Promise<OpenedFile>;
}
export async function readBounded(
  reader: BoundedReader,
  maxBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  while (size < maxBytes + 1) {
    const buffer = Buffer.alloc(Math.min(64 * 1024, maxBytes + 1 - size));
    const { bytesRead } = await reader.read(buffer, 0, buffer.length, null);
    if (bytesRead === 0) break;
    chunks.push(buffer.subarray(0, bytesRead));
    size += bytesRead;
  }
  if (size > maxBytes) throw new Error(`input exceeds ${maxBytes}-byte limit`);
  return Buffer.concat(chunks, size);
}
function wrap(op: string, label: string, cause: unknown): Error {
  return new Error(
    `${op} ${label}: ${cause instanceof Error ? cause.message : String(cause)}`,
    { cause },
  );
}

// Consumes and closes this handle, including when the read or the close fails.
export async function readOpenedFileBounded(
  handle: OpenedFile,
  label: string,
  maxBytes: number,
): Promise<Buffer> {
  let data: Buffer | undefined;
  let failure: Error | undefined;
  try {
    data = await readBounded(handle, maxBytes);
  } catch (cause) {
    failure = wrap("read", label, cause);
  }
  try {
    await handle.close();
  } catch (cause) {
    const closeFailure = wrap("close", label, cause);
    failure = failure
      ? new AggregateError(
          [failure, closeFailure],
          `${failure.message}\n${closeFailure.message}`,
        )
      : closeFailure;
  }
  if (failure) throw failure;
  return data!;
}

// The caller retains ownership of the root; only the opened file is closed.
export async function readFileBounded(
  root: RootedOpener,
  name: string,
  maxBytes: number,
): Promise<Buffer> {
  let handle: OpenedFile;
  try {
    handle = await root.open(name);
  } catch (cause) {
    throw wrap("open", name, cause);
  }
  return readOpenedFileBounded(handle, name, maxBytes);
}
