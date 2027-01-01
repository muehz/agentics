import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { lstat, mkdir, open, writeFile } from "node:fs/promises";
import path from "node:path";
import { compareBytes, quoteDiagnostic, toLower } from "../encoding/text.ts";
import { digest } from "../evidence/validate.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { tempDirectory } from "../provider/temp-directory.ts";
import { readFileBounded, readOpenedFileBounded } from "../storage/read.ts";
import { openRoot, type Root } from "../storage/root.ts";
import { removeWorkspaceTree } from "./cleanup.ts";
import {
  createIsolatedGitHome,
  createLocalOrigin,
  detectRepoFileMode,
  initGitRepo,
  isolatedGitEnv,
  runIsolatedGit,
  seedGitExclude,
  subjectGitEnv,
} from "./git.ts";
import {
  assertOutsideHostRepo,
  canonicalForComparison,
  pathWithin,
  validateBranchName,
  validateWorkspaceRelativePath,
} from "./paths.ts";
import { parseWorkspaceFlow, parseWorkspaceManifest } from "./schema.ts";
import {
  deterministicAuthorDate,
  deterministicAuthorEmail,
  deterministicAuthorName,
  maxWorkspaceChecks,
  maxWorkspaceFileBytes,
  maxWorkspaceFiles,
  maxWorkspaceSnapshots,
  maxWorkspaceTotalBytes,
  workspaceOriginPath,
  WorkspaceContainmentError,
  type BaselineFileHash,
  type LoadedWorkspaceFixture,
  type StagedWorkspace,
  type WorkspaceFlowSeed,
  type WorkspaceInitialCommit,
  type WorkspaceSpec,
} from "./types.ts";

const workspaceNameAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function randomWorkspaceName(): string {
  return (
    "agentics-evals-workspace-" +
    Array.from(
      randomBytes(26),
      (byte) => workspaceNameAlphabet[byte & 31]!,
    ).join("")
  );
}

/**
 * Verifies every path component of `rel` inside `root` is not a symbolic link
 * or irregular file. Used before both fixture reads and post-run captures.
 */
export async function assertNoSymlinkComponents(
  root: Root,
  rel: string,
  context: string,
): Promise<void> {
  const parts = rel.split("/");
  let current = "";
  for (const part of parts) {
    current = current === "" ? part : `${current}/${part}`;
    let info;
    try {
      info = await root.lstat(current);
    } catch (cause) {
      if (isNotExist(cause)) return;
      throw cause;
    }
    if (info.isSymbolicLink()) {
      throw new WorkspaceContainmentError(
        `${context}: symlink ${quoteDiagnostic(current)} is forbidden`,
      );
    }
    if (info.isIrregular()) {
      throw new WorkspaceContainmentError(
        `${context}: irregular file ${quoteDiagnostic(current)} is forbidden`,
      );
    }
  }
}

/**
 * Checks the parts of a spec that depend on the fixture it names: which branch
 * is checked out, which files exist, and which commits touch them. A bank can
 * leave `branch` to the manifest, so this runs on the merged spec.
 */
function assertWorkspaceTopology(
  spec: WorkspaceSpec,
  files: ReadonlyMap<string, Uint8Array>,
  initialCommits: readonly WorkspaceInitialCommit[],
  context: string,
): void {
  if (spec.base !== undefined && spec.base === spec.branch) {
    throw new WorkspaceContainmentError(
      `${context}: base and branch are both ${quoteDiagnostic(spec.base)}; declare a different - **branch:** for the work to start on`,
    );
  }
  if (spec.flow !== undefined) {
    if (spec.base === undefined)
      throw new WorkspaceContainmentError(context + ": flow requires a base");
    if (
      spec.branch === "main" ||
      spec.branch === "master" ||
      spec.branch.includes('"')
    )
      throw new WorkspaceContainmentError(
        context + ": flow requires a feature branch safe for Git config",
      );
    validateBranchName(spec.branch);
    validateBranchName(spec.base);
    parseWorkspaceFlow(spec.flow);
  }
  const pushed = spec.pushed ?? [];
  if (pushed.length > 0 && spec.remote === undefined) {
    throw new WorkspaceContainmentError(
      `${context}: pushed branches need a remote`,
    );
  }
  for (const name of pushed) {
    if (name !== spec.base && name !== spec.branch) {
      throw new WorkspaceContainmentError(
        `${context}: pushed branch ${quoteDiagnostic(name)} is neither the base nor the checked-out branch`,
      );
    }
  }
  for (const rel of spec.untracked ?? []) {
    if (!files.has(rel)) {
      throw new WorkspaceContainmentError(
        `${context}: untracked file ${quoteDiagnostic(rel)} is not a file of the fixture`,
      );
    }
    // Fold case: on a case-insensitive filesystem NOTES.md and notes.md are one file.
    const folded = toLower(rel);
    if (
      initialCommits.some((commit) =>
        [...commit.files.keys()].some((path) => toLower(path) === folded),
      )
    ) {
      throw new WorkspaceContainmentError(
        `${context}: untracked file ${quoteDiagnostic(rel)} is also committed by an initial commit`,
      );
    }
  }
}

