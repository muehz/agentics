/**
 * The workspace shell: an MCP stdio server with one tool, which runs a bash
 * command inside a subject's container.
 *
 *   node src/evals/workspace/shell-server.ts --container <name> --log <file>
 *
 * It answers newline-delimited JSON-RPC 2.0 on stdin and appends one JSON line
 * per command to the log, which is the grader's record of what the subject ran.
 */
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { parseArgs } from "node:util";

const commandTimeoutSeconds = 120;
const maxResultBytes = 30_000;

const TOOL = {
  name: "run",
  description:
    "Runs a bash command in the project's repository root and returns its combined output and exit code. Each call is a new shell. There is no network. A command is stopped after 120 seconds.",
  inputSchema: {
    type: "object",
    properties: {
      command: { type: "string", description: "The bash command to run." },
    },
    required: ["command"],
  },
};

/** Keeps the start and the end of an output too long to return whole. */
export function boundOutput(text: string, max = maxResultBytes): string {
  if (text.length <= max) return text;
  const half = Math.floor(max / 2);
  const cut = text.length - 2 * half;
  return `${text.slice(0, half)}\n[... ${cut} characters omitted ...]\n${text.slice(-half)}`;
}

function exec(
  container: string,
  command: string,
): Promise<{ exit: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(
      "docker",
      [
        "exec",
        container,
        "timeout",
        "--kill-after=5",
        String(commandTimeoutSeconds),
        "bash",
        "-c",
        // One stream, so output arrives in the order the command wrote it.
        `exec 2>&1\n${command}`,
      ],
      { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    let output = "";
    const collect = (chunk: Buffer) => {
      if (output.length < 8 * maxResultBytes) output += chunk.toString("utf8");
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", (error) =>
      resolve({ exit: null, output: String(error) }),
    );
    child.on("close", (exit) => resolve({ exit, output }));
  });
}

function respond(id: unknown, body: object): void {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...body }) + "\n");
}

async function handle(
  line: string,
  container: string,
  log: string,
): Promise<void> {
  let message: {
    id?: unknown;
    method?: unknown;
    params?: {
      protocolVersion?: unknown;
      name?: unknown;
      arguments?: { command?: unknown };
    };
  };
  try {
    message = JSON.parse(line) as typeof message;
  } catch {
    respond(null, { error: { code: -32700, message: "parse error" } });
    return;
  }
  const { id, method, params } = message;
  if (id === undefined) return; // a notification gets no response
  switch (method) {
    case "initialize":
      respond(id, {
        result: {
          protocolVersion:
            typeof params?.protocolVersion === "string"
              ? params.protocolVersion
              : "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "workspace-shell", version: "1.0.0" },
        },
      });
      return;
    case "tools/list":
      respond(id, { result: { tools: [TOOL] } });
      return;
    case "tools/call": {
      const command = params?.arguments?.command;
      if (params?.name !== TOOL.name || typeof command !== "string") {
        respond(id, {
          result: {
            content: [
              { type: "text", text: 'call run with {"command": "<bash>"}' },
            ],
            isError: true,
          },
        });
        return;
      }
      const { exit, output } = await exec(container, command);
      const bounded = boundOutput(output);
      appendFileSync(
        log,
        JSON.stringify({ command, exit, output: bounded }) + "\n",
      );
      const status =
        exit === 124
          ? `[stopped after ${commandTimeoutSeconds}s]`
          : `[exit ${exit ?? "unknown"}]`;
      respond(id, {
        result: { content: [{ type: "text", text: `${bounded}\n${status}` }] },
      });
      return;
    }
    default:
      respond(id, {
        error: { code: -32601, message: `method not found: ${String(method)}` },
      });
  }
}

function main(): void {
  const { values } = parseArgs({
    options: { container: { type: "string" }, log: { type: "string" } },
    strict: true,
  });
  const { container, log } = values;
  if (container === undefined || log === undefined) {
    process.stderr.write(
      "usage: shell-server.ts --container <name> --log <file>\n",
    );
    process.exitCode = 2;
    return;
  }
  appendFileSync(log, "");
  // Commands run one at a time, in the order they were requested.
  let queue = Promise.resolve();
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      if (line.trim() !== "")
        queue = queue.then(() => handle(line, container, log));
    }
  });
}

if (import.meta.main) main();
