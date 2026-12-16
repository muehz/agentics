import assert from "node:assert/strict";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  writeFileSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import { probeCopilotVersion } from "../dispatch/probe.ts";
import { cycleDependencies } from "../cli/cycle-run.ts";
import type { Config, CycleHookFactory } from "../cycle/config.ts";
import type { Selection } from "../run/run.ts";
import { bankWorkspaceDeclaration } from "../workspace/schema.ts";
import type { ManagedResult, ManagedSpec } from "../process/types.ts";
import { removeWorkspaceTree } from "../workspace/cleanup.ts";
import { digest } from "../evidence/validate.ts";
import {
  runHookBridge,
  type HookBridgeContext,
} from "../workspace/hook-bridge.ts";
import { workspaceHookDefinition } from "../workspace/hook-profile.ts";
import { prepareHookStage } from "../workspace/hook-stage.ts";
import {
  createOfflineHookAdapter,
  offlineHookExecutable,
  type HookCheck,
} from "./hook-policy.ts";
import { hookEnvironment } from "./hook-environment.ts";
import { buildArgv, windowsCodexWorkspaceOptInEnv } from "./argv.ts";
import {
  defaultOperations,
  runProvider,
  type ProviderOperations,
} from "./run.ts";
import type { ProviderRequest } from "./types.ts";

const reserved = {
  AGENTICS_EVAL_WORKSPACE_HOOK_ROOT: "operator-root",
  AGENTICS_EVAL_WORKSPACE_HOOK_SHA256: "operator-digest",
  AGENTICS_EVAL_WORKSPACE_SOURCE_ROOT: "operator-source",
};
const aliases = Object.fromEntries(
  Object.entries(reserved).map(([key, value]) => [key.toLowerCase(), value]),
);
const success: ManagedResult = {
  exitCode: 0,
  signal: null,
  timedOut: false,
  cancelled: false,
  stopped: false,
  outputLimit: false,
  pipeTimeout: false,
  cleanupTimedOut: false,
  errors: [],
  captured: {},
  launcherPid: 1,
  targetPid: 1,
};

function temporary(t: TestContext) {
  const base = mkdtempSync(
    join(realpathSync.native(tmpdir()), "hook-provider-"),
  );
  t.after(() => removeWorkspaceTree(base));
  return base;
}

function turn(base: string, role: "grader" | "subject" = "subject") {
  const user = join(base, "ambient");
  mkdirSync(user, { recursive: true });
  writeFileSync(join(user, "config.toml"), "ambient");
  const promptFile = join(base, "prompt.md");
  writeFileSync(promptFile, "synthetic");
  const output = (name: string) => {
    const path = join(base, name);
    return { path, fd: openSync(path, "w") };
  };
  const request: ProviderRequest = {
    lane: "codex",
    model: "synthetic",
    timeoutMs: 0,
    promptFile,
    packetDir: base,
    artifactWrites: [],
    stdout: output("stdout"),
    stderr: output("stderr"),
    reader: {
      role,
      script: join(base, "reader.ts"),
      pageBytes: 30000,
      log: output("log"),
      mcpConfig: output("mcp.json"),
    },
    stage: async () => ({ dir: base, release: async () => {} }),
    env: {
      ...reserved,
      ...aliases,
      CodeX_Home: user,
      home: user,
      OPENAI_API_KEY: "synthetic-credential",
      GH_TOKEN: "other-provider",
      [windowsCodexWorkspaceOptInEnv]: "1",
      AGENTICS_EVAL_QUEUE: "queue",
    },
    extraEnv: { ...aliases, ...reserved, GIT_CONFIG_NOSYSTEM: "1" },
  };
  const launches: ManagedSpec[] = [];
  const ops: ProviderOperations = {
    ...defaultOperations(request),
    platform: "win32",
    lookup: () => process.execPath,
    buildArgv: (req, root) => buildArgv(req, "win32", root),
    startManaged: (spec) => {
      launches.push(spec);
      return { wait: async () => success };
    },
  };
  return { request, ops, launches, user };
}

