import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
  decodeRetainedOutput,
  parseJsonStream,
} from "../../provider/response.ts";
import { bindTurn, observeTurn } from "../../run/grading-evidence.ts";
import { encodeVendorOutput } from "./vendor-output.ts";

const here = dirname(fileURLToPath(import.meta.url));
const replayArgs = [
  "--model",
  "fixture",
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--verbose",
  "--replay-user-messages",
];

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "agentics-shim-replay-"));
  const cwd = join(dir, "cwd");
  const records = join(dir, "records");
  mkdirSync(cwd);
  mkdirSync(records);
  t.after(() =>
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  );
  const baseEnv: NodeJS.ProcessEnv = {
    ...process.env,
    AGENTICS_EVAL_SHIM_DIR: records,
  };
  for (const name of Object.keys(baseEnv)) {
    if (
      name.startsWith("AGENTICS_EVAL_SHIM_") &&
      name !== "AGENTICS_EVAL_SHIM_DIR"
    )
      delete baseEnv[name as keyof typeof baseEnv];
  }

  let written = 0;
  const responderEnv = (result: Record<string, unknown>) => {
    const file = join(dir, `responder-${++written}.mjs`);
    writeFileSync(file.replace(/\.mjs$/, ".json"), JSON.stringify(result));
    writeFileSync(
      file,
      `import { readFileSync } from "node:fs";
export default () =>
  JSON.parse(
    readFileSync(new URL(import.meta.url.replace(/\\.mjs$/, ".json")), "utf8"),
  );
`,
    );
    return { AGENTICS_EVAL_SHIM_RESPONDER: file };
  };
  const scriptEnv = (response: Record<string, unknown>) => {
    const file = join(dir, `script-${++written}.json`);
    writeFileSync(
      file,
      JSON.stringify({ rules: [{ match: "", responses: [response] }] }),
    );
    return { AGENTICS_EVAL_SHIM_SCRIPT: file };
  };
  const run = (options: {
    lane?: string;
    args?: readonly string[];
    input: string;
    env?: Record<string, string>;
  }) => {
    const result = spawnSync(
      process.execPath,
      [
        "--disable-warning=ExperimentalWarning",
        join(here, "shim.ts"),
        options.lane ?? "claude",
        ...(options.args ?? replayArgs),
      ],
      {
        cwd,
        env: { ...baseEnv, ...options.env },
        input: options.input,
        timeout: 15_000,
        windowsHide: true,
      },
    );
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null);
    return result;
  };
  const recordsRead = () =>
    readdirSync(records)
      .filter((n) => n.endsWith(".record.json"))
      .map(
        (n) =>
          JSON.parse(readFileSync(join(records, n), "utf8")) as {
            stdin: string;
            stdinSha256: string;
          },
      );
  return { run, responderEnv, scriptEnv, recordsRead };
}

function userEnvelope(
  uuid: string,
  content: string,
  sessionId?: string,
): string {
  return (
    JSON.stringify({
      type: "user",
      uuid,
      ...(sessionId !== undefined && { session_id: sessionId }),
      message: { role: "user", content },
      parent_tool_use_id: null,
    }) + "\n"
  );
}

test("claude --replay-user-messages echoes user replay line in responder text mode and preserves raw record.stdin", (t) => {
  const f = setup(t);
  const messageId = randomUUID();
  const sessionId = randomUUID();
  const input = userEnvelope(messageId, "hello subject", sessionId);
  const result = f.run({
    input,
    env: f.responderEnv({ text: "Completed the fixture scenario." }),
  });
  assert.equal(result.status, 0, result.stderr.toString());
  const lines = result.stdout.toString("utf8").split("\n").filter(Boolean);
  assert.equal(lines.length, 2);
  const replay = JSON.parse(lines[0]!) as Record<string, unknown>;
  assert.deepEqual(replay, {
    type: "user",
    uuid: messageId,
    session_id: sessionId,
    message: { role: "user", content: "hello subject" },
    parent_tool_use_id: null,
    isReplay: true,
  });
  assert.deepEqual(
    Buffer.from(lines[1]!),
    encodeVendorOutput("claude", "Completed the fixture scenario.", replayArgs),
  );
  const parsed = parseJsonStream(result.stdout);
  assert.equal(parsed.values.length, 2);
  const binding = {
    ...bindTurn(
      {
        run: "run-" + randomUUID(),
        attempt: "attempt-" + randomUUID(),
        lane: "claude",
      },
      "s0",
      1,
      "hello subject",
      true,
    ),
    messageId,
  };
  const { delivery, answer } = observeTurn(binding, parsed, result.stdout);
  assert.deepEqual(delivery.receipt, {
    status: "confirmed",
    digest: binding.servedDigest,
  });
  const decoded = decodeRetainedOutput(
    { lane: "claude" },
    result.stdout,
    answer,
  );
  assert.equal(
    decoded.final.toString("utf8"),
    "Completed the fixture scenario.",
  );

  const [record] = f.recordsRead();
  assert.ok(record);
  assert.equal(record.stdin, input);
  assert.equal(
    record.stdinSha256,
    createHash("sha256").update(input).digest("hex"),
  );
});

