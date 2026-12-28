import { realpathSync } from "node:fs";
import path from "node:path";
import { hookSupportError, checkHookLaunch } from "./hook-policy.ts";
import {
  validateEffort,
  type EffortLevel,
  type ProviderRequest,
} from "./types.ts";
import { quoteDiagnostic } from "../encoding/text.ts";
import type { Conversation } from "./session.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";

/**
 * The Windows batch launcher's argument rule (`batchSafe` in
 * `process/resolve.ts`, which that module keeps private). Only tests use this
 * copy, to pin the Copilot reader argv against the rule; `argv.test.ts` holds
 * the two in agreement through `buildInvocation`. The launcher enforces the
 * rule at launch, so no provider run checks it.
 */
export function batchSafe(value: string): boolean {
  if (/[%!^&|<>"()\r\n]/.test(value)) return false;
  for (const char of value)
    if (char.codePointAt(0)! < 0x20 && char !== "\t") return false;
  return !(/[ \t]/.test(value) && value.endsWith("\\"));
}

/**
 * Claude's session flags. A request without a conversation is one unsaved
 * process. A subject conversation turns the CLI's own slash commands off, so
 * that the host's skills and commands are not loaded into it. The flag does
 * not pass a message that begins with a slash to the model untouched:
 * `claudeStdin` does.
 */
function claudeSessionArgs(conversation: Conversation | undefined): string[] {
  switch (conversation?.kind) {
    case undefined:
      return ["--no-session-persistence"];
    case "single":
      return ["--no-session-persistence", "--disable-slash-commands"];
    case "start":
      if (conversation.id === undefined)
        throw new Error("claude needs a session id to start a conversation");
      return ["--session-id", conversation.id, "--disable-slash-commands"];
    case "resume":
      return ["--resume", conversation.id, "--disable-slash-commands"];
  }
}

/**
 * Returns the bytes Claude reads for one message. To a message that begins
 * with a slash, Claude Code attaches a note that no command of that name is
 * installed, even with its slash commands disabled (seen on 2.1.358, on a
 * resumed turn), and the model then answers the note. Anything ahead of the
 * slash prevents that, and a newline changes nothing the model is asked.
 */
export function claudeStdin(message: Uint8Array): Uint8Array {
  return message[0] === 0x2f
    ? Buffer.concat([Buffer.from("\n"), message])
    : message;
}

function claudeFormat(request: ProviderRequest): string[] {
  if (request.deliveryId !== undefined)
    return [
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--replay-user-messages",
    ];
  return ["--output-format", request.claudeTaskTools ? "stream-json" : "json"];
}

/** The reader tools as Claude names them in `--allowedTools`. */
const claudeReaderTools = [
  "mcp__packet__list_packet_files",
  "mcp__packet__read_packet_file",
];
/** The dispatch stand-in's tools as Claude names them in `--allowedTools`. */
const claudeDispatchTools = [
  "mcp__dispatch__Agent",
  "mcp__dispatch__ScheduleWakeup",
];
/** The reader tools as Copilot names them (spike pass 2, Copilot 1.0.109). */
const copilotReaderTools = [
  "packet-list_packet_files",
  "packet-read_packet_file",
];

/** Why a lane other than Claude cannot run the dispatch stand-in. */
function dispatchLaneError(lane: string): string {
  return `the dispatch stand-in is wired for a claude subject only; ${lane} is not supported`;
}

/** Environment opt-in that permits Windows Codex `Workspace:` execution despite `:root` read access. */
export const windowsCodexWorkspaceOptInEnv =
  "AGENTICS_EVAL_ALLOW_WINDOWS_CODEX_WORKSPACE";

export interface WorkspaceSupportOptions {
  /** Commands run in a container from this image, which contains them on any host. */
  image?: string;
  executable?: string;
  workspaceHooks?: ProviderRequest["workspaceHooks"];
  allowWindowsCodexWorkspace?: boolean;
  env?: Readonly<Record<string, string | undefined>>;
}

function isWindowsCodexWorkspaceOptedIn(
  options?: WorkspaceSupportOptions,
): boolean {
  if (
    options?.workspaceHooks === undefined &&
    options?.allowWindowsCodexWorkspace === true
  )
    return true;
  return options?.env?.[windowsCodexWorkspaceOptInEnv] === "1";
}

/**
 * Returns a refusal reason when `lane` on `platform` cannot enforce OS-level
 * workspace containment, or `null` when disposable `Workspace:` execution is
 * supported. Shared by cycle preflight, standalone `run`, and `buildArgv`.
 */
export function workspaceSupportError(
  lane: string,
  platform: NodeJS.Platform = process.platform,
  options?: WorkspaceSupportOptions,
): string | null {
  if (options?.image !== undefined) {
    if (options.workspaceHooks !== undefined)
      return "workspace hooks cannot run with a workspace container image";
    return lane === "claude"
      ? null
      : `${lane} cannot run a workspace container; --image needs a claude subject`;
  }
  return (
    ordinaryWorkspaceError(lane, platform, options) ??
    (options?.workspaceHooks !== undefined
      ? hookSupportError(
          options.workspaceHooks,
          lane,
          platform,
          options.executable,
        )
      : null)
  );
}

function ordinaryWorkspaceError(
  lane: string,
  platform: NodeJS.Platform,
  options?: WorkspaceSupportOptions,
): string | null {
  switch (lane) {
    case "codex":
      if (platform === "linux" || platform === "darwin") {
        return null;
      }
      if (platform === "win32") {
        if (isWindowsCodexWorkspaceOptedIn(options)) return null;
        return `codex on Windows requires effective :root read access under the elevated sandbox and cannot isolate the unblinded packet or host checkout from reads without mutating persistent NTFS ACLs (run under WSL2/Linux/macOS, or set ${windowsCodexWorkspaceOptInEnv}=1 to opt in explicitly)`;
      }
      return `codex on ${platform} cannot confine workspace execution to the disposable repository`;
    case "claude":
      if (platform === "linux" || platform === "darwin") return null;
      if (platform === "win32") {
        return "claude on Windows cannot confine workspace Bash execution because Claude Code's OS sandbox is unavailable on native Windows (use WSL2, Linux, macOS, or Windows Codex with explicit opt-in)";
      }
      return `claude on ${platform} cannot confine workspace Bash execution without an OS sandbox`;
    case "copilot":
      return "copilot cannot confine workspace execution to the disposable repository";
    case "agy":
      return "agy cannot confine workspace execution to the disposable repository";
    default:
      return `${lane} cannot confine workspace execution to the disposable repository`;
  }
}

function normalizePosixPath(value: string): string {
  const forward = value.replaceAll("\\", "/");
  return forward.length > 1 ? forward.replace(/\/+$/, "") : forward;
}

function uniquePaths(values: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    if (raw === undefined || raw === "") continue;
    const normalized = normalizePosixPath(raw);
    if (
      normalized === "" ||
      normalized === "." ||
      normalized === "/" ||
      seen.has(normalized)
    ) {
      continue;
    }
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

function isSameOrAncestorPosix(candidate: string, target: string): boolean {
  return target === candidate || target.startsWith(`${candidate}/`);
}

function pathsOverlapPosix(a: string, b: string): boolean {
  return isSameOrAncestorPosix(a, b) || isSameOrAncestorPosix(b, a);
}

const sensitiveHomeSegments: ReadonlySet<string> = new Set([
  ".ssh",
  ".aws",
  ".gnupg",
  ".claude",
  ".codex",
  ".copilot",
  ".config",
  ".cache",
  ".kube",
  ".docker",
  ".npmrc",
  ".netrc",
  ".gitconfig",
  ".git-credentials",
]);

function touchesSensitiveHomeSegment(normalizedPath: string): boolean {
  for (const part of normalizedPath.split("/")) {
    if (sensitiveHomeSegments.has(part)) return true;
  }
  return false;
}

function resolveOptionalRealpath(rawPath: string): string | undefined {
  try {
    return realpathSync(rawPath);
  } catch {
    return undefined;
  }
}

/**
 * Resolves narrow read-only runtime/toolchain directories under `$HOME` (such
 * as `~/.nvm/versions/node/<ver>`, `~/.volta`, `~/.local/bin`, or home-based
 * `PATH` entries) so Claude's `denyRead: ["~/"]` does not break home-installed
 * Node/Git/toolchain binaries while keeping credentials and evaluation inputs
 * strictly denied.
 */
export function homeToolchainReadPaths(params: {
  homeDir?: string;
  execPath?: string;
  pathEnv?: string;
  denyReadPaths?: readonly string[];
  resolveRealpath?: (raw: string) => string | undefined;
}): string[] {
  const [home] = uniquePaths([params.homeDir]);
  if (home === undefined || !home.startsWith("/")) return [];
  const realpathOf = params.resolveRealpath ?? resolveOptionalRealpath;
  const homeReal = uniquePaths([realpathOf(home)])[0];
  const homeRoots = uniquePaths([home, homeReal]);
  const denied = uniquePaths(params.denyReadPaths ?? []);
  const broadContainers = new Set<string>();
  for (const h of homeRoots) {
    broadContainers.add(h);
    broadContainers.add(`${h}/.local`);
    broadContainers.add(`${h}/.local/share`);
    broadContainers.add(`${h}/usr`);
  }

  const isUnderHome = (p: string): boolean =>
    homeRoots.some((h) => p !== h && p.startsWith(`${h}/`));

  const isSafeCandidate = (p: string): boolean => {
    if (!isUnderHome(p)) return false;
    if (broadContainers.has(p)) return false;
    if (touchesSensitiveHomeSegment(p)) return false;
    if (denied.some((d) => pathsOverlapPosix(p, d))) return false;
    return true;
  };

  const candidates: string[] = [];
  const addBinOrRoot = (rawDir: string) => {
    const [norm] = uniquePaths([rawDir]);
    if (norm === undefined || !norm.startsWith("/")) return;
    if (path.posix.basename(norm) === "bin") {
      const parent = path.posix.dirname(norm);
      if (isSafeCandidate(parent)) {
        candidates.push(parent);
        return;
      }
    }
    if (isSafeCandidate(norm)) {
      candidates.push(norm);
    }
  };

  const execPath = params.execPath ?? process.execPath;
  if (execPath !== "") {
    for (const variant of uniquePaths([execPath, realpathOf(execPath)])) {
      if (variant.startsWith("/")) {
        addBinOrRoot(path.posix.dirname(variant));
      }
    }
  }

  if (params.pathEnv !== undefined && params.pathEnv !== "") {
    for (const rawEntry of params.pathEnv.split(":")) {
      if (rawEntry === "" || !rawEntry.startsWith("/")) continue;
      for (const variant of uniquePaths([rawEntry, realpathOf(rawEntry)])) {
        addBinOrRoot(variant);
      }
    }
  }

  return uniquePaths(candidates);
}

/**
 * Formats an absolute or relative path as a Claude Code `permissions.deny`
 * glob covering the directory and everything beneath it. In Claude Code's
 * gitignore-style permission syntax, a leading `//` anchors an absolute path.
 */
function claudePermissionGlob(normalizedPath: string): string {
  if (normalizedPath.startsWith("/")) return `/${normalizedPath}/**`;
  return `${normalizedPath}/**`;
}

const posixStandardTempRoots: readonly string[] = [
  "/tmp",
  "/private/tmp",
  "/var/tmp",
  "/private/var/tmp",
];

/**
 * Engine-owned temp directory prefixes that can hold unblinded grader banks,
 * rubrics, exported repo checkouts, prompts, captures, or probes for sibling
 * lanes/configurations and can never match the active `agentics-evals-workspace-*`
 * working tree.
 */
const siblingEngineTempPrefixes: readonly string[] = [
  "agentics-evals-stage-*",
  "agentics-evals-ref-*",
  "agentics-evals-stdin-*",
  "agentics-evals-capture-*",
  "agentics-evals-probe-*",
];

function parentOfPrefixedSegment(
  rawPath: string | undefined,
  prefix: string,
): string | undefined {
  if (rawPath === undefined || rawPath === "") return undefined;
  const normalized = normalizePosixPath(rawPath);
  const parts = normalized.split("/");
  for (let i = 0; i < parts.length; i++) {
    if (parts[i]!.startsWith(prefix)) {
      if (i === 0) return undefined;
      const parent = parts.slice(0, i).join("/");
      if (parent === "" || parent === "/" || parent === ".") return undefined;
      return parent;
    }
  }
  return undefined;
}

function withOptionalRealpath(
  values: readonly (string | undefined)[],
): string[] {
  const expanded: string[] = [];
  for (const value of values) {
    if (value === undefined || value === "") continue;
    expanded.push(value);
    if (process.platform !== "win32") {
      const real = resolveOptionalRealpath(value);
      if (real !== undefined && real !== value) expanded.push(real);
    }
  }
  return uniquePaths(expanded);
}

function claudeTempDenyReadRoots(
  request: ProviderRequest,
  stagedRoot?: string,
): string[] {
  return withOptionalRealpath([
    ...posixStandardTempRoots,
    ...(request.workspaceTempDenyReadPaths ?? []),
    parentOfPrefixedSegment(stagedRoot, "agentics-evals-stage-"),
    parentOfPrefixedSegment(
      request.workingDirectory,
      "agentics-evals-workspace-",
    ),
    parentOfPrefixedSegment(
      request.workspaceTmpDir,
      "agentics-evals-workspace-",
    ),
    request.env?.["TMPDIR"],
  ]);
}

/**
 * Builds the inline `--settings` JSON object enforcing Claude Code's OS-level
 * Bash sandbox (bubblewrap on Linux, Seatbelt on macOS) and application-layer
 * permission denies for disposable `Workspace:` execution.
 */
function claudeWorkspaceSettings(
  request: ProviderRequest,
  stagedRoot?: string,
): string {
  const tempDenyReadRoots = claudeTempDenyReadRoots(request, stagedRoot);
  const explicitDenyPaths = uniquePaths([
    ...(request.workspaceDenyReadPaths ?? []),
    ...(request.workspaceEphemeralDenyReadPaths ?? []),
    stagedRoot,
  ]);
  const allSandboxDenyPaths = uniquePaths([
    ...tempDenyReadRoots,
    ...explicitDenyPaths,
  ]);
  const denyRead = ["~/", ...allSandboxDenyPaths.filter((p) => p !== "~")];
  const workspaceTmpDirVariants = withOptionalRealpath([
    request.workspaceTmpDir,
  ]);
  const workingDirVariants = withOptionalRealpath([request.workingDirectory]);
  const protectedWritable = uniquePaths([
    ...workingDirVariants,
    ...workspaceTmpDirVariants,
  ]);
  const denyWrite = uniquePaths([
    "/tmp/claude",
    "/private/tmp/claude",
    ...(request.workspaceDenyWritePaths ?? []),
  ]).filter(
    (candidate) =>
      !protectedWritable.some((target) =>
        isSameOrAncestorPosix(candidate, target),
      ),
  );
  const safeAllowReadExtras = uniquePaths(
    request.workspaceAllowReadPaths ?? [],
  ).filter(
    (candidate) =>
      candidate !== "~" &&
      !touchesSensitiveHomeSegment(candidate) &&
      !allSandboxDenyPaths.some((denied) =>
        pathsOverlapPosix(candidate, denied),
      ),
  );
  const allowRead = [
    ".",
    ...uniquePaths([...workspaceTmpDirVariants, ...safeAllowReadExtras]),
  ];
  const allowWrite = [".", ...workspaceTmpDirVariants];
  // Claude Code matches file-reading tools (Read/Glob/Grep) with `Read(path)`
  // and file-editing tools (Edit/Write) with `Edit(path)`.
  const permissionDenies: string[] = [
    "WebFetch",
    "WebSearch",
    "Read(~/.ssh/**)",
    "Edit(~/.ssh/**)",
    "Read(~/.aws/**)",
    "Read(~/.gnupg/**)",
    "Read(~/.claude/**)",
    "Edit(~/.claude/**)",
    "Read(~/.codex/**)",
    "Read(~/.copilot/**)",
    "Read(~/.config/**)",
    "Read(~/.gitconfig)",
    "Edit(~/.gitconfig)",
    "Read(~/.git-credentials)",
    "Read(~/.netrc)",
  ];
  for (const dir of explicitDenyPaths) {
    if (
      protectedWritable.some((target) => isSameOrAncestorPosix(dir, target))
    ) {
      continue;
    }
    const glob = claudePermissionGlob(dir);
    permissionDenies.push(`Read(${glob})`, `Edit(${glob})`);
  }
  for (const tempRoot of tempDenyReadRoots) {
    for (const prefix of siblingEngineTempPrefixes) {
      const glob = claudePermissionGlob(`${tempRoot}/${prefix}`);
      permissionDenies.push(`Read(${glob})`, `Edit(${glob})`);
    }
  }
  for (const dir of denyWrite) {
    const glob = claudePermissionGlob(dir);
    permissionDenies.push(`Edit(${glob})`);
  }
  return JSON.stringify({
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      excludedCommands: [],
      filesystem: {
        denyRead,
        allowRead,
        allowWrite,
        denyWrite,
      },
      network: {
        allowedDomains: [],
        allowLocalBinding: false,
        allowUnixSockets: [],
      },
    },
    permissions: {
      deny: permissionDenies,
    },
  });
}

function claudeWorkspaceArgv(
  request: ProviderRequest,
  platform: NodeJS.Platform,
  effort?: EffortLevel,
  stagedRoot?: string,
): string[] {
  const supportErr = workspaceSupportError("claude", platform);
  if (supportErr !== null) throw new Error(supportErr);
  if (request.claudeTaskTools)
    throw new Error("workspace execution cannot be combined with task tools");
  if (request.artifactWrites.length > 0)
    throw new Error(
      "workspace execution cannot be combined with declared artifact writes",
    );
  if (request.jsonSchema)
    throw new Error(
      "workspace execution applies only to subject turns without jsonSchema",
    );
  const reader = request.reader;
  return [
    "-p",
    "--model",
    request.model,
    ...(effort !== undefined ? ["--effort", effort] : []),
    ...claudeSessionArgs(request.conversation ?? { kind: "single" }),
    ...claudeFormat(request),
    "--setting-sources",
    "",
    "--strict-mcp-config",
    ...(reader ? ["--mcp-config", reader.mcpConfig.path] : []),
    "--tools",
    "Bash,Read,Edit,Write,Glob,Grep",
    "--disallowedTools",
    "WebFetch",
    "WebSearch",
    "Agent",
    "Task",
    "NotebookEdit",
    "--permission-mode",
    "dontAsk",
    "--permission-prompts",
    "none",
    "--allowedTools",
    "Read(./**)",
    "Edit(./**)",
    "Write(./**)",
    "Glob(./**)",
    "Grep(./**)",
    "Bash",
    ...(reader ? claudeReaderTools : []),
    ...(request.dispatch ? claudeDispatchTools : []),
    "--settings",
    claudeWorkspaceSettings(request, stagedRoot),
  ];
}

function readerServer(
  reader: NonNullable<ProviderRequest["reader"]>,
  stagedRoot: string,
): { command: string; args: string[] } {
  return {
    command: process.execPath,
    args: [
      reader.script,
      "--root",
      stagedRoot,
      "--page-bytes",
      String(reader.pageBytes),
      "--log",
      reader.log.path,
    ],
  };
}

/**
 * The MCP config a reader request writes to `mcpConfig.fd`. Claude drops a
 * server whose `type` is `local`, so its file leaves `type` out; Copilot needs
 * it, and Codex's file, which Codex never reads, is kept as evidence.
 */
export function readerMcpConfig(
  request: ProviderRequest,
  stagedRoot: string,
): string {
  if (!request.reader) throw new Error("the request has no reader");
  const server = readerServer(request.reader, stagedRoot);
  const shell = request.workspaceShell;
  if (shell !== undefined && request.lane !== "claude")
    throw new Error(
      `${request.lane} cannot run a workspace container; --image needs a claude subject`,
    );
  if (request.dispatch !== undefined && request.lane !== "claude")
    throw new Error(dispatchLaneError(request.lane));
  if (request.lane === "agy") {
    return JSON.stringify({
      mcpServers: {
        packet: {
          ...server,
          enabledTools: ["list_packet_files", "read_packet_file"],
          tools: {
            list_packet_files: { eager: true },
            read_packet_file: { eager: true },
          },
        },
      },
    });
  }
  return JSON.stringify({
    mcpServers: {
      packet: request.lane === "claude" ? server : { type: "local", ...server },
      ...(request.dispatch !== undefined && {
        dispatch: {
          command: process.execPath,
          args: [
            request.dispatch.script,
            "--script",
            request.dispatch.scriptFile,
            "--log",
            request.dispatch.log,
            ...(shell
              ? ["--container", shell.container]
              : request.workspaceExecution
                ? ["--workspace"]
                : []),
          ],
        },
      }),
      ...(shell !== undefined && {
        // Claude Code reserves the server name "workspace" and drops it.
        repo: {
          command: process.execPath,
          args: [
            shell.script,
            "--container",
            shell.container,
            "--log",
            shell.log,
          ],
        },
      }),
    },
  });
}

function agySettings(request: ProviderRequest): Record<string, unknown> {
  const allow: string[] = [];
  const deny: string[] = [
    "command(*)",
    "read_file(*)",
    "write_file(*)",
    "read_url(*)",
    "execute_url(*)",
  ];
  if (request.reader) allow.push("mcp(packet/*)");
  return {
    toolPermission: "request-review",
    allowNonWorkspaceAccess: false,
    permissions: { allow, deny },
  };
}

function needsTomlBasicString(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (
      code === 0x27 ||
      code <= 0x08 ||
      (code >= 0x0a && code <= 0x1f) ||
      code === 0x7f
    )
      return true;
  }
  return false;
}

/**
 * A TOML string: literal (`'…'`, backslashes verbatim) unless the value holds
 * a quote or a control character, then basic with escapes.
 */
function tomlString(value: string): string {
  if (!needsTomlBasicString(value)) return `'${value}'`;
  let out = '"';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 0x5c || code === 0x22) out += `\\${value[i]}`;
    else if (code <= 0x1f || code === 0x7f)
      out += `\\u${code.toString(16).padStart(4, "0")}`;
    else out += value[i];
  }
  return `${out}"`;
}

