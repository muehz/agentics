import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { retainedRunReader } from "../cli/retained-reader.ts";
import { RUBRIC_FILE, SKILL_RUNNER_FILE } from "../packet/index.ts";
import { windowsCodexWorkspaceOptInEnv } from "../provider/argv.ts";
import { createOfflineHookAdapter } from "../provider/hook-policy.ts";
import { digest } from "../evidence/validate.ts";
import { writeOfflineHookImage } from "../testing/hook-sandbox-double.ts";
import { bankWorkspaceDeclaration } from "../workspace/schema.ts";
import { workspaceHookDefinition } from "../workspace/hook-profile.ts";
import { Status, type Dependencies } from "./config.ts";
import { cycleGuardDenyReadPaths } from "./hook-preflight.ts";
import { run } from "./run.ts";
import {
  assertRejected,
  asset,
  bank,
  checkout,
  committed,
  config,
  live,
  pairedBuilder,
  recorder,
  sandboxes,
  tempDir,
  temporary,
  write,
} from "./testing/run.ts";

after(() => {
  for (const sandbox of sandboxes) sandbox.dispose();
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});

test("ref export and worktree Git children exclude operator inputs without changing their caller", () => {
  const sandbox = committed();
  const sentinels = {
    AGENTICS_EVAL_WORKSPACE_HOOK_ROOT: "private-root",
    AGENTICS_EVAL_WORKSPACE_HOOK_SHA256: "private-digest",
    AGENTICS_EVAL_WORKSPACE_SOURCE_ROOT: "private-source",
    UNRELATED_EVAL_VALUE: "retained",
  };
  const worker = `
    import { refSource, worktreeProvenance } from "${new URL("./source.ts", import.meta.url)}";
    import { skillTarget } from "${new URL("../packet/target.ts", import.meta.url)}";
    const [root, mode] = process.argv.slice(1);
    const signal = new AbortController().signal;
    if (mode === "ref") await (await refSource(signal, root, "HEAD")).remove();
    else if (!worktreeProvenance(signal, root, skillTarget("alpha"), "").commit)
      throw new Error("missing worktree provenance");
    const values = process.env.GIT_TRACE2_ENV_VARS.split(",").map(key => process.env[key]);
    process.stdout.write(JSON.stringify(values));
  `;
  for (const mode of ["ref", "worktree"]) {
    const trace = join(tempDir(), "git-trace.json");
    const caller = execFileSync(
      process.execPath,
      ["--input-type=module", "-e", worker, sandbox.root, mode],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          ...sentinels,
          GIT_TRACE2_EVENT: trace,
          GIT_TRACE2_ENV_VARS: Object.keys(sentinels).join(","),
        },
      },
    );
    assert.deepEqual(JSON.parse(caller), Object.values(sentinels));
    const events = readFileSync(trace, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const starts = events.filter((event) => event.event === "start");
    assert.ok(starts.some((event) => event.argv.includes("rev-parse")));
    assert.ok(starts.some((event) => event.argv.includes("ls-tree")));
    if (mode === "ref")
      assert.ok(starts.some((event) => event.argv.includes("--show-prefix")));
    for (const start of starts) {
      assert.deepEqual(
        events
          .filter(
            (event) =>
              event.sid === start.sid && Object.hasOwn(sentinels, event.param),
          )
          .map((event) => event.value),
        ["retained"],
        start.argv.join(" "),
      );
    }
  }
});

const ordinary = "## happy\n\n## edge\nWorkspace:\n- **fixture:** `empty`\n";
const hooked = ordinary + "- **hooks:** `agentics-pre-tool`\n";
const optedIn = { [windowsCodexWorkspaceOptInEnv]: "1" };
const native = {
  skip:
    !(
      (process.platform === "win32" && process.arch === "x64") ||
      (process.platform === "darwin" && process.arch === "arm64")
    ) && "requires Windows x64 or macOS arm64",
};

