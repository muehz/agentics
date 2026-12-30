/**
 * The workspace shell: an MCP stdio server with one tool, which runs a bash
 * command inside a subject's container.
 *
 *   node src/evals/workspace/shell-server.ts --container <name> --log <file>
 *
 * It answers newline-delimited JSON-RPC 2.0 on stdin and journals each
 * command's start and finish for workspace capture.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { parseArgs } from "node:util";

const commandTimeoutSeconds = 120;
const maxResultBytes = 30_000;

const TOOL = {
  name: "run",
  description:
    "Runs a bash command in the project's repository root and returns its combined output and exit code. Commands run in a Linux container, even if your environment reports another operating system. Each call is a new shell. There is no network. A command is stopped after 120 seconds.",
  inputSchema: {
    type: "object",
    properties: {
      command: { type: "string", description: "The bash command to run." },
    },
    required: ["command"],
  },
};

/**
 * Holds the start and the end of an output while it streams, so memory stays
 * bounded however much a command prints and the end that is returned is the
 * command's real last output, not the end of whatever was read first.
 */
export class BoundedOutput {
  private head = "";
  private tail = "";
  private dropped = 0;
  private readonly headMax: number;
  private readonly tailMax: number;

  constructor(max = maxResultBytes) {
    this.headMax = Math.floor(max / 2);
    this.tailMax = max - this.headMax;
  }

  push(text: string): void {
    const room = this.headMax - this.head.length;
    if (room > 0) {
      this.head += text.slice(0, room);
      text = text.slice(room);
    }
    this.tail += text;
    if (this.tail.length > this.tailMax) {
      this.dropped += this.tail.length - this.tailMax;
      this.tail = this.tail.slice(-this.tailMax);
    }
  }

  /** The whole output if it fits, else its start, a count of the rest, and its end. */
  result(): string {
    if (this.dropped === 0) return this.head + this.tail;
    return `${this.head}\n[... ${this.dropped} characters omitted ...]\n${this.tail}`;
  }
}

/** Keeps the start and the end of an output too long to return whole. */
export function boundOutput(text: string, max = maxResultBytes): string {
  const bound = new BoundedOutput(max);
  bound.push(text);
  return bound.result();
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
        "--env",
        "BASH_ENV=",
        "--env",
        "ENV=",
        container,
        "timeout",
        "--kill-after=5",
        String(commandTimeoutSeconds),
        "bash",
        "--noprofile",
        "--norc",
        "-c",
        // One stream, so output arrives in the order the command wrote it.
        `exec 2>&1\n${command}`,
      ],
      { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    const output = new BoundedOutput();
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => output.push(chunk));
    child.stderr.on("data", (chunk: string) => output.push(chunk));
    child.on("error", (error) =>
      resolve({ exit: null, output: String(error) }),
    );
    child.on("close", (exit) => resolve({ exit, output: output.result() }));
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
      // Journal before spawning. A restart can reuse a request ID and log,
      // but must never complete a previous server's interrupted command.
      const invocation = randomUUID();
      appendFileSync(
        log,
        JSON.stringify({ event: "start", id: invocation, command }) + "\n",
      );
      const { exit, output: bounded } = await exec(container, command);
      appendFileSync(
        log,
        JSON.stringify({
          event: "finish",
          id: invocation,
          exit,
          output: bounded,
        }) + "\n",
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