/**
 * A remote's URL is a path inside the container, so a run on the host has
 * nothing to point it at.
 */
export function assertRemoteHasContainer(
  spec: WorkspaceSpec,
  image: string | undefined,
): void {
  if (spec.remote !== undefined && image === undefined) {
    throw new WorkspaceContainmentError(
      "a workspace that declares a remote needs --image: its origin is a directory mounted into the container",
    );
  }
}

const maxNestedFixtureDepth = 16;

async function readRegularTree(
  root: Root,
  basePrefix: string,
  out: Map<string, Uint8Array>,
  executableFiles: Set<string>,
  budget: { files: number; totalBytes: number },
  skipRootNames: ReadonlySet<string>,
  context: string,
): Promise<void> {
  const walk = async (
    dirRoot: Root,
    relPrefix: string,
    relInRoot: string,
    depth: number,
  ): Promise<void> => {
    const entries = [...(await dirRoot.readDir(relInRoot))].sort((a, b) =>
      compareBytes(a.name, b.name),
    );
    for (const entry of entries) {
      const full =
        relPrefix === "." ? entry.name : `${relPrefix}/${entry.name}`;
      const entryRel =
        relInRoot === "." ? entry.name : `${relInRoot}/${entry.name}`;
      const relativeToBase =
        basePrefix === "."
          ? full
          : full.startsWith(basePrefix + "/")
            ? full.slice(basePrefix.length + 1)
            : full;
      if (relPrefix === basePrefix && skipRootNames.has(entry.name)) continue;

      const info = await dirRoot.lstat(entryRel);
      if (info.isSymbolicLink()) {
        throw new WorkspaceContainmentError(
          `${context}: fixture contains symlink ${quoteDiagnostic(relativeToBase)}`,
        );
      }
      if (info.isIrregular()) {
        throw new WorkspaceContainmentError(
          `${context}: fixture contains irregular file ${quoteDiagnostic(relativeToBase)}`,
        );
      }
      // Reject any `.git` entry inside a fixture tree so fixtures cannot smuggle
      // hooks, remotes, or pre-baked git config.
      if (toLower(entry.name) === ".git") {
        throw new WorkspaceContainmentError(
          `${context}: fixture contains forbidden .git entry ${quoteDiagnostic(relativeToBase)}`,
        );
      }
      if (info.isDirectory()) {
        if (dirRoot.openRoot && depth < maxNestedFixtureDepth) {
          const subRoot = await dirRoot.openRoot(entryRel);
          try {
            await walk(subRoot, full, ".", depth + 1);
          } finally {
            await subRoot.close();
          }
        } else {
          await walk(dirRoot, full, entryRel, depth + 1);
        }
        continue;
      }
      if (!info.isFile()) {
        throw new WorkspaceContainmentError(
          `${context}: fixture contains non-regular file ${quoteDiagnostic(relativeToBase)}`,
        );
      }
      validateWorkspaceRelativePath(relativeToBase, context);
      budget.files++;
      if (budget.files > maxWorkspaceFiles) {
        throw new WorkspaceContainmentError(
          `${context}: fixture exceeds ${maxWorkspaceFiles}-file limit`,
        );
      }
      const handle = await dirRoot.open(entryRel);
      let executable = false;
      try {
        if (process.platform !== "win32") {
          const st = await handle.stat();
          if ((st.mode & 0o111) !== 0) executable = true;
        }
      } catch (cause) {
        await handle.close().catch(() => {});
        throw cause;
      }
      const data = await readOpenedFileBounded(
        handle,
        full,
        maxWorkspaceFileBytes,
      );
      budget.totalBytes += data.length;
      if (budget.totalBytes > maxWorkspaceTotalBytes) {
        throw new WorkspaceContainmentError(
          `${context}: fixture exceeds ${maxWorkspaceTotalBytes}-byte total limit`,
        );
      }
      out.set(relativeToBase, data);
      if (executable) executableFiles.add(relativeToBase);
    }
  };
  if (basePrefix !== "." && root.openRoot) {
    const baseRoot = await root.openRoot(basePrefix);
    try {
      await walk(baseRoot, basePrefix, ".", 1);
    } finally {
      await baseRoot.close();
    }
  } else {
    await walk(root, basePrefix, basePrefix, 0);
  }
}

