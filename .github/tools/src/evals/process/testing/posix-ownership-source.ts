import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { PlatformAdapter } from "../types.ts";

export interface PosixOwnershipCalls {
  observed: number;
  signals: number[];
  reaps: number[];
}

/** Copy the real adapter with a test-local native module; no process API is invoked. */
export async function posixOwnershipSource(failure: Error | "identity") {
  const directory = mkdtempSync(
    path.join(tmpdir(), "agentics-posix-ownership-"),
  );
  const original = readFileSync(
    new URL("../posix.ts", import.meta.url),
    "utf8",
  );
  const anchor = 'from "./posix-native.ts"';
  assert.equal(
    original.split(anchor).length,
    2,
    "native import anchor changed",
  );
  writeFileSync(
    path.join(directory, "adapter.mts"),
    original.replace(anchor, 'from "./fake-native.mts"'),
  );
  writeFileSync(
    path.join(directory, "fake-native.mts"),
    `export class PosixProcessError extends Error {
  constructor(operation, errno) {
    super(operation + ": fake errno " + errno);
    this.errno = errno;
  }
}
export class PosixProcessIdentityError extends Error {}
export const calls = { observed: 0, signals: [], reaps: [] };
let failure;
export function configure(error) { failure = error; }
export function posixNative() {
  return {
    interrupted: 4,
    spawnFiles() { return { pid: 101, setupErrors: [] }; },
    observe() { calls.observed++; throw failure; },
    signalGroup(pid) { calls.signals.push(pid); },
    reap(pid) {
      calls.reaps.push(pid);
      return { exitCode: 0, signal: null };
    }
  };
}
`,
  );
  try {
    const fake = await import(
      pathToFileURL(path.join(directory, "fake-native.mts")).href
    );
    const error: Error =
      failure === "identity"
        ? Object.assign(
            new fake.PosixProcessIdentityError(
              "waitid: ECHILD owned child is no longer waitable",
            ),
            { errno: 10, code: "ECHILD" },
          )
        : failure;
    fake.configure(error);
    const source: { posixAdapter: PlatformAdapter } = await import(
      pathToFileURL(path.join(directory, "adapter.mts")).href
    );
    return {
      adapter: source.posixAdapter,
      error,
      calls: fake.calls as PosixOwnershipCalls,
      dispose: () => rmSync(directory, { recursive: true, force: true }),
    };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}
