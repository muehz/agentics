import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promptInput } from "../provider/stdin.ts";
import { startManaged } from "./managed.ts";
import { posixAdapter } from "./posix.ts";
import { windowsAdapter } from "./windows.ts";
import type { ManagedSpec, PlatformAdapter } from "./types.ts";

assert.equal(
  process.env.AGENTICS_BORROWED_STDIN_CONTAINED,
  process.platform === "win32" ? "windows-job" : "linux-namespace",
  "use only the fixed owned fixture entrypoint",
);
assert.ok(
  process.platform === "win32" || process.platform === "linux",
  "Darwin remains disabled",
);
const native = process.platform === "win32" ? windowsAdapter : posixAdapter;
const probe = fileURLToPath(
  new URL("./testing/borrowed-stdin-probe.ts", import.meta.url),
);
type FutureInput = string | { readonly file: number } | undefined;
const digest = (bytes: Uint8Array) => ({
  bytes: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
});
function spec(
  stdin: FutureInput,
  overrides: Partial<ManagedSpec> = {},
): ManagedSpec {
  return {
    command: process.execPath,
    args: [probe, "hash"],
    cwd: process.cwd(),
    env: Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    ),
    stdin,
    stdout: { capture: 4096 },
    stderr: { capture: 4096 },
    timeoutMs: 8000,
    cleanupTimeoutMs: 3000,
    ...overrides,
  } as ManagedSpec;
}
async function run(input: FutureInput, overrides: Partial<ManagedSpec> = {}) {
  const identities: number[] = [];
  const observed: PlatformAdapter = {
    launch: async (...args) => {
      const child = await native.launch(...args);
      identities.push(child.launcherPid, child.targetPid);
      return child;
    },
  };
  const result = await startManaged(spec(input, overrides), observed).wait();
  assert.equal(
    result.cleanupTimedOut,
    false,
    "native cleanup must settle before behavioral assertions",
  );
  if (process.platform === "linux")
    for (const pid of new Set(identities))
      assert.equal(
        existsSync(`/proc/${pid}`),
        false,
        `owned child ${pid} was not reaped`,
      );
  console.log(
    JSON.stringify({
      nativeSettlement: identities,
      errors: result.errors,
      exitCode: result.exitCode,
    }),
  );
  return result;
}
function usable(fd: number, bytes: Uint8Array) {
  assert.equal(fstatSync(fd).size, bytes.length);
  const actual = Buffer.alloc(bytes.length);
  assert.equal(readSync(fd, actual, 0, actual.length, 0), bytes.length);
  assert.deepEqual(actual, Buffer.from(bytes));
}
async function hashed(input: FutureInput, expected: Uint8Array) {
  const result = await run(input);
  assert.deepEqual(
    result.errors,
    [],
    "loaded adapter must accept borrowed stdin",
  );
  assert.equal(result.exitCode, 0);
  assert.deepEqual(
    JSON.parse(result.captured.stdout!.toString("utf8")),
    digest(expected),
  );
}
test(
  "positive: legacy path and default stdin reach the real hash child",
  { timeout: 25_000 },
  async () => {
    const bytes = Buffer.from("legacy\r\n");
    const input = await promptInput(bytes);
    try {
      await hashed(input.path, bytes);
      usable(input.fd, bytes);
      await hashed(undefined, Buffer.alloc(0));
    } finally {
      await input.release();
    }
  },
);
for (const [name, bytes] of [
  ["empty", Buffer.alloc(0)],
  ["binary NUL invalid UTF8 CRLF", Buffer.from([0, 255, 192, 128, 13, 10, 65])],
  ["over 2MiB", Buffer.alloc(2 * 1024 * 1024 + 93, 219)],
] as const) {
  test(
    `positive: native descriptor inheritance ${name} exact hash primitive`,
    { timeout: 15_000 },
    async () => {
      const input = await promptInput(bytes);
      try {
        const child = spawnSync(process.execPath, [probe, "hash"], {
          timeout: 5000,
          windowsHide: true,
          stdio: [input.fd, "pipe", "pipe"],
        });
        assert.equal(child.error, undefined);
        assert.equal(child.status, 0, child.stderr?.toString());
        assert.deepEqual(JSON.parse(child.stdout.toString()), digest(bytes));
        usable(input.fd, bytes);
      } finally {
        await input.release();
      }
    },
  );
  test(
    `negative: borrowed prompt descriptor ${name} exact hash and caller ownership`,
    { timeout: 15_000 },
    async () => {
      const input = await promptInput(bytes);
      try {
        usable(input.fd, bytes);
        try {
          await hashed({ file: input.fd }, bytes);
        } finally {
          usable(input.fd, bytes);
        }
      } finally {
        await input.release();
      }
    },
  );
}
test(
  "negative: replacing prompt pathname preserves original borrowed bytes",
  { timeout: 15_000 },
  async () => {
    const bytes = Buffer.from("original\0\xff\r\n", "latin1");
    const input = await promptInput(bytes);
    const moved = `${input.path}.owned-moved`;
    let renamed = false;
    try {
      try {
        renameSync(input.path, moved);
        renamed = true;
        writeFileSync(input.path, "replacement");
      } catch (cause) {
        throw new Error(
          "SETUP_GATE: native open-file rename/replacement unavailable",
          { cause },
        );
      }
      assert.deepEqual(readFileSync(moved), bytes);
      assert.equal(readFileSync(input.path, "utf8"), "replacement");
      try {
        await hashed({ file: input.fd }, bytes);
      } finally {
        usable(input.fd, bytes);
      }
    } finally {
      if (renamed) {
        rmSync(input.path, { force: true });
        renameSync(moved, input.path);
      }
      await input.release();
    }
  },
);
for (const mode of ["cwd", "spawn", "abort"] as const) {
  test(
    `negative: borrowed caller descriptor survives failed ${mode}`,
    {
      timeout:
        process.platform === "win32" && mode === "spawn" ? 30_000 : 15_000,
    },
    async () => {
      const bytes = Buffer.from("caller retains me");
      const input = await promptInput(bytes);
      const controller = new AbortController();
      if (mode === "abort") controller.abort(new Error("owned abort"));
      try {
        const result = await run(
          { file: input.fd },
          mode === "cwd"
            ? { cwd: path.join(input.path, "missing") }
            : mode === "spawn"
              ? { command: `${process.execPath}.absent` }
              : { signal: controller.signal },
        );
        usable(input.fd, bytes);
        if (mode === "abort") assert.equal(result.cancelled, true);
        else {
          assert.equal(result.exitCode, null);
          assert.match(
            result.errors.join("\n"),
            /no such file|ENOENT|launcher create target failed|not a directory|lookpath[^\r\n]*\.absent: The system cannot find the file specified\./i,
            "failure must reach requested native startup boundary, not reject borrowed shape",
          );
        }
      } finally {
        await input.release();
      }
    },
  );
}
for (const value of [-1, 1.5, NaN, Infinity, 2 ** 31]) {
  for (const lane of ["stdout", "stderr"] as const) {
    test(`negative: invalid native-int ${lane} ${value} rejected before invocation setup`, async () => {
      const candidate = spec(undefined);
      let touched = false;
      Object.defineProperty(candidate, "cwd", {
        get() {
          touched = true;
          throw new Error("forbidden invocation setup");
        },
      });
      let failure: unknown;
      try {
        await native.launch(candidate, {
          stdout: lane === "stdout" ? value : "pipe",
          stderr: lane === "stderr" ? value : "pipe",
        });
      } catch (cause) {
        failure = cause;
      }
      assert.equal(
        touched,
        false,
        "invalid borrowed output must fail before invocation/native setup",
      );
      assert.match(
        String(failure),
        /descriptor|file descriptor|fd|EBADF|EINVAL/i,
      );
    });
  }
  test(`negative: invalid native-int input ${value} rejected before invocation setup`, async () => {
    const candidate = spec({ file: value });
    let touched = false;
    Object.defineProperty(candidate, "cwd", {
      get() {
        touched = true;
        throw new Error("forbidden invocation setup");
      },
    });
    let failure: unknown;
    try {
      await native.launch(candidate, { stdout: "pipe", stderr: "pipe" });
    } catch (cause) {
      failure = cause;
    }
    assert.equal(
      touched,
      false,
      "invalid borrowed fd must fail before invocation/native setup",
    );
    assert.match(
      String(failure),
      /descriptor|file descriptor|fd|EBADF|EINVAL/i,
    );
  });
}
for (const closedLane of ["stdin", "stdout", "stderr"] as const) {
  test(
    `negative: closed ${closedLane} cannot be substituted by earlier native allocations`,
    { timeout: 15_000 },
    async () => {
      const directory = mkdtempSync(
        path.join(tmpdir(), "agentics-borrowed-reuse-"),
      );
      const pathname = path.join(directory, "owned");
      const closedPath = path.join(directory, "closed");
      writeFileSync(pathname, "sentinel");
      writeFileSync(closedPath, "sentinel");
      const valid = openSync(pathname, "r+");
      const closed = openSync(closedPath, "r+");
      closeSync(closed);
      try {
        const result = await run(
          { file: closedLane === "stdin" ? closed : valid },
          {
            stdout: { file: closedLane === "stdout" ? closed : valid },
            stderr: { file: closedLane === "stderr" ? closed : valid },
          },
        );
        assert.equal(
          result.exitCode,
          null,
          "closed descriptor must prevent child startup",
        );
        assert.match(
          result.errors.join("\n"),
          /EBADF|bad file descriptor/i,
          "native validity failure must precede any allocation that could substitute a descriptor",
        );
        assert.equal(fstatSync(valid).size, 8);
      } finally {
        closeSync(valid);
        rmSync(directory, { recursive: true });
      }
    },
  );
  test(`negative: closed ${closedLane} validated before descriptor reuse or invocation`, async () => {
    const directory = mkdtempSync(
      path.join(tmpdir(), "agentics-borrowed-closed-"),
    );
    const pathname = path.join(directory, "input");
    const closedPath = path.join(directory, "closed");
    writeFileSync(pathname, "valid");
    writeFileSync(closedPath, "valid");
    const valid = openSync(pathname, "r");
    const closed = openSync(closedPath, "r");
    closeSync(closed);
    const candidate = spec({ file: closedLane === "stdin" ? closed : valid });
    let touched = false;
    Object.defineProperty(candidate, "cwd", {
      get() {
        touched = true;
        throw new Error("forbidden invocation setup");
      },
    });
    try {
      let failure: unknown;
      try {
        await native.launch(candidate, {
          stdout: closedLane === "stdout" ? closed : valid,
          stderr: closedLane === "stderr" ? closed : valid,
        });
      } catch (cause) {
        failure = cause;
      }
      assert.equal(
        touched,
        false,
        "all borrowed descriptors must be validated before any invocation or allocation can reuse a closed number",
      );
      assert.match(String(failure), /EBADF|bad file descriptor/i);
      assert.equal(fstatSync(valid).size, 5);
    } finally {
      closeSync(valid);
      rmSync(directory, { recursive: true });
    }
  });
}
test(
  "negative: numeric fd0 reaches real hash child in dedicated owned worker",
  { timeout: 25_000 },
  async () => {
    const bytes = Buffer.from([0, 255, 13, 10, 65]);
    const input = await promptInput(bytes);
    const directory = mkdtempSync(
      path.join(tmpdir(), "agentics-borrowed-fd0-"),
    );
    const report = path.join(directory, "report.json");
    try {
      const controlInput = await promptInput(bytes);
      try {
        const control = spawnSync(
          process.execPath,
          [probe, "fd0-control", report],
          {
            timeout: 10_000,
            windowsHide: true,
            stdio: [controlInput.fd, "pipe", "pipe"],
          },
        );
        assert.equal(control.error, undefined, "fd0 primitive setup failed");
        assert.equal(control.status, 0, control.stderr?.toString());
        assert.deepEqual(
          JSON.parse(readFileSync(report, "utf8")),
          digest(bytes),
        );
      } finally {
        await controlInput.release();
      }
      const worker = spawnSync(process.execPath, [probe, "fd0", report], {
        timeout: 20_000,
        windowsHide: true,
        stdio: [input.fd, "pipe", "pipe"],
      });
      assert.equal(worker.error, undefined, "owned fd0 worker setup failed");
      assert.equal(worker.status, 0, worker.stderr?.toString());
      const result = JSON.parse(readFileSync(report, "utf8"));
      console.log(JSON.stringify({ fd0Observation: result }));
      assert.deepEqual(result.original, result.after);
      assert.equal(result.cleanupTimedOut, false);
      assert.deepEqual(result.errors, [], "fd0 must be explicitly accepted");
      assert.equal(result.exitCode, 0);
      assert.deepEqual(JSON.parse(result.stdout), digest(bytes));
      usable(input.fd, bytes);
    } finally {
      await input.release();
      rmSync(directory, { recursive: true });
    }
  },
);

