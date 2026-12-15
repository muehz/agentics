import type { Io } from "../io.ts";

export interface FakeIo extends Io {
  readonly stdoutText: string;
  readonly stderrText: string;
  readonly stdoutBytes: Buffer;
  readonly stderrBytes: Buffer;
}

export function fakeIo({
  cwd,
  env,
}: {
  cwd: string;
  env: NodeJS.ProcessEnv;
}): FakeIo {
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  return {
    stdout: { write: (chunk) => void stdout.push(Buffer.from(chunk)) },
    stderr: { write: (chunk) => void stderr.push(Buffer.from(chunk)) },
    cwd,
    env,
    signal: new AbortController().signal,
    get stdoutBytes() {
      return Buffer.concat(stdout);
    },
    get stderrBytes() {
      return Buffer.concat(stderr);
    },
    get stdoutText() {
      return Buffer.concat(stdout).toString("utf8");
    },
    get stderrText() {
      return Buffer.concat(stderr).toString("utf8");
    },
  };
}
