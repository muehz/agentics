/**
 * Docker containment for `Workspace:` execution. A subject's commands and a
 * bank's `command` checks run in containers with no network and no host mounts
 * but the repository they are about, plus two engine-staged extras: the `agx`
 * binary, read-only, and the workspace's bare `origin` when the bank declares
 * a remote. The provider CLI itself stays on the host.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { message } from "../platform/error-message.ts";
import {
  subjectAuthorEmail,
  subjectAuthorName,
  workspaceAgxPath,
  workspaceOriginPath,
  type WorkspaceCommandRunner,
} from "./types.ts";

/** How long one `command` check may run before it counts as failed. */
const checkTimeoutSeconds = 120;

// A container outlives its lane only if the engine is killed before cleanup.
const containerLifetimeSeconds = 4 * 60 * 60;

/** A running `docker` invocation's outcome. `code` is null when it never exited. */
interface DockerResult {
  code: number | null;
  output: string;
}

/** Runs `docker` with `args`. Tests replace it. */
export type Docker = (args: readonly string[]) => Promise<DockerResult>;

export const docker: Docker = (args) =>
  new Promise((resolve) => {
    execFile(
      "docker",
      [...args],
      {
        encoding: "utf8",
        maxBuffer: 4 << 20,
        // The container enforces its own deadline; this one covers a daemon
        // that stopped answering.
        timeout: (checkTimeoutSeconds + 60) * 1000,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const code =
          error === null
            ? 0
            : typeof error.code === "number"
              ? error.code
              : null;
        resolve({
          code,
          output:
            stdout + stderr + (code === null && error ? message(error) : ""),
        });
      },
    );
  });

const isolation = [
  "--network",
  "none",
  "--cap-drop",
  "ALL",
  "--security-opt",
  "no-new-privileges",
  "--read-only",
  "--tmpfs",
  "/tmp:rw,exec,nosuid,nodev,size=512m",
  "--env",
  "HOME=/tmp",
  "--memory",
  "1g",
  "--pids-limit",
  "512",
];

/** The host user the repository files belong to, as far as the host knows. */
export interface HostIdentity {
  platform: NodeJS.Platform;
  uid: number | undefined;
  gid: number | undefined;
}

/** The identity of this process. */
function currentHost(): HostIdentity {
  return {
    platform: process.platform,
    uid: process.getuid?.(),
    gid: process.getgid?.(),
  };
}

/**
 * Arguments that run a container as the repository's owner. The staged
 * directories are 0700 and the files 0600, and with every capability dropped
 * even root cannot read what another user owns, so on a native Linux engine a
 * non-root host user's files are out of reach of the image's default root.
 * Docker Desktop presents bind mounts as owned by the container's user, and a
 * rootless engine already maps container root to the host user, so both keep
 * the image's default. A root host owns the files as root already.
 */
// Memoize `docker info --format {{.SecurityOptions}}` per (run, host) so
// repeated container starts and command checks avoid redundant daemon probes.
const rootlessCache = new WeakMap<Docker, Map<string, Promise<boolean>>>();

function isRootlessDaemon(run: Docker, hostKey: string): Promise<boolean> {
  let byHost = rootlessCache.get(run);
  if (byHost === undefined) {
    byHost = new Map();
    rootlessCache.set(run, byHost);
  }
  const existing = byHost.get(hostKey);
  if (existing !== undefined) return existing;
  const hostMap = byHost;
  const pending = run(["info", "--format", "{{.SecurityOptions}}"]).then(
    (info) => {
      if (info.code !== 0) {
        hostMap.delete(hostKey);
        return false;
      }
      return /rootless/i.test(info.output);
    },
    (error) => {
      hostMap.delete(hostKey);
      throw error;
    },
  );
  byHost.set(hostKey, pending);
  return pending;
}

async function ownerArgs(run: Docker, host: HostIdentity): Promise<string[]> {
  const { platform, uid, gid } = host;
  if (platform !== "linux" || uid === undefined || gid === undefined) return [];
  if (uid === 0) return [];
  const hostKey = `${platform}:${uid}:${gid}`;
  if (await isRootlessDaemon(run, hostKey)) return [];
  return ["--user", `${uid}:${gid}`];
}

/** The script the shell tool's MCP server runs as. */
export const shellServerScript = fileURLToPath(
  new URL("./shell-server.ts", import.meta.url),
);

/** A started container holding one disposable repository at `/work`. */
export interface WorkspaceContainer {
  readonly id: string;
  /** Kills the container and everything running in it. Safe to call twice. */
  remove(): Promise<void>;
}