function codexReaderArgs(
  reader: NonNullable<ProviderRequest["reader"]>,
  stagedRoot: string,
  keepShellTool = false,
): string[] {
  const server = readerServer(reader, stagedRoot);
  return [
    "-c",
    `mcp_servers.packet={command=${tomlString(server.command)},args=[${server.args.map(tomlString).join(",")}]}`,
    "-c",
    'mcp_servers.packet.omit_tools_from=["code_mode","deferred"]',
    ...(keepShellTool ? [] : ["--disable", "shell_tool"]),
    "-c",
    'mcp_servers.packet.default_tools_approval_mode="approve"',
  ];
}

function claudeReaderArgv(
  request: ProviderRequest,
  reader: NonNullable<ProviderRequest["reader"]>,
  platform: NodeJS.Platform,
  effort?: EffortLevel,
  stagedRoot?: string,
): string[] {
  if (request.claudeTaskTools)
    throw new Error("the packet reader cannot be combined with task tools");
  if (request.workspaceExecution)
    return claudeWorkspaceArgv(request, platform, effort, stagedRoot);
  // Safe mode never loads the reader, so explicit setting sources, a strict
  // MCP config and an explicit tool list keep everything else out instead.
  const args = [
    "-p",
    "--model",
    request.model,
    ...(effort !== undefined ? ["--effort", effort] : []),
    ...claudeSessionArgs(request.conversation),
    ...claudeFormat(request),
  ];
  if (request.artifactWrites.length > 0)
    args.push(
      "--mcp-config",
      reader.mcpConfig.path,
      "--strict-mcp-config",
      "--tools",
      "Edit,Write",
      "--setting-sources",
      "",
      "--permission-mode",
      "dontAsk",
      "--allowedTools",
      "Edit(./outputs/**)",
      "Write(./outputs/**)",
      ...claudeReaderTools,
    );
  else
    args.push(
      "--setting-sources",
      "",
      "--mcp-config",
      reader.mcpConfig.path,
      "--strict-mcp-config",
      "--tools",
      "",
      "--allowedTools",
      ...claudeReaderTools,
      ...(request.workspaceShell ? ["mcp__repo__run"] : []),
      ...(request.dispatch ? claudeDispatchTools : []),
    );
  if (request.jsonSchema) args.push("--json-schema", request.jsonSchema);
  return args;
}