test(
  "negative: owned Windows input close failure cannot destroy reused sentinel",
  {
    skip:
      process.platform !== "win32"
        ? "Node closeSync injection covers Windows owned-input path; Linux native owned-fd injection remains a separate finite gate"
        : false,
    timeout: 25_000,
  },
  () => {
    const directory = mkdtempSync(
      path.join(tmpdir(), "agentics-borrowed-close-"),
    );
    const report = path.join(directory, "report.json");
    try {
      const worker = spawnSync(
        process.execPath,
        [probe, "owned-close", report],
        {
          timeout: 20_000,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      assert.equal(worker.error, undefined, "owned-close worker setup failed");
      assert.equal(worker.status, 0, worker.stderr?.toString());
      const result = JSON.parse(readFileSync(report, "utf8"));
      console.log(JSON.stringify({ closeReuseObservation: result }));
      assert.equal(
        result.injected,
        true,
        "legacy path must reach actual owned-input close",
      );
      assert.equal(
        result.reused,
        true,
        "SETUP_GATE: exact closed fd number was not reacquired",
      );
      assert.equal(result.cleanupTimedOut, false);
      assert.match(
        result.errors.join("\n"),
        /injected owned input close failure/,
      );
      assert.equal(
        result.survived,
        true,
        "retry-after-throw closed the reused sentinel",
      );
      assert.equal(
        result.attempts,
        1,
        "ownedInput must be taken and cleared before close",
      );
    } finally {
      rmSync(directory, { recursive: true });
    }
  },
);