function paired(
  bankText: string,
  editControl?: (out: string, scenario: string) => void,
) {
  const sandbox = checkout();
  sandbox.write(bank, bankText);
  const cycle = config(sandbox, {
    scenarios: ["happy", "edge"],
    baseline: "none",
    baselineSet: true,
    providers: [{ name: "codex", model: "test-model" }],
  });
  const builder = pairedBuilder();
  const lanes = recorder();
  const deps: Dependencies = {
    preflight: async () => {},
    reader: retainedRunReader,
    launch: lanes.launch,
    hookAdapter: createOfflineHookAdapter(() =>
      assert.fail("unexpected discovery"),
    ),
    configurationPacketBuilder: async (options) => {
      const packet = await builder.configurationPacketBuilder(options);
      write(
        options.outputDir,
        "prompt.md",
        [
          `Scenario heading: ${options.scenario}`,
          `asset must be exactly "${asset}"`,
          `Configuration: ${options.configuration}. Report this exact configuration.`,
        ].join("\n"),
      );
      if (options.configuration === "without_skill")
        editControl?.(options.outputDir, options.scenario);
      return packet;
    },
    validateManifest: builder.validateManifest,
  };
  return { sandbox, cycle, builder, lanes, deps };
}

for (const source of [ordinary, "## happy\n\n## edge\n"])
  test(`a hook added only to the last control packet abandons the cycle ${source === ordinary ? "with" : "without"} a source workspace`, async () => {
    const { cycle, deps, lanes, builder } = paired(source, (out, scenario) => {
      if (scenario === "edge") write(out, "_eval/bank.md", hooked);
    });
    const outcome = await run(live(), cycle, deps, optedIn);
    assert.equal(builder.calls.length, 4);
    assert.equal(lanes.requests.length, 0);
    assert.match(
      assertRejected(outcome, Status.PreflightRejected).message,
      /workspace hook declaration/,
    );
    for (const name of ["packets", "controls", "cycle.json"])
      assert.equal(existsSync(join(cycle.outputDir, name)), false);
  });

test(
  "a missing hook configuration in the final scenario prevents even earlier ordinary starts",
  native,
  async () => {
    const { cycle, deps, lanes } = paired(hooked);
    const outcome = await run(live(), cycle, deps, {
      ...optedIn,
      AGENTICS_EVAL_WORKSPACE_HOOK_ROOT: tempDir(),
      AGENTICS_EVAL_WORKSPACE_HOOK_SHA256: "0".repeat(64),
    });
    assert.equal(lanes.requests.length, 0);
    assert.equal(
      assertRejected(outcome, Status.PreflightRejected).message,
      "invalid workspace hook configuration",
    );
  },
);

test("a control prompt cannot redirect an ordinary cycle to an unselected hooked scenario", async () => {
  const source = hooked.replace("## edge", "## edge\n\n## adversarial");
  const { cycle, deps, lanes, builder } = paired(source, (out, scenario) => {
    if (scenario !== "edge") return;
    const prompt = readFileSync(join(out, "prompt.md"), "utf8");
    write(out, "prompt.md", prompt.replace("edge", "adversarial"));
  });
  const outcome = await run(live(), cycle, deps, optedIn);
  assert.equal(builder.calls.length, 4);
  assert.equal(lanes.requests.length, 0);
  assert.equal(
    assertRejected(outcome, Status.PreflightRejected).message,
    "workspace hook packet identity mismatch",
  );
});

test("ordinary custom control packets without a canonical bank still launch", async () => {
  const { cycle, deps, lanes } = paired("## happy\n\n## edge\n", (out) =>
    unlinkSync(join(out, "_eval/bank.md")),
  );
  const outcome = await run(live(), cycle, deps, {
    AGENTICS_EVAL_WORKSPACE_HOOK_ROOT: "invalid",
  });
  assert.equal(lanes.requests.length, 4);
  assert.equal(outcome.err, null);
  assert.ok(
    lanes.requests.every((request) => !("workspaceHookFactory" in request)),
  );
});

test("an unsupported subject rejects every lane even with an injected adapter", async () => {
  const { cycle, deps, lanes } = paired(hooked);
  cycle.providers.push({ name: "copilot", model: "unsupported" });
  const outcome = await run(live(), cycle, deps, optedIn);
  assert.equal(lanes.requests.length, 0);
  assertRejected(outcome, Status.ArgumentRejected);
});

test(
  "an ordinary control missing its selected scenario blocks a mixed cycle",
  native,
  async () => {
    const { cycle, deps, lanes } = paired(hooked, (out, scenario) => {
      if (scenario === "happy")
        write(out, "_eval/bank.md", hooked.replace("## happy", "## other"));
    });
    const outcome = await run(live(), cycle, deps, optedIn);
    assert.equal(lanes.requests.length, 0);
    assert.equal(
      assertRejected(outcome, Status.PreflightRejected).message,
      "workspace hook packet identity mismatch",
    );
  },
);

