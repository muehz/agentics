import assert from "node:assert/strict";
import {
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createSandbox, type Sandbox } from "../../compare/fixture.ts";
import { recordedPidCensus } from "../../compare/provider/census.ts";
import { writeRunPacket } from "../../compare/provider/fixture.ts";
import type { Invocation } from "../../compare/provider/responders.ts";
import {
  shimServices,
  type ShimServicesOptions,
} from "../../compare/provider/shim-services.ts";
import respond from "../../compare/queue/responder.ts";
import type { ScenarioService } from "../../compare/scenario.ts";
import { encodeVendorOutput } from "../../compare/shims/vendor-output.ts";
import { readShimRecords } from "../../compare/shims/records.ts";
import { ownerUnavailable } from "../../compare/testing/owner.ts";
import {
  canonicalTmpdir,
  leftInPrivateTmpdir,
} from "../../compare/testing/tmp.ts";
import { lookPath } from "../../process/resolve.ts";
import {
  ProviderTransportError,
  type ProviderRequest,
  type ProviderResult,
} from "../../provider/types.ts";
import { probeAnswerOk, probePrompt } from "../../queue/probe.ts";
import { probeQueueProvider, type ProbeDependencies } from "./queue.ts";

const windows = process.platform === "win32";
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const responder = fileURLToPath(
  new URL("../../compare/queue/responder.ts", import.meta.url),
);
const cleanup = 1_000_000_000n;
const probeTimeoutNs = 10_000_000_000n;

