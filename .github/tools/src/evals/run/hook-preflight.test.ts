import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fakeIo } from "../cli/testing/fake-io.ts";
import { runLaunch } from "../cli/verbs/run.ts";
import { createArtifactLaneLifecycle } from "../cycle/artifacts.ts";
import { bankArtifactDeclarations } from "../evidence/schema.ts";
import { windowsCodexWorkspaceOptInEnv } from "../provider/argv.ts";
import {
  createOfflineHookAdapter,
  offlineHookExecutable,
} from "../provider/hook-policy.ts";
import { writeOfflineHookImage } from "../testing/hook-sandbox-double.ts";
import { plainStaging } from "../testing/plain-stage.ts";
import { workspaceHookDefinition } from "../workspace/hook-profile.ts";
import { bankWorkspaceDeclaration } from "../workspace/schema.ts";
import { loadWorkspaceFixture } from "../workspace/stage.ts";
import { preflightWorkspaceHooks } from "./hook-preflight.ts";
import {
  cardBody,
  closed,
  fake,
  failing,
  failureRecord,
  identityPrompt,
  lane,
  live,
  sourcePacket,
  tempDir,
} from "./run-harness.ts";
import { launch, within } from "./run.ts";

const ordinary = "## happy\nDo the task.\n\n";
const hooked =
  ordinary +
  "Workspace:\n- **fixture:** `empty`\n- **hooks:** `agentics-pre-tool`\n";
const mixed =
  hooked +
  "Assertions:\n- **A1:** ok\n" +
  "Artifacts:\n- **A1:** turn 1, source `in.txt`, output `outputs/out.txt`\n";
const optIn = { [windowsCodexWorkspaceOptInEnv]: "1" };
const native = {
  skip:
    !(
      (process.platform === "win32" && process.arch === "x64") ||
      (process.platform === "darwin" && process.arch === "arm64")
    ) && "requires Windows x64 or macOS arm64",
};
const noDiscovery = createOfflineHookAdapter(() =>
  assert.fail("unexpected discovery"),
);

function pinned(t: TestContext) {
  const packet = sourcePacket(
    realpathSync.native(tempDir(t)),
    identityPrompt,
    hooked,
  );
  const root = realpathSync.native(tempDir(t));
  const sha = (bytes: Buffer | string) =>
    createHash("sha256").update(bytes).digest("hex");
  const review = { key: "offline-key", trustedHash: "offline-hash" };
  const definition = workspaceHookDefinition();
  const binary = join(root, process.platform === "win32" ? "agx.exe" : "agx");
  const binaryBytes = writeOfflineHookImage(binary, process.platform);
  const config = JSON.stringify({
    version: 1,
    provider: "codex",
    platform: process.platform,
    event: "PreToolUse",
    matcher: "*",
    definitionSha256: sha(definition),
    binarySha256: sha(binaryBytes),
    reviewSha256: sha(JSON.stringify(review)),
  });
  const configPath = join(root, "hook.json");
  writeFileSync(configPath, config);
  writeFileSync(join(root, "review.json"), JSON.stringify(review));
  const env = {
    ...optIn,
    AGENTICS_EVAL_WORKSPACE_SOURCE_ROOT: packet,
    AGENTICS_EVAL_WORKSPACE_HOOK_ROOT: root,
    AGENTICS_EVAL_WORKSPACE_HOOK_SHA256: sha(config),
  };
  const registration = { definition, review, trusted: true, synchronous: true };
  return {
    packet,
    env,
    configPath,
    registration,
    hookAdapter: createOfflineHookAdapter((check) => ({
      ...check,
      contained: true,
      registrations: [registration],
    })),
  };
}

