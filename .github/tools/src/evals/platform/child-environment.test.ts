import assert from "node:assert/strict";
import childProcess, {
  spawnSync,
  type SpawnSyncOptions,
} from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { darwinPsDeps } from "../process/darwin-ps.ts";
import { childEnvironment } from "./child-environment.ts";

const reserved = {
  AGENTICS_EVAL_WORKSPACE_HOOK_ROOT: "private-hook",
  AGENTICS_EVAL_WORKSPACE_HOOK_SHA256: "private-pin",
  AGENTICS_EVAL_WORKSPACE_SOURCE_ROOT: "private-source",
};
const ordinary = {
  AGENTICS_EVAL_ALLOW_WINDOWS_CODEX_WORKSPACE: "1",
  AGENTICS_EVAL_WORKSPACE_HOOK_ROOT_EXTRA: "keep=me",
};
const variants = {
  agentics_eval_workspace_hook_root: "mixed-root",
  Agentics_Eval_Workspace_Hook_Sha256: "mixed-pin",
  AGENTICS_EVAL_workspace_SOURCE_ROOT: "mixed-source",
};

if (process.argv[2] === undefined) {
  test("only Windows folds operator names, preserving all other entries", () => {
    const keep = { ...ordinary, PATH: "bin", NO_VALUE: undefined };
    const parent = Object.freeze({ ...keep, ...reserved, ...variants });
    assert.deepEqual(childEnvironment(parent, "darwin"), {
      ...keep,
      ...variants,
    });
    assert.deepEqual(childEnvironment(parent, "win32"), keep);
  });
}

const report = `console.log(JSON.stringify(Object.fromEntries(
  Object.entries(process.env).filter(([key]) => {
    const upper = key.toUpperCase();
    return upper.startsWith("AGENTICS_");
  })
)))`;

// Run each launch in a disposable engine process with a known parent environment.
async function isolated(name: string, check: () => Promise<void>) {
  if (process.argv[2] === name) {
    await check();
    for (const [key, value] of Object.entries(reserved))
      assert.equal(process.env[key], value);
    console.log("verified");
  } else if (process.argv[2] === undefined) {
    test(name, () => {
      const result = spawnSync(process.execPath, [import.meta.filename, name], {
        env: { ...reserved, ...ordinary },
        encoding: "utf8",
        timeout: 30_000,
        windowsHide: true,
      });
      assert.equal(result.status, 0, result.error?.message ?? result.stderr);
      assert.match(result.stdout, /verified/);
    });
  }
}

await isolated("Darwin ps excludes only operator inputs", async () => {
  const deps = darwinPsDeps();
  const output: Buffer[] = [];
  const result = await deps.run({
    command: process.execPath,
    args: ["-e", report],
    env: [...deps.env, "LC_ALL=C", "COMMAND_MODE=unix2003"],
    deadlineMs: deps.now() + 10_000,
    cleanupDeadlineMs: deps.now() + 11_000,
    stdout: (data) => output.push(data),
    stderr: (data) => assert.fail(data.toString()),
  });
  assert.ifError(result.error);
  assert.deepEqual(JSON.parse(Buffer.concat(output).toString()), ordinary);
});

await isolated(
  "dispatch Git helpers keep arguments and policy without operator inputs",
  async () => {
    const { execute } = await import("../dispatch/dispatch.ts");
    const { checkPaths } = await import("../dispatch/select.ts");
    const original = childProcess.spawnSync;
    const launches: unknown[] = [];
    // Stop after each Git preflight call, before dispatch can write or run a provider.
    childProcess.spawnSync = ((
      command: string,
      args: string[],
      options: SpawnSyncOptions,
    ) => {
      const { env: _env, ...policy } = options;
      const result = original(process.execPath, ["-e", report], options);
      assert.equal(result.status, 0, result.stderr.toString());
      launches.push({
        command,
        args,
        policy,
        env: JSON.parse(result.stdout.toString()),
      });
      return { ...result, status: 1 };
    }) as typeof spawnSync;
    syncBuiltinESMExports();
    try {
      assert.throws(() => checkPaths("candidate"), /list candidate files/);
      const result = await execute(
        new AbortController().signal,
        {
          repoRoot: "candidate",
          outputDir: "",
          mode: "manual",
          selection: { selected: [], omitted: [] },
          model: "",
          copilotVersion: "",
          providerTimeout: 0n,
          cycleTimeout: 0n,
        },
        { env: {}, runCycle: async () => assert.fail("unexpected cycle") },
      );
      assert.match(result.error?.message ?? "", /resolve candidate commit/);
    } finally {
      childProcess.spawnSync = original;
      syncBuiltinESMExports();
    }
    const policy = { shell: false, windowsHide: true };
    assert.deepEqual(launches, [
      {
        command: "git",
        args: ["-C", "candidate", "ls-files", "-z"],
        policy: { ...policy, maxBuffer: 256 * 1024 * 1024 },
        env: ordinary,
      },
      {
        command: "git",
        args: ["-C", "candidate", "rev-parse", "HEAD"],
        policy,
        env: ordinary,
      },
    ]);
  },
);
