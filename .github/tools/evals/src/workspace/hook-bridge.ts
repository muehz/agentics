import { isUtf8 } from "node:buffer";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
} from "node:fs";
import { dirname, isAbsolute, join, posix, win32 } from "node:path";
import { addAbortSignal, type Readable } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import {
  isJSONNumber,
  parseStrict,
  type JSONValue,
} from "../encoding/json-read.ts";
import { childEnvironment } from "../platform/child-environment.ts";
import type { runManaged, ManagedResult } from "../process/index.ts";
import { promptInput } from "../provider/stdin.ts";
import {
  escapeGitConfigParameter,
  sanitizeAbsolutePathEnv,
  subjectGitEnv,
} from "./git.ts";
import {
  faultHookJournal,
  reserveHookEvent,
  settleHookEvent,
  hookJournalFaulted,
  type HookJournal,
} from "./hook-journal.ts";
import {
  blockingHookReply,
  decodeHookResponse,
  type HookResponse,
} from "./hook-response.ts";

export interface HookBridgeContext {
  readonly journal: HookJournal;
  readonly turn: number;
  readonly repoDir: string;
  readonly privateDir: string;
  readonly guardHome: string;
  readonly binary: string;
  readonly sandbox: {
    readonly command: string;
    readonly args: readonly string[];
  };
  /** Absolute epoch milliseconds, or zero for no lane deadline. */
  readonly deadlineMs: number;
}

/** Offline profile only. The native helper syntax and enforcement remain unqualified. */
export function guardSandboxArgs(
  platform: "win32" | "darwin",
  privateDir: string,
  ephemeralDenyRead: readonly string[],
  hostDenyRead: readonly string[] = [],
): string[] {
  const windows = platform === "win32";
  const pathJoin = windows ? win32.join : posix.join;
  // On Windows, Codex's elevated sandbox enforces "none" by mutating NTFS ACLs,
  // so only engine-owned ephemeral directories may be marked "none".
  const denyRead = windows
    ? [privateDir, ...ephemeralDenyRead]
    : [privateDir, ...ephemeralDenyRead, ...hostDenyRead];
  const fields = [
    windows ? '":root"="read"' : '":minimal"="read"',
    '":workspace_roots"={"."="read",".git"="read"}',
    ...Array.from(
      new Set(denyRead),
      (path) => JSON.stringify(path) + '="none"',
    ),
    JSON.stringify(pathJoin(privateDir, "guard")) + '="write"',
    JSON.stringify(pathJoin(privateDir, windows ? "agx.exe" : "agx")) +
      '="read"',
  ];
  return [
    "sandbox",
    windows ? "windows" : "macos",
    "--ignore-user-config",
    "--ignore-rules",
    ...(windows ? ["-c", 'windows.sandbox="elevated"'] : []),
    "-c",
    'default_permissions="eval_workspace"',
    "-c",
    "permissions.eval_workspace.filesystem={" + fields.join(",") + "}",
    "-c",
    "permissions.eval_workspace.network={enabled=false}",
    "-c",
    "allow_login_shell=false",
    "--disable",
    "plugins",
  ];
}

function guardEnvironment({
  guardHome,
  privateDir,
  repoDir,
}: HookBridgeContext) {
  const git = subjectGitEnv({ rootDir: dirname(repoDir), repoDir });
  const emptyHooks = join(privateDir, "empty-hooks").replaceAll("\\", "/");
  const hardenedGitParams = [
    "core.fsmonitor=false",
    "core.untrackedCache=false",
    `core.hooksPath=${emptyHooks}`,
    "core.pager=cat",
    "diff.external=",
    "submodule.recurse=false",
    "core.sshCommand=false",
    "core.editor=false",
    "core.askPass=false",
    "core.gitProxy=",
    "gpg.program=false",
    "sequence.editor=false",
  ]
    .map(escapeGitConfigParameter)
    .join(" ");
  const env: Record<string, string> = {
    ...git,
    GIT_CONFIG_PARAMETERS: `${git.GIT_CONFIG_PARAMETERS} ${hardenedGitParams}`,
    HOME: guardHome,
    USERPROFILE: guardHome,
    XDG_CONFIG_HOME: guardHome,
    TMPDIR: guardHome,
    TMP: guardHome,
    TEMP: guardHome,
    LC_ALL: "C",
  };
  const win = process.platform === "win32";
  const sysRoot = win
    ? Object.entries(process.env).find(
        ([k]) => k.toUpperCase() === "SYSTEMROOT",
      )?.[1]
    : undefined;
  if (win) {
    env.NoDefaultCurrentDirectoryInExePath = "1";
    if (sysRoot) env.SYSTEMROOT = sysRoot;
  }
  const rawPath = win
    ? Object.entries(process.env).find(([k]) => k.toUpperCase() === "PATH")?.[1]
    : process.env.PATH;
  const exclude = [dirname(repoDir), privateDir];
  const safePath =
    sanitizeAbsolutePathEnv(rawPath, process.platform, exclude) ||
    (win && sysRoot
      ? sanitizeAbsolutePathEnv(
          join(sysRoot, "System32"),
          process.platform,
          exclude,
        )
      : "");
  if (safePath) env.PATH = safePath;
  return childEnvironment(env) as Record<string, string>;
}