async function cycleSelection(t: TestContext) {
  const { packet, env, configPath, hookAdapter } = pinned(t);
  const raw = bankWorkspaceDeclaration(Buffer.from(hooked), "happy")!;
  const workspace = await loadWorkspaceFixture(raw, packet);
  const { selection } = lane(t, "codex", {
    env,
    executable: offlineHookExecutable,
    workspace,
  });
  const { requests, transport } = failing();
  const {
    selections: [bound],
  } = await preflightWorkspaceHooks(packet, [selection], {
    transport,
    hookAdapter,
  });
  assert.equal(bound?.hostRepoRoot, packet);
  assert.ok(bound?.workspaceHookFactory);
  const factory = {
    ...bound.workspaceHookFactory,
    declaration: {
      workspace: raw,
      identity: {
        asset: "skills/review/SKILL.md",
        scenario: "happy",
        configuration: "with_skill",
      },
    },
  };
  return {
    packet,
    configPath,
    bound: { ...bound, workspaceHookFactory: factory },
    requests,
    transport,
  };
}

test("a preloaded empty hook fixture must match the complete unmerged spec", async (t) => {
  const packet = sourcePacket(tempDir(t), identityPrompt, hooked);
  const raw = bankWorkspaceDeclaration(Buffer.from(hooked), "happy")!;
  const workspace = await loadWorkspaceFixture(raw, packet);
  workspace.spec.branch = "different";
  const { selection } = lane(t, "codex", { workspace, env: optIn });
  const { requests, transport } = failing();
  const result = await within(live(), selection, packet, identityPrompt, 0n, {
    transport,
  });
  assert.match(result.err!.message, /workspace hooks differ/);
  assert.equal(requests.length, 0);
});

async function bundled(t: TestContext) {
  const { packet, env, hookAdapter } = pinned(t);
  const bank = hooked.replace("empty", "evals/fixtures/review/work");
  writeFileSync(join(packet, "_eval/bank.md"), bank);
  const root = realpathSync.native(tempDir(t));
  const dir = join(root, "review/work");
  mkdirSync(join(dir, "files"), { recursive: true });
  writeFileSync(
    join(dir, "workspace.json"),
    JSON.stringify({
      version: 1,
      branch: "from-manifest",
      checks: [{ id: "C", kind: "file-exists", path: "example.txt" }],
    }),
  );
  const raw = bankWorkspaceDeclaration(Buffer.from(bank), "happy")!;
  const workspace = await loadWorkspaceFixture(raw, root);
  const { selection } = lane(t, "codex", {
    workspace,
    workspaceFixtureRoot: root,
    env,
    executable: offlineHookExecutable,
  });
  const { transport, requests } = failing();
  const preflight = () =>
    preflightWorkspaceHooks(packet, [selection], { transport, hookAdapter });
  return { packet, raw, workspace, transport, requests, preflight };
}

test(
  "bundled hook preloads accept manifest defaults but reject changed effective settings",
  native,
  async (t) => {
    const { workspace, preflight, requests } = await bundled(t);
    const {
      selections: [admitted],
    } = await preflight();
    assert.equal(admitted?.workspace?.spec.branch, "from-manifest");
    assert.equal(admitted.workspace.spec.checks.length, 1);
    workspace.spec.checks = [];
    await assert.rejects(preflight, /workspace hooks differ/);
    assert.equal(requests.length, 0);
  },
);

test(
  "the cycle's independent merged snapshot catches bundled drift at admission and freeze without reopening fixture files",
  native,
  async (t) => {
    const { packet, raw, preflight, transport, requests } = await bundled(t);
    const {
      selections: [admitted],
    } = await preflight();
    assert.ok(admitted?.workspaceHookFactory && admitted.workspace);
    const workspace = admitted.workspace;
    const factory = {
      ...admitted.workspaceHookFactory,
      declaration: {
        workspace: raw,
        identity: {
          asset: "skills/review/SKILL.md",
          scenario: "happy",
          configuration: "with_skill",
        },
      },
      fixtureSpec: structuredClone(workspace.spec),
    };
    const bound = {
      ...admitted,
      workspaceFixtureRoot: realpathSync.native(tempDir(t)),
      workspaceHookFactory: factory,
    };
    const retry = () => preflightWorkspaceHooks(packet, [bound], { transport });
    await retry();
    workspace.spec.branch = "drift";
    await assert.rejects(retry, /workspace hooks differ/);
    workspace.spec.branch = "from-manifest";
    const result = await within(live(), bound, packet, identityPrompt, 0n, {
      transport,
      staging: {
        ...plainStaging,
        openSource(dir) {
          workspace.spec.checks = [];
          return plainStaging.openSource!(dir);
        },
      },
    });
    assert.match(result.err!.message, /workspace hooks differ/);
    assert.equal(requests.length, 0);
  },
);

