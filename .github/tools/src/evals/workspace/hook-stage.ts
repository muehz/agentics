import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { digest } from "../evidence/validate.ts";
import {
  bindWorkspaceHooks,
  probeWorkspaceHooks,
  type HookAdapter,
  type HookCapability,
} from "../provider/hook-policy.ts";
import { tempDirectory } from "../provider/temp-directory.ts";
import { removeWorkspaceTree } from "./cleanup.ts";
import { guardSandboxArgs, type HookBridgeContext } from "./hook-bridge.ts";
import type { HookInputs } from "./hook-inputs.ts";
import {
  createHookJournal,
  faultHookJournal,
  readHookJournal,
  type HookJournal,
} from "./hook-journal.ts";
import { HOOK_BINARY_LIMIT, HOOK_JSON_LIMIT } from "./hook-profile.ts";
import { assertOutsideHostRepo } from "./paths.ts";
import type { StagedWorkspace } from "./types.ts";

type Workspace = Pick<StagedWorkspace, "rootDir" | "repoDir" | "homeDir">;
interface Options {
  inputs: HookInputs;
  adapter: HookAdapter | undefined;
  executable: string | undefined;
  tempDir?: () => Promise<string>;
  /** Packet and output roots known before the disposable reader exists. */
  denyReadPaths?: readonly string[];
}

export interface HookStage {
  /** Include this disposable sibling in the subject's ephemeral read denials. */
  readonly privateDir: string;
  readonly home: string;
  readonly journal: HookJournal;
  /** Call after the previous turn settles. Include this turn's staged reader
   * paths and the absolute lane deadline in epoch milliseconds (0 if unset). */
  bindTurn(
    turn: number,
    deadlineMs: number,
    denyReadPaths: readonly string[],
    ephemeralDenyReadPaths?: readonly string[],
  ): HookCapability;
  release(): Promise<void>;
}

export interface HookStageFactory {
  readonly inputs: HookInputs;
  /** Policy check only. The probe's temporary home has already been removed. */
  readonly probe: HookCapability;
  stage(workspace: Workspace): Promise<HookStage>;
}

const stagingFailure = "workspace hook staging failed";

async function releaseTree(dir: string) {
  try {
    await removeWorkspaceTree(dir);
  } catch {
    throw new Error(stagingFailure);
  }
}

async function probeWorkspace(tempDir: () => Promise<string>) {
  let rootDir: string | undefined;
  try {
    const base = realpathSync.native(await tempDir());
    rootDir = realpathSync.native(mkdtempSync(join(base, "hook-probe-")));
    const repoDir = join(rootDir, "repo"),
      homeDir = join(rootDir, "home");
    mkdirSync(repoDir, { mode: 0o700 });
    mkdirSync(homeDir, { mode: 0o700 });
    return { rootDir, repoDir, homeDir };
  } catch {
    if (rootDir) await releaseTree(rootDir);
    throw new Error(stagingFailure);
  }
}

// Hash the installed file in bounded blocks. A turn must never launch from a
// replacement, a second link, or a writable copy of the pinned image.
function verifyFile(path: string, expected: string, binary = false) {
  const fd = openSync(
    path,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const file = fstatSync(fd, { bigint: true });
    const link = lstatSync(path, { bigint: true });
    if (
      !file.isFile() ||
      file.nlink !== 1n ||
      link.isSymbolicLink() ||
      !link.isFile() ||
      link.nlink !== 1n ||
      link.dev !== file.dev ||
      link.ino !== file.ino ||
      file.size > (binary ? HOOK_BINARY_LIMIT : HOOK_JSON_LIMIT) ||
      file.mode & 0o222n ||
      (binary && process.platform !== "win32" && !(file.mode & 0o100n))
    )
      throw new Error(stagingFailure);
    const hash = createHash("sha256");
    const block = Buffer.alloc(64 * 1024);
    let remaining = Number(file.size);
    while (remaining) {
      const count = readSync(
        fd,
        block,
        0,
        Math.min(remaining, block.length),
        null,
      );
      if (!count) throw new Error(stagingFailure);
      hash.update(block.subarray(0, count));
      remaining -= count;
    }
    const after = fstatSync(fd, { bigint: true });
    if (
      after.size !== file.size ||
      after.mtimeNs !== file.mtimeNs ||
      hash.digest("hex") !== expected
    )
      throw new Error(stagingFailure);
  } finally {
    closeSync(fd);
  }
}

async function stageAttempt(options: Options, workspace: Workspace) {
  let privateDir: string | undefined;
  try {
    // Canonicalize engine-created workspace temp paths (e.g. macOS /var -> /private/var)
    // before strict no-link separation checks against operator roots.
    const rootDir = realpathSync.native(workspace.rootDir);
    const repoDir = realpathSync.native(workspace.repoDir);
    const homeDir = realpathSync.native(workspace.homeDir);
    assertOutsideHostRepo(rootDir, options.inputs.sourceRoot);
    options.inputs.assertSeparate(rootDir);
    privateDir = realpathSync.native(mkdtempSync(join(rootDir, "hooks-")));
    options.inputs.assertSeparate(privateDir);
    return install(options, { rootDir, repoDir, homeDir }, privateDir);
  } catch {
    if (privateDir) await releaseTree(privateDir);
    throw new Error(stagingFailure);
  }
}

