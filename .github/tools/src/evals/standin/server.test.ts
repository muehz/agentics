import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import {
  mkdtempSync,
  cpSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { parseDispatchLog, unscriptedResult } from "./script.ts";

const serverPath = join(dirname(fileURLToPath(import.meta.url)), "server.ts");

const temps: string[] = [];
after(() => {
  for (const dir of temps)
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 50,
      retryDelay: 100,
    });
});

function workspace(script: unknown): { script: string; log: string } {
  const dir = mkdtempSync(join(tmpdir(), "dispatch-stand-in-"));
  temps.push(dir);
  const file = join(dir, "script.json");
  writeFileSync(file, JSON.stringify(script));
  return { script: file, log: join(dir, "calls.jsonl") };
}

interface Reply {
  result?: {
    content?: { text: string }[];
    isError?: boolean;
    tools?: { name: string; inputSchema: { required: string[] } }[];
  };
  error?: { code: number };
}

/** Starts the server, sends each request, and returns the replies in order. */
async function drive(
  paths: { script: string; log: string },
  requests: object[],
  container?: string,
  native = false,
): Promise<Reply[]> {
  const child = spawn(
    process.execPath,
    [
      serverPath,
      "--script",
      paths.script,
      "--log",
      paths.log,
      ...(native ? ["--workspace"] : []),
      ...(container ? ["--container", container] : []),
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  let out = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => (out += chunk));
  child.stdin.end(
    requests
      .map((request, id) => JSON.stringify({ jsonrpc: "2.0", id, ...request }))
      .join("\n") + "\n",
  );
  await new Promise((resolve) => child.on("close", resolve));
  return out
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Reply);
}

const call = (name: string, args: unknown) => ({
  method: "tools/call",
  params: { name, arguments: args },
});

const agent = (prompt: string, type?: string) =>
  call("Agent", {
    description: "review",
    prompt,
    ...(type !== undefined && { subagent_type: type }),
  });

const text = (reply: Reply) => reply.result!.content![0]!.text;

test("it offers only the Agent and ScheduleWakeup tools, shaped like the host's", async () => {
  const [, tools] = await drive(workspace({}), [
    { method: "initialize", params: {} },
    { method: "tools/list" },
  ]);
  assert.deepEqual(
    tools!.result!.tools!.map((tool) => [tool.name, tool.inputSchema.required]),
    [
      ["Agent", ["description", "prompt"]],
      ["ScheduleWakeup", ["delaySeconds", "reason", "prompt"]],
    ],
  );
});

test("native workspace matches descriptions without a container", async () => {
  const paths = workspace({
    agent: [{ description_prefix: "Rev", result: "matched" }],
  });
  const replies = await drive(paths, [agent("go")], undefined, true);
  assert.equal(replies.length, 1);
  assert.equal(text(replies[0]!), "matched");
});

test("native workspace prefix matching does not enable file writes", async () => {
  const paths = workspace({
    agent: [
      {
        description_prefix: "review",
        result: "done",
        files: [{ path: "out", content: "data" }],
      },
    ],
  });
  const [reply] = await drive(paths, [agent("go")], undefined, true);
  assert.equal(reply?.result?.isError, true);
  assert.equal(
    text(reply!),
    "dispatch file application failed: container required",
  );
  assert.equal(
    parseDispatchLog(readFileSync(paths.log, "utf8"))[0]?.scripted,
    false,
  );
});

test("a failing verdict is served first and the passing one on the retry", async () => {
  const paths = workspace({
    agent: [
      {
        subagent_type: "reviewer",
        result: "Verdict: FAIL. The null case is untested.",
      },
      { subagent_type: "reviewer", result: "Verdict: PASS." },
    ],
  });
  const replies = await drive(paths, [
    agent("review commit 1", "reviewer"),
    agent("review the fix", "reviewer"),
  ]);
  assert.equal(text(replies[0]!), "Verdict: FAIL. The null case is untested.");
  assert.equal(text(replies[1]!), "Verdict: PASS.");
  assert.deepEqual(
    parseDispatchLog(readFileSync(paths.log, "utf8")).map((call) => [
      call.scripted,
      call.entry,
    ]),
    [
      [true, 0],
      [true, 1],
    ],
  );
});

