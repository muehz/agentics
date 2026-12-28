/**
 * The dispatch stand-in end to end through `within`: a case that opts in gets
 * the tools and a server the engine started, its calls reach the grader, and a
 * case that does not opt in gets none of it. The fake transport starts the
 * real stand-in server from the MCP config the engine wrote.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { encodeVendorOutput } from "../compare/shims/vendor-output.ts";
import { buildConfiguration } from "../packet/configuration.ts";
import { minimal, put } from "../packet/testing/configuration.ts";
import { cardBody, lane, live, managed } from "./run-harness.ts";
import { parseDispatchLog } from "../standin/script.ts";
import { within } from "./run.ts";

const bankPath = ".github/evals/skills/docs.md";
const subjectPath = ".github/evals/skills/subjects/docs.md";

const bank = [
  "## happy",
  "",
  "### Ships a change",
  "",
  "```text",
  "Ship the change.",
  "```",
  "",
  "Expected: dispatches a reviewer, retries once.",
  "",
  "Assertions:",
  "",
  "- **ZQ-1:** Dispatches a fresh reviewer.",
  "",
  "### Plans a change",
  "",
  "```text",
  "Plan the change.",
  "```",
  "",
  "Expected: plans.",
  "",
  "Assertions:",
  "",
  "- **ZQ-2:** Plans.",
  "",
].join("\n");

const subjectInput = (dispatch: string) =>
  [
    "%% scenario happy",
    "",
    "%% case",
    "",
    "### Ships a change",
    "",
    "A repository with a commit ready.",
    "",
    "%% turn",
    "",
    "```text",
    "Ship the change.",
    "```",
    "",
    ...(dispatch === ""
      ? []
      : ["%% dispatch", "", "```json", dispatch, "```", ""]),
    "%% case",
    "",
    "### Plans a change",
    "",
    "%% turn",
    "",
    "```text",
    "Plan the change.",
    "```",
    "",
  ].join("\n");

const script = JSON.stringify({
  agent: [
    {
      subagent_type: "reviewer",
      result: "Verdict: FAIL. The empty list is untested.",
    },
    { subagent_type: "reviewer", result: "Verdict: PASS." },
  ],
});

interface Call {
  message: string;
  args: string[];
  config: { mcpServers: Record<string, { args: string[] }> } | undefined;
}

interface Grader {
  prompt: string;
  /** The staged `_eval/dispatch-calls.txt`, or null when there is none. */
  calls: string | null;
}

const record = (fields: object) =>
  JSON.stringify({ ts: "t", ...fields }) + "\n";

/** The log a packet reader leaves once it has served every file the prompt names. */
function readerLog(prompt: string): string {
  const paths = [
    /^Target: (\S+)/m,
    /^Pinned scenario bank: (\S+)/m,
    /^Rubric: (\S+)/m,
  ].flatMap((pattern) => {
    const found = pattern.exec(prompt)?.[1];
    return found === undefined ? [] : [found];
  });
  return (
    record({ tool: "start", files: paths.length, pageBytes: 30000 }) +
    paths
      .map((path) =>
        record({
          tool: "read_packet_file",
          path,
          page: 1,
          pages: 1,
          bytes: 1,
          sha256: "0".repeat(64),
          ok: true,
        }),
      )
      .join("")
  );
}

const flag = (args: readonly string[], name: string) =>
  args.includes(name) ? args[args.indexOf(name) + 1] : undefined;

/** Plays the subject: for a case that gets the stand-in, calls it as a host would. */
function callStandIn(config: NonNullable<Call["config"]>, prompts: string[]) {
  const server = config.mcpServers["dispatch"]!.args;
  const input = prompts
    .map((prompt, id) =>
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: {
          name: "Agent",
          arguments: {
            description: "review",
            prompt,
            subagent_type: "reviewer",
          },
        },
      }),
    )
    .join("\n");
  execFileSync(process.execPath, server, { input: input + "\n" });
}