function installPins(inputs: HookInputs, privateDir: string, home: string) {
  const { profile } = inputs;
  const binary = join(
    privateDir,
    profile.platform === "win32" ? "agx.exe" : "agx",
  );
  const bytes = inputs.copyBytes();
  const exclusive = { flag: "wx", mode: 0o400 };
  writeFileSync(binary, bytes.binary, { ...exclusive, mode: 0o500 });
  writeFileSync(join(privateDir, "hook.json"), bytes.config, exclusive);
  writeFileSync(join(privateDir, "review.json"), bytes.review, exclusive);
  writeFileSync(join(home, "hooks.json"), profile.definition, exclusive);
  const configSha256 = digest(bytes.config);
  function verifyStage() {
    verifyFile(join(privateDir, "hook.json"), configSha256);
    verifyFile(join(privateDir, "review.json"), profile.reviewSha256);
    verifyFile(join(home, "hooks.json"), profile.definitionSha256);
    verifyFile(binary, profile.binarySha256, true);
  }
  verifyStage();
  return { binary, verifyStage };
}

function install(
  { inputs, adapter, executable, denyReadPaths = [] }: Options,
  workspace: Workspace,
  privateDir: string,
) {
  const { repoDir, homeDir } = workspace;
  const { profile } = inputs;
  const home = join(privateDir, "codex");
  const guardHome = join(privateDir, "guard");
  const temp = join(privateDir, "tmp");
  const journal = createHookJournal(join(privateDir, "journal"));
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(guardHome, { mode: 0o700 });
  mkdirSync(temp, { mode: 0o700 });
  const { binary, verifyStage } = installPins(inputs, privateDir, home);

  let released: Promise<void> | undefined;
  const turnPath = join(privateDir, "turn.json");
  let lastTurn = 0;
  function discover(
    check: typeof bindWorkspaceHooks,
    turn: number,
    deadlineMs: number,
    additionalHostDenials: readonly string[],
    additionalEphemeralDenials: readonly string[] = [],
  ) {
    if (released) throw new Error(stagingFailure);
    try {
      if (lastTurn) unlinkSync(turnPath);
      if (
        turn !== lastTurn + 1 ||
        !Number.isSafeInteger(deadlineMs) ||
        deadlineMs < 0 ||
        readHookJournal(journal, lastTurn).status === "error"
      )
        throw new Error(stagingFailure);
      const context: HookBridgeContext = {
        turn,
        deadlineMs,
        journal,
        repoDir,
        privateDir,
        guardHome,
        binary,
        // Offline request only. The injected transport translates this to a
        // local double, never a native sandbox or Windows ACL change.
        sandbox: {
          command: process.execPath,
          args: guardSandboxArgs(
            profile.platform,
            privateDir,
            [homeDir, ...additionalEphemeralDenials],
            [inputs.sourceRoot, ...denyReadPaths, ...additionalHostDenials],
          ),
        },
      };
      verifyStage();
      writeFileSync(turnPath, JSON.stringify(context), {
        flag: "wx",
        mode: 0o600,
      });
      lastTurn = turn;
    } catch {
      faultHookJournal(journal);
      throw new Error(stagingFailure);
    }
    try {
      return check(adapter, profile, home, executable);
    } catch (error) {
      faultHookJournal(journal);
      try {
        unlinkSync(turnPath);
      } catch {
        throw new Error(stagingFailure);
      }
      throw error;
    }
  }
  const stage: HookStage = {
    privateDir,
    home,
    journal,
    bindTurn: (turn, deadlineMs, paths, ephemeral = []) =>
      discover(bindWorkspaceHooks, turn, deadlineMs, paths, ephemeral),
    release: () => (released ??= releaseTree(privateDir)),
  };
  return { stage, probe: () => discover(probeWorkspaceHooks, 1, 0, []) };
}

export async function prepareHookStage(
  options: Options,
): Promise<HookStageFactory> {
  const { inputs, adapter, executable, tempDir = tempDirectory } = options;
  const pinned = {
    inputs,
    adapter,
    executable,
    denyReadPaths: [...(options.denyReadPaths ?? [])],
  };
  const workspace = await probeWorkspace(tempDir);
  try {
    const disposable = await stageAttempt(pinned, workspace);
    return {
      inputs,
      probe: disposable.probe(),
      stage: async (workspace) => (await stageAttempt(pinned, workspace)).stage,
    };
  } finally {
    await releaseTree(workspace.rootDir);
  }
}