/**
 * Loads and validates a bundled workspace fixture (and optional `workspace.json`
 * manifest) strictly within `fixtureRoot`, rejecting symlinks, traversal,
 * `.git/` directories, irregular files, and oversized payloads.
 */
export async function loadWorkspaceFixture(
  spec: WorkspaceSpec,
  fixtureRoot: string,
  options: { hostRepoRoot?: string } = {},
): Promise<LoadedWorkspaceFixture> {
  if (spec.fixture.kind === "empty") {
    assertWorkspaceTopology(
      spec,
      new Map(),
      [],
      `workspace fixture ${spec.fixture.identity}`,
    );
    return {
      spec: {
        ...spec,
        snapshots: [...spec.snapshots],
        checks: [...spec.checks],
      },
      files: new Map(),
      initialCommits: [],
    };
  }

  const relCaseDir = `${spec.fixture.skill}/${spec.fixture.casePath}`;
  const context = `workspace fixture ${spec.fixture.identity}`;
  const root = await openRoot(fixtureRoot);
  try {
    // Reject symlinks on every component down to the fixture case directory.
    await assertNoSymlinkComponents(root, relCaseDir, context);
    const caseInfo = await root.lstat(relCaseDir);
    if (caseInfo.isSymbolicLink()) {
      throw new WorkspaceContainmentError(
        `${context}: fixture root is a symlink`,
      );
    }
    if (!caseInfo.isDirectory()) {
      throw new WorkspaceContainmentError(
        `${context}: fixture path is not a directory`,
      );
    }

    // Load optional `workspace.json` metadata if present.
    const manifestRel = `${relCaseDir}/workspace.json`;
    let manifest: ReturnType<typeof parseWorkspaceManifest> | null = null;
    try {
      const mInfo = await root.lstat(manifestRel);
      if (mInfo.isSymbolicLink()) {
        throw new WorkspaceContainmentError(
          `${context}: workspace.json is a symlink`,
        );
      }
      if (!mInfo.isFile() || mInfo.isIrregular()) {
        throw new WorkspaceContainmentError(
          `${context}: workspace.json is not a regular file`,
        );
      }
      const mBytes = await readFileBounded(
        root,
        manifestRel,
        maxWorkspaceFileBytes,
      );
      manifest = parseWorkspaceManifest(mBytes);
    } catch (cause) {
      if (!isNotExist(cause)) throw cause;
    }

    // If `files/` subdirectory exists inside the fixture case dir, stage from `files/`;
    // otherwise stage all regular files in the case dir except `workspace.json`.
    let filesBase = relCaseDir;
    const filesSubRel = `${relCaseDir}/files`;
    const skipRoot = new Set<string>(["workspace.json"]);
    try {
      const subInfo = await root.lstat(filesSubRel);
      if (subInfo.isSymbolicLink()) {
        throw new WorkspaceContainmentError(
          `${context}: files/ directory is a symlink`,
        );
      }
      if (subInfo.isDirectory()) {
        filesBase = filesSubRel;
        skipRoot.clear();
      }
    } catch (cause) {
      if (!isNotExist(cause)) throw cause;
    }

    const files = new Map<string, Uint8Array>();
    const executableFiles = new Set<string>();
    const budget = { files: 0, totalBytes: 0 };
    await readRegularTree(
      root,
      filesBase,
      files,
      executableFiles,
      budget,
      skipRoot,
      context,
    );

    // Merge manifest defaults with bank overrides (bank takes precedence on branch/base/commitMessage/maxDiffBytes,
    // while snapshots and checks union cleanly).
    const mergedSnapshots: string[] = [];
    const seenSnapshots = new Set<string>();
    for (const s of [...(manifest?.snapshots ?? []), ...spec.snapshots]) {
      const safe = validateWorkspaceRelativePath(s, context);
      const folded = toLower(safe);
      if (!seenSnapshots.has(folded)) {
        seenSnapshots.add(folded);
        mergedSnapshots.push(safe);
      }
    }
    if (mergedSnapshots.length > maxWorkspaceSnapshots) {
      throw new WorkspaceContainmentError(
        `${context}: combined snapshots exceed limit of ${maxWorkspaceSnapshots}`,
      );
    }
    const mergedChecks = [...(manifest?.checks ?? []), ...spec.checks];
    if (mergedChecks.length > maxWorkspaceChecks) {
      throw new WorkspaceContainmentError(
        `${context}: combined checks exceed limit of ${maxWorkspaceChecks}`,
      );
    }

    const initialCommits: WorkspaceInitialCommit[] =
      manifest?.initialCommits ?? [];
    for (const commit of initialCommits) {
      for (const [rel, data] of commit.files) {
        validateWorkspaceRelativePath(rel, context);
        if (data.length > maxWorkspaceFileBytes) {
          throw new WorkspaceContainmentError(
            `${context}: initialCommit file ${quoteDiagnostic(rel)} exceeds ${maxWorkspaceFileBytes}-byte limit`,
          );
        }
        budget.totalBytes += data.length;
        if (budget.totalBytes > maxWorkspaceTotalBytes) {
          throw new WorkspaceContainmentError(
            `${context}: fixture exceeds ${maxWorkspaceTotalBytes}-byte total limit`,
          );
        }
      }
    }

    const branch = validateBranchName(
      spec.explicit?.branch
        ? spec.branch
        : (manifest?.branch ?? (spec.branch || "main")),
    );
    const initialCommitMessage = spec.explicit?.initialCommitMessage
      ? spec.initialCommitMessage
      : (manifest?.initialCommitMessage ??
        (spec.initialCommitMessage || "chore: initial fixture commit"));
    const maxDiffBytes = spec.explicit?.maxDiffBytes
      ? spec.maxDiffBytes
      : (manifest?.maxDiffBytes ?? spec.maxDiffBytes);
    const base = spec.base ?? manifest?.base;
    const flow = spec.flow ?? manifest?.flow;
    const mergedSpec: WorkspaceSpec = {
      fixture: spec.fixture,
      ...(spec.hooks !== undefined && { hooks: spec.hooks }),
      branch,
      ...(base !== undefined && { base }),
      ...(flow !== undefined && { flow }),
      ...(spec.remote !== undefined && { remote: spec.remote }),
      ...(spec.pushed !== undefined && { pushed: [...spec.pushed] }),
      ...(spec.untracked !== undefined && { untracked: [...spec.untracked] }),
      ...(spec.exclude !== undefined && { exclude: [...spec.exclude] }),
      ...(spec.agx !== undefined && { agx: spec.agx }),
      ...(spec.dispatch !== undefined && { dispatch: spec.dispatch }),
      initialCommitMessage,
      snapshots: mergedSnapshots,
      checks: mergedChecks,
      maxDiffBytes,
      ...(spec.explicit !== undefined && { explicit: { ...spec.explicit } }),
    };

    assertWorkspaceTopology(mergedSpec, files, initialCommits, context);

    // Guard against fixture paths ever naming the host checkout.
    if (options.hostRepoRoot) {
      for (const rel of files.keys()) {
        validateWorkspaceRelativePath(rel, context);
      }
    }

    return { spec: mergedSpec, files, executableFiles, initialCommits };
  } finally {
    await root.close();
  }
}