async function binding(t: TestContext) {
  const base = temporary(t);
  const sourceRoot = join(base, "source");
  const rootDir = join(base, "workspace");
  const repoDir = join(rootDir, "repo");
  const homeDir = join(rootDir, "home");
  for (const path of [sourceRoot, rootDir, repoDir, homeDir]) mkdirSync(path);
  const definition = workspaceHookDefinition();
  const record = { key: "offline", trustedHash: "offline-review" };
  const review = Buffer.from(JSON.stringify(record));
  const binary = Buffer.from("inert fixture");
  const checks: HookCheck[] = [];
  const adapter = createOfflineHookAdapter((check) => {
    checks.push(check);
    return {
      ...check,
      contained: true,
      registrations: [
        {
          definition: readFileSync(join(check.home, "hooks.json"), "utf8"),
          review: record,
          synchronous: true,
          trusted: true,
        },
      ],
    };
  });
  const factory = await prepareHookStage({
    adapter,
    executable: offlineHookExecutable,
    tempDir: async () => base,
    inputs: {
      sourceRoot,
      assertSeparate() {},
      profile: {
        platform: "win32",
        definition,
        review: record,
        definitionSha256: digest(Buffer.from(definition)),
        binarySha256: digest(binary),
        reviewSha256: digest(review),
      },
      copyBytes: () => ({ review, binary, config: Buffer.from("{}") }),
    },
  });
  const stage = await factory.stage({ rootDir, repoDir, homeDir });
  const hooked = (n: number) => {
    const call = turn(base);
    const { request, user } = call;
    request.workspaceExecution = true;
    request.workingDirectory = repoDir;
    request.executable = offlineHookExecutable;
    request.workspaceHooks = stage.bindTurn(n, 0, [base]);
    request.extraEnv = {
      ...request.extraEnv,
      HOME: user,
      CODEX_HOME: user,
      UserProfile: user,
      Xdg_config_home: user,
      AppData: user,
      LocalAppData: user,
      HomeDrive: user,
      HomePath: user,
      GH_TOKEN: "other-provider",
      OpenAi_Api_Key: "override",
    };
    return call;
  };
  return { base, factory, checks, adapter, stage, hooked };
}

test("two subject launches use the discovered home and argv while only the provider receives authentication", async (t) => {
  const { checks, stage, hooked } = await binding(t);
  for (const n of [1, 2]) {
    const { request, ops, launches, user } = hooked(n);
    const result = await runProvider(request, ops);
    assert.deepEqual(result.errors, []);
    assert.equal(launches.length, 1);
    const { env, command, args } = launches[0]!;
    const discovery = checks.at(-1)!;
    assert.equal(discovery.phase, "launch");
    assert.deepEqual(args, discovery.args);
    assert.equal(command, process.execPath);
    assert.equal(env.CODEX_HOME, discovery.home);
    assert.equal(env.HOME, stage.home);
    assert.equal(env.USERPROFILE, stage.home);
    assert.equal(env.XDG_CONFIG_HOME, stage.home);
    const stageTemp = join(stage.privateDir, "tmp");
    assert.equal(env.TMPDIR, stageTemp);
    assert.equal(env.TMP, stageTemp);
    assert.equal(env.TEMP, stageTemp);
    assert.equal(env.AGENTICS_EVAL_QUEUE, "queue");
    assert.equal(env.GIT_CONFIG_NOSYSTEM, "1");
    assert.equal(env.OPENAI_API_KEY, "synthetic-credential");
    assert.ok(!Object.values(env).includes(user));
    assert.doesNotMatch(
      JSON.stringify(env),
      /operator-|other-provider|override|turn\.json/,
    );
    assert.doesNotMatch(
      args.join(" "),
      /hook-bridge|turn\.json|synthetic-credential/,
    );
    assert.doesNotMatch(
      readFileSync(request.reader!.mcpConfig.path, "utf8"),
      /hook-bridge|turn\.json|synthetic-credential/,
    );

    const context: HookBridgeContext = JSON.parse(
      readFileSync(join(stage.privateDir, "turn.json"), "utf8"),
    );
    const event = Buffer.from(
      JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "shell",
        tool_input: {},
      }),
    );
    const guards: ManagedSpec[] = [];
    const decision = await runHookBridge(
      context,
      Readable.from([event]),
      async (spec) => {
        guards.push(spec);
        return {
          ...success,
          captured: { stdout: Buffer.from("{}"), stderr: Buffer.alloc(0) },
        };
      },
    );
    assert.equal(decision.outcome, "no_objection");
    assert.equal(guards.length, 1);
    assert.equal(guards[0]!.env.HOME, context.guardHome);
    assert.doesNotMatch(
      JSON.stringify(guards[0]!.env),
      /operator-|CODEX_HOME|OPENAI_API_KEY|synthetic-credential|other-provider|override/,
    );
  }
});

