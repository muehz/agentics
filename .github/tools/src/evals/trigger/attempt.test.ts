import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createSandbox, type Sandbox } from "../compare/fixture.ts";
import { recordedPidCensus } from "../compare/provider/census.ts";
import { runWithShimLifecycle } from "../compare/provider/shim-lifecycle.ts";
import {
  shimServices,
  type ShimServicesOptions,
} from "../compare/provider/shim-services.ts";
import { writeRoutingFixture } from "../compare/routing/fixture.ts";
import type { ScenarioService } from "../compare/scenario.ts";
import { readShimRecords } from "../compare/shims/records.ts";
import { ownerUnavailable } from "../compare/testing/owner.ts";
import type { Provider } from "../cycle/config.ts";
import { buildArgv } from "../provider/index.ts";
import { FilesystemError } from "../platform/fs-error.ts";
import {
  ProviderTransportError,
  type ProviderRequest,
  type ProviderResult,
} from "../provider/types.ts";
import { request, type Transport } from "../run/run.ts";
import { openRoot } from "../storage/root.ts";
import {
  attemptPreparationError,
  runAttempt,
  type AttemptFunc,
  type AttemptRequest,
  type AttemptResult,
} from "./attempt.ts";
import { readRoster, type RosterEntry } from "./roster.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const responder = fileURLToPath(
  new URL("../compare/routing/responder.ts", import.meta.url),
);
const windows = process.platform === "win32";

const instructions =
  "Select the single best matching skill for this request. Set selection to its exact roster name, or NONE if no skill applies.";

const roots: string[] = [];
const sandboxes: Sandbox[] = [];
after(() => {
  for (const sandbox of sandboxes) sandbox.dispose();
  for (const root of roots)
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

function scratch(): string {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "agentics-attempt-"));
  roots.push(root);
  return root;
}

const claude: Provider = { name: "claude", model: "claude-haiku-5-5" };

function attemptRequest(
  evidenceDir: string,
  over: Partial<AttemptRequest> = {},
): AttemptRequest {
  return {
    roster: [
      { name: "gate", description: "a < b & c" },
      { name: "ops", description: "runs incidents" },
    ],
    query: "Is this ready? <now> & here",
    provider: claude,
    timeout: 5_000_000_000n,
    evidenceDir,
    ...over,
  };
}

function resultDocument(text: string): string {
  return JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "ignored",
    structured_output: { selection: text },
  });
}

/** A transport that answers like a lane that printed `answer`, after `observe` saw the request. */
function answering(
  answer: string,
  observe: (request: ProviderRequest) => void | Promise<void> = () => {},
): Transport {
  return async (given) => {
    await observe(given);
    writeSync(given.stdout.fd, resultDocument(answer));
    return finished();
  };
}

function finished(errors: Error[] = []): ProviderResult {
  return {
    stdoutPath: "",
    stderrPath: "",
    exitCode: errors.length ? 1 : 0,
    cancelled: false,
    durationMs: 0,
    redactions: [],
    errors,
  };
}

const selection = () => request({ name: "claude", model: "unused" });

function never(): Transport {
  return async () => {
    throw new Error("the provider must not run");
  };
}

test("negative: prompt key order and html escaping", async () => {
  const dir = join(scratch(), "out", "attempt-1");
  let prompt = Buffer.alloc(0);
  let stdinFlag = false;
  const result = await runAttempt(
    new AbortController().signal,
    attemptRequest(dir),
    selection(),
    {
      transport: answering("gate\n", (given) => {
        prompt = readFileSync(given.promptFile);
        stdinFlag = given.promptFile.startsWith(dir);
      }),
    },
  );
  assert.equal(result.selection, "gate");
  assert.ok(stdinFlag, "the prompt file lives in the evidence directory");
  // Go's json.Marshal: struct order, HTML escaping, and no trailing newline.
  assert.equal(
    prompt.toString("utf8"),
    '{"roster":[{"name":"gate","description":"a \\u003c b \\u0026 c"},' +
      '{"name":"ops","description":"runs incidents"}],' +
      '"query":"Is this ready? \\u003cnow\\u003e \\u0026 here",' +
      `"instructions":"${instructions}"}`,
  );
});