test("a hand-built hook packet declaring Artifacts refuses every sibling before discovery", async (t) => {
  const packet = sourcePacket(tempDir(t), identityPrompt, mixed);
  const lanes = ["first", "second"].map((model) =>
    lane(t, "codex", {
      model,
      env: optIn,
      executable: offlineHookExecutable,
    }),
  );
  const { requests, transport } = failing();
  const results = await launch(
    live(),
    lanes.map((l) => l.selection),
    packet,
    identityPrompt,
    0n,
    {
      transport,
      hookAdapter: noDiscovery,
    },
  );
  for (const result of results)
    assert.match(result.err!.message, /both Artifacts: and Workspace:/);
  assert.equal(requests.length, 0);
  assert.ok(
    lanes.every((l) => closed(l.selection.stdout!.fd) && !l.published.length),
  );
});

test("artifact metadata on one selection refuses every hooked sibling", async (t) => {
  const packet = sourcePacket(tempDir(t), identityPrompt, hooked);
  const declarations = bankArtifactDeclarations(Buffer.from(mixed), "happy")!;
  const inputs = new Map([["in.txt", Buffer.from("data")]]);
  const stage = { declarations, records: [], totalBytes: { value: 0 } };
  for (const extras of [
    { expectedArtifactDeclarations: declarations },
    { artifactInputs: inputs },
    { artifacts: stage },
    { artifactLifecycle: createArtifactLaneLifecycle({ inputs }) },
    { artifactLifecycle: createArtifactLaneLifecycle({ stage }) },
  ]) {
    const first = lane(t, "codex", { env: optIn });
    const second = lane(t, "codex", { env: optIn, ...extras });
    const { requests, transport } = failing();
    const results = await launch(
      live(),
      [first.selection, second.selection],
      packet,
      identityPrompt,
      0n,
      { transport },
    );
    for (const result of results)
      assert.match(result.err!.message, /both Artifacts: and Workspace:/);
    assert.equal(requests.length, 0);
    assert.ok(!first.published.length && !second.published.length);
  }
});

test(
  "a late Artifacts declaration stops a hook attempt at freeze even when the lane supplied no artifact writes",
  native,
  async (t) => {
    const { packet, bound, transport, requests } = await cycleSelection(t);
    let slots = 0;
    const result = await within(
      live(),
      {
        ...bound,
        acquireProviderSlot: async () => {
          slots++;
          return () => {};
        },
      },
      packet,
      identityPrompt,
      0n,
      {
        transport,
        staging: {
          ...plainStaging,
          fileOverrides: new Map([["_eval/bank.md", Buffer.from(mixed)]]),
        },
      },
    );
    assert.match(result.err!.message, /both Artifacts: and Workspace:/);
    assert.equal(slots, 0);
    assert.equal(requests.length, 0);
  },
);