test("the last control cannot drop the requested hook", native, async () => {
  const { cycle, deps, lanes } = paired(hooked, (out, scenario) => {
    if (scenario === "edge") write(out, "_eval/bank.md", ordinary);
  });
  const outcome = await run(live(), cycle, deps, optedIn);
  assert.equal(lanes.requests.length, 0);
  assert.equal(
    assertRejected(outcome, Status.PreflightRejected).message,
    "workspace hook declaration mismatch",
  );
});

test(
  "a final control prompt selecting another scenario rejects before pinning",
  native,
  async () => {
    const { cycle, deps, lanes } = paired(hooked, (out, scenario) => {
      if (scenario === "edge") {
        const prompt = readFileSync(join(out, "prompt.md"), "utf8");
        write(out, "prompt.md", prompt.replace("edge", "happy"));
      }
    });
    const outcome = await run(live(), cycle, deps, optedIn);
    assert.equal(lanes.requests.length, 0);
    assert.equal(
      assertRejected(outcome, Status.PreflightRejected).message,
      "workspace hook packet identity mismatch",
    );
  },
);

const review = { key: "offline", trustedHash: "reviewed" };
function offlineAdapter(onProbe: (home: string) => void) {
  return createOfflineHookAdapter((check) => {
    onProbe(check.home);
    return {
      ...check,
      contained: true,
      registrations: [
        {
          definition: readFileSync(join(check.home, "hooks.json"), "utf8"),
          review,
          trusted: true,
          synchronous: true,
        },
      ],
    };
  });
}

test(
  "a hooked control cannot append an Artifacts declaration",
  native,
  async () => {
    const source = hooked.replace(
      "Workspace:",
      "Assertions:\n- **E-1:** Copies the original.\n\nWorkspace:",
    );
    const { cycle, deps, lanes } = paired(source, (out, scenario) => {
      if (scenario === "edge")
        write(
          out,
          "_eval/bank.md",
          source +
            "\nArtifacts:\n- **E-1:** turn 1, source `docs/original.md`, output `outputs/copy.md`\n",
        );
    });
    const probes: string[] = [];
    deps.hookAdapter = offlineAdapter((home) => probes.push(home));
    const outcome = await run(live(), cycle, deps, inputs());
    assert.equal(lanes.requests.length, 0);
    assert.equal(probes.length, 0);
    assert.match(
      assertRejected(outcome, Status.PreflightRejected).message,
      /both Artifacts: and Workspace:/,
    );
  },
);

function inputs() {
  const root = tempDir();
  const image = join(root, process.platform === "win32" ? "agx.exe" : "agx");
  const imageBytes = writeOfflineHookImage(image, process.platform);
  const reviewBytes = Buffer.from(JSON.stringify(review));
  const configBytes = Buffer.from(
    JSON.stringify({
      version: 1,
      provider: "codex",
      platform: process.platform,
      event: "PreToolUse",
      matcher: "*",
      definitionSha256: digest(Buffer.from(workspaceHookDefinition())),
      binarySha256: digest(imageBytes),
      reviewSha256: digest(reviewBytes),
    }),
  );
  write(root, "review.json", reviewBytes);
  write(root, "hook.json", configBytes);
  return {
    ...optedIn,
    AGENTICS_EVAL_WORKSPACE_HOOK_ROOT: root,
    AGENTICS_EVAL_WORKSPACE_HOOK_SHA256: digest(configBytes),
  };
}

test(
  "paired packets preserve independent merged fixture specifications alongside the bank request",
  native,
  async () => {
    const source = hooked.replace("empty", "evals/fixtures/alpha/custom");
    const { cycle, deps, lanes } = paired(source);
    deps.fixtureRoot = tempDir();
    write(
      deps.fixtureRoot,
      "alpha/custom/workspace.json",
      JSON.stringify({
        version: 1,
        branch: "develop",
        snapshots: ["README.md"],
      }),
    );
    deps.hookAdapter = offlineAdapter(() => {});
    const outcome = await run(live(), cycle, deps, inputs());
    assert.equal(outcome.err, null);
    const hookedRequests = lanes.requests.filter(
      (request) => request.scenario === "edge",
    );
    assert.equal(hookedRequests.length, 2);
    const fixture = hookedRequests[0]!.workspace!;
    assert.equal(fixture.spec.branch, "develop");
    for (const request of hookedRequests) {
      const factory = request.workspaceHookFactory!;
      assert.equal(factory.declaration.workspace.branch, "main");
      assert.deepEqual(factory.fixtureSpec, fixture.spec);
      assert.notEqual(factory.fixtureSpec, request.workspace!.spec);
      assert.notEqual(
        factory.fixtureSpec.snapshots,
        request.workspace!.spec.snapshots,
      );
    }
    assert.notEqual(
      hookedRequests[0]!.workspaceHookFactory!.fixtureSpec,
      hookedRequests[1]!.workspaceHookFactory!.fixtureSpec,
    );
  },
);