test("the provider directory is the empty work directory", async () => {
  const dir = join(scratch(), "attempt");
  let listing: string[] | undefined;
  let packet = "";
  await runAttempt(
    new AbortController().signal,
    attemptRequest(dir),
    selection(),
    {
      transport: answering("NONE", (given) => {
        packet = given.packetDir;
        listing = readdirSync(given.packetDir);
      }),
    },
  );
  assert.equal(packet, join(dir, "work"));
  assert.deepEqual(listing, []);
});

test("the lane and model come from the request provider", async () => {
  const dir = join(scratch(), "attempt");
  let seen: ProviderRequest | undefined;
  await runAttempt(
    new AbortController().signal,
    attemptRequest(dir, { provider: { name: "codex", model: "gpt-x" } }),
    request({ name: "claude", model: "ignored" }),
    {
      transport: async (given) => {
        seen = given;
        writeSync(
          given.stdout.fd,
          '{"type":"item.completed","item":{"type":"agent_message","text":"NONE"}}\n{"type":"turn.completed"}\n',
        );
        return finished();
      },
    },
  );
  assert.equal(seen?.lane, "codex");
  assert.equal(seen?.jsonSchema, undefined);
  assert.equal(seen?.model, "gpt-x");
});

test("negative: timeout and signal reach the provider", async () => {
  const dir = join(scratch(), "attempt");
  const controller = new AbortController();
  let seen: ProviderRequest | undefined;
  await runAttempt(
    controller.signal,
    attemptRequest(dir, { timeout: 2_000_000_000n }),
    selection(),
    {
      transport: answering("NONE", (given) => {
        seen = given;
      }),
    },
  );
  assert.equal(seen?.timeoutMs, 2000);
  assert.equal(seen?.signal, controller.signal);
  assert.equal(seen?.packetDir, join(dir, "work"));
  assert.equal(seen?.stdout.path, join(dir, "stdout.txt"));
  assert.equal(seen?.stderr.path, join(dir, "stderr.txt"));
});

test("the parent directories are created and the paths are returned", async () => {
  const dir = join(scratch(), "a", "b", "attempt-2");
  const result: AttemptResult = await runAttempt(
    new AbortController().signal,
    attemptRequest(dir),
    selection(),
    { transport: answering("ops") },
  );
  assert.deepEqual(result, {
    selection: "ops",
    stdoutPath: join(dir, "stdout.txt"),
    stderrPath: join(dir, "stderr.txt"),
  });
});

test("negative: evidence dir is created exclusively", async () => {
  const dir = join(scratch(), "attempt");
  mkdirSync(dir);
  const detail = windows
    ? "Cannot create a file when that file already exists."
    : "file exists";
  await assert.rejects(
    runAttempt(new AbortController().signal, attemptRequest(dir), selection(), {
      transport: never(),
    }),
    { message: `mkdir ${dir}: ${detail}` },
  );
  assert.deepEqual(readdirSync(dir), []);
});

test("negative: provider errors are joined raw", async () => {
  const dir = join(scratch(), "attempt");
  await assert.rejects(
    runAttempt(new AbortController().signal, attemptRequest(dir), selection(), {
      transport: async () => ({
        ...finished([new Error("a"), new Error("b")]),
        failure: "timeout",
      }),
    }),
    { message: "a\nb" },
  );
  assert.deepEqual(readdirSync(dir).sort(), [
    "stderr.txt",
    "stdout.txt",
    "work",
  ]);
});

test("a single provider error is rethrown as itself", async () => {
  const dir = join(scratch(), "attempt");
  const cause = new Error("exit code 1 (stderr: x): boom");
  await assert.rejects(
    runAttempt(new AbortController().signal, attemptRequest(dir), selection(), {
      transport: async () => finished([cause]),
    }),
    (error) => error === cause,
  );
});

test("a rejecting transport is rethrown and leaves no prompt file", async () => {
  const dir = join(scratch(), "attempt");
  await assert.rejects(
    runAttempt(new AbortController().signal, attemptRequest(dir), selection(), {
      transport: async () => {
        throw new Error("launch failed");
      },
    }),
    { message: "launch failed" },
  );
  assert.deepEqual(readdirSync(dir).sort(), [
    "stderr.txt",
    "stdout.txt",
    "work",
  ]);
});

