/**
 * Puts the `agx` command inside a workspace container. A skill calls bare
 * `agx flow ...`, so a subject without it stops before it writes anything.
 *
 * The engine builds a linux binary from this checkout's `hooks/go` and the
 * container mounts it read-only at `workspaceAgxPath`. Nothing is baked into
 * the image and the container gets no network. `agx flow` needs no plugin root:
 * it reads the repository through `git` and a few `FLOW_*` variables, and
 * nothing in it resolves a provider or the plugin directory.
 */
import { execFile } from "node:child_process";
import { chmod, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { message } from "../platform/error-message.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { docker, type Docker } from "./container.ts";

/** A Go architecture a container engine runs. */
/** A case that asserts the helper is missing declares `- **agx:** \`absent\``. */
export function wantsAgx(spec: { agx?: "absent" }): boolean {
  return spec.agx !== "absent";
}

export type AgxArchitecture = "amd64" | "arm64";

/** Builds `agx` for linux/`arch` at `output`. Tests replace it. */
export type AgxBuild = (arch: AgxArchitecture, output: string) => Promise<void>;

/** The Go module that holds `cmd/hook`, which is the `agx` binary. */
const hooksModuleDir = fileURLToPath(
  new URL("../../../../../hooks/go/", import.meta.url),
);

const buildTimeoutSeconds = 300;

/**
 * Maps the engine's reported architecture to a Go one. Docker reports
 * `x86_64` and `aarch64`; a remote engine can report the Go names.
 */
export function agxArchitecture(engine: string): AgxArchitecture {
  switch (engine.trim().toLowerCase()) {
    case "x86_64":
    case "amd64":
      return "amd64";
    case "aarch64":
    case "arm64":
      return "arm64";
    default:
      throw new Error(
        `agx for the workspace container: unsupported engine architecture ${JSON.stringify(engine.trim())}`,
      );
  }
}

/**
 * The flags `hooks/go/Makefile` builds the release binaries with, minus the
 * source-digest stamp that only provenance checks read: a static, trimmed,
 * VCS-free build, so the same source gives the same bytes on every host.
 */
const goBuild: AgxBuild = (arch, output) =>
  new Promise((resolve, reject) => {
    execFile(
      "go",
      [
        "build",
        "-trimpath",
        "-buildvcs=false",
        "-ldflags=-s -w",
        "-o",
        output,
        "./cmd/hook",
      ],
      {
        cwd: hooksModuleDir,
        env: {
          ...process.env,
          GOOS: "linux",
          GOARCH: arch,
          CGO_ENABLED: "0",
          GOAMD64: "v1",
          GOARM64: "v8.0",
          // The module pins its toolchain. Fetching another is a network
          // fetch the evaluation never asked for.
          GOTOOLCHAIN: "local",
        },
        encoding: "utf8",
        maxBuffer: 1 << 20,
        timeout: buildTimeoutSeconds * 1000,
        windowsHide: true,
      },
      (error, stdout, stderr) =>
        error === null
          ? resolve()
          : reject(
              new Error(
                `build agx for the workspace container (needs the Go toolchain hooks/go/go.mod pins): ${(stdout + stderr).trim() || message(error)}`,
                { cause: error },
              ),
            ),
    );
  });

/**
 * Builds `agx` for the container engine's architecture into `dir` and returns
 * the file's host path, ready to mount at `workspaceAgxPath`.
 */
export async function stageAgx(
  dir: string,
  options: { run?: Docker; build?: AgxBuild } = {},
): Promise<string> {
  const run = options.run ?? docker;
  const info = await run(["info", "--format", "{{.Architecture}}"]);
  if (info.code !== 0)
    throw new Error(
      `agx for the workspace container: cannot read the engine architecture: ${info.output.trim()}`,
    );
  const arch = agxArchitecture(info.output);
  await mkdir(nodeFsPath(dir), { recursive: true, mode: 0o700 });
  const output = path.join(dir, "agx");
  await (options.build ?? goBuild)(arch, output);
  // The mounted file keeps this mode, and the container's user must be able to run it.
  await chmod(nodeFsPath(output), 0o755);
  return output;
}