test("claude --replay-user-messages echoes user replay line in script card mode", (t) => {
  const f = setup(t);
  const messageId = randomUUID();
  const input = userEnvelope(messageId, "script card prompt");
  const result = f.run({ input, env: f.scriptEnv({ mode: "card" }) });
  assert.equal(result.status, 0, result.stderr.toString());
  const lines = result.stdout.toString("utf8").split("\n").filter(Boolean);
  assert.equal(lines.length, 2);
  const replay = JSON.parse(lines[0]!) as Record<string, unknown>;
  assert.equal(replay.type, "user");
  assert.equal(replay.uuid, messageId);
  assert.equal(replay.isReplay, true);
  assert.equal(replay.parent_tool_use_id, null);
  const envelope = JSON.parse(lines[1]!) as { type: string; result: string };
  assert.equal(envelope.type, "result");
  assert.equal(JSON.parse(envelope.result).provider, "claude");
});

test("negative: non-replay calls, non-claude lanes, raw stdout and exit modes do not emit a replay line", (t) => {
  const messageId = randomUUID();
  const input = userEnvelope(messageId, "plain prompt");

  // Missing --replay-user-messages
  {
    const f = setup(t);
    const args = ["--model", "fixture", "--input-format", "stream-json"];
    const res = f.run({ args, input, env: f.responderEnv({ text: "ok" }) });
    assert.equal(res.status, 0);
    assert.deepEqual(res.stdout, encodeVendorOutput("claude", "ok", args));
  }

  // Wrong --input-format value (not stream-json)
  {
    const f = setup(t);
    const args = [
      "--model",
      "fixture",
      "--input-format",
      "text",
      "--replay-user-messages",
    ];
    const res = f.run({ args, input, env: f.responderEnv({ text: "ok" }) });
    assert.equal(res.status, 0);
    assert.deepEqual(res.stdout, encodeVendorOutput("claude", "ok", args));
  }

  // Non-claude lane even with replay flags
  {
    const f = setup(t);
    const res = f.run({
      lane: "codex",
      args: replayArgs,
      input,
      env: f.responderEnv({ text: "ok" }),
    });
    assert.equal(res.status, 0);
    assert.equal(res.stdout.toString("utf8").includes('"isReplay"'), false);
  }

  // Responder raw stdout (e.g. garbage / truncated)
  {
    const f = setup(t);
    const res = f.run({
      input,
      env: f.responderEnv({ stdout: "not a provider envelope\n" }),
    });
    assert.equal(res.status, 0);
    assert.equal(res.stdout.toString("utf8"), "not a provider envelope\n");
  }

  // Responder exit with text or without text
  {
    const f = setup(t);
    const res = f.run({
      input,
      env: f.responderEnv({ exit: 1, stderr: "provider failed\n" }),
    });
    assert.equal(res.status, 1);
    assert.equal(res.stdout.length, 0);
  }
  {
    const f = setup(t);
    const res = f.run({
      input,
      env: f.responderEnv({ text: "failed", exit: 1 }),
    });
    assert.equal(res.status, 1);
    assert.equal(res.stdout.toString("utf8").includes('"isReplay"'), false);
  }

  // Script raw and exit modes
  {
    const f = setup(t);
    const res = f.run({
      input,
      env: f.scriptEnv({ mode: "raw", stdout: "raw-only" }),
    });
    assert.equal(res.status, 0);
    assert.equal(res.stdout.toString("utf8"), "raw-only");
  }
  {
    const f = setup(t);
    const res = f.run({
      input,
      env: f.scriptEnv({ mode: "exit", code: 2 }),
    });
    assert.equal(res.status, 2);
    assert.equal(res.stdout.length, 0);
  }
});