test("a changed argument after discovery prevents managed launch", async (t) => {
  const { hooked } = await binding(t);
  const { request, ops, launches } = hooked(1);
  const build = ops.buildArgv;
  ops.buildArgv = (req, root) => [...build(req, root), "--unexpected"];
  const result = await runProvider(request, ops);
  assert.equal(launches.length, 0);
  assert.equal(result.failure, "process");
  assert.match(result.errors[0]!.message, /invalid workspace hook launch/);
});

test("hook turns require injected operations mapping the offline identity to the trusted runtime", async (t) => {
  const { hooked } = await binding(t);
  const wrong = hooked(1);
  wrong.ops.lookup = () => "unqualified-provider";
  const result = await runProvider(wrong.request, wrong.ops);
  assert.equal(wrong.launches.length, 0);
  assert.equal(result.failure, "process");
  assert.match(result.errors[0]!.message, /require a qualified Codex build/);

  const production = await runProvider(hooked(2).request);
  assert.equal(production.failure, "process");
  assert.match(
    production.errors[0]!.message,
    /require a qualified Codex build/,
  );
});

test("cycle wiring carries the checked fixture, original checkout and offline transport into each fresh selection", async (t) => {
  const { base, factory, adapter } = await binding(t);
  const identity = {
    asset: "skill:demo",
    scenario: "happy",
    configuration: "with_skill",
  };
  const spec = bankWorkspaceDeclaration(
    Buffer.from(
      "## happy\nWorkspace:\n- **fixture:** `empty`\n- **hooks:** `agentics-pre-tool`\n",
    ),
    identity.scenario,
  );
  assert.ok(spec?.hooks);
  const workspace = { spec, files: new Map(), initialCommits: [] };
  const checked: CycleHookFactory = {
    ...factory,
    declaration: { identity, workspace: spec },
    fixtureSpec: structuredClone(spec),
  };
  const config: Config = {
    repoRoot: join(base, "export"),
    skill: "demo",
    providers: [{ name: "codex", model: "model" }],
    outputDir: base,
    timeout: 0n,
    baseline: "",
    baselineSet: false,
    ref: "main",
    outputDefaulted: false,
  };
  const transport = async () => assert.fail("unexpected provider");
  const seen: Selection[] = [];
  const deps = cycleDependencies({
    env: {},
    cleanupTimeout: 0n,
    hookAdapter: adapter,
    transport,
    preflight: (cfg) => ({
      config: cfg,
      runners: [{ ...cfg.providers[0]!, executable: "ordinary" }],
    }),
    launch: async (
      _signal,
      selections,
      _packet,
      _prompt,
      _timeout,
      runDeps,
    ) => {
      const selection = selections[0]!;
      for (const output of [
        selection.stdout,
        selection.stderr,
        selection.readerLog,
        selection.mcpConfig,
      ])
        if (output) closeSync(output.fd);
      assert.equal(selection.workspaceHookFactory, checked);
      assert.equal(selection.workspace, workspace);
      assert.equal(selection.hostRepoRoot, factory.inputs.sourceRoot);
      assert.equal(selection.executable, offlineHookExecutable);
      assert.equal(runDeps?.transport, transport);
      seen.push(selection);
      return [];
    },
  });
  await deps.preflight!(config);
  for (const name of ["first", "second"]) {
    const resultsDir = join(base, name);
    mkdirSync(resultsDir);
    await deps.launch!(new AbortController().signal, {
      config,
      configuration: identity.configuration,
      scenario: identity.scenario,
      packet: join(base, "packet"),
      resultsDir,
      captures: new Map(),
      workspace,
      hostRepoRoot: factory.inputs.sourceRoot,
      workspaceHookFactory: checked,
    });
  }
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0], seen[1]);
  assert.equal(deps.hookAdapter, adapter);
  assert.equal(
    cycleDependencies({ env: {}, cleanupTimeout: 0n, hookAdapter: adapter })
      .hookAdapter,
    undefined,
  );
});