/** Host paths the engine mounts into a container beside the repository. */
export interface WorkspaceMounts {
  /** The staged `agx` binary, mounted read-only at `workspaceAgxPath`. */
  agx?: string;
  /** The bare `origin` repository, mounted read-write at `workspaceOriginPath`. */
  originDir?: string;
}

/** Starts an idle container with `repoDir` mounted read-write at `/work`. */
export async function startWorkspaceContainer(
  image: string,
  repoDir: string,
  run: Docker = docker,
  host: HostIdentity = currentHost(),
  mounts: WorkspaceMounts = {},
): Promise<WorkspaceContainer> {
  const name = "agentics-evals-workspace-" + randomBytes(12).toString("hex");
  // The mounted files belong to the host user, not to the container's.
  const safeDirectories = [
    "/work",
    ...(mounts.originDir !== undefined ? [workspaceOriginPath] : []),
  ];
  const identity = {
    GIT_AUTHOR_NAME: subjectAuthorName,
    GIT_AUTHOR_EMAIL: subjectAuthorEmail,
    GIT_COMMITTER_NAME: subjectAuthorName,
    GIT_COMMITTER_EMAIL: subjectAuthorEmail,
    GIT_CONFIG_COUNT: String(safeDirectories.length),
    ...Object.fromEntries(
      safeDirectories.flatMap((dir, i) => [
        [`GIT_CONFIG_KEY_${i}`, "safe.directory"],
        [`GIT_CONFIG_VALUE_${i}`, dir],
      ]),
    ),
  };
  const started = await run([
    "run",
    "--detach",
    "--rm",
    "--init",
    "--name",
    name,
    ...isolation,
    ...(await ownerArgs(run, host)),
    ...Object.entries(identity).flatMap(([k, v]) => ["--env", `${k}=${v}`]),
    "--volume",
    `${repoDir}:/work`,
    ...(mounts.originDir !== undefined
      ? ["--volume", `${mounts.originDir}:${workspaceOriginPath}`]
      : []),
    ...(mounts.agx !== undefined
      ? ["--volume", `${mounts.agx}:${workspaceAgxPath}:ro`]
      : []),
    "--workdir",
    "/work",
    image,
    "sleep",
    String(containerLifetimeSeconds),
  ]);
  if (started.code !== 0)
    throw new Error(
      `start workspace container from ${image}: ${started.output.trim()}`,
    );
  let removed: Promise<void> | undefined;
  return {
    id: name,
    remove: () =>
      (removed ??= run(["rm", "--force", name]).then((result) => {
        if (result.code !== 0 && !/No such container/i.test(result.output))
          throw new Error(
            `remove workspace container ${name}: ${result.output.trim()}`,
          );
      })),
  };
}

/**
 * Returns the runner for `command` checks. Each command gets a fresh container
 * and its own writable copy of the captured repository, so one check cannot
 * change what the next one or the retained evidence sees. `$BASE` is the commit
 * the subject started from.
 */
export function containerCommandRunner(
  image: string,
  run: Docker = docker,
  host: HostIdentity = currentHost(),
  mounts: Pick<WorkspaceMounts, "agx"> = {},
): WorkspaceCommandRunner {
  return async ({ repoDir, baseCommit, command }) => {
    const result = await run([
      "run",
      "--rm",
      "--init",
      ...isolation,
      ...(await ownerArgs(run, host)),
      "--env",
      `BASE=${baseCommit}`,
      "--volume",
      `${repoDir}:/src:ro`,
      ...(mounts.agx !== undefined
        ? ["--volume", `${mounts.agx}:${workspaceAgxPath}:ro`]
        : []),
      image,
      "timeout",
      "--kill-after=5",
      String(checkTimeoutSeconds),
      "bash",
      "--noprofile",
      "--norc",
      "-c",
      // A captured repository's config sets an empty `diff.external` for the
      // host's git, which makes a plain `git diff` try to run "".
      `cp -a /src /tmp/repo && cd /tmp/repo || exit 125\ngit config --unset-all diff.external\n${command}`,
    ]);
    // 125 to 127 are docker's and the shell's own failures. Reporting them as a
    // failed check would fail a subject for a broken image or daemon.
    if (result.code === null || (result.code >= 125 && result.code <= 127))
      throw new Error(
        `command check could not run (exit ${result.code ?? "none"}): ${result.output.trim()}`,
      );
    const tail = result.output.trim().slice(-600);
    return {
      passed: result.code === 0,
      detail: `exit ${result.code}` + (tail === "" ? "" : `: ${tail}`),
    };
  };
}
