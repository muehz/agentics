import assert from "node:assert/strict";
import { test } from "node:test";
import {
  workspaceHookDefinition,
  type HookProfile,
} from "../workspace/hook-profile.ts";
import {
  bindWorkspaceHooks,
  createOfflineHookAdapter,
  offlineHookExecutable,
  probeWorkspaceHooks,
  requireHookLaunch,
  type HookCheck,
} from "./hook-policy.ts";
import {
  buildArgv,
  windowsCodexWorkspaceOptInEnv,
  workspaceSupportError,
} from "./argv.ts";
import { providerLanes, type ProviderRequest } from "./types.ts";

const stage = "/stage/packet";
const executable = offlineHookExecutable;
const home = "/temp/private home";
const env = { [windowsCodexWorkspaceOptInEnv]: "1" };
const registration = {
  definition: workspaceHookDefinition(),
  review: { key: "review", trustedHash: "independent" },
  synchronous: true,
  trusted: true,
};
const profile: HookProfile = {
  platform: "win32",
  definition: registration.definition,
  review: { ...registration.review },
  definitionSha256: "a".repeat(64),
  binarySha256: "b".repeat(64),
  reviewSha256: "c".repeat(64),
};

function matched(check: HookCheck) {
  return { ...check, contained: true, registrations: [registration] };
}

const subject: ProviderRequest = {
  lane: "codex",
  model: "model",
  workspaceExecution: true,
  workingDirectory: "/temp/repo",
  packetDir: "/packet",
  promptFile: "prompt.md",
  artifactWrites: [],
  timeoutMs: 10000,
  stdout: { path: "stdout", fd: -1 },
  stderr: { path: "stderr", fd: -1 },
  reader: {
    script: "/engine/reader.ts",
    pageBytes: 30000,
    log: { path: "/out/log", fd: -1 },
    mcpConfig: { path: "/out/mcp", fd: -1 },
  },
};

test("ordinary matrix and argv survive operator inputs, every production hook build is refused", () => {
  for (const lane of providerLanes) {
    for (const platform of ["darwin", "linux", "win32"] as const) {
      for (const optIn of ["0", "1"]) {
        const env = { [windowsCodexWorkspaceOptInEnv]: optIn };
        const base = { ...subject, lane, env };
        const ordinary = workspaceSupportError(lane, platform, base);
        assert.equal(
          ordinary === null,
          (lane === "codex" && (platform !== "win32" || optIn === "1")) ||
            (lane === "claude" && platform !== "win32"),
        );
        const configured = {
          ...base,
          env: {
            ...env,
            AGENTICS_EVAL_WORKSPACE_HOOK_ROOT: "ignored",
            AGENTICS_EVAL_WORKSPACE_HOOK_SHA256: "ignored",
          },
        };
        if (ordinary === null) {
          assert.deepEqual(
            buildArgv(configured, platform, stage),
            buildArgv(base, platform, stage),
          );
        } else {
          assert.throws(() => buildArgv(base, platform, stage), {
            message: ordinary,
          });
        }
        const requested = { ...configured, workspaceHooks: true as const };
        const refusal =
          ordinary ?? "workspace hooks require a qualified Codex build";
        assert.equal(workspaceSupportError(lane, platform, requested), refusal);
        assert.throws(() => buildArgv(requested, platform, stage), {
          message: refusal,
        });
      }
    }
  }
});

test("a reviewed test transport checks the private home before dispatch and discovers the exact final reader flags", () => {
  for (const platform of ["win32", "darwin"] as const) {
    const seen: HookCheck[] = [];
    const adapter = createOfflineHookAdapter((check) => {
      seen.push(check);
      return matched(check);
    });
    const pinned = { ...profile, platform };
    const probe = probeWorkspaceHooks(adapter, pinned, "/probe", executable);
    assert.equal(
      workspaceSupportError("codex", platform, {
        workspaceHooks: probe,
        executable,
        env,
      }),
      null,
    );
    const workspaceHooks = bindWorkspaceHooks(
      adapter,
      pinned,
      home,
      executable,
    );
    const ordinary = { ...subject, executable, env };
    const flags = buildArgv({ ...ordinary, workspaceHooks }, platform, stage);
    assert.deepEqual(flags, buildArgv(ordinary, platform, stage));
    assert.ok(flags.some((arg) => arg.includes(stage)));
    assert.deepEqual(seen, [
      { phase: "probe", platform, home: "/probe", executable, args: [] },
      { phase: "turn", platform, home, executable, args: [] },
      { phase: "launch", platform, home, executable, args: flags },
    ]);
  }
});

test("the managed launch can use only the home and flags checked for this turn", () => {
  const adapter = createOfflineHookAdapter(matched);
  const workspaceHooks = bindWorkspaceHooks(adapter, profile, home, executable);
  const request = { ...subject, workspaceHooks, executable, env };
  assert.throws(
    () => requireHookLaunch(workspaceHooks, []),
    /workspace hook launch/,
  );
  const args = buildArgv(request, "win32", stage);
  assert.equal(requireHookLaunch(workspaceHooks, [...args]), home);
  assert.throws(
    () => requireHookLaunch(workspaceHooks, args.slice(1)),
    /workspace hook launch/,
  );
  args[0] = "changed";
  assert.throws(
    () => requireHookLaunch(workspaceHooks, args),
    /workspace hook launch/,
  );
  assert.throws(
    () => buildArgv(request, "win32", "changed"),
    /disposable subject turn/,
  );
});