const home = mkdtempSync(join(canonicalTmpdir(), "agentics-queue-probe-test-"));
const sandboxes: Sandbox[] = [];
let serial = 0;
after(() => {
  for (const sandbox of sandboxes) sandbox.dispose();
  rmSync(home, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
});

function fresh(name: string): string {
  const dir = join(home, `${name}-${serial++}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

// ---------------------------------------------------------------------------
// The responder, called the way the shim calls it.

const bank = `# demo scenario bank

## happy

\`\`\`text
Happy request.
\`\`\`

Assertions:

- **D-H01:** Does the first thing.
`;

function files(dir: string, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(dir, entry.name), prefix + entry.name + "/")
      : [prefix + entry.name],
  );
}

function packet(): { dir: string; stdin: string } {
  const box = createSandbox();
  sandboxes.push(box);
  box.write(".github/evals/skills/demo.md", bank);
  const dir = writeRunPacket(box, { skill: "demo", scenario: "happy" });
  return { dir, stdin: readFileSync(join(dir, "prompt.md"), "utf8") };
}

function call(
  stdin: string,
  mode: string | undefined,
  extra: Partial<Invocation> = {},
  state?: string,
): Invocation {
  return {
    lane: "claude",
    argv: ["-p", "--model", "m"],
    cwd: home,
    cwdFiles: [],
    stdin,
    pid: 1,
    callIndex: 0,
    ...extra,
    env: {
      ...(mode === undefined ? {} : { AGENTICS_EVAL_SHIM_MODE: mode }),
      ...(state === undefined ? {} : { AGENTICS_EVAL_RESPONDER_DIR: state }),
      ...extra.env,
    },
  };
}

function cycleCall(
  mode: string | undefined,
  state?: string,
  extra: Partial<Invocation> = {},
): Invocation {
  const { dir, stdin } = packet();
  return call(stdin, mode, { cwd: dir, cwdFiles: files(dir), ...extra }, state);
}

function isCard(text: string | undefined): boolean {
  if (text === undefined) return false;
  const card = JSON.parse(text) as { scores?: Record<string, number> };
  return Object.values(card.scores ?? {}).every((score) => score === 5);
}

describe("queue responder", () => {
  test("answers the probe prompt by mode", () => {
    const state = fresh("state");
    const probe = (mode: string | undefined) =>
      respond(call(probePrompt, mode, {}, state));
    assert.deepEqual(probe(undefined), { text: "ok" });
    assert.deepEqual(probe(""), { text: "ok" });
    assert.deepEqual(probe("ok"), { text: "ok" });
    assert.deepEqual(probe("probe-ok-dot"), { text: "OK." });
    assert.deepEqual(probe("probe-no"), { text: "no" });
    assert.deepEqual(probe("probe-exit3"), {
      exit: 3,
      stderr: "provider failed\n",
    });
    assert.deepEqual(probe("probe-hang"), { delayMs: 600000 });
    assert.deepEqual(probe("bad-card"), { text: "ok" });
    assert.deepEqual(probe("fail-first-transport"), { text: "ok" });
    assert.ok(probeAnswerOk("OK."));
    assert.deepEqual(readdirSync(state), [], "a probe prompt writes no marker");
  });

  test("negative: a lane entry wins over the default", () => {
    const state = fresh("state");
    const answer = (lane: string) =>
      respond(call(probePrompt, "claude=probe-no,codex=ok", { lane }, state))
        .text;
    assert.equal(answer("claude"), "no");
    assert.equal(answer("codex"), "ok");
    assert.equal(
      respond(call(probePrompt, "probe-no,claude=ok", {}, state)).text,
      "ok",
    );
    assert.equal(
      respond(call(probePrompt, "probe-no,claude=ok", { lane: "codex" }, state))
        .text,
      "no",
    );
  });

  test("negative: a bad setting fails the call", () => {
    assert.throws(
      () => respond(call(probePrompt, "nope")),
      new Error('responder: AGENTICS_EVAL_SHIM_MODE: unknown mode "nope"'),
    );
    assert.throws(
      () => respond(call(probePrompt, "ok,ok")),
      new Error(
        "responder: AGENTICS_EVAL_SHIM_MODE: mode is given twice for every lane",
      ),
    );
    assert.throws(
      () => respond(call(probePrompt, "codex=ok")),
      new Error("responder: AGENTICS_EVAL_SHIM_MODE: no mode for lane claude"),
    );
  });

  test("probe modes leave cycle prompts to the ok card", () => {
    for (const mode of [
      "probe-no",
      "probe-exit3",
      "probe-hang",
      "probe-ok-dot",
    ])
      assert.ok(isCard(respond(cycleCall(mode)).text), mode);
  });

  test("bad-card answers a cycle prompt with a score outside the scale", () => {
    const result = respond(cycleCall("bad-card"));
    const card = JSON.parse(result.text!) as { scores: Record<string, number> };
    assert.ok(Object.values(card.scores).includes(9));
  });

  test("fail-first-transport fails the first cycle call only", () => {
    const state = fresh("state");
    const { dir, stdin } = packet();
    const next = () =>
      respond(
        call(
          stdin,
          "fail-first-transport",
          { cwd: dir, cwdFiles: files(dir) },
          state,
        ),
      );
    assert.deepEqual(next(), { stdout: "not a provider envelope\n" });
    assert.ok(existsSync(join(state, "queue-first-transport")));
    assert.ok(isCard(next().text), "the second call is a card");
    assert.ok(isCard(next().text), "and so is every later call");
  });

  test("negative: fail-first-transport needs its state directory", () => {
    const { dir, stdin } = packet();
    assert.throws(
      () =>
        respond(
          call(stdin, "fail-first-transport", {
            cwd: dir,
            cwdFiles: files(dir),
          }),
        ),
      new Error("responder: AGENTICS_EVAL_RESPONDER_DIR is not set"),
    );
    const missing = join(home, "absent");
    assert.throws(
      () =>
        respond(
          call(
            stdin,
            "fail-first-transport",
            { cwd: dir, cwdFiles: [] },
            missing,
          ),
        ),
      /^Error: responder: ENOENT|^Error: responder: .*ENOENT/,
    );
  });
});

// ---------------------------------------------------------------------------
// The probe over an injected launcher.

// A directory holding an executable named like the lane, so lookup succeeds
// and nothing real can be reached.
function executableEnv(): {
  env: NodeJS.ProcessEnv;
  cwd: string;
  path: string;
} {
  const bin = fresh("bin");
  const name = windows ? "claude.exe" : "claude";
  const path = join(bin, name);
  writeFileSync(path, "");
  chmodSync(path, 0o755);
  const env: NodeJS.ProcessEnv = { PATH: bin };
  if (windows) env.PATHEXT = ".EXE;.CMD";
  return { env, cwd: fresh("cwd"), path };
}

interface Fake {
  stdout?: string;
  stderr?: string;
  errors?: Error[] | ((request: ProviderRequest) => Error[]);
  failure?: ProviderResult["failure"];
  reject?: Error;
}

interface Seen {
  request: ProviderRequest;
  work: string[];
  prompt: string;
  directory: string;
  modes: Record<string, number>;
}

function fake(spec: Fake, seen: Seen[] = []) {
  return async (request: ProviderRequest): Promise<ProviderResult> => {
    seen.push({
      request,
      work: readdirSync(request.packetDir),
      prompt: readFileSync(request.promptFile, "utf8"),
      directory: join(request.packetDir, ".."),
      modes: {
        work: statSync(request.packetDir).mode & 0o777,
        stdout: fstatSync(request.stdout.fd).mode & 0o777,
        stderr: fstatSync(request.stderr.fd).mode & 0o777,
        prompt: statSync(request.promptFile).mode & 0o777,
      },
    });
    if (spec.stdout !== undefined) writeSync(request.stdout.fd, spec.stdout);
    if (spec.stderr !== undefined) writeSync(request.stderr.fd, spec.stderr);
    closeSync(request.stdout.fd);
    closeSync(request.stderr.fd);
    if (spec.reject) throw spec.reject;
    const errors =
      typeof spec.errors === "function"
        ? spec.errors(request)
        : (spec.errors ?? []);
    return {
      stdoutPath: request.stdout.path,
      stderrPath: request.stderr.path,
      exitCode: null,
      ...(spec.failure === undefined ? {} : { failure: spec.failure }),
      cancelled: false,
      durationMs: 0,
      redactions: [],
      errors,
    };
  };
}

const claude = { name: "claude", model: "m" };
const envelope = (text: string) =>
  encodeVendorOutput("claude", text, []).toString("utf8");

async function probeWith(
  spec: Fake,
  overrides: {
    signal?: AbortSignal;
    timeout?: bigint;
    seen?: Seen[];
    deps?: Partial<ProbeDependencies>;
  } = {},
) {
  const { env, cwd } = executableEnv();
  return probeQueueProvider(
    overrides.signal ?? new AbortController().signal,
    claude,
    overrides.timeout ?? probeTimeoutNs,
    {
      env,
      cwd,
      cleanupTimeout: cleanup,
      transport: fake(spec, overrides.seen),
      ...overrides.deps,
    },
  );
}

describe("probeQueueProvider with an injected launcher", () => {
  test("answers with the trimmed final text and the stream tail", async () => {
    const seen: Seen[] = [];
    const outcome = await probeWith(
      { stdout: envelope("  ok \n"), stderr: "first\n\nsecond line  \n" },
      { seen },
    );
    assert.equal(outcome.error, null);
    assert.equal(outcome.answer, "ok");
    assert.equal(
      outcome.tail,
      `  ${envelope("  ok \n")}\n  first\n  second line`,
    );
  });

  test("hands the launcher an empty packet and the prompt in a file", async () => {
    const seen: Seen[] = [];
    const { env, cwd, path } = executableEnv();
    const controller = new AbortController();
    await probeQueueProvider(controller.signal, claude, probeTimeoutNs, {
      env,
      cwd,
      cleanupTimeout: cleanup,
      transport: fake({ stdout: envelope("ok") }, seen),
    });
    assert.equal(seen.length, 1);
    const { request, work, prompt, directory } = seen[0]!;
    assert.deepEqual(work, [], "the staged packet stays empty");
    assert.equal(prompt, "Reply with the single word ok.");
    assert.equal(request.lane, "claude");
    assert.equal(request.model, "m");
    assert.equal(request.timeoutMs, 10_000);
    assert.equal(request.signal, controller.signal);
    assert.equal(request.executable, path);
    assert.equal(request.env, env);
    assert.equal(request.cleanupTimeoutMs, 1000);
    assert.equal(request.stdout.path, join(directory, "stdout"));
    assert.equal(request.stderr.path, join(directory, "stderr"));
    assert.ok(!request.jsonSchema, "no schema is pinned");
  });

  test("accepts OK. as the login answer", async () => {
    const outcome = await probeWith({ stdout: envelope("OK.") });
    assert.equal(outcome.answer, "OK.");
    assert.ok(probeAnswerOk(outcome.answer));
  });

  test("negative: the probe directory is removed", async () => {
    const left = await leftInPrivateTmpdir(
      "agentics-evals-probe-",
      async () => {
        const outcome = await probeWith({ stdout: envelope("ok") });
        assert.equal(outcome.error, null);
      },
    );
    assert.deepEqual(left, [], "probe directory still present");
    const failed = await leftInPrivateTmpdir(
      "agentics-evals-probe-",
      async () => {
        const outcome = await probeWith({
          stdout: "x\n",
          errors: [new Error("boom")],
        });
        assert.equal(outcome.error?.message, "boom");
      },
    );
    assert.deepEqual(failed, [], "probe directory still present");
    const rejected = await leftInPrivateTmpdir(
      "agentics-evals-probe-",
      async () => {
        await probeWith({ reject: new Error("launcher rejected") });
      },
    );
    assert.deepEqual(rejected, [], "probe directory still present");
  });

  test("negative: the tail is read before the directory goes away", async () => {
    const outcome = await probeWith({
      stdout: "partial output\n",
      stderr: "bad thing\n",
      errors: [new Error("boom")],
    });
    assert.equal(outcome.tail, "  partial output\n  bad thing");
    assert.notEqual(outcome.tail, "  (no output)");
  });

  // oracle: TestQueueProbeMissingExecutable
  test("negative: a missing executable has no tail and leaves no directory", async () => {
    const { env, cwd } = executableEnv();
    assert.throws(() =>
      lookPath("codex", { env, platform: process.platform, cwd }),
    );
    const left = await leftInPrivateTmpdir(
      "agentics-evals-probe-",
      async () => {
        const outcome = await probeQueueProvider(
          new AbortController().signal,
          { name: "codex", model: "m" },
          probeTimeoutNs,
          { env, cwd, cleanupTimeout: cleanup },
        );
        const list = windows ? "%PATH%" : "$PATH";
        assert.equal(outcome.answer, "");
        assert.equal(outcome.tail, "");
        assert.equal(
          outcome.error?.message,
          `find codex executable: exec: "codex": executable file not found in ${list}`,
        );
      },
    );
    assert.deepEqual(left, []);
  });

  // oracle: TestQueueProbeTransportTimeout
  test("negative: a deadline of the probe reports the timeout", async () => {
    const outcome = await probeWith({
      errors: [
        new Error("context deadline exceeded\nmanaged command wait failed"),
      ],
      failure: "timeout",
    });
    assert.equal(
      outcome.error?.message,
      "timed out after 10s: context deadline exceeded\nmanaged command wait failed",
    );
    const long = await probeWith(
      { errors: [new Error("context deadline exceeded")], failure: "timeout" },
      { timeout: 120_000_000_000n },
    );
    assert.equal(
      long.error?.message,
      "timed out after 2m0s: context deadline exceeded",
    );
  });

  // oracle: TestQueueProbeProviderExitShowsTail
  test("negative: a provider exit reports its code only", async () => {
    for (const code of [3, -1]) {
      const outcome = await probeWith({
        stderr: "provider failed\n",
        errors: (request) => [
          new Error(
            `exit code ${code} (stderr: ${request.stderr.path}): managed command wait failed\nexit status ${code}`,
          ),
        ],
        failure: "process",
      });
      assert.equal(outcome.error?.message, `exit code ${code}`);
      assert.equal(outcome.tail, "  provider failed");
    }
  });

  test("an exit label naming another stderr file is not the probe's own", async () => {
    const text = "exit code 3 (stderr: /elsewhere/stderr): wait failed";
    const outcome = await probeWith({ errors: [new Error(text)] });
    assert.equal(outcome.error?.message, text);
  });

  test("negative: an aborted run reports the underlying error untouched", async () => {
    const controller = new AbortController();
    controller.abort();
    const timeout = await probeWith(
      {
        errors: [new Error("context canceled\nmanaged command wait failed")],
        failure: "timeout",
      },
      { signal: controller.signal },
    );
    assert.equal(
      timeout.error?.message,
      "context canceled\nmanaged command wait failed",
    );
    const exit = await probeWith(
      {
        errors: (request) => [
          new Error(
            `exit code 1 (stderr: ${request.stderr.path}): wait failed`,
          ),
        ],
      },
      { signal: controller.signal },
    );
    assert.match(
      exit.error!.message,
      /^exit code 1 \(stderr: .*\): wait failed$/,
    );
  });

  test("other errors pass through, several joined one per line", async () => {
    const one = await probeWith({ errors: [new Error("one")] });
    assert.equal(one.error?.message, "one");
    const two = await probeWith({
      errors: [new Error("first"), new Error("second")],
    });
    assert.equal(two.error?.message, "first\nsecond");
    const rejected = await probeWith({
      stdout: "line\n",
      reject: new Error("launcher rejected"),
    });
    assert.equal(rejected.error?.message, "launcher rejected");
    assert.equal(rejected.tail, "  line");
    assert.equal(rejected.answer, "");
  });

  // oracle: TestQueueProbeUnreadableOutput
  test("an unreadable provider answer is an error with its tail", async () => {
    const outcome = await probeWith({ stdout: "not a provider envelope\n" });
    assert.equal(outcome.answer, "");
    assert.match(outcome.error!.message, /^invalid claude output: /);
    assert.equal(outcome.tail, "  not a provider envelope");
  });

  for (const [label, stdout] of [
    [
      "unwrapped stream",
      `{"type":"system","subtype":"init"}\n${envelope("ok")}\n`,
    ],
    [
      "wrapped stream",
      [
        '{"type":"command_lifecycle","state":"queued"}',
        '{"type":"command_lifecycle","state":"started"}',
        '{"type":"system","subtype":"init"}',
        envelope("ok"),
        '{"type":"command_lifecycle","state":"completed"}',
      ].join("\n") + "\n",
    ],
  ] as const) {
    test(`negative: Claude probe is JSON-only and rejects ${label}`, async () => {
      const outcome = await probeWith({ stdout });
      assert.equal(outcome.answer, "");
      assert.ok(outcome.error instanceof ProviderTransportError);
      assert.equal(
        outcome.error.message,
        "invalid claude output: expected one result document",
      );
    });
  }
});

describe("probeQueueProvider private state and inputs", () => {
  test("negative: the tail escapes control characters", async () => {
    const outcome = await probeWith({
      stderr: "tab\there \u001b[31mred\n",
    });
    assert.equal(outcome.tail, "  tab\\there \\x1b[31mred");
  });

  test("negative: the answer is trimmed as Go trims it", async () => {
    const trimmed = await probeWith({
      stdout: envelope("\u0085ok\u0085"),
    });
    assert.equal(trimmed.answer, "ok");
    const kept = await probeWith({
      stdout: envelope("\ufeffok\ufeff"),
    });
    assert.equal(kept.answer, "\ufeffok\ufeff");
  });

  test("negative: a missing temporary directory is a mkdir error without a tail", async () => {
    const parent = join(home, "no-such-parent");
    const prefix = join(parent, "agentics-evals-probe-");
    const outcome = await probeWith(
      {},
      { deps: { tempRoot: async () => parent } },
    );
    const reason = windows
      ? "The system cannot find the path specified."
      : "no such file or directory";
    assert.equal(outcome.answer, "");
    assert.equal(outcome.tail, "");
    assert.equal(outcome.error?.message, `mkdir ${prefix}: ${reason}`);
  });

  test("negative: a temporary directory lookup that fails is returned, not thrown", async () => {
    const outcome = await probeWith(
      {},
      {
        deps: {
          tempRoot: async () => {
            throw new Error("no temporary directory");
          },
        },
      },
    );
    assert.equal(outcome.answer, "");
    assert.equal(outcome.tail, "");
    assert.equal(outcome.error?.message, "no temporary directory");
  });

  test("negative: lookup resolves a relative name against the supplied directory", async () => {
    const cwd = fresh("lookup-cwd");
    const name = windows ? "tool.exe" : "tool";
    writeFileSync(join(cwd, name), "");
    chmodSync(join(cwd, name), 0o755);
    const env: NodeJS.ProcessEnv = { PATH: fresh("empty-bin") };
    if (windows) env.PATHEXT = ".EXE;.CMD";
    const outcome = await probeQueueProvider(
      new AbortController().signal,
      { name: "./tool", model: "m" },
      probeTimeoutNs,
      {
        env,
        cwd,
        cleanupTimeout: cleanup,
        transport: fake({ reject: new Error("stopped after lookup") }),
      },
    );
    assert.equal(outcome.error?.message, "stopped after lookup");
  });

  test(
    "negative: the probe files are private",
    { skip: windows && "POSIX modes" },
    async () => {
      const seen: Seen[] = [];
      await probeWith({ stdout: envelope("ok") }, { seen });
      assert.deepEqual(seen[0]!.modes, {
        work: 0o700,
        stdout: 0o600,
        stderr: 0o600,
        prompt: 0o600,
      });
    },
  );
});

// ---------------------------------------------------------------------------
// The probe through real provider launches, one per case.

const launching = {
  timeout: 300_000 + 180_000,
  skip:
    ownerUnavailable ||
    (windows &&
      !process.env.AGENTICS_EVALS_SLOW &&
      "one provider launch takes about a minute on Windows (AGENTICS_EVALS_SLOW=1)"),
};

type Identity = { pid: number; creationTime: string | number | bigint };

async function liveRecorded(pids: number[]): Promise<Identity[]> {
  if (!pids.length) return [];
  const census = await recordedPidCensus([...new Set(pids)], {
    scope: "queue-probe-test",
    deadlineMs: performance.now() + 30000,
  });
  // An incomplete census would read as nothing live.
  if (!census.complete)
    throw new Error(
      `recorded pid census incomplete: ${census.errors.join("; ")}`,
    );
  return census.members
    .filter((member) => member.state === "live")
    .map(({ pid, creationTime }) => ({ pid, creationTime }));
}

/**
 * Runs `body` with shims on the PATH of the service environment, then checks
 * that no recorded process survived: the service's own observation, its
 * cooperative release, and a final census of the recorded pids, which kills
 * by pid any that is still the same process.
 */
async function withShims(
  options: ShimServicesOptions,
  body: (service: ScenarioService, recordDir: string) => Promise<void>,
): Promise<void> {
  const box = createSandbox();
  sandboxes.push(box);
  const service = await shimServices({ responder, ...options })({
    sandbox: box,
    repoRoot,
  });
  const recordDir = service.env!.AGENTICS_EVAL_SHIM_DIR!;
  let failure: unknown = null;
  try {
    await body(service, recordDir);
  } catch (error) {
    failure = error;
  }
  const observed = await service.observeSurvivors!(
    service.observationDeadlineMs!,
  );
  let pids: number[] = [];
  try {
    pids = readShimRecords(recordDir).map(({ value }) => value.pid);
  } catch {
    // No call recorded anything, so nothing can be bound.
  }
  let censusFailure: unknown = null;
  let left: Identity[] = [];
  try {
    left = await liveRecorded(pids);
  } catch (error) {
    censusFailure = error;
  }
  await service.finish();
  try {
    for (let i = 0; i < 5 && left.length; i++) {
      const live = await liveRecorded(left.map(({ pid }) => pid));
      left = left.filter((identity) =>
        live.some(
          (member) =>
            member.pid === identity.pid &&
            member.creationTime === identity.creationTime,
        ),
      );
      if (left.length) await delay(200);
    }
  } catch (error) {
    censusFailure ??= error;
  }
  for (const { pid } of left)
    try {
      process.kill(pid);
    } catch {
      // It ended between the census and the signal.
    }
  if (failure) throw failure;
  if (censusFailure) throw censusFailure;
  assert.deepEqual(observed.survivors, [], "a recorded process survived");
  assert.deepEqual(observed.problems, []);
  assert.deepEqual(observed.observationErrors, []);
  assert.deepEqual(left, [], "a recorded process outlived the release");
}

function probeThrough(
  service: ScenarioService,
  timeout: bigint,
): Promise<Awaited<ReturnType<typeof probeQueueProvider>>> {
  return probeQueueProvider(new AbortController().signal, claude, timeout, {
    env: service.env!,
    cwd: fresh("cwd"),
    cleanupTimeout: cleanup,
  });
}

describe("probeQueueProvider through the provider launcher", () => {
  test("answers ok and leaves nothing behind", launching, async () => {
    const left = await leftInPrivateTmpdir(
      "agentics-evals-probe-",
      async () => {
        await withShims(
          { lanes: ["claude"], scenarioTimeoutMs: 300_000 },
          async (service, recordDir) => {
            const outcome = await probeThrough(service, 120_000_000_000n);
            assert.equal(outcome.error, null);
            assert.equal(outcome.answer, "ok");
            assert.match(outcome.tail, /^ {2}\{"type":"result"/);
            assert.equal(readShimRecords(recordDir).length, 1);
          },
        );
      },
    );
    assert.deepEqual(left, [], "probe directory still present");
  });

  test(
    "a failing provider reports its exit code and stderr",
    launching,
    async () => {
      await withShims(
        { lanes: ["claude"], mode: "probe-exit3", scenarioTimeoutMs: 300_000 },
        async (service) => {
          const outcome = await probeThrough(service, 120_000_000_000n);
          assert.equal(outcome.error?.message, "exit code 3");
          assert.equal(outcome.answer, "");
          assert.ok(
            outcome.tail.endsWith("  provider failed"),
            `tail: ${outcome.tail}`,
          );
        },
      );
    },
  );

  test("a provider that never answers is a timeout", launching, async () => {
    // One launch stages for 28 to 55 s on Windows before the shim starts.
    const timeout = windows ? 110_000_000_000n : 10_000_000_000n;
    await withShims(
      { lanes: ["claude"], mode: "probe-hang", scenarioTimeoutMs: 300_000 },
      async (service, recordDir) => {
        const outcome = await probeThrough(service, timeout);
        assert.ok(
          outcome.error?.message.startsWith(
            `timed out after ${windows ? "1m50s" : "10s"}: context deadline exceeded`,
          ),
          `error: ${outcome.error?.message}`,
        );
        // A timeout during staging would make the survivor check vacuous.
        assert.ok(
          readShimRecords(recordDir).length >= 1,
          "the shim recorded a call",
        );
      },
    );
  });
});