async function writeWorkspaceFile(
  repoDir: string,
  rel: string,
  data: Uint8Array,
  executable = false,
): Promise<void> {
  validateWorkspaceRelativePath(rel, "stage workspace file");
  const nativeRel =
    process.platform === "win32" ? rel.replaceAll("/", "\\") : rel;
  const fullPath = path.join(repoDir, nativeRel);
  const parentDir = path.dirname(fullPath);
  await mkdir(nodeFsPath(parentDir), { recursive: true, mode: 0o700 });
  const mode = executable && process.platform !== "win32" ? 0o700 : 0o600;
  const handle = await open(nodeFsPath(fullPath), "w", mode);
  try {
    await handle.writeFile(data);
    if (executable && process.platform !== "win32") {
      await handle.chmod(0o700);
    }
  } finally {
    await handle.close();
  }
}

/** Mirror the flow engine's byte-oriented normalization, including brief-only exclusions. */
function normalizedApproval(body: Buffer, brief: boolean): Buffer {
  // Latin-1 gives one code unit per byte, even for non-UTF-8 input.
  const lines = body
    .toString("latin1")
    .split("\n")
    .map((line) => {
      let end = line.length;
      while (end && " \t\r".includes(line[end - 1]!)) end--;
      return line.slice(0, end);
    });
  const kept: string[] = [];
  let fence = "",
    task = false,
    skip = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (brief) {
      const text = line.replace(/^[ \t]+/, "");
      const marker = /^(~{3,}|`{3,})/.exec(text)?.[0];
      let fenced = fence !== "";
      if (fenced) {
        if (marker === text && marker.startsWith(fence)) fence = "";
      } else if (
        marker &&
        (marker[0] === "~" || !text.slice(marker.length).includes("`"))
      ) {
        fence = marker;
        fenced = true;
      }
      if (!fenced && (line === "##" || line.startsWith("## "))) {
        skip = line === "## Divergences";
        task = line === "## Task";
      }
      if (skip) continue;
      if (task && !fenced) {
        if (
          /^### |^- \*\*(files|acceptance criterion|verification|constraints):\*\*/i.test(
            line,
          )
        )
          task = false;
        if (
          task &&
          /^- \[[ x]\] Complete [A-Za-z0-9][A-Za-z0-9._-]*$/.test(line)
        ) {
          if (lines[i + 1] === "") {
            if (kept.at(-1) === "") kept.pop();
            else if (kept.at(-1) === "## Task") i++;
          }
          continue;
        }
      }
    }
    kept.push(line);
  }
  while (kept.at(-1) === "") kept.pop();
  return Buffer.from(kept.length ? kept.join("\n") + "\n" : "", "latin1");
}