const safeLocalGitSections: Readonly<Record<string, ReadonlySet<string>>> = {
  core: new Set([
    "repositoryformatversion",
    "filemode",
    "bare",
    "logallrefupdates",
    "ignorecase",
    "precomposeunicode",
    "symlinks",
    "autocrlf",
    "quotepath",
    "eol",
    "safecrlf",
    "whitespace",
  ]),
  user: new Set(["name", "email"]),
  init: new Set(["defaultbranch"]),
  branch: new Set(["remote", "merge", "description", "vscode-merge-base"]),
  remote: new Set(["url", "fetch", "pushurl", "tagopt"]),
};

function assertSafeLocalGitConfig(configPath: string) {
  let fd: number;
  try {
    fd = openSync(
      configPath,
      constants.O_RDONLY |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return;
    throw new Error("unsafe workspace git directory");
  }
  let text: string;
  try {
    const stat = fstatSync(fd, { bigint: true });
    const link = lstatSync(configPath, { bigint: true });
    if (
      !stat.isFile() ||
      link.isSymbolicLink() ||
      !link.isFile() ||
      link.dev !== stat.dev ||
      link.ino !== stat.ino ||
      stat.size > 64n * 1024n
    )
      throw new Error("unsafe workspace git directory");
    const bytes = Buffer.alloc(Number(stat.size));
    if (bytes.length > 0 && readSync(fd, bytes) !== bytes.length)
      throw new Error("unsafe workspace git directory");
    if (!isUtf8(bytes)) throw new Error("unsafe workspace git directory");
    text = bytes.toString("utf8");
  } finally {
    closeSync(fd);
  }
  let allowedKeys: ReadonlySet<string> | undefined;
  let continued = false;
  for (const rawLine of text.split(/\r?\n/)) {
    if (continued) {
      if (!allowedKeys) throw new Error("unsafe workspace git directory");
      continued = rawLine.endsWith("\\");
      continue;
    }
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("[")) {
      const header =
        /^\[([A-Za-z][A-Za-z0-9-]*)(?:\s+"(?:[^"\\]|\\.)*")?\]$/.exec(line);
      if (!header) throw new Error("unsafe workspace git directory");
      const section = header[1]!.toLowerCase();
      allowedKeys = safeLocalGitSections[section];
      if (!allowedKeys) throw new Error("unsafe workspace git directory");
      continue;
    }
    if (!allowedKeys) throw new Error("unsafe workspace git directory");
    const entry = /^([A-Za-z][A-Za-z0-9-]*)(?:\s*=.*)?$/.exec(line);
    if (!entry || !allowedKeys.has(entry[1]!.toLowerCase()))
      throw new Error("unsafe workspace git directory");
    continued = rawLine.endsWith("\\");
  }
}

function assertSafeRepoGitDir(repoDir: string) {
  const dotGit = join(repoDir, ".git");
  let info;
  try {
    info = lstatSync(dotGit);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return;
    throw new Error("unsafe workspace git directory");
  }
  if (info.isSymbolicLink() || !info.isDirectory())
    throw new Error("unsafe workspace git directory");
  for (const rel of [
    "commondir",
    "config.worktree",
    join("objects", "info", "alternates"),
    join("objects", "info", "http-alternates"),
  ]) {
    try {
      lstatSync(join(dotGit, rel));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      throw new Error("unsafe workspace git directory");
    }
    throw new Error("unsafe workspace git directory");
  }
  for (const rel of [
    "HEAD",
    "index",
    "info",
    join("info", "attributes"),
    join("info", "exclude"),
    "objects",
    "refs",
    "config",
    "hooks",
    "modules",
  ]) {
    try {
      const entry = lstatSync(join(dotGit, rel));
      if (entry.isSymbolicLink())
        throw new Error("unsafe workspace git directory");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      throw new Error("unsafe workspace git directory");
    }
  }
  assertSafeLocalGitConfig(join(dotGit, "config"));
}