test("a probe cannot launch and a turn may launch only in a disposable subject workspace", () => {
  const adapter = createOfflineHookAdapter(matched);
  const refusal = {
    message: "workspace hooks require a disposable subject turn",
  };
  const workspaceHooks = probeWorkspaceHooks(
    adapter,
    profile,
    home,
    executable,
  );
  assert.throws(
    () =>
      buildArgv(
        { ...subject, workspaceHooks, env, executable },
        "win32",
        stage,
      ),
    refusal,
  );
  for (const overrides of [
    { workspaceExecution: false },
    { workingDirectory: undefined },
    { reader: { ...subject.reader!, role: "grader" as const } },
    { jsonSchema: "{}" },
    { schema: {} },
  ]) {
    const turn = bindWorkspaceHooks(adapter, profile, home, executable);
    assert.throws(
      () =>
        buildArgv(
          { ...subject, workspaceHooks: turn, env, executable, ...overrides },
          "win32",
          stage,
        ),
      refusal,
    );
  }
});

test("only an engine-issued capability for the offline transport can pass the workspace policy", () => {
  const adapter = createOfflineHookAdapter(matched);
  const workspaceHooks = bindWorkspaceHooks(adapter, profile, home, executable);
  const valid = { workspaceHooks, executable, env };
  const refusal = "workspace hooks require a qualified Codex build";
  for (const candidate of [
    process.execPath,
    "codex",
    "/operator/codex",
    undefined,
  ]) {
    assert.throws(
      () => probeWorkspaceHooks(adapter, profile, home, candidate),
      { message: refusal },
    );
    assert.throws(() => bindWorkspaceHooks(adapter, profile, home, candidate), {
      message: refusal,
    });
    assert.equal(
      workspaceSupportError("codex", "win32", {
        ...valid,
        executable: candidate,
      }),
      refusal,
    );
  }
  assert.throws(
    () => bindWorkspaceHooks(undefined, profile, home, executable),
    { message: refusal },
  );
  assert.throws(
    () => bindWorkspaceHooks({ ...adapter }, profile, home, executable),
    { message: refusal },
  );
  assert.equal(
    workspaceSupportError("codex", "win32", {
      ...valid,
      workspaceHooks: { ...workspaceHooks },
    }),
    refusal,
  );
  assert.equal(workspaceSupportError("codex", "darwin", valid), refusal);
  assert.equal(workspaceSupportError("codex", "linux", valid), refusal);
  assert.equal(
    workspaceSupportError("claude", "darwin", {
      ...valid,
      workspaceHooks: bindWorkspaceHooks(
        adapter,
        { ...profile, platform: "darwin" },
        home,
        executable,
      ),
    }),
    refusal,
  );
  const forced = { ...valid, allowWindowsCodexWorkspace: true, env: {} };
  assert.match(
    workspaceSupportError("codex", "win32", forced) ?? "",
    /AGENTICS_EVAL_ALLOW_WINDOWS_CODEX_WORKSPACE/,
  );
  assert.throws(
    () => buildArgv({ ...subject, ...forced }, "win32", stage),
    /AGENTICS_EVAL_ALLOW_WINDOWS_CODEX_WORKSPACE/,
  );
  assert.throws(
    () =>
      buildArgv(
        { ...subject, ...valid, executable: process.execPath },
        "win32",
        stage,
      ),
    { message: refusal },
  );
});

test("discovery refuses altered identity, containment or registration at the probe, turn and final launch", () => {
  for (const change of [
    { contained: false },
    { home: "stale" },
    { platform: "darwin" as const },
    { executable: "other" },
    { args: ["--other"] },
    { registrations: [] },
    { registrations: [registration, registration] },
    ...[
      { trusted: false },
      { synchronous: false },
      { definition: "stale" },
      { review: { ...registration.review, key: "stale" } },
      { review: { ...registration.review, trustedHash: "stale" } },
    ].map((diff) => ({ registrations: [{ ...registration, ...diff }] })),
    { fault: true },
  ]) {
    for (const phase of ["probe", "turn", "launch"]) {
      const adapter = createOfflineHookAdapter((check) => {
        if (check.phase !== phase) return matched(check);
        if ("fault" in change) throw new Error("private discovery details");
        return { ...matched(check), ...change };
      });
      assert.throws(
        () => {
          probeWorkspaceHooks(adapter, profile, home, executable);
          const workspaceHooks = bindWorkspaceHooks(
            adapter,
            profile,
            home,
            executable,
          );
          buildArgv(
            { ...subject, workspaceHooks, executable, env },
            "win32",
            stage,
          );
        },
        { message: "workspace hook discovery failed" },
        phase + " " + JSON.stringify(change),
      );
    }
  }
});

test("matching a supplied profile alone cannot admit Linux or an alternate registration", () => {
  for (const candidate of [
    { ...profile, platform: "linux" as HookProfile["platform"] },
    { ...profile, definition: "alternate command" },
  ]) {
    const adapter = createOfflineHookAdapter((check) => ({
      ...matched(check),
      registrations: [{ ...registration, definition: candidate.definition }],
    }));
    assert.throws(
      () => bindWorkspaceHooks(adapter, candidate, home, executable),
      /qualified Codex build/,
    );
  }
});