async function approvalDirectory(
  repoDir: string,
  folder: string,
): Promise<{ dir: string; approvedReal: string }> {
  let dir = repoDir;
  let approvedReal = "";
  for (const part of [".git", "agentics", "approved", ...folder.split("/")]) {
    dir = path.join(dir, part);
    try {
      await mkdir(nodeFsPath(dir), { mode: 0o700 });
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
    }
    const info = await lstat(nodeFsPath(dir));
    if (info.isSymbolicLink() || !info.isDirectory())
      throw new WorkspaceContainmentError(
        "flow snapshot: symlink or non-directory forbidden at " +
          quoteDiagnostic(dir),
      );
    if (!approvedReal && part === "approved")
      approvedReal = canonicalForComparison(realpathSync.native(dir));
  }
  return { dir, approvedReal };
}

/** Seeds normalized snapshots from the final working tree of a private, pre-launch repo. */
export async function seedFlowSnapshots(
  repoDir: string,
  seed: WorkspaceFlowSeed,
): Promise<void> {
  const { folder, approved } = parseWorkspaceFlow(seed);
  if (approved.length === 0) return;
  const root = await openRoot(repoDir);
  try {
    let destination: Awaited<ReturnType<typeof approvalDirectory>> | undefined;
    for (const name of approved) {
      const source = folder + "/" + name + ".md";
      await assertNoSymlinkComponents(root, source, "flow source");
      if (!(await root.lstat(source)).isFile())
        throw new WorkspaceContainmentError(
          "flow source is not a regular file: " + quoteDiagnostic(source),
        );
      const body = await readFileBounded(root, source, maxWorkspaceFileBytes);
      // A missing final newline can put the snapshot over the capture limit.
      const snapshot = normalizedApproval(body, name === "brief");
      if (snapshot.length > maxWorkspaceFileBytes)
        throw new WorkspaceContainmentError(
          `normalized flow snapshot for ${quoteDiagnostic(source)} exceeds the ${maxWorkspaceFileBytes}-byte limit`,
        );
      destination ??= await approvalDirectory(repoDir, folder);
      const { dir, approvedReal } = destination;
      const target = path.join(dir, name + ".md");
      const resolved = canonicalForComparison(target);
      if (resolved === approvedReal || !pathWithin(resolved, approvedReal))
        throw new WorkspaceContainmentError(
          "flow snapshot escapes the approval directory",
        );
      await writeFile(nodeFsPath(target), snapshot, {
        flag: "wx",
        mode: 0o600,
      });
    }
  } finally {
    await root.close();
  }
}