test("ordinary and grader launches strip operator overrides while retaining existing settings", async (t) => {
  const base = temporary(t);
  for (const role of ["subject", "grader"] as const) {
    const { request, ops, launches, user } = turn(base, role);
    const result = await runProvider(request, ops);
    assert.deepEqual(result.errors, []);
    assert.equal(launches.length, 1);
    const { env, args } = launches[0]!;
    assert.ok(
      !Object.values(env).some((value) => value.startsWith("operator-")),
    );
    assert.equal(env.CodeX_Home, user);
    assert.equal(env.home, user);
    assert.equal(env.AGENTICS_EVAL_QUEUE, "queue");
    assert.equal(env.GIT_CONFIG_NOSYSTEM, "1");
    assert.equal(env.OPENAI_API_KEY, "synthetic-credential");
    assert.equal(env.GH_TOKEN, undefined);
    assert.doesNotMatch(args.join(" "), /hook-bridge|turn\.json/);
  }
});

test("version probe excludes operator inputs and keeps ordinary coordination and homes", async () => {
  const launches: ManagedSpec[] = [];
  await probeCopilotVersion(
    {
      ...reserved,
      ...aliases,
      HOME: "user",
      AGENTICS_EVAL_QUEUE: "queue",
    },
    new AbortController().signal,
    undefined,
    {
      lookPath: () => process.execPath,
      runManaged: async (spec) => {
        launches.push(spec);
        return { ...success, captured: { stdout: Buffer.from("version") } };
      },
    },
  );
  assert.equal(launches.length, 1);
  const { env } = launches[0]!;
  assert.equal(env.HOME, "user");
  assert.equal(env.AGENTICS_EVAL_QUEUE, "queue");
  assert.ok(!Object.values(env).some((value) => value.startsWith("operator-")));
});

test("hookEnvironment isolates TEMP, TMP, TMPDIR and strips Windows case variants and reserved inputs directly", async (t) => {
  const { stage, hooked } = await binding(t);
  const { request, user } = hooked(1);
  const args = buildArgv(request, "win32", request.packetDir);
  const env = hookEnvironment(
    request.workspaceHooks!,
    args,
    {
      Home: user,
      UserProfile: user,
      Xdg_Config_Home: user,
      TmpDir: user,
      Tmp: user,
      Temp: user,
      agentics_eval_queue: "ambient",
      ...aliases,
    },
    {
      ...reserved,
      ...aliases,
      AGENTICS_EVAL_QUEUE: "override",
      GIT_CONFIG_NOSYSTEM: "1",
    },
    "win32",
  );
  const stageTemp = join(dirname(stage.home), "tmp");
  assert.equal(env.HOME, stage.home);
  assert.equal(env.CODEX_HOME, stage.home);
  assert.equal(env.USERPROFILE, stage.home);
  assert.equal(env.XDG_CONFIG_HOME, stage.home);
  assert.equal(env.TMPDIR, stageTemp);
  assert.equal(env.TMP, stageTemp);
  assert.equal(env.TEMP, stageTemp);
  assert.equal(env.AGENTICS_EVAL_QUEUE, "override");
  assert.equal(env.agentics_eval_queue, undefined);
  assert.ok(!Object.values(env).includes(user));
  assert.ok(
    !Object.keys(env).some(
      (k) => /^userprofile$/i.test(k) && k !== "USERPROFILE",
    ),
  );
  assert.ok(
    !Object.keys(env).some((k) => /^tmpdir$/i.test(k) && k !== "TMPDIR"),
  );
  assert.ok(!Object.keys(env).some((k) => /^temp$/i.test(k) && k !== "TEMP"));
  assert.ok(!Object.keys(env).some((k) => /^tmp$/i.test(k) && k !== "TMP"));
  assert.doesNotMatch(JSON.stringify(env), /operator-/);
});
