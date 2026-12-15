import assert from "node:assert/strict";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { openStageParent } from "./stage-root.ts";

function causes(error: unknown): unknown[] {
  if (error instanceof AggregateError) return error.errors.flatMap(causes);
  if (error instanceof Error && error.cause) return causes(error.cause);
  return [error];
}
async function intercept(
  setup: (name: string, handle: FileHandle) => void,
  action: () => Promise<void>,
) {
  const original = fs.open;
  fs.open = async (name, flags, mode) => {
    const handle = await original(name, flags, mode);
    setup(String(name), handle);
    return handle;
  };
  try {
    await action();
  } finally {
    fs.open = original;
  }
}
function rejectClose(handle: FileHandle, error: Error) {
  const close = handle.close.bind(handle);
  handle.close = async () => {
    await close();
    throw error;
  };
}
const options = {
  skip:
    process.platform === "win32"
      ? "POSIX directory descriptors require POSIX"
      : false,
};

test(
  "negative: acquisition preserves primary and actual handle close failures",
  options,
  async () => {
    const home = await fs.mkdtemp(path.join(tmpdir(), "agentics-stage-close-"));
    const primary = new Error("metadata sentinel"),
      close = new Error("close sentinel");
    try {
      await intercept(
        (_name, handle) => {
          handle.stat = (() => Promise.reject(primary)) as typeof handle.stat;
          rejectClose(handle, close);
        },
        async () => {
          await assert.rejects(openStageParent(home), (error) => {
            assert.deepEqual(causes(error), [primary, close]);
            return true;
          });
        },
      );
    } finally {
      await fs.rm(home, { recursive: true, force: true });
    }
  },
);

test(
  "negative: parent close reports every owned directory close in order",
  options,
  async () => {
    const home = await fs.mkdtemp(path.join(tmpdir(), "agentics-stage-close-"));
    const handles: FileHandle[] = [],
      failures: Error[] = [];
    try {
      await intercept(
        (_name, handle) => {
          handles.push(handle);
          const error = new Error(`close ${handles.length}`);
          failures.push(error);
          rejectClose(handle, error);
        },
        async () => {
          const parent = await openStageParent(home);
          for (const letter of ["A", "B"]) {
            const stage = await parent.createDirectoryExclusive(
              "agentics-evals-stage-" + letter.repeat(26),
            );
            await stage.verify();
          }
          await assert.rejects(parent.close(), (error) => {
            assert.deepEqual(causes(error), [
              failures[1],
              failures[2],
              failures[0],
            ]);
            return true;
          });
          for (const handle of handles)
            await assert.rejects(handle.stat(), /closed|bad file/i);
        },
      );
    } finally {
      await fs.rm(home, { recursive: true, force: true });
    }
  },
);

test(
  "negative: output acquired before ancestor close failure is still closed",
  options,
  async () => {
    const home = await fs.mkdtemp(path.join(tmpdir(), "agentics-stage-close-"));
    const parent = await openStageParent(home);
    let output: FileHandle | undefined;
    const ancestorError = new Error("ancestor close sentinel"),
      outputError = new Error("output close sentinel");
    try {
      const stage = await parent.createDirectoryExclusive(
        "agentics-evals-stage-" + "A".repeat(26),
      );
      await stage.verify();
      const destination = await stage.openDestination();
      await destination.mkdirAll("a", 0o700);
      await intercept(
        (name, handle) => {
          if (path.basename(name) === "a") rejectClose(handle, ancestorError);
          if (path.basename(name) === "output") {
            output = handle;
            rejectClose(handle, outputError);
          }
        },
        async () => {
          await assert.rejects(
            destination.createExclusive("a/output", 0o600),
            (error) => {
              assert.deepEqual(causes(error), [ancestorError, outputError]);
              return true;
            },
          );
          assert.ok(output);
          await assert.rejects(output.stat(), /closed|bad file/i);
        },
      );
      await destination.close();
    } finally {
      await output?.close().catch(() => {});
      await parent.close();
      await fs.rm(home, { recursive: true, force: true });
    }
  },
);
