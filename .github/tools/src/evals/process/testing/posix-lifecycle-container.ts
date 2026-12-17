import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pinnedKoffiVersion } from "../koffi-pin.ts";

type Image = { Id: string; Os: string; Architecture: string };
type Dependency = {
  volume: string;
  owner: string;
  image: string;
  koffi: string;
};
type Volume = { Name: string; Labels: Record<string, string> };
type Container = {
  Id: string;
  Name: string;
  Image: string;
  Config: { Labels: Record<string, string> };
  HostConfig: { NetworkMode: string; PidMode: string };
  State: { Running: boolean; ExitCode: number; Status: string };
};

const mode = process.argv[2];
assert.ok(
  mode === "abi" ||
    mode === "test" ||
    mode === "deps" ||
    mode === "stdin" ||
    mode === "shim" ||
    mode === "shim-responder" ||
    mode === "shim-survivors" ||
    mode === "borrowed-stdin" ||
    mode === "prerequisite" ||
    mode === "provider",
  "expected abi, deps, test, stdin, shim, borrowed-stdin or prerequisite mode",
);
if (
  mode === "shim" ||
  mode === "shim-responder" ||
  mode === "shim-survivors" ||
  mode === "borrowed-stdin" ||
  mode === "prerequisite" ||
  mode === "provider"
)
  assert.equal(
    process.argv.length,
    3,
    "fixed shim suite accepts no extra selection",
  );
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
const owner = randomUUID();
const name = `agentics-posix-${owner}`;
const evidence = path.join(
  root,
  mode === "shim-survivors"
    ? ".audit/t22-cd-red"
    : "docs/specs/2026-11/feature-1097-evaluation-pipeline/temp/s5-posix-native",
  `${mode}-${owner}`,
);
mkdirSync(evidence, { recursive: true });
const imageName = "agentics-validate-1181:stage2";
const dependencyRecord =
  mode === "shim-survivors"
    ? path.join(root, ".audit/t22-cd-red/dependencies.json")
    : path.join(path.dirname(evidence), "dependencies.json");

