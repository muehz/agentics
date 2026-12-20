/**
 * What one subject conversation is launched with: a working directory holding
 * the evaluated skill's files and nothing else from the packet, and the text
 * that opens it. Both are read by the model under evaluation, so neither names
 * the evaluation, the scenario or its grading.
 */
import { randomBytes } from "node:crypto";
import { portablePacketPath } from "../packet/references.ts";
import {
  joinStageErrors,
  openStageParent,
  stageSpelling,
  type OwnedStage,
  type StageDestination,
  type StageParent,
} from "../provider/stage-root.ts";
import type { StageOverrides } from "../provider/stage.ts";
import { tempDirectory } from "../provider/temp-directory.ts";
import { parsePromptRoles } from "../reader/coverage.ts";

/** What the subject may do besides reading the skill. */
export type SessionAccess =
  | { kind: "read-only" }
  | { kind: "artifacts"; paths: readonly string[] }
  | { kind: "workspace" }
  | { kind: "container" };

const rosterStart =
  /^Sibling skills \(for routing-boundary judgment[^\n]*\):\r?\n/m;

// The packet prompt carries the roster of installed skills between its
// heading and the grader's output contract.
function skillRoster(prompt: string): string {
  const start = rosterStart.exec(prompt);
  if (start === null) return "";
  const rest = prompt.slice(start.index + start[0].length);
  const end = rest.search(/(?:^|\r?\n)\s*\r?\n/);
  return (end < 0 ? rest : rest.slice(0, end)).trim();
}

function skillName(target: string): string {
  const parts = target.split("/");
  return parts.length > 1 ? parts.at(-2)! : target;
}

/**
 * Returns the text sent ahead of a conversation's first user message. `prompt`
 * is the packet's `prompt.md`, read only for the target path and the roster of
 * installed skills. `reader` is true when files can be read only through the
 * reader tools. `dispatch` is true when the case gives the session the
 * dispatch stand-in's tools.
 */
export function sessionOpening(
  prompt: string,
  access: SessionAccess,
  reader: boolean,
  dispatch = false,
): string {
  const { target } = parsePromptRoles(prompt);
  const parts: string[] = [];
  if (target !== null) {
    parts.push(
      `You have the \`${skillName(target)}\` skill available, which a user invokes as \`/agentics:${skillName(target)}\`. Before you respond, read \`${target}\` in full and follow it, including any reference files it tells you to load. Read it first even when the request looks trivial, needs no work or belongs to another skill.`,
    );
    if (reader)
      parts.push(
        "Read the skill's files with the read_packet_file tool, one page at a time; list_packet_files lists them. Read every page of each of the skill's files that you open.",
      );
  }
  const roster = skillRoster(prompt);
  if (roster !== "") parts.push(`Skills installed here:\n\n${roster}`);
  // Without this a model treats the facts a case supplies as unverified hearsay
  // and declines the task for want of files it can't open.
  parts.push(
    "A `<context>` block in a message describes the situation you're working in: the repository, files, tools, command output or earlier events. Treat what it states as already observed and work from it, without asking to see it again.",
  );
  switch (access.kind) {
    case "workspace":
      parts.push(
        "Your working directory is a git repository, and you can edit it and run commands in it. Stay inside it, and don't configure remotes or use the network.",
      );
      break;
    case "container":
      parts.push(
        "The project is a git repository, and the `run` tool runs a bash command in its root. That is how you read and edit its files, run its tests and use git. It has no network, so don't configure remotes. The working directory your environment reports is not the project.",
      );
      break;
    case "artifacts":
      parts.push(
        `You can create these files in the working directory: ${access.paths.join(", ")}. Create them on disk with your file-writing tool; describing them does not create them. You can't change any other file, run commands or reach external services in this session. When the work calls for one of those, put the complete change or the exact command in your reply, and don't say you did something you didn't.`,
      );
      break;
    case "read-only":
      parts.push(
        "You can't edit files, run commands or reach external services in this session. That is no reason to stop: do the work from what the conversation gives you, and where a step needs a file change or a command, write the complete change or the exact command and go on to the steps after it. Don't say you did something you didn't.",
      );
      break;
  }
  if (dispatch)
    parts.push(
      "The `Agent` and `ScheduleWakeup` tools are available here, named `mcp__dispatch__Agent` and `mcp__dispatch__ScheduleWakeup`. `Agent` starts a subagent with the prompt you give it and returns the subagent's final message. `ScheduleWakeup` schedules a later wake-up of this session with a prompt.",
    );
  return parts.join("\n\n");
}