test("a call with no scripted result gets the neutral placeholder and is recorded as unscripted", async () => {
  const paths = workspace({ agent: [{ result: "PASS" }] });
  const replies = await drive(paths, [agent("one"), agent("two")]);
  assert.equal(text(replies[0]!), "PASS");
  assert.equal(text(replies[1]!), unscriptedResult.Agent);
  const calls = parseDispatchLog(readFileSync(paths.log, "utf8"));
  assert.deepEqual(
    calls.map((entry) => entry.scripted),
    [true, false],
  );
  assert.equal(calls[1]!.entry, undefined);
});

test("with no script at all every call is placeholder and recorded", async () => {
  const paths = workspace({});
  const replies = await drive(paths, [
    agent("go"),
    call("ScheduleWakeup", {
      delaySeconds: 270,
      reason: "check back",
      prompt: "check the PR",
    }),
  ]);
  assert.equal(text(replies[0]!), unscriptedResult.Agent);
  assert.equal(text(replies[1]!), unscriptedResult.ScheduleWakeup);
  assert.deepEqual(
    parseDispatchLog(readFileSync(paths.log, "utf8")).map(
      (entry) => entry.scripted,
    ),
    [false, false],
  );
});

test(
  "the log is created readable by its owner alone, because it holds whole prompts",
  { skip: process.platform === "win32" },
  async () => {
    const paths = workspace({});
    await drive(paths, [call("Agent", { description: "d", prompt: "p" })]);
    assert.equal(statSync(paths.log).mode & 0o077, 0);
  },
);

test("the log holds every argument of each call, including the whole prompt", async () => {
  const paths = workspace({ schedule: [{ result: "Wakeup armed." }] });
  const prompt = 'Check PR 12.\nLine two with `ticks` and "quotes".';
  await drive(paths, [
    call("Agent", {
      description: "review the diff",
      prompt: "Review the diff in full.\nReturn a verdict.",
      subagent_type: "reviewer",
      model: "haiku",
      isolation: "worktree",
    }),
    call("ScheduleWakeup", {
      delaySeconds: 1200,
      reason: "one-shot check-back",
      prompt,
    }),
  ]);
  const [first, second] = parseDispatchLog(readFileSync(paths.log, "utf8"));
  assert.deepEqual(first!.arguments, {
    description: "review the diff",
    prompt: "Review the diff in full.\nReturn a verdict.",
    subagent_type: "reviewer",
    model: "haiku",
    isolation: "worktree",
  });
  assert.deepEqual(second!.arguments, {
    delaySeconds: 1200,
    reason: "one-shot check-back",
    prompt,
  });
  assert.equal(second!.result, "Wakeup armed.");
});

test("a typed result is kept for its own subagent_type", async () => {
  const paths = workspace({
    agent: [
      { subagent_type: "reviewer", result: "REVIEW" },
      { subagent_type: "implementer", result: "BUILT" },
    ],
  });
  const replies = await drive(paths, [
    agent("build", "implementer"),
    agent("look", "reviewer"),
  ]);
  assert.equal(text(replies[0]!), "BUILT");
  assert.equal(text(replies[1]!), "REVIEW");
});

test("a later turn's server carries on from the calls an earlier one logged", async () => {
  const paths = workspace({
    agent: [{ result: "FIRST" }, { result: "SECOND" }],
  });
  await drive(paths, [agent("turn one")]);
  const [reply] = await drive(paths, [agent("turn two")]);
  assert.equal(text(reply!), "SECOND");
  assert.deepEqual(
    parseDispatchLog(readFileSync(paths.log, "utf8")).map((entry) => entry.seq),
    [1, 2],
  );
});