test("an unsupported sibling refuses the entire packet before slot acquisition and releases every reservation", async (t) => {
  const packet = sourcePacket(tempDir(t), identityPrompt, hooked);
  let slots = 0;
  const fixtures = ["codex", "copilot"].map((name) =>
    lane(
      t,
      name,
      {
        env: optIn,
        executable: name === "codex" ? offlineHookExecutable : "unsupported",
        acquireProviderSlot: async () => {
          slots++;
          return () => {};
        },
      },
      tempDir(t),
      true,
    ),
  );
  const { requests, transport } = failing();
  const events: string[] = [];
  const results = await launch(
    live(),
    fixtures.map((f) => f.selection),
    packet,
    identityPrompt,
    0n,
    { platform: "win32", staging: plainStaging, transport },
    {
      scenario: "happy",
      emit: (event) => {
        if (event.event === "lane.start" || event.event === "lane.end")
          events.push(event.lane + " " + event.event);
      },
    },
  );
  assert.deepEqual(
    results.map((r) => r.name),
    ["codex", "copilot"],
  );
  for (const [i, fixture] of fixtures.entries()) {
    const { stdout, stderr, readerLog, mcpConfig } = fixture.selection;
    for (const stream of [stdout, stderr, readerLog, mcpConfig])
      assert.ok(closed(stream!.fd));
    assert.equal(fixture.published.length, 0);
    assert.match(
      results[i]!.err!.message,
      /copilot cannot confine workspace execution/,
    );
    assert.equal(failureRecord(fixture).diagnostic, results[i]!.err!.message);
  }
  assert.deepEqual(events, [
    "codex lane.start",
    "copilot lane.start",
    "codex lane.end",
    "copilot lane.end",
  ]);
  assert.equal(slots, 0);
  assert.equal(requests.length, 0);
});

test(
  "direct within validates the operator source and pin before admission, without exposing their values",
  native,
  async (t) => {
    const packet = sourcePacket(
      realpathSync.native(tempDir(t)),
      identityPrompt,
      hooked,
    );
    const checkout = realpathSync.native(tempDir(t));
    const root = realpathSync.native(tempDir(t));
    for (const [hostRepoRoot, source, reason] of [
      [undefined, undefined, "source root"],
      [checkout, packet, "source root"],
      [checkout, undefined, "configuration"],
      [undefined, packet, "configuration"],
    ] as const) {
      const { selection, published } = lane(t, "codex", {
        hostRepoRoot,
        executable: offlineHookExecutable,
        env: {
          ...optIn,
          AGENTICS_EVAL_WORKSPACE_SOURCE_ROOT: source,
          AGENTICS_EVAL_WORKSPACE_HOOK_ROOT: root,
          AGENTICS_EVAL_WORKSPACE_HOOK_SHA256: "private-invalid-pin",
        },
      });
      const { requests, transport } = failing();
      const result = await within(
        live(),
        selection,
        packet,
        identityPrompt,
        0n,
        {
          staging: plainStaging,
          transport,
          hookAdapter: noDiscovery,
        },
      );
      assert.equal(
        result.err?.message,
        "subject preparation: invalid workspace hook " + reason,
      );
      assert.equal(requests.length, 0);
      assert.equal(published.length, 0);
      assert.ok(closed(selection.stdout!.fd));
    }
  },
);

test(
  "all lanes probe the one pinned input before fan-out, and a late probe failure closes both lanes",
  native,
  async (t) => {
    const { packet, env, configPath, registration } = pinned(t);
    const lanes = ["first", "second"].map((model) =>
      lane(t, "codex", {
        model,
        env: { ...env },
        executable: offlineHookExecutable,
      }),
    );
    const homes: string[] = [];
    const hookAdapter = createOfflineHookAdapter((check) => {
      homes.push(check.home);
      if (homes.length === 1) unlinkSync(configPath);
      return {
        ...check,
        contained: true,
        registrations: homes.length === 1 ? [registration] : [],
      };
    });
    const { requests, transport } = failing();
    const results = await launch(
      live(),
      lanes.map((l) => l.selection),
      packet,
      identityPrompt,
      0n,
      { staging: plainStaging, transport, hookAdapter },
    );
    assert.deepEqual(
      results.map((r) => r.err?.message),
      Array(2).fill("subject preparation: workspace hook discovery failed"),
    );
    assert.equal(new Set(homes).size, 2);
    assert.ok(homes.every((home) => !existsSync(home)));
    assert.equal(requests.length, 0);
    assert.ok(
      lanes.every((l) => closed(l.selection.stdout!.fd) && !l.published.length),
    );
  },
);

