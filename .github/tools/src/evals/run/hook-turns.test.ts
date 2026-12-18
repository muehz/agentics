import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { digest } from "../evidence/validate.ts";
import { buildArgv, windowsCodexWorkspaceOptInEnv } from "../provider/argv.ts";
import {
  createOfflineHookAdapter,
  offlineHookExecutable,
  type HookCheck,
} from "../provider/hook-policy.ts";
import type { ProviderRequest } from "../provider/types.ts";
import { FailureKind } from "../runs/failure.ts";
import { plainStaging } from "../testing/plain-stage.ts";
import type { HookBridgeContext } from "../workspace/hook-bridge.ts";
import {
  faultHookJournal,
  reserveHookEvent,
  settleHookEvent,
} from "../workspace/hook-journal.ts";
import { workspaceHookDefinition } from "../workspace/hook-profile.ts";
import { prepareHookStage } from "../workspace/hook-stage.ts";
import { bankWorkspaceDeclaration } from "../workspace/schema.ts";
import { loadWorkspaceFixture } from "../workspace/stage.ts";
import {
  cardBody,
  fake,
  identityPrompt,
  kindOf,
  lane,
  sourcePacket,
  tempDir,
} from "./run-harness.ts";
import { within, type Transport } from "./run.ts";

const bank =
  "## happy\nDo the task.\n\nWorkspace:\n- **fixture:** `empty`\n- **hooks:** `agentics-pre-tool`\n";

// Start at the cycle's pinned input boundary. Real stages, journals and
// publication, with inert guard bytes and no provider process.
async function fixture(
  t: TestContext,
  extra = "",
  platform: "win32" | "darwin" = "win32",
  reader = false,
) {
  const packet = sourcePacket(tempDir(t), identityPrompt, bank + extra);
  const workspace = await loadWorkspaceFixture(
    bankWorkspaceDeclaration(Buffer.from(bank + extra), "happy")!,
    packet,
  );
  const definition = workspaceHookDefinition();
  const record = { key: "offline-key", trustedHash: "offline-review" };
  const review = Buffer.from(JSON.stringify(record));
  const binary = Buffer.from("inert double");
  const config = Buffer.from("{}");
  const checks: HookCheck[] = [];
  const registrations = [
    { definition, review: record, trusted: true, synchronous: true },
  ];
  const factory = await prepareHookStage({
    inputs: {
      sourceRoot: packet,
      profile: {
        platform,
        definition,
        definitionSha256: digest(Buffer.from(definition)),
        binarySha256: digest(binary),
        reviewSha256: digest(review),
        review: record,
      },
      copyBytes: () => ({ binary, config, review }),
      assertSeparate() {},
    },
    executable: offlineHookExecutable,
    adapter: createOfflineHookAdapter((check) => {
      checks.push(check);
      return { ...check, contained: true, registrations };
    }),
  });
  let time = 0;
  const slots: string[] = [];
  const f = lane(
    t,
    "codex",
    {
      workspace,
      workspaceHookFactory: factory,
      hostRepoRoot: packet,
      env: { [windowsCodexWorkspaceOptInEnv]: "1" },
      executable: offlineHookExecutable,
      acquireProviderSlot: async () => {
        slots.push("acquire");
        time += 10000;
        return () => {
          slots.push("release");
        };
      },
    },
    tempDir(t),
    reader,
  );
  const path = join(f.dir, "codex.workspace.hooks.json");
  const parent = new AbortController();
  const run = (transport: Transport, timeout = 0n) =>
    within(parent.signal, f.selection, packet, identityPrompt, timeout, {
      platform,
      staging: plainStaging,
      transport,
      now: () => time,
    });
  return {
    ...f,
    packet,
    checks,
    registrations,
    run,
    slots,
    parent,
    path,
    advance: (ms: number) => {
      time += ms;
    },
    summary: () => JSON.parse(readFileSync(path, "utf8")),
  };
}

function context(req: ProviderRequest): HookBridgeContext {
  assert.ok(req.workspaceHooks && req.workspaceHooks !== true);
  return JSON.parse(
    readFileSync(join(dirname(req.workspaceHooks.home), "turn.json"), "utf8"),
  );
}

function assertFailedAttempt(f: Awaited<ReturnType<typeof fixture>>) {
  assert.equal(f.published.length, 0);
  assert.deepEqual(f.slots, ["acquire", "release"]);
  assert.ok(f.checks.every((c) => !existsSync(c.home)));
}

