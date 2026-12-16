import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseCycleArgs } from "../cli/cycle-flags.ts";
import { encodeVendorOutput } from "../compare/shims/vendor-output.ts";
import { defaultGraderModel, resolveGraderModel } from "../cycle/config.ts";
import { checkDelivery } from "../reader/delivery.ts";
import { CoverageError } from "../reader/coverage.ts";
import { footer, header } from "../reader/paging.ts";
import { FailureKind } from "../runs/failure.ts";
import {
  bankPath,
  cardBody,
  completeLog,
  identityPrompt,
  kindOf,
  lane as runLane,
  live,
  managed,
  readerPrompt,
  rubric,
  sha,
  sourcePacket,
  target,
} from "../run/run-harness.ts";
import { within } from "../run/run.ts";
import { buildArgv, readerMcpConfig, workspaceSupportError } from "./argv.ts";
import { resolvedModel } from "./resolved-model.ts";
import {
  detectAgyCompaction,
  extractAgyStructuredOutput,
  extractProviderOutput,
  readOutput,
} from "./response.ts";
import { applyRunSchema, type SchemaRequest } from "./schema.ts";
import type { ProviderRequest } from "./types.ts";

function agyRequest(overrides: Partial<ProviderRequest> = {}): ProviderRequest {
  return {
    lane: "agy",
    model: "gemini-4-hydrogen",
    packetDir: "/packet",
    promptFile: "/packet/prompt.md",
    artifactWrites: [],
    timeoutMs: 60_000,
    stdout: { path: "/out/agy.stdout", fd: 10 },
    stderr: { path: "/out/agy.stderr", fd: 11 },
    ...overrides,
  };
}

test("agy buildArgv configures stream-json, effort, json-schema, read-only rules, and fails closed on artifacts", () => {
  const readOnly = buildArgv(
    agyRequest({
      effort: "medium",
      outputSchemaPath: "/out/agy.schema.json",
      reader: {
        script: "/reader/server.ts",
        pageBytes: 8000,
        log: { path: "/out/agy.reader.jsonl", fd: 12 },
        mcpConfig: { path: "/out/agy.mcp.json", fd: 13 },
      },
    }),
    "win32",
    "/staged",
  );
  assert.deepEqual(readOnly.slice(0, 11), [
    "--model",
    "gemini-4-hydrogen",
    "--effort",
    "medium",
    "--disable-slash-commands",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--json-schema",
    "/out/agy.schema.json",
  ]);
  const settingsIdx = readOnly.indexOf("--settings");
  assert.ok(settingsIdx >= 0);
  const settings = JSON.parse(readOnly[settingsIdx + 1]!);
  assert.equal(settings.toolPermission, "request-review");
  assert.equal(settings.allowNonWorkspaceAccess, false);
  assert.deepEqual(settings.permissions.allow, ["mcp(packet/*)"]);
  assert.deepEqual(settings.permissions.deny, [
    "command(*)",
    "read_file(*)",
    "write_file(*)",
    "read_url(*)",
    "execute_url(*)",
  ]);

  assert.throws(
    () =>
      buildArgv(
        agyRequest({
          artifactWrites: ["outputs/report.md"],
          reader: {
            script: "/reader/server.ts",
            pageBytes: 8000,
            log: { path: "/out/agy.reader.jsonl", fd: 12 },
            mcpConfig: { path: "/out/agy.mcp.json", fd: 13 },
          },
        }),
        "linux",
        "/staged",
      ),
    /agy cannot confine writes to declared outputs/,
  );
});

test("agy readerMcpConfig marks packet reader tools eager and fails closed on Workspace scenarios", () => {
  const config = JSON.parse(
    readerMcpConfig(
      agyRequest({
        reader: {
          script: "/reader/server.ts",
          pageBytes: 8000,
          log: { path: "/out/agy.reader.jsonl", fd: 12 },
          mcpConfig: { path: "/out/agy.mcp.json", fd: 13 },
        },
      }),
      "/staged",
    ),
  );
  assert.deepEqual(config.mcpServers.packet.enabledTools, [
    "list_packet_files",
    "read_packet_file",
  ]);
  assert.deepEqual(config.mcpServers.packet.tools, {
    list_packet_files: { eager: true },
    read_packet_file: { eager: true },
  });
  assert.match(
    workspaceSupportError("agy", "linux") ?? "",
    /agy cannot confine/,
  );
  assert.throws(
    () => buildArgv(agyRequest({ workspaceExecution: true }), "linux"),
    /agy cannot confine/,
  );
});