test("a hook added at freeze to an ordinary packet is drift even without a preloaded fixture", async (t) => {
  const packet = sourcePacket(tempDir(t), identityPrompt, ordinary);
  const { selection, published } = lane(t, "codex", { env: optIn });
  const { requests, transport } = failing();
  const result = await within(live(), selection, packet, identityPrompt, 0n, {
    staging: {
      ...plainStaging,
      fileOverrides: new Map([["_eval/bank.md", Buffer.from(hooked)]]),
    },
    transport,
  });
  assert.match(result.err!.message, /workspace hooks differ/);
  assert.equal(requests.length, 0);
  assert.equal(published.length, 0);
});

test("a preloaded empty fixture cannot replace the requested hook fixture", async (t) => {
  const packet = sourcePacket(
    tempDir(t),
    identityPrompt,
    hooked.replace("empty", "evals/fixtures/review/work"),
  );
  const workspace = await loadWorkspaceFixture(
    bankWorkspaceDeclaration(Buffer.from(hooked), "happy")!,
    packet,
  );
  const { selection } = lane(t, "codex", { workspace, env: optIn });
  const { requests, transport } = failing();
  const result = await within(live(), selection, packet, identityPrompt, 0n, {
    transport,
    staging: plainStaging,
  });
  assert.match(result.err!.message, /workspace hooks differ/);
  assert.equal(requests.length, 0);
});

test(
  "after a successful probe, the frozen declaration and selected identity must still match",
  native,
  async (t) => {
    const { packet, env, registration } = pinned(t);
    for (const [path, contents] of [
      ["_eval/bank.md", hooked + "- **branch:** `changed`\n"],
      ["_eval/bank.md", ordinary],
      ["prompt.md", identityPrompt.toString().replace("review", "git")],
    ] as const) {
      const { selection, published } = lane(t, "codex", {
        env,
        executable: offlineHookExecutable,
      });
      const { requests, transport } = failing();
      const phases: string[] = [];
      const result = await within(
        live(),
        selection,
        packet,
        identityPrompt,
        0n,
        {
          staging: {
            ...plainStaging,
            fileOverrides: new Map([[path, Buffer.from(contents)]]),
          },
          transport,
          hookAdapter: createOfflineHookAdapter((check) => {
            phases.push(check.phase);
            return { ...check, contained: true, registrations: [registration] };
          }),
        },
      );
      assert.deepEqual(phases, ["probe"]);
      assert.match(result.err!.message, /workspace hooks differ/);
      assert.equal(requests.length, 0);
      assert.equal(published.length, 0);
    }
  },
);

test("CLI with and without progress uses only the injected executable and reaches hook preflight", async (t) => {
  const cwd = tempDir(t);
  const packet = sourcePacket(cwd, identityPrompt, hooked);
  for (const progress of [false, true]) {
    const io = fakeIo({ cwd, env: { ...optIn, PATH: cwd } });
    const { requests, transport } = failing();
    const lookups: string[] = [];
    const exit = await runLaunch(
      [
        "--packet",
        packet,
        "--output",
        tempDir(t),
        "--codex",
        "subject",
        ...(progress ? ["--progress", "-"] : []),
      ],
      io,
      {
        transport,
        hookAdapter: noDiscovery,
        lookup: (name) => {
          lookups.push(name);
          return offlineHookExecutable;
        },
      },
    );
    assert.equal(exit, 1, io.stderrText);
    assert.deepEqual(lookups, ["codex"]);
    assert.match(
      io.stdoutText,
      /codex: failed: subject preparation: (invalid workspace hook source root|workspace hooks require a qualified Codex build)/,
    );
    assert.equal(io.stderrText.includes("lane.end"), progress);
    assert.equal(requests.length, 0);
  }
});

test(
  "a pre-admitted cycle selection retains its pin after source removal and still checks the frozen packet",
  native,
  async (t) => {
    const { packet, configPath, bound, requests, transport } =
      await cycleSelection(t);
    unlinkSync(configPath);
    const result = await within(live(), bound, packet, identityPrompt, 0n, {
      transport,
      staging: {
        ...plainStaging,
        fileOverrides: new Map([["_eval/bank.md", Buffer.from(ordinary)]]),
      },
    });
    assert.match(result.err!.message, /workspace hooks differ/);
    assert.equal(requests.length, 0);
  },
);