function afterPrivateRelease(
  f: Awaited<ReturnType<typeof fixture>>,
  action: () => void,
) {
  const factory = f.selection.workspaceHookFactory!;
  f.selection.workspaceHookFactory = {
    ...factory,
    async stage(ws) {
      const stage = await factory.stage(ws);
      return {
        ...stage,
        async release() {
          await stage.release();
          action();
        },
      };
    },
  };
}

const unreadableCard = cardBody("codex", {
  scores: {
    routing_accuracy: 0,
    workflow_completeness: 0,
    reference_utilization: 0,
    output_quality: 0,
    boundary_discipline: 0,
    pressure_resilience: 0,
  },
  evidence: "Could not read _eval/subject-response.txt; evidence unavailable.",
  highest_risk: "Evidence was unreadable.",
  recommendation: "stop",
});

test("a healthy empty invocation grades normally, preserves retry warnings and removes private state before both graders", async (t) => {
  const f = await fixture(t);
  let turn: HookBridgeContext;
  const { transport, requests } = fake((req, i) => {
    if (i === 0) {
      turn = context(req);
      buildArgv(req, "win32", req.packetDir);
      assert.equal(turn.deadlineMs, 0);
      assert.equal(turn.repoDir, req.workingDirectory);
      assert.ok(req.workspaceEphemeralDenyReadPaths?.includes(turn.privateDir));
      assert.ok(!req.workspaceEphemeralDenyReadPaths?.includes(f.packet));
      for (const path of req.workspaceEphemeralDenyReadPaths ?? [])
        assert.ok(
          turn.sandbox.args.some((arg) =>
            arg.includes(JSON.stringify(path) + '="none"'),
          ),
          path,
        );
      for (const path of [f.packet, f.dir, req.packetDir])
        assert.ok(
          !turn.sandbox.args.some((arg) =>
            arg.includes(JSON.stringify(path) + '="none"'),
          ),
          path,
        );
      return { text: "subject response" };
    }
    assert.equal(req.workspaceHooks, undefined);
    assert.equal(req.workspaceExecution, undefined);
    assert.equal(req.extraEnv, undefined);
    assert.equal(existsSync(dirname(turn.repoDir)), false);
    assert.deepEqual(f.summary(), {
      version: 1,
      status: "unobserved",
      events: [],
    });
    return { text: i === 1 ? unreadableCard : cardBody("codex") };
  });
  const result = await f.run(transport);
  assert.equal(result.err, null);
  assert.deepEqual(
    f.checks.map((c) => c.phase),
    ["probe", "turn", "launch"],
  );
  assert.equal(requests.length, 3);
  assert.equal(f.published.length, 1);
  assert.deepEqual(result.warnings.slice(-2), [
    "grader: retried once after unreadable-evidence all-zero scorecard",
    "No PreToolUse invocation observed",
  ]);
  assert.deepEqual(f.slots, ["acquire", "release"]);
});

const twoTurns =
  "\nTurn 1:\n\n```text\nFirst.\n```\n\nTurn 2:\n\n```text\nSecond.\n```\n";

test("discovery drift on turn two suppresses further launches and preserves the earlier denial", async (t) => {
  const f = await fixture(t, twoTurns, "darwin");
  const { transport, requests } = fake(() => ({ text: "first response" }));
  const result = await f.run(async (req) => {
    const response = await transport(req);
    buildArgv(req, "darwin", req.packetDir);
    const turn = context(req);
    await settleHookEvent(
      turn.journal,
      reserveHookEvent(turn.journal, turn.turn),
      "deny",
    );
    f.registrations.length = 0;
    return response;
  });
  assert.equal(kindOf(result.err), FailureKind.Process);
  assert.deepEqual(
    f.checks.map((c) => c.phase),
    ["probe", "turn", "launch", "turn"],
  );
  assert.equal(requests.length, 1);
  assert.deepEqual(f.summary(), {
    version: 1,
    status: "error",
    events: [{ turn: 1, sequence: 1, outcome: "deny" }],
  });
  assertFailedAttempt(f);
});

const twoCases =
  "\n### One\n\n```text\nFirst.\n```\n\n### Two\n\n```text\nSecond.\n```\n";

test("each case session continues the attempt-wide hook turn numbering", async (t) => {
  const f = await fixture(t, twoCases);
  const turns: number[] = [];
  const { transport } = fake((req, i) => {
    if (i < 2) {
      turns.push(context(req).turn);
      return { text: "subject response" };
    }
    return { text: cardBody("codex") };
  });
  const result = await f.run(transport);
  assert.equal(result.err, null, result.err?.message);
  assert.deepEqual(turns, [1, 2]);
});