test(
  "paired ref probes all hooked packets before launch and retains one pin for independent attempts",
  native,
  async () => {
    const { sandbox, cycle, deps, lanes } = paired(hooked);
    delete deps.configurationPacketBuilder;
    delete deps.validateManifest;
    let exported = "";
    deps.preflight = async (config) => {
      exported = config.repoRoot;
    };
    sandbox.write(
      ".claude-plugin/plugin.json",
      '{"skills":["./skills/forge"]}\n',
    );
    sandbox.write(RUBRIC_FILE, "# Rubric\n");
    sandbox.write(SKILL_RUNNER_FILE, "# Runner\n");
    sandbox.initGit();
    sandbox.commitAll("hook bank", "2026-01-01T00:00:00Z");
    sandbox.write(bank, ordinary);
    cycle.ref = "HEAD";
    const env = {
      ...inputs(),
      AGENTICS_EVAL_WORKSPACE_SOURCE_ROOT: sandbox.root,
    };
    const probes: string[] = [];
    deps.hookAdapter = offlineAdapter((home) => {
      probes.push(home);
      if (probes.length === 1)
        unlinkSync(join(env.AGENTICS_EVAL_WORKSPACE_HOOK_ROOT, "hook.json"));
    });
    deps.launch = async (signal, request) => {
      assert.match(exported, /agentics-evals-ref-/);
      assert.equal(existsSync(exported), false);
      assert.equal(probes.length, 2);
      assert.ok(probes.every((home) => !existsSync(home)));
      return lanes.launch(signal, request);
    };
    const outcome = await run(live(), cycle, deps, env);
    assert.equal(outcome.err, null);
    assert.equal(lanes.requests.length, 4);
    const factories = [];
    for (const request of lanes.requests) {
      if (request.scenario === "happy") {
        assert.ok(!("workspaceHookFactory" in request));
        assert.equal(request.config.repoRoot, exported);
        continue;
      }
      assert.equal(request.workspace?.spec.hooks, "agentics-pre-tool");
      assert.equal(request.hostRepoRoot, sandbox.root);
      const factory = request.workspaceHookFactory;
      assert.ok(factory);
      assert.equal(request.config.repoRoot, sandbox.root);
      assert.deepEqual(factory.declaration, {
        identity: {
          asset,
          scenario: request.scenario,
          configuration: request.configuration,
        },
        workspace: bankWorkspaceDeclaration(
          Buffer.from(hooked),
          "edge",
          "alpha",
        ),
      });
      assert.equal(factory.inputs.sourceRoot, sandbox.root);
      factories.push(factory);
    }
    assert.equal(factories.length, 2);
    assert.equal(factories[0]!.inputs, factories[1]!.inputs);
    const rootDir = tempDir();
    const workspace = {
      rootDir,
      homeDir: join(rootDir, "home"),
      repoDir: join(rootDir, "repo"),
    };
    mkdirSync(workspace.homeDir);
    mkdirSync(workspace.repoDir);
    const first = await factories[0]!.stage(workspace);
    try {
      const retry = await factories[0]!.stage(workspace);
      try {
        assert.notEqual(first.home, retry.home);
        assert.notEqual(first.journal.id, retry.journal.id);
        assert.equal(
          digest(readFileSync(join(retry.privateDir, "hook.json"))),
          env.AGENTICS_EVAL_WORKSPACE_HOOK_SHA256,
        );
      } finally {
        await retry.release();
      }
    } finally {
      await first.release();
    }
  },
);

test("cycleGuardDenyReadPaths includes packet, outputDir, fixtureRoot, and old_skill snapshots", () => {
  const outputDir = tempDir();
  const fixtureRoot = tempDir();
  const oldSnapshot = tempDir();
  const packet = join(outputDir, "with_skill", "edge");
  const denied = cycleGuardDenyReadPaths(
    { outputDir },
    [
      { name: "with_skill", root: "with_skill", snapshot: "" },
      { name: "old_skill", root: "old_skill", snapshot: oldSnapshot },
    ],
    fixtureRoot,
    packet,
  );
  for (const expected of [packet, outputDir, fixtureRoot, oldSnapshot])
    assert.ok(denied.includes(resolve(expected)), expected);
});