test("agy response parsing extracts response, structured_output, resolvedModel, and compaction signals", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "agentics-agy-resp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const stream = Buffer.from(
    [
      JSON.stringify({
        event: "init",
        conversation_id: "c1",
        init: { model: "gemini-4-neon-medium" },
      }),
      JSON.stringify({
        event: "step_update",
        step_update: { step_type: "agent_response", state: "DONE" },
      }),
      JSON.stringify({
        event: "result",
        result: {
          status: "SUCCESS",
          response: '{"ok":true}\n',
          structured_output: { ok: true },
        },
      }),
    ].join("\n") + "\n",
  );
  assert.equal(resolvedModel("agy", stream), "gemini-4-neon-medium");
  assert.equal(detectAgyCompaction(stream), null);
  assert.equal(
    extractProviderOutput("agy", stream).final.toString("utf8"),
    '{"ok":true}\n',
  );
  assert.equal(
    extractAgyStructuredOutput(stream).toString("utf8"),
    '{"ok":true}',
  );

  const stdoutPath = join(dir, "agy.stdout");
  writeFileSync(stdoutPath, stream);
  const read = await readOutput({
    lane: "agy",
    stdoutPath,
    outputSchemaPath: join(dir, "agy.schema.json"),
  });
  assert.equal(read.final.toString("utf8"), '{"ok":true}');

  const compacted = Buffer.from(
    JSON.stringify({
      event: "step_update",
      step_update: { step_type: "context_compaction", state: "DONE" },
    }) + "\n",
  );
  assert.match(detectAgyCompaction(compacted) ?? "", /context_compaction/);

  const errored = Buffer.from(
    JSON.stringify({
      event: "result",
      result: { status: "ERROR", response: "", error: "quota exceeded" },
    }) + "\n",
  );
  assert.throws(() => extractProviderOutput("agy", errored), /quota exceeded/);
});

test("agy delivery check verifies full 8,000-byte packet pages in step_update tool output", () => {
  const log = `${JSON.stringify({
    tool: "read_packet_file",
    path: "skills/demo/SKILL.md",
    page: 1,
    pages: 1,
    bytes: 12,
    sha256: "a".repeat(64),
    ok: true,
  })}\n`;
  const fullOutput = `${header("skills/demo/SKILL.md", 1, 1, 1, 12, 12, "a".repeat(64))}\nhello world!\n${footer(1, 1)}`;
  const goodStream =
    JSON.stringify({
      event: "step_update",
      step_update: {
        state: "DONE",
        step_type: "tool",
        tool_name: "mcp_packet_read_packet_file",
        tool_info: { output: fullOutput },
      },
    }) + "\n";
  checkDelivery("agy", log, goodStream);

  const truncatedStream =
    JSON.stringify({
      event: "step_update",
      step_update: {
        state: "DONE",
        step_type: "tool",
        tool_name: "mcp_packet_read_packet_file",
        tool_info: {
          output: `${header("skills/demo/SKILL.md", 1, 1, 1, 12, 12, "a".repeat(64))}\n[spilled to file]`,
        },
      },
    }) + "\n";
  assert.throws(
    () => checkDelivery("agy", log, truncatedStream),
    (err: unknown) =>
      err instanceof CoverageError && err.kind === FailureKind.IncompleteRead,
  );
});