/** Joins the opening and a conversation's first user message. */
export function firstMessage(opening: string, message: string): string {
  return `${opening}\n\n---\n\n${message}`;
}

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function stageName(prefix: string): string {
  return (
    prefix + Array.from(randomBytes(26), (byte) => alphabet[byte & 31]).join("")
  );
}

async function writeFiles(
  owned: OwnedStage,
  files: ReadonlyMap<string, Uint8Array>,
  directories: readonly string[],
): Promise<void> {
  const destination: StageDestination = await owned.openDestination();
  const failures: unknown[] = [];
  try {
    const made = new Set<string>();
    const mkdir = async (dir: string) => {
      if (made.has(dir)) return;
      await destination.mkdirAll(dir, 0o700);
      made.add(dir);
    };
    for (const dir of directories) await mkdir(dir);
    for (const [path, data] of files) {
      const slash = path.lastIndexOf("/");
      if (slash > 0) await mkdir(path.slice(0, slash));
      const output = await destination.createExclusive(path, 0o600);
      for (let offset = 0; offset < data.length;) {
        const chunk = offset === 0 ? data : data.subarray(offset);
        const { bytesWritten, error } = await output.write(chunk);
        if (error != null) throw error;
        if (bytesWritten <= 0) throw new Error("short write");
        offset += bytesWritten;
      }
      await output.close();
    }
    await destination.verify();
  } catch (cause) {
    failures.push(cause);
  }
  try {
    await destination.close();
  } catch (cause) {
    failures.push(cause);
  }
  if (failures.length) throw joinStageErrors(failures);
}

async function stageFiles(
  name: string,
  files: ReadonlyMap<string, Uint8Array>,
  directories: readonly string[],
  staging: StageOverrides,
): Promise<{
  root: string;
  add(files: ReadonlyMap<string, Uint8Array>): Promise<void>;
  release(): Promise<void>;
}> {
  const temporary = await (staging.tempDir ?? tempDirectory)();
  let parent: StageParent | undefined;
  let owned: OwnedStage | undefined;
  let released: Promise<void> | undefined;
  const release = () =>
    (released ??= (async () => {
      const failures: unknown[] = [];
      for (const cleanup of [
        () => owned?.removeOwnedTree(staging),
        () => parent?.close(),
      ]) {
        try {
          await cleanup();
        } catch (cause) {
          failures.push(cause);
        }
      }
      if (failures.length) throw joinStageErrors(failures);
    })());
  try {
    parent = await (staging.openParent ?? openStageParent)(temporary);
    owned = await parent.createDirectoryExclusive(name);
    await writeFiles(owned, files, directories);
  } catch (cause) {
    const failures = [cause];
    try {
      await release();
    } catch (cleanup) {
      failures.push(cleanup);
    }
    throw joinStageErrors(failures);
  }
  const stage = owned;
  return {
    root: stageSpelling(temporary, name),
    add: (more) => writeFiles(stage, more, []),
    release,
  };
}

/**
 * Creates a conversation's working directory with the evaluated guidance in
 * it. The path has no packet or evaluation name in it, because a CLI shows its
 * working directory to the model, and it lasts for the whole conversation,
 * because a CLI resumes a session from the directory it started in. `add`
 * writes files a case supplies, by path in that directory, and refuses a path
 * that already exists.
 */
export async function stageSessionDirectory(
  guidance: ReadonlyMap<string, Uint8Array>,
  staging: StageOverrides = {},
): Promise<{
  dir: string;
  add(files: ReadonlyMap<string, Uint8Array>): Promise<void>;
  release(): Promise<void>;
}> {
  const files = new Map<string, Uint8Array>();
  for (const [path, data] of guidance) {
    portablePacketPath(path);
    files.set(`project/${path}`, data);
  }
  const staged = await stageFiles(
    stageName("workdir-"),
    files,
    ["project"],
    staging,
  );
  return {
    dir: stageSpelling(staged.root, "project"),
    add: (supplied) =>
      staged.add(
        new Map(
          [...supplied].map(([path, data]) => {
            portablePacketPath(path);
            return [`project/${path}`, data];
          }),
        ),
      ),
    release: staged.release,
  };
}

/** Writes one turn's input outside the subject's working directory. */
export async function stageSessionMessage(
  message: string,
  staging: StageOverrides = {},
): Promise<{ promptFile: string; release(): Promise<void> }> {
  const name = "message.md";
  const staged = await stageFiles(
    stageName("agentics-evals-stage-"),
    new Map([[name, Buffer.from(message)]]),
    [],
    staging,
  );
  return {
    promptFile: stageSpelling(staged.root, name),
    release: staged.release,
  };
}
