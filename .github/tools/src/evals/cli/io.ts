export interface Writer {
  write(chunk: string | Uint8Array): unknown;
  readonly isTTY?: boolean;
}

export interface Io {
  stdout: Writer;
  stderr: Writer;
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
}

export type Verb = (argv: string[], io: Io) => Promise<number>;

export function processIo(): Io {
  const controller = new AbortController();
  // A cancelled lane or probe reports this cause after the context error.
  process.on("SIGINT", () =>
    controller.abort(new Error("interrupt signal received")),
  );
  return {
    stdout: process.stdout,
    stderr: process.stderr,
    cwd: process.cwd(),
    env: process.env,
    signal: controller.signal,
  };
}
