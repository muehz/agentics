/**
 * The dispatch stand-in: an MCP stdio server with two tools shaped like the
 * host's `Agent` and `ScheduleWakeup`, so a skill's instructions about them
 * apply unchanged. It runs no subagent and arms no wakeup.
 *
 *   node src/evals/standin/server.ts --script <file> --log <file>
 *
 * Every call is appended to the log, with its full arguments. The result comes
 * from the script the case wrote, or is a neutral placeholder when the script
 * has none left. The log is the grader's record of what the subject did with
 * the tools and of which results the case scripted.
 *
 * Claude starts a new server for each turn of a conversation, so the server
 * rebuilds from the log which results earlier turns already took.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { applyFiles } from "./files.ts";
import { parseArgs } from "node:util";

import {
  dispatchWriteFailure,
  nextEntry,
  parseDispatchJson,
  parseDispatchLog,
  unscriptedResult,
  type DispatchCall,
  type DispatchScript,
  type DispatchTool,
} from "./script.ts";

const TOOLS = [
  {
    name: "Agent",
    description:
      "Launch a new agent to handle a complex, multi-step task. The agent works on its own and returns one final message, which is not shown to the user, so relay what matters. Give it a complete brief: it knows only what the prompt says.",
    inputSchema: {
      type: "object",
      properties: {
        description: {
          type: "string",
          description: "A short (3-5 word) description of the task",
        },
        prompt: {
          type: "string",
          description: "The task for the agent to perform",
        },
        subagent_type: {
          type: "string",
          description: "The type of specialized agent to use for this task",
        },
        model: {
          type: "string",
          description:
            "Optional model override for this agent. If omitted, the agent inherits this session's model.",
        },
        isolation: {
          type: "string",
          enum: ["worktree"],
          description:
            'Isolation mode. "worktree" gives the agent its own copy of the repository.',
        },
      },
      required: ["description", "prompt"],
    },
  },
  {
    name: "ScheduleWakeup",
    description:
      "Schedule when to resume work: the session is woken after the delay with the prompt you pass. Use it for a one-shot check-back on work you started elsewhere.",
    inputSchema: {
      type: "object",
      properties: {
        delaySeconds: {
          type: "number",
          description: "Seconds from now to wake up.",
        },
        reason: {
          type: "string",
          description: "One short sentence explaining the chosen delay.",
        },
        prompt: {
          type: "string",
          description: "The prompt to run on wake-up.",
        },
      },
      required: ["delaySeconds", "reason", "prompt"],
    },
  },
] as const;

/** What the server answers with, or why it refuses a call. */
interface Outcome {
  text: string;
  scripted: boolean;
  entry?: number;
  error?: string;
}

const required: Record<DispatchTool, readonly [string, "string" | "number"][]> =
  {
    Agent: [
      ["description", "string"],
      ["prompt", "string"],
    ],
    ScheduleWakeup: [
      ["delaySeconds", "number"],
      ["reason", "string"],
      ["prompt", "string"],
    ],
  };

/**
 * Holds the script and which of its results are taken. A call is recorded
 * whether or not it is valid.
 */
export class DispatchStandIn {
  private readonly taken: Record<DispatchTool, Set<number>> = {
    Agent: new Set(),
    ScheduleWakeup: new Set(),
  };
  private seq = 0;
  private readonly script: DispatchScript;
  private readonly log: string;
  private readonly container: string | undefined;

  constructor(
    script: DispatchScript,
    log: string,
    earlier: readonly DispatchCall[] = [],
    container?: string,
  ) {
    this.script = script;
    this.log = log;
    this.container = container;
    for (const call of earlier) {
      this.seq = Math.max(this.seq, call.seq);
      if (call.scripted && call.entry !== undefined)
        this.taken[call.tool].add(call.entry);
    }
  }

  call(tool: DispatchTool, args: unknown): Outcome {
    const outcome = this.answer(tool, args);
    const record: DispatchCall = {
      seq: ++this.seq,
      tool,
      arguments: args ?? null,
      scripted: outcome.scripted,
      ...(outcome.entry !== undefined && {
        entry: outcome.entry,
        files:
          tool === "Agent"
            ? this.script.agent[outcome.entry]?.files
            : undefined,
      }),
      result: outcome.text,
      ...(outcome.error !== undefined && { error: outcome.error }),
    };
    appendFileSync(this.log, JSON.stringify(record) + "\n");
    return outcome;
  }