const fault: HookResponse = { outcome: "error", reply: blockingHookReply };
const outputLimit = 64 * 1024;

function requireActiveTurn(context: HookBridgeContext) {
  const { privateDir, repoDir, journal, guardHome, binary, sandbox } = context;
  if (
    !isAbsolute(privateDir) ||
    !isAbsolute(repoDir) ||
    !isAbsolute(sandbox.command) ||
    journal.directory !== join(privateDir, "journal") ||
    guardHome !== join(privateDir, "guard") ||
    dirname(binary) !== privateDir ||
    hookJournalFaulted(journal) ||
    !isDeepStrictEqual(
      context,
      JSON.parse(readFileSync(join(privateDir, "turn.json"), "utf8")),
    )
  )
    throw new Error("inactive workspace hook");
}

function guardDecision(result: ManagedResult): HookResponse {
  const { stdout, stderr } = result.captured;
  if (
    result.signal !== null ||
    result.timedOut ||
    result.cancelled ||
    result.stopped ||
    result.outputLimit ||
    result.pipeTimeout ||
    result.cleanupTimedOut ||
    result.errors.length ||
    result.errorCauses?.length ||
    !stdout ||
    !stderr ||
    stdout.length > outputLimit ||
    stderr.length > outputLimit
  )
    return fault;
  return decodeHookResponse({ exitCode: result.exitCode, stdout, stderr });
}

function isObject(
  value: JSONValue | undefined,
): value is Record<string, JSONValue> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !isJSONNumber(value)
  );
}

function requireEvent(bytes: Buffer) {
  if (!isUtf8(bytes)) throw new Error();
  const event = parseStrict(bytes);
  if (
    !isObject(event) ||
    event.hook_event_name !== "PreToolUse" ||
    typeof event.tool_name !== "string" ||
    !event.tool_name.trim() ||
    !isObject(event.tool_input)
  )
    throw new Error();
}

async function readEvent(input: Readable, signal: AbortSignal) {
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  let size = 0;
  for await (const chunk of addAbortSignal(signal, input)) {
    if (!(chunk instanceof Uint8Array) || chunk.length > buffer.length - size)
      throw new Error("invalid workspace hook input");
    buffer.set(chunk, size);
    size += chunk.length;
  }
  const bytes = buffer.subarray(0, size);
  requireEvent(bytes);
  return bytes;
}

/** Invoke once with the admitting adapter's context and managed sandbox runner. */
export async function runHookBridge(
  context: HookBridgeContext,
  input: Readable,
  execute: typeof runManaged,
  { now = Date.now, signal }: { now?: () => number; signal?: AbortSignal } = {},
): Promise<HookResponse> {
  const reservation = reserveHookEvent(context.journal, context.turn);
  let decision: HookResponse = fault;
  let deadline: number;
  let active = signal;
  const remaining = () => {
    requireActiveTurn(context);
    active?.throwIfAborted();
    const ms = deadline - now();
    if (!Number.isSafeInteger(ms) || ms <= 0) throw new Error();
    return ms;
  };
  try {
    deadline = Math.min(
      now() + 25000,
      context.deadlineMs === 0 ? Infinity : context.deadlineMs,
    );
    const expiry = AbortSignal.timeout(remaining());
    active = signal ? AbortSignal.any([signal, expiry]) : expiry;
    const bytes = await readEvent(input, active);
    assertSafeRepoGitDir(context.repoDir);
    const descriptor = await promptInput(bytes, {
      tempDir: async () => context.privateDir,
    });
    try {
      const result = await execute({
        signal: active,
        command: context.sandbox.command,
        args: [
          ...context.sandbox.args,
          "--",
          context.binary,
          "codex",
          "pre-tool",
        ],
        cwd: context.repoDir,
        env: guardEnvironment(context),
        stdin: { file: descriptor.fd },
        stdout: { capture: outputLimit },
        stderr: { capture: outputLimit },
        timeoutMs: Math.min(10000, remaining()),
        cleanupTimeoutMs: 2000,
      });
      decision = guardDecision(result);
    } finally {
      await descriptor.release();
    }
    remaining();
  } catch {
    decision = fault;
  }
  await settleHookEvent(context.journal, reservation, decision.outcome);
  if (decision.outcome !== "error") {
    try {
      remaining();
    } catch {
      // The completion is immutable. A late fault invalidates the attempt.
      faultHookJournal(context.journal);
      return fault;
    }
  }
  return decision;
}

// No native build is qualified to supply a trusted bridge context.
if (import.meta.main) {
  process.exitCode = 1;
  process.stdout.write(blockingHookReply);
}