/**
 * Constructs arguments after the executable without preparing or running it.
 * A reader request also needs the staged packet root, which a request
 * without `reader` ignores.
 */
export function buildArgv(
  request: ProviderRequest,
  platform: NodeJS.Platform = process.platform,
  stagedRoot?: string,
): string[] {
  if (request.workspaceHooks !== undefined) {
    const refusal = workspaceSupportError(request.lane, platform, request);
    if (refusal !== null) throw new Error(refusal);
  }
  const reader = request.reader;
  if (reader && stagedRoot === undefined)
    throw new Error("a reader request's argv needs the staged packet root");
  if (request.dispatch !== undefined) {
    if (request.lane !== "claude")
      throw new Error(dispatchLaneError(request.lane));
    if (!reader)
      throw new Error("the dispatch stand-in needs the packet reader");
    if (request.artifactWrites.length > 0)
      throw new Error(
        "the dispatch stand-in cannot be combined with declared artifact writes",
      );
  }
  const effort =
    request.effort !== undefined ? validateEffort(request.effort) : undefined;
  switch (request.lane) {
    case "claude": {
      if (reader)
        return claudeReaderArgv(request, reader, platform, effort, stagedRoot);
      if (request.workspaceExecution)
        return claudeWorkspaceArgv(request, platform, effort, stagedRoot);
      const args = [
        "-p",
        "--model",
        request.model,
        ...(effort !== undefined ? ["--effort", effort] : []),
        "--safe-mode",
        ...claudeSessionArgs(request.conversation),
        ...claudeFormat(request),
      ];
      if (request.claudeTaskTools) {
        if (request.artifactWrites.length > 0 || request.jsonSchema)
          throw new Error(
            "Claude task tools apply only to read-only subject turns",
          );
        args.push(
          "--verbose",
          "--tools",
          "Read,Glob,Grep,TaskCreate,TaskUpdate,TaskList,TaskGet",
        );
      }
      if (request.artifactWrites.length > 0) {
        args.push(
          "--setting-sources",
          "",
          "--permission-mode",
          "dontAsk",
          "--allowedTools",
          "Read",
          "Edit(./outputs/**)",
        );
      }
      if (request.jsonSchema) args.push("--json-schema", request.jsonSchema);
      return args;
    }
    case "codex": {
      if (reader && request.codexToolFree)
        throw new Error(
          "the packet reader cannot be combined with tool-free Codex",
        );
      if (request.codexToolFree && request.artifactWrites.length > 0)
        throw new Error("tool-free Codex cannot write artifacts");
      if (request.workspaceExecution) {
        const supportErr = workspaceSupportError("codex", platform, {
          ...(request.allowWindowsCodexWorkspace !== undefined && {
            allowWindowsCodexWorkspace: request.allowWindowsCodexWorkspace,
          }),
          ...(request.env !== undefined && { env: request.env }),
        });
        if (supportErr !== null) throw new Error(supportErr);
        if (request.codexToolFree)
          throw new Error(
            "workspace execution cannot be combined with tool-free Codex",
          );
        if (request.artifactWrites.length > 0)
          throw new Error(
            "workspace execution cannot be combined with declared artifact writes",
          );
        if (request.outputSchemaPath)
          throw new Error(
            "workspace execution applies only to subject turns without outputSchemaPath",
          );
      }
      const conversation = request.conversation;
      const persistent =
        conversation?.kind === "start" || conversation?.kind === "resume";
      const args = [
        ...(request.codexToolFree ? ["--ask-for-approval", "never"] : []),
        "exec",
        "--model",
        request.model,
        ...(effort !== undefined
          ? ["-c", `model_reasoning_effort=${JSON.stringify(effort)}`]
          : []),
        ...(persistent ? [] : ["--ephemeral"]),
        "--ignore-user-config",
        "--ignore-rules",
        "--skip-git-repo-check",
        "--json",
      ];
      if (platform === "win32") args.push("-c", 'windows.sandbox="elevated"');
      if (request.codexToolFree) {
        args.push("--sandbox", "read-only");
        for (const feature of [
          "shell_tool",
          "apps",
          "plugins",
          "multi_agent",
          "multi_agent_v2",
          "skill_search",
          "sleep_tool",
          "tool_suggest",
        ])
          args.push("--disable", feature);
        args.push(
          "-c",
          'web_search="disabled"',
          "-c",
          "mcp_servers={}",
          "-c",
          "project_doc_max_bytes=0",
        );
      }
      if (request.codexPlanTool)
        args.push("-c", "tools.update_plan={enabled=true}");
      if (request.outputSchemaPath) {
        args.push("--output-schema", request.outputSchemaPath);
      }
      if (request.workspaceExecution) {
        // Use Codex's split permission profile (NOT legacy `--sandbox workspace-write`,
        // which grants `/` read access, `/tmp`/`$TMPDIR` write access, and blocks `.git` writes).
        // On POSIX, scope reads to `:minimal` + `:workspace_roots` and writes strictly to
        // `:workspace_roots` (including `.git`). On Windows, Codex's elevated sandbox requires
        // effective `:root` read access, so writes remain strictly confined to `:workspace_roots`
        // (including `.git`), network access is disabled, and engine-owned ephemeral paths
        // (`stagedRoot`, sibling `home/`) are marked `"none"` without mutating host ACLs.
        const filesystemConfig =
          platform === "win32"
            ? (() => {
                const ephemeralDenyEntries = uniquePaths([
                  stagedRoot,
                  ...(request.workspaceEphemeralDenyReadPaths ?? []),
                ]).map((dir) => `${tomlString(dir)}="none"`);
                return `permissions.eval_workspace.filesystem={":root"="read",":workspace_roots"={"."="write",".git"="write"}${
                  ephemeralDenyEntries.length > 0
                    ? `,${ephemeralDenyEntries.join(",")}`
                    : ""
                }}`;
              })()
            : 'permissions.eval_workspace.filesystem={":minimal"="read",":workspace_roots"={"."="write",".git"="write"}}';
        const includeOnlyEnv =
          platform === "win32"
            ? 'shell_environment_policy.include_only=["PATH","LANG","LC_*","TERM","PWD","GIT_*","SYSTEMROOT","WINDIR","COMSPEC","PATHEXT","OS","PROCESSOR_ARCHITECTURE"]'
            : 'shell_environment_policy.include_only=["PATH","LANG","LC_*","TERM","PWD","GIT_*"]';
        args.push(
          "-c",
          'default_permissions="eval_workspace"',
          "-c",
          filesystemConfig,
          "-c",
          "permissions.eval_workspace.network={enabled=false}",
          "-c",
          "allow_login_shell=false",
          "-c",
          'shell_environment_policy.inherit="all"',
          "-c",
          "shell_environment_policy.ignore_default_excludes=false",
          "-c",
          includeOnlyEnv,
          "-c",
          'shell_environment_policy.exclude=["*KEY*","*SECRET*","*TOKEN*","*OAUTH*","*CREDENTIAL*","*PASSWORD*"]',
          "--disable",
          "apps",
          "--disable",
          "plugins",
          "--disable",
          "multi_agent",
          "--disable",
          "multi_agent_v2",
          "--disable",
          "skill_search",
          "--disable",
          "tool_suggest",
          "-c",
          'web_search="disabled"',
        );
      } else if (request.artifactWrites.length > 0) {
        args.push("--sandbox", "workspace-write");
      }
      if (reader)
        args.push(
          ...codexReaderArgs(
            reader,
            stagedRoot!,
            request.workspaceExecution === true,
          ),
        );
      // A resumed thread otherwise asks for approval, which `exec` cannot give.
      if (conversation?.kind === "resume")
        args.push("-c", 'approval_policy="never"', "resume", conversation.id);
      args.push("-");
      if (request.workspaceHooks !== undefined) checkHookLaunch(request, args);
      return args;
    }
    case "copilot": {
      if (request.workspaceExecution) {
        const supportErr = workspaceSupportError("copilot", platform);
        if (supportErr !== null) throw new Error(supportErr);
      }
      const args = [
        "--model",
        request.model,
        ...(effort !== undefined ? ["--reasoning-effort", effort] : []),
        "--no-custom-instructions",
        "--disable-builtin-mcps",
        "--silent",
        "--output-format",
        "json",
      ];
      // Copilot takes the same flag to create a session and to resume it.
      const session = request.conversation;
      if (session !== undefined && session.kind !== "single") {
        if (session.id === undefined)
          throw new Error("copilot needs a session id to start a conversation");
        args.push("--session-id", session.id);
      }
      // The allow rule names the whole server: the batch launcher refuses the
      // parentheses a per-tool rule needs.
      if (reader)
        args.push(
          "--additional-mcp-config",
          `@${reader.mcpConfig.path}`,
          "--available-tools",
          ...copilotReaderTools,
          "--allow-tool",
          "packet",
        );
      return args;
    }
    case "agy": {
      if (request.workspaceExecution) {
        const supportErr = workspaceSupportError("agy", platform);
        if (supportErr !== null) throw new Error(supportErr);
      }
      if (request.artifactWrites.length > 0) {
        throw new Error("agy cannot confine writes to declared outputs");
      }
      const args = [
        "--model",
        request.model,
        ...(effort !== undefined ? ["--effort", effort] : []),
        "--disable-slash-commands",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
      ];
      if (request.conversation?.kind === "resume")
        args.push("--conversation", request.conversation.id);
      if (request.outputSchemaPath) {
        args.push("--json-schema", request.outputSchemaPath);
      } else if (request.jsonSchema) {
        args.push("--json-schema", request.jsonSchema);
      }
      args.push("--settings", JSON.stringify(agySettings(request)));
      return args;
    }
    default:
      throw new Error(
        `unknown provider ${quoteDiagnostic(decodeByteString(encodeByteString(request.lane)))}`,
      );
  }
}