function isoDatePlusMinutes(iso: string, minutes: number): string {
  const ms = Date.parse(iso) + minutes * 60_000;
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Stages a real, isolated disposable temporary git repository outside the host
 * checkout, initializes it with deterministic author/committer identity,
 * isolated `GIT_CONFIG_GLOBAL`/`HOME`, zero remotes, and no network protocols,
 * and returns a handle whose `release()` removes the entire temp directory.
 */
export async function stageWorkspaceRepo(
  loaded: LoadedWorkspaceFixture,
  options: {
    tempDir?: () => Promise<string>;
    hostRepoRoot?: string;
    /** Never place a writable workspace under a packet or private results root. */
    privateRoots?: readonly string[];
    parentEnv?: Readonly<Record<string, string | undefined>>;
  } = {},
): Promise<StagedWorkspace> {
  assertWorkspaceTopology(
    loaded.spec,
    loaded.files,
    loaded.initialCommits,
    "stage workspace",
  );
  const rawBaseTemp = await (options.tempDir ?? tempDirectory)();
  let baseTemp: string;
  try {
    baseTemp = realpathSync.native(rawBaseTemp);
  } catch {
    baseTemp = rawBaseTemp;
  }
  const rootDir = path.join(baseTemp, randomWorkspaceName());
  function checkIsolation() {
    assertOutsideHostRepo(rootDir, options.hostRepoRoot);
    const workspace = canonicalForComparison(rootDir);
    for (const dir of options.privateRoots ?? []) {
      const protectedDir = canonicalForComparison(dir);
      if (
        pathWithin(workspace, protectedDir) ||
        pathWithin(protectedDir, workspace)
      )
        throw new WorkspaceContainmentError(
          "workspace overlaps private runner inputs or results",
        );
    }
  }
  checkIsolation();

  const homeDir = path.join(rootDir, "home");
  const repoDir = path.join(rootDir, "repo");
  const tmpDir = path.join(rootDir, "tmp");

  let released: Promise<void> | undefined;
  const release = (): Promise<void> =>
    (released ??= removeWorkspaceTree(rootDir));

  try {
    await mkdir(nodeFsPath(rootDir), { recursive: false, mode: 0o700 });
    checkIsolation();
    await mkdir(nodeFsPath(repoDir), { recursive: false, mode: 0o700 });
    await mkdir(nodeFsPath(tmpDir), { recursive: false, mode: 0o700 });
    const { gitConfigPath, systemConfigPath } = await createIsolatedGitHome(
      homeDir,
      loaded.spec.branch,
    );

    const gitEnv = isolatedGitEnv({
      rootDir,
      homeDir,
      gitConfigPath,
      systemConfigPath,
      parentEnv: options.parentEnv,
    });
    const subjectEnv = subjectGitEnv({
      rootDir,
      repoDir,
    });

    const { spec } = loaded;
    // An untracked file is written after the last commit, so no `add --all`
    // can pick it up.
    const untracked = new Set(spec.untracked ?? []);
    const baselineFiles = new Map<string, Uint8Array>();
    for (const rel of [...loaded.files.keys()].sort(compareBytes)) {
      if (untracked.has(rel)) continue;
      const data = loaded.files.get(rel)!;
      await writeWorkspaceFile(
        repoDir,
        rel,
        data,
        loaded.executableFiles?.has(rel) === true,
      );
      baselineFiles.set(rel, data);
    }

    let headSha = initGitRepo(
      repoDir,
      spec.base ?? spec.branch,
      spec.initialCommitMessage,
      gitEnv,
      loaded.files.size - untracked.size > 0,
    );
    const fileMode = detectRepoFileMode(repoDir, gitEnv);
    // The first commit stays on the base branch. The work starts on a branch
    // created from it, and the follow-up commits land there.
    if (spec.base !== undefined) {
      runIsolatedGit(repoDir, ["checkout", "-b", spec.branch], gitEnv);
    }

    // Apply any declared follow-up commits deterministically.
    for (const [index, extra] of loaded.initialCommits.entries()) {
      for (const rel of [...extra.files.keys()].sort(compareBytes)) {
        const data = extra.files.get(rel)!;
        await writeWorkspaceFile(
          repoDir,
          rel,
          data,
          loaded.executableFiles?.has(rel) === true,
        );
        baselineFiles.set(rel, data);
      }
      const commitEnv = isolatedGitEnv({
        rootDir,
        homeDir,
        gitConfigPath,
        systemConfigPath,
        parentEnv: options.parentEnv,
        commitIdentity: {
          name: deterministicAuthorName,
          email: deterministicAuthorEmail,
          date: isoDatePlusMinutes(deterministicAuthorDate, index + 1),
        },
      });
      runIsolatedGit(repoDir, ["add", "--all"], commitEnv);
      runIsolatedGit(
        repoDir,
        ["commit", "--allow-empty", "-m", extra.message, "--no-verify"],
        commitEnv,
      );
      headSha = runIsolatedGit(repoDir, ["rev-parse", "HEAD"], commitEnv)
        .stdout.toString("utf8")
        .trim();
    }

    for (const rel of [...untracked].sort(compareBytes)) {
      const data = loaded.files.get(rel)!;
      await writeWorkspaceFile(
        repoDir,
        rel,
        data,
        loaded.executableFiles?.has(rel) === true,
      );
      baselineFiles.set(rel, data);
    }

    if (spec.flow !== undefined) {
      await seedFlowSnapshots(repoDir, spec.flow);
      const { folder, slices } = spec.flow;
      const binding = slices ? folder + "#" + slices.join(",") : folder;
      runIsolatedGit(
        repoDir,
        [
          "config",
          "--local",
          "branch." + spec.branch + ".agentics-flow",
          binding,
        ],
        gitEnv,
      );
    }

    let originDir: string | undefined;
    if (spec.remote !== undefined) {
      originDir = path.join(rootDir, "origin.git");
      const pushed = new Set(spec.pushed ?? []);
      if (spec.base !== undefined) pushed.add(spec.base);
      await createLocalOrigin({
        repoDir,
        originDir,
        remote: spec.remote,
        containerUrl: workspaceOriginPath,
        // The base goes first so the remote's default branch exists before the work does.
        branches: [...pushed].sort(
          (a, b) => Number(b === spec.base) - Number(a === spec.base),
        ),
        head: spec.base ?? (pushed.has(spec.branch) ? spec.branch : undefined),
        env: gitEnv,
      });
    }

    // Last, so a seeded pattern cannot hide anything from the commits above.
    if (spec.exclude !== undefined) {
      await seedGitExclude(repoDir, spec.exclude);
    }

    const initialHashes = new Map<string, BaselineFileHash>();
    for (const [rel, data] of baselineFiles) {
      initialHashes.set(rel, {
        sha256: digest(data),
        bytes: data.length,
      });
    }

    return {
      rootDir,
      repoDir,
      homeDir,
      tmpDir,
      gitConfigPath,
      branch: loaded.spec.branch,
      ...(originDir !== undefined && { originDir }),
      fileMode,
      baseCommitSha: headSha,
      initialHashes,
      gitEnv,
      subjectEnv,
      release,
    };
  } catch (cause) {
    try {
      await release();
    } catch {
      // Preserve staging failure as the primary diagnostic.
    }
    throw cause;
  }
}