test("negative: selection is parsed", async () => {
  const words = join(scratch(), "words");
  await assert.rejects(
    runAttempt(
      new AbortController().signal,
      attemptRequest(words),
      selection(),
      { transport: answering("two words") },
    ),
    { message: "expected exactly one roster skill name or NONE" },
  );
  const empty = join(scratch(), "empty");
  await assert.rejects(
    runAttempt(
      new AbortController().signal,
      attemptRequest(empty),
      selection(),
      { transport: async () => finished() },
    ),
    { message: "invalid claude output: EOF" },
  );
});

test("Claude constrains selection to the full roster and NONE", async () => {
  const result = await runAttempt(
    new AbortController().signal,
    attemptRequest(join(scratch(), "attempt")),
    selection(),
    {
      transport: answering("NONE", (given) => {
        const argv = buildArgv(given);
        const index = argv.indexOf("--json-schema");
        assert.ok(index >= 0);
        assert.deepEqual(JSON.parse(argv[index + 1]!), {
          type: "object",
          properties: {
            selection: { type: "string", enum: ["gate", "ops", "NONE"] },
          },
          required: ["selection"],
          additionalProperties: false,
        });
      }),
    },
  );
  assert.equal(result.selection, "NONE");
});

function claudeEnvelope(fields: string): Transport {
  return async (given) => {
    writeSync(
      given.stdout.fd,
      `{"type":"result","subtype":"success","is_error":false,"result":"gate"${fields}}`,
    );
    return finished();
  };
}

test("negative: Claude cannot fall back to an unconstrained answer", async () => {
  const dir = join(scratch(), "attempt");
  await assert.rejects(
    runAttempt(new AbortController().signal, attemptRequest(dir), selection(), {
      transport: claudeEnvelope(""),
    }),
    {
      message: "invalid claude output: missing structured_output (absent)",
    },
  );
});

for (const [label, stdout] of [
  [
    "unwrapped stream",
    `{"type":"system","subtype":"init"}\n${resultDocument("gate")}\n`,
  ],
  [
    "wrapped stream",
    [
      '{"type":"command_lifecycle","state":"queued"}',
      '{"type":"command_lifecycle","state":"started"}',
      '{"type":"system","subtype":"init"}',
      resultDocument("gate"),
      '{"type":"command_lifecycle","state":"completed"}',
    ].join("\n") + "\n",
  ],
] as const) {
  test(`negative: Claude trigger attempt is JSON-only and rejects ${label}`, async () => {
    await assert.rejects(
      runAttempt(
        new AbortController().signal,
        attemptRequest(join(scratch(), "attempt")),
        selection(),
        {
          transport: async (given) => {
            writeSync(given.stdout.fd, stdout);
            return finished();
          },
        },
      ),
      (error: unknown) => {
        assert.ok(error instanceof ProviderTransportError);
        assert.equal(
          error.message,
          "invalid claude output: expected one result document",
        );
        return true;
      },
    );
  });
}

for (const malformed of [
  "{}",
  '{"skill":"gate"}',
  '{"selection":1}',
  '{"selection":"gate","extra":true}',
  '{"selection":"ops","selection":"gate"}',
]) {
  test(`negative: Claude rejects invalid selection object ${malformed}`, async () => {
    await assert.rejects(
      runAttempt(
        new AbortController().signal,
        attemptRequest(join(scratch(), "attempt")),
        selection(),
        {
          transport: claudeEnvelope(`,"structured_output":${malformed}`),
        },
      ),
      { message: "expected exactly one selection string" },
    );
  });
}

test("Claude keeps invalid UTF-8 distinct from a U+FFFD roster name", async () => {
  const attempt = (transport: Transport) =>
    runAttempt(
      new AbortController().signal,
      attemptRequest(join(scratch(), "attempt"), {
        roster: [{ name: "\ufffd", description: "" }],
      }),
      selection(),
      { transport },
    );
  assert.equal((await attempt(answering("\ufffd"))).selection, "\ufffd");
  await assert.rejects(
    attempt(async (given) => {
      writeSync(given.stdout.fd, Buffer.from(resultDocument("\xff"), "latin1"));
      return finished();
    }),
    { message: "invalid UTF-8 in selection object" },
  );
});