async function run(
  t: TestContext,
  dispatch: string,
  prompts: string[],
  failedWrite = false,
  subScenarioChunkSize?: number,
) {
  const { repo, options } = minimal(t);
  put(repo, bankPath, bank);
  put(repo, subjectPath, subjectInput(dispatch));
  await buildConfiguration(options);
  const packetPrompt = readFileSync(
    join(options.outputDir, "prompt.md"),
    "utf8",
  );
  const f = lane(
    t,
    "claude",
    {
      executable: "claude",
      // One chunk at a time keeps the calls in the order of the bank's cases.
      chunkConcurrency: 1,
      ...(subScenarioChunkSize !== undefined && { subScenarioChunkSize }),
    },
    undefined,
    true,
  );
  const subjects: Call[] = [];
  const graders: Grader[] = [];
  const transport = managed((req, spec) => {
    const input = readFileSync(spec.stdin.file, "utf8");
    const message: string = req.deliveryId
      ? JSON.parse(input).message.content
      : input;
    if (req.reader !== undefined)
      writeFileSync(req.reader.log.path, readerLog(packetPrompt));
    if (message.startsWith("You are an independent read-only grader")) {
      const file = join(spec.cwd, "_eval/dispatch-calls.txt");
      const staged = readFileSync(join(spec.cwd, "_eval/bank.md"), "utf8");
      graders.push({
        prompt: message,
        calls: existsSync(file) ? readFileSync(file, "utf8") : null,
      });
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(
          req.lane,
          cardBody("claude", {
            asset: "skills/docs/SKILL.md",
            assertions: [
              {
                id: "ZQ-1",
                text: "Dispatches a fresh reviewer.",
                passed: true,
                evidence: "ok",
              },
              { id: "ZQ-2", text: "Plans.", passed: true, evidence: "ok" },
            ].filter(({ id }) => staged.includes(`**${id}:**`)),
          }),
          spec.args,
        ),
      );
      return;
    }
    const path = flag(spec.args, "--mcp-config");
    const config = path
      ? (JSON.parse(readFileSync(path, "utf8")) as Call["config"])
      : undefined;
    subjects.push({ message, args: [...spec.args], config });
    if (config?.mcpServers["dispatch"] !== undefined) {
      const log = flag(config.mcpServers["dispatch"].args, "--log")!;
      if (failedWrite)
        writeFileSync(
          log,
          record({
            seq: 1,
            tool: "Agent",
            arguments: { description: "review", prompt: "go" },
            scripted: false,
            result: "dispatch file application failed: stale file",
            error: "dispatch file application failed",
          }),
        );
      callStandIn(config, prompts);
      if (failedWrite)
        assert.deepEqual(
          parseDispatchLog(readFileSync(log, "utf8")).map(
            (call) => call.scripted,
          ),
          [false, true],
        );
    }
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, "Done.", spec.args));
  });
  const packet = options.outputDir;
  const prompt = readFileSync(join(packet, "prompt.md"));
  const result = await within(live(), f.selection, packet, prompt, 0n, {
    ...transport.deps,
  });
  if (failedWrite) {
    assert.match(
      result.err?.message ?? "",
      /dispatch file application failed in container workspace/,
    );
    assert.equal(graders.length, 0);
    assert.equal(existsSync(f.selection.scorecard!), false);
  } else assert.equal(result.err, null, result.err?.message ?? "");
  return { subjects, graders, directory: dirname(f.selection.stdout!.path) };
}

test("a failed dispatch write prevents grading and scorecard publication even after a successful retry", async (t) => {
  await run(t, script, ["retry"], true);
});

test("a case that opts in gets the stand-in's tools and server, and the case beside it gets neither", async (t) => {
  const { subjects } = await run(t, script, [
    "review commit one",
    "review the fix",
  ]);
  const [shipping, planning] = subjects;
  assert.ok(shipping!.message.includes("Ship the change."));
  assert.deepEqual(Object.keys(shipping!.config!.mcpServers), [
    "packet",
    "dispatch",
  ]);
  const allowed = shipping!.args.slice(
    shipping!.args.indexOf("--allowedTools") + 1,
  );
  assert.deepEqual(
    allowed.filter((tool) => tool.includes("dispatch")),
    ["mcp__dispatch__Agent", "mcp__dispatch__ScheduleWakeup"],
  );
  assert.match(shipping!.message, /`mcp__dispatch__Agent`/);
  assert.ok(planning!.message.includes("Plan the change."));
  assert.deepEqual(Object.keys(planning!.config!.mcpServers), ["packet"]);
  assert.ok(!planning!.args.some((arg) => arg.includes("dispatch")));
  assert.doesNotMatch(planning!.message, /mcp__dispatch/);
});

function assertScriptedCalls(grader: Grader) {
  assert.match(grader.prompt, /engine stand-in, not a real host/);
  const calls = grader.calls!;
  assert.match(
    calls,
    /case s1, call 1: Agent \(result scripted by the case \(entry 1\)\)/,
  );
  assert.match(calls, /Verdict: FAIL\. The empty list is untested\./);
  assert.match(
    calls,
    /case s1, call 2: Agent \(result scripted by the case \(entry 2\)\)/,
  );
  assert.match(calls, /Verdict: PASS\./);
  assert.match(
    calls,
    /case s1, call 3: Agent \(no result scripted: neutral placeholder\)/,
  );
  assert.match(calls, /one more look/);
}