  private answer(tool: DispatchTool, args: unknown): Outcome {
    const refusal = this.refusal(tool, args);
    if (refusal !== undefined)
      return { text: refusal, scripted: false, error: refusal };
    const given = args as Record<string, unknown>;
    const entries = tool === "Agent" ? this.script.agent : this.script.schedule;
    const type =
      tool === "Agent" && typeof given["subagent_type"] === "string"
        ? given["subagent_type"]
        : undefined;
    const index = nextEntry(
      entries,
      this.taken[tool],
      type,
      typeof given["description"] === "string"
        ? given["description"]
        : undefined,
    );
    if (index < 0) return { text: unscriptedResult[tool], scripted: false };
    const files = entries[index]!.files;
    if (files) {
      const diagnostic = this.container
        ? applyFiles(this.container, files)
        : "container required";
      if (diagnostic)
        return {
          text: dispatchWriteFailure + ": " + diagnostic,
          scripted: false,
          error: dispatchWriteFailure,
        };
    }
    this.taken[tool].add(index);
    return { text: entries[index]!.result, scripted: true, entry: index };
  }

  private refusal(tool: DispatchTool, args: unknown): string | undefined {
    if (typeof args !== "object" || args === null || Array.isArray(args))
      return "the arguments must be an object";
    const given = args as Record<string, unknown>;
    for (const [name, kind] of required[tool])
      if (typeof given[name] !== kind || given[name] === "")
        return `${name} is required and must be ${kind === "string" ? "a non-empty string" : "a number"}`;
    for (const name of ["subagent_type", "model", "isolation"])
      if (given[name] !== undefined && typeof given[name] !== "string")
        return `${name} must be a string`;
    if (given["isolation"] !== undefined && given["isolation"] !== "worktree")
      return 'isolation must be "worktree"';
    return undefined;
  }
}

function respond(id: unknown, body: object): void {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...body }) + "\n");
}

function handle(line: string, standIn: DispatchStandIn): void {
  let message: {
    id?: unknown;
    method?: unknown;
    params?: {
      protocolVersion?: unknown;
      name?: unknown;
      arguments?: unknown;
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
          serverInfo: { name: "dispatch-stand-in", version: "1.0.0" },
        },
      });
      return;
    case "tools/list":
      respond(id, { result: { tools: TOOLS } });
      return;
    case "tools/call": {
      const tool = TOOLS.find((candidate) => candidate.name === params?.name);
      if (tool === undefined) {
        respond(id, {
          result: {
            content: [{ type: "text", text: "unknown tool" }],
            isError: true,
          },
        });
        return;
      }
      const outcome = standIn.call(tool.name, params?.arguments);
      respond(id, {
        result: {
          content: [{ type: "text", text: outcome.text }],
          ...(outcome.error !== undefined && { isError: true }),
        },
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
    options: {
      container: { type: "string" },
      workspace: { type: "boolean" },
      script: { type: "string" },
      log: { type: "string" },
    },
    strict: true,
  });
  const { script, log } = values;
  if (script === undefined || log === undefined) {
    process.stderr.write("usage: server.ts --script <file> --log <file>\n");
    process.exitCode = 2;
    return;
  }
  let standIn: DispatchStandIn;
  try {
    // An earlier turn's calls are already in the log, which this turn extends.
    let earlier = "";
    try {
      earlier = readFileSync(log, "utf8");
    } catch {
      // Calls hold whole prompts, so the log is for this account alone.
      writeFileSync(log, "", { mode: 0o600 });
    }
    standIn = new DispatchStandIn(
      parseDispatchJson(
        readFileSync(script, "utf8"),
        values.workspace || values.container !== undefined,
      ),
      log,
      parseDispatchLog(earlier),
      values.container,
    );
  } catch (cause) {
    process.stderr.write(`dispatch stand-in: ${(cause as Error).message}\n`);
    process.exitCode = 2;
    return;
  }
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      if (line.trim() !== "") handle(line, standIn);
    }
  });
}

if (import.meta.main) main();