function docker(args: string[], timeout = 15000) {
  const result = spawnSync("docker", args, {
    encoding: "utf8",
    windowsHide: true,
    timeout,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `docker ${args[0]} failed (${result.status}): ${result.stderr.trim()}`,
    );
  return result.stdout.trim();
}

const image = (
  JSON.parse(docker(["image", "inspect", imageName])) as [Image]
)[0];
const daemonId =
  mode === "shim-survivors"
    ? docker(["info", "--format", "{{.ID}}"])
    : undefined;
assert.equal(image.Os, "linux");
assert.equal(image.Architecture, "amd64");
const script =
  mode === "abi"
    ? "cc -std=c11 -Wall -Wextra -Werror /repo/.github/tools/src/evals/process/vectors/generate-posix-abi.c -o /tmp/posix-abi; /tmp/posix-abi"
    : mode === "shim-survivors"
      ? "cd /repo; export AGENTICS_SHIM_SUITE_CONTAINED=linux-namespace; exec node --test --test-reporter=tap --test-concurrency=1 .github/tools/src/evals/compare/shims/survivors.fixture.ts"
      : mode === "deps"
        ? `node --version; npm --version; mkdir -p /tmp/home; npm install --prefix /install --ignore-scripts --no-audit --no-fund --save-exact koffi@${pinnedKoffiVersion()}; node -e 'const k=require("/install/node_modules/koffi"); if(k.version!=="${pinnedKoffiVersion()}") process.exit(3); console.log("koffi="+k.version)'`
        : mode === "stdin"
          ? "cd /repo; export AGENTICS_STDIN_SUITE_CONTAINED=linux-namespace; exec node --test --test-reporter=tap --test-concurrency=1 .github/tools/src/evals/provider/stdin.test.ts .github/tools/src/evals/provider/stdin-ownership.test.ts"
          : mode === "provider"
            ? "cd /repo; export AGENTICS_PROVIDER_CONTAINED=linux-namespace AGENTICS_PROVIDER_GROUP=all; exec /usr/bin/timeout --signal=KILL 100s node --test --test-isolation=none --test-reporter=tap --test-concurrency=1 .github/tools/src/evals/provider/run.fixture.ts"
            : mode === "prerequisite"
              ? "cd /repo; export AGENTICS_PREREQUISITE_CONTAINED=linux-namespace; exec node --test --test-reporter=tap --test-concurrency=1 .github/tools/src/evals/process/process-prerequisite.fixture.ts"
              : mode === "borrowed-stdin"
                ? "cd /repo; export AGENTICS_BORROWED_STDIN_CONTAINED=linux-namespace; exec node --test --test-reporter=tap --test-concurrency=1 .github/tools/src/evals/process/borrowed-stdin.fixture.ts"
                : mode === "shim" || mode === "shim-responder"
                  ? `cd /repo; export AGENTICS_SHIM_SUITE_CONTAINED=linux-namespace; exec node --test --test-reporter=tap --test-concurrency=1 ${mode === "shim-responder" ? ".github/tools/src/evals/compare/shims/responder.fixture.ts" : ".github/tools/src/evals/compare/shims/shim-cli.fixture.ts .github/tools/src/evals/compare/shims/shim-descendants.fixture.ts .github/tools/src/evals/compare/shims/install.fixture.ts .github/tools/src/evals/compare/shims/responder.fixture.ts"}`
                  : "cd /repo; exec node --test --test-concurrency=1 .github/tools/src/evals/process/posix.test.ts .github/tools/src/evals/process/posix-capture.test.ts";
let id: string | undefined;
let failure: unknown;
let result: SpawnSyncReturns<string> | undefined;
let dependency: Dependency | undefined;
let retainDependencies = false;

function verifyDependency() {
  const volume = (
    JSON.parse(docker(["volume", "inspect", dependency!.volume])) as [Volume]
  )[0];
  assert.equal(volume.Name, dependency!.volume);
  assert.equal(volume.Labels["agentics.posix.owner"], dependency!.owner);
  assert.equal(volume.Labels["agentics.posix.koffi"], pinnedKoffiVersion());
  assert.equal(dependency!.image, image.Id);
  return volume;
}

function inspect(reference: string) {
  const value = (JSON.parse(docker(["inspect", reference])) as [Container])[0];
  assert.equal(value.Name, `/${name}`, "owned container name changed");
  assert.equal(
    value.Config.Labels["agentics.posix.owner"],
    owner,
    "container ownership changed",
  );
  assert.equal(value.Image, image.Id, "owned container image changed");
  if (id) assert.equal(value.Id, id, "owned container identity changed");
  return value;
}

try {
  if (mode === "deps") {
    dependency = {
      volume: `agentics-posix-deps-${owner}`,
      owner,
      image: image.Id,
      koffi: pinnedKoffiVersion(),
    };
    docker([
      "volume",
      "create",
      "--label",
      `agentics.posix.owner=${owner}`,
      "--label",
      `agentics.posix.koffi=${pinnedKoffiVersion()}`,
      dependency.volume,
    ]);
    verifyDependency();
  } else if (
    mode === "test" ||
    mode === "shim" ||
    mode === "shim-responder" ||
    mode === "shim-survivors" ||
    mode === "borrowed-stdin" ||
    mode === "prerequisite" ||
    mode === "provider"
  ) {
    dependency = JSON.parse(readFileSync(dependencyRecord, "utf8"));
    verifyDependency();
    // runc cannot create a missing nested mountpoint in the read-only repo bind.
    if (
      mode === "shim" ||
      mode === "shim-responder" ||
      mode === "shim-survivors" ||
      mode === "borrowed-stdin" ||
      mode === "prerequisite" ||
      mode === "provider"
    )
      mkdirSync(path.join(root, "node_modules"), { recursive: true });
  }
  const dependencyMounts =
    mode === "deps"
      ? [
          "--tmpfs",
          "/install:rw,exec,nosuid,size=4m",
          "--mount",
          `type=volume,source=${dependency!.volume},target=/install/node_modules`,
          "--env",
          "HOME=/tmp/home",
          "--env",
          "npm_config_cache=/tmp/npm-cache",
        ]
      : mode === "test" ||
          mode === "shim" ||
          mode === "shim-responder" ||
          mode === "shim-survivors" ||
          mode === "borrowed-stdin" ||
          mode === "prerequisite" ||
          mode === "provider"
        ? [
            "--mount",
            `type=volume,source=${dependency!.volume},target=/repo/node_modules,readonly`,
          ]
        : [];
  id = docker(
    [
      "create",
      "--pull=never",
      "--name",
      name,
      "--label",
      `agentics.posix.owner=${owner}`,
      "--network",
      mode === "deps" ? "bridge" : "none",
      "--ipc",
      "private",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--pids-limit",
      "128",
      "--memory",
      "512m",
      "--cpus",
      "2",
      "--read-only",
      "--tmpfs",
      mode === "stdin" || mode === "shim"
        ? "/tmp:rw,exec,nosuid,size=256m"
        : "/tmp:rw,exec,nosuid,size=64m",
      "--mount",
      `type=bind,source=${root},target=/repo,readonly`,
      ...dependencyMounts,
      "--env",
      "AGENTICS_POSIX_LIFECYCLE_CONTAINER=1",
      "--entrypoint",
      "/usr/bin/timeout",
      image.Id,
      "--signal=KILL",
      "120s",
      "/bin/sh",
      "-eu",
      "-c",
      script,
    ],
    mode === "provider" ? 45000 : 15000,
  );
  assert.match(id, /^[a-f0-9]{64}$/);
  const before = inspect(id);
  assert.equal(
    before.HostConfig.NetworkMode,
    mode === "deps" ? "bridge" : "none",
  );
  assert.notEqual(before.HostConfig.PidMode, "host");
  writeFileSync(
    path.join(evidence, "ownership.json"),
    JSON.stringify(
      {
        id,
        name,
        image: image.Id,
        mode,
        ...(mode === "shim-survivors"
          ? {
              daemonId,
              owner,
              network: before.HostConfig.NetworkMode,
              dependency,
            }
          : {}),
      },
      null,
      2,
    ),
  );
  result = spawnSync("docker", ["start", "--attach", id], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 140000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  writeFileSync(path.join(evidence, "stdout.log"), result.stdout ?? "");
  writeFileSync(path.join(evidence, "stderr.log"), result.stderr ?? "");
  if (result.error) throw result.error;
  const after = inspect(id);
  assert.equal(after.State.Running, false, "owned namespace did not stop");
  writeFileSync(
    path.join(evidence, "terminal.json"),
    JSON.stringify({ state: after.State, cliExit: result.status }, null, 2),
  );
  assert.equal(
    result.status,
    after.State.ExitCode,
    "Docker CLI and container exit disagree",
  );
  if (mode === "abi" && result.status === 0) {
    const generated = JSON.parse(result.stdout);
    const target = path.join(
      root,
      ".github/tools/src/evals/process/vectors/linux-glibc-x64.json",
    );
    const formatted = `${JSON.stringify(generated, null, 2)}\n`;
    if (process.argv.includes("--write")) writeFileSync(target, formatted);
    else
      assert.deepEqual(
        generated,
        JSON.parse(readFileSync(target, "utf8")),
        "compiled ABI differs from retained manifest",
      );
  }
  if (mode === "deps" && result.status === 0) {
    writeFileSync(dependencyRecord, `${JSON.stringify(dependency, null, 2)}\n`);
    retainDependencies = true;
  }
  process.stdout.write(result.stdout ?? "");
  process.stderr.write(result.stderr ?? "");
  if (result.status !== 0) process.exitCode = result.status ?? 1;
} catch (error) {
  failure = error;
  process.exitCode = 1;
} finally {
  try {
    if (!id) {
      const created = inspect(name);
      id = created.Id;
    }
    const current = inspect(id);
    if (current.State.Running) docker(["kill", "--signal=KILL", id]);
    docker(["wait", id]);
    const stopped = inspect(id);
    assert.equal(
      stopped.State.Running,
      false,
      "owned namespace cleanup unconfirmed",
    );
    writeFileSync(
      path.join(evidence, "cleanup.json"),
      JSON.stringify(
        { id, confirmedStopped: true, state: stopped.State.Status },
        null,
        2,
      ),
    );
    docker(["rm", id]);
  } catch (error) {
    writeFileSync(path.join(evidence, "cleanup-error.txt"), String(error));
    process.stderr.write(`owned container cleanup failed: ${error}\n`);
    process.exitCode = 1;
  }
  if (mode === "deps" && dependency && !retainDependencies) {
    try {
      verifyDependency();
      docker(["volume", "rm", dependency.volume]);
    } catch (error) {
      process.stderr.write(`owned dependency cleanup failed: ${error}\n`);
      process.exitCode = 1;
    }
  }
  if (failure) process.stderr.write(`${failure}\n`);
  process.stdout.write(`evidence=${evidence}\n`);
}