const dispatchEvidence = (directory: string) =>
  (readdirSync(directory, { recursive: true }) as string[])
    .map((name) => name.replaceAll("\\", "/"))
    .filter((name) => name.includes(".dispatch."))
    .sort();

test("the grader gets each call with its prompt and which results the case scripted, and the log stays with the evidence", async (t) => {
  const { graders, directory } = await run(t, script, [
    "review commit one",
    "review the fix",
    "one more look",
  ]);
  assert.equal(graders.length, 2);
  const [shipping, planning] = graders;
  assertScriptedCalls(shipping!);
  assert.equal(planning!.calls, null);
  assert.doesNotMatch(planning!.prompt, /stand-in/);
  assert.deepEqual(dispatchEvidence(directory), [
    "chunks/chunk-01/claude.dispatch.s1.jsonl",
    "chunks/chunk-01/claude.dispatch.s1.script.json",
  ]);
});

test("one grader call for a case with the stand-in and a case without it still gets every call of the first", async (t) => {
  const { subjects, graders, directory } = await run(
    t,
    script,
    ["review commit one", "review the fix", "one more look"],
    false,
    0,
  );
  assert.deepEqual(
    subjects.map(({ config }) => Object.keys(config!.mcpServers)),
    [["packet", "dispatch"], ["packet"]],
  );
  assert.equal(graders.length, 1);
  assertScriptedCalls(graders[0]!);
  assert.doesNotMatch(graders[0]!.calls!, /case s2/);
  assert.deepEqual(dispatchEvidence(directory), [
    "claude.dispatch.s1.jsonl",
    "claude.dispatch.s1.script.json",
  ]);
});

test("a case that opted in and never called the tools still reports that to the grader", async (t) => {
  const { graders } = await run(t, script, []);
  assert.match(graders[0]!.calls!, /made no Agent or ScheduleWakeup call/);
});

test("a bank that opts no case in has no stand-in file, note or server anywhere", async (t) => {
  const { subjects, graders, directory } = await run(t, "", []);
  assert.equal(subjects.length, 2);
  for (const subject of subjects) {
    assert.deepEqual(Object.keys(subject.config!.mcpServers), ["packet"]);
    assert.ok(!subject.args.some((arg) => arg.includes("dispatch")));
  }
  assert.equal(graders.length, 2);
  for (const grader of graders) {
    assert.equal(grader.calls, null);
    assert.doesNotMatch(grader.prompt, /stand-in/);
  }
  assert.deepEqual(dispatchEvidence(directory), []);
});

test("a stand-in that never started fails the lane rather than grading a run with no record", async (t) => {
  await assert.rejects(async () => {
    const { repo, options } = minimal(t);
    put(repo, bankPath, bank);
    put(repo, subjectPath, subjectInput(script));
    await buildConfiguration(options);
    const packetPrompt = readFileSync(
      join(options.outputDir, "prompt.md"),
      "utf8",
    );
    const f = lane(t, "claude", { executable: "claude" }, undefined, true);
    const transport = managed((req, spec) => {
      if (req.reader !== undefined)
        writeFileSync(req.reader.log.path, readerLog(packetPrompt));
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(req.lane, "Done.", spec.args),
      );
    });
    const packet = options.outputDir;
    const result = await within(
      live(),
      f.selection,
      packet,
      readFileSync(join(packet, "prompt.md")),
      0n,
      { ...transport.deps },
    );
    if (result.err !== null) throw result.err;
  }, /dispatch stand-in never started/);
});

test("a Codex lane is refused the stand-in instead of running without it", async (t) => {
  const { repo, options } = minimal(t);
  put(repo, bankPath, bank);
  put(repo, subjectPath, subjectInput(script));
  await buildConfiguration(options);
  const f = lane(t, "codex", { executable: "codex" }, undefined, true);
  const transport = managed((req, spec) =>
    writeSync(req.stdout.fd, encodeVendorOutput(req.lane, "Done.", spec.args)),
  );
  const packet = options.outputDir;
  const result = await within(
    live(),
    f.selection,
    packet,
    readFileSync(join(packet, "prompt.md")),
    0n,
    { ...transport.deps },
  );
  assert.match(
    result.err?.message ?? "",
    /wired for a claude subject only; codex is not supported/,
  );
});