test("negative: even a structured single-token name must be on the roster", async () => {
  await assert.rejects(
    runAttempt(
      new AbortController().signal,
      attemptRequest(join(scratch(), "attempt")),
      selection(),
      {
        transport: claudeEnvelope(
          ',"structured_output":{"selection":"runbook"}',
        ),
      },
    ),
    { message: "expected exactly one roster skill name or NONE" },
  );
});

test("a selection with surrounding space is trimmed", async () => {
  const dir = join(scratch(), "attempt");
  const result = await runAttempt(
    new AbortController().signal,
    attemptRequest(dir),
    selection(),
    { transport: answering("  gate \n") },
  );
  assert.equal(result.selection, "gate");
});

test("negative: prompt file is removed", async () => {
  const passed = join(scratch(), "passed");
  await runAttempt(
    new AbortController().signal,
    attemptRequest(passed),
    selection(),
    { transport: answering("gate") },
  );
  const failed = join(scratch(), "failed");
  await assert.rejects(
    runAttempt(
      new AbortController().signal,
      attemptRequest(failed),
      selection(),
      { transport: async () => finished([new Error("nope")]) },
    ),
  );
  for (const dir of [passed, failed]) {
    assert.deepEqual(readdirSync(dir).sort(), [
      "stderr.txt",
      "stdout.txt",
      "work",
    ]);
    assert.deepEqual(readdirSync(join(dir, "work")), []);
  }
});

test(
  "evidence modes are private",
  { skip: windows && "POSIX permission bits" },
  async () => {
    const dir = join(scratch(), "outer", "attempt");
    await runAttempt(
      new AbortController().signal,
      attemptRequest(dir),
      selection(),
      { transport: answering("gate") },
    );
    const mode = (path: string) => statSync(path).mode & 0o777;
    assert.equal(mode(join(dir, "..")), 0o700);
    assert.equal(mode(dir), 0o700);
    assert.equal(mode(join(dir, "work")), 0o700);
    assert.equal(mode(join(dir, "stdout.txt")), 0o600);
    assert.equal(mode(join(dir, "stderr.txt")), 0o600);
  },
);

test(
  "the prompt file is private while the provider runs",
  { skip: windows && "POSIX permission bits" },
  async () => {
    const dir = join(scratch(), "attempt");
    let mode: number | undefined;
    await runAttempt(
      new AbortController().signal,
      attemptRequest(dir),
      selection(),
      {
        transport: answering("gate", (given) => {
          mode = statSync(given.promptFile).mode & 0o777;
        }),
      },
    );
    assert.equal(mode, 0o600);
  },
);

function preparationPaths() {
  const dir = scratch();
  return {
    dir,
    work: join(dir, "work"),
    stdoutPath: join(dir, "stdout.txt"),
    stderrPath: join(dir, "stderr.txt"),
    promptFile: join(dir, "prompt.json"),
  };
}

const failure = (op: string, path: string) =>
  new FilesystemError(op, path, "other", "boom");

test("an early preparation step failure keeps the prompt and the same error", () => {
  const paths = preparationPaths();
  writeFileSync(paths.promptFile, "{}");
  for (const path of [paths.work, paths.stdoutPath, paths.stderrPath]) {
    const cause = failure("open", path);
    assert.equal(attemptPreparationError(cause, paths), cause);
  }
  assert.equal(readFileSync(paths.promptFile, "utf8"), "{}");
});

test("an early step aggregate is returned unchanged and keeps the prompt", () => {
  const paths = preparationPaths();
  writeFileSync(paths.promptFile, "{}");
  const cause = new AggregateError(
    [failure("open", paths.stderrPath), failure("close", paths.stdoutPath)],
    "open and close",
  );
  assert.equal(attemptPreparationError(cause, paths), cause);
  assert.equal(readFileSync(paths.promptFile, "utf8"), "{}");
});

test("a prompt step failure removes the prompt and returns the same error", () => {
  const paths = preparationPaths();
  for (const cause of [
    failure("write", paths.promptFile),
    new Error("raw prompt failure"),
  ]) {
    writeFileSync(paths.promptFile, "{}");
    assert.equal(attemptPreparationError(cause, paths), cause);
    assert.deepEqual(readdirSync(paths.dir), []);
  }
});