test(
  "a second lane with conflicting operator inputs cannot borrow the first lane's pins",
  native,
  async (t) => {
    const { packet, env, hookAdapter } = pinned(t);
    const { requests, transport } = failing();
    const first = lane(t, "codex", { env, executable: offlineHookExecutable });
    const second = lane(t, "codex", {
      env: {
        ...env,
        AGENTICS_EVAL_WORKSPACE_HOOK_SHA256: "private-conflicting-pin",
      },
      executable: offlineHookExecutable,
    });
    const results = await launch(
      live(),
      [first.selection, second.selection],
      packet,
      identityPrompt,
      0n,
      {
        transport,
        staging: plainStaging,
        hookAdapter,
      },
    );
    for (const result of results)
      assert.equal(
        result.err?.message,
        "subject preparation: conflicting workspace hook inputs",
      );
    assert.equal(requests.length, 0);
  },
);

test("ordinary packets, including injected sources, grade without reading operator inputs or another scenario's hook", async (t) => {
  const root = tempDir(t);
  const packet = sourcePacket(
    root,
    identityPrompt,
    ordinary + hooked.replace("happy", "other"),
  );
  const env = {
    get AGENTICS_EVAL_WORKSPACE_HOOK_ROOT(): string {
      return assert.fail("ordinary packet read hook configuration");
    },
  };
  for (const path of [join(root, "virtual"), packet]) {
    // Explicit chunk size avoids the ordinary Windows getenv enumeration.
    const { selection, published } = lane(t, "codex", {
      env,
      subScenarioChunkSize: 0,
    });
    const { requests, transport } = fake((_, i) => ({
      text: i === 0 ? "task response" : cardBody("codex"),
    }));
    const result = await within(live(), selection, path, identityPrompt, 0n, {
      transport,
      hookAdapter: noDiscovery,
      staging: {
        ...plainStaging,
        openSource: () => plainStaging.openSource!(packet),
      },
    });
    assert.equal(result.err, null);
    assert.equal(published.length, 1);
    assert.equal(requests.length, 2);
    assert.ok(requests.every((req) => req.workspaceHooks === undefined));
  }
});

test(
  "a missing bundled fixture in one opted-in lane refuses all lanes before fan-out",
  native,
  async (t) => {
    const { packet, env, hookAdapter } = pinned(t);
    writeFileSync(
      join(packet, "_eval/bank.md"),
      hooked.replace("empty", "evals/fixtures/review/work"),
    );
    const valid = realpathSync.native(tempDir(t));
    mkdirSync(join(valid, "review/work/files"), { recursive: true });
    const lanes = [valid, realpathSync.native(tempDir(t))].map(
      (workspaceFixtureRoot) =>
        lane(t, "codex", {
          env,
          workspaceFixtureRoot,
          executable: offlineHookExecutable,
        }),
    );
    const { requests, transport } = failing();
    const results = await launch(
      live(),
      lanes.map((l) => l.selection),
      packet,
      identityPrompt,
      0n,
      {
        transport,
        staging: plainStaging,
        hookAdapter,
      },
    );
    for (const result of results)
      assert.equal(
        result.err?.message,
        "subject preparation: invalid workspace hook fixture",
      );
    assert.equal(requests.length, 0);
  },
);

test(
  "a cycle probe is bound to the original unmerged declaration, even if the changed packet still requests hooks",
  native,
  async (t) => {
    const { packet, bound, requests, transport } = await cycleSelection(t);
    writeFileSync(
      join(packet, "_eval/bank.md"),
      hooked + "- **branch:** `different`\n",
    );
    const result = await within(live(), bound, packet, identityPrompt, 0n, {
      transport,
      staging: plainStaging,
    });
    assert.match(result.err!.message, /workspace hooks differ/);
    assert.equal(requests.length, 0);
  },
);