test("bridge loss aborts only the running subject and waits for managed exit before publishing", async (t) => {
  const f = await fixture(t);
  const { transport, requests } = fake(() => ({
    errors: [new Error("managed cancellation")],
    cancelled: true,
  }));
  let aborted = false;
  t.mock.timers.enable({ apis: ["setInterval"] });
  const result = await f.run(async (req) => {
    const turn = context(req);
    faultHookJournal(turn.journal);
    t.mock.timers.tick(1000);
    aborted = !!req.signal?.aborted;
    await Promise.resolve();
    assert.equal(existsSync(f.path), false);
    assert.ok(existsSync(turn.privateDir));
    return transport(req);
  });
  assert.ok(aborted, "the child must receive the bridge abort");
  assert.equal(f.parent.signal.aborted, false);
  assert.equal(kindOf(result.err), FailureKind.Process);
  assert.deepEqual(f.summary(), { version: 1, status: "error", events: [] });
  assert.equal(requests.length, 1);
  assertFailedAttempt(f);
});

test("a conflicting evidence file fails with I/O before grading and is never replaced", async (t) => {
  const f = await fixture(t);
  writeFileSync(f.path, "prior");
  const { transport, requests } = fake(() => ({ text: "subject response" }));
  const result = await f.run(transport);
  assert.equal(kindOf(result.err), FailureKind.IO);
  assert.equal(requests.length, 1);
  assert.equal(readFileSync(f.path, "utf8"), "prior");
  assertFailedAttempt(f);
});

test("a synthetic post-slot deadline is shared with the bridge and beats a simultaneous failed evidence write", async (t) => {
  const f = await fixture(t);
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  let deadline: number | undefined;
  const { transport, requests } = fake((req) => {
    deadline = context(req).deadlineMs;
    f.advance(500);
    writeFileSync(f.path, "prior");
    return { errors: [new Error("subject failed at deadline")] };
  });
  const result = await f.run(transport, 500_000_000n);
  assert.equal(deadline, now + 500);
  assert.equal(requests[0]?.timeoutMs, 500);
  assert.equal(kindOf(result.err), FailureKind.Timeout);
  assert.equal(requests.length, 1);
  assert.equal(readFileSync(f.path, "utf8"), "prior");
  assertFailedAttempt(f);
});

test("parent cancellation keeps priority over a bridge fault and reports a cleanup warning on failure", async (t) => {
  const f = await fixture(t);
  afterPrivateRelease(f, () => {
    throw new Error("private path");
  });
  const { transport, requests } = fake((req) => {
    faultHookJournal(context(req).journal);
    f.parent.abort();
    return { errors: [new Error("child stopped")], cancelled: true };
  });
  const result = await f.run(transport);
  assert.equal(kindOf(result.err), FailureKind.Cancelled);
  assert.deepEqual(result.warnings, ["workspace hook cleanup failed"]);
  assert.deepEqual(f.summary(), { version: 1, status: "error", events: [] });
  assert.equal(requests.length, 1);
  assertFailedAttempt(f);
});

test("parent cancellation during settlement wins even when publication failed", async (t) => {
  const f = await fixture(t);
  afterPrivateRelease(f, () => f.parent.abort());
  writeFileSync(f.path, "prior");
  const { transport, requests } = fake(() => ({ text: "subject response" }));
  const result = await f.run(transport);
  assert.equal(kindOf(result.err), FailureKind.Cancelled);
  assert.equal(readFileSync(f.path, "utf8"), "prior");
  assert.equal(requests.length, 1);
  assertFailedAttempt(f);
});

test("an altered fixture between turns invalidates the attempt even if discovery remains healthy", async (t) => {
  const f = await fixture(t, twoTurns);
  const { transport, requests } = fake(() => {
    delete f.selection.workspace!.spec.hooks;
    return { text: "first response" };
  });
  const result = await f.run(transport);
  assert.equal(requests.length, 1, result.err?.message);
  assert.match(result.err?.message ?? "", /workspace hooks differ/);
  assert.deepEqual(f.summary(), { version: 1, status: "error", events: [] });
  assertFailedAttempt(f);
});

