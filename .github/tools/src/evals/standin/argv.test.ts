import assert from "node:assert/strict";
import { test } from "node:test";

import { buildArgv, readerMcpConfig } from "../provider/argv.ts";
import type { ProviderRequest } from "../provider/types.ts";

const dispatch = {
  script: "standin-server.ts",
  scriptFile: "script.json",
  log: "calls.jsonl",
};

function request(
  lane: ProviderRequest["lane"],
  options: {
    shell?: boolean;
    workspace?: boolean;
    dispatch?: boolean;
    artifact?: boolean;
  } = {},
): ProviderRequest {
  return {
    lane,
    model: "m",
    packetDir: "packet",
    promptFile: "prompt",
    executable: "cli",
    artifactWrites: options.artifact ? ["outputs/a.md"] : [],
    timeoutMs: 1000,
    stdout: { path: "out", fd: -1 },
    stderr: { path: "err", fd: -1 },
    reader: {
      script: "reader.ts",
      pageBytes: 1000,
      log: { path: "reader.jsonl", fd: -1 },
      mcpConfig: { path: "mcp.json", fd: -1 },
    },
    ...(options.shell && {
      workspaceShell: {
        script: "shell-server.ts",
        container: "box",
        log: "commands.jsonl",
      },
    }),
    ...(options.workspace && {
      workspaceExecution: true as const,
      workingDirectory: "repo",
    }),
    ...(options.dispatch && { dispatch }),
  };
}

const allowed = (argv: string[]) =>
  argv.slice(argv.indexOf("--allowedTools") + 1);
const servers = (req: ProviderRequest) =>
  Object.keys(
    (JSON.parse(readerMcpConfig(req, "/s")) as { mcpServers: object })
      .mcpServers,
  );

const reader = [
  "mcp__packet__list_packet_files",
  "mcp__packet__read_packet_file",
];
const stand = ["mcp__dispatch__Agent", "mcp__dispatch__ScheduleWakeup"];

test("a read-only subject that does not opt in keeps its pinned tools and servers", () => {
  const argv = buildArgv(request("claude"), "linux", "/s");
  assert.equal(argv[argv.indexOf("--tools") + 1], "");
  assert.deepEqual(allowed(argv), reader);
  assert.deepEqual(servers(request("claude")), ["packet"]);
});

test("a container subject that does not opt in keeps exactly the reader and the shell", () => {
  const argv = buildArgv(request("claude", { shell: true }), "win32", "/s");
  assert.equal(argv[argv.indexOf("--tools") + 1], "");
  assert.deepEqual(allowed(argv), [...reader, "mcp__repo__run"]);
  assert.deepEqual(servers(request("claude", { shell: true })), [
    "packet",
    "repo",
  ]);
});

test("a native workspace subject that does not opt in keeps its pinned allowances", () => {
  const argv = buildArgv(request("claude", { workspace: true }), "linux", "/s");
  assert.ok(!argv.some((arg) => arg.includes("dispatch")));
  assert.ok(argv.includes("--disallowedTools"));
});

test("a read-only subject that opts in gets the two stand-in tools and no built-in tool", () => {
  const argv = buildArgv(request("claude", { dispatch: true }), "linux", "/s");
  assert.equal(argv[argv.indexOf("--tools") + 1], "");
  assert.deepEqual(allowed(argv), [...reader, ...stand]);
  assert.deepEqual(servers(request("claude", { dispatch: true })), [
    "packet",
    "dispatch",
  ]);
});

test("a container subject that opts in gets the reader, the shell and the stand-in, and nothing else", () => {
  const req = request("claude", { shell: true, dispatch: true });
  const argv = buildArgv(req, "win32", "/s");
  assert.equal(argv[argv.indexOf("--tools") + 1], "");
  assert.deepEqual(allowed(argv), [...reader, "mcp__repo__run", ...stand]);
  assert.deepEqual(servers(req), ["packet", "dispatch", "repo"]);
});

test("a native workspace subject that opts in keeps the host Agent denied and allows the stand-in", () => {
  const argv = buildArgv(
    request("claude", { workspace: true, dispatch: true }),
    "linux",
    "/s",
  );
  const denied = argv.slice(
    argv.indexOf("--disallowedTools") + 1,
    argv.indexOf("--permission-mode"),
  );
  assert.ok(denied.includes("Agent"));
  assert.ok(denied.includes("Task"));
  for (const tool of stand) assert.ok(argv.includes(tool));
  assert.equal(
    argv[argv.indexOf("--tools") + 1],
    "Bash,Read,Edit,Write,Glob,Grep",
  );
});

test("the stand-in server is started with its script and log paths", () => {
  const config = JSON.parse(
    readerMcpConfig(request("claude", { dispatch: true }), "/s"),
  ) as { mcpServers: Record<string, { args: string[] }> };
  assert.deepEqual(config.mcpServers["dispatch"]!.args, [
    "standin-server.ts",
    "--script",
    "script.json",
    "--log",
    "calls.jsonl",
  ]);
});

for (const lane of ["codex", "copilot", "agy"] as const)
  test(`${lane} is refused the stand-in instead of running without it`, () => {
    assert.throws(
      () => buildArgv(request(lane, { dispatch: true }), "linux", "/s"),
      /claude subject only/,
    );
    assert.throws(
      () => readerMcpConfig(request(lane, { dispatch: true }), "/s"),
      /claude subject only/,
    );
  });

test("the stand-in is refused beside declared artifact writes", () => {
  assert.throws(
    () =>
      buildArgv(
        request("claude", { dispatch: true, artifact: true }),
        "linux",
        "/s",
      ),
    /artifact writes/,
  );
});

test("the stand-in is refused without the packet reader", () => {
  const { reader: _reader, ...bare } = request("claude", { dispatch: true });
  assert.throws(() => buildArgv(bare, "linux"), /packet reader/);
});

test("native workspace dispatch enables prefix matching without a container", () => {
  const config = JSON.parse(
    readerMcpConfig(
      request("claude", { workspace: true, dispatch: true }),
      "/s",
    ),
  ) as { mcpServers: { dispatch: { args: string[] } } };
  assert.deepEqual(config.mcpServers.dispatch.args.slice(5), ["--workspace"]);
});

test("only the workspace shell supplies the dispatch container", () => {
  const config = JSON.parse(
    readerMcpConfig(request("claude", { shell: true, dispatch: true }), "/s"),
  ) as { mcpServers: { dispatch: { args: string[] } } };
  assert.deepEqual(config.mcpServers.dispatch.args.slice(-2), [
    "--container",
    "box",
  ]);
});
