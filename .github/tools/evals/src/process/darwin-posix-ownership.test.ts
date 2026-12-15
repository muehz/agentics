import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type {
  ManagedCleanupContext,
  ManagedSpec,
  PlatformAdapter,
} from "./types.ts";

const spec: ManagedSpec = {
  command: "fake",
  args: [],
  cwd: "/fake",
  env: {},
  stdout: { file: 17 },
  stderr: { file: 18 },
  timeoutMs: 1000,
  cleanupTimeoutMs: 30,
};
async function fixture(
  classification: boolean | Error,
  pending = false,
  signalFails = true,
) {
  const root = mkdtempSync(path.join(tmpdir(), "agentics-darwin-ownership-"));
  const source = readFileSync(new URL("./posix.ts", import.meta.url), "utf8");
  const anchor = 'from "./posix-native.ts"';
  assert.equal(source.split(anchor).length, 2);
  writeFileSync(
    path.join(root, "adapter.mts"),
    source.replace(anchor, 'from "./native.mts"'),
  );
  writeFileSync(
    path.join(root, "native.mts"),
    `
export class PosixProcessError extends Error {}
export class PosixProcessIdentityError extends Error {}
let configured;
export function configure(value) { configured = value; }
export function posixNative() { return configured; }
`,
  );
  const calls: unknown[][] = [];
  const primary = Object.assign(new Error("group EPERM sentinel"), {
    errno: 1,
    code: "EPERM",
  });
  const fake = await import(pathToFileURL(path.join(root, "native.mts")).href);
  fake.configure({
    interrupted: 4,
    spawnFiles() {
      return { pid: 101, setupErrors: [] };
    },
    observe() {
      return { exitCode: 23, signal: null };
    },
    signalGroup(pid: number) {
      calls.push(["signal", pid]);
      if (signalFails) throw primary;
    },
    async classifyGroupSignal(
      error: Error,
      pid: number,
      context?: ManagedCleanupContext,
    ) {
      calls.push(["classify", error, pid, context]);
      if (classification instanceof Error) throw classification;
      return classification && context?.naturalExit === true;
    },
    reap(pid: number) {
      calls.push(["reap", pid]);
      return pending ? undefined : { exitCode: 23, signal: null };
    },
  });
  const loaded: { posixAdapter: PlatformAdapter } = await import(
    pathToFileURL(path.join(root, "adapter.mts")).href
  );
  return {
    calls,
    primary,
    adapter: loaded.posixAdapter,
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

for (const natural of [true, false, undefined]) {
  test(`POSIX cleanup forwards natural=${natural} and retains signal before exact reap`, async () => {
    const f = await fixture(true);
    try {
      const child = await f.adapter.launch(spec, { stdout: 17, stderr: 18 });
      await child.exit;
      const context =
        natural === undefined
          ? undefined
          : { naturalExit: natural, deadlineMs: performance.now() + 100 };
      const cleanup = child.killTree(context);
      assert.equal(
        cleanup,
        child.killTree({ naturalExit: !natural, deadlineMs: 0 }),
        "cleanup context must be memoized at first call",
      );
      if (natural === true) await cleanup;
      else await assert.rejects(cleanup, (error) => error === f.primary);
      assert.deepEqual(f.calls, [
        ["signal", 101],
        ["classify", f.primary, 101, context],
        ["reap", 101],
      ]);
    } finally {
      f.dispose();
    }
  });
}
// oracle: TestDarwinSuccessfulSignalDoesNotRunClassifier
test("a successful group signal never runs the zombie classifier", async () => {
  const f = await fixture(true, false, false);
  try {
    const child = await f.adapter.launch(spec, { stdout: 17, stderr: 18 });
    await child.exit;
    await child.killTree({
      naturalExit: true,
      deadlineMs: performance.now() + 100,
    });
    assert.deepEqual(
      f.calls,
      [
        ["signal", 101],
        ["reap", 101],
      ],
      "a successful signal entered the classifier",
    );
  } finally {
    f.dispose();
  }
});
test("negative: classifier failure survives exact reap with original signal cause intact", async () => {
  const original = new Error("classification sentinel");
  const f = await fixture(original);
  try {
    const child = await f.adapter.launch(spec, { stdout: 17, stderr: 18 });
    await child.exit;
    await assert.rejects(
      child.killTree({
        naturalExit: true,
        deadlineMs: performance.now() + 100,
      }),
      (error) => error === original,
    );
    assert.deepEqual(
      f.calls.map((call) => call[0]),
      ["signal", "classify", "reap"],
    );
    assert.equal(f.calls[1]![1], f.primary);
  } finally {
    f.dispose();
  }
});
test("negative: an expired absolute cleanup deadline cannot buy another full adapter budget", async () => {
  const f = await fixture(false);
  try {
    const child = await f.adapter.launch(spec, { stdout: 17, stderr: 18 });
    await child.exit;
    await assert.rejects(
      child.killTree({ naturalExit: false, deadlineMs: performance.now() - 1 }),
      /timed out/,
    );
    assert.equal(
      f.calls.filter((call) => call[0] === "signal").length,
      1,
      "deferred exact reap must never signal again",
    );
  } finally {
    f.dispose();
  }
});
