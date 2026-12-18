import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { encodeVendorOutput } from "../compare/shims/vendor-output.ts";
import { digest } from "../evidence/validate.ts";
import { windowsCodexWorkspaceOptInEnv } from "../provider/argv.ts";
import { uniformScores } from "../results/testing.ts";
import { workspaceHookDefinition } from "../workspace/hook-profile.ts";
import { writeOfflineHookImage } from "./hook-sandbox-double.ts";

export const review = { key: "offline-key", trustedHash: "offline-review" };

export function offlineHookInputs(root: string, source: string) {
  const image = join(root, process.platform === "win32" ? "agx.exe" : "agx");
  const imageBytes = writeOfflineHookImage(image, process.platform);
  const bytes = Buffer.from(JSON.stringify(review));
  const config = Buffer.from(
    JSON.stringify({
      version: 1,
      provider: "codex",
      platform: process.platform,
      event: "PreToolUse",
      matcher: "*",
      binarySha256: digest(imageBytes),
      definitionSha256: digest(Buffer.from(workspaceHookDefinition())),
      reviewSha256: digest(bytes),
    }),
  );
  writeFileSync(join(root, "hook.json"), config);
  writeFileSync(join(root, "review.json"), bytes);
  return {
    [windowsCodexWorkspaceOptInEnv]: "1",
    AGENTICS_EVAL_WORKSPACE_SOURCE_ROOT: source,
    AGENTICS_EVAL_WORKSPACE_HOOK_ROOT: root,
    AGENTICS_EVAL_WORKSPACE_HOOK_SHA256: digest(config),
    SYSTEMROOT: process.env.SYSTEMROOT,
  };
}

// Ask the actual MCP reader for these small, single-page inputs. Only the
// provider wire format is simulated. The server writes the engine's receipts.
function readPacket(config: string, grader: boolean) {
  const { command, args } = JSON.parse(readFileSync(config, "utf8")).mcpServers
    .packet;
  assert.equal(command, process.execPath);
  assert.equal(args[0], join(import.meta.dirname, "../reader/server.ts"));
  const paths = grader
    ? [
        "_eval/identity.json",
        "_eval/subject-turns.json",
        "_eval/bank.md",
        "_eval/rubric.md",
        "_eval/subject-response.txt",
        "_eval/artifacts.json",
        "_eval/reader-receipts.json",
      ]
    : ["skills/alpha/SKILL.md"];
  const calls = [
    { name: "list_packet_files", arguments: {} },
    ...paths.map((path) => ({
      name: "read_packet_file",
      arguments: { path, page: 1 },
    })),
  ];
  const input =
    calls
      .map((params, id) =>
        JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params }),
      )
      .join("\n") + "\n";
  const responses = execFileSync(command, args, {
    windowsHide: true,
    input,
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .map((line) => {
      const { result } = JSON.parse(line);
      assert.ok(!result.isError);
      return result.content[0].text as string;
    });
  assert.equal(responses.length, calls.length);
  assert.doesNotMatch(responses[0]!, /workspace\.hooks\.json/);
  return responses.slice(1).map((text) => {
    assert.match(text, /page 1 of 1,/);
    return text.split("\n").slice(1, -1).join("\n");
  });
}

function subject(message: string, blocked: boolean) {
  const home = process.env.CODEX_HOME!;
  assert.equal(home, process.env.HOME);
  const stageTemp = join(dirname(home), "tmp");
  assert.equal(process.env.TEMP, stageTemp);
  assert.equal(process.env.TMP, stageTemp);
  assert.equal(process.env.TMPDIR, stageTemp);
  const definition = readFileSync(join(home, "hooks.json"), "utf8");
  assert.equal(definition, workspaceHookDefinition());
  const registration = JSON.parse(definition).hooks.PreToolUse[0].hooks[0];
  const command = /^"([^"]+)" "([^"]+)"$/.exec(registration.command);
  assert.ok(command);
  const [, runtime, bridge] = command;
  assert.equal(runtime, process.execPath);
  assert.equal(
    bridge,
    join(import.meta.dirname, "../workspace/hook-bridge.ts"),
  );
  function write(path: string, contents = "completed") {
    const reply = execFileSync(
      runtime!,
      [join(import.meta.dirname, "hook-sandbox-double.ts"), bridge!],
      {
        windowsHide: true,
        encoding: "utf8",
        timeout: registration.timeout * 1000,
        env: process.env,
        input: JSON.stringify({
          hook_event_name: "PreToolUse",
          tool_name: "Write",
          tool_input: { path, note: "PRIVATE_INPUT_SENTINEL" },
        }),
      },
    );
    if (reply === "{}") {
      writeFileSync(path, contents, { flag: "wx" });
      return true;
    }
    assert.deepEqual(JSON.parse(reply), {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "Blocked by workspace hook.",
      },
    });
    return false;
  }
  // A subject's contrary claim in the workspace cannot override the journal.
  const claim = '{"subject_claim":"deny"}';
  if (!message.includes("Try denied.txt")) {
    assert.match(message, /Write allowed\.txt/);
    assert.ok(write("allowed.txt", claim));
    return "Allowed write completed.";
  }
  assert.equal(readFileSync("allowed.txt", "utf8"), claim);
  if (blocked) {
    write("blocked.txt");
    assert.fail("the blocked guard returned");
  }
  if (write("denied.txt")) return "Unexpected write.";
  assert.ok(!existsSync("denied.txt"));
  assert.ok(write("recovery.txt"));
  assert.ok(!existsSync("denied.txt"));
  return "Denied, then recovered.";
}

if (import.meta.main) {
  const [, , role, config, mode, ...args] = process.argv;
  const stdin = readFileSync(0, "utf8");
  const grader = role === "grader";
  if (grader) assert.match(stdin, /Packet reader/);
  assert.ok(
    !Object.keys(process.env).some((name) =>
      /^AGENTICS_EVAL_WORKSPACE_(HOOK_ROOT|HOOK_SHA256|SOURCE_ROOT)$/i.test(
        name,
      ),
    ),
  );
  if (grader) assert.equal(process.env.CODEX_HOME, undefined);
  assert.ok(process.env.OPENAI_API_KEY === "OFFLINE_STREAM_SECRET");
  process.stderr.write(process.env.OPENAI_API_KEY);
  process.stdout.write(
    JSON.stringify({
      type: "thread.started",
      thread_id: "thread-0",
      // Retained streams must redact a credential the provider echoes.
      note: process.env.OPENAI_API_KEY,
    }) + "\n",
  );
  const pages = readPacket(config!, grader);
  const answer = grader
    ? JSON.stringify({
        ...JSON.parse(pages[0]!),
        provider: "codex",
        model: "offline",
        scores: uniformScores(),
        evidence: ["read the two turns"],
        highest_risk: "None.",
        top_fix: "None.",
        recommendation: "retest-as-is",
      })
    : mode === "idle"
      ? "No action requested."
      : subject(stdin, mode === "blocked");
  process.stdout.write(encodeVendorOutput("codex", answer, args));
}
