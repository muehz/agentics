import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  withWindowsContainment,
  type WindowsContainmentControl,
} from "./testing/windows-containment.ts";

const worker = fileURLToPath(
  new URL("./testing/windows-handle-isolation-worker.ts", import.meta.url),
);
const nativeWindows = {
  skip:
    process.platform !== "win32" &&
    "the handle isolation witness needs Windows PowerShell and kernel32",
  timeout: 60_000,
};

type BorrowedFlags = { before: number[]; after: number[] };
type Frame = {
  phase: string;
  pid?: number;
  message?: string;
  guarded?: { marker: string; observed: unknown };
  control?: { marker: string; observed: unknown };
  flags?: BorrowedFlags[];
  mutated?: BorrowedFlags;
  remainder?: string;
  aPid?: number;
  bPid?: number;
  stdout?: string;
  stderr?: string;
};

async function frame(control: WindowsContainmentControl, phase: string) {
  const value = (await control.nextFrame()) as Frame;
  assert.equal(value.phase, phase, value.message ?? "unexpected worker phase");
  return value;
}

async function run(
  scenario: string,
  witness: (control: WindowsContainmentControl) => Promise<void>,
) {
  const cwd = tmpdir();
  const directory = await mkdtemp(
    join(cwd, "agentics-windows-handle-isolation-"),
  );
  let cleaned = false;
  let failure: unknown;
  try {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) =>
        ["SYSTEMROOT", "WINDIR", "PATH", "PSMODULEANALYSISCACHEPATH"].includes(
          key.toUpperCase(),
        ),
      ),
    );
    const result = await withWindowsContainment(
      {
        command: process.execPath,
        args: [worker, scenario, directory, cwd],
        cwd,
        env: { ...env, TEMP: directory, TMP: directory },
        timeoutMs: 50_000,
      },
      async (control) => {
        try {
          const hello = await frame(control, "worker");
          const before = await control.snapshot();
          assert.ok(before.some((member) => member.pid === hello.pid));
          await control.send('{"op":"run"}');
          await witness(control);
          const baseline = new Set(
            before.map(({ pid, creationTime }) => `${pid}:${creationTime}`),
          );
          assert.deepEqual(
            (await control.snapshot()).filter(
              ({ pid, creationTime }) =>
                !baseline.has(`${pid}:${creationTime}`),
            ),
            [],
            "fixture left an unexpected live process in the outer Job",
          );
          await control.send('{"op":"finish"}');
          return '{"ok":true}';
        } catch (error) {
          failure = error;
          throw error;
        }
      },
    );
    cleaned = result.cleanup.confirmedEmpty;
    assert.equal(cleaned, true, "the outer Job must confirm fixture cleanup");
    assert.deepEqual(result.cleanup.errors, []);
    if (failure) throw failure;
    assert.equal(result.startupError, undefined);
    assert.equal(result.observationError, undefined);
    assert.equal(result.snapshotError, undefined);
    assert.deepEqual(result.observation, { ok: true });
  } finally {
    if (cleaned)
      await rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
  }
}

test(
  "windows handle isolation: only standard handles reach the managed target",
  nativeWindows,
  async () => {
    await run("sentinel", async (control) => {
      const done = await frame(control, "done");
      assert.ok(done.control && done.guarded);
      assert.deepEqual(
        done.control.observed,
        { contents: done.control.marker },
        "guard-off target did not inherit its launcher sentinel file",
      );
      assert.deepEqual(
        done.guarded.observed,
        { error: 6 },
        "guarded target must report ERROR_INVALID_HANDLE for its launcher sentinel",
      );
    });
  },
);

function assertBorrowedFlags(flags: BorrowedFlags) {
  for (const snapshot of [flags.before, flags.after]) {
    assert.equal(snapshot.length, 3);
    assert.ok(
      snapshot.every(
        (value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff,
      ),
    );
  }
  assert.deepEqual(
    flags.after,
    flags.before,
    "launcher changed the borrowed standard handle flags",
  );
}

test(
  "windows handle isolation: preserve borrowed descriptors and their exact flags",
  nativeWindows,
  async () => {
    await run("stdio", async (control) => {
      const done = await frame(control, "done");
      assert.equal(done.stdout, "read A\nread B\neof\ncaller stdout\n");
      assert.equal(done.stderr, "stderr\nstderr\nstderr\ncaller stderr\n");
      assert.equal(done.remainder, "C");
      assert.equal(done.flags?.length, 3);
      for (const flags of done.flags!) assertBorrowedFlags(flags);
      assert.ok(done.mutated);
      const mutated = done.mutated;
      assert.equal((mutated.before[0]! ^ mutated.after[0]!) >>> 0, 1);
      assert.deepEqual(mutated.before.slice(1), mutated.after.slice(1));
      assert.throws(() => assertBorrowedFlags(mutated), {
        name: "AssertionError",
        message: /launcher changed the borrowed standard handle flags/,
      });
    });
  },
);

test(
  "windows handle isolation: a finished launch reaches stdout EOF while another target is alive",
  nativeWindows,
  async () => {
    await run("concurrent", async (control) => {
      const ready = await frame(control, "held");
      assert.ok(ready.aPid && ready.bPid);
      assert.notEqual(ready.aPid, ready.bPid);
      const held = await control.snapshot();
      const a = held.find(({ pid }) => pid === ready.aPid);
      const b = held.find(({ pid }) => pid === ready.bPid);
      assert.ok(
        a && b,
        "the outer Job must witness both rendezvous targets alive",
      );
      await control.send('{"op":"release-a"}');
      const eof = await frame(control, "first-eof");
      assert.equal(eof.stdout, "released\n");
      const after = await control.snapshot();
      assert.ok(
        !after.some(
          ({ pid, creationTime }) =>
            pid === a.pid && creationTime === a.creationTime,
        ),
        "launch A must be gone at EOF",
      );
      assert.ok(
        after.some(
          ({ pid, creationTime }) =>
            pid === b.pid && creationTime === b.creationTime,
        ),
        "launch B must still be alive at launch A's EOF",
      );
      await control.send('{"op":"release-b"}');
      await frame(control, "done");
    });
  },
);