for (const [timing, graders] of [
  ["during the final subject", 0],
  ["before the first grader", 0],
  ["during a retryable grader", 1],
  ["during a successful grader", 1],
] as const) {
  test(`declaration drift ${timing} stops further calls and prevents a grade`, async (t) => {
    const f = await fixture(t);
    const dropHooks = () => {
      delete f.selection.workspace!.spec.hooks;
    };
    let settled: Buffer | undefined;
    afterPrivateRelease(f, () => {
      settled = readFileSync(f.path);
      if (timing === "before the first grader") dropHooks();
    });
    const { transport, requests } = fake((_, i) => {
      if (i === 0) return { text: "subject response" };
      if (i === 1 && timing === "during a retryable grader") {
        dropHooks();
        return { text: unreadableCard };
      }
      if (i === 1 && timing === "during a successful grader") dropHooks();
      return { text: cardBody("codex") };
    });
    const result = await f.run(async (req) => {
      if (!requests.length) {
        buildArgv(req, "win32", req.packetDir);
        const turn = context(req);
        await settleHookEvent(
          turn.journal,
          reserveHookEvent(turn.journal, turn.turn),
          "deny",
        );
        if (timing === "during the final subject") dropHooks();
      }
      return transport(req);
    });
    assert.equal(requests.length, 1 + graders);
    for (const req of requests.slice(1)) {
      assert.equal(req.workspaceHooks, undefined);
      assert.equal(req.workspaceExecution, undefined);
      assert.equal(req.extraEnv, undefined);
    }
    assertFailedAttempt(f);
    assert.match(result.err?.message ?? "", /workspace hooks differ/);
    assert.equal(existsSync(requests[0]!.workingDirectory!), false);
    assert.deepEqual(readFileSync(f.path), settled);
    assert.deepEqual(f.summary(), {
      version: 1,
      status: timing === "during the final subject" ? "error" : "observed",
      events: [{ turn: 1, sequence: 1, outcome: "deny" }],
    });
  });
}

test("a failed reader turn denies access to packet, prompt and reader state on POSIX and keeps Windows elevated denials ephemeral", async (t) => {
  for (const platform of ["darwin", "win32"] as const) {
    const f = await fixture(t, twoTurns, platform, true);
    let denials = "";
    let privateDir = "";
    const { transport, requests } = fake((req) => {
      const turn = context(req);
      denials = turn.sandbox.args.join(" ");
      privateDir = turn.privateDir;
      return { errors: [new Error("provider failed")], exitCode: 1 };
    });
    const result = await f.run(transport);
    assert.equal(kindOf(result.err), FailureKind.Process);
    assert.match(result.err!.message, /provider failed/);
    assert.equal(requests.length, 1);
    const req = requests[0]!;
    assert.ok(req.reader);
    assert.ok(denials.includes(JSON.stringify(privateDir) + '="none"'));
    for (const path of [
      f.packet,
      req.packetDir,
      req.promptFile,
      req.reader.log.path,
      req.reader.mcpConfig.path,
    ])
      assert.equal(
        denials.includes(JSON.stringify(path) + '="none"'),
        platform === "darwin",
        `${platform}: ${path}`,
      );
    assert.deepEqual(f.summary(), { version: 1, status: "error", events: [] });
    assertFailedAttempt(f);
  }
});

test("an ordinary fixture that gains hooks between turns never reaches the second subject or grader", async (t) => {
  const ordinary = "## happy\nWorkspace:\n- **fixture:** `empty`\n" + twoTurns;
  const packet = sourcePacket(tempDir(t), identityPrompt, ordinary);
  const workspace = await loadWorkspaceFixture(
    bankWorkspaceDeclaration(Buffer.from(ordinary), "happy")!,
    packet,
  );
  let releases = 0;
  const { selection, published } = lane(t, "codex", {
    workspace,
    env: { [windowsCodexWorkspaceOptInEnv]: "1" },
    acquireProviderSlot: async () => () => {
      releases++;
    },
  });
  const { transport, requests } = fake(() => {
    workspace.spec.hooks = "agentics-pre-tool";
    return { text: "subject response" };
  });
  const result = await within(
    new AbortController().signal,
    selection,
    packet,
    identityPrompt,
    0n,
    { platform: "win32", staging: plainStaging, transport },
  );
  assert.equal(requests.length, 1, result.err?.message);
  assert.match(result.err?.message ?? "", /workspace hooks differ/);
  assert.equal(published.length, 0);
  assert.equal(releases, 1);
  assert.equal(existsSync(requests[0]!.workingDirectory!), false);
});