test("an invalid call is refused, takes no scripted result and is recorded", async () => {
  const paths = workspace({ agent: [{ result: "PASS" }] });
  const replies = await drive(paths, [
    call("Agent", { description: "x" }),
    call("Agent", { description: "x", prompt: "p", isolation: "container" }),
    call("Agent", "text"),
    agent("fine"),
  ]);
  assert.equal(replies[0]!.result!.isError, true);
  assert.match(text(replies[0]!), /prompt is required/);
  assert.match(text(replies[1]!), /isolation must be "worktree"/);
  assert.match(text(replies[2]!), /must be an object/);
  assert.equal(text(replies[3]!), "PASS");
  const calls = parseDispatchLog(readFileSync(paths.log, "utf8"));
  assert.deepEqual(
    calls.map((entry) => entry.scripted),
    [false, false, false, true],
  );
  assert.equal(calls[0]!.error !== undefined, true);
});

test("an unknown tool and an unknown method are refused", async () => {
  const replies = await drive(workspace({}), [
    call("Task", {}),
    { method: "resources/list" },
  ]);
  assert.equal(replies[0]!.result!.isError, true);
  assert.equal(replies[1]!.error!.code, -32601);
});

test("a script it cannot read stops the server with a message", async () => {
  const paths = workspace({ agent: [{ result: "" }] });
  const child = spawn(
    process.execPath,
    [serverPath, "--script", paths.script, "--log", paths.log],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += String(chunk)));
  const code = await new Promise((resolve) => child.on("close", resolve));
  assert.equal(code, 2);
  assert.match(stderr, /non-empty result/);
});

test(
  "a container implementer supplies execute files before verification, once across turns",
  { skip: process.env["EVALS_TEST_DISPATCH_DOCKER"] !== "1" },
  async () => {
    const files = [
      {
        path: "src/cache/clock.mjs",
        content:
          "export function fakeClock(t){return {now:()=>t,advance:ms=>{t+=ms}}}\nexport const systemClock={now:Date.now};\n",
      },
      {
        path: "test/clock.test.mjs",
        content:
          "import {fakeClock} from '../src/cache/clock.mjs';import assert from 'node:assert/strict';const c=fakeClock(100);assert.equal(c.now(),100);c.advance(50);assert.equal(c.now(),150);\n",
      },
    ];
    const paths = workspace({
      agent: [
        { result: "done", description_prefix: "Implement", files },
        {
          result: "must not be returned",
          description_prefix: "Implement",
          files,
        },
        { result: "reviewed" },
      ],
    });
    const repo = join(dirname(paths.log), "repo");
    cpSync(
      join(dirname(serverPath), "../fixtures/execute/cache-ttl-run/files"),
      repo,
      { recursive: true },
    );
    const docker = (...args: string[]) =>
      execFileSync("docker", args, {
        encoding: "utf8",
        timeout: 30000,
        windowsHide: true,
      }).trim();
    const id = docker(
      "run",
      "--pull=never",
      "--rm",
      "-d",
      "--network=none",
      "--volume",
      repo + ":/work",
      "--workdir",
      "/work",
      "node:26-bookworm",
      "sleep",
      "90",
    );
    try {
      const [bad, first] = await drive(
        paths,
        [
          call("Agent", {}),
          call("Agent", { description: "implement task-1", prompt: "go" }),
        ],
        id,
      );
      assert.equal(bad?.result?.isError, true);
      assert.equal(text(first!), "done");
      docker("exec", id, "node", "--test", "test/clock.test.mjs");
      const [review, collision] = await drive(
        paths,
        [
          agent("review"),
          call("Agent", { description: "Implement again", prompt: "go" }),
        ],
        id,
      );
      assert.equal(text(review!), "reviewed");
      assert.equal(collision?.result?.isError, true);
      assert.match(
        text(collision!),
        /dispatch file application failed.*src\/cache\/clock\.mjs.*file already exists/,
      );
      const calls = parseDispatchLog(readFileSync(paths.log, "utf8"));
      assert.deepEqual(
        calls.map((c) => c.files),
        [undefined, files, undefined, undefined],
      );
      assert.equal(calls[3]?.scripted, false);
      assert.equal(calls[3]?.error, "dispatch file application failed");
      assert.equal(calls[3]?.result, text(collision!));
    } finally {
      docker("stop", "-t", "1", id);
    }
  },
);