test("a prompt step failure joins its close and removal errors into one list", () => {
  const paths = preparationPaths();
  // A non-empty directory cannot be removed without recursion, on any platform.
  mkdirSync(paths.promptFile);
  writeFileSync(join(paths.promptFile, "inside"), "x");
  const cause = new AggregateError(
    [
      failure("write", paths.promptFile),
      failure("close", paths.stdoutPath),
      failure("close", paths.stderrPath),
    ],
    "unused",
  );
  const joined = attemptPreparationError(cause, paths);
  assert.ok(joined instanceof AggregateError);
  assert.notEqual(joined, cause);
  assert.equal(joined.errors.length, 4);
  const lines = joined.message.split("\n");
  assert.equal(lines.length, 4);
  assert.deepEqual(lines.slice(0, 3), [
    `write ${paths.promptFile}: boom`,
    `close ${paths.stdoutPath}: boom`,
    `close ${paths.stderrPath}: boom`,
  ]);
  assert.ok(
    lines[3]!.startsWith(`remove ${paths.promptFile}: `),
    String(lines[3]),
  );
});

// ---- Cases that launch the managed provider through the shims -------------

type Identity = { pid: number; creationTime: string | number | bigint };

async function liveRecorded(pids: number[]): Promise<Identity[]> {
  if (!pids.length) return [];
  const census = await recordedPidCensus([...new Set(pids)], {
    scope: "attempt-test",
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
 * cooperative release, and a final census that kills any leftover by its
 * recorded pid.
 */
async function withShims(
  options: ShimServicesOptions,
  box: Sandbox,
  body: (service: ScenarioService) => Promise<void>,
): Promise<{ shims: string }> {
  const service = await shimServices(options)({
    sandbox: box,
    repoRoot,
  });
  let left: Identity[] = [];
  let censusFailure: unknown = null;
  const { finishRecords } = await runWithShimLifecycle(
    service,
    async (acquired) => body(acquired),
    {
      allowMissingRecords: true,
      beforeFinish: async (records) => {
        try {
          left = await liveRecorded(records.map((entry) => entry.pid));
        } catch (error) {
          censusFailure = error;
        }
      },
      afterFinish: async () => {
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
        if (censusFailure) throw censusFailure;
        assert.deepEqual(left, [], "a recorded process outlived the release");
      },
    },
  );
  return { shims: (finishRecords.get("shims") ?? Buffer.alloc(0)).toString() };
}

// One TypeScript launch costs most of a minute on Windows, mostly staging.
const launchSkip: string | false =
  ownerUnavailable ||
  (windows && !process.env.AGENTICS_EVALS_SLOW
    ? "a managed launch takes minutes on Windows (AGENTICS_EVALS_SLOW=1)"
    : false);
const slow = { timeout: windows ? 300_000 : 60_000, skip: launchSkip };

// Staging alone takes most of a minute on Windows, and the attempt deadline covers it.
const launchTimeout = 120_000_000_000n;

type Variant = "default" | "hang" | "failures";

/** The roster read from the fixture's skills and the query the bank gives `id`. */
async function routed(
  box: Sandbox,
  variant: Variant,
  id: string,
): Promise<{ roster: RosterEntry[]; query: string }> {
  const marker = variant === "default" ? undefined : variant;
  const fixture = writeRoutingFixture(box.root, marker ? { marker } : {});
  const root = await openRoot(fixture.repo);
  try {
    const bank = JSON.parse(
      readFileSync(
        join(fixture.repo, ".github/evals/skills/gate.trigger.json"),
        "utf8",
      ),
    ) as { queries: { id: string; query: string }[] };
    const found = bank.queries.find((entry) => entry.id === id);
    assert.ok(found, id);
    return { roster: await readRoster(root), query: found.query };
  } finally {
    await root.close();
  }
}

// What the managed owner reports for a provider it killed.
const killedState = windows ? "exit status 1" : "signal: killed";

test("negative: exact model reaches the lane", slow, async () => {
  const box = createSandbox();
  sandboxes.push(box);
  const { roster, query } = await routed(box, "default", "d03");
  const dir = join(box.root, "out", "attempt-1");
  let result!: AttemptResult;
  const { shims } = await withShims(
    { lanes: ["claude"], responder },
    box,
    async (s) => {
      result = await runAttempt(
        new AbortController().signal,
        attemptRequest(dir, { roster, query, timeout: launchTimeout }),
        request({ name: "claude", model: "ignored", env: s.env! }),
      );
    },
  );
  assert.equal(result.selection, "gate");
  assert.equal(result.stdoutPath, join(dir, "stdout.txt"));
  const record = JSON.parse(shims).shims[0] as {
    argv: string[];
    cwdFiles: unknown[];
    stdin: string;
  };
  const at = record.argv.indexOf("--model");
  assert.ok(at >= 0, record.argv.join(" "));
  assert.equal(record.argv[at + 1], "claude-haiku-5-5");
  assert.ok(
    record.argv.every((argument) => !argument.includes("ROUTE:")),
    "the prompt is on stdin, not in argv",
  );
  assert.deepEqual(record.cwdFiles, []);
  assert.equal((JSON.parse(record.stdin) as { query: string }).query, query);
  assert.deepEqual(readdirSync(dir).sort(), [
    "stderr.txt",
    "stdout.txt",
    "work",
  ]);
});

test("a failing provider reads as Go's wrapped exit error", slow, async () => {
  const box = createSandbox();
  sandboxes.push(box);
  const { roster, query } = await routed(box, "failures", "d02");
  const dir = join(box.root, "out", "attempt-1");
  await withShims({ lanes: ["claude"], responder }, box, async (s) => {
    await assert.rejects(
      runAttempt(
        new AbortController().signal,
        attemptRequest(dir, { roster, query, timeout: launchTimeout }),
        request({ name: "claude", model: "ignored", env: s.env! }),
      ),
      {
        message: `exit code 1 (stderr: ${join(dir, "stderr.txt")}): managed command wait failed\nexit status 1`,
      },
    );
  });
  assert.equal(
    readFileSync(join(dir, "stderr.txt"), "utf8"),
    "provider failed\n",
  );
});

test(
  "a provider past the attempt timeout reads as the context deadline",
  slow,
  async () => {
    const box = createSandbox();
    sandboxes.push(box);
    const { roster, query } = await routed(box, "hang", "d01");
    const dir = join(box.root, "out", "attempt-1");
    // A 2 s deadline would expire during staging on Windows, before the shim
    // starts, and read as the bare context error.
    const timeout = windows ? 60_000_000_000n : 10_000_000_000n;
    await withShims({ lanes: ["claude"], responder }, box, async (s) => {
      await assert.rejects(
        runAttempt(
          new AbortController().signal,
          attemptRequest(dir, { roster, query, timeout }),
          request({ name: "claude", model: "ignored", env: s.env! }),
        ),
        {
          message: `context deadline exceeded\nmanaged command wait failed\n${killedState}`,
        },
      );
    });
  },
);

test(
  "an aborted caller reads as context canceled with its reason",
  slow,
  async () => {
    const box = createSandbox();
    sandboxes.push(box);
    const { roster, query } = await routed(box, "hang", "d01");
    const dir = join(box.root, "out", "attempt-1");
    await withShims({ lanes: ["claude"], responder }, box, async (s) => {
      const recordDir = s.env!.AGENTICS_EVAL_SHIM_DIR!;
      const controller = new AbortController();
      const attempt = runAttempt(
        controller.signal,
        attemptRequest(dir, { roster, query, timeout: 600_000_000_000n }),
        request({ name: "claude", model: "ignored", env: s.env! }),
      );
      // Abort once the shim has recorded itself, so the process exists.
      const expired = performance.now() + (windows ? 240_000 : 40_000);
      let recorded = false;
      while (!recorded && performance.now() < expired) {
        try {
          recorded = readShimRecords(recordDir).length > 0;
        } catch {
          // The directory or the first record is not there yet.
        }
        if (!recorded) await delay(200);
      }
      assert.ok(recorded, "the shim never started");
      controller.abort(new Error("interrupt signal received"));
      await assert.rejects(attempt, {
        message: `context canceled\ninterrupt signal received\nmanaged command wait failed\n${killedState}`,
      });
    });
  },
);

// Keeps the exported function type used by the other verbs checked here.
const typed: AttemptFunc = (signal, given) =>
  runAttempt(signal, given, selection(), { transport: never() });
void typed;