test("agy defaults Gemini 4 Hydrogen subjects to Gemini 4 Neon graders and parses CLI flags", async (t) => {
  assert.equal(defaultGraderModel("agy", "gemini-4-hydrogen"), "gemini-4-neon");
  assert.equal(
    defaultGraderModel("agy", "gemini-4-hydrogen-medium"),
    "gemini-4-neon-medium",
  );
  assert.equal(
    defaultGraderModel("agy", "gemini-4-neon-high"),
    "gemini-4-neon-high",
  );
  assert.equal(
    resolveGraderModel(
      "agy",
      "gemini-4-hydrogen",
      { wasSet: false, value: "" },
      { AGENTICS_EVAL_AGY_GRADER: "gemini-4-neon-xhigh" },
    ),
    "gemini-4-neon-xhigh",
  );

  const repo = mkdtempSync(join(tmpdir(), "agentics-agy-flags-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  mkdirSync(join(repo, ".claude-plugin"), { recursive: true });
  writeFileSync(join(repo, ".claude-plugin", "plugin.json"), "{}");
  const parsed = parseCycleArgs(
    [
      "--skill",
      "demo",
      "--repo",
      repo,
      "--out",
      join(repo, "out"),
      "--agy",
      "gemini-4-hydrogen",
      "--agy-effort",
      "medium",
      "--agy-grader-effort",
      "high",
    ],
    {},
    repo,
  );
  assert.equal("status" in parsed, false);
  if (!("status" in parsed)) {
    assert.deepEqual(parsed.providers, [
      {
        name: "agy",
        model: "gemini-4-hydrogen",
        graderModel: "gemini-4-neon",
        effort: "medium",
        graderEffort: "high",
      },
    ]);
  }

  // applyRunSchema writes agy.schema.json beside stdout.
  const out = join(repo, "schema-out");
  mkdirSync(out);
  const schemaReq: SchemaRequest = {
    lane: "agy",
    stdout: { path: join(out, "agy.grader.stdout.txt") },
  };
  const applied = await applyRunSchema(
    schemaReq,
    Buffer.from('{"type":"object"}'),
  );
  assert.ok(applied.outputSchemaPath?.endsWith("agy.schema.json"));
});

test("within runs agy two-stage Hydrogen->Neon evaluation, writes .agents/mcp_config.json, and rejects compaction", async (t) => {
  const fullPrompt = Buffer.concat([identityPrompt, readerPrompt]);
  const f = runLane(
    t,
    "agy",
    {
      model: "gemini-4-hydrogen",
      graderModel: "gemini-4-neon",
      effort: "medium",
      graderEffort: "high",
    },
    undefined,
    true,
  );
  const packet = sourcePacket(f.dir, fullPrompt);
  const seenPrompts: string[] = [];
  const seenModels: string[] = [];
  const seenMcpConfig: boolean[] = [];
  const provider = managed((req, spec, index) => {
    seenModels.push(req.model);
    const stdinBytes = readFileSync(spec.stdin.file, "utf8").trim();
    const frame = JSON.parse(stdinBytes);
    assert.equal(frame.event, "user");
    assert.equal(typeof frame.message?.content, "string");
    seenPrompts.push(frame.message.content);
    const workspaceMcp = join(spec.cwd, ".agents", "mcp_config.json");
    seenMcpConfig.push(
      readFileSync(workspaceMcp, "utf8").includes('"eager":true'),
    );
    if (req.reader) writeFileSync(req.reader.log.path, completeLog);
    const deliveredPages = [
      { path: target, page: 1, pages: 1 },
      { path: bankPath, page: 1, pages: 2 },
      { path: bankPath, page: 2, pages: 2 },
      { path: rubric, page: 1, pages: 1 },
    ]
      .map((entry) =>
        JSON.stringify({
          event: "step_update",
          step_update: {
            state: "DONE",
            step_type: "tool",
            tool_name: "mcp_packet_read_packet_file",
            tool_info: {
              output: `${header(entry.path, entry.page, entry.pages, 1, 10, 10, sha)}\nbody\n${footer(entry.page, entry.pages)}`,
            },
          },
        }),
      )
      .join("\n");
    const body =
      index === 0
        ? "subject answer"
        : cardBody("agy", { requested_model: "gemini-4-hydrogen" });
    writeSync(
      req.stdout.fd,
      Buffer.concat([
        Buffer.from(`${deliveredPages}\n`),
        encodeVendorOutput("agy", body, spec.args),
      ]),
    );
  });

  const result = await within(
    live(),
    f.selection,
    packet,
    fullPrompt,
    0n,
    provider.deps,
  );
  assert.equal(result.err, null);
  assert.deepEqual(seenModels, ["gemini-4-hydrogen", "gemini-4-neon"]);
  assert.deepEqual(seenMcpConfig, [true, true]);
  assert.equal(seenPrompts.length, 2);
  assert.equal(f.published.length, 1);
  assert.equal(f.published[0]!.card.provider, "agy");
  assert.equal(f.published[0]!.card.requestedModel, "gemini-4-hydrogen");
  assert.equal(f.published[0]!.card.graderModel, "gemini-4-neon");
  assert.equal(
    f.published[0]!.card.grading?.subject.resolved_model,
    "gemini-4-hydrogen",
  );
  assert.equal(
    f.published[0]!.card.grading?.grader.resolved_model,
    "gemini-4-neon",
  );

  // Compaction fails the lane with FailureKind.Truncated.
  const f2 = runLane(t, "agy", { model: "gemini-4-hydrogen" }, undefined, true);
  const packet2 = sourcePacket(f2.dir, fullPrompt);
  const compactedProvider = managed((req, spec) => {
    if (req.reader) writeFileSync(req.reader.log.path, completeLog);
    const compactionEvent = JSON.stringify({
      event: "step_update",
      step_update: { state: "DONE", step_type: "context_compaction" },
    });
    writeSync(
      req.stdout.fd,
      Buffer.concat([
        Buffer.from(`${compactionEvent}\n`),
        encodeVendorOutput("agy", "compacted answer", spec.args),
      ]),
    );
  });
  const compactedResult = await within(
    live(),
    f2.selection,
    packet2,
    fullPrompt,
    0n,
    compactedProvider.deps,
  );
  assert.equal(kindOf(compactedResult.err), FailureKind.Truncated);
  assert.match(compactedResult.err?.message ?? "", /compacted/);
  assert.equal(f2.published.length, 0);
});
